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
import { STRIDE } from './geometry';
import { resampleToBeams } from './lidarSim';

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
  exact_pose?: boolean;
  /** VN composite: a real scanned motorbike plus a ray-cast cargo volume (python_pipeline/nusc_export.mjs). */
  composite?: boolean;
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
            orig_range: Math.round((cz0 == null ? r.original_distance : Math.sqrt(Math.max(0, r.original_distance ** 2 - cz0 ** 2))) * 100) / 100,
            view_rel: r.original_view_angle,
            cz0,
            num_points: r.point_count,
            composite: / composite$/.test(r.name) || undefined,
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

/**
 * Bank objects of a class that can stand at `range`: scanned there (± RANGE_TOL), or scanned closer, down to half
 * the range, and re-sampled out onto the beams (lidarSim.resampleToBeams). A scan is never moved in: it cannot
 * gain the rings it never had. Farther than 2× the perspective changes too much (a near scan sees roofs).
 */
export function rangePool(b: ObjectBank, cls: string, range: number): BankObject[] {
  return b.objects.filter((o) => o.class === cls && o.orig_range <= range + RANGE_TOL && o.orig_range >= range / 2 - RANGE_TOL);
}

export interface Candidate {
  o: BankObject;
  mirror: boolean;
  /** |achieved heading − wanted heading| in degrees. */
  headingErr: number;
  /** Range the object is placed at (its scan range when that is within RANGE_TOL of the request). */
  range: number;
}

/**
 * Candidates for a class at a range, best first: heading error plus 1.5° per metre moved from the scan range,
 * so a scan made at the requested range wins unless it shows the sensor a clearly wrong side.
 */
export function candidates(b: ObjectBank, cls: string, range: number, yaw: number, az: number): Candidate[] {
  const want = wrap(yaw - az);
  const out: Candidate[] = [];
  for (const o of rangePool(b, cls, range)) {
    const at = Math.abs(o.orig_range - range) <= RANGE_TOL ? o.orig_range : range;
    for (const mirror of [false, true]) {
      const vr = mirror ? -o.view_rel : o.view_rel;
      out.push({ o, mirror, headingErr: (Math.abs(wrap(vr - want)) * 180) / Math.PI, range: at });
    }
  }
  const score = (c: Candidate) => c.headingErr + 1.5 * Math.abs(c.range - c.o.orig_range);
  return out.sort((a, c) => score(a) - score(c));
}

/**
 * Place a bank object at azimuth `az` and its candidate range, with the view angle it was scanned at. Height:
 * the object stands on the ground here as it stood on the ground in its scan.
 */
export function placeCandidate(c: Candidate, id: string, az: number, groundAt: (x: number, y: number) => number): Box3D {
  const { o } = c;
  const x = c.range * Math.cos(az);
  const y = c.range * Math.sin(az);
  const exact = Math.abs(c.range - o.orig_range) < 1e-6;
  const above = o.cz0 != null && o.ground_z != null ? o.cz0 - o.ground_z : o.dz / 2;
  const cz = exact && o.cz0 != null ? o.cz0 : groundAt(x, y) + above;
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
  const exact = !!o && Math.abs(Math.hypot(box.cx, box.cy) - o.orig_range) <= RANGE_TOL;
  const reason = exact && Math.abs(groundDelta) > GROUND_TOL ? 'ground' : occupied > 6 ? 'occupied' : roadPts < 3 ? 'no_road' : undefined;
  return { ok: !reason, reason, groundDelta, occupied, roadPts };
}

/** World-frame points (x, y, z, intensity, label 2) of an inserted box at its current pose, before occlusion and rain:
 * the bank object's real returns, re-sampled onto the sensor's beams at the box's range (see lidarSim.ts). */
export function bankPointsWorld(box: Box3D): Float32Array {
  const b = bank;
  const o = box.bank_id ? b?.byId.get(box.bank_id) : undefined;
  const pts = o && points.get(o.id);
  if (!b || !o || !pts) return new Float32Array(0);
  const count = pts.length / 4;
  const c = Math.cos(box.yaw);
  const s = Math.sin(box.yaw);
  const m = box.mirror ? -1 : 1;
  const out = new Float32Array(count * STRIDE);
  for (let k = 0; k < count; k++) {
    const i = k * 4;
    const lx = pts[i];
    const ly = pts[i + 1] * m;
    out[k * STRIDE] = box.cx + lx * c - ly * s;
    out[k * STRIDE + 1] = box.cy + lx * s + ly * c;
    out[k * STRIDE + 2] = box.cz + pts[i + 2];
    out[k * STRIDE + 3] = pts[i + 3];
    out[k * STRIDE + 4] = 2;
  }
  const r = Math.hypot(box.cx, box.cy);
  return resampleToBeams(out, r > 0.5 ? o.orig_range / r : 1);
}

/** How far (degrees) a bank object's real view angle is from the one a box at this pose shows the sensor. */
export function viewError(o: BankObject, mirror: boolean, box: Box3D): number {
  const want = wrap(box.yaw - Math.atan2(box.cy, box.cx));
  return (Math.abs(wrap((mirror ? -o.view_rel : o.view_rel) - want)) * 180) / Math.PI;
}

