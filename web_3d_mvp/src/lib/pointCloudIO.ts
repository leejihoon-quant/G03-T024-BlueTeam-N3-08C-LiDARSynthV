/**
 * Point-cloud dataset I/O for the 3D labeling workspace.
 *
 * Readers  : .bin (KITTI float32×4 / nuScenes float32×5, auto-detected), .pcd (ascii / binary /
 *            binary_compressed), .ply (ascii / binary LE/BE), .xyz / .txt / .csv
 * Internal : float32 × 5 (x, y, z, intensity 0..1, label) in the studio frame (x right, y forward)
 * Writers  : float32 × 5 .bin, cuboid JSON, and an uncompressed (STORE) .zip bundle
 */
import type { Box3D } from '../types';
import { STRIDE, normalizeYaw } from './geometry';

export type ForwardAxis = 'y' | 'x';
export type BinLayout = 'auto' | 'kitti4' | 'nuscenes5';

export interface UploadedFrame {
  id: string;
  name: string; // file name without extension
  fileName: string;
  format: string;
  forward: ForwardAxis; // forward axis of the *source* file
  buffer: Float32Array; // studio frame, stride 5
  numPoints: number;
  /** The file as uploaded, kept until it is saved to the user's storage. */
  source?: File;
  /** Id in the user's storage (point_cloud_files) once saved. */
  cloudId?: string;
  /** From a sequence sidecar (sequence.json): capture time (s) and the sensor pose in a fixed world frame. */
  timestamp?: number;
  pose?: { x: number; y: number; z: number; yaw: number };
}

// ───────────────────────────── Frame conversion ─────────────────────────────

/** Source → studio frame. Studio uses y-forward; an x-forward source is rotated +90° about z. */
function toStudio(x: number, y: number, forward: ForwardAxis): [number, number] {
  return forward === 'x' ? [-y, x] : [x, y];
}

/** Studio → source frame (inverse of `toStudio`). */
function fromStudio(x: number, y: number, forward: ForwardAxis): [number, number] {
  return forward === 'x' ? [y, -x] : [x, y];
}

export function boxToSource(b: Box3D, forward: ForwardAxis): Box3D {
  if (forward === 'y') return b;
  const [cx, cy] = fromStudio(b.cx, b.cy, forward);
  return { ...b, cx: Number(cx.toFixed(3)), cy: Number(cy.toFixed(3)), yaw: Number(normalizeYaw(b.yaw - Math.PI / 2).toFixed(4)) };
}

export function boxFromSource(b: Box3D, forward: ForwardAxis): Box3D {
  if (forward === 'y') return b;
  const [cx, cy] = toStudio(b.cx, b.cy, forward);
  return { ...b, cx: Number(cx.toFixed(3)), cy: Number(cy.toFixed(3)), yaw: Number(normalizeYaw(b.yaw + Math.PI / 2).toFixed(4)) };
}

/** Pack raw xyz(+intensity) columns into the studio buffer, normalising intensity to 0..1. */
function pack(xs: ArrayLike<number>, ys: ArrayLike<number>, zs: ArrayLike<number>, is: ArrayLike<number> | null, forward: ForwardAxis): Float32Array {
  const n = xs.length;
  let maxI = 0;
  if (is) for (let i = 0; i < n; i++) if (Number.isFinite(is[i]) && is[i] > maxI) maxI = is[i];
  const scale = maxI > 1.5 ? 1 / 255 : 1;
  const out = new Float32Array(n * STRIDE);
  let k = 0;
  for (let i = 0; i < n; i++) {
    const x = xs[i];
    const y = ys[i];
    const z = zs[i];
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
    const [sx, sy] = toStudio(x, y, forward);
    out[k * STRIDE] = sx;
    out[k * STRIDE + 1] = sy;
    out[k * STRIDE + 2] = z;
    out[k * STRIDE + 3] = is ? Math.min(1, Math.max(0, (is[i] || 0) * scale)) : 0.2;
    out[k * STRIDE + 4] = 0;
    k++;
  }
  return k === n ? out : out.slice(0, k * STRIDE);
}

// ───────────────────────────── .bin ─────────────────────────────

function plausibility(f: Float32Array, stride: number): number {
  const n = Math.floor(f.length / stride);
  if (!n) return -1;
  const step = Math.max(1, Math.floor(n / 4000));
  let ok = 0;
  let tot = 0;
  for (let i = 0; i < n; i += step) {
    tot++;
    const x = f[i * stride];
    const y = f[i * stride + 1];
    const z = f[i * stride + 2];
    const it = f[i * stride + 3];
    let good = Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z) && Math.abs(x) < 250 && Math.abs(y) < 250 && Math.abs(z) < 60;
    good = good && Number.isFinite(it) && it >= 0 && it <= 256;
    if (stride === 5) {
      const ring = f[i * stride + 4];
      good = good && Number.isFinite(ring) && ring >= 0 && ring < 256 && Math.abs(ring - Math.round(ring)) < 1e-3;
    }
    if (good) ok++;
  }
  return ok / tot;
}

