/**
 * Sensor-side simulation shared by insertion, tracks and weather: everything here produces returns the
 * way the nuScenes LIDAR_TOP (Velodyne HDL-32E, 20 Hz) would, ring by ring.
 *
 *  - resampleToBeams: a real scanned object moved to a new pose is re-sampled onto the beam pattern.
 *    Each return keeps its surface position; it survives only if one of the 32 lasers still passes
 *    through it at the new range, and only the nearest return per laser and azimuth step is kept.
 *    At the range it was scanned the object is unchanged; farther away whole rings drop out
 *    (≈ (r0 / r)² fewer returns, with the ring structure intact); closer than its scan it cannot gain
 *    rings, which is why the bank re-picks a nearer scan when a box is moved in (see objectBank.ts).
 *  - sprayReturns: tyre spray as a volume of droplets behind each wheel, ray-marched along the real
 *    beams (Beer–Lambert on the droplet density), so its point count follows speed, water film,
 *    vehicle type, range and occlusion instead of being a fixed number per box.
 */
import type { Box3D } from '../types';
import { STRIDE, hash01, localDeltaToWorld } from './geometry';

/** HDL-32E: 32 lasers from −30.67° up to +10.67° every 1.333°; 0.33° azimuth step at 20 Hz. */
export const EL0_DEG = -30.67;
export const EL_STEP_DEG = 1.333;
export const RINGS = 32;
export const AZ_STEP_DEG = 0.33;
const AZ_STEP = (AZ_STEP_DEG * Math.PI) / 180;
const DEG = 180 / Math.PI;
const AZ_BINS = Math.ceil(360 / AZ_STEP_DEG);

/** Range-image cell of a point in the sensor frame (ring · azimuth step), or -1 outside the lasers. */
export function beamCell(x: number, y: number, z: number): number {
  const dh = Math.hypot(x, y);
  const e = Math.atan2(z, dh) * DEG;
  const k = Math.round((e - EL0_DEG) / EL_STEP_DEG);
  if (k < 0 || k >= RINGS) return -1;
  const u = Math.floor((Math.atan2(y, x) + Math.PI) / AZ_STEP) % AZ_BINS;
  return k * AZ_BINS + u;
}
export const BEAM_CELLS = RINGS * AZ_BINS;

/**
 * Re-sample world-frame object returns (x, y, z, intensity, label …, STRIDE floats each) onto the beam pattern
 * at their current position. `scale` = scan range / current range of the object (1 = where it was scanned).
 */
export function resampleToBeams(pts: Float32Array, scale: number): Float32Array {
  const n = pts.length / STRIDE;
  const halfStep = EL_STEP_DEG / 2;
  const sc = Math.min(1, Math.max(0, scale));
  // Vertically: the scan's rings sit 1.333° apart as seen from where it was scanned; moved out by 1/scale
  // they subtend 1.333°·scale, so a laser still picks up a ring only within halfStep·scale of it.
  const tol = halfStep * sc;
  const rings: { i: number; az: number }[][] = Array.from({ length: RINGS }, () => []);
  for (let i = 0; i < n; i++) {
    const x = pts[i * STRIDE];
    const y = pts[i * STRIDE + 1];
    const z = pts[i * STRIDE + 2];
    const e = Math.atan2(z, Math.hypot(x, y)) * DEG;
    const k = Math.round((e - EL0_DEG) / EL_STEP_DEG);
    if (k < 0 || k >= RINGS) continue; // above the top laser or below the bottom one: never seen
    if (Math.abs(e - (EL0_DEG + k * EL_STEP_DEG)) > tol + 1e-9) continue;
    rings[k].push({ i, az: Math.atan2(y, x) });
  }
  // Horizontally: the scan's returns along a ring are one firing apart; moved out they bunch up by `scale`
  // while the sensor still fires at the same step, so keep an evenly spread fraction `scale` of them.
  const keep: { i: number; k: number }[] = [];
  rings.forEach((list, k) => {
    if (!list.length) return;
    list.sort((p, q) => p.az - q.az);
    let acc = 1 - 1e-6;
    for (const p of list) {
      acc += sc;
      if (acc >= 1) {
        acc -= 1;
        keep.push({ i: p.i, k });
      }
    }
  });
  const out = new Float32Array(keep.length * STRIDE);
  keep.forEach(({ i, k }, o) => {
    for (let s = 0; s < STRIDE; s++) out[o * STRIDE + s] = pts[i * STRIDE + s];
    if (sc < 1) {
      // the return lies on the laser: snap its elevation to the ring (a few cm at most)
      out[o * STRIDE + 2] = Math.hypot(pts[i * STRIDE], pts[i * STRIDE + 1]) * Math.tan((EL0_DEG + k * EL_STEP_DEG) / DEG);
    }
  });
  return out;
}

/* ------------------------------------------------------------------------------------------------
 * Tyre spray
 * ---------------------------------------------------------------------------------------------- */

