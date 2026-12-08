/**
 * Model-free auto-labelling for LiDAR frames (runs in the browser, no learned weights):
 *
 *   1. RANSAC ground      — piecewise planes (10 m tiles) fitted by RANSAC on the lowest return
 *                            of every 1 m cell, validated against a global RANSAC plane and
 *                            blended bilinearly, so slopes / cambered roads are followed.
 *   2. Adaptive clustering — Euclidean clustering whose radius grows with range like the
 *                            LiDAR beam spacing (d = 2·r·tan(Δθ/2)), with a separate vertical
 *                            tolerance; clusters no class can explain are re-split with a
 *                            tighter radius (crowds, people next to cars).
 *   3. L-shape fitting     — "closeness" criterion rectangle search (Zhang et al., IV 2017) +
 *                            single-visible-face heading resolution.
 *   4. Class size priors   — one-sided Gaussian likelihood of the observed (partial) length,
 *                            width and height under nuScenes size statistics × point evidence;
 *                            boxes are completed to the prior size away from the sensor.
 *   5. Temporal tracking   — see tracker.ts (constant-velocity Kalman filter over a sequence).
 *
 * Frame: nuScenes LIDAR_TOP (x right, y forward, z up). The ego vehicle is never labelled.
 */
import type { Box3D } from '../types';
import {
  CLASS_PRIORS,
  OBJ_CLASSES,
  STRIDE,
  bevOverlap,
  fitRectangle,
  growToPrior,
  isEgoPoint,
  overlapsEgo,
  resolveSingleFace,
  round3,
  type ObjClass,
} from './geometry';

// ───────────────────────────── 1. RANSAC ground ─────────────────────────────

export interface Plane {
  a: number;
  b: number;
  c: number; // z = a·x + b·y + c
}

export interface RansacGround {
  at: (x: number, y: number) => number;
  global: Plane;
  tiles: number; // tiles with their own plane
  fallbackTiles: number; // tiles using the global plane
}

const TILE = 10;
const SEED_CELL = 1;

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Least-squares plane z = ax + by + c through the given points. */
function lsqPlane(xs: number[], ys: number[], zs: number[]): Plane | null {
  const n = xs.length;
  if (n < 3) return null;
  let sx = 0, sy = 0, sz = 0;
  for (let i = 0; i < n; i++) {
    sx += xs[i];
    sy += ys[i];
    sz += zs[i];
  }
  const mx = sx / n, my = sy / n, mz = sz / n;
  let xx = 0, xy = 0, yy = 0, xz = 0, yz = 0;
  for (let i = 0; i < n; i++) {
    const dx = xs[i] - mx, dy = ys[i] - my, dz = zs[i] - mz;
    xx += dx * dx;
    xy += dx * dy;
    yy += dy * dy;
    xz += dx * dz;
    yz += dy * dz;
  }
  const det = xx * yy - xy * xy;
  if (Math.abs(det) < 1e-6) return { a: 0, b: 0, c: mz };
  const a = (xz * yy - yz * xy) / det;
  const b = (yz * xx - xz * xy) / det;
  return { a, b, c: mz - a * mx - b * my };
}

/**
 * RANSAC plane fit: sample 3 seeds, reject planes steeper than `maxTilt`, keep the plane with
 * the most inliers (|residual| < thr), then refine by least squares on its inliers.
 */
function ransacPlane(xs: number[], ys: number[], zs: number[], rnd: () => number, iters = 80, thr = 0.15, maxTilt = 0.18): { plane: Plane; inliers: number } | null {
  const n = xs.length;
  if (n < 6) return null;
  let best: Plane | null = null;
  let bestIn = 0;
  for (let it = 0; it < iters; it++) {
    const i = Math.floor(rnd() * n), j = Math.floor(rnd() * n), k = Math.floor(rnd() * n);
    if (i === j || j === k || i === k) continue;
    const ux = xs[j] - xs[i], uy = ys[j] - ys[i], uz = zs[j] - zs[i];
    const vx = xs[k] - xs[i], vy = ys[k] - ys[i], vz = zs[k] - zs[i];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    if (Math.abs(nz) < 1e-6) continue;
    const a = -nx / nz, b = -ny / nz;
    if (Math.hypot(a, b) > maxTilt) continue; // ~10°: roads, ramps — not walls or car bonnets
    const c = zs[i] - a * xs[i] - b * ys[i];
    let cnt = 0;
    for (let q = 0; q < n; q++) if (Math.abs(zs[q] - (a * xs[q] + b * ys[q] + c)) < thr) cnt++;
    if (cnt > bestIn) {
      bestIn = cnt;
      best = { a, b, c };
    }
  }
  if (!best) return null;
  const ix: number[] = [], iy: number[] = [], iz: number[] = [];
  for (let q = 0; q < n; q++) {
    if (Math.abs(zs[q] - (best.a * xs[q] + best.b * ys[q] + best.c)) < thr) {
      ix.push(xs[q]);
      iy.push(ys[q]);
      iz.push(zs[q]);
    }
  }
  const refined = lsqPlane(ix, iy, iz) ?? best;
  return { plane: Math.hypot(refined.a, refined.b) > maxTilt ? best : refined, inliers: bestIn };
}

