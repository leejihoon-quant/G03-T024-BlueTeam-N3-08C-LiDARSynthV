/**
 * Per-user Studio storage: uploaded point clouds and their labels, so a dataset survives a reload.
 * Uses the existing tables from migrations/0001_init_schema.sql, no new migration:
 *   point_cloud_files  one row per uploaded file; bytes in R2 at users/{user_id}/point-clouds/{id}.{ext}
 *   export_files       one row per label save (version 1, 2, ...); JSON in R2 at
 *                      users/{user_id}/labels/{point_cloud_id}/v{version}.json. The newest KEEP_VERSIONS stay.
 *
 *   GET    /api/point-clouds                    the caller's ready clouds + latest label version
 *   POST   /api/point-clouds?file_name=&format=bin|pcd|ply&point_count=&layout=auto|kitti4&source_format=
 *          body: the raw file (Content-Type: application/octet-stream)
 *   GET    /api/point-clouds/:id/file           raw bytes
 *   DELETE /api/point-clouds/:id                removes the file and its labels
 *   GET    /api/point-clouds/:id/labels         newest saved labels, or { boxes: [] }
 *   PUT    /api/point-clouds/:id/labels         { forward, boxes: Box3D[] } -> new version
 *
 * Every route is scoped to the session user: other users' ids answer 404. Requiring
 * application/octet-stream or application/json makes cross-site form posts impossible (CSRF).
 */
import type { Env } from './index';
import type { ObjectBankContext } from './objectBank';

const MAX_FILE_BYTES = 95 * 1024 * 1024; // Workers accept request bodies up to 100 MB
const MAX_BOXES = 5000;
const KEEP_VERSIONS = 20;
const FORMATS = ['bin', 'pcd', 'ply'] as const;
const LAYOUTS = ['auto', 'kitti4', 'nuscenes5'] as const;
const SOURCE_FORMATS = ['bin', 'pcd', 'ply', 'xyz', 'txt', 'csv'] as const;
const LABEL_FORMAT = 'lidarsynthv-studio-v1';
const ID_PATH_RE = /^\/api\/point-clouds\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(\/file|\/labels)?$/i;

class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });

interface CloudRow {
  id: string;
  user_id: string;
  file_name: string;
  file_format: string;
  file_size: number;
  r2_key: string;
  point_count: number | null;
  point_dimension: number | null;
  point_schema_json: string | null;
  status: string;
  created_at: string;
  updated_at: string;
}

function bucket(env: Env): R2Bucket {
  if (!env.R2_BUCKET) throw new HttpError(503, 'storage_not_configured', 'Object storage (R2_BUCKET) is not configured.');
  return env.R2_BUCKET;
}

async function requireUserId(ctx: ObjectBankContext): Promise<string> {
  const u = await ctx.getUser();
  if (!u) throw new HttpError(401, 'unauthenticated', 'Not signed in.');
  if (!/^[A-Za-z0-9-]{1,64}$/.test(u.id)) throw new HttpError(400, 'invalid_user', 'Invalid user id.');
  return u.id;
}

async function ownCloud(env: Env, userId: string, id: string): Promise<CloudRow> {
  const row = await env.DB.prepare("SELECT * FROM point_cloud_files WHERE id = ? AND user_id = ? AND status = 'ready'")
    .bind(id, userId)
    .first<CloudRow>();
  if (!row) throw new HttpError(404, 'not_found', 'Point cloud not found.');
  return row;
}

function cleanFileName(v: string | null): string {
  const s = (v ?? '').replace(/[\\/\u0000-\u001f]/g, '_').trim();
  if (!s || s.length > 200) throw new HttpError(400, 'invalid_file_name', 'file_name must be 1–200 characters.');
  return s;
}

// ---------------------------------------------------------------------------
// Point clouds
// ---------------------------------------------------------------------------

