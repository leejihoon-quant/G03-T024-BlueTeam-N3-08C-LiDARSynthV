import type { Box3D } from '../types';

/**
 * Scene validity check for inserted objects (task N3-08C metric:
 * "tỉ lệ scene hợp lệ = không chồng vật thể, đúng mặt đường").
 *
 * A scene is VALID when every inserted box passes all of:
 *   1. no BEV overlap with any other box (GT boxes + other inserted boxes)
 *   2. no real LiDAR points occupy the box volume (unlabeled real object there)
 *   3. sits on the road surface: enough ground points under the footprint,
 *      locally flat, and box bottom within tolerance of the estimated ground
 *   4. inside sensor range and not on top of the ego vehicle
 *
 * Note: "road" is approximated geometrically (flat ground returns), there is
 * no semantic road map in the uploaded .bin.
 */

export const VALIDITY_CONFIG = {
  overlapMargin: 0.3, // m, BEV safety margin between boxes
  groundSearchPad: 1.0, // m, extra radius around footprint for ground points
  minGroundPoints: 6,
  maxGroundSpread: 0.35, // m, p85 - p15 of ground z (flatness)
  maxGroundGap: 0.25, // m, |box bottom - ground|
  occupiedMinPoints: 6, // real non-ground points inside box => occupied
  occupiedZClearance: 0.3, // m above ground, ignore points hugging the ground
  maxRange: 60,
  egoHalfX: 2.4,
  egoHalfY: 1.2,
} as const;

export type ValidityReason =
  | 'overlap_box'
  | 'overlap_points'
  | 'no_ground'
  | 'uneven_ground'
  | 'floating'
  | 'out_of_range'
  | 'on_ego';

export const REASON_LABEL: Record<ValidityReason, string> = {
  overlap_box: 'Chồng vật thể khác',
  overlap_points: 'Trùng điểm LiDAR thật',
  no_ground: 'Không có mặt đường bên dưới',
  uneven_ground: 'Mặt đường không phẳng',
  floating: 'Lệch cao độ mặt đường',
  out_of_range: 'Ngoài tầm cảm biến',
  on_ego: 'Đè lên xe ego',
};

export interface BoxValidity {
  id: string;
  valid: boolean;
  reasons: ValidityReason[];
  groundZ: number | null;
  overlapWith: string[];
  occupiedPoints: number;
}

export interface SceneValidity {
  total: number;
  validCount: number;
  rate: number; // 0..1, 1 when there is nothing inserted
  isValid: boolean;
  boxes: BoxValidity[];
}

type Pt = [number, number];

function bevCorners(b: Box3D, margin = 0): Pt[] {
  const c = Math.cos(b.yaw);
  const s = Math.sin(b.yaw);
  const hx = b.dx / 2 + margin;
  const hy = b.dy / 2 + margin;
  return (
    [
      [hx, hy],
      [hx, -hy],
      [-hx, -hy],
      [-hx, hy],
    ] as Pt[]
  ).map(([lx, ly]) => [b.cx + lx * c - ly * s, b.cy + lx * s + ly * c] as Pt);
}

function project(poly: Pt[], ax: number, ay: number): [number, number] {
  let min = Infinity;
  let max = -Infinity;
  for (const [x, y] of poly) {
    const d = x * ax + y * ay;
    if (d < min) min = d;
    if (d > max) max = d;
  }
  return [min, max];
}

/** Separating-axis test between two oriented BEV rectangles. */
export function bevOverlap(a: Box3D, b: Box3D, margin: number = VALIDITY_CONFIG.overlapMargin): boolean {
  const pa = bevCorners(a, margin / 2);
  const pb = bevCorners(b, margin / 2);
  for (const poly of [pa, pb]) {
    for (let i = 0; i < 2; i++) {
      const [x1, y1] = poly[i];
      const [x2, y2] = poly[i + 1];
      const ax = -(y2 - y1);
      const ay = x2 - x1;
      const [minA, maxA] = project(pa, ax, ay);
      const [minB, maxB] = project(pb, ax, ay);
      if (maxA < minB || maxB < minA) return false;
    }
  }
  return true;
}

function percentile(sorted: number[], p: number): number {
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor(p * (sorted.length - 1))));
  return sorted[idx];
}

function pointIsGround(label: number, z: number): boolean {
  return label === 1 || z < -1.45;
}

/**
 * Estimate local ground height under a footprint from the raw point buffer
 * (5-float stride x,y,z,intensity,label). Returns null if too few ground returns.
 */
