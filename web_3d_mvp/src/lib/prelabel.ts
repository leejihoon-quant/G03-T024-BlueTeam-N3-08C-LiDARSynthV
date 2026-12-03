/**
 * Client for the TransFusion-L pre-label server (python_pipeline/prelabel_server).
 * Points are sent as raw float32 (stride 5) in the studio frame, which is the nuScenes
 * LIDAR_TOP frame the model was trained in.
 */
import type { Box3D } from '../types';
import { STRIDE, bevOverlap, isEgoPoint, normalizeYaw, overlapsEgo } from './geometry';

export const DEFAULT_PRELABEL_URL = 'http://localhost:8765';
export const PRELABEL_URL_KEY = 'lidarsynthv.prelabelUrl';

export interface PrelabelHealth {
  ready: boolean;
  model: string;
  backend: string;
  device: string;
  classes: string[];
}

export interface PrelabelResult {
  boxes: Box3D[];
  model: string;
  latencyMs: number;
  roundTripMs: number;
  raw: number; // boxes returned before class mapping / ego filter
  dropped: number; // unmapped classes (barrier, cone) or ego overlaps
}

/** nuScenes → studio classes. null = not labelled in this tool. */
const CLASS_MAP: Record<string, string | null> = {
  car: 'car',
  truck: 'truck',
  bus: 'truck',
  trailer: 'truck',
  construction_vehicle: 'truck',
  motorcycle: 'motorbike',
  bicycle: 'bicycle',
  pedestrian: 'pedestrian',
  barrier: null,
  traffic_cone: null,
};

const trimUrl = (url: string) => url.trim().replace(/\/+$/, '');

export async function checkPrelabelServer(url: string, timeoutMs = 2500): Promise<PrelabelHealth> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch(`${trimUrl(url)}/health`, { signal: ctrl.signal });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return (await r.json()) as PrelabelHealth;
  } finally {
    clearTimeout(timer);
  }
}

/** Drop sensor self-returns / ego body before sending (smaller payload, same as nuScenes loader). */
function packForModel(buf: Float32Array): Float32Array {
  const n = Math.floor(buf.length / STRIDE);
  const out = new Float32Array(n * STRIDE);
  let k = 0;
  for (let i = 0; i < n; i++) {
    const x = buf[i * STRIDE];
    const y = buf[i * STRIDE + 1];
    const z = buf[i * STRIDE + 2];
    if (isEgoPoint(x, y, z)) continue;
    out.set(buf.subarray(i * STRIDE, i * STRIDE + STRIDE), k * STRIDE);
    k++;
  }
  return out.subarray(0, k * STRIDE);
}

export async function runTransFusion(
  url: string,
  buf: Float32Array,
  opts: { scoreThreshold: number; idPrefix?: string },
): Promise<PrelabelResult> {
  const payload = packForModel(buf);
  const t0 = performance.now();
  const r = await fetch(
    `${trimUrl(url)}/predict?score_threshold=${opts.scoreThreshold}&intensity_scale=255&stride=${STRIDE}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: payload.slice().buffer as ArrayBuffer,
    },
  );
  if (!r.ok) {
    let detail = '';
    try {
      detail = (await r.json()).detail ?? '';
    } catch {
      // non-JSON error body
    }
    throw new Error(`HTTP ${r.status}${detail ? `: ${detail}` : ''}`);
  }
  const json = (await r.json()) as {
    model: string;
    latency_ms: number;
    boxes: { label: string; x: number; y: number; z: number; dx: number; dy: number; dz: number; yaw: number; score: number }[];
  };
  const roundTripMs = performance.now() - t0;
  const r3 = (v: number) => Number(v.toFixed(3));
  const boxes: Box3D[] = [];
  let dropped = 0;
  json.boxes.forEach((b, i) => {
    const cls = CLASS_MAP[b.label];
    if (!cls) {
      dropped++;
      return;
    }
    const box: Box3D = {
      id: `${opts.idPrefix ?? 'tf'}_${i}`,
      class: cls,
      cx: r3(b.x),
      cy: r3(b.y),
      cz: r3(b.z),
      dx: r3(b.dx),
      dy: r3(b.dy),
      dz: r3(b.dz),
      yaw: r3(normalizeYaw(b.yaw)),
      source: 'transfusion',
      score: Number(b.score.toFixed(3)),
    };
    if (overlapsEgo(box, 0)) {
      dropped++;
      return;
    }
    boxes.push(box);
  });
  return { boxes, model: json.model, latencyMs: json.latency_ms, roundTripMs, raw: json.boxes.length, dropped };
}

/**
 * Merge model proposals into the existing labels of a frame:
 *  - previous TransFusion proposals are replaced (re-running with another threshold is idempotent)
 *  - proposals overlapping a box the annotator already had are skipped
 *  - proposals are NOT tested against each other: the model already applied NMS, and people
 *    standing shoulder to shoulder legitimately have touching boxes
 */
export function mergeProposals(existing: Box3D[], proposals: Box3D[], nextId: (list: Box3D[]) => string): { list: Box3D[]; added: number; skipped: number } {
  const kept = existing.filter((b) => b.source !== 'transfusion');
  let list = kept;
  let added = 0;
  let skipped = 0;
  for (const p of proposals) {
    if (kept.some((b) => bevOverlap(b, p, 0))) {
      skipped++;
      continue;
    }
    list = [...list, { ...p, id: nextId(list) }];
    added++;
  }
  return { list, added, skipped };
}