const groundCache = new WeakMap<Float32Array, RansacGround>();

export function ransacGround(buf: Float32Array, maxRange = 60): RansacGround {
  const cached = groundCache.get(buf);
  if (cached) return cached;

  // seeds: the lowest return of every 1 m cell (ground candidates)
  const NC = Math.ceil((2 * maxRange) / SEED_CELL);
  const low = new Float32Array(NC * NC).fill(Infinity);
  const n = Math.floor(buf.length / STRIDE);
  for (let i = 0; i < n; i++) {
    const x = buf[i * STRIDE], y = buf[i * STRIDE + 1], z = buf[i * STRIDE + 2];
    if (Math.abs(x) >= maxRange || Math.abs(y) >= maxRange || !Number.isFinite(z) || isEgoPoint(x, y, z)) continue;
    const c = Math.floor((y + maxRange) / SEED_CELL) * NC + Math.floor((x + maxRange) / SEED_CELL);
    if (z < low[c]) low[c] = z;
  }
  const SX: number[] = [], SY: number[] = [], SZ: number[] = [];
  for (let c = 0; c < NC * NC; c++) {
    if (low[c] === Infinity) continue;
    SX.push(((c % NC) + 0.5) * SEED_CELL - maxRange);
    SY.push((Math.floor(c / NC) + 0.5) * SEED_CELL - maxRange);
    SZ.push(low[c]);
  }

  const rnd = mulberry32(1234);
  // global plane from the seeds near the car (most reliable, densest)
  const gx: number[] = [], gy: number[] = [], gz: number[] = [];
  for (let i = 0; i < SX.length; i++) {
    if (Math.hypot(SX[i], SY[i]) < 25) {
      gx.push(SX[i]);
      gy.push(SY[i]);
      gz.push(SZ[i]);
    }
  }
  const global = ransacPlane(gx, gy, gz, rnd, 200, 0.2)?.plane ?? { a: 0, b: 0, c: -1.84 }; // nuScenes LIDAR_TOP height

  // per-tile planes
  const NT = Math.ceil((2 * maxRange) / TILE);
  const tiles: (Plane | null)[] = new Array(NT * NT).fill(null);
  const bx: number[][] = Array.from({ length: NT * NT }, () => []);
  const by: number[][] = Array.from({ length: NT * NT }, () => []);
  const bz: number[][] = Array.from({ length: NT * NT }, () => []);
  for (let i = 0; i < SX.length; i++) {
    const t = Math.floor((SY[i] + maxRange) / TILE) * NT + Math.floor((SX[i] + maxRange) / TILE);
    bx[t].push(SX[i]);
    by[t].push(SY[i]);
    bz[t].push(SZ[i]);
  }
  let own = 0;
  let fb = 0;
  for (let t = 0; t < NT * NT; t++) {
    if (!bx[t].length) continue;
    const tx = t % NT;
    const ty = Math.floor(t / NT);
    const cx = (tx + 0.5) * TILE - maxRange;
    const cy = (ty + 0.5) * TILE - maxRange;
    // support: this tile + its 8 neighbours (sparse far tiles still get a plane)
    const xs: number[] = [], ys: number[] = [], zs: number[] = [];
    for (let dy = -1; dy <= 1; dy++)
      for (let dx = -1; dx <= 1; dx++) {
        const ux = tx + dx, uy = ty + dy;
        if (ux < 0 || uy < 0 || ux >= NT || uy >= NT) continue;
        const u = uy * NT + ux;
        const wNear = dx === 0 && dy === 0;
        for (let q = 0; q < bx[u].length; q++) {
          // neighbours only contribute seeds within 5 m of this tile
          if (!wNear && (Math.abs(bx[u][q] - cx) > TILE / 2 + 5 || Math.abs(by[u][q] - cy) > TILE / 2 + 5)) continue;
          xs.push(bx[u][q]);
          ys.push(by[u][q]);
          zs.push(bz[u][q]);
        }
      }
    // lowest-point representative (GPF, Zermas et al. 2017): only seeds near the tile's low
    // percentile can be road — the lowest return of a cell under a canopy, an awning or a
    // façade is not ground and would otherwise out-vote the road
    if (xs.length >= 6) {
      const sorted = [...zs].sort((p, q) => p - q);
      const lpr = sorted[Math.floor(sorted.length * 0.1)] + 0.6;
      for (let q = xs.length - 1; q >= 0; q--) {
        if (zs[q] > lpr) {
          xs.splice(q, 1);
          ys.splice(q, 1);
          zs.splice(q, 1);
        }
      }
    }
    const res = ransacPlane(xs, ys, zs, rnd);
    const gAt = global.a * cx + global.b * cy + global.c;
    // accept only planes with real support that stay near the global ground (rejects tiles
    // filled by car roofs, walls or hedges where the road is hidden)
    if (res && res.inliers >= 6 && res.inliers >= xs.length * 0.2 && Math.abs(res.plane.a * cx + res.plane.b * cy + res.plane.c - gAt) < 1.0) {
      tiles[t] = res.plane;
      own++;
    } else if (bx[t].length) fb++;
  }

  const planeZ = (t: number, x: number, y: number) => {
    const p = tiles[t] ?? global;
    return p.a * x + p.b * y + p.c;
  };
  const at = (x: number, y: number) => {
    // bilinear blend of the four surrounding tile planes (no steps at tile borders)
    const fx = (x + maxRange) / TILE - 0.5;
    const fy = (y + maxRange) / TILE - 0.5;
    const x0 = Math.max(0, Math.min(NT - 1, Math.floor(fx)));
    const y0 = Math.max(0, Math.min(NT - 1, Math.floor(fy)));
    const x1 = Math.min(NT - 1, x0 + 1);
    const y1 = Math.min(NT - 1, y0 + 1);
    const tx = Math.max(0, Math.min(1, fx - x0));
    const ty = Math.max(0, Math.min(1, fy - y0));
    const z00 = planeZ(y0 * NT + x0, x, y);
    const z10 = planeZ(y0 * NT + x1, x, y);
    const z01 = planeZ(y1 * NT + x0, x, y);
    const z11 = planeZ(y1 * NT + x1, x, y);
    return (z00 * (1 - tx) + z10 * tx) * (1 - ty) + (z01 * (1 - tx) + z11 * tx) * ty;
  };
  const g: RansacGround = { at, global, tiles: own, fallbackTiles: fb };
  groundCache.set(buf, g);
  return g;
}