async function list(env: Env, userId: string): Promise<Response> {
  const { results } = await env.DB.prepare(
    `SELECT p.id, p.file_name, p.file_format, p.file_size, p.point_count, p.point_schema_json, p.created_at, p.updated_at,
            e.version AS label_version, e.annotation_count, e.created_at AS labels_saved_at
     FROM point_cloud_files p
     LEFT JOIN export_files e ON e.point_cloud_id = p.id AND e.user_id = p.user_id AND e.status = 'ready'
       AND e.export_format = ?
       AND e.version = (SELECT MAX(version) FROM export_files x
                        WHERE x.point_cloud_id = p.id AND x.status = 'ready' AND x.export_format = ?)
     WHERE p.user_id = ? AND p.status = 'ready'
     ORDER BY p.created_at, p.id`,
  )
    .bind(LABEL_FORMAT, LABEL_FORMAT, userId)
    .all<Record<string, unknown>>();
  return json({
    point_clouds: results.map((r) => ({
      id: r.id,
      file_name: r.file_name,
      file_format: r.file_format,
      file_size: r.file_size,
      point_count: r.point_count,
      point_schema: r.point_schema_json ? JSON.parse(String(r.point_schema_json)) : null,
      created_at: r.created_at,
      updated_at: r.updated_at,
      labels: r.label_version
        ? { version: r.label_version, annotation_count: r.annotation_count, saved_at: r.labels_saved_at }
        : null,
    })),
  });
}

async function upload(request: Request, env: Env, userId: string): Promise<Response> {
  if (!(request.headers.get('Content-Type') ?? '').toLowerCase().startsWith('application/octet-stream'))
    throw new HttpError(415, 'bad_content_type', 'Send the file as application/octet-stream.');
  const size = Number(request.headers.get('Content-Length') ?? NaN);
  if (!Number.isInteger(size) || size <= 0) throw new HttpError(411, 'length_required', 'Content-Length is required.');
  if (size > MAX_FILE_BYTES) throw new HttpError(413, 'file_too_large', 'Files are limited to 95 MB.');
  if (!request.body) throw new HttpError(400, 'empty_body', 'Empty file.');

  const q = new URL(request.url).searchParams;
  const fileName = cleanFileName(q.get('file_name'));
  const format = q.get('format') as (typeof FORMATS)[number];
  if (!FORMATS.includes(format)) throw new HttpError(400, 'invalid_format', 'format must be bin, pcd or ply.');
  const layout = (q.get('layout') ?? 'auto') as (typeof LAYOUTS)[number];
  if (!LAYOUTS.includes(layout)) throw new HttpError(400, 'invalid_layout', 'layout must be auto, kitti4 or nuscenes5.');
  const sourceFormat = (q.get('source_format') ?? format) as (typeof SOURCE_FORMATS)[number];
  if (!SOURCE_FORMATS.includes(sourceFormat)) throw new HttpError(400, 'invalid_format', 'Unknown source_format.');
  const pointCount = q.get('point_count') === null ? null : Number(q.get('point_count'));
  if (pointCount !== null && !(Number.isInteger(pointCount) && pointCount >= 0))
    throw new HttpError(400, 'invalid_point_count', 'point_count must be a non-negative integer.');

  const b = bucket(env);
  const id = crypto.randomUUID();
  const key = `users/${userId}/point-clouds/${id}.${format}`;
  await env.DB.prepare(
    `INSERT INTO point_cloud_files (id, user_id, file_name, file_format, file_size, r2_key, point_count, point_dimension,
       point_schema_json, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'uploading')`,
  )
    .bind(id, userId, fileName, format, size, key, pointCount, layout === 'kitti4' ? 4 : layout === 'nuscenes5' ? 5 : null,
      JSON.stringify({ layout, source_format: sourceFormat, forward: 'y' }))
    .run();

  try {
    await b.put(key, request.body, { httpMetadata: { contentType: 'application/octet-stream' }, customMetadata: { point_cloud_id: id } });
    const head = await b.head(key);
    if (!head || head.size !== size) throw new Error('size check failed');
    const r = await env.DB.prepare(
      "UPDATE point_cloud_files SET status = 'ready', updated_at = CURRENT_TIMESTAMP WHERE id = ? AND status = 'uploading'",
    )
      .bind(id)
      .run();
    if ((r.meta.changes ?? 0) !== 1) throw new Error('row changed during upload');
  } catch (e) {
    console.error('point cloud upload failed', id, e);
    try {
      const r = await env.DB.prepare(
        "UPDATE point_cloud_files SET status = 'failed', updated_at = CURRENT_TIMESTAMP WHERE id = ? AND status = 'uploading'",
      )
        .bind(id)
        .run();
      if ((r.meta.changes ?? 0) === 1) await b.delete(key);
    } catch (cleanup) {
      console.error('point cloud cleanup failed', id, cleanup);
    }
    throw new HttpError(502, 'storage_failed', 'Could not store the file. Please retry.');
  }
  return json({ point_cloud: { id, file_name: fileName, file_format: format, file_size: size } }, 201);
}

