/**
 * CVAT-style tracks across the uploaded frame sequence.
 *
 * A "shape" cuboid lives on one frame only. A "track" cuboid carries a `track_id` and exists on a
 * run of consecutive frames: the frames where the annotator placed or edited it are keyframes, the
 * frames in between are linearly interpolated, and after the last keyframe the pose is held until
 * the track ends (the end of the sequence, or the frame where the annotator deleted it).
 */
import type { Box3D } from '../types';
import { bevOverlap, normalizeYaw, overlapsEgo } from './geometry';

type Store = Record<string, Box3D[]>;

/** Sensor pose of a frame in a fixed world frame (from the dataset's ego poses): position (m) and heading (rad). */
export interface FramePose {
  x: number;
  y: number;
  z: number;
  yaw: number;
}
export type Poses = Record<string, FramePose | undefined>;

const toWorld = (b: Box3D, p: FramePose): Box3D => {
  const c = Math.cos(p.yaw);
  const s = Math.sin(p.yaw);
  return { ...b, cx: p.x + b.cx * c - b.cy * s, cy: p.y + b.cx * s + b.cy * c, cz: b.cz + p.z, yaw: normalizeYaw(b.yaw + p.yaw) };
};
const toFrame = (b: Box3D, p: FramePose): Box3D => {
  const c = Math.cos(p.yaw);
  const s = Math.sin(p.yaw);
  const dx = b.cx - p.x;
  const dy = b.cy - p.y;
  return { ...b, cx: dx * c + dy * s, cy: -dx * s + dy * c, cz: b.cz - p.z, yaw: normalizeYaw(b.yaw - p.yaw) };
};
const round = (b: Box3D): Box3D => ({
  ...b,
  cx: Number(b.cx.toFixed(3)),
  cy: Number(b.cy.toFixed(3)),
  cz: Number(b.cz.toFixed(3)),
  yaw: Number(b.yaw.toFixed(4)),
});

const POSE_KEYS = ['cx', 'cy', 'cz', 'dx', 'dy', 'dz', 'yaw'] as const;

const sameAttrs = (a: Box3D, b: Box3D) => JSON.stringify(a.attributes ?? {}) === JSON.stringify(b.attributes ?? {});
// an attribute change is an edit too: it becomes a keyframe and carries on to the next keyframe (CVAT "mutable")
const sameBox = (a: Box3D, b: Box3D) => a.class === b.class && POSE_KEYS.every((k) => a[k] === b[k]) && sameAttrs(a, b);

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
function propagate(store: Store, order: string[], trackId: string, lastIdx: number, poses: Poses = {}): Store {
  // With ego poses for every frame involved the track is interpolated in the world frame, so an object that
  // stands still stays still while the ego drives past (CVAT interpolates in each frame's own coordinates).
  const posed = order.every((fid) => !!poses[fid]);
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
        let base: Box3D;
        if (posed) {
          const pa = toWorld(prev.box, poses[order[prev.i]]!);
          const w = next ? interpolate(pa, toWorld(next.box, poses[order[next.i]]!), (i - prev.i) / (next.i - prev.i)) : pa;
          base = round(toFrame(w, poses[fid]!));
        } else base = next ? interpolate(prev.box, next.box, (i - prev.i) / (next.i - prev.i)) : { ...prev.box };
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
export function applyFrameEdit(store: Store, order: string[], frameId: string, next: Box3D[], poses: Poses = {}): Store {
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
    out = propagate(out, order, tid, lastIdx, poses);
  });
  return out;
}

/** First and last frame index of a track, and the indices of its keyframes. */
export function trackSpan(store: Store, order: string[], trackId: string): { start: number; end: number; keys: number[] } | null {
  let start = -1;
  let end = -1;
  const keys: number[] = [];
  order.forEach((fid, i) => {
    const b = (store[fid] ?? []).find((x) => x.track_id === trackId);
    if (!b) return;
    if (start < 0) start = i;
    end = i;
    if (b.keyframe) keys.push(i);
  });
  return start < 0 ? null : { start, end, keys };
}

