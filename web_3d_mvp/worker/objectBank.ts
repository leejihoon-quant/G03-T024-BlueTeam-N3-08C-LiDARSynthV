/**
 * Object Bank API: a library of LiDAR objects (points inside a labelled cuboid, stored in
 * object-local coordinates). Metadata in D1 table `object_bank` (migrations/0004_object_bank.sql),
 * points as headerless float32 LE x,y,z,intensity BIN files in the private R2 bucket `R2_BUCKET`.
 *
 *   GET   /api/object-bank                    list ready objects the caller may see
 *   GET   /api/object-bank/catalog            compact list of every ready object the caller may see
 *         (own + public), with the scan pose the Studio needs to insert it. ?class_name=
 *         ?scope=all|mine|public|system &class_name= &source_type= &status= (scope=mine only)
 *         &include_private=1 (admin only) &limit=1..100 &offset=
 *   POST  /api/object-bank                    create a user object from a user-labelled cuboid
 *   GET   /api/object-bank/:id                metadata
 *   PATCH /api/object-bank/:id                { name?, visibility?, status?: 'ready'|'disabled', license_acknowledged? }
 *   DELETE /api/object-bank/:id               owner only, user objects only: removes the row and its files.
 *                                             System (dataset) objects can never be deleted, not even by an admin.
 *   GET   /api/object-bank/:id/points         BIN, streamed through the Worker after an access check
 *   GET   /api/object-bank/:id/thumbnail      WEBP, same access check
 *   POST  /api/admin/object-bank              create a system (dataset) object. Admin session or
 *                                             `Authorization: Bearer <OBJECT_BANK_SERVICE_TOKEN>`
 *   POST  /api/admin/object-bank/reconcile    admin/service: fail stale 'processing' rows, remove their files
 *
 * Create body (JSON; requiring application/json also blocks cross-site form posts):
 *   {
 *     name?, class_name, source_type? ('user_manual'|'user_prelabel'|'user_ai'; user route only),
 *     source_dataset? (required on the admin route), source_annotation_id?, source_point_cloud_id?,
 *     box: { cx, cy, cz, dx, dy, dz, yaw },     // source LiDAR frame, metres / radians; dx = length (local X)
 *     points_b64,                               // float32 LE, same frame as box, `input_dimension` floats/point
 *     input_dimension?: 4 | 5,                  // 5 = nuScenes x,y,z,intensity,ring: ring is dropped
 *     margin?: 0..0.5,                          // metres added to each half-extent when cropping
 *     original_yaw?: null,                      // admin route only: yaw in the source LiDAR frame is unknown
 *     thumbnail_webp_b64?
 *   }
 * The server, not the client, crops the points to the oriented box and moves them to the object
 * frame, so stored geometry always matches the stored cuboid. user_id always comes from the session.
 *
 * Intensity: stored normalised to [0, 1], the Studio's convention. Input outside [0, 1] is rejected;
 * raw nuScenes intensity (0..255) is divided by 255 by python_pipeline/extract_object_bank.py.
 *
 * D1 and R2 share no transaction. Order: insert 'processing' -> upload -> verify -> mark 'ready'.
 * On failure the row is marked 'failed' and its files deleted; rows left in 'processing' by a crash
 * are cleaned by the reconcile route. Objects are never hard-deleted ('disabled' instead) and their
 * geometry never changes: a new geometry is a new object id.
 */
import type { Env } from './index';

export interface ObjectBankUser {
  id: string;
  role: 'user' | 'admin';
}

export interface ObjectBankContext {
  getUser: () => Promise<ObjectBankUser | null>;
  readJson: () => Promise<Record<string, unknown> | null>;
}

interface ObjectRow {
  id: string;
  user_id: string | null;
  name: string;
  class_name: string;
  source_type: SourceType;
  source_dataset: string | null;
  source_point_cloud_id: string | null;
  source_annotation_id: string | null;
  r2_key: string;
  thumbnail_key: string | null;
  file_size: number;
  point_count: number;
  point_dimension: number;
  point_schema_json: string;
  length: number;
  width: number;
  height: number;
  original_distance: number | null;
  original_yaw: number | null;
  original_view_angle: number | null;
  original_center_z: number | null;
  coordinate_system: string;
  visibility: 'public' | 'private';
  status: 'processing' | 'ready' | 'failed' | 'disabled';
  created_at: string;
  updated_at: string;
}

type SourceType = 'dataset' | 'user_manual' | 'user_prelabel' | 'user_ai';
const USER_SOURCE_TYPES: SourceType[] = ['user_manual', 'user_prelabel', 'user_ai'];
const ALL_SOURCE_TYPES: SourceType[] = ['dataset', ...USER_SOURCE_TYPES];
const STATUSES = ['processing', 'ready', 'failed', 'disabled'] as const;

const ROOT_PREFIX = 'object-bank/';
const POINT_DIMENSION = 4;
const STRIDE_BYTES = POINT_DIMENSION * 4;
const COORDINATE_SYSTEM = 'object_local_z_up';

