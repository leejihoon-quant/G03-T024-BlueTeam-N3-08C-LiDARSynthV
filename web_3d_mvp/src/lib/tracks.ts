/**
 * CVAT-style tracks across the uploaded frame sequence.
 *
 * A "shape" cuboid lives on one frame only. A "track" cuboid carries a `track_id` and exists on a
 * run of consecutive frames: the frames where the annotator placed or edited it are keyframes, the
 * frames in between are linearly interpolated, and after the last keyframe the pose is held until
 * the track ends (the end of the sequence, or the frame where the annotator deleted it).
 */
import type { Box3D } from '../types';
import { normalizeYaw } from './geometry';

type Store = Record<string, Box3D[]>;

const POSE_KEYS = ['cx', 'cy', 'cz', 'dx', 'dy', 'dz', 'yaw'] as const;

const sameBox = (a: Box3D, b: Box3D) => a.class === b.class && POSE_KEYS.every((k) => a[k] === b[k]);

const byTrack = (boxes: Box3D[]) => {
  const m = new Map<string, Box3D>();
  boxes.forEach((b) => b.track_id && m.set(b.track_id, b));
  return m;
};

/** Next free `track_N` id over every frame of the dataset. */
export function nextTrackId(store: Store): string {
  let max = 0;
  Object.values(store).forEach((boxes) =>
    boxes.forEach((b) => {
      const m = /^track_(\d+)$/.exec(b.track_id ?? '');
      if (m) max = Math.max(max, Number(m[1]));
    }),
  );
  return `track_${max + 1}`;
}

function interpolate(a: Box3D, b: Box3D, t: number): Box3D {
  const lerp = (x: number, y: number) => Number((x + (y - x) * t).toFixed(3));
  return {
    ...a,
    cx: lerp(a.cx, b.cx),
    cy: lerp(a.cy, b.cy),
    cz: lerp(a.cz, b.cz),
    dx: lerp(a.dx, b.dx),
    dy: lerp(a.dy, b.dy),
    dz: lerp(a.dz, b.dz),
    // shortest way round
    yaw: Number(normalizeYaw(a.yaw + normalizeYaw(b.yaw - a.yaw) * t).toFixed(4)),
  };
}

/** Put `box` (or nothing) in place of the track's box on one frame, keeping the list order. */
function setTrackBox(list: Box3D[], trackId: string, box: Box3D | null): Box3D[] {
  const i = list.findIndex((b) => b.track_id === trackId);
  if (i < 0) return box ? [...list, box] : list;
  const next = [...list];
  if (box) next[i] = box;
  else next.splice(i, 1);
  return next;
}

/** Rebuild the non-keyframe boxes of one track from its keyframes, over frames first..last. */
function propagate(store: Store, order: string[], trackId: string, lastIdx: number): Store {
  const keys: { i: number; box: Box3D }[] = [];
  order.forEach((fid, i) => {
    const b = (store[fid] ?? []).find((x) => x.track_id === trackId && x.keyframe);
    if (b && i <= lastIdx) keys.push({ i, box: b });
  });
  const out = { ...store };
  if (!keys.length) {
    order.forEach((fid) => (out[fid] = setTrackBox(out[fid] ?? [], trackId, null)));
    return out;
  }
  order.forEach((fid, i) => {
    let box: Box3D | null = null;
    if (i >= keys[0].i && i <= lastIdx) {
      const k1 = keys.findIndex((k) => k.i >= i);
      if (k1 >= 0 && keys[k1].i === i) box = keys[k1].box;
      else {
        const prev = keys[(k1 < 0 ? keys.length : k1) - 1];
        const next = k1 >= 0 ? keys[k1] : null;
        const base = next ? interpolate(prev.box, next.box, (i - prev.i) / (next.i - prev.i)) : { ...prev.box };
        box = { ...base, id: trackId, track_id: trackId, keyframe: false };
      }
    }
    out[fid] = setTrackBox(out[fid] ?? [], trackId, box);
  });
  return out;
}

/**
 * Apply the annotator's new box list for one frame and keep every touched track consistent:
 * - a new or edited track box becomes a keyframe, and the track is re-interpolated;
 * - a label (class) change applies to the whole track;
 * - a deleted track box ends the track on this frame (it is removed here and on later frames).
 * Frames outside `order` (not part of the uploaded sequence) are stored as-is.
 */
export function applyFrameEdit(store: Store, order: string[], frameId: string, next: Box3D[]): Store {
  const prev = store[frameId] ?? [];
  const idx = order.indexOf(frameId);
  if (idx < 0) return { ...store, [frameId]: next };

  const before = byTrack(prev);
  const after = byTrack(next);
  const edited = new Set<string>();
  const marked = next.map((b) => {
    if (!b.track_id) return b;
    const old = before.get(b.track_id);
    if (old && sameBox(old, b)) return b;
    edited.add(b.track_id);
    return b.keyframe ? b : { ...b, keyframe: true };
  });
  let out: Store = { ...store, [frameId]: marked };

  // ended tracks: drop from this frame onwards
  before.forEach((_b, tid) => {
    if (after.has(tid)) return;
    for (let i = idx + 1; i < order.length; i++) out[order[i]] = setTrackBox(out[order[i]] ?? [], tid, null);
  });

  edited.forEach((tid) => {
    const cls = after.get(tid)!.class;
    let lastIdx = -1;
    order.forEach((fid, i) => {
      if (i !== idx && (out[fid] ?? []).some((b) => b.track_id === tid)) lastIdx = Math.max(lastIdx, i);
    });
    // brand-new track: runs to the end of the sequence
    lastIdx = lastIdx < 0 ? order.length - 1 : Math.max(lastIdx, idx);
    order.forEach((fid) => {
      const list = out[fid];
      if (list?.some((b) => b.track_id === tid && b.class !== cls)) {
        out[fid] = list.map((b) => (b.track_id === tid ? { ...b, class: cls } : b));
      }
    });
    out = propagate(out, order, tid, lastIdx);
  });
  return out;
}