/**
 * Frames (indices into `order`) where a track's cuboid physically collides: it overlaps another cuboid in bird's-eye
 * view, or the ego vehicle. Interpolated and held poses are checked too, not only the keyframes.
 */
export function trackCollisions(store: Store, order: string[], trackId: string): number[] {
  const hits: number[] = [];
  order.forEach((fid, i) => {
    const list = store[fid] ?? [];
    const b = list.find((x) => x.track_id === trackId);
    if (b && (overlapsEgo(b, 0) || list.some((o) => o !== b && bevOverlap(o, b, 0)))) hits.push(i);
  });
  return hits;
}

/**
 * Make a track run exactly from frame `start` to frame `end` (indices into `order`), like setting a CVAT track's
 * first frame and marking it "outside" after the last: keyframes outside the range are dropped, the pose at each
 * new end is pinned as a keyframe (held from the nearest keyframe when the range grows), and the frames in
 * between are re-interpolated.
 */
export function setTrackRange(store: Store, order: string[], trackId: string, start: number, end: number, poses: Poses = {}): Store {
  const span = trackSpan(store, order, trackId);
  if (!span || start > end) return store;
  const s0 = Math.max(0, Math.min(order.length - 1, start));
  const e0 = Math.max(s0, Math.min(order.length - 1, end));
  const boxAt = (i: number) => (store[order[i]] ?? []).find((b) => b.track_id === trackId) ?? null;
  const posed = order.every((fid) => !!poses[fid]);
  // pose to pin at frame i: the track's box there, else the nearest one held (in the world frame if known)
  const pinAt = (i: number): Box3D => {
    const own = i >= span.start && i <= span.end ? boxAt(i) : null;
    if (own) return { ...own, keyframe: true };
    const j = i < span.start ? span.start : span.end;
    const src = boxAt(j)!;
    const moved = posed ? round(toFrame(toWorld(src, poses[order[j]]!), poses[order[i]]!)) : { ...src };
    return { ...moved, keyframe: true };
  };
  const first = pinAt(s0);
  const last = pinAt(e0);
  let out: Store = { ...store };
  order.forEach((fid, i) => {
    const list = out[fid] ?? [];
    if (i < s0 || i > e0) out[fid] = setTrackBox(list, trackId, null);
    else if (i === s0) out[fid] = setTrackBox(list, trackId, first);
    else if (i === e0) out[fid] = setTrackBox(list, trackId, last);
  });
  out = propagate(out, order, trackId, e0, poses);
  return out;
}

/**
 * Ground speed (m/s) of every track on frame `idx`, from its positions on the neighbouring frames (world frame
 * when ego poses are known). `times` are frame timestamps in seconds; without them `dt` is assumed.
 */
export function trackSpeeds(store: Store, order: string[], idx: number, poses: Poses = {}, times: (number | undefined)[] = [], dt = 0.1): Record<string, number> {
  const out: Record<string, number> = {};
  const here = store[order[idx]] ?? [];
  here.forEach((b) => {
    if (!b.track_id) return;
    const box = (i: number) => (i < 0 || i >= order.length ? null : (store[order[i]] ?? []).find((y) => y.track_id === b.track_id) ?? null);
    const ia = box(idx - 1) ? idx - 1 : idx;
    const ic = box(idx + 1) ? idx + 1 : idx;
    if (ia === ic) return;
    // Both ends in the world frame, or both in the sensor frame: never one of each (that mixes ego motion in).
    const pa = poses[order[ia]];
    const pc = poses[order[ic]];
    const world = !!pa && !!pc;
    const a = world ? toWorld(box(ia)!, pa!) : box(ia)!;
    const c = world ? toWorld(box(ic)!, pc!) : box(ic)!;
    const ta = times[ia];
    const tc = times[ic];
    const span = ta !== undefined && tc !== undefined && tc > ta ? tc - ta : (ic - ia) * dt;
    const v = Math.hypot(c.cx - a.cx, c.cy - a.cy) / span;
    // above ~200 km/h the frames do not belong together (missing timestamps or poses): no speed rather than a wrong one
    if (v <= 55) out[b.track_id] = v;
  });
  return out;
}
