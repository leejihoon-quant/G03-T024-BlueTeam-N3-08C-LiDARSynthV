import type { Box3D } from '../types';
import { buildZip, type ZipEntry } from './zip';
import type { LabelSpec } from '../lib/labelClasses';

/**
 * Export frames + cuboids as a KITTI Raw 3D / Velodyne dataset zip for CVAT.
 *
 * Layout (per Datumaro "Velodyne Points / KITTI Raw 3D"):
 *   velodyne_points/data/<frame>.pcd|.bin   point clouds
 *   tracklet_labels.xml                     cuboid tracklets
 *   frame_list.txt                          "<index> <name-without-ext>"
 *
 * UNVERIFIED against a live CVAT import: the exact tracklet XML fields, the
 * z-reference of the pose (KITTI devkit: bottom-centre) and the .bin column
 * count. Adjust the constants below after the first real import test.
 */

/**
 * Verified by importing into CVAT (annotations read back via the CVAT API):
 * CVAT takes tx,ty,tz verbatim as the cuboid CENTRE, so tz must be the box
 * centre z (not the bottom, as in the raw KITTI devkit). Writing the bottom
 * shifted every box down by dz/2.
 */
export const TRACKLET_TZ_AT_BOTTOM = false;

export type CvatPointFormat = 'pcd' | 'bin';

/** Dataset formats offered in the export dialog (names follow CVAT's export list). */
export type CvatDatasetFormat = 'datumaro_3d' | 'kitti_raw' | 'sly_pointcloud';

export const CVAT_DATASET_FORMATS: { id: CvatDatasetFormat; label: string; note: string }[] = [
  { id: 'datumaro_3d', label: 'Datumaro 3D 1.0', note: 'annotations/default.json + point_clouds/default/*.pcd (dựng theo mã nguồn Datumaro, chưa kiểm chứng với CVAT)' },
  { id: 'kitti_raw', label: 'Kitti Raw Format 1.0', note: 'velodyne_points/data + tracklet_labels.xml (đã kiểm chứng với CVAT)' },
  { id: 'sly_pointcloud', label: 'Sly Point Cloud Format 1.0', note: 'Supervisely: ds0/pointcloud + ds0/ann/*.pcd.json (chưa kiểm chứng với CVAT)' },
];

export interface CvatFrame {
  name: string; // frame / file base name
  /** stride-5 buffer: x, y, z, intensity, label */
  points: Float32Array;
  boxes: Box3D[];
}

export interface CvatExportOptions {
  pointFormat: CvatPointFormat;
  /** Optional JSON report written next to the data as batch_report.json (ignored by CVAT). */
  report?: unknown;
  /** Label attributes (Dataset > Label classes) written into the dataset's label categories. */
  labelSpecs?: LabelSpec[];
}

export function safeName(name: string): string {
  return name.replace(/[^A-Za-z0-9._-]/g, '_') || 'frame';
}

function classLabel(cls: string): string {
  return safeName(cls || 'object');
}

const STRIDE_IN = 5;

function toPcdAscii(points: Float32Array): Uint8Array {
  const n = Math.floor(points.length / STRIDE_IN);
  const lines: string[] = [
    '# .PCD v0.7 - Point Cloud Data file format',
    'VERSION 0.7',
    'FIELDS x y z intensity',
    'SIZE 4 4 4 4',
    'TYPE F F F F',
    'COUNT 1 1 1 1',
    `WIDTH ${n}`,
    'HEIGHT 1',
    'VIEWPOINT 0 0 0 1 0 0 0',
    `POINTS ${n}`,
    'DATA ascii',
  ];
  const body: string[] = new Array(n);
  for (let i = 0; i < n; i++) {
    const o = i * STRIDE_IN;
    body[i] = `${points[o].toFixed(4)} ${points[o + 1].toFixed(4)} ${points[o + 2].toFixed(4)} ${points[o + 3].toFixed(4)}`;
  }
  return new TextEncoder().encode(lines.join('\n') + '\n' + body.join('\n') + '\n');
}

/** Standard KITTI Velodyne .bin: float32 x, y, z, intensity (4 columns). */
function toBin4(points: Float32Array): Uint8Array {
  const n = Math.floor(points.length / STRIDE_IN);
  const out = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) {
    out[i * 4] = points[i * STRIDE_IN];
    out[i * 4 + 1] = points[i * STRIDE_IN + 1];
    out[i * 4 + 2] = points[i * STRIDE_IN + 2];
    out[i * 4 + 3] = points[i * STRIDE_IN + 3];
  }
  return new Uint8Array(out.buffer);
}

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

const POSE_TAIL =
  '<state>1</state><occlusion>-1</occlusion><occlusion_kf>-1</occlusion_kf>' +
  '<truncation>-1</truncation><amt_occlusion>-1</amt_occlusion><amt_occlusion_kf>-1</amt_occlusion_kf>' +
  '<amt_border_l>-1</amt_border_l><amt_border_r>-1</amt_border_r><amt_border_kf>-1</amt_border_kf>';

