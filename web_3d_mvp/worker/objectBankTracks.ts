/**
 * Object Bank tracks API: one real object followed over consecutive LiDAR frames (docs/OBJECT_BANK_TRACKS.md).
 * Metadata in D1 tables `object_bank_tracks` + `object_bank_track_samples` (migrations/0006),
 * points in the private R2 bucket under object-bank/tracks/{bank_version}/{track_id}.bin.
 *
 *   GET   /api/object-bank-tracks                    ready tracks the caller may see
 *         ?class_name= &bank_version= &min_run= &include_private=1 (admin) &limit=1..500 &offset=
 *   GET   /api/object-bank-tracks/:id                track + every frame (pose in the source LiDAR frame)
 *   GET   /api/object-bank-tracks/:id/points         BIN (float32 LE x,y,z,intensity,ring, frames concatenated)
 *   PATCH /api/object-bank-tracks/:id                admin: { visibility?, status?: 'ready'|'disabled', license_acknowledged? }
 *   POST  /api/admin/object-bank-tracks              admin session or `Authorization: Bearer <OBJECT_BANK_SERVICE_TOKEN>`
 *   POST  /api/admin/object-bank-tracks/reconcile    admin/service: fail stale 'processing' tracks, remove their files
 *
 * Create body (JSON), as written by python_pipeline/extract_object_bank_tracks.py:
 *   {
 *     track:   { id, bank_version, source_dataset, instance_token, category, vn_class, hz, l, w, h,
 *                scene_token?, scene_name?, speed_mean_mps?, path_length_m?, duration_s?, range_min?, range_max? },
 *     samples: [{ frame_idx, timestamp_us, cx, cy, cz, yaw, num_points, usable, offset, count,
 *                 interpolated?, sample_data_token?, annotation_token?, visibility?, vx?, vy? }, ...],
 *     points_b64                                    // the track BIN, object-local, 5 floats / point
 *   }
 * The points are already object-local (one track = one file, cropped by the extractor), so instead of
 * cropping the server checks them: every point finite, intensity in [0, 1], inside its box + 0.5 m, frames
 * contiguous and in order. Derived fields (range_xy, view_angle, elevation, counts, runs) are recomputed here.
 *
 * Same write order as objectBank.ts: track row 'processing' + samples -> R2 upload -> verify -> 'ready'.
 * Re-importing a stored track is a no-op ("duplicate"); a 'failed' track is replaced.
 */
import type { Env } from './index';
import {
  HttpError,
  errorResponse,
  fromB64,
  isAdmin,
  json,
  normalizeClassName,
  optText,
  requireAdminOrService,
  requireBucket,
  requireUser,
  toHex,
  type Caller,
  type ObjectBankContext,
} from './objectBank';

const ROOT_PREFIX = 'object-bank/tracks/';
const POINT_DIMENSION = 5;
const STRIDE_BYTES = POINT_DIMENSION * 4;
const COORDINATE_SYSTEM = 'object_local_z_up';
const MAX_FRAMES = 2_000;
const MAX_TRACK_POINTS = 2_000_000;
const MAX_BOX_SIDE_M = 30;
const MAX_CENTER_ABS_M = 1000;
/** Points may sit this far outside the box (extractor crop margin + float slack). */
const POINT_MARGIN_M = 0.5;
const STALE_PROCESSING_MINUTES = 15;
const SAMPLE_BATCH = 100;

const TRACK_ID_RE = /^[0-9a-f]{32}(-\d{1,3})?$/;
const TOKEN_RE = /^[0-9a-f]{32}$/;
const VERSION_RE = /^[a-z0-9][a-z0-9._-]{0,31}$/;
const TRACK_PATH_RE = /^\/api\/object-bank-tracks\/([0-9a-f]{32}(?:-\d{1,3})?)(\/points)?$/;

