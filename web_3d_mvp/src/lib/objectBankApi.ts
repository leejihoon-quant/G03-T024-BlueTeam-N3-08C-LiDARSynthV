// Client for the Object Bank API (worker/objectBank.ts): D1 + R2 storage of user-labelled objects.
// Not to be confused with ./objectBank.ts, the static nuScenes bank used for real-object insertion.
// The browser sends the points around a labelled cuboid in the source LiDAR frame; the Worker does
// the exact oriented-box crop, the object-local transform and the D1 + R2 write.
import type { Box3D } from '../types';
import { STRIDE } from './geometry';
import { boxToSource, type ForwardAxis } from './pointCloudIO';

export type UserSourceType = 'user_manual' | 'user_prelabel' | 'user_ai';

export interface ObjectBankObject {
  id: string;
  name: string;
  class_name: string;
  source_type: 'dataset' | UserSourceType;
  point_count: number;
  length: number;
  width: number;
  height: number;
  visibility: 'public' | 'private';
  status: 'processing' | 'ready' | 'failed' | 'disabled';
  points_url: string;
  thumbnail_url: string | null;
  created_at: string;
}

export class ObjectBankError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/** Studio auto-fit / auto-label sources map to the bank's provenance values. */
export function sourceTypeOf(box: Box3D): UserSourceType {
  if (box.source === 'auto_label') return 'user_ai';
  // auto_fit: fitted from a click; auto_edit: an auto-label the annotator then corrected.
  if (box.source === 'auto_fit' || box.source === 'auto_edit') return 'user_prelabel';
  return 'user_manual';
}

const CROP_MARGIN = 0.1; // the server crops exactly; this only keeps the upload small

/**
 * Points near `box` from a Studio buffer (stride STRIDE, y-forward), in the source frame as
 * float32 x,y,z,intensity. Intensity is clamped to the bank's [0, 1] scale.
 */
export function cropForUpload(buffer: Float32Array, box: Box3D, forward: ForwardAxis): Float32Array {
  const r = Math.hypot(box.dx, box.dy) / 2 + CROP_MARGIN;
  const zr = box.dz / 2 + CROP_MARGIN;
  const n = Math.floor(buffer.length / STRIDE);
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    const o = i * STRIDE;
    const x = buffer[o];
    const y = buffer[o + 1];
    const z = buffer[o + 2];
    if (Math.abs(x - box.cx) > r || Math.abs(y - box.cy) > r || Math.abs(z - box.cz) > zr) continue;
    const it = Math.min(1, Math.max(0, buffer[o + 3] || 0));
    // Studio -> source frame (inverse of pointCloudIO toStudio).
    if (forward === 'x') out.push(y, -x, z, it);
    else out.push(x, y, z, it);
  }
  return new Float32Array(out);
}

function toBase64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/** Stores one labelled cuboid as a private User Object. */
export async function saveToObjectBank(
  buffer: Float32Array,
  box: Box3D,
  forward: ForwardAxis,
  name?: string,
): Promise<ObjectBankObject> {
  const crop = cropForUpload(buffer, box, forward);
  if (crop.length === 0) throw new ObjectBankError('no_points_in_box', 'No points inside this cuboid.');
  const src = boxToSource(box, forward);
  const res = await fetch('/api/object-bank', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name,
      class_name: box.class,
      source_type: sourceTypeOf(box),
      source_annotation_id: box.track_id ?? box.id,
      box: { cx: src.cx, cy: src.cy, cz: src.cz, dx: src.dx, dy: src.dy, dz: src.dz, yaw: src.yaw },
      input_dimension: 4,
      points_b64: toBase64(new Uint8Array(crop.buffer)),
    }),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new ObjectBankError(data?.error?.code ?? 'http_error', data?.error?.message ?? `HTTP ${res.status}`);
  return data.object as ObjectBankObject;
}

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(path, { credentials: 'same-origin', ...init });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new ObjectBankError(data?.error?.code ?? 'http_error', data?.error?.message ?? `HTTP ${res.status}`);
  return data as T;
}

/** The signed-in user's custom objects (newest first). */
export async function listMyObjects(): Promise<ObjectBankObject[]> {
  const out: ObjectBankObject[] = [];
  for (let offset: number | null = 0; offset !== null && out.length < 1000; ) {
    const r: { objects: ObjectBankObject[]; next_offset: number | null } = await call(
      `/api/object-bank?scope=mine&limit=100&offset=${offset}`,
    );
    out.push(...r.objects);
    offset = r.next_offset;
  }
  return out;
}

/** Deletes one of the user's custom objects. The server refuses system (dataset) objects. */
export const deleteMyObject = (id: string) => call<{ ok: true }>(`/api/object-bank/${id}`, { method: 'DELETE' });
