/**
 * Dataset export formats for training.
 *
 *  native    VSynthetic JSON: every field the Studio knows (source, score, track, bank id), axes of the
 *            source file. For re-import and audit.
 *  openpcdet OpenPCDet "custom" dataset: points/*.npy (N×4 float32 x, y, z, intensity),
 *            labels/*.txt one box per line "x y z dx dy dz heading class", ImageSets/train.txt.
 *            LiDAR frame x forward, y left, z up; box centre; heading CCW from +x.
 *  kitti     KITTI 3D object layout: training/velodyne/*.bin (float32×4, x forward), label_2/*.txt
 *            (camera frame, bottom-centre, h w l, rotation_y), calib/*.txt (nominal camera, real
 *            LiDAR→camera axis swap). LiDAR-only: there is no image_2, 2D boxes are placeholders.
 *
 * The studio frame is x right, y forward; openpcdet and kitti are written x-forward (KITTI velodyne
 * convention), which is what both frameworks' default configs assume.
 */
import type { Box3D } from '../types';
import { STRIDE, normalizeYaw } from './geometry';
import { boxToSource, type ForwardAxis } from './pointCloudIO';

export type ExportFormat = 'native' | 'openpcdet' | 'kitti';

export const EXPORT_FORMATS: { id: ExportFormat; label: string; hint: string; hintVi: string }[] = [
  { id: 'openpcdet', label: 'OpenPCDet', hint: 'points .npy + labels .txt (x y z dx dy dz heading class)', hintVi: 'points .npy + labels .txt (x y z dx dy dz heading class)' },
  { id: 'kitti', label: 'KITTI 3D', hint: 'velodyne .bin + label_2 + calib (camera frame)', hintVi: 'velodyne .bin + label_2 + calib (hệ camera)' },
  { id: 'native', label: 'VSynthetic JSON', hint: 'all Studio fields, source axes', hintVi: 'đủ mọi trường của Studio, trục của file gốc' },
];

/** Class names as the frameworks' configs spell them. */
const CLASS_NAME: Record<string, string> = {
  car: 'Car',
  truck: 'Truck',
  bus: 'Bus',
  motorbike: 'Motorcycle',
  cargo_motorbike: 'CargoMotorcycle',
  cargo_tricycle: 'CargoTricycle',
  bicycle: 'Bicycle',
  pedestrian: 'Pedestrian',
};
// Label files are space-separated, so spaces inside a custom class name become '_'.
const className = (c: string) => (CLASS_NAME[c] ?? c.charAt(0).toUpperCase() + c.slice(1)).replace(/\s+/g, '_');

const f = (v: number, d = 4) => (Object.is(v, -0) ? 0 : v).toFixed(d);

/** Studio (x right, y forward) → LiDAR x-forward (x forward, y left). */
function boxXForward(b: Box3D): Box3D {
  return boxToSource(b, 'x');
}

/** Studio-frame points (stride 5) → x-forward float32 × 4. */
export function pointsXForward(raw: Float32Array): Float32Array {
  const n = raw.length / STRIDE;
  const out = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) {
    out[i * 4] = raw[i * STRIDE + 1];
    out[i * 4 + 1] = -raw[i * STRIDE];
    out[i * 4 + 2] = raw[i * STRIDE + 2];
    out[i * 4 + 3] = raw[i * STRIDE + 3];
  }
  return out;
}

/** NumPy .npy (format 1.0) for a float32 N×4 array. */
export function toNpy(data: Float32Array, cols = 4): Uint8Array {
  let header = `{'descr': '<f4', 'fortran_order': False, 'shape': (${data.length / cols}, ${cols}), }`;
  const pre = 10;
  header += ' '.repeat(63 - ((pre + header.length) % 64)) + '\n';
  const out = new Uint8Array(pre + header.length + data.byteLength);
  out.set([0x93, 0x4e, 0x55, 0x4d, 0x50, 0x59, 1, 0], 0);
  out[8] = header.length & 0xff;
  out[9] = header.length >> 8;
  for (let i = 0; i < header.length; i++) out[pre + i] = header.charCodeAt(i);
  out.set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength), pre + header.length);
  return out;
}

// "outside" boxes are not in the frame (CVAT semantics): training formats leave them out.
export function openPcdetLabels(boxes: Box3D[]): string {
  return boxes
    .filter((b) => !b.outside)
    .map((b) => {
      const s = boxXForward(b);
      return `${f(s.cx)} ${f(s.cy)} ${f(s.cz)} ${f(s.dx)} ${f(s.dy)} ${f(s.dz)} ${f(normalizeYaw(s.yaw))} ${className(b.class)}`;
    })
    .join('\n');
}

/**
 * KITTI label_2 lines. LiDAR (x fwd, y left, z up) → camera (x right, y down, z fwd):
 * x_c = -y_l, y_c = -z_l, z_c = x_l; location is the bottom centre; rotation_y = -heading - π/2.
 */