const MAX_INPUT_POINTS = 300_000;
const MAX_OBJECT_POINTS = 200_000;
const MAX_BOX_SIDE_M = 30;
const MAX_CENTER_ABS_M = 1000;
const MAX_MARGIN_M = 0.5;
const MAX_THUMBNAIL_BYTES = 256 * 1024;
const MAX_TEXT = 128;
const STALE_PROCESSING_MINUTES = 15;
const MIN_SERVICE_TOKEN_LENGTH = 32;
/** Float slack so a point exactly on a face is kept after the rotation round-trip. */
const CONTAIN_EPS = 1e-4;

/** Canonical class slugs; aliases map Studio / common names onto them. */
const CLASS_ALIASES: Record<string, string> = {
  motorbike: 'motorcycle',
  scooter: 'motorcycle',
  moped: 'motorcycle',
  bike: 'bicycle',
  cyclist: 'bicycle',
  person: 'pedestrian',
  human: 'pedestrian',
};
const CLASS_RE = /^[a-z][a-z0-9_]{0,31}$/;
const SAFE_ID_RE = /^[A-Za-z0-9-]{1,64}$/;
const OBJECT_PATH_RE = /^\/api\/object-bank\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(\/points|\/thumbnail)?$/i;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });

export const errorResponse = (e: HttpError): Response => json({ error: { code: e.code, message: e.message } }, e.status);

const notFound = () => new HttpError(404, 'not_found', 'Object not found.');

export function fromB64(s: string, field: string): Uint8Array {
  try {
    const std = s.replace(/-/g, '+').replace(/_/g, '/').replace(/\s+/g, '');
    const bin = atob(std + '='.repeat((4 - (std.length % 4)) % 4));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    throw new HttpError(400, 'invalid_base64', `${field} is not valid base64.`);
  }
}

export const toHex = (buf: ArrayBuffer): string => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');

function timingSafeEqualStr(a: string, b: string): boolean {
  const x = new TextEncoder().encode(a);
  const y = new TextEncoder().encode(b);
  if (x.length !== y.length) return false;
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

const normalizeYaw = (a: number): number => {
  const t = Math.atan2(Math.sin(a), Math.cos(a));
  return t === -Math.PI ? Math.PI : t;
};

export function optText(v: unknown, field: string, max = MAX_TEXT): string | null {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v !== 'string') throw new HttpError(400, 'invalid_field', `${field} must be a string.`);
  const s = v.trim();
  if (!s || s.length > max) throw new HttpError(400, 'invalid_field', `${field} must be 1–${max} characters.`);
  return s;
}

export function normalizeClassName(v: unknown): string {
  if (typeof v !== 'string') throw new HttpError(400, 'invalid_class', 'class_name is required.');
  let s = v.trim().toLowerCase().replace(/[\s-]+/g, '_');
  s = CLASS_ALIASES[s] ?? s;
  if (!CLASS_RE.test(s)) throw new HttpError(400, 'invalid_class', 'class_name must be a slug: a-z, 0-9, _ (max 32).');
  return s;
}

export interface Box {
  cx: number;
  cy: number;
  cz: number;
  dx: number;
  dy: number;
  dz: number;
  yaw: number;
}

function parseBox(v: unknown): Box {
  if (!v || typeof v !== 'object') throw new HttpError(400, 'invalid_box', 'box is required.');
  const b = v as Record<string, unknown>;
  const out = {} as Box;
  for (const k of ['cx', 'cy', 'cz', 'dx', 'dy', 'dz', 'yaw'] as const) {
    const n = b[k];
    if (typeof n !== 'number' || !Number.isFinite(n)) throw new HttpError(400, 'invalid_box', `box.${k} must be a finite number.`);
    out[k] = n;
  }
  for (const k of ['dx', 'dy', 'dz'] as const) {
    if (!(out[k] > 0 && out[k] <= MAX_BOX_SIDE_M))
      throw new HttpError(400, 'invalid_box', `box.${k} must be in (0, ${MAX_BOX_SIDE_M}] metres.`);
  }
  for (const k of ['cx', 'cy', 'cz'] as const) {
    if (Math.abs(out[k]) > MAX_CENTER_ABS_M) throw new HttpError(400, 'invalid_box', `box.${k} is out of range.`);
  }
  return out;
}

/**
 * Validates every input point, keeps those inside the oriented box (+margin) and returns them in
 * object-local coordinates: p' = Rz(-yaw) (p - c). Output: float32 LE x,y,z,intensity.
 */