interface TrackRow {
  id: string;
  bank_version: string;
  source_dataset: string;
  instance_token: string;
  category: string;
  vn_class: string;
  scene_token: string | null;
  scene_name: string | null;
  num_frames: number;
  num_usable: number;
  longest_usable_run: number;
  hz: number;
  l: number;
  w: number;
  h: number;
  speed_mean_mps: number | null;
  path_length_m: number | null;
  duration_s: number | null;
  range_min: number | null;
  range_max: number | null;
  r2_key: string;
  file_size: number;
  point_count: number;
  point_dimension: number;
  point_schema_json: string;
  coordinate_system: string;
  visibility: 'public' | 'private';
  status: 'processing' | 'ready' | 'failed' | 'disabled';
  created_at: string;
  updated_at: string;
}

interface SampleRow {
  track_id: string;
  frame_idx: number;
  timestamp_us: number;
  sample_data_token: string | null;
  annotation_token: string | null;
  interpolated: number;
  cx: number;
  cy: number;
  cz: number;
  yaw: number;
  range_xy: number;
  view_angle: number;
  elevation: number;
  vx: number | null;
  vy: number | null;
  num_points: number;
  nusc_visibility: number | null;
  usable: number;
  point_offset: number;
  point_count: number;
}

const wrapAngle = (a: number): number => {
  const t = Math.atan2(Math.sin(a), Math.cos(a));
  return t === -Math.PI ? Math.PI : t;
};

function num(v: unknown, field: string, opts: { min?: number; max?: number; nullable?: boolean } = {}): number | null {
  if ((v === undefined || v === null) && opts.nullable) return null;
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new HttpError(400, 'invalid_field', `${field} must be a finite number.`);
  if (opts.min !== undefined && v < opts.min) throw new HttpError(400, 'invalid_field', `${field} must be >= ${opts.min}.`);
  if (opts.max !== undefined && v > opts.max) throw new HttpError(400, 'invalid_field', `${field} must be <= ${opts.max}.`);
  return v;
}
const req = (v: unknown, field: string, opts: { min?: number; max?: number } = {}) => num(v, field, opts) as number;

function int(v: unknown, field: string, min = 0, max = Number.MAX_SAFE_INTEGER): number {
  const n = req(v, field, { min, max });
  if (!Number.isInteger(n)) throw new HttpError(400, 'invalid_field', `${field} must be an integer.`);
  return n;
}

function optToken(v: unknown, field: string): string | null {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v !== 'string' || !TOKEN_RE.test(v)) throw new HttpError(400, 'invalid_field', `${field} must be a 32-char hex token.`);
  return v;
}

// ---------------------------------------------------------------------------
// Parse + validate a create request
// ---------------------------------------------------------------------------

interface ParsedTrack {
  row: Omit<TrackRow, 'r2_key' | 'point_dimension' | 'point_schema_json' | 'coordinate_system' | 'visibility' | 'status' | 'created_at' | 'updated_at'>;
  samples: Omit<SampleRow, 'track_id'>[];
  bin: Uint8Array;
}