export function kittiLabels(boxes: Box3D[], occlusion: Record<string, number> = {}): string {
  return boxes
    .filter((b) => !b.outside)
    .map((b) => {
      const s = boxXForward(b);
      const xc = -s.cy;
      const yc = -(s.cz - s.dz / 2);
      const zc = s.cx;
      const ry = normalizeYaw(-s.yaw - Math.PI / 2);
      const alpha = normalizeYaw(-Math.atan2(-s.cy, s.cx) + ry);
      // type truncated occluded alpha | bbox l t r b | h w l | x y z | rotation_y
      // occluded: simulated grade for inserted objects, else 1 (partly occluded) when the annotator set it
      return `${className(b.class)} 0.00 ${occlusion[b.id] ?? (b.occluded ? 1 : 0)} ${f(alpha, 2)} 0.00 0.00 50.00 50.00 ${f(s.dz, 2)} ${f(s.dy, 2)} ${f(s.dx, 2)} ${f(xc, 2)} ${f(yc, 2)} ${f(zc, 2)} ${f(ry, 2)}`;
    })
    .join('\n');
}

/** Nominal KITTI calib: KITTI's own P2 intrinsics, identity rectification, the LiDAR→camera axis swap. */
export const KITTI_CALIB = [
  'P0: 721.5377 0 609.5593 0 0 721.5377 172.854 0 0 0 1 0',
  'P1: 721.5377 0 609.5593 0 0 721.5377 172.854 0 0 0 1 0',
  'P2: 721.5377 0 609.5593 0 0 721.5377 172.854 0 0 0 1 0',
  'P3: 721.5377 0 609.5593 0 0 721.5377 172.854 0 0 0 1 0',
  'R0_rect: 1 0 0 0 1 0 0 0 1',
  'Tr_velo_to_cam: 0 -1 0 0 0 0 -1 0 1 0 0 0',
  'Tr_imu_to_velo: 1 0 0 0 0 1 0 0 0 0 1 0',
].join('\n');

export interface FrameExport {
  name: string;
  forward: ForwardAxis;
  /** Simulated frame, studio axes, stride 5 (x, y, z, intensity, label). */
  raw: Float32Array;
  boxes: Box3D[];
  /** KITTI occlusion level per inserted box id (0 fully visible, 1 partly, 2 largely hidden). */
  occlusion: Record<string, number>;
  /** Native-format label object (already built by the caller). */
  nativeLabel: unknown;
  /** Native-format point file (source axes, float32 × 5). */
  nativeBin: Uint8Array;
}

/** Per-point labels (0 scene · 2 inserted · 3 backscatter · 4 spray) as uint8, same order as the points. */
function pointLabels(raw: Float32Array): Uint8Array {
  const n = raw.length / STRIDE;
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i++) out[i] = raw[i * STRIDE + 4];
  return out;
}

export function datasetFiles(format: ExportFormat, frames: FrameExport[]): { path: string; data: Uint8Array | string }[] {
  const files: { path: string; data: Uint8Array | string }[] = [];
  const ids = frames.map((fr, i) => (format === 'kitti' ? String(i).padStart(6, '0') : fr.name));
  frames.forEach((fr, i) => {
    const id = ids[i];
    if (format === 'native') {
      files.push({ path: `velodyne_rain/${fr.name}.bin`, data: fr.nativeBin });
      files.push({ path: `labels/${fr.name}.json`, data: JSON.stringify(fr.nativeLabel, null, 2) });
      return;
    }
    const pts = pointsXForward(fr.raw);
    if (format === 'openpcdet') {
      files.push({ path: `points/${id}.npy`, data: toNpy(pts) });
      files.push({ path: `labels/${id}.txt`, data: openPcdetLabels(fr.boxes) + '\n' });
      files.push({ path: `point_labels/${id}.bin`, data: pointLabels(fr.raw) });
    } else {
      files.push({ path: `training/velodyne/${id}.bin`, data: new Uint8Array(pts.buffer) });
      files.push({ path: `training/label_2/${id}.txt`, data: kittiLabels(fr.boxes, fr.occlusion) + '\n' });
      files.push({ path: `training/calib/${id}.txt`, data: KITTI_CALIB + '\n' });
      files.push({ path: `training/point_labels/${id}.bin`, data: pointLabels(fr.raw) });
    }
  });
  if (format !== 'native') {
    files.push({ path: 'ImageSets/train.txt', data: ids.join('\n') + '\n' });
    if (format === 'kitti') {
      files.push({ path: 'frame_names.txt', data: frames.map((fr, i) => `${ids[i]} ${fr.name}`).join('\n') + '\n' });
    }
  }
  return files;
}

/** Labels of one frame in the chosen format, for the toolbar's "Export cuboids". */
export function frameLabelFile(format: ExportFormat, name: string, boxes: Box3D[], native: unknown): { fileName: string; text: string; mime: string } {
  if (format === 'openpcdet') return { fileName: `${name}.txt`, text: openPcdetLabels(boxes) + '\n', mime: 'text/plain' };
  if (format === 'kitti') return { fileName: `${name}_label_2.txt`, text: kittiLabels(boxes) + '\n', mime: 'text/plain' };
  return { fileName: `${name}_cuboids.json`, text: JSON.stringify(native, null, 2), mime: 'application/json' };
}

export const CLASS_NAMES_FOR_CONFIG = Object.values(CLASS_NAME);

/** Config class list for the dataset's own label classes, spelled as in the label files. */
export const classNamesForConfig = (classes: string[]): string[] => [...new Set(classes.map(className))];