export function extractObjectPoints(
  bytes: Uint8Array,
  inputDim: number,
  box: Box,
  margin: number,
): { bin: ArrayBuffer; count: number } {
  const inStride = inputDim * 4;
  if (bytes.byteLength === 0 || bytes.byteLength % inStride !== 0)
    throw new HttpError(400, 'invalid_points', `points byte length must be a non-zero multiple of ${inStride}.`);
  const n = bytes.byteLength / inStride;
  if (n > MAX_INPUT_POINTS) throw new HttpError(413, 'too_many_points', `At most ${MAX_INPUT_POINTS} input points.`);

  const src = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out = new DataView(new ArrayBuffer(Math.min(n, MAX_OBJECT_POINTS) * STRIDE_BYTES));
  const c = Math.cos(box.yaw);
  const s = Math.sin(box.yaw);
  const hx = box.dx / 2 + margin + CONTAIN_EPS;
  const hy = box.dy / 2 + margin + CONTAIN_EPS;
  const hz = box.dz / 2 + margin + CONTAIN_EPS;
  let count = 0;

  for (let i = 0; i < n; i++) {
    const o = i * inStride;
    const x = src.getFloat32(o, true);
    const y = src.getFloat32(o + 4, true);
    const z = src.getFloat32(o + 8, true);
    const it = src.getFloat32(o + 12, true);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z) || !Number.isFinite(it))
      throw new HttpError(400, 'non_finite_point', `Point ${i} has a NaN or infinite value.`);
    if (it < 0 || it > 1)
      throw new HttpError(400, 'unsupported_intensity', 'Intensity must be normalised to [0, 1] (raw 0..255 / 255).');

    const px = x - box.cx;
    const py = y - box.cy;
    const lx = c * px + s * py;
    const ly = -s * px + c * py;
    const lz = z - box.cz;
    if (Math.abs(lx) > hx || Math.abs(ly) > hy || Math.abs(lz) > hz) continue;

    if (count >= MAX_OBJECT_POINTS) throw new HttpError(413, 'too_many_points', `At most ${MAX_OBJECT_POINTS} points inside one object.`);
    const w = count * STRIDE_BYTES;
    out.setFloat32(w, lx, true);
    out.setFloat32(w + 4, ly, true);
    out.setFloat32(w + 8, lz, true);
    out.setFloat32(w + 12, it, true);
    count++;
  }
  if (count === 0) throw new HttpError(422, 'no_points_in_box', 'No points fall inside the cuboid.');
  return { bin: out.buffer.slice(0, count * STRIDE_BYTES), count };
}

function parseThumbnail(v: unknown): Uint8Array | null {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v !== 'string') throw new HttpError(400, 'invalid_thumbnail', 'thumbnail_webp_b64 must be a string.');
  const b = fromB64(v, 'thumbnail_webp_b64');
  const ascii = (from: number, to: number) => String.fromCharCode(...b.subarray(from, to));
  if (b.length < 12 || ascii(0, 4) !== 'RIFF' || ascii(8, 12) !== 'WEBP')
    throw new HttpError(400, 'invalid_thumbnail', 'Thumbnail must be a WEBP image.');
  if (b.length > MAX_THUMBNAIL_BYTES) throw new HttpError(413, 'thumbnail_too_large', 'Thumbnail is larger than 256 KB.');
  return b;
}

interface ParsedCreate {
  name: string;
  className: string;
  box: Box;
  bin: ArrayBuffer;
  count: number;
  thumbnail: Uint8Array | null;
  sourceAnnotationId: string | null;
  sourceDataset: string | null;
}

function parseCreateBody(body: Record<string, unknown>): ParsedCreate {
  const className = normalizeClassName(body.class_name);
  const box = parseBox(body.box);
  const inputDim = body.input_dimension ?? 4;
  if (inputDim !== 4 && inputDim !== 5) throw new HttpError(400, 'invalid_points', 'input_dimension must be 4 or 5.');
  const margin = body.margin ?? 0;
  if (typeof margin !== 'number' || !(margin >= 0 && margin <= MAX_MARGIN_M))
    throw new HttpError(400, 'invalid_margin', `margin must be in [0, ${MAX_MARGIN_M}] metres.`);
  if (typeof body.points_b64 !== 'string' || !body.points_b64)
    throw new HttpError(400, 'invalid_points', 'points_b64 is required.');
  const { bin, count } = extractObjectPoints(fromB64(body.points_b64, 'points_b64'), inputDim, box, margin);
  const sourceAnnotationId = optText(body.source_annotation_id, 'source_annotation_id');
  const name = optText(body.name, 'name', 120) ?? `${className} ${(sourceAnnotationId ?? crypto.randomUUID()).slice(0, 8)}`;
  return {
    name,
    className,
    box,
    bin,
    count,
    thumbnail: parseThumbnail(body.thumbnail_webp_b64),
    sourceAnnotationId,
    sourceDataset: optText(body.source_dataset, 'source_dataset'),
  };
}

// ---------------------------------------------------------------------------
// Storage: D1 row + R2 files, with compensation on partial failure
// ---------------------------------------------------------------------------

function objectKeys(id: string, owner: { userId: string } | { className: string }): { bin: string; thumb: string } {
  let base: string;
  if ('userId' in owner) {
    if (!SAFE_ID_RE.test(owner.userId)) throw new HttpError(400, 'invalid_user', 'Invalid user id.');
    base = `${ROOT_PREFIX}users/${owner.userId}/${id}`;
  } else {
    if (!CLASS_RE.test(owner.className)) throw new HttpError(400, 'invalid_class', 'Invalid class.');
    base = `${ROOT_PREFIX}system/${owner.className}/${id}`;
  }
  return { bin: `${base}.bin`, thumb: `${base}.webp` };
}