interface Wheel {
  /** Local x of the contact patch as a fraction of the box length (+ = front). */
  fx: number;
  /** Local y as a fraction of half the width (0 = centre line). */
  fy: number;
  /** Relative water thrown by this wheel. */
  w: number;
}
export interface SprayProfile {
  wheels: Wheel[];
  /** Plume length behind the wheel, width at the wheel and e-folding height (m). */
  len: number;
  wid: number;
  hgt: number;
  /** Speed (m/s) assumed for a vehicle with no track to measure it from: urban VN traffic. */
  vNominal: number;
}

const P_CAR: SprayProfile = {
  wheels: [
    { fx: -0.3, fy: -0.78, w: 1 },
    { fx: -0.3, fy: 0.78, w: 1 },
    { fx: 0.3, fy: -0.78, w: 0.45 },
    { fx: 0.3, fy: 0.78, w: 0.45 },
  ],
  len: 2.6,
  wid: 0.45,
  hgt: 0.45,
  vNominal: 11,
};
const P_HEAVY: SprayProfile = {
  wheels: [
    { fx: -0.28, fy: -0.8, w: 1.4 },
    { fx: -0.28, fy: 0.8, w: 1.4 },
    { fx: -0.38, fy: -0.8, w: 1.2 },
    { fx: -0.38, fy: 0.8, w: 1.2 },
    { fx: 0.32, fy: -0.8, w: 0.6 },
    { fx: 0.32, fy: 0.8, w: 0.6 },
  ],
  len: 4.2,
  wid: 0.7,
  hgt: 0.9,
  vNominal: 10,
};
const P_MOTO: SprayProfile = { wheels: [{ fx: -0.36, fy: 0, w: 0.55 }, { fx: 0.36, fy: 0, w: 0.2 }], len: 1.6, wid: 0.3, hgt: 0.35, vNominal: 9 };
const P_CARGO_MOTO: SprayProfile = { ...P_MOTO, wheels: [{ fx: -0.34, fy: 0, w: 0.7 }, { fx: 0.36, fy: 0, w: 0.2 }], vNominal: 7 };
const P_TRICYCLE: SprayProfile = {
  wheels: [
    { fx: -0.3, fy: -0.75, w: 0.45 },
    { fx: -0.3, fy: 0.75, w: 0.45 },
    { fx: 0.38, fy: 0, w: 0.25 },
  ],
  len: 1.8,
  wid: 0.35,
  hgt: 0.4,
  vNominal: 6,
};
const P_BICYCLE: SprayProfile = { wheels: [{ fx: -0.35, fy: 0, w: 0.18 }], len: 0.9, wid: 0.2, hgt: 0.25, vNominal: 4 };

/** Spray profile for a box, or null for things that throw no measurable spray (pedestrians, unknown small objects). */
export function sprayProfile(b: Box3D): SprayProfile | null {
  switch (b.class) {
    case 'car':
      return P_CAR;
    case 'truck':
    case 'bus':
      return P_HEAVY;
    case 'motorbike':
      return P_MOTO;
    case 'cargo_motorbike':
      return P_CARGO_MOTO;
    case 'cargo_tricycle':
      return P_TRICYCLE;
    case 'bicycle':
      return P_BICYCLE;
    case 'pedestrian':
      return null;
    default:
      // unknown labels (e.g. imported datasets): judge by size
      if (b.dx >= 5.5) return P_HEAVY;
      if (b.dx >= 3) return P_CAR;
      if (b.dx >= 1.2 && b.dz >= 0.8) return P_MOTO;
      return null;
  }
}

export interface SprayArgs {
  boxes: Box3D[];
  rainMmH: number;
  wetRoad: number;
  groundAt: (x: number, y: number) => number;
  /** Nearest surface range per beam cell (scene + inserted), for occlusion. Infinity where empty. */
  rangeImage: Float32Array;
  /** One-way extinction (1/m), for the two-way loss of the spray return itself. */
  alpha: number;
  maxRange: number;
}

/**
 * Tyre spray returns (x, y, z, intensity) per box id. Water thrown ∝ water film × speed²; each laser that
 * crosses a plume returns from it with probability 1 − exp(−∫σ dl); a plume hidden behind a nearer
 * surface on the same laser returns nothing. Few far-away lasers cross a plume, so far spray is sparse.
 */