function parseBin(buf: ArrayBuffer, layout: BinLayout, forward: ForwardAxis): { data: Float32Array; format: string } {
  const f = new Float32Array(buf, 0, Math.floor(buf.byteLength / 4));
  let stride: 4 | 5;
  if (layout === 'kitti4') stride = 4;
  else if (layout === 'nuscenes5') stride = 5;
  else {
    const fits4 = f.length % 4 === 0;
    const fits5 = f.length % 5 === 0;
    const s4 = fits4 ? plausibility(f, 4) : -1;
    const s5 = fits5 ? plausibility(f, 5) : -1;
    stride = s5 >= s4 && s5 > 0.9 ? 5 : 4;
  }
  const n = Math.floor(f.length / stride);
  const xs = new Float32Array(n);
  const ys = new Float32Array(n);
  const zs = new Float32Array(n);
  const is = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    xs[i] = f[i * stride];
    ys[i] = f[i * stride + 1];
    zs[i] = f[i * stride + 2];
    is[i] = f[i * stride + 3];
  }
  return { data: pack(xs, ys, zs, is, forward), format: stride === 5 ? 'bin · float32×5 (nuScenes)' : 'bin · float32×4 (KITTI)' };
}

// ───────────────────────────── .pcd ─────────────────────────────

function lzfDecompress(input: Uint8Array, outLen: number): Uint8Array {
  const out = new Uint8Array(outLen);
  let ip = 0;
  let op = 0;
  while (ip < input.length) {
    let ctrl = input[ip++];
    if (ctrl < 32) {
      ctrl++;
      while (ctrl--) out[op++] = input[ip++];
    } else {
      let len = ctrl >> 5;
      let ref = op - ((ctrl & 0x1f) << 8) - 1;
      if (len === 7) len += input[ip++];
      ref -= input[ip++];
      len += 2;
      while (len--) out[op++] = out[ref++];
    }
  }
  return out;
}

function readNum(dv: DataView, off: number, type: string, size: number, le = true): number {
  if (type === 'F') return size === 8 ? dv.getFloat64(off, le) : dv.getFloat32(off, le);
  if (type === 'U') return size === 1 ? dv.getUint8(off) : size === 2 ? dv.getUint16(off, le) : dv.getUint32(off, le);
  return size === 1 ? dv.getInt8(off) : size === 2 ? dv.getInt16(off, le) : dv.getInt32(off, le);
}