export function requireBucket(env: Env): R2Bucket {
  if (!env.R2_BUCKET) throw new HttpError(503, 'storage_not_configured', 'Object storage (R2_BUCKET) is not configured.');
  return env.R2_BUCKET;
}

async function deleteFiles(bucket: R2Bucket, row: Pick<ObjectRow, 'r2_key' | 'thumbnail_key'>): Promise<void> {
  await bucket.delete(row.thumbnail_key ? [row.r2_key, row.thumbnail_key] : [row.r2_key]);
}

/** Marks a 'processing' row failed. Returns true only if this call made that transition. */
async function markFailed(env: Env, id: string): Promise<boolean> {
  const r = await env.DB.prepare(
    "UPDATE object_bank SET status = 'failed', updated_at = CURRENT_TIMESTAMP WHERE id = ? AND status = 'processing'",
  )
    .bind(id)
    .run();
  return (r.meta.changes ?? 0) === 1;
}

async function storeObject(
  env: Env,
  p: ParsedCreate & {
    userId: string | null;
    sourceType: SourceType;
    sourcePointCloudId: string | null;
    /** null = yaw in the source LiDAR frame is unknown (stored as NULL); omitted = taken from the box. */
    originalYaw?: number | null;
  },
): Promise<ObjectRow> {
  const bucket = requireBucket(env);
  const id = crypto.randomUUID();
  const keys = objectKeys(id, p.userId ? { userId: p.userId } : { className: p.className });
  const thumbKey = p.thumbnail ? keys.thumb : null;
  const { box } = p;

  // 1) Metadata first, as 'processing': the row is the record of which files may exist.
  try {
    await env.DB.prepare(
      `INSERT INTO object_bank (id, user_id, name, class_name, source_type, source_dataset, source_point_cloud_id,
         source_annotation_id, r2_key, thumbnail_key, file_size, point_count, point_dimension, point_schema_json,
         length, width, height, original_distance, original_yaw, original_view_angle, original_center_z,
         coordinate_system, visibility, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'private', 'processing')`,
    )
      .bind(
        id,
        p.userId,
        p.name,
        p.className,
        p.sourceType,
        p.sourceDataset,
        p.sourcePointCloudId,
        p.sourceAnnotationId,
        keys.bin,
        thumbKey,
        p.bin.byteLength,
        p.count,
        POINT_DIMENSION,
        JSON.stringify(['x', 'y', 'z', 'intensity']),
        box.dx,
        box.dy,
        box.dz,
        Math.hypot(box.cx, box.cy, box.cz),
        p.originalYaw === undefined ? normalizeYaw(box.yaw) : p.originalYaw,
        // View angle = heading relative to the line of sight; it survives any rotation of the source frame.
        normalizeYaw(box.yaw - Math.atan2(box.cy, box.cx)),
        // Unknown pose (original_yaw: null) means the box is a reconstruction: its height is not real.
        p.originalYaw === null ? null : box.cz,
        COORDINATE_SYSTEM,
      )
      .run();
  } catch (e) {
    console.error('object_bank insert failed', e);
    if (/constraint/i.test(String(e))) throw new HttpError(400, 'invalid_object', 'Object metadata violates a database constraint.');
    throw e;
  }

  // 2) Files, verified; 3) flip to 'ready'.
  try {
    await bucket.put(keys.bin, p.bin, {
      httpMetadata: { contentType: 'application/octet-stream' },
      customMetadata: {
        object_id: id,
        encoding: 'float32le',
        point_schema: 'x,y,z,intensity',
        intensity_scale: 'unit_0_1',
        coordinate_system: COORDINATE_SYSTEM,
      },
      sha256: toHex(await crypto.subtle.digest('SHA-256', p.bin)), // R2 rejects the write if bytes differ
    });
    const head = await bucket.head(keys.bin);
    if (!head || head.size !== p.bin.byteLength) throw new Error('BIN verification failed');

    if (p.thumbnail && thumbKey) {
      await bucket.put(thumbKey, p.thumbnail, {
        httpMetadata: { contentType: 'image/webp' },
        customMetadata: { object_id: id },
      });
      const th = await bucket.head(thumbKey);
      if (!th || th.size !== p.thumbnail.byteLength) throw new Error('thumbnail verification failed');
    }

    const r = await env.DB.prepare(
      "UPDATE object_bank SET status = 'ready', updated_at = CURRENT_TIMESTAMP WHERE id = ? AND status = 'processing'",
    )
      .bind(id)
      .run();
    if ((r.meta.changes ?? 0) !== 1) throw new Error('row left processing state during upload');
  } catch (e) {
    console.error('object_bank upload failed', id, e);
    // Delete files only after winning the processing -> failed transition, so a row that did
    // become 'ready' (e.g. the UPDATE succeeded but its reply was lost) never loses its files.
    // If this also fails, the row stays 'processing' and the reconcile route cleans it up later.
    try {
      if (await markFailed(env, id)) await deleteFiles(bucket, { r2_key: keys.bin, thumbnail_key: thumbKey });
    } catch (cleanup) {
      console.error('object_bank cleanup deferred to reconcile', id, cleanup);
    }
    throw new HttpError(502, 'storage_failed', 'Could not store the object. Please retry.');
  }

  return (await env.DB.prepare('SELECT * FROM object_bank WHERE id = ?').bind(id).first<ObjectRow>())!;
}

