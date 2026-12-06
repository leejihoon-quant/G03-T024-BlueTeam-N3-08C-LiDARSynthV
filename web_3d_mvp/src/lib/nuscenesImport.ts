// Imports nuScenes annotations (the v1.0-* JSON tables) as Studio cuboids.
//
// sample_annotation.json holds boxes in the GLOBAL frame, keyed by sample_token, not by file name.
// To place them on an uploaded LIDAR_TOP sweep we need, per keyframe:
//   sample_data      sample_token -> the LIDAR_TOP file name, its ego_pose and calibrated_sensor
//   ego_pose         ego -> global          (p_global = R_e p_ego + t_e)
//   calibrated_sensor sensor -> ego         (p_ego = R_s p_sensor + t_s)
//   instance + category  annotation -> class name
// Box in the sensor frame: c = R_s^T (R_e^T (t_box - t_e) - t_s), q = q_s^-1 q_e^-1 q_box.
// The Studio frame is the nuScenes LIDAR_TOP frame (x right, y forward, z up), so no further change.
// nuScenes size is [width, length, height]; Studio dx = length (along heading), dy = width.
import type { Box3D } from '../types';

type Quat = [number, number, number, number]; // w, x, y, z
type Vec = [number, number, number];

const REQUIRED = ['sample_annotation', 'sample_data', 'ego_pose', 'calibrated_sensor', 'instance', 'category'] as const;
type Table = (typeof REQUIRED)[number];

const tableName = (f: File) => f.name.toLowerCase().replace(/\.json$/, '');

/** True when the selection contains nuScenes tables (sample_annotation.json). */
export const isNuScenesTables = (files: File[]) => files.some((f) => tableName(f) === 'sample_annotation');

/** Required tables missing from the selection. */
export const missingNuScenesTables = (files: File[]) => {
  const have = new Set(files.map(tableName));
  return REQUIRED.filter((t) => !have.has(t)).map((t) => `${t}.json`);
};

const conj = (q: Quat): Quat => [q[0], -q[1], -q[2], -q[3]];
const mul = (a: Quat, b: Quat): Quat => [
  a[0] * b[0] - a[1] * b[1] - a[2] * b[2] - a[3] * b[3],
  a[0] * b[1] + a[1] * b[0] + a[2] * b[3] - a[3] * b[2],
  a[0] * b[2] - a[1] * b[3] + a[2] * b[0] + a[3] * b[1],
  a[0] * b[3] + a[1] * b[2] - a[2] * b[1] + a[3] * b[0],
];
const rotate = (q: Quat, v: Vec): Vec => {
  const r = mul(mul(q, [0, v[0], v[1], v[2]]), conj(q));
  return [r[1], r[2], r[3]];
};
const sub = (a: Vec, b: Vec): Vec => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];

/** nuScenes category -> Studio class. Unlisted categories keep their last segment (e.g. "barrier"). */
function studioClass(category: string): string {
  if (category.startsWith('human.pedestrian')) return 'pedestrian';
  if (category === 'vehicle.car' || category === 'vehicle.emergency.police') return 'car';
  if (category === 'vehicle.motorcycle') return 'motorbike';
  if (category === 'vehicle.bicycle') return 'bicycle';
  if (/^vehicle\.(truck|bus|trailer|construction|emergency\.ambulance)/.test(category)) return 'truck';
  return category.split('.').pop() ?? category;
}

export interface NuScenesImportResult {
  /** Studio frame id -> its boxes. */
  byFrame: Record<string, Box3D[]>;
  /** Uploaded frames that got labels / keyframes that matched no uploaded frame. */
  framesMatched: number;
  boxes: number;
  /** Boxes skipped: class not in the label list / no LiDAR point inside. */
  skippedClass: Record<string, number>;
  skippedEmpty: number;
}

/**
 * @param frames uploaded frames: `name` is the file name without `.pcd.bin`
 * @param classes the dataset's label classes; boxes of other classes are skipped
 */
export async function importNuScenes(
  files: File[],
  frames: { id: string; name: string }[],
  classes: string[],
): Promise<NuScenesImportResult> {
  const missing = missingNuScenesTables(files);
  if (missing.length) throw new Error(`nuScenes import needs ${missing.join(', ')} from the same v1.0-* folder`);
  const t = {} as Record<Table, any[]>;
  for (const name of REQUIRED) {
    const f = files.find((x) => tableName(x) === name)!;
    const j = JSON.parse(await f.text());
    if (!Array.isArray(j)) throw new Error(`${f.name} is not a nuScenes table`);
    t[name] = j;
  }

  const byToken = (rows: any[]) => new Map<string, any>(rows.map((r) => [r.token, r]));
  const egoPose = byToken(t.ego_pose);
  const calib = byToken(t.calibrated_sensor);
  const category = byToken(t.category);
  const instance = byToken(t.instance);

  // Keyframe LIDAR_TOP sweep of each sample, matched to an uploaded frame by file name.
  const frameByName = new Map(frames.map((f) => [f.name, f.id]));
  const lidarOf = new Map<string, { frameId: string; ego: any; cs: any }>();
  for (const sd of t.sample_data) {
    if (!sd.is_key_frame || typeof sd.filename !== 'string' || !sd.filename.includes('LIDAR_TOP')) continue;
    const base = sd.filename.split('/').pop()!.replace(/(\.pcd)?\.bin$/i, '');
    const frameId = frameByName.get(base);
    if (!frameId) continue;
    lidarOf.set(sd.sample_token, { frameId, ego: egoPose.get(sd.ego_pose_token), cs: calib.get(sd.calibrated_sensor_token) });
  }

  const allowed = new Set(classes.map((c) => c.toLowerCase()));
  const byFrame: Record<string, Box3D[]> = {};
  const skippedClass: Record<string, number> = {};
  let skippedEmpty = 0;
  let boxes = 0;
  for (const a of t.sample_annotation) {
    const target = lidarOf.get(a.sample_token);
    if (!target?.ego || !target.cs) continue;
    if (a.num_lidar_pts === 0) {
      skippedEmpty++;
      continue;
    }
    const cat: string = category.get(instance.get(a.instance_token)?.category_token)?.name ?? 'unknown';
    const cls = studioClass(cat);
    if (!allowed.has(cls.toLowerCase())) {
      skippedClass[cls] = (skippedClass[cls] ?? 0) + 1;
      continue;
    }
    const qe = target.ego.rotation as Quat;
    const qs = target.cs.rotation as Quat;
    const pEgo = rotate(conj(qe), sub(a.translation as Vec, target.ego.translation as Vec));
    const p = rotate(conj(qs), sub(pEgo, target.cs.translation as Vec));
    const q = mul(conj(qs), mul(conj(qe), a.rotation as Quat));
    const head = rotate(q, [1, 0, 0]);
    const list = (byFrame[target.frameId] ??= []);
    const box: Box3D = {
      id: `obj_${list.length + 1}`,
      class: cls,
      cx: p[0],
      cy: p[1],
      cz: p[2],
      dx: a.size[1],
      dy: a.size[0],
      dz: a.size[2],
      yaw: Math.atan2(head[1], head[0]),
      source: 'manual',
    };
    // nuScenes visibility 1 = 0-40 % of the object visible across the cameras.
    if (a.visibility_token === '1') box.occluded = true;
    list.push(box);
    boxes++;
  }
  return { byFrame, framesMatched: Object.keys(byFrame).length, boxes, skippedClass, skippedEmpty };
}
