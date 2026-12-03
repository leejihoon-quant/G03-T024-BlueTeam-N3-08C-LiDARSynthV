/**
 * LiDAR geometry toolkit for the Studio (all coordinates in the LiDAR frame:
 * nuScenes LIDAR_TOP — x right, y forward, z up — sensor at the origin).
 *
 *  - Ground estimation (BEV grid, robust low percentile + hole filling)
 *  - Detection ↔ GT matching (nuScenes 2 m BEV centre-distance criterion, greedy by score)
 *  - Cuboid helpers (local frame, containment, BEV overlap via SAT)
 *  - Auto-fit cuboid from a seed click (Euclidean clustering + L-shape "closeness" fitting)
 *  - Scene auto-labelling proposals (cluster → fit → size-based class gating → NMS)
 *  - Collision-free, ground-aligned object placement
 *  - Ray-cast object insertion (HDL-32E beam pattern) + occlusion test for background points
 */
import type { Box3D } from '../types';

export const STRIDE = 5; // x, y, z, intensity, label

export type ObjClass = 'car' | 'truck' | 'motorbike' | 'bicycle' | 'pedestrian';
export const OBJ_CLASSES: ObjClass[] = ['car', 'truck', 'motorbike', 'bicycle', 'pedestrian'];

interface ClassPrior {
  l: number;
  w: number;
  h: number;
  minH: number;
  maxH: number;
}

/** Mean nuScenes object sizes (metres) used as priors when only part of an object is visible. */
export const CLASS_PRIORS: Record<ObjClass, ClassPrior> = {
  car: { l: 4.6, w: 1.95, h: 1.7, minH: 1.2, maxH: 2.4 },
  truck: { l: 6.9, w: 2.5, h: 2.9, minH: 2.0, maxH: 4.2 },
  motorbike: { l: 2.0, w: 0.8, h: 1.5, minH: 0.9, maxH: 2.0 },
  bicycle: { l: 1.7, w: 0.6, h: 1.3, minH: 0.8, maxH: 1.9 },
  pedestrian: { l: 0.7, w: 0.7, h: 1.75, minH: 1.0, maxH: 2.1 },
};

/** Studio palette per class (existing cyan / emerald / amber accents + two extras). */
export const CLASS_COLORS: Record<ObjClass, string> = {
  car: '#00E0FF',
  truck: '#A78BFA',
  motorbike: '#00FF66',
  bicycle: '#F472B6',
  pedestrian: '#FBBF24',
};

export function classColor(cls: string): string {
  return CLASS_COLORS[cls as ObjClass] ?? '#94A3B8';
}

export function priorFor(cls: string): ClassPrior {
  return CLASS_PRIORS[(cls in CLASS_PRIORS ? cls : 'car') as ObjClass];
}

// ───────────────────────────── Ego vehicle ─────────────────────────────

/**
 * The scenes are stored in the nuScenes LIDAR_TOP frame: x right, **y forward**, z up.
 * (Verified from the data: the ego's bonnet returns sit at y ≈ 1.5–2.1 m in every scene,
 * and the self-occlusion blind zone is elongated along y.)
 */
export const EGO_HEADING = Math.PI / 2;

/**
 * Ego vehicle (Renault Zoe, 4.08 × 1.73 × 1.56 m) expressed in the sensor frame:
 * LIDAR_TOP sits ~0.94 m ahead of the rear axle and ~1.84 m above the road, so the body spans
 * y ∈ [-1.6, 2.5] m, x ∈ [-0.87, 0.87] m.
 */
export const EGO_BOX: Box3D = {
  id: 'ego',
  class: 'ego',
  cx: 0,
  cy: 0.45,
  cz: -1.06,
  dx: 4.1,
  dy: 1.75,
  dz: 1.6,
  yaw: EGO_HEADING,
};

/** Sensor self-returns (points collapsed at the origin) and returns from the ego body. */
export function isEgoPoint(x: number, y: number, z: number): boolean {
  if (x * x + y * y + z * z < 1.0) return true;
  if (Math.abs(x) > 1.4 || y < -2.2 || y > 3.1) return false;
  return boxContains(EGO_BOX, x, y, z, 0.25);
}

/** True when a BEV location falls on the ego vehicle footprint. */
export function inEgoFootprint(x: number, y: number, margin = 0.3): boolean {
  const [lx, ly] = toLocal(EGO_BOX, x, y, EGO_BOX.cz);
  return Math.abs(lx) <= EGO_BOX.dx / 2 + margin && Math.abs(ly) <= EGO_BOX.dy / 2 + margin;
}