export function buildTrackletXml(frames: CvatFrame[]): string {
  const items: string[] = [];
  frames.forEach((f, frameIdx) => {
    for (const b of f.boxes) {
      const tz = TRACKLET_TZ_AT_BOTTOM ? b.cz - b.dz / 2 : b.cz;
      items.push(
        `  <item class_id="1" tracking_level="0" version="1">\n` +
          `    <objectType>${esc(classLabel(b.class))}</objectType>\n` +
          // CVAT's KITTI Raw import maps scale = (w, h, l) -> (x, y, z) and rz -> yaw.
          // To get CVAT scale = (dx, dy, dz) (length along heading, width, height)
          // the XML fields are therefore written permuted: w=dx, h=dy, l=dz.
          `    <h>${b.dy.toFixed(3)}</h><w>${b.dx.toFixed(3)}</w><l>${b.dz.toFixed(3)}</l>\n` +
          `    <first_frame>${frameIdx}</first_frame>\n` +
          `    <poses class_id="2" tracking_level="0" version="0">\n` +
          `      <count>1</count>\n      <item_version>2</item_version>\n` +
          `      <item class_id="3" tracking_level="0" version="2">\n` +
          `        <tx>${b.cx.toFixed(4)}</tx><ty>${b.cy.toFixed(4)}</ty><tz>${tz.toFixed(4)}</tz>` +
          `<rx>0</rx><ry>0</ry><rz>${b.yaw.toFixed(4)}</rz>\n` +
          `        ${POSE_TAIL}\n` +
          `      </item>\n    </poses>\n    <finished>1</finished>\n  </item>`,
      );
    }
  });
  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes" ?>\n` +
    `<!DOCTYPE boost_serialization>\n` +
    `<boost_serialization signature="serialization::archive" version="9">\n` +
    `<tracklets class_id="0" tracking_level="0" version="0">\n` +
    `  <count>${items.length}</count>\n  <item_version>1</item_version>\n` +
    items.join('\n') +
    `\n</tracklets>\n</boost_serialization>\n`
  );
}

export function buildCvatZip(frames: CvatFrame[], opts: CvatExportOptions): Uint8Array {
  const enc = new TextEncoder();
  const entries: ZipEntry[] = [];
  const used = new Set<string>();

  // Zero-padded index prefix: CVAT orders frames by file name, so name order must equal
  // the frame index used in tracklet_labels.xml / frame_list.txt.
  const names = frames.map((f, i) => {
    const prefix = String(i).padStart(4, '0');
    let base = `${prefix}_${safeName(f.name)}`;
    let k = 1;
    while (used.has(base)) base = `${prefix}_${safeName(f.name)}_${k++}`;
    used.add(base);
    return base;
  });

  frames.forEach((f, i) => {
    entries.push({
      path: `velodyne_points/data/${names[i]}.${opts.pointFormat}`,
      data: opts.pointFormat === 'pcd' ? toPcdAscii(f.points) : toBin4(f.points),
    });
  });
  entries.push({ path: 'tracklet_labels.xml', data: enc.encode(buildTrackletXml(frames)) });
  entries.push({
    path: 'frame_list.txt',
    data: enc.encode(names.map((n, i) => `${i} ${n}`).join('\n') + '\n'),
  });
  if (opts.report !== undefined) {
    entries.push({ path: 'batch_report.json', data: enc.encode(JSON.stringify(opts.report, null, 2)) });
  }
  return buildZip(entries);
}

