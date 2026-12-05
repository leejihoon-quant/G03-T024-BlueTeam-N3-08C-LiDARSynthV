/**
 * Real-object bank for insertion (public/object_bank, built by python_pipeline/export_object_bank_web.py
 * from NB1's object bank: real LiDAR returns cut out of nuScenes train_clear scenes, 32-beam HDL-32E).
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
  id: string;
  class: string;
  dx: number;
  dy: number;
  dz: number;
  orig_range: number;
  view_rel: number;
  /** v2 bank: box-centre height and local ground height in the LiDAR frame at scan time. */
  cz0?: number | null;
  ground_z?: number | null;
  exact_pose?: boolean;
  num_points: number;
  offset: number;
  count: number;
  source_scene: string;
  source_rain_mm_h: number;
}

export interface ObjectBank {
  source: string;
  demo_only: boolean;
  objects: BankObject[];
  byId: Map<string, BankObject>;
  points: Float32Array; // x, y, z (box frame), intensity
}

/** Range window for candidates (m). Within it the beam pattern on the object is the same to a few cm. */
export const RANGE_TOL = 1.0;
/** Allowed difference between ground under the new spot and ground at scan time (m). */
export const GROUND_TOL = 0.25;
/** nuScenes LIDAR_TOP is ~1.84 m above the road: used for the v1 bank, which has no scan-time heights. */
const SENSOR_HEIGHT = 1.84;

let bank: ObjectBank | null = null;
let loading: Promise<ObjectBank | null> | null = null;

export function getObjectBank(): ObjectBank | null {
  return bank;
}

export function loadObjectBank(): Promise<ObjectBank | null> {
  if (bank) return Promise.resolve(bank);
  if (!loading) {
    loading = (async () => {
      try {
        const [meta, bin] = await Promise.all([
          fetch('/object_bank/bank.json').then((r) => (r.ok ? r.json() : null)),
          fetch('/object_bank/bank.bin').then((r) => (r.ok ? r.arrayBuffer() : null)),
        ]);
        if (!meta || !bin) return null;
        bank = {
          source: meta.source,
          demo_only: !!meta.demo_only,
          objects: meta.objects,
          byId: new Map((meta.objects as BankObject[]).map((o) => [o.id, o])),
          points: new Float32Array(bin),
        };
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

/** World-frame points (x, y, z, intensity, label 2) of an inserted box, before occlusion and rain. */
export function bankPointsWorld(box: Box3D): Float32Array {
  const b = bank;
  const o = box.bank_id ? b?.byId.get(box.bank_id) : undefined;
  if (!b || !o) return new Float32Array(0);
  const c = Math.cos(box.yaw);
  const s = Math.sin(box.yaw);
  const m = box.mirror ? -1 : 1;
  // If the box was dragged farther than it was scanned, thin by the (r0 / r)² fall-off of beam density.
  const r = Math.hypot(box.cx, box.cy);
  const keep = r > o.orig_range + RANGE_TOL ? Math.min(1, (o.orig_range / r) ** 2) : 1;
  const out = new Float32Array(o.count * STRIDE);
  let n = 0;
  for (let k = 0; k < o.count; k++) {
    if (keep < 1 && hash01(k * 31 + o.offset) > keep) continue;
    const i = (o.offset + k) * 4;
    const lx = b.points[i];
    const ly = b.points[i + 1] * m;
    out[n * STRIDE] = box.cx + lx * c - ly * s;
    out[n * STRIDE + 1] = box.cy + lx * s + ly * c;
    out[n * STRIDE + 2] = box.cz + b.points[i + 2];
    out[n * STRIDE + 3] = b.points[i + 3];
    out[n * STRIDE + 4] = 2;
    n++;
  }
  return out.subarray(0, n * STRIDE);
}