// ---------------------------------------------------------------------------
// Access control
// ---------------------------------------------------------------------------

export type Caller = { kind: 'user'; user: ObjectBankUser } | { kind: 'service' };

export const isAdmin = (c: Caller) => c.kind === 'service' || c.user.role === 'admin';
const isOwner = (c: Caller, row: ObjectRow) => c.kind === 'user' && row.user_id !== null && row.user_id === c.user.id;

/** Visible = admin, owner, or a ready object shared inside the app. Hidden objects answer 404. */
const canSee = (c: Caller, row: ObjectRow) =>
  isAdmin(c) || isOwner(c, row) || (row.status === 'ready' && row.visibility === 'public');

const canDownload = (c: Caller, row: ObjectRow) =>
  canSee(c, row) && (row.status === 'ready' || (row.status === 'disabled' && (isAdmin(c) || isOwner(c, row))));

const canEdit = (c: Caller, row: ObjectRow) => (row.source_type === 'dataset' ? isAdmin(c) : isOwner(c, row) || isAdmin(c));

export async function requireUser(ctx: ObjectBankContext): Promise<Caller> {
  const user = await ctx.getUser();
  if (!user) throw new HttpError(401, 'unauthenticated', 'Not signed in.');
  return { kind: 'user', user };
}

/** Admin session, or the service token used by the dataset importer. */
export async function requireAdminOrService(request: Request, env: Env, ctx: ObjectBankContext): Promise<Caller> {
  const auth = request.headers.get('Authorization');
  if (auth) {
    const token = auth.match(/^Bearer\s+(.+)$/i)?.[1]?.trim() ?? '';
    const expected = env.OBJECT_BANK_SERVICE_TOKEN ?? '';
    if (expected.length >= MIN_SERVICE_TOKEN_LENGTH && timingSafeEqualStr(token, expected)) return { kind: 'service' };
    throw new HttpError(401, 'invalid_token', 'Invalid service token.');
  }
  const caller = await requireUser(ctx);
  if (!isAdmin(caller)) throw new HttpError(403, 'forbidden', 'Admin only.');
  return caller;
}

async function loadVisible(env: Env, caller: Caller, id: string): Promise<ObjectRow> {
  const row = await env.DB.prepare('SELECT * FROM object_bank WHERE id = ?').bind(id).first<ObjectRow>();
  if (!row || !canSee(caller, row)) throw notFound();
  return row;
}

/** API view. Never exposes R2 keys; other users' ids are hidden. */
function view(c: Caller, row: ObjectRow) {
  const mine = isOwner(c, row);
  const privileged = mine || isAdmin(c);
  return {
    id: row.id,
    name: row.name,
    class_name: row.class_name,
    source_type: row.source_type,
    source_dataset: row.source_dataset,
    source_annotation_id: row.source_annotation_id,
    source_point_cloud_id: privileged ? row.source_point_cloud_id : null,
    owner: row.user_id === null ? 'system' : mine ? 'me' : 'other',
    user_id: privileged ? row.user_id : null,
    file_size: row.file_size,
    point_count: row.point_count,
    point_dimension: row.point_dimension,
    point_schema: JSON.parse(row.point_schema_json) as string[],
    intensity_scale: 'unit_0_1',
    length: row.length,
    width: row.width,
    height: row.height,
    original_distance: row.original_distance,
    original_yaw: row.original_yaw,
    original_view_angle: row.original_view_angle,
    original_center_z: row.original_center_z,
    coordinate_system: row.coordinate_system,
    visibility: row.visibility,
    status: row.status,
    created_at: row.created_at,
    updated_at: row.updated_at,
    points_url: `/api/object-bank/${row.id}/points`,
    thumbnail_url: row.thumbnail_key ? `/api/object-bank/${row.id}/thumbnail` : null,
  };
}

// ---------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------