function parseCreate(body: Record<string, unknown>): ParsedTrack {
  const t = body.track as Record<string, unknown> | undefined;
  if (!t || typeof t !== 'object') throw new HttpError(400, 'invalid_track', 'track is required.');
  const id = t.id;
  if (typeof id !== 'string' || !TRACK_ID_RE.test(id)) throw new HttpError(400, 'invalid_track', 'track.id must be an instance token (32 hex) with an optional -k suffix.');
  const instanceToken = optToken(t.instance_token, 'track.instance_token');
  if (!instanceToken || !id.startsWith(instanceToken)) throw new HttpError(400, 'invalid_track', 'track.instance_token must prefix track.id.');
  const bankVersion = t.bank_version;
  if (typeof bankVersion !== 'string' || !VERSION_RE.test(bankVersion)) throw new HttpError(400, 'invalid_track', 'track.bank_version must be a slug (a-z, 0-9, . _ -).');
  const sourceDataset = optText(t.source_dataset, 'track.source_dataset');
  const category = optText(t.category, 'track.category', 64);
  if (!sourceDataset || !category) throw new HttpError(400, 'invalid_track', 'track.source_dataset and track.category are required.');
  const hz = t.hz;
  if (hz !== 2 && hz !== 20) throw new HttpError(400, 'invalid_track', 'track.hz must be 2 or 20.');
  const l = req(t.l, 'track.l', { min: 1e-3, max: MAX_BOX_SIDE_M });
  const w = req(t.w, 'track.w', { min: 1e-3, max: MAX_BOX_SIDE_M });
  const h = req(t.h, 'track.h', { min: 1e-3, max: MAX_BOX_SIDE_M });

  if (typeof body.points_b64 !== 'string' || !body.points_b64) throw new HttpError(400, 'invalid_points', 'points_b64 is required.');
  const bin = fromB64(body.points_b64, 'points_b64');
  if (bin.byteLength === 0 || bin.byteLength % STRIDE_BYTES !== 0)
    throw new HttpError(400, 'invalid_points', `points byte length must be a non-zero multiple of ${STRIDE_BYTES}.`);
  const totalPoints = bin.byteLength / STRIDE_BYTES;
  if (totalPoints > MAX_TRACK_POINTS) throw new HttpError(413, 'too_many_points', `At most ${MAX_TRACK_POINTS} points per track.`);

  const raw = body.samples;
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_FRAMES)
    throw new HttpError(400, 'invalid_samples', `samples must be a non-empty array of at most ${MAX_FRAMES} frames.`);

  const view = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);
  const hx = l / 2 + POINT_MARGIN_M;
  const hy = w / 2 + POINT_MARGIN_M;
  const hz2 = h / 2 + POINT_MARGIN_M;
  const samples: ParsedTrack['samples'] = [];
  let expectOffset = 0;
  let prevTs = -Infinity;
  let numUsable = 0;
  let run = 0;
  let bestRun = 0;

  raw.forEach((v, i) => {
    if (!v || typeof v !== 'object') throw new HttpError(400, 'invalid_samples', `samples[${i}] must be an object.`);
    const s = v as Record<string, unknown>;
    const f = `samples[${i}]`;
    if (int(s.frame_idx, `${f}.frame_idx`) !== i) throw new HttpError(400, 'invalid_samples', `${f}.frame_idx must be ${i} (frames contiguous, in order).`);
    const ts = int(s.timestamp_us, `${f}.timestamp_us`, 0);
    if (ts <= prevTs) throw new HttpError(400, 'invalid_samples', `${f}.timestamp_us must increase.`);
    prevTs = ts;
    const cx = req(s.cx, `${f}.cx`, { min: -MAX_CENTER_ABS_M, max: MAX_CENTER_ABS_M });
    const cy = req(s.cy, `${f}.cy`, { min: -MAX_CENTER_ABS_M, max: MAX_CENTER_ABS_M });
    const cz = req(s.cz, `${f}.cz`, { min: -MAX_CENTER_ABS_M, max: MAX_CENTER_ABS_M });
    const yaw = wrapAngle(req(s.yaw, `${f}.yaw`));
    const usable = s.usable === true;
    if (s.usable !== true && s.usable !== false) throw new HttpError(400, 'invalid_samples', `${f}.usable must be a boolean.`);
    const offset = int(s.offset, `${f}.offset`);
    const count = int(s.count, `${f}.count`);
    if (offset !== expectOffset) throw new HttpError(400, 'invalid_samples', `${f}.offset must be ${expectOffset} (frames concatenated).`);
    if (!usable && count !== 0) throw new HttpError(400, 'invalid_samples', `${f}: an unusable frame stores no points.`);
    if (offset + count > totalPoints) throw new HttpError(400, 'invalid_samples', `${f}: offset + count is past the end of the points.`);
    expectOffset += count;

    for (let p = offset; p < offset + count; p++) {
      const o = p * STRIDE_BYTES;
      const x = view.getFloat32(o, true);
      const y = view.getFloat32(o + 4, true);
      const z = view.getFloat32(o + 8, true);
      const it = view.getFloat32(o + 12, true);
      const ring = view.getFloat32(o + 16, true);
      if (![x, y, z, it, ring].every(Number.isFinite)) throw new HttpError(400, 'non_finite_point', `Point ${p} has a NaN or infinite value.`);
      if (it < 0 || it > 1) throw new HttpError(400, 'unsupported_intensity', 'Intensity must be normalised to [0, 1] (raw 0..255 / 255).');
      if (Math.abs(x) > hx || Math.abs(y) > hy || Math.abs(z) > hz2)
        throw new HttpError(422, 'point_outside_box', `Point ${p} (${f}) is outside the object box: points must be object-local.`);
    }

    if (usable) numUsable++;
    run = usable ? run + 1 : 0;
    bestRun = Math.max(bestRun, run);
    const rangeXy = Math.hypot(cx, cy);
    const vis = s.visibility ?? null;
    samples.push({
      frame_idx: i,
      timestamp_us: ts,
      sample_data_token: optToken(s.sample_data_token, `${f}.sample_data_token`),
      annotation_token: optToken(s.annotation_token, `${f}.annotation_token`),
      interpolated: s.interpolated === true ? 1 : 0,
      cx,
      cy,
      cz,
      yaw,
      range_xy: rangeXy,
      view_angle: wrapAngle(yaw - Math.atan2(cy, cx)),
      elevation: Math.atan2(cz, rangeXy),
      vx: num(s.vx, `${f}.vx`, { nullable: true }),
      vy: num(s.vy, `${f}.vy`, { nullable: true }),
      num_points: int(s.num_points, `${f}.num_points`),
      nusc_visibility: vis === null ? null : int(vis, `${f}.visibility`, 0, 4),
      usable: usable ? 1 : 0,
      point_offset: offset,
      point_count: count,
    });
  });
  if (expectOffset !== totalPoints) throw new HttpError(400, 'invalid_samples', `Frames cover ${expectOffset} points, the file has ${totalPoints}.`);

  const ranges = samples.map((s) => s.range_xy);
  return {
    row: {
      id,
      bank_version: bankVersion,
      source_dataset: sourceDataset,
      instance_token: instanceToken,
      category,
      vn_class: normalizeClassName(t.vn_class),
      scene_token: optToken(t.scene_token, 'track.scene_token'),
      scene_name: optText(t.scene_name, 'track.scene_name', 64),
      num_frames: samples.length,
      num_usable: numUsable,
      longest_usable_run: bestRun,
      hz,
      l,
      w,
      h,
      speed_mean_mps: num(t.speed_mean_mps, 'track.speed_mean_mps', { min: 0, nullable: true }),
      path_length_m: num(t.path_length_m, 'track.path_length_m', { min: 0, nullable: true }),
      duration_s: num(t.duration_s, 'track.duration_s', { min: 0, nullable: true }),
      range_min: Math.min(...ranges),
      range_max: Math.max(...ranges),
      file_size: bin.byteLength,
      point_count: totalPoints,
    },
    samples,
    bin,
  };
}