/** True when a cuboid overlaps the ego vehicle in BEV. */
export function overlapsEgo(b: Box3D, margin = 0.3): boolean {
  return bevOverlap(b, EGO_BOX, margin);
}

/** Deterministic hash in [0, 1). */
export function hash01(i: number): number {
  const s = Math.sin(i * 12.9898 + 78.233) * 43758.5453;
  return s - Math.floor(s);
}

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

// ───────────────────────────── Ground ─────────────────────────────

export interface GroundGrid {
  cell: number;
  min: number;
  n: number;
  heights: Float32Array;
  fallback: number;
  at: (x: number, y: number) => number;
}

const groundCache = new WeakMap<Float32Array, GroundGrid>();

/** Ground height grid for a point buffer (cached per buffer instance). */
export function getGround(buf: Float32Array): GroundGrid {
  let g = groundCache.get(buf);
  if (!g) {
    g = buildGround(buf);
    groundCache.set(buf, g);
  }
  return g;
}

function buildGround(buf: Float32Array, cell = 2.0, extent = 80): GroundGrid {
  const count = Math.floor(buf.length / STRIDE);
  const near: number[] = [];
  for (let i = 0; i < count; i++) {
    const x = buf[i * STRIDE];
    const y = buf[i * STRIDE + 1];
    const z = buf[i * STRIDE + 2];
    if (isEgoPoint(x, y, z)) continue;
    if (Math.abs(x) < 30 && Math.abs(y) < 30) near.push(z);
  }
  near.sort((a, b) => a - b);
  const fallback = near.length ? near[Math.floor(near.length * 0.15)] : -1.8;

  const n = Math.ceil((2 * extent) / cell);
  const buckets = new Map<number, number[]>();
  for (let i = 0; i < count; i++) {
    if (isEgoPoint(buf[i * STRIDE], buf[i * STRIDE + 1], buf[i * STRIDE + 2])) continue;
    const ix = Math.floor((buf[i * STRIDE] + extent) / cell);
    const iy = Math.floor((buf[i * STRIDE + 1] + extent) / cell);
    if (ix < 0 || iy < 0 || ix >= n || iy >= n) continue;
    const k = iy * n + ix;
    let arr = buckets.get(k);
    if (!arr) buckets.set(k, (arr = []));
    arr.push(buf[i * STRIDE + 2]);
  }

  let heights = new Float32Array(n * n).fill(NaN);
  buckets.forEach((arr, k) => {
    if (arr.length < 3) return;
    arr.sort((a, b) => a - b);
    const h = arr[Math.floor(arr.length * 0.1)];
    // Cells that only see roofs / walls / canopy are not ground
    if (h < fallback + 0.9 && h > fallback - 1.5) heights[k] = h;
  });

  // Outlier rejection: a cell much higher than its valid neighbours' median is an object, not road
  const cleaned = heights.slice();
  for (let iy = 0; iy < n; iy++) {
    for (let ix = 0; ix < n; ix++) {
      const k = iy * n + ix;
      if (Number.isNaN(heights[k])) continue;
      const nb: number[] = [];
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          if (!dx && !dy) continue;
          const jx = ix + dx;
          const jy = iy + dy;
          if (jx < 0 || jy < 0 || jx >= n || jy >= n) continue;
          const v = heights[jy * n + jx];
          if (!Number.isNaN(v)) nb.push(v);
        }
      if (nb.length >= 3) {
        nb.sort((a, b) => a - b);
        const med = nb[Math.floor(nb.length / 2)];
        if (heights[k] > med + 0.35) cleaned[k] = med;
      }
    }
  }
  heights = cleaned;

  // Fill holes by neighbour averaging
  for (let pass = 0; pass < 12; pass++) {
    const next = heights.slice();
    let changed = false;
    for (let iy = 0; iy < n; iy++) {
      for (let ix = 0; ix < n; ix++) {
        const k = iy * n + ix;
        if (!Number.isNaN(heights[k])) continue;
        let sum = 0;
        let c = 0;
        for (let dy = -1; dy <= 1; dy++)
          for (let dx = -1; dx <= 1; dx++) {
            const jx = ix + dx;
            const jy = iy + dy;
            if (jx < 0 || jy < 0 || jx >= n || jy >= n) continue;
            const v = heights[jy * n + jx];
            if (!Number.isNaN(v)) {
              sum += v;
              c++;
            }
          }
        if (c) {
          next[k] = sum / c;
          changed = true;
        }
      }
    }
    heights = next;
    if (!changed) break;
  }
  for (let k = 0; k < heights.length; k++) if (Number.isNaN(heights[k])) heights[k] = fallback;

  const h = heights;
  return {
    cell,
    min: -extent,
    n,
    heights: h,
    fallback,
    at: (x: number, y: number) => {
      const ix = Math.min(n - 1, Math.max(0, Math.floor((x + extent) / cell)));
      const iy = Math.min(n - 1, Math.max(0, Math.floor((y + extent) / cell)));
      return h[iy * n + ix];
    },
  };
}