async function download(env: Env, userId: string, id: string): Promise<Response> {
  const row = await ownCloud(env, userId, id);
  const obj = await bucket(env).get(row.r2_key);
  if (!obj) throw new HttpError(500, 'file_missing', 'Stored file is missing.');
  return new Response(obj.body, {
    headers: {
      'Content-Type': 'application/octet-stream',
      'Content-Length': String(obj.size),
      // A cloud's bytes never change for its id (a new upload gets a new id), so the browser may
      // keep them: a reload then reads frames from the local cache instead of R2.
      'Cache-Control': 'private, max-age=31536000, immutable',
      ETag: obj.httpEtag,
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

async function remove(env: Env, userId: string, id: string): Promise<Response> {
  const row = await ownCloud(env, userId, id);
  const b = bucket(env);
  // Hide it first, so a failure part-way never shows a half-deleted cloud.
  await env.DB.prepare("UPDATE point_cloud_files SET status = 'deleting', updated_at = CURRENT_TIMESTAMP WHERE id = ?").bind(id).run();
  const { results: labels } = await env.DB.prepare('SELECT r2_key FROM export_files WHERE point_cloud_id = ? AND user_id = ?')
    .bind(id, userId)
    .all<{ r2_key: string }>();
  if (labels.length) await b.delete(labels.map((l) => l.r2_key));
  await b.delete(row.r2_key);
  await env.DB.prepare('DELETE FROM export_files WHERE point_cloud_id = ? AND user_id = ?').bind(id, userId).run();
  try {
    await env.DB.prepare('DELETE FROM point_cloud_files WHERE id = ?').bind(id).run();
  } catch (e) {
    // Still cited by an Object Bank object (FK): keep the row as provenance, status stays 'deleting'.
    if (!/constraint/i.test(String(e))) throw e;
  }
  return json({ ok: true });
}

// ---------------------------------------------------------------------------
// Labels
// ---------------------------------------------------------------------------

const NUM_KEYS = ['cx', 'cy', 'cz', 'dx', 'dy', 'dz', 'yaw'] as const;

/** Keeps the Box3D fields the Studio uses, with types checked; drops anything else. */
function cleanBox(v: unknown, i: number): Record<string, unknown> {
  if (!v || typeof v !== 'object') throw new HttpError(400, 'invalid_box', `boxes[${i}] is not an object.`);
  const b = v as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const k of ['id', 'class'] as const) {
    if (typeof b[k] !== 'string' || !(b[k] as string).length || (b[k] as string).length > 64)
      throw new HttpError(400, 'invalid_box', `boxes[${i}].${k} must be a 1–64 character string.`);
    out[k] = b[k];
  }
  for (const k of NUM_KEYS) {
    if (typeof b[k] !== 'number' || !Number.isFinite(b[k])) throw new HttpError(400, 'invalid_box', `boxes[${i}].${k} must be a finite number.`);
    out[k] = b[k];
  }
  for (const k of ['source', 'track_id', 'bank_id'] as const)
    if (typeof b[k] === 'string' && (b[k] as string).length <= 64) out[k] = b[k];
  if (typeof b.score === 'number' && Number.isFinite(b.score)) out.score = b.score;
  for (const k of ['keyframe', 'false_positive', 'mirror', 'outside', 'occluded'] as const) if (typeof b[k] === 'boolean') out[k] = b[k];
  // Custom label attributes (CVAT-style): name -> string value, bounded
  const attrs = b.attributes;
  if (attrs && typeof attrs === 'object' && !Array.isArray(attrs)) {
    const kept: Record<string, string> = {};
    for (const [name, v] of Object.entries(attrs as Record<string, unknown>).slice(0, 32)) {
      if (!name || name.length > 64) continue;
      if (typeof v === 'string' && v.length <= 256) kept[name] = v;
      else if (typeof v === 'number' && Number.isFinite(v)) kept[name] = String(v);
      else if (typeof v === 'boolean') kept[name] = String(v);
    }
    if (Object.keys(kept).length) out.attributes = kept;
  }
  return out;
}

async function getLabels(env: Env, userId: string, id: string): Promise<Response> {
  await ownCloud(env, userId, id);
  const row = await env.DB.prepare(
    `SELECT r2_key, version FROM export_files WHERE point_cloud_id = ? AND user_id = ? AND status = 'ready'
       AND export_format = ? ORDER BY version DESC LIMIT 1`,
  )
    .bind(id, userId, LABEL_FORMAT)
    .first<{ r2_key: string; version: number }>();
  if (!row) return json({ version: null, boxes: [] });
  const obj = await bucket(env).get(row.r2_key);
  if (!obj) throw new HttpError(500, 'file_missing', 'Stored labels are missing.');
  const data = (await obj.json()) as { boxes?: unknown[] };
  return json({ version: row.version, boxes: data.boxes ?? [] });
}

async function putLabels(env: Env, ctx: ObjectBankContext, userId: string, id: string): Promise<Response> {
  const cloud = await ownCloud(env, userId, id);
  const body = await ctx.readJson();
  if (!body || !Array.isArray(body.boxes)) throw new HttpError(400, 'bad_request', 'Expected { boxes: [...] }.');
  if (body.boxes.length > MAX_BOXES) throw new HttpError(413, 'too_many_boxes', `At most ${MAX_BOXES} boxes per frame.`);
  const boxes = body.boxes.map(cleanBox);
  const text = JSON.stringify({ format: LABEL_FORMAT, point_cloud_id: id, forward: 'y', coordinate_system: 'studio', boxes });
  const b = bucket(env);

  // Next version; the UNIQUE (point_cloud_id, version) index rejects a concurrent duplicate.
  const last = await env.DB.prepare('SELECT MAX(version) AS v FROM export_files WHERE point_cloud_id = ?').bind(id).first<{ v: number | null }>();
  const version = (last?.v ?? 0) + 1;
  const rowId = crypto.randomUUID();
  const key = `users/${userId}/labels/${id}/v${version}.json`;
  try {
    await env.DB.prepare(
      `INSERT INTO export_files (id, user_id, point_cloud_id, file_name, r2_key, file_size, annotation_count, version,
         export_format, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'uploading')`,
    )
      .bind(rowId, userId, id, `${cloud.file_name}.labels.json`, key, new TextEncoder().encode(text).byteLength, boxes.length,
        version, LABEL_FORMAT)
      .run();
  } catch (e) {
    if (/UNIQUE/i.test(String(e))) throw new HttpError(409, 'conflict', 'Labels were saved meanwhile; retry.');
    throw e;
  }
  try {
    await b.put(key, text, { httpMetadata: { contentType: 'application/json' } });
    await env.DB.prepare("UPDATE export_files SET status = 'ready' WHERE id = ? AND status = 'uploading'").bind(rowId).run();
  } catch (e) {
    console.error('label save failed', id, e);
    await env.DB.prepare("UPDATE export_files SET status = 'failed' WHERE id = ?").bind(rowId).run().catch(() => {});
    await b.delete(key).catch(() => {});
    throw new HttpError(502, 'storage_failed', 'Could not save the labels. Please retry.');
  }

  // Keep the newest KEEP_VERSIONS; failed rows go too.
  const { results: old } = await env.DB.prepare(
    `SELECT id, r2_key FROM export_files WHERE point_cloud_id = ? AND user_id = ? AND export_format = ?
       AND (status = 'failed' OR version <= ?)`,
  )
    .bind(id, userId, LABEL_FORMAT, version - KEEP_VERSIONS)
    .all<{ id: string; r2_key: string }>();
  if (old.length) {
    await b.delete(old.map((o) => o.r2_key));
    await env.DB.batch(old.map((o) => env.DB.prepare('DELETE FROM export_files WHERE id = ?').bind(o.id)));
  }
  return json({ version, annotation_count: boxes.length });
}

// ---------------------------------------------------------------------------
// Router
// ---------------------------------------------------------------------------

/** Returns null when the path is not a point-cloud route. */
export async function handlePointClouds(request: Request, env: Env, ctx: ObjectBankContext): Promise<Response | null> {
  const { pathname } = new URL(request.url);
  const m = request.method;
  try {
    if (pathname === '/api/point-clouds') {
      if (m === 'GET') return await list(env, await requireUserId(ctx));
      if (m === 'POST') return await upload(request, env, await requireUserId(ctx));
      return null;
    }
    const match = pathname.match(ID_PATH_RE);
    if (!match) return null;
    const id = match[1].toLowerCase();
    if (!match[2] && m === 'DELETE') return await remove(env, await requireUserId(ctx), id);
    if (match[2] === '/file' && m === 'GET') return await download(env, await requireUserId(ctx), id);
    if (match[2] === '/labels' && m === 'GET') return await getLabels(env, await requireUserId(ctx), id);
    if (match[2] === '/labels' && m === 'PUT') return await putLabels(env, ctx, await requireUserId(ctx), id);
    return null;
  } catch (e) {
    if (e instanceof HttpError) return json({ error: { code: e.code, message: e.message } }, e.status);
    throw e;
  }
}