async function listObjects(request: Request, env: Env, ctx: ObjectBankContext): Promise<Response> {
  const caller = await requireUser(ctx);
  const userId = caller.kind === 'user' ? caller.user.id : '';
  const q = new URL(request.url).searchParams;
  const scope = q.get('scope') ?? 'all';
  const where: string[] = [];
  const args: unknown[] = [];

  if (scope === 'mine') {
    const status = q.get('status') ?? 'ready';
    if (!(STATUSES as readonly string[]).includes(status)) throw new HttpError(400, 'invalid_status', 'Unknown status.');
    where.push('user_id = ?', 'status = ?');
    args.push(userId, status);
  } else if (scope === 'public') {
    where.push("status = 'ready'", "visibility = 'public'");
  } else if (scope === 'system') {
    where.push("source_type = 'dataset'", "status = 'ready'");
    if (!(isAdmin(caller) && q.get('include_private') === '1')) where.push("visibility = 'public'");
  } else if (scope === 'all') {
    where.push("status = 'ready'");
    if (!(isAdmin(caller) && q.get('include_private') === '1')) {
      where.push("(user_id = ? OR visibility = 'public')");
      args.push(userId);
    }
  } else {
    throw new HttpError(400, 'invalid_scope', 'scope must be all, mine, public or system.');
  }

  if (q.get('class_name')) {
    where.push('class_name = ?');
    args.push(normalizeClassName(q.get('class_name')));
  }
  const sourceType = q.get('source_type');
  if (sourceType) {
    if (!ALL_SOURCE_TYPES.includes(sourceType as SourceType)) throw new HttpError(400, 'invalid_source_type', 'Unknown source_type.');
    where.push('source_type = ?');
    args.push(sourceType);
  }

  const limit = Math.min(100, Math.max(1, Number.parseInt(q.get('limit') ?? '50', 10) || 50));
  const offset = Math.min(10_000, Math.max(0, Number.parseInt(q.get('offset') ?? '0', 10) || 0));
  const { results } = await env.DB.prepare(
    `SELECT * FROM object_bank WHERE ${where.join(' AND ')} ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`,
  )
    .bind(...args, limit + 1, offset)
    .all<ObjectRow>();
  const more = results.length > limit;
  return json({
    objects: results.slice(0, limit).map((r) => view(caller, r)),
    limit,
    offset,
    next_offset: more ? offset + limit : null,
  });
}

const CATALOG_MAX = 20_000;

/**
 * Everything the Studio needs to choose an object for insertion, in one request: the caller's own
 * ready objects plus the public ones (system bank). Points are fetched per object from /points.
 */
async function catalog(request: Request, env: Env, ctx: ObjectBankContext): Promise<Response> {
  const caller = await requireUser(ctx);
  const userId = caller.kind === 'user' ? caller.user.id : '';
  const q = new URL(request.url).searchParams;
  const where = ["status = 'ready'", "(user_id = ? OR visibility = 'public')"];
  const args: unknown[] = [userId];
  if (q.get('class_name')) {
    where.push('class_name = ?');
    args.push(normalizeClassName(q.get('class_name')));
  }
  const { results } = await env.DB.prepare(
    `SELECT id, user_id, name, class_name, source_type, source_annotation_id, point_count, length, width, height,
            original_distance, original_view_angle, original_center_z
       FROM object_bank WHERE ${where.join(' AND ')} ORDER BY source_type = 'dataset', created_at DESC LIMIT ?`,
  )
    .bind(...args, CATALOG_MAX + 1)
    .all<Pick<ObjectRow, 'id' | 'user_id' | 'name' | 'class_name' | 'source_type' | 'source_annotation_id' | 'point_count' | 'length' | 'width' | 'height' | 'original_distance' | 'original_view_angle' | 'original_center_z'>>();
  return json({
    objects: results.slice(0, CATALOG_MAX).map((r) => ({
      id: r.id,
      name: r.name,
      class_name: r.class_name,
      source_type: r.source_type,
      owner: r.user_id === null ? 'system' : r.user_id === userId ? 'me' : 'other',
      // Dataset annotation ids let labels saved against the old static bank find their object.
      source_annotation_id: r.source_type === 'dataset' ? r.source_annotation_id : null,
      point_count: r.point_count,
      length: r.length,
      width: r.width,
      height: r.height,
      original_distance: r.original_distance,
      original_view_angle: r.original_view_angle,
      original_center_z: r.original_center_z,
    })),
    truncated: results.length > CATALOG_MAX,
  });
}

async function createUserObject(_request: Request, env: Env, ctx: ObjectBankContext): Promise<Response> {
  const caller = await requireUser(ctx);
  if (caller.kind !== 'user') throw new HttpError(403, 'forbidden', 'User session required.');
  const body = await ctx.readJson();
  if (!body) throw new HttpError(400, 'bad_request', 'Expected a JSON body.');

  const sourceType = (body.source_type ?? 'user_manual') as SourceType;
  if (!USER_SOURCE_TYPES.includes(sourceType))
    throw new HttpError(400, 'invalid_source_type', 'source_type must be user_manual, user_prelabel or user_ai.');

  // The source point cloud, if cited, must belong to the caller (the composite FK enforces it too).
  const sourcePointCloudId = optText(body.source_point_cloud_id, 'source_point_cloud_id');
  if (sourcePointCloudId) {
    const src = await env.DB.prepare(
      "SELECT id FROM point_cloud_files WHERE id = ? AND user_id = ? AND status = 'ready'",
    )
      .bind(sourcePointCloudId, caller.user.id)
      .first();
    if (!src) throw new HttpError(404, 'source_not_found', 'Source point cloud not found.');
  }

  const parsed = parseCreateBody(body);
  const row = await storeObject(env, { ...parsed, userId: caller.user.id, sourceType, sourcePointCloudId });
  return json({ object: view(caller, row) }, 201);
}