// ───────────────────────────── Cuboid helpers ─────────────────────────────

export function toLocal(b: Box3D, x: number, y: number, z: number): [number, number, number] {
  const dx = x - b.cx;
  const dy = y - b.cy;
  const c = Math.cos(b.yaw);
  const s = Math.sin(b.yaw);
  return [dx * c + dy * s, -dx * s + dy * c, z - b.cz];
}

export function localDeltaToWorld(yaw: number, dlx: number, dly: number): [number, number] {
  const c = Math.cos(yaw);
  const s = Math.sin(yaw);
  return [dlx * c - dly * s, dlx * s + dly * c];
}

export function boxContains(b: Box3D, x: number, y: number, z: number, margin = 0): boolean {
  const [lx, ly, lz] = toLocal(b, x, y, z);
  return (
    Math.abs(lx) <= b.dx / 2 + margin &&
    Math.abs(ly) <= b.dy / 2 + margin &&
    Math.abs(lz) <= b.dz / 2 + margin
  );
}

export function countPointsInBox(buf: Float32Array, b: Box3D, margin = 0): number {
  const r = Math.hypot(b.dx, b.dy) / 2 + margin;
  const n = Math.floor(buf.length / STRIDE);
  let c = 0;
  for (let i = 0; i < n; i++) {
    const x = buf[i * STRIDE];
    const y = buf[i * STRIDE + 1];
    if (Math.abs(x - b.cx) > r || Math.abs(y - b.cy) > r) continue;
    if (boxContains(b, x, y, buf[i * STRIDE + 2], margin)) c++;
  }
  return c;
}

export function bevCorners(b: Box3D, margin = 0): [number, number][] {
  const hx = b.dx / 2 + margin;
  const hy = b.dy / 2 + margin;
  return (
    [
      [hx, hy],
      [-hx, hy],
      [-hx, -hy],
      [hx, -hy],
    ] as [number, number][]
  ).map(([lx, ly]) => {
    const [dx, dy] = localDeltaToWorld(b.yaw, lx, ly);
    return [b.cx + dx, b.cy + dy];
  });
}

/** Separating-axis test for two oriented BEV rectangles. */
export function bevOverlap(a: Box3D, b: Box3D, margin = 0): boolean {
  const ca = bevCorners(a, margin);
  const cb = bevCorners(b, margin);
  const axes = [a.yaw, a.yaw + Math.PI / 2, b.yaw, b.yaw + Math.PI / 2];
  for (const th of axes) {
    const ux = Math.cos(th);
    const uy = Math.sin(th);
    let aMin = Infinity;
    let aMax = -Infinity;
    let bMin = Infinity;
    let bMax = -Infinity;
    for (const [x, y] of ca) {
      const p = x * ux + y * uy;
      aMin = Math.min(aMin, p);
      aMax = Math.max(aMax, p);
    }
    for (const [x, y] of cb) {
      const p = x * ux + y * uy;
      bMin = Math.min(bMin, p);
      bMax = Math.max(bMax, p);
    }
    if (aMax < bMin || bMax < aMin) return false;
  }
  return true;
}

/** Re-seat a cuboid so its bottom face rests on the local ground. */
export function snapToGround(b: Box3D, ground: GroundGrid): Box3D {
  const gz = ground.at(b.cx, b.cy);
  return { ...b, cz: Number((gz + b.dz / 2).toFixed(3)) };
}

export function normalizeYaw(yaw: number): number {
  let a = yaw % (2 * Math.PI);
  if (a > Math.PI) a -= 2 * Math.PI;
  if (a <= -Math.PI) a += 2 * Math.PI;
  return a;
}

// ───────────────────────────── Matching ─────────────────────────────

export const MATCH_DIST_M = 2.0;

export interface MatchResult {
  tp: { pred: Box3D; gt: Box3D; dist: number }[];
  fp: Box3D[];
  fn: Box3D[];
}