export function estimateGround(
  points: Float32Array,
  cx: number,
  cy: number,
  radius: number,
): { groundZ: number; spread: number; count: number } | null {
  const stride = 5;
  const n = Math.floor(points.length / stride);
  const r2 = radius * radius;
  const zs: number[] = [];
  for (let i = 0; i < n; i++) {
    const dx = points[i * stride] - cx;
    if (dx > radius || dx < -radius) continue;
    const dy = points[i * stride + 1] - cy;
    if (dx * dx + dy * dy > r2) continue;
    const z = points[i * stride + 2];
    if (z > 0.5) continue;
    if (!pointIsGround(Math.round(points[i * stride + 4]), z)) continue;
    zs.push(z);
  }
  if (zs.length < VALIDITY_CONFIG.minGroundPoints) return null;
  zs.sort((a, b) => a - b);
  return {
    groundZ: percentile(zs, 0.5),
    spread: percentile(zs, 0.85) - percentile(zs, 0.15),
    count: zs.length,
  };
}

/** Ground-snapped center height for a new box of height dz at (x, y); null if no ground data. */
export function snapCenterZ(
  points: Float32Array | null,
  x: number,
  y: number,
  dx: number,
  dy: number,
  dz: number,
): number | null {
  if (!points) return null;
  const g = estimateGround(points, x, y, Math.max(dx, dy) / 2 + VALIDITY_CONFIG.groundSearchPad);
  if (!g) return null;
  return Number((g.groundZ + dz / 2).toFixed(2));
}

function countOccupied(points: Float32Array, box: Box3D, groundZ: number): number {
  const stride = 5;
  const n = Math.floor(points.length / stride);
  const c = Math.cos(box.yaw);
  const s = Math.sin(box.yaw);
  const zLo = groundZ + VALIDITY_CONFIG.occupiedZClearance;
  const zHi = groundZ + box.dz;
  const reach = Math.hypot(box.dx, box.dy) / 2;
  let count = 0;
  for (let i = 0; i < n; i++) {
    const px = points[i * stride] - box.cx;
    if (px > reach || px < -reach) continue;
    const py = points[i * stride + 1] - box.cy;
    if (py > reach || py < -reach) continue;
    const z = points[i * stride + 2];
    if (z < zLo || z > zHi) continue;
    if (pointIsGround(Math.round(points[i * stride + 4]), z)) continue;
    const lx = px * c + py * s;
    const ly = -px * s + py * c;
    if (Math.abs(lx) <= box.dx / 2 && Math.abs(ly) <= box.dy / 2) count++;
  }
  return count;
}

export function validateScene(
  points: Float32Array | null,
  insertedBoxes: Box3D[],
  existingBoxes: Box3D[],
): SceneValidity {
  const cfg = VALIDITY_CONFIG;
  const egoBox: Box3D = {
    id: '__ego__',
    class: 'car',
    cx: 0,
    cy: 0,
    cz: -1.0,
    dx: cfg.egoHalfX * 2,
    dy: cfg.egoHalfY * 2,
    dz: 1.8,
    yaw: 0,
  };

  const boxes: BoxValidity[] = insertedBoxes.map((box) => {
    const reasons: ValidityReason[] = [];
    const overlapWith: string[] = [];

    for (const other of existingBoxes) {
      if (bevOverlap(box, other)) overlapWith.push(other.id);
    }
    for (const other of insertedBoxes) {
      if (other.id !== box.id && bevOverlap(box, other)) overlapWith.push(other.id);
    }
    if (overlapWith.length > 0) reasons.push('overlap_box');

    if (bevOverlap(box, egoBox, 0)) reasons.push('on_ego');
    if (Math.hypot(box.cx, box.cy) > cfg.maxRange) reasons.push('out_of_range');

    let groundZ: number | null = null;
    let occupiedPoints = 0;
    if (points) {
      const g = estimateGround(
        points,
        box.cx,
        box.cy,
        Math.max(box.dx, box.dy) / 2 + cfg.groundSearchPad,
      );
      if (!g) {
        reasons.push('no_ground');
      } else {
        groundZ = g.groundZ;
        if (g.spread > cfg.maxGroundSpread) reasons.push('uneven_ground');
        if (Math.abs(box.cz - box.dz / 2 - g.groundZ) > cfg.maxGroundGap) reasons.push('floating');
        occupiedPoints = countOccupied(points, box, g.groundZ);
        if (occupiedPoints >= cfg.occupiedMinPoints) reasons.push('overlap_points');
      }
    } else {
      reasons.push('no_ground');
    }

    return { id: box.id, valid: reasons.length === 0, reasons, groundZ, overlapWith, occupiedPoints };
  });

  const validCount = boxes.filter((b) => b.valid).length;
  const total = boxes.length;
  return {
    total,
    validCount,
    rate: total === 0 ? 1 : validCount / total,
    isValid: validCount === total,
    boxes,
  };
}