function uuid(): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (c?.randomUUID) return c.randomUUID();
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (ch) => {
    const r = (Math.random() * 16) | 0;
    return (ch === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}

const SLY_COLORS = ['#fa3253', '#33ddff', '#34d1b7', '#ff9f1c', '#9b5de5', '#f15bb5', '#00bbf9', '#8ac926'];

/**
 * Supervisely Point Cloud ("Sly Point Cloud Format 1.0" in CVAT).
 * Cuboid geometry: position = centre, rotation = (0, 0, yaw), dimensions = (dx, dy, dz).
 * Point clouds are always written as .pcd (the only point cloud type of this format).
 * UNVERIFIED against a live CVAT import.
 */
export function buildSlyZip(frames: CvatFrame[], report?: unknown): Uint8Array {
  const enc = new TextEncoder();
  const entries: ZipEntry[] = [];
  const now = new Date().toISOString();
  const classes = new Map<string, number>();
  const objectIds: Record<string, number> = {};
  const figureIds: Record<string, number> = {};
  let objCounter = 1;
  const used = new Set<string>();

  frames.forEach((f, i) => {
    const prefix = String(i).padStart(4, '0');
    let base = `${prefix}_${safeName(f.name)}`;
    let k = 1;
    while (used.has(base)) base = `${prefix}_${safeName(f.name)}_${k++}`;
    used.add(base);

    entries.push({ path: `ds0/pointcloud/${base}.pcd`, data: toPcdAscii(f.points) });

    const objects: unknown[] = [];
    const figures: unknown[] = [];
    for (const b of f.boxes) {
      const title = classLabel(b.class);
      if (!classes.has(title)) classes.set(title, classes.size + 1);
      const objKey = uuid();
      const figKey = uuid();
      objectIds[objKey] = objCounter;
      figureIds[figKey] = objCounter;
      objCounter++;
      objects.push({ key: objKey, classTitle: title, tags: [], labelerLogin: '', createdAt: now, updatedAt: now });
      figures.push({
        key: figKey,
        objectKey: objKey,
        geometryType: 'cuboid_3d',
        geometry: {
          position: { x: b.cx, y: b.cy, z: b.cz },
          rotation: { x: 0, y: 0, z: b.yaw },
          dimensions: { x: b.dx, y: b.dy, z: b.dz },
        },
        labelerLogin: '',
        createdAt: now,
        updatedAt: now,
      });
    }
    const ann = { description: '', key: uuid(), tags: [], objects, figures };
    entries.push({ path: `ds0/ann/${base}.pcd.json`, data: enc.encode(JSON.stringify(ann, null, 2)) });
  });

  const meta = {
    classes: [...classes.entries()].map(([title, id]) => ({
      id,
      title,
      shape: 'cuboid_3d',
      color: SLY_COLORS[(id - 1) % SLY_COLORS.length],
      geometry_config: {},
    })),
    tags: [],
    projectType: 'point_clouds',
  };
  entries.push({ path: 'meta.json', data: enc.encode(JSON.stringify(meta, null, 2)) });
  entries.push({
    path: 'key_id_map.json',
    data: enc.encode(JSON.stringify({ tags: {}, objects: objectIds, figures: figureIds, videos: {} }, null, 2)),
  });
  if (report !== undefined) {
    entries.push({ path: 'batch_report.json', data: enc.encode(JSON.stringify(report, null, 2)) });
  }
  return buildZip(entries);
}

/**
 * Datumaro 3D ("Datumaro 3D 1.0" in CVAT), built from Datumaro's source:
 *   annotations/default.json   dm_format_version, media_type = 6 (PointCloud), categories, items
 *   point_clouds/default/<id>.pcd   item.point_cloud.path is relative to point_clouds/<subset>/
 * cuboid_3d: position = centre, rotation = [0, 0, yaw], scale = [dx, dy, dz].
 * UNVERIFIED against a live CVAT import.
 */
export function buildDatumaroZip(frames: CvatFrame[], report?: unknown, labelSpecs: LabelSpec[] = []): Uint8Array {
  const enc = new TextEncoder();
  const entries: ZipEntry[] = [];
  const labelIds = new Map<string, number>();
  const used = new Set<string>();
  const items: unknown[] = [];

  frames.forEach((f, i) => {
    const prefix = String(i).padStart(4, '0');
    let base = `${prefix}_${safeName(f.name)}`;
    let k = 1;
    while (used.has(base)) base = `${prefix}_${safeName(f.name)}_${k++}`;
    used.add(base);

    entries.push({ path: `point_clouds/default/${base}.pcd`, data: toPcdAscii(f.points) });
    const annotations = f.boxes.map((b, idx) => {
      const title = classLabel(b.class);
      if (!labelIds.has(title)) labelIds.set(title, labelIds.size);
      return {
        id: idx,
        type: 'cuboid_3d',
        // CVAT reads these back as the label's attributes (plus its own occluded / outside / track keys)
        attributes: { ...(b.attributes ?? {}), occluded: !!b.occluded, outside: !!b.outside, ...(b.track_id ? { track_id: b.track_id, keyframe: !!b.keyframe } : {}) },
        group: 0,
        label_id: labelIds.get(title) as number,
        position: [b.cx, b.cy, b.cz],
        rotation: [0, 0, b.yaw],
        scale: [b.dx, b.dy, b.dz],
      };
    });
    items.push({ id: base, annotations, point_cloud: { path: `${base}.pcd` } });
  });

  const doc = {
    dm_format_version: '1.0',
    media_type: 6,
    infos: {},
    categories: {
      label: {
        labels: [...labelIds.keys()].map((name) => ({
          name,
          parent: '',
          attributes: (labelSpecs.find((s) => classLabel(s.name) === name)?.attributes ?? []).map((a) => a.name),
        })),
        label_groups: [],
        attributes: [],
      },
    },
    items,
  };
  entries.push({ path: 'annotations/default.json', data: enc.encode(JSON.stringify(doc, null, 2)) });
  if (report !== undefined) {
    entries.push({ path: 'batch_report.json', data: enc.encode(JSON.stringify(report, null, 2)) });
  }
  return buildZip(entries);
}

export function buildDatasetZip(
  format: CvatDatasetFormat,
  frames: CvatFrame[],
  opts: CvatExportOptions,
): Uint8Array {
  if (format === 'sly_pointcloud') return buildSlyZip(frames, opts.report);
  if (format === 'datumaro_3d') return buildDatumaroZip(frames, opts.report, opts.labelSpecs);
  return buildCvatZip(frames, opts);
}