/**
 * nuScenes-style matching: a prediction is a true positive when its BEV centre lies within
 * `thr` metres of a not-yet-matched GT box of the same class. Predictions are assigned
 * greedily in descending score order, so every GT box is matched at most once.
 */
export function matchDetections(preds: Box3D[], gts: Box3D[], thr = MATCH_DIST_M): MatchResult {
  const order = [...preds].sort((a, b) => (b.score ?? 1) - (a.score ?? 1));
  const used = new Set<number>();
  const tp: MatchResult['tp'] = [];
  const fp: Box3D[] = [];
  for (const p of order) {
    let best = -1;
    let bestD = thr;
    for (let j = 0; j < gts.length; j++) {
      if (used.has(j) || gts[j].class !== p.class) continue;
      const d = Math.hypot(gts[j].cx - p.cx, gts[j].cy - p.cy);
      if (d <= bestD) {
        bestD = d;
        best = j;
      }
    }
    if (best >= 0) {
      used.add(best);
      tp.push({ pred: p, gt: gts[best], dist: bestD });
    } else {
      fp.push(p);
    }
  }
  return { tp, fp, fn: gts.filter((_, j) => !used.has(j)) };
}

// ───────────────────────────── Clustering & fitting ─────────────────────────────

/** Grid-hashed Euclidean clustering over a flat xyz array. Returns index lists. */
function euclideanClusters(xyz: Float32Array, eps: number, minPts: number): number[][] {
  const n = xyz.length / 3;
  const key = (ix: number, iy: number) => (ix + 4096) * 8192 + (iy + 4096);
  const grid = new Map<number, number[]>();
  for (let i = 0; i < n; i++) {
    const k = key(Math.floor(xyz[i * 3] / eps), Math.floor(xyz[i * 3 + 1] / eps));
    let arr = grid.get(k);
    if (!arr) grid.set(k, (arr = []));
    arr.push(i);
  }
  const label = new Int32Array(n).fill(-1);
  const clusters: number[][] = [];
  const eps2 = eps * eps;
  for (let i = 0; i < n; i++) {
    if (label[i] >= 0) continue;
    const cid = clusters.length;
    const members: number[] = [i];
    label[i] = cid;
    for (let q = 0; q < members.length; q++) {
      const p = members[q];
      const px = xyz[p * 3];
      const py = xyz[p * 3 + 1];
      const pz = xyz[p * 3 + 2];
      const gx = Math.floor(px / eps);
      const gy = Math.floor(py / eps);
      for (let dx = -1; dx <= 1; dx++)
        for (let dy = -1; dy <= 1; dy++) {
          const cell = grid.get(key(gx + dx, gy + dy));
          if (!cell) continue;
          for (const j of cell) {
            if (label[j] >= 0) continue;
            const ex = xyz[j * 3] - px;
            const ey = xyz[j * 3 + 1] - py;
            const ez = xyz[j * 3 + 2] - pz;
            if (ex * ex + ey * ey + ez * ez <= eps2) {
              label[j] = cid;
              members.push(j);
            }
          }
        }
    }
    clusters.push(members);
  }
  return clusters.filter((c) => c.length >= minPts);
}

/**
 * L-shape rectangle fitting with the "closeness" criterion (Zhang et al., IV 2017):
 * search heading in [0°, 90°) and keep the orientation whose rectangle edges hug the points.
 */
function fitRectangle(xs: number[], ys: number[]): { cx: number; cy: number; l: number; w: number; yaw: number } {
  let bestScore = -Infinity;
  let best = { th: 0, c1min: 0, c1max: 0, c2min: 0, c2max: 0 };
  const n = xs.length;
  const c1 = new Float64Array(n);
  const c2 = new Float64Array(n);
  for (let deg = 0; deg < 90; deg += 1) {
    const th = (deg * Math.PI) / 180;
    const c = Math.cos(th);
    const s = Math.sin(th);
    let c1min = Infinity;
    let c1max = -Infinity;
    let c2min = Infinity;
    let c2max = -Infinity;
    for (let i = 0; i < n; i++) {
      c1[i] = xs[i] * c + ys[i] * s;
      c2[i] = -xs[i] * s + ys[i] * c;
      if (c1[i] < c1min) c1min = c1[i];
      if (c1[i] > c1max) c1max = c1[i];
      if (c2[i] < c2min) c2min = c2[i];
      if (c2[i] > c2max) c2max = c2[i];
    }
    let score = 0;
    for (let i = 0; i < n; i++) {
      const d1 = Math.min(c1max - c1[i], c1[i] - c1min);
      const d2 = Math.min(c2max - c2[i], c2[i] - c2min);
      score += 1 / Math.max(Math.min(d1, d2), 0.01);
    }
    if (score > bestScore) {
      bestScore = score;
      best = { th, c1min, c1max, c2min, c2max };
    }
  }
  const { th, c1min, c1max, c2min, c2max } = best;
  const m1 = (c1min + c1max) / 2;
  const m2 = (c2min + c2max) / 2;
  const c = Math.cos(th);
  const s = Math.sin(th);
  let l = c1max - c1min;
  let w = c2max - c2min;
  let yaw = th;
  if (w > l) {
    [l, w] = [w, l];
    yaw = th + Math.PI / 2;
  }
  return { cx: m1 * c - m2 * s, cy: m1 * s + m2 * c, l, w, yaw: normalizeYaw(yaw) };
}