/** Above this view-angle error a moved box swaps to a better-matching scan. */
export const RETEMPLATE_DEG = 20;

/**
 * After a box carrying bank points is moved or turned: keep its scan while it still shows the sensor the
 * right side (view error ≤ RETEMPLATE_DEG) and was scanned no farther than the new range (+ tolerance),
 * since a scan can lose rings when moved out but never gain them. Otherwise swap to the scan of the same
 * class that best matches the new view angle, preferring scans made close to the new range.
 */
export function retemplate(b: ObjectBank, box: Box3D): Box3D {
  const cur = box.bank_id ? b.byId.get(box.bank_id) : undefined;
  if (!cur) return box;
  const r = Math.hypot(box.cx, box.cy);
  if (viewError(cur, !!box.mirror, box) <= RETEMPLATE_DEG && cur.orig_range <= r + RANGE_TOL) return box;
  let pool = b.objects.filter((o) => o.class === cur.class && o.orig_range <= r + RANGE_TOL);
  if (!pool.length) pool = b.objects.filter((o) => o.class === cur.class);
  let best: { o: BankObject; mirror: boolean; score: number } | null = null;
  for (const o of pool)
    for (const mirror of [false, true]) {
      const score = viewError(o, mirror, box) + 1.5 * Math.abs(r - o.orig_range);
      if (!best || score < best.score) best = { o, mirror, score };
    }
  if (!best || best.o.id === cur.id && !!box.mirror === best.mirror) return box;
  return { ...box, bank_id: best.o.id, mirror: best.mirror || undefined, dx: best.o.dx, dy: best.o.dy, dz: best.o.dz };
}

/**
 * One scan per inserted track, good for most of the frames it spans: a scan can be thinned out to a farther frame
 * but never filled in for a nearer one, so the track takes a scan made near the closer end of its ranges (the 25th
 * percentile, not below 3.5 m: closer frames sit in the ego's blind zone anyway), matching the view angle there and
 * preferring complete scans. All frames of the track then carry that scan, re-sampled to their own range.
 */
export function fitTrackTemplates(b: ObjectBank, store: Record<string, Box3D[]>): Record<string, Box3D[]> {
  const byTrack = new Map<string, Box3D[]>();
  Object.values(store).forEach((list) =>
    list.forEach((x) => {
      if (x.track_id && x.bank_id) (byTrack.get(x.track_id) ?? byTrack.set(x.track_id, []).get(x.track_id)!).push(x);
    }),
  );
  const swap = new Map<string, Box3D>();
  byTrack.forEach((boxes, tid) => {
    const sorted = [...boxes].sort((p, q) => Math.hypot(p.cx, p.cy) - Math.hypot(q.cx, q.cy));
    const ref = sorted[Math.floor((sorted.length - 1) * 0.25)];
    const r = Math.max(3.5, Math.hypot(ref.cx, ref.cy));
    const cur = b.byId.get(ref.bank_id!);
    if (cur && cur.orig_range <= r + RANGE_TOL && cur.orig_range >= r - 3 && viewError(cur, !!ref.mirror, ref) <= RETEMPLATE_DEG) return;
    const pick = bestScan(b, ref, r);
    if (pick.bank_id !== ref.bank_id || !!pick.mirror !== !!ref.mirror) swap.set(tid, pick);
  });
  if (!swap.size) return store;
  const out: Record<string, Box3D[]> = {};
  Object.entries(store).forEach(([fid, list]) => {
    out[fid] = list.map((x) => {
      const t = x.track_id ? swap.get(x.track_id) : undefined;
      return t ? { ...x, bank_id: t.bank_id, mirror: t.mirror, dx: t.dx, dy: t.dy, dz: t.dz } : x;
    });
  });
  return out;
}

/** Best scan of the box's class to show at range `r` with the box's view angle; complete scans preferred. */
function bestScan(b: ObjectBank, box: Box3D, r: number): Box3D {
  const cur = box.bank_id ? b.byId.get(box.bank_id) : undefined;
  if (!cur) return box;
  let pool = b.objects.filter((o) => o.class === cur.class && o.orig_range <= r + RANGE_TOL && o.orig_range >= r / 2 - RANGE_TOL);
  if (!pool.length) pool = b.objects.filter((o) => o.class === cur.class);
  // completeness: points relative to what scans of this class get at that range (~ count · range²)
  const dens = pool.map((o) => o.num_points * o.orig_range * o.orig_range).sort((p, q) => p - q);
  const med = dens[Math.floor(dens.length / 2)] || 1;
  let best: { o: BankObject; mirror: boolean; score: number } | null = null;
  for (const o of pool)
    for (const mirror of [false, true]) {
      const full = Math.log2(Math.max(0.05, (o.num_points * o.orig_range * o.orig_range) / med));
      const score = viewError(o, mirror, box) + 1.5 * Math.abs(r - o.orig_range) - 8 * Math.min(1.5, full);
      if (!best || score < best.score) best = { o, mirror, score };
    }
  return best ? { ...box, bank_id: best.o.id, mirror: best.mirror || undefined, dx: best.o.dx, dy: best.o.dy, dz: best.o.dz } : box;
}