// ---------------------------------------------------------------------------
// Storage
// ---------------------------------------------------------------------------

async function markFailed(env: Env, id: string): Promise<boolean> {
  const r = await env.DB.prepare(
    "UPDATE object_bank_tracks SET status = 'failed', updated_at = CURRENT_TIMESTAMP WHERE id = ? AND status = 'processing'",
  )
    .bind(id)
    .run();
  return (r.meta.changes ?? 0) === 1;
}

const SAMPLE_COLUMNS = [
  'track_id', 'frame_idx', 'timestamp_us', 'sample_data_token', 'annotation_token', 'interpolated', 'cx', 'cy', 'cz',
  'yaw', 'range_xy', 'view_angle', 'elevation', 'vx', 'vy', 'num_points', 'nusc_visibility', 'usable', 'point_offset', 'point_count',
] as const;

async function storeTrack(env: Env, p: ParsedTrack): Promise<TrackRow> {
  const bucket = requireBucket(env);
  const { row } = p;
  const key = `${ROOT_PREFIX}${row.bank_version}/${row.id}.bin`;

  // 1) Track row as 'processing' + every frame. D1 batch = one transaction: all frames or none.
  const insertTrack = env.DB.prepare(
    `INSERT INTO object_bank_tracks (id, bank_version, source_dataset, instance_token, category, vn_class, scene_token,
       scene_name, num_frames, num_usable, longest_usable_run, hz, l, w, h, speed_mean_mps, path_length_m, duration_s,
       range_min, range_max, r2_key, file_size, point_count, point_dimension, point_schema_json, coordinate_system,
       visibility, status)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'private', 'processing')`,
  ).bind(
    row.id, row.bank_version, row.source_dataset, row.instance_token, row.category, row.vn_class, row.scene_token,
    row.scene_name, row.num_frames, row.num_usable, row.longest_usable_run, row.hz, row.l, row.w, row.h,
    row.speed_mean_mps, row.path_length_m, row.duration_s, row.range_min, row.range_max, key, row.file_size,
    row.point_count, POINT_DIMENSION, JSON.stringify(['x', 'y', 'z', 'intensity', 'ring']), COORDINATE_SYSTEM,
  );
  const insertSample = env.DB.prepare(
    `INSERT INTO object_bank_track_samples (${SAMPLE_COLUMNS.join(', ')}) VALUES (${SAMPLE_COLUMNS.map(() => '?').join(', ')})`,
  );
  const sampleStmts = p.samples.map((s) => insertSample.bind(...SAMPLE_COLUMNS.map((c) => (c === 'track_id' ? row.id : s[c]))));
  try {
    await env.DB.batch([insertTrack, ...sampleStmts.slice(0, SAMPLE_BATCH)]);
    for (let i = SAMPLE_BATCH; i < sampleStmts.length; i += SAMPLE_BATCH) await env.DB.batch(sampleStmts.slice(i, i + SAMPLE_BATCH));
  } catch (e) {
    console.error('object_bank_tracks insert failed', row.id, e);
    await markFailed(env, row.id).catch(() => false);
    if (/constraint/i.test(String(e))) throw new HttpError(400, 'invalid_track', 'Track metadata violates a database constraint.');
    throw e;
  }

  // 2) File, verified; 3) flip to 'ready'.
  try {
    await bucket.put(key, p.bin, {
      httpMetadata: { contentType: 'application/octet-stream' },
      customMetadata: {
        track_id: row.id,
        encoding: 'float32le',
        point_schema: 'x,y,z,intensity,ring',
        intensity_scale: 'unit_0_1',
        coordinate_system: COORDINATE_SYSTEM,
      },
      sha256: toHex(await crypto.subtle.digest('SHA-256', p.bin)),
    });
    const head = await bucket.head(key);
    if (!head || head.size !== p.bin.byteLength) throw new Error('BIN verification failed');
    const r = await env.DB.prepare(
      "UPDATE object_bank_tracks SET status = 'ready', updated_at = CURRENT_TIMESTAMP WHERE id = ? AND status = 'processing'",
    )
      .bind(row.id)
      .run();
    if ((r.meta.changes ?? 0) !== 1) throw new Error('track left processing state during upload');
  } catch (e) {
    console.error('object_bank_tracks upload failed', row.id, e);
    try {
      if (await markFailed(env, row.id)) await bucket.delete(key);
    } catch (cleanup) {
      console.error('object_bank_tracks cleanup deferred to reconcile', row.id, cleanup);
    }
    throw new HttpError(502, 'storage_failed', 'Could not store the track. Please retry.');
  }
  return (await env.DB.prepare('SELECT * FROM object_bank_tracks WHERE id = ?').bind(row.id).first<TrackRow>())!;
}