/**
 * LiDAR only sees the sensor-facing side of an object, so a fitted rectangle is often too
 * small. Grow undersized dimensions to the class prior, extending *away* from the sensor.
 */
function growToPrior(b: Box3D, prior: ClassPrior): Box3D {
  const out = { ...b };
  const ux = Math.cos(b.yaw);
  const uy = Math.sin(b.yaw);
  if (out.dx < prior.l * 0.8) {
    const need = prior.l - out.dx;
    const sign = out.cx * ux + out.cy * uy >= 0 ? 1 : -1;
    out.cx += (ux * sign * need) / 2;
    out.cy += (uy * sign * need) / 2;
    out.dx = prior.l;
  }
  const vx = -uy;
  const vy = ux;
  if (out.dy < prior.w * 0.8) {
    const need = prior.w - out.dy;
    const sign = out.cx * vx + out.cy * vy >= 0 ? 1 : -1;
    out.cx += (vx * sign * need) / 2;
    out.cy += (vy * sign * need) / 2;
    out.dy = prior.w;
  }
  return out;
}

/**
 * When only one face of a vehicle is visible (e.g. just the rear), the fitted rectangle's
 * long side may actually be the vehicle's *width*, which flips heading by 90°. If the
 * observed long side is no longer than the class width, the visible face is (almost always)
 * the front or rear, so the length axis is perpendicular to it.
 */
function resolveSingleFace(rect: { l: number; w: number; yaw: number }, cls: string) {
  if (cls === 'pedestrian') return rect;
  const prior = priorFor(cls);
  if (rect.l > prior.w * 1.3) return rect; // L-shape or a long side is visible → unambiguous
  return { l: rect.w, w: rect.l, yaw: normalizeYaw(rect.yaw + Math.PI / 2) };
}

function round3(b: Box3D): Box3D {
  const r = (v: number) => Number(v.toFixed(3));
  return { ...b, cx: r(b.cx), cy: r(b.cy), cz: r(b.cz), dx: r(b.dx), dy: r(b.dy), dz: r(b.dz), yaw: r(b.yaw) };
}

export interface FitResult {
  box: Box3D;
  points: number;
  fitted: boolean;
}

