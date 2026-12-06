/**
 * Real-object bank for insertion, read from the Object Bank API (worker/objectBank.ts: D1 metadata,
 * R2 points). It holds the system bank (real LiDAR returns cut out of nuScenes train_clear scenes,
 * 32-beam HDL-32E) plus the objects the signed-in user saved from their own labelled cuboids.
 * GET /api/object-bank/catalog gives every candidate's size and scan pose in one request; the points
 * of an object are downloaded from /api/object-bank/:id/points only when it is placed in a scene.
 *
 * Physically exact placement = rotation about the sensor's vertical axis.
 *   An object scanned at range r0 and azimuth az0 is only ever rotated about the sensor to a new azimuth.
 *   Every return keeps its range and elevation, so it stays on a real laser ring, its density is the
 *   density that sensor really produced at that range, and the faces it saw still face the sensor.
 *   No point is moved off a beam, densified or invented.
 *
 * Choosing what to insert ("set distance and heading, the bank finds the object"):
 *   - distance  -> bank objects scanned within ±RANGE_TOL of it (placed at their own r0, exactly)
 *   - heading H at azimuth az -> the object whose view angle (yaw − az0) is closest to H − az;
 *     a left/right mirror (box-frame y → −y) gives each object a second, equally real view angle.
 *   - placement is rejected on uneven ground (height at the new spot ≠ height at scan time),
 *     on spots already occupied by scene returns, and where no road surface is visible.
 */
import type { Box3D } from '../types';
import { STRIDE, hash01 } from './geometry';

export interface BankObject {
  /** Object Bank id (UUID). */
  id: string;
  name: string;
  /** Studio class name (the bank's canonical 'motorcycle' is shown as 'motorbike'). */
  class: string;
  /** 'system' = default bank (read-only), 'me' = the user's own custom object, 'other' = shared by someone. */
  owner: 'system' | 'me' | 'other';
  dx: number;
  dy: number;
  dz: number;
  /** Horizontal range from the sensor at scan time (m). */
  orig_range: number;
  /** Heading relative to the line of sight at scan time (rad). */
  view_rel: number;
  /** Box-centre height in the LiDAR frame at scan time; null when unknown (system bank). */
  cz0: number | null;
  ground_z?: number | null;
  num_points: number;
}

export interface ObjectBank {
  source: string;
  objects: BankObject[];
  /** By id, plus the dataset annotation ids that labels saved against the old static bank used. */
  byId: Map<string, BankObject>;
  /** Ready objects that cannot be inserted because their scan pose is unknown. */
  unusable: number;
}

/** Range window for candidates (m). Within it the beam pattern on the object is the same to a few cm. */
export const RANGE_TOL = 1.0;
/** Allowed difference between ground under the new spot and ground at scan time (m). */
export const GROUND_TOL = 0.25;
/** nuScenes LIDAR_TOP is ~1.84 m above the road: used when the scan-time height is unknown. */
const SENSOR_HEIGHT = 1.84;

interface CatalogRow {
  id: string;
  name: string;
  class_name: string;
  owner: 'system' | 'me' | 'other';
  source_annotation_id: string | null;
  point_count: number;
  length: number;
  width: number;
  height: number;
  original_distance: number | null;
  original_view_angle: number | null;
  original_center_z: number | null;
}

/** Bank canonical class -> Studio class. */
const studioClass = (c: string) => (c === 'motorcycle' ? 'motorbike' : c);

let bank: ObjectBank | null = null;
let loading: Promise<ObjectBank | null> | null = null;
/** Object-local points (x, y, z, intensity) per object id, fetched on demand. */
const points = new Map<string, Float32Array>();
const pending = new Map<string, Promise<void>>();
const failed = new Set<string>();
const listeners = new Set<() => void>();

export function getObjectBank(): ObjectBank | null {
  return bank;
}