async function createSystemObject(request: Request, env: Env, ctx: ObjectBankContext): Promise<Response> {
  const caller = await requireAdminOrService(request, env, ctx);
  const body = await ctx.readJson();
  if (!body) throw new HttpError(400, 'bad_request', 'Expected a JSON body.');
  const sourceDataset = optText(body.source_dataset, 'source_dataset');
  const sourceAnnotationId = optText(body.source_annotation_id, 'source_annotation_id');
  if (!sourceDataset || !sourceAnnotationId)
    throw new HttpError(400, 'invalid_source', 'source_dataset and source_annotation_id are required for dataset objects.');

  // Idempotent import: the same annotation of the same dataset is stored once.
  const existing = await env.DB.prepare(
    `SELECT * FROM object_bank WHERE source_type = 'dataset' AND source_dataset = ? AND source_annotation_id = ?
       AND status IN ('processing', 'ready', 'disabled') LIMIT 1`,
  )
    .bind(sourceDataset, sourceAnnotationId)
    .first<ObjectRow>();
  if (existing) return json({ object: view(caller, existing), duplicate: true });

  const parsed = parseCreateBody(body);
  // `original_yaw: null`: the source only kept the object's pose relative to the beam, so its yaw in
  // the original LiDAR frame is unknown. Store NULL rather than the yaw of the reconstruction box.
  if (body.original_yaw !== undefined && body.original_yaw !== null)
    throw new HttpError(400, 'invalid_field', 'original_yaw may only be null (unknown); otherwise it comes from box.yaw.');
  // Always private on creation: sharing needs an admin PATCH that acknowledges the dataset licence.
  const row = await storeObject(env, {
    ...parsed,
    userId: null,
    sourceType: 'dataset',
    sourcePointCloudId: null,
    ...(body.original_yaw === null ? { originalYaw: null } : {}),
  });
  return json({ object: view(caller, row) }, 201);
}

const IMMUTABLE_FIELDS = [
  'class_name', 'source_type', 'source_dataset', 'source_point_cloud_id', 'source_annotation_id', 'user_id',
  'r2_key', 'thumbnail_key', 'file_size', 'point_count', 'point_dimension', 'point_schema_json', 'length',
  'width', 'height', 'original_distance', 'original_yaw', 'original_view_angle', 'original_center_z', 'coordinate_system', 'box', 'points_b64',
];

async function updateObject(env: Env, ctx: ObjectBankContext, id: string): Promise<Response> {
  const caller = await requireUser(ctx);
  const body = await ctx.readJson();
  if (!body) throw new HttpError(400, 'bad_request', 'Expected a JSON body.');
  const locked = IMMUTABLE_FIELDS.find((k) => k in body);
  if (locked) throw new HttpError(400, 'immutable_field', `${locked} cannot change; create a new object instead.`);

  const row = await loadVisible(env, caller, id);
  if (!canEdit(caller, row)) throw new HttpError(403, 'forbidden', 'You cannot edit this object.');
  if (row.status !== 'ready' && row.status !== 'disabled')
    throw new HttpError(409, 'invalid_state', `Object is ${row.status} and cannot be edited.`);

  const name = body.name === undefined ? row.name : optText(body.name, 'name', 120);
  if (!name) throw new HttpError(400, 'invalid_field', 'name cannot be empty.');
  const visibility = body.visibility ?? row.visibility;
  if (visibility !== 'public' && visibility !== 'private') throw new HttpError(400, 'invalid_visibility', 'visibility must be public or private.');
  const status = body.status ?? row.status;
  if (status !== 'ready' && status !== 'disabled') throw new HttpError(400, 'invalid_status', 'status can only be ready or disabled.');
  if (row.source_type === 'dataset' && visibility === 'public' && row.visibility !== 'public' && body.license_acknowledged !== true)
    throw new HttpError(400, 'license_ack_required', 'Confirm the dataset licence allows sharing (license_acknowledged: true).');

  const r = await env.DB.prepare(
    `UPDATE object_bank SET name = ?, visibility = ?, status = ?, updated_at = CURRENT_TIMESTAMP
     WHERE id = ? AND status = ? AND updated_at = ?`,
  )
    .bind(name, visibility, status, id, row.status, row.updated_at)
    .run();
  if ((r.meta.changes ?? 0) !== 1) throw new HttpError(409, 'conflict', 'Object changed meanwhile; reload and retry.');
  const updated = await env.DB.prepare('SELECT * FROM object_bank WHERE id = ?').bind(id).first<ObjectRow>();
  return json({ object: view(caller, updated!) });
}

/**
 * Hard-deletes a user's own custom object. Nothing references object_bank rows yet (scene_insertions
 * is out of scope); once it exists, referenced objects must be disabled instead of deleted.
 */