/** CVAT-style "click to auto-fit": cluster the non-ground points around a seed and fit a cuboid. */
export function autoFitCuboid(
  buf: Float32Array,
  ground: GroundGrid,
  seedX: number,
  seedY: number,
  cls: string,
  id: string,
): FitResult {
  const prior = priorFor(cls);
  const radius = Math.max(prior.l, 1.2) * 0.9 + 0.8;
  const gz0 = ground.at(seedX, seedY);
  const priorBox = (): Box3D => ({
    id,
    class: cls,
    cx: seedX,
    cy: seedY,
    cz: gz0 + prior.h / 2,
    dx: prior.l,
    dy: prior.w,
    dz: prior.h,
    yaw: normalizeYaw(Math.atan2(seedY, seedX)),
  });

  const n = Math.floor(buf.length / STRIDE);
  const sel: number[] = [];
  for (let i = 0; i < n; i++) {
    const x = buf[i * STRIDE];
    const y = buf[i * STRIDE + 1];
    if (Math.abs(x - seedX) > radius * 1.6 || Math.abs(y - seedY) > radius * 1.6) continue;
    if (Math.hypot(x - seedX, y - seedY) > radius * 1.6) continue;
    const z = buf[i * STRIDE + 2];
    if (isEgoPoint(x, y, z)) continue;
    const gz = ground.at(x, y);
    if (z > gz + 0.2 && z < gz + prior.maxH + 0.6) sel.push(x, y, z);
  }
  if (sel.length < 9) return { box: round3(priorBox()), points: sel.length / 3, fitted: false };

  const xyz = new Float32Array(sel);
  const eps = cls === 'car' || cls === 'truck' ? 0.7 : 0.45;
  const clusters = euclideanClusters(xyz, eps, 3);
  let chosen: number[] | null = null;
  let chosenD = radius;
  for (const cl of clusters) {
    let d = Infinity;
    for (const i of cl) d = Math.min(d, Math.hypot(xyz[i * 3] - seedX, xyz[i * 3 + 1] - seedY));
    if (d < chosenD) {
      chosenD = d;
      chosen = cl;
    }
  }
  if (!chosen) return { box: round3(priorBox()), points: 0, fitted: false };

  const xs = chosen.map((i) => xyz[i * 3]);
  const ys = chosen.map((i) => xyz[i * 3 + 1]);
  const maxZ = Math.max(...chosen.map((i) => xyz[i * 3 + 2]));
  const raw = fitRectangle(xs, ys);
  const rect = { ...raw, ...resolveSingleFace(raw, cls) };
  let box: Box3D = {
    id,
    class: cls,
    cx: rect.cx,
    cy: rect.cy,
    cz: 0,
    dx: Math.max(rect.l, 0.3),
    dy: Math.max(rect.w, 0.3),
    dz: prior.h,
    yaw: rect.yaw,
  };
  box = growToPrior(box, prior);
  const gz = ground.at(box.cx, box.cy);
  const top = Math.min(gz + prior.maxH, Math.max(maxZ + 0.05, gz + prior.minH));
  box.dz = top - gz;
  box.cz = gz + box.dz / 2;
  return { box: round3(box), points: chosen.length, fitted: true };
}

function classifyBySize(l: number, w: number, h: number): ObjClass | null {
  if (h < 0.8 || h > 4.3) return null;
  if (l > 3 && w < 0.45) return null; // walls, fences, kerbs
  if (l <= 1.2 && w <= 1.2 && h >= 1.1 && h <= 2.2) return 'pedestrian';
  if (l <= 2.6 && w <= 1.3 && h >= 0.8 && h <= 2.0) return 'motorbike';
  if (l >= 1.5 && l <= 6.2 && w <= 2.7 && h >= 1.0 && h <= 2.5) return 'car';
  if (l > 5 && l <= 12.5 && w <= 3.2 && h > 2.2) return 'truck';
  return null;
}

/**
 * Geometric auto-labelling proposals for the whole frame (no learned model):
 * remove ground → Euclidean clustering → L-shape fit → size-based class gating →
 * grow to class prior → ground-align → NMS. Meant as pre-annotations for human review.
 */
export function autoLabelScene(buf: Float32Array, ground: GroundGrid, maxRange = 45): Box3D[] {
  const n = Math.floor(buf.length / STRIDE);
  const sel: number[] = [];
  for (let i = 0; i < n; i++) {
    const x = buf[i * STRIDE];
    const y = buf[i * STRIDE + 1];
    if (Math.hypot(x, y) > maxRange) continue;
    const z = buf[i * STRIDE + 2];
    if (isEgoPoint(x, y, z)) continue; // sensor self-returns + ego body
    const gz = ground.at(x, y);
    if (z > gz + 0.3 && z < gz + 4.5) sel.push(x, y, z);
  }
  const xyz = new Float32Array(sel);
  const clusters = euclideanClusters(xyz, 0.55, 6);

  const proposals: Box3D[] = [];
  clusters.forEach((cl, ci) => {
    if (cl.length > 2500) return; // façades / vegetation masses
    const xs = cl.map((i) => xyz[i * 3]);
    const ys = cl.map((i) => xyz[i * 3 + 1]);
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (const i of cl) {
      minZ = Math.min(minZ, xyz[i * 3 + 2]);
      maxZ = Math.max(maxZ, xyz[i * 3 + 2]);
    }
    const rect = fitRectangle(xs, ys);
    const gz = ground.at(rect.cx, rect.cy);
    if (minZ - gz > 0.9) return; // floating: canopy, signs, overhangs
    const h = maxZ - gz;
    const cls = classifyBySize(rect.l, rect.w, h);
    if (!cls) return;
    const prior = priorFor(cls);
    const oriented = resolveSingleFace(rect, cls);
    let box: Box3D = {
      id: `auto_${ci}`,
      class: cls,
      cx: rect.cx,
      cy: rect.cy,
      cz: 0,
      dx: Math.max(oriented.l, 0.3),
      dy: Math.max(oriented.w, 0.3),
      dz: 0,
      yaw: oriented.yaw,
      source: 'auto_label',
      score: Number(Math.min(0.99, 0.35 + cl.length / 80).toFixed(2)),
    };
    box = growToPrior(box, prior);
    const g2 = ground.at(box.cx, box.cy);
    const top = Math.min(g2 + prior.maxH, Math.max(maxZ + 0.05, g2 + prior.minH));
    box.dz = top - g2;
    box.cz = g2 + box.dz / 2;
    if (overlapsEgo(box)) return; // never label the ego vehicle
    proposals.push(round3(box));
  });

  // Non-maximum suppression in BEV
  proposals.sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
  const kept: Box3D[] = [];
  for (const p of proposals) {
    if (kept.some((k) => Math.hypot(k.cx - p.cx, k.cy - p.cy) < 1.0 || bevOverlap(k, p, -0.15))) continue;
    kept.push(p);
  }
  return kept;
}