function parsePcd(buf: ArrayBuffer, forward: ForwardAxis): { data: Float32Array; format: string } {
  const bytes = new Uint8Array(buf);
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, Math.min(bytes.length, 65536)));
  const m = /^DATA\s+(\S+)[^\n]*\n/m.exec(head);
  if (!m) throw new Error('PCD: missing DATA line');
  const dataStart = m.index + m[0].length;
  const kv = (key: string) => (new RegExp(`^${key}\\s+(.+)$`, 'm').exec(head.slice(0, m.index))?.[1] ?? '').trim().split(/\s+/);
  const fields = kv('FIELDS');
  const sizes = kv('SIZE').map(Number);
  const types = kv('TYPE');
  const counts = kv('COUNT').length === fields.length ? kv('COUNT').map(Number) : fields.map(() => 1);
  const points = Number(kv('POINTS')[0]) || Number(kv('WIDTH')[0]) * Number(kv('HEIGHT')[0] || 1);
  const mode = m[1].toLowerCase();
  const fi = (names: string[]) => fields.findIndex((f) => names.includes(f.toLowerCase()));
  const ix = fi(['x']);
  const iy = fi(['y']);
  const iz = fi(['z']);
  const ii = fi(['intensity', 'i', 'reflectance', 'remission']);
  if (ix < 0 || iy < 0 || iz < 0) throw new Error('PCD: x/y/z fields not found');

  const xs = new Float32Array(points);
  const ys = new Float32Array(points);
  const zs = new Float32Array(points);
  const is = ii >= 0 ? new Float32Array(points) : null;

  if (mode === 'ascii') {
    const colOf = (f: number) => counts.slice(0, f).reduce((a, b) => a + b, 0);
    const [cx, cy, cz, ci] = [ix, iy, iz, ii].map((f) => (f >= 0 ? colOf(f) : -1));
    const text = new TextDecoder().decode(bytes.subarray(dataStart));
    const lines = text.split('\n');
    let k = 0;
    for (const line of lines) {
      if (k >= points) break;
      const t = line.trim();
      if (!t) continue;
      const v = t.split(/\s+/);
      xs[k] = Number(v[cx]);
      ys[k] = Number(v[cy]);
      zs[k] = Number(v[cz]);
      if (is) is[k] = Number(v[ci]);
      k++;
    }
  } else if (mode === 'binary') {
    const offs: number[] = [];
    let row = 0;
    fields.forEach((_, f) => {
      offs.push(row);
      row += sizes[f] * counts[f];
    });
    const dv = new DataView(buf, dataStart);
    for (let k = 0; k < points; k++) {
      const base = k * row;
      if (base + row > dv.byteLength) break;
      xs[k] = readNum(dv, base + offs[ix], types[ix], sizes[ix]);
      ys[k] = readNum(dv, base + offs[iy], types[iy], sizes[iy]);
      zs[k] = readNum(dv, base + offs[iz], types[iz], sizes[iz]);
      if (is) is[k] = readNum(dv, base + offs[ii], types[ii], sizes[ii]);
    }
  } else if (mode === 'binary_compressed') {
    const dvh = new DataView(buf, dataStart, 8);
    const compressed = dvh.getUint32(0, true);
    const raw = dvh.getUint32(4, true);
    const dec = lzfDecompress(bytes.subarray(dataStart + 8, dataStart + 8 + compressed), raw);
    const dv = new DataView(dec.buffer);
    // column-major: all values of field 0, then field 1, ...
    const starts: number[] = [];
    let acc = 0;
    fields.forEach((_, f) => {
      starts.push(acc);
      acc += sizes[f] * counts[f] * points;
    });
    const col = (f: number, k: number) => readNum(dv, starts[f] + k * sizes[f] * counts[f], types[f], sizes[f]);
    for (let k = 0; k < points; k++) {
      xs[k] = col(ix, k);
      ys[k] = col(iy, k);
      zs[k] = col(iz, k);
      if (is) is[k] = col(ii, k);
    }
  } else {
    throw new Error(`PCD: unsupported DATA ${mode}`);
  }
  return { data: pack(xs, ys, zs, is, forward), format: `pcd · ${mode}` };
}

// ───────────────────────────── .ply ─────────────────────────────

const PLY_TYPES: Record<string, [string, number]> = {
  char: ['I', 1], int8: ['I', 1], uchar: ['U', 1], uint8: ['U', 1],
  short: ['I', 2], int16: ['I', 2], ushort: ['U', 2], uint16: ['U', 2],
  int: ['I', 4], int32: ['I', 4], uint: ['U', 4], uint32: ['U', 4],
  float: ['F', 4], float32: ['F', 4], double: ['F', 8], float64: ['F', 8],
};

function parsePly(buf: ArrayBuffer, forward: ForwardAxis): { data: Float32Array; format: string } {
  const bytes = new Uint8Array(buf);
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, Math.min(bytes.length, 65536)));
  const endIdx = head.indexOf('end_header');
  if (endIdx < 0) throw new Error('PLY: missing end_header');
  const dataStart = head.indexOf('\n', endIdx) + 1;
  const lines = head.slice(0, endIdx).split('\n').map((l) => l.trim());
  const fmt = (lines.find((l) => l.startsWith('format')) ?? '').split(/\s+/)[1];
  let inVertex = false;
  let count = 0;
  const props: { name: string; type: string; size: number }[] = [];
  for (const l of lines) {
    const p = l.split(/\s+/);
    if (p[0] === 'element') {
      if (inVertex) break; // only the first (vertex) element is read
      inVertex = p[1] === 'vertex';
      if (inVertex) count = Number(p[2]);
    } else if (p[0] === 'property' && inVertex) {
      if (p[1] === 'list') throw new Error('PLY: list properties on vertices are not supported');
      const [type, size] = PLY_TYPES[p[1]] ?? ['F', 4];
      props.push({ name: p[2].toLowerCase(), type, size });
    }
  }
  const find = (names: string[]) => props.findIndex((p) => names.includes(p.name));
  const ix = find(['x']);
  const iy = find(['y']);
  const iz = find(['z']);
  const ii = find(['intensity', 'scalar_intensity', 'reflectance', 'i']);
  if (ix < 0 || iy < 0 || iz < 0) throw new Error('PLY: x/y/z properties not found');
  const xs = new Float32Array(count);
  const ys = new Float32Array(count);
  const zs = new Float32Array(count);
  const is = ii >= 0 ? new Float32Array(count) : null;
  if (fmt === 'ascii') {
    const rows = new TextDecoder().decode(bytes.subarray(dataStart)).split('\n');
    let k = 0;
    for (const r of rows) {
      if (k >= count) break;
      const t = r.trim();
      if (!t) continue;
      const v = t.split(/\s+/).map(Number);
      xs[k] = v[ix];
      ys[k] = v[iy];
      zs[k] = v[iz];
      if (is) is[k] = v[ii];
      k++;
    }
  } else {
    const le = fmt !== 'binary_big_endian';
    const offs: number[] = [];
    let row = 0;
    props.forEach((p) => {
      offs.push(row);
      row += p.size;
    });
    const dv = new DataView(buf, dataStart);
    const rd = (k: number, f: number) => readNum(dv, k * row + offs[f], props[f].type, props[f].size, le);
    for (let k = 0; k < count; k++) {
      if ((k + 1) * row > dv.byteLength) break;
      xs[k] = rd(k, ix);
      ys[k] = rd(k, iy);
      zs[k] = rd(k, iz);
      if (is) is[k] = rd(k, ii);
    }
  }
  return { data: pack(xs, ys, zs, is, forward), format: `ply · ${fmt}` };
}