async function deleteObject(env: Env, ctx: ObjectBankContext, id: string): Promise<Response> {
  const caller = await requireUser(ctx);
  const row = await loadVisible(env, caller, id);
  if (row.source_type === 'dataset') throw new HttpError(403, 'protected', 'System objects cannot be deleted.');
  if (!isOwner(caller, row)) throw new HttpError(403, 'forbidden', 'Only the owner can delete this object.');
  if (row.status === 'processing') throw new HttpError(409, 'invalid_state', 'Object is still being stored.');
  // Hide first, then files, then the row: a failure part-way leaves a hidden row, never a broken visible one.
  await env.DB.prepare("UPDATE object_bank SET status = 'disabled', updated_at = CURRENT_TIMESTAMP WHERE id = ?").bind(id).run();
  await deleteFiles(requireBucket(env), row);
  await env.DB.prepare('DELETE FROM object_bank WHERE id = ? AND user_id = ?').bind(id, row.user_id).run();
  return json({ ok: true });
}

async function getObject(env: Env, ctx: ObjectBankContext, id: string): Promise<Response> {
  const caller = await requireUser(ctx);
  return json({ object: view(caller, await loadVisible(env, caller, id)) });
}

async function getFile(env: Env, ctx: ObjectBankContext, id: string, kind: 'points' | 'thumbnail'): Promise<Response> {
  const caller = await requireUser(ctx);
  const row = await loadVisible(env, caller, id);
  if (!canDownload(caller, row)) throw notFound();
  const key = kind === 'points' ? row.r2_key : row.thumbnail_key;
  if (!key) throw new HttpError(404, 'not_found', 'This object has no thumbnail.');

  const obj = await requireBucket(env).get(key);
  if (!obj) {
    console.error('object_bank file missing in R2', id, kind);
    throw new HttpError(500, 'file_missing', 'Stored file is missing.');
  }
  const headers = new Headers({
    'Content-Type': kind === 'points' ? 'application/octet-stream' : 'image/webp',
    'Content-Length': String(obj.size),
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
    'X-Object-Id': row.id,
  });
  if (kind === 'points') {
    headers.set('Content-Disposition', `attachment; filename="${row.id}.bin"`);
    headers.set('X-Point-Count', String(row.point_count));
    headers.set('X-Point-Schema', 'x,y,z,intensity');
    headers.set('X-Coordinate-System', row.coordinate_system);
  }
  return new Response(obj.body, { headers });
}

/** Fails rows stuck in 'processing' and removes files of failed rows (R2 delete is idempotent). */
async function reconcile(request: Request, env: Env, ctx: ObjectBankContext): Promise<Response> {
  await requireAdminOrService(request, env, ctx);
  const bucket = requireBucket(env);
  const stale = await env.DB.prepare(
    `SELECT id FROM object_bank WHERE status = 'processing' AND updated_at < datetime('now', ?) LIMIT 100`,
  )
    .bind(`-${STALE_PROCESSING_MINUTES} minutes`)
    .all<{ id: string }>();
  let failed = 0;
  for (const { id } of stale.results) if (await markFailed(env, id)) failed++;

  const toClean = await env.DB.prepare("SELECT r2_key, thumbnail_key FROM object_bank WHERE status = 'failed' LIMIT 500").all<
    Pick<ObjectRow, 'r2_key' | 'thumbnail_key'>
  >();
  for (const row of toClean.results) await deleteFiles(bucket, row);
  return json({ marked_failed: failed, failed_rows_cleaned: toClean.results.length });
}

// ---------------------------------------------------------------------------
// Router
// ---------------------------------------------------------------------------

/** Returns null when the path is not an Object Bank route. */
export async function handleObjectBank(request: Request, env: Env, ctx: ObjectBankContext): Promise<Response | null> {
  const { pathname } = new URL(request.url);
  const m = request.method;
  try {
    if (pathname === '/api/object-bank') {
      if (m === 'GET') return await listObjects(request, env, ctx);
      if (m === 'POST') return await createUserObject(request, env, ctx);
      return null;
    }
    if (pathname === '/api/object-bank/catalog') return m === 'GET' ? await catalog(request, env, ctx) : null;
    if (pathname === '/api/admin/object-bank' && m === 'POST') return await createSystemObject(request, env, ctx);
    if (pathname === '/api/admin/object-bank/reconcile' && m === 'POST') return await reconcile(request, env, ctx);

    const match = pathname.match(OBJECT_PATH_RE);
    if (!match) return null;
    const id = match[1].toLowerCase();
    if (!match[2] && m === 'GET') return await getObject(env, ctx, id);
    if (!match[2] && m === 'PATCH') return await updateObject(env, ctx, id);
    if (!match[2] && m === 'DELETE') return await deleteObject(env, ctx, id);
    if (match[2] === '/points' && m === 'GET') return await getFile(env, ctx, id, 'points');
    if (match[2] === '/thumbnail' && m === 'GET') return await getFile(env, ctx, id, 'thumbnail');
    return null;
  } catch (e) {
    if (e instanceof HttpError) return errorResponse(e);
    throw e;
  }
}