// ───────────────────────────── 2. Adaptive clustering ─────────────────────────────

/** Vertical angular resolution of the sensor (HDL-32E: 1.33°). */
const BEAM_DTHETA = (1.33 * Math.PI) / 180;

/** BEV / vertical linking distance at range r: grows with the gap between neighbouring beams. */
function epsAt(r: number, scale: number): { xy: number; z: number } {
  const beam = 2 * r * Math.tan(BEAM_DTHETA / 2);
  return { xy: Math.min(1.2, Math.max(0.5, 1.2 * beam)) * scale, z: Math.max(0.45, 2.2 * beam) * scale };
}

/** Region-growing clustering with a range-adaptive radius. Returns index lists into (X, Y, H). */
function adaptiveClusters(X: Float32Array, Y: Float32Array, H: Float32Array, idx: number[], scale: number, minPts: number): number[][] {
  const CELLSZ = 1.2 * scale + 1e-3;
  const key = (ix: number, iy: number) => (ix + 4096) * 8192 + (iy + 4096);
  const grid = new Map<number, number[]>();
  for (const i of idx) {
    const k = key(Math.floor(X[i] / CELLSZ), Math.floor(Y[i] / CELLSZ));
    let a = grid.get(k);
    if (!a) grid.set(k, (a = []));
    a.push(i);
  }
  const seen = new Set<number>();
  const out: number[][] = [];
  for (const s of idx) {
    if (seen.has(s)) continue;
    seen.add(s);
    const members = [s];
    for (let q = 0; q < members.length; q++) {
      const p = members[q];
      const e = epsAt(Math.hypot(X[p], Y[p]), scale);
      const e2 = e.xy * e.xy;
      const gx = Math.floor(X[p] / CELLSZ);
      const gy = Math.floor(Y[p] / CELLSZ);
      for (let dx = -1; dx <= 1; dx++)
        for (let dy = -1; dy <= 1; dy++) {
          const cell = grid.get(key(gx + dx, gy + dy));
          if (!cell) continue;
          for (const j of cell) {
            if (seen.has(j)) continue;
            const ex = X[j] - X[p];
            const ey = Y[j] - Y[p];
            if (ex * ex + ey * ey <= e2 && Math.abs(H[j] - H[p]) <= e.z) {
              seen.add(j);
              members.push(j);
            }
          }
        }
    }
    if (members.length >= minPts) out.push(members);
  }
  return out;
}