// ───────────────────────────── text ─────────────────────────────

function parseText(buf: ArrayBuffer, forward: ForwardAxis): { data: Float32Array; format: string } {
  const rows = new TextDecoder().decode(buf).split(/\r?\n/);
  const xs: number[] = [];
  const ys: number[] = [];
  const zs: number[] = [];
  const is: number[] = [];
  let hasI = false;
  for (const r of rows) {
    const v = r.trim().split(/[\s,;]+/).map(Number);
    if (v.length < 3 || v.slice(0, 3).some((n) => !Number.isFinite(n))) continue; // header / blank
    xs.push(v[0]);
    ys.push(v[1]);
    zs.push(v[2]);
    if (v.length > 3 && Number.isFinite(v[3])) {
      is.push(v[3]);
      hasI = true;
    } else is.push(0);
  }
  return { data: pack(xs, ys, zs, hasI ? is : null, forward), format: 'text xyz' };
}

// ───────────────────────────── public API ─────────────────────────────

export const SUPPORTED_EXT = ['.bin', '.pcd', '.ply', '.xyz', '.txt', '.csv'];

export async function readPointCloudFile(
  file: File,
  opts: { forward: ForwardAxis; binLayout: BinLayout },
): Promise<UploadedFrame> {
  const lower = file.name.toLowerCase();
  const ext = SUPPORTED_EXT.find((e) => lower.endsWith(e));
  if (!ext) throw new Error(`Unsupported file type: ${file.name}`);
  const buf = await file.arrayBuffer();
  const parsed =
    ext === '.bin'
      ? parseBin(buf, opts.binLayout, opts.forward)
      : ext === '.pcd'
        ? parsePcd(buf, opts.forward)
        : ext === '.ply'
          ? parsePly(buf, opts.forward)
          : parseText(buf, opts.forward);
  if (!parsed.data.length) throw new Error(`No points found in ${file.name}`);
  const name = file.name.replace(/(\.pcd)?\.bin$|\.[^.]+$/i, '');
  return {
    id: `up_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
    name,
    fileName: file.name,
    format: parsed.format,
    forward: opts.forward,
    buffer: parsed.data,
    numPoints: parsed.data.length / STRIDE,
  };
}

/** Studio-frame stride-5 cloud → source-frame float32×5 bytes (x, y, z, intensity, label). */
export function toSourceBin(raw: Float32Array, forward: ForwardAxis): Uint8Array {
  const out = new Float32Array(raw.length);
  for (let i = 0; i < raw.length; i += STRIDE) {
    const [x, y] = fromStudio(raw[i], raw[i + 1], forward);
    out[i] = x;
    out[i + 1] = y;
    out[i + 2] = raw[i + 2];
    out[i + 3] = raw[i + 3];
    out[i + 4] = raw[i + 4];
  }
  return new Uint8Array(out.buffer);
}

/** Parse a cuboid JSON exported by this tool (LiDARSynthV-cuboid-v1) back into studio boxes. */
export function parseCuboidJson(text: string, forward: ForwardAxis): Box3D[] {
  const j = JSON.parse(text);
  const objs: unknown[] = Array.isArray(j) ? j : (j.objects ?? []);
  const srcForward: ForwardAxis = j.forward_axis === 'x' ? 'x' : j.forward_axis === 'y' ? 'y' : forward;
  return objs.map((o, i) => {
    const r = o as Record<string, any>;
    const b: Box3D = {
      id: String(r.id ?? `obj_${i + 1}`),
      class: String(r.label ?? r.class ?? 'car'),
      cx: Number(r.position?.x ?? r.cx),
      cy: Number(r.position?.y ?? r.cy),
      cz: Number(r.position?.z ?? r.cz),
      dx: Number(r.dimensions?.length ?? r.dx),
      dy: Number(r.dimensions?.width ?? r.dy),
      dz: Number(r.dimensions?.height ?? r.dz),
      yaw: Number(r.yaw ?? r.rotation?.yaw ?? 0),
      source: typeof r.source === 'string' ? r.source : 'manual',
      ...(r.track_id ? { track_id: String(r.track_id), keyframe: r.keyframe !== false } : {}),
    };
    // CVAT-style attributes, top-level or under `attributes`
    if (r.outside === true || r.attributes?.outside === true) b.outside = true;
    if (r.occluded === true || r.attributes?.occluded === true) b.occluded = true;
    // Custom label attributes (CVAT keeps them as strings)
    if (r.attributes && typeof r.attributes === 'object' && !Array.isArray(r.attributes)) {
      const attrs: Record<string, string> = {};
      for (const [k, v] of Object.entries(r.attributes as Record<string, unknown>)) {
        if (['outside', 'occluded', 'track_id', 'keyframe'].includes(k)) continue;
        if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') attrs[k] = String(v);
      }
      if (Object.keys(attrs).length) b.attributes = attrs;
    }
    return boxFromSource(b, srcForward);
  });
}

// ───────────────────────────── ZIP (store) ─────────────────────────────

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) c = CRC_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** Minimal uncompressed ZIP writer (no external dependency). */
export function buildZip(files: { path: string; data: Uint8Array | string }[]): Blob {
  const enc = new TextEncoder();
  const chunks: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const f of files) {
    const name = enc.encode(f.path);
    const data = typeof f.data === 'string' ? enc.encode(f.data) : f.data;
    const crc = crc32(data);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(6, 0x0800, true); // UTF-8 names
    local.setUint16(8, 0, true); // store
    local.setUint32(14, crc, true);
    local.setUint32(18, data.length, true);
    local.setUint32(22, data.length, true);
    local.setUint16(26, name.length, true);
    chunks.push(new Uint8Array(local.buffer), name, data);

    const cd = new DataView(new ArrayBuffer(46));
    cd.setUint32(0, 0x02014b50, true);
    cd.setUint16(4, 20, true);
    cd.setUint16(6, 20, true);
    cd.setUint16(8, 0x0800, true);
    cd.setUint32(16, crc, true);
    cd.setUint32(20, data.length, true);
    cd.setUint32(24, data.length, true);
    cd.setUint16(28, name.length, true);
    cd.setUint32(42, offset, true);
    central.push(new Uint8Array(cd.buffer), name);
    offset += 30 + name.length + data.length;
  }
  const cdSize = central.reduce((a, c) => a + c.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, cdSize, true);
  end.setUint32(16, offset, true);
  return new Blob([...chunks, ...central, new Uint8Array(end.buffer)] as BlobPart[], { type: 'application/zip' });
}

export function downloadBlob(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * Sequence sidecar: `{ "lidarsynthv_sequence": 1, "frames": [{ "name": "<frame file name>", "timestamp": s,
 * "pose": { "x", "y", "z", "yaw" } }] }`, poses in metres / radians, in the studio frame convention.
 * Returns null when the JSON is not one.
 */
export function parseSequenceJson(text: string): Map<string, { timestamp?: number; pose?: UploadedFrame['pose'] }> | null {
  let j: unknown;
  try {
    j = JSON.parse(text);
  } catch {
    return null;
  }
  const o = j as { lidarsynthv_sequence?: unknown; frames?: unknown };
  if (!o || !o.lidarsynthv_sequence || !Array.isArray(o.frames)) return null;
  const m = new Map<string, { timestamp?: number; pose?: UploadedFrame['pose'] }>();
  for (const f of o.frames as { name?: string; timestamp?: number; pose?: UploadedFrame['pose'] }[]) {
    if (!f?.name) continue;
    const name = f.name.replace(/\.[^.]+$/, '');
    const pose = f.pose && [f.pose.x, f.pose.y, f.pose.z, f.pose.yaw].every((v) => typeof v === 'number') ? f.pose : undefined;
    m.set(name, { timestamp: typeof f.timestamp === 'number' ? f.timestamp : undefined, pose });
  }
  return m;
}