export function sprayReturns({ boxes, rainMmH, wetRoad, groundAt, rangeImage, alpha, maxRange }: SprayArgs): Map<string, number[]> {
  const out = new Map<string, number[]>();
  // Water film: spray needs standing water; it grows with the rain rate and saturates in heavy rain.
  const film = wetRoad * Math.min(1, Math.pow(Math.max(0, rainMmH - 2) / 25, 0.7));
  if (film <= 0) return out;
  const STEP = 0.08;
  boxes.forEach((b, bi) => {
    const prof = sprayProfile(b);
    if (!prof) return;
    if (Math.hypot(b.cx, b.cy) > maxRange) return;
    const v = b.speed ?? prof.vNominal;
    const q = film * Math.min(1.6, (v / 14) ** 2); // 14 m/s ≈ 50 km/h reference
    if (q < 0.01) return;
    const gz = groundAt(b.cx, b.cy);
    // optical depth scale: a laser through the core of a full plume at the reference speed returns ~55 % of the time
    const sigma0 = (q * 1.6) / prof.wid;
    const plumes = prof.wheels.map((wh) => {
      const [ox, oy] = localDeltaToWorld(b.yaw, wh.fx * b.dx, (wh.fy * b.dy) / 2);
      return { x: b.cx + ox, y: b.cy + oy, w: wh.w };
    });
    // density at a world point: sum over wheel plumes, in the vehicle's local frame
    const c = Math.cos(b.yaw);
    const s = Math.sin(b.yaw);
    const density = (x: number, y: number, z: number) => {
      const zg = z - gz;
      if (zg < 0 || zg > prof.hgt * 4) return 0;
      let rho = 0;
      for (const p of plumes) {
        const dx = x - p.x;
        const dy = y - p.y;
        const back = -(dx * c + dy * s); // metres behind the wheel
        if (back < -0.15 || back > prof.len) continue;
        const lat = -dx * s + dy * c;
        const half = (prof.wid / 2) * (1 + (1.2 * Math.max(0, back)) / prof.len);
        rho += p.w * (1 - Math.max(0, back) / prof.len) * Math.exp(-((lat / half) ** 2)) * Math.exp(-zg / prof.hgt);
      }
      return rho;
    };
    // Each plume fits in a circle (BEV) centred half a plume behind its wheel: only lasers that cross
    // one of these circles are marched, and only over the stretch inside it.
    const circles = plumes
      .map((p) => ({
        x: p.x - c * (prof.len / 2),
        y: p.y - s * (prof.len / 2),
        rad: prof.len / 2 + prof.wid * 1.2 + 0.2,
      }))
      .filter((ci) => Math.hypot(ci.x, ci.y) > ci.rad + 0.3);
    if (!circles.length) return;
    let aLo = Infinity;
    let aHi = -Infinity;
    const az0 = Math.atan2(b.cy, b.cx);
    let nearR = Infinity;
    let farR = 0;
    for (const ci of circles) {
      const dc = Math.hypot(ci.x, ci.y);
      const mid = Math.atan2(Math.sin(Math.atan2(ci.y, ci.x) - az0), Math.cos(Math.atan2(ci.y, ci.x) - az0));
      const h = Math.asin(ci.rad / dc);
      aLo = Math.min(aLo, mid - h);
      aHi = Math.max(aHi, mid + h);
      nearR = Math.min(nearR, dc - ci.rad);
      farR = Math.max(farR, dc + ci.rad);
    }
    const top = gz + prof.hgt * 4;
    const eA = Math.atan2(gz, nearR) * DEG;
    const eB = Math.atan2(gz, farR) * DEG;
    const eC = Math.max(Math.atan2(top, nearR), Math.atan2(top, farR)) * DEG;
    const kLo = Math.max(0, Math.floor((Math.min(eA, eB) - EL0_DEG) / EL_STEP_DEG));
    const kHi = Math.min(RINGS - 1, Math.ceil((eC - EL0_DEG) / EL_STEP_DEG));
    const pts: number[] = [];
    let ray = 0;
    for (let k = kLo; k <= kHi; k++) {
      const el = (EL0_DEG + k * EL_STEP_DEG) / DEG;
      const ce = Math.cos(el);
      const se = Math.sin(el);
      for (let a = az0 + aLo; a <= az0 + aHi; a += AZ_STEP) {
        ray++;
        const ux = Math.cos(a);
        const uy = Math.sin(a);
        // horizontal distance interval along this azimuth inside any plume circle
        let h0 = Infinity;
        let h1 = -Infinity;
        for (const ci of circles) {
          const tc = ci.x * ux + ci.y * uy;
          const d2 = ci.x * ci.x + ci.y * ci.y - tc * tc;
          if (d2 > ci.rad * ci.rad || tc <= 0) continue;
          const hw = Math.sqrt(ci.rad * ci.rad - d2);
          h0 = Math.min(h0, tc - hw);
          h1 = Math.max(h1, tc + hw);
        }
        if (h1 <= h0) continue;
        const dx = ce * ux;
        const dy = ce * uy;
        const cell = beamCell(dx, dy, se);
        if (cell < 0) continue;
        // ray length t covers horizontal distance t·ce
        const t0 = Math.max(0.3, h0 / ce);
        const t1 = Math.min(h1 / ce, rangeImage[cell] - 0.1);
        if (t1 <= t0) continue;
        const u = hash01(ray * 7.31 + bi * 104729 + k * 13);
        const need = -Math.log(1 - u * 0.999);
        let tau = 0;
        for (let t = t0; t <= t1; t += STEP) {
          const rho = density(dx * t, dy * t, se * t);
          if (rho <= 0) continue;
          tau += sigma0 * rho * STEP;
          if (tau >= need) {
            if (alpha > 0 && hash01(ray * 3.7 + bi) < (1 - Math.exp(-2 * alpha * t)) * 0.85) break;
            pts.push(dx * t, dy * t, se * t, 0.02 + hash01(ray * 1.3) * 0.07);
            break;
          }
        }
      }
    }
    if (pts.length) out.set(b.id, pts);
  });
  return out;
}