// ───────────────────────────── Insertion ─────────────────────────────

/**
 * Find a collision-free, ground-supported placement for a new object.
 * Checks: ground support under the footprint, free space (no non-ground returns inside the
 * cuboid volume) and BEV clearance from every existing box.
 */
export function findFreePlacement(
  buf: Float32Array,
  ground: GroundGrid,
  cls: string,
  existing: Box3D[],
  attempt: number,
  id: string,
): Box3D | null {
  const prior = priorFor(cls);
  const rng = mulberry32(attempt * 7919 + cls.length * 131 + 17);
  const n = Math.floor(buf.length / STRIDE);

  for (let k = 0; k < 500; k++) {
    const r = 6 + rng() * 24;
    let az = EGO_HEADING + (rng() - 0.5) * Math.PI * 0.85;
    if (k % 4 === 3) az += Math.PI;
    const cx = r * Math.cos(az);
    const cy = r * Math.sin(az);
    const yaw = EGO_HEADING + (rng() < 0.5 ? 0 : Math.PI) + (rng() - 0.5) * 0.25;
    const gz = ground.at(cx, cy);
    const cand: Box3D = {
      id,
      class: cls,
      cx,
      cy,
      cz: gz + prior.h / 2,
      dx: prior.l,
      dy: prior.w,
      dz: prior.h,
      yaw: normalizeYaw(yaw),
      source: 'live_inserted',
      score: 0.99,
    };
    if (overlapsEgo(cand, 1.0) || existing.some((e) => bevOverlap(e, cand, 0.4))) continue;

    const reach = Math.hypot(prior.l, prior.w) / 2 + 1.0;
    let support = 0;
    let blocked = false;
    for (let i = 0; i < n && !blocked; i++) {
      const x = buf[i * STRIDE];
      const y = buf[i * STRIDE + 1];
      if (Math.abs(x - cx) > reach || Math.abs(y - cy) > reach) continue;
      const z = buf[i * STRIDE + 2];
      const [lx, ly] = toLocal(cand, x, y, z);
      const inFoot = Math.abs(lx) <= prior.l / 2 + 0.25 && Math.abs(ly) <= prior.w / 2 + 0.25;
      const nearFoot = Math.abs(lx) <= prior.l / 2 + 1.0 && Math.abs(ly) <= prior.w / 2 + 1.0;
      if (nearFoot && Math.abs(z - gz) < 0.25) support++;
      if (inFoot && z > gz + 0.25 && z < gz + prior.h + 0.3) blocked = true;
    }
    if (blocked || support < 2) continue;

    return round3(cand);
  }
  return null;
}

/** HDL-32E vertical beam angles (deg), as in nuScenes. */
const HDL32_ELEV = Array.from({ length: 32 }, (_, i) => -30.67 + i * 1.333);
const AZ_STEP = (0.2 * Math.PI) / 180;

function shapeOf(cls: string): 'box' | 'ellipsoid' {
  return cls === 'car' || cls === 'truck' ? 'box' : 'ellipsoid';
}