// ───────────────────────────── 4. Class size priors ─────────────────────────────

interface SizeStat {
  l: [number, number]; // mean, std
  w: [number, number];
  h: [number, number];
  prior: number; // class frequency prior
}

/** nuScenes size statistics (metres). Motorbikes are often parked without a rider. */
export const SIZE_STATS: Record<ObjClass, SizeStat> = {
  car: { l: [4.6, 0.5], w: [1.95, 0.2], h: [1.7, 0.25], prior: 1 },
  truck: { l: [7.5, 2.5], w: [2.6, 0.35], h: [3.2, 0.45], prior: 0.5 },
  motorbike: { l: [2.0, 0.3], w: [0.8, 0.2], h: [1.25, 0.3], prior: 0.8 },
  bicycle: { l: [1.7, 0.25], w: [0.6, 0.15], h: [1.2, 0.25], prior: 0.5 },
  pedestrian: { l: [0.7, 0.2], w: [0.65, 0.2], h: [1.72, 0.2], prior: 1 },
  bus: { l: [11.0, 1.5], w: [2.9, 0.2], h: [3.4, 0.35], prior: 0.35 },
  // VN composites: annotator-only classes, never proposed by auto-label (prior 0)
  cargo_motorbike: { l: [2.2, 0.3], w: [1.1, 0.2], h: [1.7, 0.3], prior: 0 },
  cargo_tricycle: { l: [2.9, 0.3], w: [1.35, 0.2], h: [1.5, 0.3], prior: 0 },
};

/**
 * Likelihood of an observed L×W footprint and height under a class. LiDAR sees only the
 * sensor-facing surfaces, so an extent *shorter* than the class mean is only mildly penalised
 * (one-sided Gaussian with 3× std), while a *longer* one is penalised with the full std.
 */
export function sizeLikelihood(cls: ObjClass, l: number, w: number, h: number): number {
  const s = SIZE_STATS[cls];
  const z = (obs: number, [m, sd]: [number, number], under: number) => (obs >= m ? (obs - m) / sd : (m - obs) / (sd * under));
  // vehicles are often seen by one face only (rear/front ≈ 1.8 m of a 4.6 m car): very lenient
  const vehicle = cls === 'car' || cls === 'truck';
  const zl = z(l, s.l, vehicle ? 5 : 3);
  const zw = z(w, s.w, vehicle ? 4 : 2);
  const zh = z(h, s.h, cls === 'truck' ? 1 : 1.6); // a truck is tall even when partly seen
  return Math.exp(-0.5 * (zl * zl + zw * zw + zh * zh)) * s.prior;
}

// ───────────────────────────── pipeline ─────────────────────────────

export interface AutoLabelOptions {
  maxRange?: number;
  /**
   * Only boxes scoring at least this are returned (score = class-size likelihood × point
   * evidence, 0..1). Raise it to drop doubtful proposals (poles, bushes, fragments).
   */
  scoreThreshold?: number;
}

export const DEFAULT_AUTO_LABEL: Required<AutoLabelOptions> = { maxRange: 45, scoreThreshold: 0.35 };

/** Score below which a cluster counts as "not explained" and gets re-split (segmentation only;
 *  independent of the user's output threshold so changing the slider does not change clusters). */
const SPLIT_SCORE = 0.2;

export interface AutoLabelStats {
  groundTiles: number;
  fallbackTiles: number;
  nonGround: number;
  clusters: number;
  resplit: number;
  boxes: number;
  belowThreshold: number; // proposals hidden by the score threshold
  ms: number;
}

/** Points needed before a cluster is trusted (evidence factor 1 − e^(−n/k)). */
const EVIDENCE_K = 6;

