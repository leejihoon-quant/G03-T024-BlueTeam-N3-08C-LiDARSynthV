// Saves the Studio dataset per user (worker/pointClouds.ts): uploaded files go to R2 once, labels
// are saved as new versions. On load the saved frames are read back with the same parser as an upload.
import type { Box3D } from '../types';
import { STRIDE } from './geometry';
import { readPointCloudFile, type BinLayout, type UploadedFrame } from './pointCloudIO';

export interface SavedCloud {
  id: string;
  file_name: string;
  file_format: 'bin' | 'pcd' | 'ply';
  file_size: number;
  point_count: number | null;
  point_schema: { layout?: BinLayout; source_format?: string } | null;
  labels: { version: number; annotation_count: number; saved_at: string } | null;
}

export class CloudError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, { credentials: 'same-origin', ...init });
  } catch {
    throw new CloudError('network_error', 'Cannot reach the server.');
  }
  if (!(res.headers.get('Content-Type') ?? '').includes('application/json'))
    throw new CloudError('api_unavailable', `API unavailable (HTTP ${res.status}).`);
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new CloudError(data?.error?.code ?? 'http_error', data?.error?.message ?? `HTTP ${res.status}`);
  return data as T;
}

const NATIVE = ['bin', 'pcd', 'ply'] as const;

/**
 * Stores the original file when the server accepts its format (bin/pcd/ply). Text formats
 * (.xyz/.txt/.csv) are stored as float32×4 x,y,z,intensity .bin built from the parsed cloud.
 */
export async function uploadFrame(frame: UploadedFrame): Promise<string> {
  const ext = frame.fileName.toLowerCase().split('.').pop() ?? '';
  let body: Blob;
  let format: (typeof NATIVE)[number];
  let layout: BinLayout = 'auto';
  if ((NATIVE as readonly string[]).includes(ext) && frame.source) {
    body = frame.source;
    format = ext as (typeof NATIVE)[number];
  } else {
    // Uploads are read with forward 'y', where studio and source frames coincide.
    const n = frame.numPoints;
    const out = new Float32Array(n * 4);
    for (let i = 0; i < n; i++) out.set(frame.buffer.subarray(i * STRIDE, i * STRIDE + 4), i * 4);
    body = new Blob([out.buffer]);
    format = 'bin';
    layout = 'kitti4';
  }
  const q = new URLSearchParams({
    file_name: frame.fileName,
    format,
    layout,
    source_format: ext || format,
    point_count: String(frame.numPoints),
  });
  const r = await call<{ point_cloud: { id: string } }>(`/api/point-clouds?${q}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream' },
    body,
  });
  if (frame.pose || frame.timestamp != null) rememberSequence(r.point_cloud.id, { timestamp: frame.timestamp, pose: frame.pose });
  return r.point_cloud.id;
}

/**
 * Capture time and ego pose from a sequence sidecar (sequence.json), kept per saved cloud in this browser so a
 * reloaded sequence still interpolates tracks in the world frame and measures their speed.
 */
type SequenceMeta = Pick<UploadedFrame, 'timestamp' | 'pose'>;
const SEQ_KEY = 'lidarsynthv.sequenceMeta.v1';
const readSequence = (): Record<string, SequenceMeta> => {
  try {
    return JSON.parse(localStorage.getItem(SEQ_KEY) ?? '{}');
  } catch {
    return {};
  }
};
function rememberSequence(cloudId: string, meta: SequenceMeta) {
  try {
    localStorage.setItem(SEQ_KEY, JSON.stringify({ ...readSequence(), [cloudId]: meta }));
  } catch {
    /* storage full or disabled: the sequence just loses its poses on reload */
  }
}

export const listSavedClouds = () => call<{ point_clouds: SavedCloud[] }>('/api/point-clouds').then((r) => r.point_clouds);

/** Downloads a saved cloud and parses it exactly as the original upload was parsed. */
export async function loadSavedFrame(c: SavedCloud): Promise<UploadedFrame> {
  const res = await fetch(`/api/point-clouds/${c.id}/file`, { credentials: 'same-origin' });
  if (!res.ok) throw new CloudError('download_failed', `${c.file_name}: HTTP ${res.status}`);
  const bytes = await res.arrayBuffer();
  // A text file was stored as .bin: parse it under a .bin name, then show the original name.
  const parseName = c.file_name.toLowerCase().endsWith(`.${c.file_format}`) ? c.file_name : `${c.file_name}.${c.file_format}`;
  const frame = await readPointCloudFile(new File([bytes], parseName), { forward: 'y', binLayout: c.point_schema?.layout ?? 'auto' });
  const seq = readSequence()[c.id];
  return { ...frame, ...seq, id: `pc_${c.id}`, name: frame.name.replace(/\.(xyz|txt|csv)$/i, ''), fileName: c.file_name, cloudId: c.id };
}

export const loadLabels = (cloudId: string) =>
  call<{ version: number | null; boxes: Box3D[] }>(`/api/point-clouds/${cloudId}/labels`).then((r) => r.boxes);

export const saveLabels = (cloudId: string, boxes: Box3D[]) =>
  call<{ version: number }>(`/api/point-clouds/${cloudId}/labels`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ forward: 'y', boxes }),
  });

export const deleteCloud = (cloudId: string) => call<{ ok: true }>(`/api/point-clouds/${cloudId}`, { method: 'DELETE' });