/** Ray/shape intersection in the object's local frame. Returns the entry `t` or null. */
function intersect(b: Box3D, ox: number, oy: number, oz: number, dx: number, dy: number, dz: number): number | null {
  const c = Math.cos(b.yaw);
  const s = Math.sin(b.yaw);
  const lox = (ox - b.cx) * c + (oy - b.cy) * s;
  const loy = -(ox - b.cx) * s + (oy - b.cy) * c;
  const loz = oz - b.cz;
  const ldx = dx * c + dy * s;
  const ldy = -dx * s + dy * c;
  const ldz = dz;
  const hx = b.dx / 2;
  const hy = b.dy / 2;
  const hz = b.dz / 2;
  if (shapeOf(b.class) === 'ellipsoid') {
    const ax = lox / hx;
    const ay = loy / hy;
    const az = loz / hz;
    const bx = ldx / hx;
    const by = ldy / hy;
    const bz = ldz / hz;
    const A = bx * bx + by * by + bz * bz;
    const B = 2 * (ax * bx + ay * by + az * bz);
    const C = ax * ax + ay * ay + az * az - 1;
    const disc = B * B - 4 * A * C;
    if (disc < 0) return null;
    const t = (-B - Math.sqrt(disc)) / (2 * A);
    return t > 0 ? t : null;
  }
  let tmin = -Infinity;
  let tmax = Infinity;
  const slab = (o: number, d: number, h: number) => {
    if (Math.abs(d) < 1e-9) return o >= -h && o <= h;
    let t1 = (-h - o) / d;
    let t2 = (h - o) / d;
    if (t1 > t2) [t1, t2] = [t2, t1];
    tmin = Math.max(tmin, t1);
    tmax = Math.min(tmax, t2);
    return tmin <= tmax;
  };
  if (!slab(lox, ldx, hx) || !slab(loy, ldy, hy) || !slab(loz, ldz, hz)) return null;
  return tmin > 0 ? tmin : null;
}

function azimuthSpan(b: Box3D): [number, number] {
  const center = Math.atan2(b.cy, b.cx);
  let lo = 0;
  let hi = 0;
  for (const [x, y] of bevCorners(b)) {
    const d = normalizeYaw(Math.atan2(y, x) - center);
    lo = Math.min(lo, d);
    hi = Math.max(hi, d);
  }
  return [center + lo, center + hi];
}

/**
 * Simulate the sensor's returns from an inserted object by casting the HDL-32E beam
 * pattern at it: only sensor-facing surfaces receive points, exactly like a real scan.
 * Returns flat [x, y, z, intensity, label=2] tuples.
 */
export function raycastObjectPoints(b: Box3D): Float32Array {
  const [a0, a1] = azimuthSpan(b);
  const out: number[] = [];
  let k = 0;
  for (let az = a0; az <= a1; az += AZ_STEP) {
    const ca = Math.cos(az);
    const sa = Math.sin(az);
    for (const elDeg of HDL32_ELEV) {
      const el = (elDeg * Math.PI) / 180;
      const dx = Math.cos(el) * ca;
      const dy = Math.cos(el) * sa;
      const dz = Math.sin(el);
      const t = intersect(b, 0, 0, 0, dx, dy, dz);
      k++;
      if (t === null) continue;
      const tt = t + (hash01(k + b.cx * 97) - 0.5) * 0.03;
      out.push(dx * tt, dy * tt, dz * tt, 0.25 + hash01(k * 3.1) * 0.3, 2);
      if (out.length >= 3000 * STRIDE) return new Float32Array(out);
    }
  }
  return new Float32Array(out);
}

export interface OcclusionTester {
  occludes: (x: number, y: number, z: number) => boolean;
}

/** Range-image style occlusion: a background point is removed if its ray hits an inserted object first. */
export function makeOcclusionTester(boxes: Box3D[]): OcclusionTester {
  const spans = boxes.map((b) => {
    const [a0, a1] = azimuthSpan(b);
    const near = Math.max(0, Math.hypot(b.cx, b.cy) - Math.hypot(b.dx, b.dy) / 2);
    return { b, a0, a1, near };
  });
  return {
    occludes: (x, y, z) => {
      if (!spans.length) return false;
      const r = Math.hypot(x, y);
      const az = Math.atan2(y, x);
      for (const s of spans) {
        if (r < s.near) continue;
        const mid = (s.a0 + s.a1) / 2;
        const d = normalizeYaw(az - mid);
        if (Math.abs(d) > (s.a1 - s.a0) / 2 + 0.01) continue;
        const t = intersect(s.b, 0, 0, 0, x, y, z);
        if (t !== null && t < 0.985) return true;
      }
      return false;
    },
  };
}