export function autoLabelSceneDetailed(buf: Float32Array, options: AutoLabelOptions = {}): { boxes: Box3D[]; stats: AutoLabelStats } {
  const t0 = performance.now();
  const { maxRange, scoreThreshold } = { ...DEFAULT_AUTO_LABEL, ...options };
  const minScore = SPLIT_SCORE;
  const ground = ransacGround(buf);

  // non-ground points (height above the RANSAC ground)
  const n = Math.floor(buf.length / STRIDE);
  const X = new Float32Array(n);
  const Y = new Float32Array(n);
  const H = new Float32Array(n);
  const idx: number[] = [];
  for (let i = 0; i < n; i++) {
    const x = buf[i * STRIDE], y = buf[i * STRIDE + 1], z = buf[i * STRIDE + 2];
    if (Math.hypot(x, y) > maxRange || !Number.isFinite(x + y + z) || isEgoPoint(x, y, z)) continue;
    const h = z - ground.at(x, y);
    if (h > 0.2 && h < 4.5) {
      X[i] = x;
      Y[i] = y;
      H[i] = h;
      idx.push(i);
    }
  }

  const proposals: Box3D[] = [];
  let resplit = 0;
  let clusterCount = 0;

  const evaluate = (cl: number[]): { box: Box3D; score: number } | null => {
    let hMin = Infinity, hMax = -Infinity;
    const xs: number[] = [], ys: number[] = [];
    for (const i of cl) {
      xs.push(X[i]);
      ys.push(Y[i]);
      if (H[i] < hMin) hMin = H[i];
      if (H[i] > hMax) hMax = H[i];
    }
    if (hMin > 0.8) return null; // floating: canopy, signs, overhangs
    const rect = fitRectangle(xs, ys);
    let best: ObjClass | null = null;
    let bestLike = 0;
    for (const c of OBJ_CLASSES) {
      if (SIZE_STATS[c].prior <= 0) continue;
      const like = sizeLikelihood(c, rect.l, rect.w, hMax);
      if (like > bestLike) {
        bestLike = like;
        best = c;
      }
    }
    if (!best) return null;
    const score = bestLike * (1 - Math.exp(-cl.length / EVIDENCE_K));
    const prior = CLASS_PRIORS[best];
    const oriented = resolveSingleFace(rect, best);
    let box: Box3D = {
      id: '',
      class: best,
      cx: rect.cx,
      cy: rect.cy,
      cz: 0,
      dx: Math.max(oriented.l, 0.3),
      dy: Math.max(oriented.w, 0.3),
      dz: 0,
      yaw: oriented.yaw,
      source: 'auto_label',
      score: Number(Math.min(0.99, score).toFixed(2)),
    };
    box = growToPrior(box, prior);
    const gz = ground.at(box.cx, box.cy);
    box.dz = Math.min(prior.maxH, Math.max(hMax + 0.05, prior.minH));
    box.cz = gz + box.dz / 2;
    return { box: round3(box), score };
  };

  // coarse-to-fine: a cluster no class explains well is re-clustered with a tighter radius
  const process = (cl: number[], scale: number, depth: number) => {
    if (cl.length > 4000) {
      if (depth < 2) {
        resplit++;
        for (const sub of adaptiveClusters(X, Y, H, cl, scale * 0.6, 4)) process(sub, scale * 0.6, depth + 1);
      }
      return;
    }
    const r = evaluate(cl);
    const good = r && r.score >= minScore;
    // under-segmentation: nothing fits, or a "truck" lower than trucks are (parked cars in a row)
    const suspicious = !good || (r.box.class === 'truck' && r.box.dz < 2.6);
    if (suspicious && depth < 2 && cl.length >= 8) {
      const subs = adaptiveClusters(X, Y, H, cl, scale * 0.6, 4);
      if (subs.length > 1) {
        const kids = subs.map((s) => evaluate(s)).filter((k) => k && k.score >= minScore);
        // keep the split if it explains the cluster better than the whole did
        if (!good || kids.length >= 2) {
          resplit++;
          for (const sub of subs) process(sub, scale * 0.6, depth + 1);
          return;
        }
      }
    }
    // keep every explained cluster; the user's score threshold filters at the end
    if (r && r.score > 0.01) proposals.push(r.box);
  };
  const clusters = adaptiveClusters(X, Y, H, idx, 1, 4);
  clusterCount = clusters.length;
  for (const cl of clusters) process(cl, 1, 0);

  // never the ego vehicle; resolve overlaps between grown boxes (keep the better-scored one)
  proposals.sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
  const kept: Box3D[] = [];
  for (const p of proposals) {
    if (overlapsEgo(p)) continue;
    if (kept.some((k) => bevOverlap(k, p, -0.15))) continue;
    kept.push({ ...p, id: `auto_${kept.length}` });
  }
  const boxes = kept.filter((b) => (b.score ?? 0) >= scoreThreshold);

  return {
    boxes,
    stats: {
      groundTiles: ground.tiles,
      fallbackTiles: ground.fallbackTiles,
      nonGround: idx.length,
      clusters: clusterCount,
      resplit,
      boxes: boxes.length,
      belowThreshold: kept.length - boxes.length,
      ms: performance.now() - t0,
    },
  };
}

export function autoLabelScene(buf: Float32Array, options: AutoLabelOptions = {}): Box3D[] {
  return autoLabelSceneDetailed(buf, options).boxes;
}