// ---------------------------------------------------------------------------
// Access + views
// ---------------------------------------------------------------------------

const canSee = (c: Caller, row: TrackRow) => isAdmin(c) || (row.status === 'ready' && row.visibility === 'public');
const canDownload = (c: Caller, row: TrackRow) => canSee(c, row) && (row.status === 'ready' || (row.status === 'disabled' && isAdmin(c)));

async function loadVisible(env: Env, caller: Caller, id: string): Promise<TrackRow> {
  const row = await env.DB.prepare('SELECT * FROM object_bank_tracks WHERE id = ?').bind(id).first<TrackRow>();
  if (!row || !canSee(caller, row)) throw new HttpError(404, 'not_found', 'Track not found.');
  return row;
}

/** API view. Never exposes the R2 key. */
function trackView(row: TrackRow) {
  const { r2_key: _key, point_schema_json, ...rest } = row;
  return {
    ...rest,
    point_schema: JSON.parse(point_schema_json) as string[],
    intensity_scale: 'unit_0_1',
    points_url: `/api/object-bank-tracks/${row.id}/points`,
  };
}

function sampleView(s: SampleRow) {
  const { track_id: _t, interpolated, usable, ...rest } = s;
  return { ...rest, interpolated: interpolated === 1, usable: usable === 1 };
}