export function loadObjectBank(): Promise<ObjectBank | null> {
  if (bank) return Promise.resolve(bank);
  if (!loading) {
    loading = (async () => {
      try {
        const res = await fetch('/api/object-bank/catalog', { credentials: 'same-origin' });
        if (!res.ok || !(res.headers.get('Content-Type') ?? '').includes('application/json')) return null;
        const { objects: rows } = (await res.json()) as { objects: CatalogRow[] };
        const objects: BankObject[] = [];
        const byId = new Map<string, BankObject>();
        let unusable = 0;
        for (const r of rows) {
          if (r.original_distance == null || r.original_view_angle == null) {
            unusable++;
            continue;
          }
          const cz0 = r.original_center_z;
          const o: BankObject = {
            id: r.id,
            name: r.name,
            class: studioClass(r.class_name),
            owner: r.owner,
            dx: r.length,
            dy: r.width,
            dz: r.height,
            // original_distance is 3D; the sensor rotation keeps the horizontal range.
            orig_range: cz0 == null ? r.original_distance : Math.sqrt(Math.max(0, r.original_distance ** 2 - cz0 ** 2)),
            view_rel: r.original_view_angle,
            cz0,
            num_points: r.point_count,
          };
          objects.push(o);
          byId.set(o.id, o);
          if (r.source_annotation_id && !byId.has(r.source_annotation_id)) byId.set(r.source_annotation_id, o);
        }
        bank = { source: 'object-bank API (D1 + R2)', objects, byId, unusable };
        return bank;
      } catch {
        return null;
      } finally {
        loading = null;
      }
    })();
  }
  return loading;
}

/** Re-reads the catalog, e.g. after the user added or deleted a custom object. Cached points are kept. */
export function reloadObjectBank(): Promise<ObjectBank | null> {
  bank = null;
  return loadObjectBank();
}