// ---------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------

async function listTracks(request: Request, env: Env, ctx: ObjectBankContext): Promise<Response> {
  const caller = await requireUser(ctx);
  const q = new URL(request.url).searchParams;
  const where = ["status = 'ready'"];
  const args: unknown[] = [];
  if (!(isAdmin(caller) && q.get('include_private') === '1')) where.push("visibility = 'public'");
  if (q.get('class_name')) {
    where.push('vn_class = ?');
    args.push(normalizeClassName(q.get('class_name')));
  }
  if (q.get('bank_version')) {
    where.push('bank_version = ?');
    args.push(q.get('bank_version'));
  }
  if (q.get('min_run')) {
    where.push('longest_usable_run >= ?');
    args.push(Math.max(0, Number.parseInt(q.get('min_run')!, 10) || 0));
  }
  const limit = Math.min(500, Math.max(1, Number.parseInt(q.get('limit') ?? '100', 10) || 100));
  const offset = Math.min(1_000_000, Math.max(0, Number.parseInt(q.get('offset') ?? '0', 10) || 0));
  const { results } = await env.DB.prepare(
    `SELECT * FROM object_bank_tracks WHERE ${where.join(' AND ')} ORDER BY vn_class, id LIMIT ? OFFSET ?`,
  )
    .bind(...args, limit + 1, offset)
    .all<TrackRow>();
  const more = results.length > limit;
  return json({ tracks: results.slice(0, limit).map(trackView), limit, offset, next_offset: more ? offset + limit : null });
}

async function getTrack(env: Env, ctx: ObjectBankContext, id: string): Promise<Response> {
  const caller = await requireUser(ctx);
  const row = await loadVisible(env, caller, id);
  const { results } = await env.DB.prepare('SELECT * FROM object_bank_track_samples WHERE track_id = ? ORDER BY frame_idx')
    .bind(id)
    .all<SampleRow>();
  return json({ track: trackView(row), samples: results.map(sampleView) });
}

async function getPoints(env: Env, ctx: ObjectBankContext, id: string): Promise<Response> {
  const caller = await requireUser(ctx);
  const row = await loadVisible(env, caller, id);
  if (!canDownload(caller, row)) throw new HttpError(404, 'not_found', 'Track not found.');
  const obj = await requireBucket(env).get(row.r2_key);
  if (!obj) {
    console.error('object_bank_tracks file missing in R2', id);
    throw new HttpError(500, 'file_missing', 'Stored file is missing.');
  }
  return new Response(obj.body, {
    headers: {
      'Content-Type': 'application/octet-stream',
      'Content-Length': String(obj.size),
      'Content-Disposition': `attachment; filename="${row.id}.bin"`,
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
      'X-Track-Id': row.id,
      'X-Point-Count': String(row.point_count),
      'X-Point-Schema': 'x,y,z,intensity,ring',
      'X-Coordinate-System': row.coordinate_system,
    },
  });
}

async function updateTrack(request: Request, env: Env, ctx: ObjectBankContext, id: string): Promise<Response> {
  const caller = await requireAdminOrService(request, env, ctx);
  const body = await ctx.readJson();
  if (!body) throw new HttpError(400, 'bad_request', 'Expected a JSON body.');
  const extra = Object.keys(body).find((k) => !['visibility', 'status', 'license_acknowledged'].includes(k));
  if (extra) throw new HttpError(400, 'immutable_field', `${extra} cannot change; tracks are immutable.`);
  const row = await loadVisible(env, caller, id);
  if (row.status !== 'ready' && row.status !== 'disabled')
    throw new HttpError(409, 'invalid_state', `Track is ${row.status} and cannot be edited.`);
  const visibility = body.visibility ?? row.visibility;
  if (visibility !== 'public' && visibility !== 'private') throw new HttpError(400, 'invalid_visibility', 'visibility must be public or private.');
  const status = body.status ?? row.status;
  if (status !== 'ready' && status !== 'disabled') throw new HttpError(400, 'invalid_status', 'status can only be ready or disabled.');
  if (visibility === 'public' && row.visibility !== 'public' && body.license_acknowledged !== true)
    throw new HttpError(400, 'license_ack_required', 'Confirm the dataset licence allows sharing (license_acknowledged: true).');
  const r = await env.DB.prepare(
    `UPDATE object_bank_tracks SET visibility = ?, status = ?, updated_at = CURRENT_TIMESTAMP
     WHERE id = ? AND status = ? AND updated_at = ?`,
  )
    .bind(visibility, status, id, row.status, row.updated_at)
    .run();
  if ((r.meta.changes ?? 0) !== 1) throw new HttpError(409, 'conflict', 'Track changed meanwhile; reload and retry.');
  const updated = await env.DB.prepare('SELECT * FROM object_bank_tracks WHERE id = ?').bind(id).first<TrackRow>();
  return json({ track: trackView(updated!) });
}

async function createTrack(request: Request, env: Env, ctx: ObjectBankContext): Promise<Response> {
  await requireAdminOrService(request, env, ctx);
  const body = await ctx.readJson();
  if (!body) throw new HttpError(400, 'bad_request', 'Expected a JSON body.');
  const parsed = parseCreate(body);

  const existing = await env.DB.prepare('SELECT * FROM object_bank_tracks WHERE id = ?').bind(parsed.row.id).first<TrackRow>();
  if (existing && existing.status !== 'failed') {
    if (existing.bank_version !== parsed.row.bank_version)
      throw new HttpError(409, 'version_conflict', `Track already stored in bank_version ${existing.bank_version}.`);
    return json({ track: trackView(existing), duplicate: true });
  }
  if (existing) {
    // A failed import is replaced: its file (if any) and frames go first.
    await requireBucket(env).delete(existing.r2_key);
    await env.DB.batch([
      env.DB.prepare('DELETE FROM object_bank_track_samples WHERE track_id = ?').bind(existing.id),
      env.DB.prepare("DELETE FROM object_bank_tracks WHERE id = ? AND status = 'failed'").bind(existing.id),
    ]);
  }
  const row = await storeTrack(env, parsed);
  return json({ track: trackView(row) }, 201);
}

async function reconcile(request: Request, env: Env, ctx: ObjectBankContext): Promise<Response> {
  await requireAdminOrService(request, env, ctx);
  const bucket = requireBucket(env);
  const stale = await env.DB.prepare(
    `SELECT id FROM object_bank_tracks WHERE status = 'processing' AND updated_at < datetime('now', ?) LIMIT 100`,
  )
    .bind(`-${STALE_PROCESSING_MINUTES} minutes`)
    .all<{ id: string }>();
  let failed = 0;
  for (const { id } of stale.results) if (await markFailed(env, id)) failed++;
  const toClean = await env.DB.prepare("SELECT r2_key FROM object_bank_tracks WHERE status = 'failed' LIMIT 500").all<{ r2_key: string }>();
  if (toClean.results.length) await bucket.delete(toClean.results.map((r) => r.r2_key));
  return json({ marked_failed: failed, failed_rows_cleaned: toClean.results.length });
}

// ---------------------------------------------------------------------------
// Router
// ---------------------------------------------------------------------------

/** Returns null when the path is not a track route. */
export async function handleObjectBankTracks(request: Request, env: Env, ctx: ObjectBankContext): Promise<Response | null> {
  const { pathname } = new URL(request.url);
  const m = request.method;
  try {
    if (pathname === '/api/object-bank-tracks') return m === 'GET' ? await listTracks(request, env, ctx) : null;
    if (pathname === '/api/admin/object-bank-tracks' && m === 'POST') return await createTrack(request, env, ctx);
    if (pathname === '/api/admin/object-bank-tracks/reconcile' && m === 'POST') return await reconcile(request, env, ctx);
    const match = pathname.match(TRACK_PATH_RE);
    if (!match) return null;
    const id = match[1];
    if (!match[2] && m === 'GET') return await getTrack(env, ctx, id);
    if (!match[2] && m === 'PATCH') return await updateTrack(request, env, ctx, id);
    if (match[2] === '/points' && m === 'GET') return await getPoints(env, ctx, id);
    return null;
  } catch (e) {
    if (e instanceof HttpError) return errorResponse(e);
    throw e;
  }
}