/** Called whenever points of some object finished downloading. Returns an unsubscribe function. */
export function onBankPoints(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

const resolveId = (bankId: string | undefined) => (bankId ? bank?.byId.get(bankId)?.id : undefined);

export function hasBankPoints(bankId: string | undefined): boolean {
  const id = resolveId(bankId);
  return !!id && points.has(id);
}

async function fetchPoints(id: string): Promise<void> {
  const res = await fetch(`/api/object-bank/${id}/points`, { credentials: 'same-origin' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const buf = await res.arrayBuffer();
  if (buf.byteLength === 0 || buf.byteLength % 16 !== 0) throw new Error('bad points file');
  points.set(id, new Float32Array(buf));
}

/** Downloads the points of the given bank ids that are not cached yet (a few at a time). */
export async function ensureBankPoints(bankIds: (string | undefined)[]): Promise<void> {
  const ids = [...new Set(bankIds.map(resolveId).filter((id): id is string => !!id && !points.has(id) && !failed.has(id)))];
  if (!ids.length) return;
  let next = 0;
  const worker = async () => {
    while (next < ids.length) {
      const id = ids[next++];
      let p = pending.get(id);
      if (!p) {
        p = fetchPoints(id)
          .catch(() => {
            failed.add(id);
          })
          .finally(() => pending.delete(id));
        pending.set(id, p);
      }
      await p;
    }
  };
  await Promise.all(Array.from({ length: Math.min(6, ids.length) }, worker));
  listeners.forEach((cb) => cb());
}

const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

/** Heading in the UI: degrees relative to the ego's forward axis (0 same way as ego, 180 oncoming, 90 to the left). */
export const headingToYaw = (deg: number) => wrap(Math.PI / 2 + (deg * Math.PI) / 180);
export const yawToHeading = (yaw: number) => Math.round((wrap(yaw - Math.PI / 2) * 180) / Math.PI);

/** Bank objects of a class scanned within ±RANGE_TOL of a range. */
export function rangePool(b: ObjectBank, cls: string, range: number): BankObject[] {
  return b.objects.filter((o) => o.class === cls && Math.abs(o.orig_range - range) <= RANGE_TOL);
}

export interface Candidate {
  o: BankObject;
  mirror: boolean;
  /** |achieved heading − wanted heading| in degrees. */
  headingErr: number;
}

/** Candidates for a class at a range, sorted by how close they come to heading `yaw` at azimuth `az`. */
export function candidates(b: ObjectBank, cls: string, range: number, yaw: number, az: number): Candidate[] {
  const want = wrap(yaw - az);
  const out: Candidate[] = [];
  for (const o of rangePool(b, cls, range)) {
    for (const mirror of [false, true]) {
      const vr = mirror ? -o.view_rel : o.view_rel;
      out.push({ o, mirror, headingErr: (Math.abs(wrap(vr - want)) * 180) / Math.PI });
    }
  }
  return out.sort((a, c) => a.headingErr - c.headingErr || Math.abs(a.o.orig_range - range) - Math.abs(c.o.orig_range - range));
}

/** Rotate a bank object about the sensor to azimuth `az`: same range, same height, same view angle. */
export function placeCandidate(c: Candidate, id: string, az: number, groundAt: (x: number, y: number) => number): Box3D {
  const { o } = c;
  const x = o.orig_range * Math.cos(az);
  const y = o.orig_range * Math.sin(az);
  const cz = o.cz0 ?? groundAt(x, y) + o.dz / 2;
  return {
    id,
    class: o.class,
    cx: x,
    cy: y,
    cz,
    dx: o.dx,
    dy: o.dy,
    dz: o.dz,
    yaw: wrap(az + (c.mirror ? -o.view_rel : o.view_rel)),
    source: 'inserted',
    bank_id: o.id,
    mirror: c.mirror || undefined,
  };
}

export interface PlacementCheck {
  ok: boolean;
  reason?: 'ground' | 'occupied' | 'no_road';
  groundDelta: number;
  occupied: number;
  roadPts: number;
}

/**
 * Is the rotated spot physically the same situation as the scan? Ground at the same height,
 * nothing already standing there, and road surface visible around the footprint.
 */
export function checkPlacement(buf: Float32Array, box: Box3D, groundAt: (x: number, y: number) => number): PlacementCheck {
  const o = bank?.byId.get(box.bank_id ?? '');
  const gHere = groundAt(box.cx, box.cy);
  const gThen = o?.ground_z ?? (o?.cz0 != null ? o.cz0 - o.dz / 2 : -SENSOR_HEIGHT);
  const groundDelta = gHere - gThen;
  const c = Math.cos(-box.yaw);
  const s = Math.sin(-box.yaw);
  const roadR = Math.max(box.dx, box.dy) / 2 + 1.0;
  let occupied = 0;
  let roadPts = 0;
  for (let i = 0; i < buf.length; i += STRIDE) {
    if (buf[i + 4] === 2) continue; // other inserted objects are handled by the BEV overlap test
    const dx = buf[i] - box.cx;
    const dy = buf[i + 1] - box.cy;
    if (Math.abs(dx) > roadR || Math.abs(dy) > roadR) continue;
    const g = groundAt(buf[i], buf[i + 1]);
    const h = buf[i + 2] - g;
    if (h < 0.25) {
      if (Math.hypot(dx, dy) <= roadR) roadPts++;
      continue;
    }
    const lx = dx * c - dy * s;
    const ly = dx * s + dy * c;
    if (Math.abs(lx) <= box.dx / 2 + 0.2 && Math.abs(ly) <= box.dy / 2 + 0.2 && h < box.dz + 0.3) occupied++;
  }
  const reason = Math.abs(groundDelta) > GROUND_TOL ? 'ground' : occupied > 6 ? 'occupied' : roadPts < 3 ? 'no_road' : undefined;
  return { ok: !reason, reason, groundDelta, occupied, roadPts };
}

/**
 * World-frame points (x, y, z, intensity, label 2) of an inserted box, before occlusion and rain.
 * Empty until ensureBankPoints() has downloaded the object's points.
 */
export function bankPointsWorld(box: Box3D): Float32Array {
  const b = bank;
  const o = box.bank_id ? b?.byId.get(box.bank_id) : undefined;
  const pts = o && points.get(o.id);
  if (!b || !o || !pts) return new Float32Array(0);
  const count = pts.length / 4;
  const seed = [...o.id].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) >>> 0, 7) % 1_000_003;
  const c = Math.cos(box.yaw);
  const s = Math.sin(box.yaw);
  const m = box.mirror ? -1 : 1;
  // If the box was dragged farther than it was scanned, thin by the (r0 / r)² fall-off of beam density.
  const r = Math.hypot(box.cx, box.cy);
  const keep = r > o.orig_range + RANGE_TOL ? Math.min(1, (o.orig_range / r) ** 2) : 1;
  const out = new Float32Array(count * STRIDE);
  let n = 0;
  for (let k = 0; k < count; k++) {
    if (keep < 1 && hash01(k * 31 + seed) > keep) continue;
    const i = k * 4;
    const lx = pts[i];
    const ly = pts[i + 1] * m;
    out[n * STRIDE] = box.cx + lx * c - ly * s;
    out[n * STRIDE + 1] = box.cy + lx * s + ly * c;
    out[n * STRIDE + 2] = box.cz + pts[i + 2];
    out[n * STRIDE + 3] = pts[i + 3];
    out[n * STRIDE + 4] = 2;
    n++;
  }
  return out.subarray(0, n * STRIDE);
}
