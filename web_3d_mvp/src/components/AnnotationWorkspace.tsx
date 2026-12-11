import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  MousePointer2,
  BoxSelect,
  Wand2,
  Sparkles,
  Trash2,
  Copy,
  Undo2,
  Redo2,
  Download,
  Eye,
  EyeOff,
  Lock,
  Unlock,
  ArrowDownToLine,
  Import,
  Keyboard,
  Eraser,
  ArrowLeftRight,
  Archive,
  PackagePlus,
  Shuffle,
  ClipboardCopy,
  ClipboardPaste,
  PanelRightClose,
  PanelRightOpen,
  ChevronDown,
  ChevronRight,
} from 'lucide-react';
import { LidarViewport, type PickHit } from './LidarViewport';
import { LabelPicker } from './LabelPicker';
import { ProjectionView, type ProjectionAxis } from './ProjectionView';
import type { Box3D, CameraPreset, ColorMode, SceneManifest } from '../types';
import { buildCloud, type WeatherSim } from '../lib/weather';
import {
  type ObjClass,
  autoFitCuboid,
  bevOverlap,
  classColor,
  STRIDE,
  boxContains,
  countPointsInBox,
  getGround,
  inEgoFootprint,
  localDeltaToWorld,
  matchDetections,
  normalizeYaw,
  overlapsEgo,
  snapToGround,
} from '../lib/geometry';
import { useI18n } from '../i18n';
import { EXPORT_FORMATS, frameLabelFile, type ExportFormat } from '../lib/exportFormats';
import {
  GROUND_TOL,
  RANGE_TOL,
  RETEMPLATE_DEG,
  viewError,
  bankPointsWorld,
  candidates,
  checkPlacement,
  ensureBankPoints,
  getObjectBank,
  headingToYaw,
  loadObjectBank,
  onBankPoints,
  placeCandidate,
  reloadObjectBank,
  retemplate,
  rangePool,
  yawToHeading,
  type Candidate,
  type ObjectBank,
} from '../lib/objectBank';
import { autoLabelSceneDetailed } from '../lib/autoLabel';
import { boxToSource, type ForwardAxis } from '../lib/pointCloudIO';
import { deleteMyObject, listMyObjects, saveToObjectBank, type ObjectBankObject } from '../lib/objectBankApi';
import { attributeValues, type AttrSpec, type LabelSpec } from '../lib/labelClasses';

interface AnnotationWorkspaceProps {
  sceneId: string;
  /** Forward axis of the source file (uploaded KITTI/Waymo frames are x-forward); exports convert back to it. */
  forward?: ForwardAxis;
  manifest: SceneManifest | null;
  pointsBuffer: Float32Array | null;
  weather: WeatherSim;
  colorMode: ColorMode;
  pointSize: number;
  cameraPreset: CameraPreset;
  annotations: Box3D[];
  onChange: (boxes: Box3D[]) => void;
  /** Allocates a dataset-wide `track_N` id for a new Track cuboid. */
  newTrackId: () => string;
  /** Minimum auto-label score (0..1); shared with "Auto-label all frames". */
  autoThreshold: number;
  onAutoThreshold: (v: number) => void;
  exportFormat: ExportFormat;
  /** Label classes of the dataset (Dataset panel > Label classes). */
  labelClasses: string[];
  /** Labels with their CVAT-style attributes (Dataset > Label classes). */
  labelSpecs?: LabelSpec[];
  /** Sets an immutable attribute on every frame of a track. */
  onSetTrackAttribute?: (trackId: string, name: string, value: string) => void;
  /** Position of this frame in the uploaded sequence, and the sequence length. */
  frameIndex?: number;
  frameCount?: number;
  onGotoFrame?: (i: number) => void;
  /** Frames a track spans (indices) and its keyframes. */
  getTrackSpan?: (trackId: string) => { start: number; end: number; keys: number[]; hits?: number[] } | null;
  /** Make a track run from frame `start` to frame `end` (indices), CVAT-style. */
  onSetTrackRange?: (trackId: string, start: number, end: number) => void;
  /** Ground speed (m/s) of each track on this frame, measured from its neighbouring frames. */
  trackSpeeds?: Record<string, number>;
}

/** Height of the Top / Side / Front projection strip (px). */
const STRIP_KEY = 'lidarsynthv.projStripH.v2';
const STRIP_DEFAULT_H = 150;
const STRIP_MIN_H = 100;

type Tool = 'select' | 'draw' | 'insert';
type DrawMode = 'shape' | 'track';

const CLASS_LABEL_VI: Record<string, string> = {
  car: 'Ô tô',
  truck: 'Xe tải',
  bus: 'Xe buýt',
  motorbike: 'Xe máy',
  cargo_motorbike: 'Xe máy chở hàng',
  cargo_tricycle: 'Xe ba gác',
  bicycle: 'Xe đạp',
  pedestrian: 'Người đi bộ',
};

const SOURCE_TAG: Record<string, string> = {
  manual: 'MAN',
  auto_fit: 'FIT',
  auto_label: 'AUTO',
  auto_edit: 'AUTO✎',
  gt: 'GT',
  e5: 'E5',
  inserted: 'REAL',
};

/**
 * Cuboid clipboard (Ctrl+C / Ctrl+V), shared by every frame of the session: a cuboid plus the Object Bank id of its
 * real points. A hand-made cuboid is first saved to the bank (server), so the paste carries its points too.
 */
/** above: lowest real return − road (m); lift: box centre − lowest return (m). */
let cuboidClip: { box: Box3D; above: number; lift: number; frame: string } | null = null;
/** Bank ids of cuboids already saved by a copy (frame + id + pose): copying the same cuboid again reuses it. */
const copiedToBank = new Map<string, string>();
const copyKey = (frame: string, b: Box3D) => [frame, b.id, b.cx, b.cy, b.cz, b.dx, b.dy, b.dz, b.yaw].join('|');

/** Height of an object's lowest returns (5th percentile: one stray point does not decide it). */
const lowReturn = (zs: number[]) => [...zs].sort((a, b) => a - b)[Math.floor(zs.length * 0.05)];

/** Physical conflicts of an inserted cuboid, as short codes with a value. */
export interface InsertConflict {
  kind: 'heading' | 'overlap' | 'ground' | 'closer' | 'occupied';
  value: string;
}

export const AnnotationWorkspace: React.FC<AnnotationWorkspaceProps> = ({
  sceneId,
  forward = 'y',
  manifest,
  pointsBuffer,
  weather,
  colorMode,
  pointSize,
  cameraPreset,
  annotations,
  onChange,
  newTrackId,
  autoThreshold,
  onAutoThreshold,
  exportFormat,
  labelClasses,
  labelSpecs = [],
  onSetTrackAttribute,
  frameIndex = 0,
  frameCount = 1,
  onGotoFrame,
  getTrackSpan,
  onSetTrackRange,
  trackSpeeds = {},
}) => {
  const { t, lang } = useI18n();
  const [tool, setTool] = useState<Tool>('draw');
  // Draw mode (CVAT): Shape = this frame only · Track = follows the object over the next frames
  const [drawMode, setDrawMode] = useState<DrawMode>('shape');
  // Frames a new track (Track mode: draw or insert) runs over, 1-based; null = this frame / last frame
  const [trackFrom, setTrackFrom] = useState<number | null>(null);
  const [trackTo, setTrackTo] = useState<number | null>(null);
  const newTrackSpan = () => {
    const cur = frameIndex + 1;
    const a = Math.max(1, Math.min(trackFrom ?? cur, cur));
    const b = Math.min(frameCount, Math.max(trackTo ?? frameCount, cur));
    return { a, b };
  };
  /** After a track is created on this frame: run it over the chosen frames (it may start before this frame). */
  const spanNewTrack = (tid: string) => {
    if (!onSetTrackRange || frameCount < 2) return;
    const { a, b } = newTrackSpan();
    setTimeout(() => onSetTrackRange(tid, a - 1, b - 1), 0);
  };
  const [activeClass, setActiveClass] = useState<string>(() => (labelClasses.includes('motorbike') ? 'motorbike' : labelClasses[0]));
  // The class list can change in the Dataset panel: keep the active class one of them.
  useEffect(() => {
    if (!labelClasses.includes(activeClass)) setActiveClass(labelClasses[0]);
  }, [activeClass, labelClasses]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [focus, setFocus] = useState<{ key: string; x: number; y: number; z: number; size: number } | null>(null);
  const focusSequence = useRef(0);
  const objectRows = useRef(new Map<string, HTMLDivElement>());
  const requestFocus = useCallback((box: Box3D) => {
    setFocus({ key: `${box.id}:${++focusSequence.current}`, x: box.cx, y: box.cy, z: box.cz, size: Math.hypot(box.dx, box.dy, box.dz) });
  }, []);
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const [locked, setLocked] = useState<Set<string>>(new Set());
  const [status, setStatus] = useState<string>('');
  const [savingToBank, setSavingToBank] = useState(false);
  const [showKeys, setShowKeys] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [appearanceOpen, setAppearanceOpen] = useState(true);
  const [appearance, setAppearance] = useState({ colorBy: 'label' as 'label' | 'instance' | 'group', opacity: 0.08, selectedOpacity: 0.3, borders: true, orientation: true });
  const [expandedObjectId, setExpandedObjectId] = useState<string | null>(null);
  // Projection views: one can be maximised over the 3D viewport; the strip height is resizable
  const [maxView, setMaxView] = useState<ProjectionAxis | null>(null);
  const [stripH, setStripH] = useState<number>(() => {
    const v = Number(localStorage.getItem(STRIP_KEY));
    return Number.isFinite(v) && v >= STRIP_MIN_H ? v : STRIP_DEFAULT_H;
  });
  // Right panel: object list or label (class) picker
  const [panelTab, setPanelTab] = useState<'objects' | 'labels' | 'bank'>('objects');
  // Object Bank tab: the user's own custom objects (D1 + R2); the default bank is read-only.
  const [myObjects, setMyObjects] = useState<ObjectBankObject[] | null>(null);
  const [bankBusy, setBankBusy] = useState(false);
  const [bankError, setBankError] = useState<string | null>(null);
  const bankLoading = useRef(false);
  const columnRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    localStorage.setItem(STRIP_KEY, String(Math.round(stripH)));
  }, [stripH]);
  const startStripResize = (e: React.PointerEvent) => {
    e.preventDefault();
    const startY = e.clientY;
    const startH = stripH;
    const total = columnRef.current?.getBoundingClientRect().height ?? 800;
    const onMove = (ev: PointerEvent) => setStripH(Math.min(total * 0.75, Math.max(STRIP_MIN_H, startH + (startY - ev.clientY))));
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const undoRef = useRef<Box3D[][]>([]);
  const redoRef = useRef<Box3D[][]>([]);
  const dragBaseRef = useRef<Box3D[] | null>(null);
  const [, forceHistory] = useState(0);

  const ground = useMemo(() => (pointsBuffer ? getGround(pointsBuffer) : null), [pointsBuffer]);

  // Real-object bank from the Object Bank API (system + the user's own objects) and the boxes that carry its points
  const [bank, setBank] = useState<ObjectBank | null>(getObjectBank());
  const [bankTried, setBankTried] = useState(false);
  useEffect(() => {
    if (!bank && !bankTried) loadObjectBank().then((b) => (setBank(b), setBankTried(true)));
  }, [bank, bankTried]);
  // Points arrive per object after the catalog: re-render inserted boxes when they do.
  const [bankPtsVer, setBankPtsVer] = useState(0);
  useEffect(() => onBankPoints(() => setBankPtsVer((v) => v + 1)), []);
  // Insert settings: the bank object is chosen from these, the click only gives the azimuth
  const [insRange, setInsRange] = useState(10);
  const [insHeading, setInsHeading] = useState(0); // degrees from the ego's forward axis
  const insCycle = useRef<{ boxId: string; az: number; list: Candidate[]; idx: number } | null>(null);
  const insertedBoxes = useMemo(
    () => (bank ? annotations.filter((b) => b.bank_id) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- bankPtsVer: new points for the same boxes
    [annotations, bank, bankPtsVer],
  );
  useEffect(() => {
    if (insertedBoxes.length) ensureBankPoints(insertedBoxes.map((b) => b.bank_id));
  }, [insertedBoxes]);
  const bankClasses = useMemo(() => (bank ? [...new Set(bank.objects.map((o) => o.class))].sort() : []), [bank]);
  /** Boxes that throw tyre spray: the scene's ground truth plus every cuboid in this frame. */
  const sprayBoxes = useMemo(
    () => [
      ...(manifest?.gt_boxes ?? []),
      ...annotations.map((b) => (b.track_id && trackSpeeds[b.track_id] !== undefined ? { ...b, speed: trackSpeeds[b.track_id] } : b)),
    ],
    [manifest, annotations, trackSpeeds],
  );
  /**
   * The simulated frame (scene + inserted returns re-sampled at their range, occlusion, rain, spray), exactly
   * what the 3D view shows: the Top / Side / Front views and the per-cuboid point counts look at this.
   */
  const viewBuffer = useMemo(() => {
    if (!pointsBuffer) return null;
    return buildCloud({ buf: pointsBuffer, colorMode: 'height', weather, inserted: insertedBoxes, sprayBoxes, emitRaw: true }).raw ?? pointsBuffer;
  }, [pointsBuffer, insertedBoxes, sprayBoxes, weather]);
  const selected = annotations.find((b) => b.id === selectedId) ?? null;
  const classLabel = (c: string) => (lang === 'vi' ? (CLASS_LABEL_VI[c] ?? c) : c);

  // Reset per-scene UI state
  useEffect(() => {
    setSelectedId(null);
    setHidden(new Set());
    setLocked(new Set());
    undoRef.current = [];
    redoRef.current = [];
    setStatus('');
  }, [sceneId]);

  const nextId = useCallback(
    (boxes: Box3D[] = annotations) => {
      let max = 0;
      boxes.forEach((b) => {
        const m = /^obj_(\d+)$/.exec(b.id);
        if (m) max = Math.max(max, Number(m[1]));
      });
      return `obj_${max + 1}`;
    },
    [annotations],
  );

  const commit = useCallback(
    (next: Box3D[]) => {
      undoRef.current.push(annotations);
      if (undoRef.current.length > 100) undoRef.current.shift();
      redoRef.current = [];
      onChange(next);
      forceHistory((v) => v + 1);
    },
    [annotations, onChange],
  );

  const updateBox = useCallback(
    (next: Box3D, final = true) => {
      if (locked.has(next.id)) return;
      // an edited auto proposal is now the annotator's: re-running auto-label must not replace it
      if (next.source === 'auto_label') next = { ...next, source: 'auto_edit' };
      // a moved / turned real object keeps its scan only while that scan still fits the new view (objectBank.retemplate)
      if (final && next.bank_id && !next.track_id && bank) next = retemplate(bank, next);
      if (!dragBaseRef.current) dragBaseRef.current = annotations;
      const list = annotations.map((b) => (b.id === next.id ? next : b));
      onChange(list);
      if (final) {
        undoRef.current.push(dragBaseRef.current);
        redoRef.current = [];
        dragBaseRef.current = null;
        forceHistory((v) => v + 1);
      }
    },
    [annotations, bank, locked, onChange],
  );

  const undo = useCallback(() => {
    const prev = undoRef.current.pop();
    if (!prev) return;
    redoRef.current.push(annotations);
    onChange(prev);
    forceHistory((v) => v + 1);
  }, [annotations, onChange]);

  const redo = useCallback(() => {
    const next = redoRef.current.pop();
    if (!next) return;
    undoRef.current.push(annotations);
    onChange(next);
    forceHistory((v) => v + 1);
  }, [annotations, onChange]);

  const deleteSelected = useCallback(() => {
    if (!selected || locked.has(selected.id)) return;
    commit(annotations.filter((b) => b.id !== selected.id));
    setSelectedId(null);
  }, [annotations, commit, locked, selected]);

  const duplicateSelected = useCallback(() => {
    if (!selected) return;
    const [wx, wy] = localDeltaToWorld(selected.yaw, 0, selected.dy + 0.4);
    const copy: Box3D = { ...selected, id: nextId(), cx: selected.cx + wx, cy: selected.cy + wy, source: 'manual', track_id: undefined, keyframe: undefined };
    commit([...annotations, ground ? snapToGround(copy, ground) : copy]);
    setSelectedId(copy.id);
  }, [annotations, commit, ground, nextId, selected]);

  const autoFitSelected = useCallback(() => {
    if (!selected || !pointsBuffer || !ground || locked.has(selected.id)) return;
    const r = autoFitCuboid(pointsBuffer, ground, selected.cx, selected.cy, selected.class, selected.id);
    if (overlapsEgo(r.box, 0)) {
      setStatus(t('Auto-fit would overlap the ego vehicle — kept the current box', 'Auto-fit sẽ đè lên xe Ego — giữ nguyên box hiện tại'));
      return;
    }
    updateBox({ ...r.box, source: r.fitted ? 'auto_fit' : selected.source });
    setStatus(
      r.fitted
        ? t(`Auto-fit: cluster of ${r.points} points`, `Auto-fit: cụm ${r.points} điểm`)
        : t('Auto-fit: no cluster found — kept class prior', 'Auto-fit: không tìm thấy cụm điểm — giữ kích thước chuẩn của class'),
    );
  }, [ground, locked, pointsBuffer, selected, t, updateBox]);

  const snapSelected = useCallback(() => {
    if (!selected || !ground) return;
    updateBox(snapToGround(selected, ground));
  }, [ground, selected, updateBox]);

  const nudge = useCallback(
    (dl: number, dlat: number, dz: number, dyaw: number) => {
      if (!selected || locked.has(selected.id)) return;
      const [wx, wy] = localDeltaToWorld(selected.yaw, dl, dlat);
      const r = (v: number) => Number(v.toFixed(3));
      updateBox({
        ...selected,
        cx: r(selected.cx + wx),
        cy: r(selected.cy + wy),
        cz: r(selected.cz + dz),
        yaw: r(normalizeYaw(selected.yaw + dyaw)),
      });
    },
    [locked, selected, updateBox],
  );

  // CVAT attributes on the selected cuboid: O = outside, Q = occluded.
  const toggleAttr = useCallback(
    (attr: 'outside' | 'occluded') => {
      if (!selected || locked.has(selected.id)) return;
      const on = !selected[attr];
      updateBox({ ...selected, [attr]: on || undefined });
      setStatus(
        attr === 'outside'
          ? t(`${selected.id}: outside ${on ? 'on' : 'off'}`, `${selected.id}: outside ${on ? 'bật' : 'tắt'}`)
          : t(`${selected.id}: occluded ${on ? 'on' : 'off'}`, `${selected.id}: bị che ${on ? 'bật' : 'tắt'}`),
      );
    },
    [locked, selected, t, updateBox],
  );

  const flipHeading = useCallback(() => {
    if (!selected || locked.has(selected.id)) return;
    updateBox({ ...selected, yaw: Number(normalizeYaw(selected.yaw + Math.PI).toFixed(4)) });
  }, [locked, selected, updateBox]);

  const setClass = useCallback(
    (c: string) => {
      setActiveClass(c);
      if (selected && !locked.has(selected.id) && selected.class !== c) updateBox({ ...selected, class: c });
    },
    [locked, selected, updateBox],
  );

  const runAutoLabel = useCallback(() => {
    if (!pointsBuffer || !ground) return;
    const { boxes: props, stats } = autoLabelSceneDetailed(pointsBuffer, { scoreThreshold: autoThreshold });
    // re-running replaces the untouched proposals of the previous run (so changing the
    // threshold is idempotent); manual, edited and locked boxes are kept
    const base = annotations.filter((b) => b.source !== 'auto_label' || locked.has(b.id));
    let list = [...base];
    let added = 0;
    for (const p of props) {
      if (list.some((b) => bevOverlap(b, p, 0))) continue;
      list = [...list, { ...p, id: nextId(list) }];
      added++;
    }
    commit(list);
    const thr = autoThreshold.toFixed(2);
    setStatus(
      t(
        `Auto-label (score ≥ ${thr}): ${added} proposals · ${stats.belowThreshold} below threshold hidden · ${props.length - added} overlapped existing · ${Math.round(stats.ms)} ms — review before export`,
        `Auto-label (score ≥ ${thr}): ${added} đề xuất · ${stats.belowThreshold} dưới ngưỡng bị ẩn · ${props.length - added} trùng box đã có · ${Math.round(stats.ms)} ms — hãy kiểm tra lại trước khi xuất`,
      ),
    );
  }, [annotations, autoThreshold, commit, ground, locked, nextId, pointsBuffer, t]);

  const importBoxes = useCallback(
    (src: 'gt' | 'e5') => {
      if (!manifest) return;
      const from = src === 'gt' ? manifest.gt_boxes : manifest.pred_e5;
      let list = [...annotations];
      let added = 0;
      for (const b of from) {
        if (overlapsEgo(b, 0) || list.some((a) => bevOverlap(a, b, -0.1))) continue;
        list = [...list, { ...b, id: nextId(list), source: src }];
        added++;
      }
      commit(list);
      setStatus(t(`Imported ${added} boxes from ${src.toUpperCase()}`, `Đã nhập ${added} box từ ${src.toUpperCase()}`));
    },
    [annotations, commit, manifest, nextId, t],
  );

  const clearAll = useCallback(() => {
    if (!annotations.length) return;
    if (!window.confirm(t('Delete all cuboids in this scene?', 'Xoá toàn bộ cuboid trong scene này?'))) return;
    commit([]);
    setSelectedId(null);
  }, [annotations.length, commit, t]);

  /**
   * Place the first candidate (from `start`) that passes the physical checks. `replaceId` swaps an
   * existing inserted box (B key) instead of adding one.
   */
  const tryInsert = (id: string, az: number, list: Candidate[], start: number, replaceId: string | null, asTrack = false) => {
    if (!pointsBuffer || !ground) return;
    const others = annotations.filter((a) => a.id !== replaceId);
    const reasons = { ground: 0, occupied: 0, no_road: 0, collision: 0 };
    for (let k = 0; k < list.length; k++) {
      const idx = (start + k) % list.length;
      const c = list[idx];
      const placed = placeCandidate(c, id, az, ground.at);
      const prev = replaceId ? annotations.find((a) => a.id === replaceId) : undefined;
      const box: Box3D = prev?.track_id
        ? { ...placed, track_id: prev.track_id, keyframe: true }
        : asTrack
        ? { ...placed, track_id: id, keyframe: true }
        : placed;
      if (overlapsEgo(box, 0) || others.some((a) => bevOverlap(a, box, 0.25))) {
        reasons.collision++;
        continue;
      }
      const chk = checkPlacement(pointsBuffer, box, ground.at);
      if (!chk.ok) {
        reasons[chk.reason!]++;
        continue;
      }
      commit(replaceId ? annotations.map((a) => (a.id === replaceId ? box : a)) : [...annotations, box]);
      if (asTrack && !replaceId) spanNewTrack(id);
      setSelectedId(id);
      insCycle.current = { boxId: id, az, list, idx };
      const got = yawToHeading(box.yaw);
      const warn = conflictsOf(box, others);
      if (warn.length) {
        setStatus(t(`Inserted ${box.class} — check: ${conflictText(warn)} · B: next candidate`, `Đã chèn ${classLabel(box.class)} — cần kiểm tra: ${conflictText(warn)} · B: ứng viên khác`));
        return;
      }
      setStatus(
        t(
          `Inserted a ${c.o.composite ? 'composite' : 'real'} ${box.class}${c.o.owner === 'me' ? ' (your object)' : ''}: ${c.o.num_points} pts scanned at ${c.o.orig_range} m${c.range !== c.o.orig_range ? `, re-sampled to ${c.range} m` : ''}, heading ${got}° (asked ${insHeading}°, off by ${Math.round(c.headingErr)}°)${c.mirror ? ', mirrored' : ''} · candidate ${idx + 1}/${list.length} · B: next`,
          `Đã chèn ${classLabel(box.class)} ${c.o.composite ? 'ghép' : 'thật'}${c.o.owner === 'me' ? ' (object của bạn)' : ''}: ${c.o.num_points} điểm, quét ở ${c.o.orig_range} m${c.range !== c.o.orig_range ? `, lấy mẫu lại theo tia ở ${c.range} m` : ''}, hướng ${got}° (yêu cầu ${insHeading}°, lệch ${Math.round(c.headingErr)}°)${c.mirror ? ', lật gương' : ''} · ứng viên ${idx + 1}/${list.length} · B: vật kế tiếp`,
        ),
      );
      return;
    }
    const why = [
      reasons.ground && t(`${reasons.ground} on uneven ground`, `${reasons.ground} lệch mặt đất`),
      reasons.occupied && t(`${reasons.occupied} where something already stands`, `${reasons.occupied} trùng chỗ đã có vật/tường`),
      reasons.no_road && t(`${reasons.no_road} with no road visible`, `${reasons.no_road} không thấy mặt đường`),
      reasons.collision && t(`${reasons.collision} colliding with a cuboid`, `${reasons.collision} va chạm cuboid khác`),
    ]
      .filter(Boolean)
      .join(' · ');
    setStatus(t(`No candidate fits here (${why}) — try another spot or distance`, `Không ứng viên nào hợp lệ ở đây (${why}) — thử chỗ khác hoặc khoảng cách khác`));
  };

  const handlePick = useCallback(
    (hit: PickHit) => {
      if (hit.kind === 'box') {
        setSelectedId(hit.id);
        setPanelTab('objects');
        if (hit.double) {
          const box = annotations.find((b) => b.id === hit.id);
          if (box) requestFocus(box);
        }
        return;
      }
      // Draw tool: a single click on the road only deselects; a double-click creates the cuboid.
      if (tool === 'select' || !hit.double) {
        setSelectedId(null);
        return;
      }
      if (!pointsBuffer || !ground) return;
      if (inEgoFootprint(hit.x, hit.y)) {
        setStatus(t('That is the ego vehicle — it is never labelled', 'Đây là xe Ego — không gán box cho xe Ego'));
        return;
      }
      if (tool === 'insert') {
        if (!bank) {
          setStatus(t('Object bank not loaded', 'Chưa tải được kho vật thật'));
          return;
        }
        const az = Math.atan2(hit.y, hit.x);
        const list = candidates(bank, activeClass, insRange, headingToYaw(insHeading), az);
        if (!list.length) {
          setStatus(
            t(
              `The bank has no ${activeClass} scanned between ${Math.max(0, insRange / 2 - RANGE_TOL)} and ${insRange + RANGE_TOL} m (a scan can be moved out, never in) — pick another distance`,
              `Kho không có ${classLabel(activeClass)} quét trong khoảng ${Math.max(0, insRange / 2 - RANGE_TOL)}–${insRange + RANGE_TOL} m (vật chỉ dời ra xa được, không kéo lại gần) — chọn khoảng cách khác`,
            ),
          );
          return;
        }
        const asTrack = drawMode === 'track';
        tryInsert(asTrack ? newTrackId() : nextId(), az, list, 0, null, asTrack);
        return;
      }
      const isTrack = drawMode === 'track';
      const id = isTrack ? newTrackId() : nextId();
      const r = autoFitCuboid(pointsBuffer, ground, hit.x, hit.y, activeClass, id);
      if (overlapsEgo(r.box, 0)) {
        setStatus(t('That is the ego vehicle — it is never labelled', 'Đây là xe Ego — không gán box cho xe Ego'));
        return;
      }
      const created: Box3D = { ...r.box, source: r.fitted ? 'auto_fit' : 'manual' };
      commit([...annotations, isTrack ? { ...created, track_id: id, keyframe: true } : created]);
      if (isTrack) spanNewTrack(id);
      setSelectedId(id);
      setStatus(
        isTrack
          ? t(
              `New ${activeClass} track ${id} on frames ${newTrackSpan().a}–${newTrackSpan().b}; edit it on another frame to add a keyframe`,
              `Đã tạo track ${classLabel(activeClass)} ${id} ở frame ${newTrackSpan().a}–${newTrackSpan().b}; sửa ở frame khác để thêm keyframe`,
            )
          : r.fitted
          ? t(`New ${activeClass} fitted to ${r.points} points`, `Đã tạo ${classLabel(activeClass)} khớp với ${r.points} điểm`)
          : t(`New ${activeClass} placed with class prior size`, `Đã đặt ${classLabel(activeClass)} với kích thước chuẩn của class`),
      );
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [activeClass, annotations, bank, commit, drawMode, ground, insHeading, insRange, newTrackId, nextId, pointsBuffer, requestFocus, t, tool, trackFrom, trackTo, frameIndex, frameCount, onSetTrackRange],
  );

  const exportJson = useCallback(() => {
    const payload = {
      format: 'LiDARSynthV-cuboid-v1',
      scene_id: sceneId,
      sample_token: manifest?.metadata.sample_token,
      forward_axis: forward,
      coordinate_system:
        forward === 'x'
          ? 'Source LiDAR frame: x forward, y left, z up · metres · yaw in radians (CCW from +x)'
          : 'nuScenes LIDAR_TOP: x right, y forward, z up · metres · yaw in radians (CCW from +x)',
      weather: weather,
      objects: annotations.map((b) => {
        const s = boxToSource(b, forward);
        return {
          id: s.id,
          label: s.class,
          position: { x: s.cx, y: s.cy, z: s.cz },
          dimensions: { length: s.dx, width: s.dy, height: s.dz },
          yaw: s.yaw,
          points_inside: viewBuffer ? countPointsInBox(viewBuffer, b) : null,
          bank_id: b.bank_id ?? null,
          source: b.source ?? 'manual',
          score: b.score ?? null,
          track_id: b.track_id ?? null,
          keyframe: b.track_id ? !!b.keyframe : null,
          outside: !!b.outside,
          occluded: !!b.occluded,
          attributes: attributeValues(labelSpecs.find((x) => x.name === b.class), b.attributes),
        };
      }),
    };
    const out = frameLabelFile(exportFormat, sceneId, annotations, payload);
    const blob = new Blob([out.text], { type: out.mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = out.fileName;
    a.click();
    URL.revokeObjectURL(url);
  }, [annotations, exportFormat, forward, manifest, viewBuffer, sceneId, weather]);

  // Object Bank: store the selected cuboid's points as a private User Object (D1 + R2).
  const refreshMyObjects = useCallback(async () => {
    if (bankLoading.current) return;
    bankLoading.current = true;
    setBankBusy(true);
    setBankError(null);
    try {
      setMyObjects(await listMyObjects());
    } catch (e) {
      setBankError((e as Error).message);
      setStatus(t(`Object Bank: ${(e as Error).message}`, `Object Bank: ${(e as Error).message}`));
    } finally {
      bankLoading.current = false;
      setBankBusy(false);
    }
  }, [t]);

  useEffect(() => {
    if (panelTab === 'bank' && myObjects === null && !bankBusy && !bankError) refreshMyObjects();
  }, [bankBusy, bankError, myObjects, panelTab, refreshMyObjects]);

  const deleteCustomObject = useCallback(
    async (o: ObjectBankObject) => {
      if (!window.confirm(t(`Delete "${o.name}" from your Object Bank? This cannot be undone.`, `Xoá "${o.name}" khỏi Object Bank của bạn? Không thể hoàn tác.`)))
        return;
      try {
        await deleteMyObject(o.id);
        setMyObjects((list) => (list ?? []).filter((x) => x.id !== o.id));
        reloadObjectBank().then(setBank);
        setStatus(t(`Deleted ${o.name}`, `Đã xoá ${o.name}`));
      } catch (e) {
        setStatus(t(`Object Bank: ${(e as Error).message}`, `Object Bank: ${(e as Error).message}`));
      }
    },
    [t],
  );

  const saveSelectedToBank = useCallback(async () => {
    if (!selected || !pointsBuffer || savingToBank) return;
    setSavingToBank(true);
    try {
      const obj = await saveToObjectBank(pointsBuffer, selected, forward, `${selected.class} ${sceneId}/${selected.id}`);
      setMyObjects((list) => (list ? [obj, ...list] : list));
      reloadObjectBank().then(setBank);
      setStatus(t(`Saved to Object Bank: ${obj.point_count} points`, `Đã lưu vào Object Bank: ${obj.point_count} điểm`));
    } catch (e) {
      setStatus(t(`Object Bank: ${(e as Error).message}`, `Object Bank: ${(e as Error).message}`));
    } finally {
      setSavingToBank(false);
    }
  }, [forward, pointsBuffer, savingToBank, sceneId, selected, t]);

  /**
   * Physical conflicts of a cuboid that carries bank points: it shows the sensor another side than its scan
   * (heading), overlaps another cuboid or the ego, floats or sinks (ground), sits closer than its scan was made
   * (a scan cannot gain rings, so it is sparser than a real one), or stands where the scene already has returns.
   */
  const conflictsOf = useCallback(
    (box: Box3D, list: Box3D[] = annotations): InsertConflict[] => {
      const out: InsertConflict[] = [];
      const o = box.bank_id ? bank?.byId.get(box.bank_id) : undefined;
      if (o) {
        const err = viewError(o, !!box.mirror, box);
        if (err > RETEMPLATE_DEG) out.push({ kind: 'heading', value: `${Math.round(err)}°` });
        if (o.orig_range > Math.hypot(box.cx, box.cy) + RANGE_TOL) out.push({ kind: 'closer', value: `${o.orig_range} m` });
      }
      const hit = list.find((a) => a.id !== box.id && bevOverlap(a, box, 0));
      if (hit) out.push({ kind: 'overlap', value: hit.id });
      else if (overlapsEgo(box, 0)) out.push({ kind: 'overlap', value: 'ego' });
      if (ground) {
        // wheels on the road: the object's lowest real return, else the box bottom
        const pts = box.bank_id ? bankPointsWorld(box) : null;
        const zs: number[] = [];
        if (pts) for (let k = 2; k < pts.length; k += STRIDE) zs.push(pts[k]);
        const low = zs.length >= 5 ? lowReturn(zs) : box.cz - box.dz / 2;
        const gap = low - ground.at(box.cx, box.cy);
        if (Math.abs(gap) > GROUND_TOL) out.push({ kind: 'ground', value: `${gap > 0 ? '+' : ''}${gap.toFixed(2)} m` });
      }
      if (pointsBuffer && o) {
        const chk = checkPlacement(pointsBuffer, box, (x, y) => ground?.at(x, y) ?? 0);
        if (chk.occupied > 6) out.push({ kind: 'occupied', value: `${chk.occupied}` });
      }
      return out;
    },
    [annotations, bank, ground, pointsBuffer],
  );
  const conflictText = useCallback(
    (list: InsertConflict[]) =>
      list
        .map((c) =>
          c.kind === 'heading'
            ? t(`heading off by ${c.value}`, `lệch hướng ${c.value}`)
            : c.kind === 'overlap'
              ? t(`overlaps ${c.value}`, `đè lên ${c.value}`)
              : c.kind === 'ground'
                ? t(`${c.value} off the ground`, `cách mặt đất ${c.value}`)
                : c.kind === 'closer'
                  ? t(`closer than its scan (${c.value}): sparse`, `gần hơn lúc quét (${c.value}): thưa điểm`)
                  : t(`${c.value} scene points inside`, `trùng ${c.value} điểm của cảnh`),
        )
        .join(' · '),
    [t],
  );
  const conflictMap = useMemo(() => {
    const m = new Map<string, InsertConflict[]>();
    annotations.forEach((b) => {
      if (!b.bank_id) return;
      const c = conflictsOf(b);
      if (c.length) m.set(b.id, c);
    });
    return m;
  }, [annotations, conflictsOf]);

  /** Ctrl+C: copy the selected cuboid with its points. A hand-made cuboid is saved to the Object Bank first. */
  const [copying, setCopying] = useState(false);
  const copySelected = useCallback(async () => {
    if (!selected || !ground || copying) return;
    // how far the object's lowest return sits above the road here (its wheels), not the box bottom
    const src = viewBuffer ?? pointsBuffer;
    const zs: number[] = [];
    if (src)
      for (let i = 0; i < src.length; i += STRIDE)
        // the object's own returns only (scene 0, inserted 2): not rain backscatter or tyre spray
        if ((src[i + 4] === 0 || src[i + 4] === 2) && boxContains(selected, src[i], src[i + 1], src[i + 2])) zs.push(src[i + 2]);
    const low = zs.length >= 5 ? lowReturn(zs) : selected.cz - selected.dz / 2;
    const above = low - ground.at(selected.cx, selected.cy);
    const lift = selected.cz - low;
    if (selected.bank_id) {
      cuboidClip = { box: selected, above, lift, frame: sceneId };
      setStatus(t(`Copied ${selected.id} with its real points — Ctrl+V on any frame`, `Đã copy ${selected.id} kèm điểm thật — Ctrl+V ở frame bất kỳ`));
      return;
    }
    if (!pointsBuffer || countPointsInBox(viewBuffer ?? pointsBuffer, selected) === 0) {
      setStatus(t('This cuboid holds no points to copy', 'Cuboid này không có điểm nào để copy'));
      return;
    }
    const known = copiedToBank.get(copyKey(sceneId, selected));
    if (known && bank?.byId.has(known)) {
      cuboidClip = { box: { ...selected, bank_id: known, mirror: undefined }, above, lift, frame: sceneId };
      setStatus(t(`Copied ${selected.id} (already in your bank) — Ctrl+V on any frame`, `Đã copy ${selected.id} (đã có trong bank) — Ctrl+V ở frame bất kỳ`));
      return;
    }
    setCopying(true);
    setStatus(t('Saving the cuboid and its points to the Object Bank…', 'Đang lưu cuboid và điểm vào Object Bank…'));
    try {
      const obj = await saveToObjectBank(pointsBuffer, selected, forward, `${selected.class} ${sceneId}/${selected.id}`);
      setMyObjects((list) => (list ? [obj, ...list] : list));
      const b = await reloadObjectBank();
      setBank(b);
      await ensureBankPoints([obj.id]);
      copiedToBank.set(copyKey(sceneId, selected), obj.id);
      cuboidClip = { box: { ...selected, bank_id: obj.id, mirror: undefined }, above, lift, frame: sceneId };
      setStatus(
        t(
          `Copied ${selected.id}: ${obj.point_count} points saved to your bank — Ctrl+V on any frame`,
          `Đã copy ${selected.id}: ${obj.point_count} điểm lưu vào bank của bạn — Ctrl+V ở frame bất kỳ`,
        ),
      );
    } catch (e) {
      setStatus(t(`Copy failed: ${(e as Error).message}`, `Copy lỗi: ${(e as Error).message}`));
    } finally {
      setCopying(false);
    }
  }, [bank, copying, forward, ground, pointsBuffer, sceneId, selected, t, viewBuffer]);

  /**
   * Ctrl+V: the copied cuboid and its points on this frame, at the same place relative to the sensor and the same
   * height above this frame's ground. Its points are re-sampled onto the beams at the new range and go through
   * this frame's occlusion and weather; conflicts are flagged, not silently fixed.
   */
  const pasteClip = useCallback(() => {
    const clip = cuboidClip;
    if (!clip || !ground) {
      setStatus(t('Nothing copied yet: select a cuboid and press Ctrl+C', 'Chưa copy gì: chọn một cuboid rồi bấm Ctrl+C'));
      return;
    }
    let { cx, cy } = clip.box;
    if (clip.frame === sceneId) {
      const [wx, wy] = localDeltaToWorld(clip.box.yaw, 0, clip.box.dy + 0.4);
      cx += wx;
      cy += wy;
    }
    const id = nextId();
    const box: Box3D = {
      ...clip.box,
      id,
      cx: Number(cx.toFixed(3)),
      cy: Number(cy.toFixed(3)),
      cz: Number((ground.at(cx, cy) + clip.above + clip.lift).toFixed(3)),
      source: 'inserted',
      track_id: undefined,
      keyframe: undefined,
      score: undefined,
    };
    ensureBankPoints([box.bank_id]);
    commit([...annotations, box]);
    setSelectedId(id);
    const c = conflictsOf(box, annotations);
    setStatus(
      c.length
        ? t(`Pasted ${id} — check: ${conflictText(c)}`, `Đã dán ${id} — cần kiểm tra: ${conflictText(c)}`)
        : t(`Pasted ${id} with its points, re-sampled to ${Math.hypot(cx, cy).toFixed(1)} m`, `Đã dán ${id} kèm điểm, lấy mẫu lại ở ${Math.hypot(cx, cy).toFixed(1)} m`),
    );
  }, [annotations, commit, conflictText, conflictsOf, ground, nextId, sceneId, t]);

  // Keyboard shortcuts (CVAT-like)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
      const ctrl = e.ctrlKey || e.metaKey;
      const step = e.shiftKey ? 0.5 : 0.1;
      const rot = ((e.shiftKey ? 10 : 2) * Math.PI) / 180;
      const k = e.key;
      if (k === '\\' && !ctrl && !e.altKey) {
        e.preventDefault();
        setSidebarCollapsed((v) => !v);
        return;
      }
      if (ctrl && (k === 'z' || k === 'Z')) {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
      } else if (ctrl && (k === 'y' || k === 'Y')) {
        e.preventDefault();
        redo();
      } else if (ctrl && (k === 'd' || k === 'D')) {
        e.preventDefault();
        duplicateSelected();
      } else if (ctrl && (k === 'c' || k === 'C') && selected && !window.getSelection()?.toString()) {
        e.preventDefault();
        copySelected();
      } else if (ctrl && (k === 'v' || k === 'V')) {
        e.preventDefault();
        pasteClip();
      } else if (ctrl) {
        return;
      } else if ((k === 'b' || k === 'B') && selected?.bank_id && bank) {
        const cyc = insCycle.current;
        const az = Math.atan2(selected.cy, selected.cx);
        const list =
          cyc && cyc.boxId === selected.id
            ? cyc.list
            : candidates(bank, selected.class, Math.hypot(selected.cx, selected.cy), selected.yaw, az);
        const idx = cyc && cyc.boxId === selected.id ? cyc.idx : list.findIndex((c) => c.o.id === selected.bank_id && !!c.mirror === !!selected.mirror);
        tryInsert(selected.id, cyc && cyc.boxId === selected.id ? cyc.az : az, list, idx + 1, selected.id);
      } else if (k === 'i' || k === 'I') setTool('insert');
      else if (k === 'n' || k === 'N') setTool('draw');
      else if (k === 'v' || k === 'V') setTool('select');
      else if (k === 't' || k === 'T') {
        setTool('draw');
        setDrawMode((m) => (m === 'shape' ? 'track' : 'shape'));
      }
      else if (k === 'Escape') {
        if (maxView) {
          setMaxView(null);
        } else {
          setSelectedId(null);
          setTool('select');
        }
      } else if (k === 'Delete' || k === 'Backspace') deleteSelected();
      else if (!e.altKey && (k === 'a' || k === 'A')) autoFitSelected();
      else if (k === 'g' || k === 'G') snapSelected();
      else if (k === 'r' || k === 'R') flipHeading();
      else if (k === 'h' || k === 'H') {
        if (selectedId)
          setHidden((s) => {
            const n = new Set(s);
            if (n.has(selectedId)) n.delete(selectedId);
            else n.add(selectedId);
            return n;
          });
      } else if (k >= '1' && k <= '9' && labelClasses[Number(k) - 1]) setClass(labelClasses[Number(k) - 1]);
      // e.code, not e.key: Shift turns ',' / '.' into '<' / '>' on most layouts
      else if (e.code === 'Comma') nudge(0, 0, 0, rot);
      else if (e.code === 'Period') nudge(0, 0, 0, -rot);
      else if (k === 'o' || k === 'O') toggleAttr('outside');
      else if (k === 'q' || k === 'Q') toggleAttr('occluded');
      else if (k === 'ArrowUp') nudge(step, 0, 0, 0);
      else if (k === 'ArrowDown') nudge(-step, 0, 0, 0);
      else if (k === 'ArrowLeft') nudge(0, step, 0, 0);
      else if (k === 'ArrowRight') nudge(0, -step, 0, 0);
      else if (k === 'PageUp') nudge(0, 0, step / 2, 0);
      else if (k === 'PageDown') nudge(0, 0, -step / 2, 0);
      else if (k === 'Tab') {
        if (!annotations.length) return;
        const i = annotations.findIndex((b) => b.id === selectedId);
        const j = e.shiftKey ? (i - 1 + annotations.length) % annotations.length : (i + 1) % annotations.length;
        setSelectedId(annotations[j].id);
      } else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [annotations, autoFitSelected, bank, copySelected, deleteSelected, duplicateSelected, pasteClip, flipHeading, ground, labelClasses, maxView, nudge, redo, selected, selectedId, setClass, snapSelected, toggleAttr, undo, updateBox]);

  const pointCounts = useMemo(() => {
    const m = new Map<string, number>();
    if (viewBuffer) annotations.forEach((b) => m.set(b.id, countPointsInBox(viewBuffer, b)));
    return m;
  }, [annotations, viewBuffer]);

  const evalVsGt = useMemo(() => {
    if (!manifest || !annotations.length || !manifest.gt_boxes.length) return null;
    const m = matchDetections(annotations, manifest.gt_boxes);
    const p = m.tp.length / Math.max(1, annotations.length);
    const r = m.tp.length / Math.max(1, manifest.gt_boxes.length);
    return { tp: m.tp.length, fp: m.fp.length, fn: m.fn.length, p, r };
  }, [annotations, manifest]);

  useEffect(() => {
    if (selectedId && panelTab === 'objects') {
      objectRows.current.get(selectedId)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }, [selectedId, panelTab]);

  const projViews: [ProjectionAxis, string][] = [
    ['top', t('Top (BEV)', 'Nhìn từ trên (BEV)')],
    ['side', t('Side', 'Nhìn ngang')],
    ['front', t('Front', 'Nhìn trước')],
  ];
  const projLabels = {
    zoomIn: t('Zoom in', 'Phóng to'),
    zoomOut: t('Zoom out', 'Thu nhỏ'),
    fit: t('Fit to object (double-click)', 'Vừa khung object (double-click)'),
    whole: t('Show the whole map', 'Xem toàn bộ map'),
    maximize: t('Enlarge this view', 'Phóng to khung này'),
    restore: t('Restore (Esc)', 'Thu nhỏ lại (Esc)'),
    help: t(
      'Wheel: zoom at cursor · drag empty space / middle button: pan · double-click: fit · Esc: restore',
      'Lăn chuột: zoom tại con trỏ · kéo nền / nút giữa: di chuyển · double-click: vừa khung · Esc: thu nhỏ',
    ),
  };

  // CVAT-style left tool rail: large icon buttons, names and shortcuts in the tooltip.
  const railBtn = (active = false) =>
    `w-10 h-10 rounded-md flex items-center justify-center border cursor-pointer transition-colors disabled:opacity-35 disabled:cursor-not-allowed focus-visible:outline focus-visible:outline-2 focus-visible:outline-acc ${
      active ? 'bg-acc/20 border-acc text-acc' : 'bg-transparent border-transparent text-st-muted hover:text-st-text hover:bg-st-control'
    }`;
  const actBtn =
    'h-8 px-2.5 rounded-md text-xs flex items-center gap-1.5 border border-st-border bg-st-control text-st-text hover:bg-st-hover disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer';
  const railSep = <span className="w-7 h-px bg-st-border my-1" />;
  const ctlBtn =
    'h-8 px-3 rounded-md text-[13px] flex items-center gap-2 border border-st-border bg-st-control text-st-text hover:bg-st-hover disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer';

  return (
    <div className="flex-1 flex flex-col min-h-0 bg-st-panel">
      {/* Context bar: only what the current tool needs */}
      <div className="h-12 shrink-0 px-3 border-b border-st-border flex items-center gap-3">
        <div className="flex items-center rounded-md border border-st-border overflow-hidden" title="T">
          {(
            [
              ['shape', 'Shape', t('Cuboid on this frame only', 'Cuboid chỉ ở frame này')],
              ['track', 'Track', t('Cuboid that follows the object over several frames', 'Cuboid theo object qua nhiều frame')],
            ] as const
          ).map(([id, label, tip]) => (
            <button
              key={id}
              onClick={() => {
                setDrawMode(id);
                if (tool === 'select') setTool('draw');
              }}
              title={`${tip} (T)`}
              className={`h-8 px-4 text-[13px] cursor-pointer ${
                drawMode === id ? 'bg-acc/20 text-acc font-semibold' : 'bg-st-control text-st-muted hover:text-st-text'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
        {drawMode === 'track' && frameCount > 1 && (
          <label
            className="flex items-center gap-2 text-[13px] text-st-muted"
            title={t(
              'Frames the next track runs over (draw or insert in Track mode). It always includes the frame you are on.',
              'Các frame mà track tiếp theo chạy qua (vẽ hoặc chèn ở chế độ Track). Luôn gồm frame đang mở.',
            )}
          >
            {t('Frames', 'Frame')}
            <input
              type="number"
              min={1}
              max={frameCount}
              value={newTrackSpan().a}
              onChange={(e) => setTrackFrom(Math.max(1, Math.min(frameCount, Math.round(Number(e.target.value)) || 1)))}
              className="w-14 h-8 bg-st-sunken border border-st-border rounded-md text-st-text px-2"
              aria-label={t('Track start frame', 'Frame bắt đầu của track')}
            />
            –
            <input
              type="number"
              min={1}
              max={frameCount}
              value={newTrackSpan().b}
              onChange={(e) => setTrackTo(Math.max(1, Math.min(frameCount, Math.round(Number(e.target.value)) || 1)))}
              className="w-14 h-8 bg-st-sunken border border-st-border rounded-md text-st-text px-2"
              aria-label={t('Track end frame', 'Frame kết thúc của track')}
            />
          </label>
        )}
        {!!manifest?.gt_boxes.length && (
          <button className={ctlBtn} onClick={() => importBoxes('gt')} title={t('Load the ground-truth boxes', 'Nạp box ground-truth')}>
            <Import className="w-4 h-4" /> GT
          </button>
        )}
        {!!manifest?.pred_e5.length && (
          <button className={ctlBtn} onClick={() => importBoxes('e5')}>
            <Import className="w-4 h-4" /> E5_v2
          </button>
        )}
        <div className="flex-1" />
        <label
          className="flex items-center gap-2 text-[13px] text-st-muted whitespace-nowrap shrink-0"
          title={t(
            'Minimum auto-label score. Higher = fewer, surer boxes; re-run Auto-label to apply.',
            'Score tối thiểu của auto-label. Cao hơn = ít box hơn nhưng chắc hơn; bấm Auto-label lại để áp dụng.',
          )}
        >
          {t('Auto-label ≥', 'Auto-label ≥')}
          <input
            type="range"
            min={0}
            max={0.5}
            step={0.05}
            value={autoThreshold}
            onChange={(e) => onAutoThreshold(Number(e.target.value))}
            className="w-24"
          />
          <span className="text-st-text w-9 tabular-nums">{autoThreshold.toFixed(2)}</span>
        </label>
        <button
          onClick={exportJson}
          disabled={!annotations.length}
          title={EXPORT_FORMATS.find((x) => x.id === exportFormat)?.label}
          className="h-8 px-4 rounded-md bg-acc-fill hover:bg-acc-fill-hi text-white font-semibold text-[13px] flex items-center gap-2 disabled:opacity-40 cursor-pointer"
        >
          <Download className="w-4 h-4" /> {t('Export', 'Xuất')} ({annotations.length})
        </button>
      </div>

      <div className="flex-1 flex min-h-0">
        {/* Tool rail */}
        <nav className="w-14 shrink-0 border-r border-st-border flex flex-col items-center gap-1 py-2" aria-label={t('Tools', 'Công cụ')}>
          <button className={railBtn(tool === 'select')} onClick={() => setTool('select')} title={t('Select (V)', 'Chọn (V)')} aria-label={t('Select', 'Chọn')}>
            <MousePointer2 className="w-5 h-5" />
          </button>
          <button className={railBtn(tool === 'draw')} onClick={() => setTool('draw')} title={t('Draw cuboid (N)', 'Vẽ cuboid (N)')} aria-label={t('Draw cuboid', 'Vẽ cuboid')}>
            <BoxSelect className="w-5 h-5" />
          </button>
          <button
            className={railBtn(tool === 'insert')}
            onClick={() => setTool('insert')}
            disabled={!bank}
            title={t(`Insert a real object (I), ${bank?.objects.length ?? 0} in the bank`, `Chèn vật thật (I), ${bank?.objects.length ?? 0} vật trong kho`)}
            aria-label={t('Insert real object', 'Chèn vật thật')}
          >
            <PackagePlus className="w-5 h-5" />
          </button>
          {railSep}
          <button className={railBtn()} onClick={runAutoLabel} disabled={!pointsBuffer} title={t('Auto-label this scene', 'Auto-label cả scene')} aria-label="Auto-label">
            <Sparkles className="w-5 h-5" />
          </button>
          <button className={railBtn()} onClick={autoFitSelected} disabled={!selected} title={t('Auto-fit the selected box (A)', 'Auto-fit box đang chọn (A)')} aria-label="Auto-fit">
            <Wand2 className="w-5 h-5" />
          </button>
          {railSep}
          <button className={railBtn()} onClick={undo} disabled={!undoRef.current.length} title={t('Undo (Ctrl+Z)', 'Hoàn tác (Ctrl+Z)')} aria-label={t('Undo', 'Hoàn tác')}>
            <Undo2 className="w-5 h-5" />
          </button>
          <button className={railBtn()} onClick={redo} disabled={!redoRef.current.length} title={t('Redo (Ctrl+Y)', 'Làm lại (Ctrl+Y)')} aria-label={t('Redo', 'Làm lại')}>
            <Redo2 className="w-5 h-5" />
          </button>
          <div className="flex-1" />
          <button className={railBtn(showKeys)} onClick={() => setShowKeys((v) => !v)} title={t('Keyboard shortcuts', 'Phím tắt')} aria-label={t('Keyboard shortcuts', 'Phím tắt')}>
            <Keyboard className="w-5 h-5" />
          </button>
          <button className={railBtn()} onClick={clearAll} disabled={!annotations.length} title={t('Delete all cuboids on this frame', 'Xoá mọi cuboid ở frame này')} aria-label={t('Delete all', 'Xoá tất cả')}>
            <Eraser className="w-5 h-5 text-red-400" />
          </button>
        </nav>

        {/* Viewport + projections */}
        <div ref={columnRef} className="flex-1 flex flex-col min-w-0">
          <div className="flex-1 relative z-10 min-h-0 bg-black st-dark">
            <LidarViewport
              showEgoPoints
              pointsBuffer={pointsBuffer}
              gtBoxes={manifest?.gt_boxes ?? []}
              predE0={[]}
              predE5={[]}
              extraBoxes={insertedBoxes}
              sprayBoxes={sprayBoxes}
              rangeRing={tool === 'insert' ? insRange : null}
              colorMode={colorMode}
              appearance={appearance}
              detectorView="annotate"
              cameraPreset={cameraPreset === 'orbit' || cameraPreset === 'flythrough' ? 'ego3d' : cameraPreset}
              pointSize={pointSize}
              weather={weather}
              annotations={annotations}
              selectedId={selectedId}
              hiddenIds={hidden}
              onPick={handlePick}
              focus={focus}
              cursor={tool === 'select' ? 'grab' : 'crosshair'}
            />
            {tool === 'insert' && bank && (
              <div className="absolute top-2 left-2 z-10 w-[300px] bg-st-control/95 backdrop-blur-md border border-st-border rounded-sm p-2.5 text-[11px] text-st-text space-y-2">
                <div className="flex items-center justify-between">
                  <span className="font-semibold">{t('Insert a real object', 'Chèn vật thật')}</span>
                  <span className="text-st-muted">{t(`${bank.objects.length} in bank`, `kho ${bank.objects.length} vật`)}</span>
                </div>
                <div className="grid grid-cols-3 gap-1">
                  {bankClasses.map((c) => (
                    <button
                      key={c}
                      onClick={() => setActiveClass(c)}
                      title={c === 'cargo_motorbike' || c === 'cargo_tricycle' ? t('Composite: a real scanned motorbike + a ray-cast cargo volume', 'Ghép: xe máy quét thật + khối hàng dựng bằng tia laser') : undefined}
                      className={`py-1 rounded-sm border cursor-pointer truncate ${
                        activeClass === c ? 'bg-acc/15 border-acc text-acc' : 'bg-st-panel border-st-border text-st-muted hover:text-st-text'
                      }`}
                    >
                      {classLabel(c)}
                    </button>
                  ))}
                </div>
                <label className="block space-y-1">
                  <span className="flex justify-between">
                    <span>{t('Distance', 'Khoảng cách')}</span>
                    <span>
                      {insRange} m ·{' '}
                      <span className={rangePool(bank, activeClass, insRange).length ? 'text-ok' : 'text-warn'}>
                        {t(
                          `${rangePool(bank, activeClass, insRange).length} scanned at ±${RANGE_TOL} m`,
                          `${rangePool(bank, activeClass, insRange).length} vật quét ở ±${RANGE_TOL} m`,
                        )}
                      </span>
                    </span>
                  </span>
                  <input
                    type="range"
                    min={3}
                    max={45}
                    step={0.5}
                    value={insRange}
                    onChange={(e) => setInsRange(Number(e.target.value))}
                    className="w-full accent-acc"
                  />
                </label>
                <div className="space-y-1">
                  <span className="flex justify-between">
                    <span>{t('Heading', 'Hướng')}</span>
                    <span className="flex items-center gap-1">
                      <input
                        type="number"
                        min={-180}
                        max={180}
                        value={insHeading}
                        onChange={(e) => setInsHeading(Math.max(-180, Math.min(180, Number(e.target.value) || 0)))}
                        className="w-14 px-1 py-0.5 rounded-sm bg-st-panel border border-st-border text-right"
                      />
                      °
                    </span>
                  </span>
                  <div className="grid grid-cols-4 gap-1">
                    {(
                      [
                        [0, t('Same way', 'Cùng chiều')],
                        [180, t('Oncoming', 'Ngược chiều')],
                        [90, t('Crossing ←', 'Cắt ngang ←')],
                        [-90, t('Crossing →', 'Cắt ngang →')],
                      ] as [number, string][]
                    ).map(([deg, label]) => (
                      <button
                        key={deg}
                        onClick={() => setInsHeading(deg)}
                        className={`py-1 rounded-sm border cursor-pointer ${
                          insHeading === deg ? 'bg-acc/15 border-acc text-acc' : 'bg-st-panel border-st-border text-st-muted hover:text-st-text'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
                <p className="text-st-muted leading-snug">
                  {t(
                    'Double-click the road in the direction you want. The bank object scanned at this distance and view angle is rotated about the sensor onto the ring: no point is moved off its laser beam. B swaps for the next candidate.',
                    'Double-click lên mặt đường theo hướng muốn đặt. Vật trong kho được quét ở đúng khoảng cách và góc nhìn này sẽ được xoay quanh cảm biến tới vòng tròn: không điểm nào rời khỏi tia laser của nó. B: ứng viên kế tiếp.',
                  )}
                </p>
              </div>
            )}
            <div className={`absolute top-2 left-2 z-10 bg-st-control/92 backdrop-blur-md border border-st-border rounded-sm px-2.5 py-1.5 text-[11px] font-mono-tech text-st-text pointer-events-none max-w-md ${tool === 'draw' ? '' : 'hidden'}`}>
              {tool === 'insert'
                ? ''
                : tool === 'draw'
                ? `${drawMode === 'track' ? '[Track] ' : '[Shape] '}${t(
                    `Double-click an object (or empty road) to place a ${activeClass} cuboid — it auto-fits to the nearest point cluster.`,
                    `Double-click vào object (hoặc mặt đường trống) để đặt cuboid ${classLabel(activeClass)} — box tự khớp với cụm điểm gần nhất.`,
                  )}`
                : t('Click a cuboid to select it. Drag to orbit, scroll to zoom.', 'Click vào cuboid để chọn. Kéo để xoay, cuộn để zoom.')}
            </div>
            {status && (
              <div className="absolute bottom-2 left-2 z-10 bg-black/80 border border-ok/40 rounded-sm px-2.5 py-1 text-[11px] font-mono-tech text-ok pointer-events-none">
                {status}
              </div>
            )}
            {showKeys && (
              <div className="absolute top-12 left-2 z-30 bg-st-panel/95 border border-st-border rounded-sm p-3 text-[11px] font-mono-tech text-st-text2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
                {[
                  ['N / V', t('Draw / Select tool', 'Công cụ vẽ / chọn')],
                  ['I', t('Insert a real object', 'Chèn vật thật')],
                  ['B', t('Swap inserted object for another real one', 'Đổi vật đã chèn sang vật thật khác')],
                  ['T', t('Draw mode Shape / Track', 'Chế độ vẽ Shape / Track')],
                  ['1–5', t('Set class', 'Đổi class')],
                  ['A', 'Auto-fit'],
                  ['Space', t('Auto-play frames on / off', 'Bật / tắt tự chuyển frame')],
                  ['D / F', t('Previous / next frame', 'Frame trước / frame sau')],
                  ['G', t('Snap to ground', 'Đặt sát mặt đất')],
                  ['↑ ↓ ← →', t('Move 0.1 m (Shift 0.5 m)', 'Di chuyển 0.1 m (Shift 0.5 m)')],
                  ['PgUp / PgDn', t('Move up / down', 'Lên / xuống')],
                  [', / .', t('Rotate yaw 2° (Shift 10°)', 'Xoay yaw 2° (Shift 10°)')],
                  ['O', t('Attribute: outside on / off', 'Thuộc tính: outside bật / tắt')],
                  ['Q', t('Attribute: occluded on / off', 'Thuộc tính: bị che bật / tắt')],
                  ['R', t('Flip heading 180°', 'Đảo hướng 180°')],
                  ['Tab', t('Next object', 'Object tiếp theo')],
                  ['H', t('Hide / show', 'Ẩn / hiện')],
                  ['Del', t('Delete', 'Xoá')],
                  ['Ctrl+D', t('Duplicate', 'Nhân bản')],
                  ['Ctrl+Z / Y', 'Undo / Redo'],
                  ['Esc', t('Deselect / restore view', 'Bỏ chọn / thu nhỏ khung chiếu')],
                  [t('Wheel · drag', 'Lăn · kéo'), t('Zoom · pan in Top/Side/Front', 'Zoom · di chuyển trong khung Top/Side/Front')],
                ].map(([k, d]) => (
                  <React.Fragment key={k}>
                    <span className="text-acc">{k}</span>
                    <span>{d}</span>
                  </React.Fragment>
                ))}
              </div>
            )}
            {maxView && (
              <div className="absolute inset-0 z-20 p-1 bg-st-panel">
                <ProjectionView
                  axis={maxView}
                  title={projViews.find(([a]) => a === maxView)![1]}
                  hint={t('Select a cuboid to edit it here', 'Chọn một cuboid để chỉnh tại đây')}
                  pointsBuffer={viewBuffer}
                  box={selected}
                  locked={selected ? locked.has(selected.id) : false}
                  onChange={updateBox}
                  maximized
                  onToggleMaximize={() => setMaxView(null)}
                  labels={projLabels}
                />
              </div>
            )}
          </div>
          {/* Drag handle to resize the projection strip */}
          <div
            onPointerDown={startStripResize}
            onDoubleClick={() => setStripH(STRIP_DEFAULT_H)}
            className="h-1.5 shrink-0 bg-st-panel border-t border-st-border cursor-row-resize hover:bg-acc/40 transition-colors"
            title={t('Drag to resize · double-click to reset', 'Kéo để đổi chiều cao · double-click để về mặc định')}
          />
          <div className="shrink-0 isolate flex gap-1 p-1 bg-st-panel" style={{ height: stripH }}>
            {projViews.map(([axis, title]) =>
              maxView === axis ? (
                <div
                  key={axis}
                  className="flex-1 min-w-0 border border-dashed border-acc/40 rounded-sm flex items-center justify-center text-[11px] font-mono-tech text-acc/80 text-center px-2 cursor-pointer"
                  onClick={() => setMaxView(null)}
                >
                  {title} · {t('enlarged above — click or Esc to restore', 'đang phóng to phía trên — click hoặc Esc để thu nhỏ')}
                </div>
              ) : (
                <ProjectionView
                  key={axis}
                  axis={axis}
                  title={title}
                  hint={t('Select a cuboid to edit it here', 'Chọn một cuboid để chỉnh tại đây')}
                  pointsBuffer={viewBuffer}
                  box={selected}
                  locked={selected ? locked.has(selected.id) : false}
                  onChange={updateBox}
                  onToggleMaximize={() => setMaxView(axis)}
                  labels={projLabels}
                />
              ),
            )}
          </div>
        </div>

        {/* Right objects / attributes panel */}
        <aside className={`relative ${sidebarCollapsed ? 'w-10' : 'w-80'} shrink-0 border-l border-st-border flex flex-col min-h-0`}>
          <div className="absolute right-1 top-1.5 z-20">
            <button type="button" onClick={() => setSidebarCollapsed((v) => !v)}
              aria-expanded={!sidebarCollapsed} aria-controls="annotation-sidebar-content"
              aria-label={t('Toggle sidebar', 'Thu / mở sidebar')}
              title={t('Collapse / expand sidebar (\\)', 'Thu / mở sidebar (\\)')}
              className="w-8 h-8 flex items-center justify-center rounded-sm text-st-muted hover:text-st-text hover:bg-st-hover cursor-pointer focus-visible:outline focus-visible:outline-1 focus-visible:outline-acc">
              {sidebarCollapsed ? <PanelRightOpen className="w-4 h-4" /> : <PanelRightClose className="w-4 h-4" />}
            </button>
          </div>
          <div id="annotation-sidebar-content" className={`${sidebarCollapsed ? 'hidden' : 'flex'} flex-col flex-1 min-h-0`}>
          <div className="h-11 shrink-0 pr-10 border-b border-st-border grid grid-cols-3 text-[13px]">
            {(
              [
                ['objects', `${t('Objects', 'Object')} (${annotations.length})`],
                ['labels', `${t('Labels', 'Label')} (${labelClasses.length})`],
                ['bank', 'Bank'],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                onClick={() => setPanelTab(id)}
                className={`flex items-center justify-center border-b-2 cursor-pointer ${
                  panelTab === id ? 'border-acc text-st-text bg-st-sunken' : 'border-transparent text-st-muted hover:text-st-text'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {panelTab === 'bank' && (
            <div className="flex-1 min-h-0 overflow-y-auto text-[11px]">
              {/* Default bank: the 1500 real nuScenes objects, read-only */}
              <div className="px-2.5 py-2 border-b border-st-border space-y-1.5">
                <div className="flex items-center justify-between font-mono-tech">
                  <span className="text-st-text flex items-center gap-1.5">
                    <Lock className="w-3 h-3 text-st-faint" /> {t('Default bank', 'Bank mặc định')} ({bank ? bank.objects.filter((o) => o.owner === 'system').length : '…'})
                  </span>
                  <span className="text-st-faint">{t('read-only', 'không xoá được')}</span>
                </div>
                {bank && (
                  <div className="flex flex-wrap gap-1">
                    {Object.entries(
                      bank.objects
                        .filter((o) => o.owner === 'system')
                        .reduce<Record<string, number>>((m, o) => ((m[o.class] = (m[o.class] ?? 0) + 1), m), {}),
                    ).map(([c, n]) => (
                      <span key={c} className="px-1.5 py-0.5 rounded-xs bg-st-sunken border border-st-border font-mono-tech text-st-muted flex items-center gap-1">
                        <span className="w-2 h-2 rounded-xs" style={{ background: classColor(c) }} />
                        {classLabel(c)} {n}
                      </span>
                    ))}
                  </div>
                )}
              </div>

              {/* The user's custom objects */}
              <div className="px-2.5 py-2 border-b border-st-border space-y-1.5">
                <div className="flex items-center justify-between font-mono-tech">
                  <span className="text-st-text">
                    {t('Your objects', 'Object của bạn')} ({myObjects?.length ?? '…'})
                  </span>
                  <button className="text-st-muted hover:text-st-text cursor-pointer disabled:opacity-40" onClick={refreshMyObjects} disabled={bankBusy}>
                    {bankBusy ? t('Loading…', 'Đang tải…') : t('Refresh', 'Tải lại')}
                  </button>
                </div>
                <button
                  className={`${actBtn} w-full`}
                  onClick={saveSelectedToBank}
                  disabled={!selected || !pointsBuffer || savingToBank || (selected ? (pointCounts.get(selected.id) ?? 0) === 0 : true)}
                >
                  <Archive className="w-3 h-3" />{' '}
                  {savingToBank
                    ? t('Saving…', 'Đang lưu…')
                    : selected
                      ? t(`Add selected cuboid (${selected.id})`, `Thêm cuboid đang chọn (${selected.id})`)
                      : t('Select a cuboid to add it', 'Chọn một cuboid để thêm')}
                </button>
              </div>
              {bankError && (
                <div role="alert" className="p-3 text-red-400 leading-relaxed">
                  {t('Could not load your objects', 'Không tải được object của bạn')}: {bankError}.{' '}
                  {t('Use Refresh to try again.', 'Bấm Tải lại để thử lại.')}
                </div>
              )}
              {myObjects?.length === 0 && !bankError && (
                <div className="p-3 text-st-faint leading-relaxed">
                  {t(
                    'No custom objects yet. Select a labelled cuboid and add it: its points are stored privately in your bank.',
                    'Chưa có object custom. Chọn một cuboid đã gán rồi bấm thêm: điểm trong cuboid được lưu riêng trong bank của bạn.',
                  )}
                </div>
              )}
              {myObjects?.map((o) => (
                <div key={o.id} className="px-2.5 py-1.5 border-b border-st-border/60 flex items-center gap-2 font-mono-tech">
                  <span className="w-2 h-2 rounded-xs shrink-0" style={{ background: classColor(o.class_name) }} />
                  <div className="flex-1 min-w-0">
                    <div className="text-st-text truncate" title={o.name}>
                      {o.name}
                    </div>
                    <div className="text-st-faint truncate">
                      {classLabel(o.class_name)} · {o.point_count} pts · {o.length.toFixed(1)}×{o.width.toFixed(1)}×{o.height.toFixed(1)} m
                    </div>
                  </div>
                  <button
                    className="text-st-faint hover:text-red-400 cursor-pointer"
                    onClick={() => deleteCustomObject(o)}
                    title={t('Delete from your bank', 'Xoá khỏi bank của bạn')}
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>
          )}

          {panelTab === 'labels' && (
            <div className="flex-1 min-h-0 overflow-y-auto">
              <div className="px-4 py-3 text-xs text-st-faint leading-relaxed">
                {t(
                  `Pick the label for new cuboids. With a cuboid selected, it also changes that cuboid. Keys 1–${Math.min(9, labelClasses.length)}. Edit the list in Dataset > Label classes.`,
                  `Chọn label cho cuboid mới. Nếu đang chọn một cuboid thì label của cuboid đó cũng đổi theo. Phím 1–${Math.min(9, labelClasses.length)}. Sửa danh sách ở Dataset > Loại label.`,
                )}
              </div>
              {labelClasses.map((c, i) => {
                const active = activeClass === c;
                const count = annotations.filter((b) => b.class === c).length;
                return (
                  <button
                    key={c}
                    onClick={() => setClass(c)}
                    className={`relative w-full h-12 pl-5 pr-3 border-b border-st-border/60 flex items-center gap-3 text-left cursor-pointer ${
                      active ? 'bg-st-control text-st-text' : 'text-st-text2 hover:bg-st-sunken hover:text-st-text'
                    }`}
                  >
                    <span className="absolute left-0 top-0 bottom-0 w-1.5" style={{ background: classColor(c) }} />
                    <span className={`flex-1 truncate uppercase text-[14px] tracking-wide ${active ? 'font-semibold' : 'font-medium'}`}>{classLabel(c)}</span>
                    <span className="text-[13px] text-st-muted tabular-nums">{count}</span>
                    {i < 9 && (
                      <span className="w-6 h-6 flex items-center justify-center text-xs rounded-sm bg-st-control border border-st-border text-st-muted">{i + 1}</span>
                    )}
                  </button>
                );
              })}
            </div>
          )}

          {panelTab === 'objects' && (
          <div className="flex-1 min-h-0 overflow-y-auto">
            {annotations.length === 0 && (
              <div className="p-4 text-[13px] text-st-faint leading-relaxed">
                {t(
                  'No cuboids yet. Use Draw cuboid (N), Auto-label scene, or import GT / E5_v2 as pre-annotations.',
                  'Chưa có cuboid. Dùng Vẽ cuboid (N), Auto-label cả scene, hoặc nhập GT / E5_v2 làm pre-annotation.',
                )}
              </div>
            )}
            {annotations.map((b, idx) => {
              const isSel = b.id === selectedId;
              const isHidden = hidden.has(b.id);
              const isLocked = locked.has(b.id);
              const toggle = (set: React.Dispatch<React.SetStateAction<Set<string>>>) => (e: React.MouseEvent) => {
                e.stopPropagation();
                set((s) => {
                  const n = new Set(s);
                  if (n.has(b.id)) n.delete(b.id);
                  else n.add(b.id);
                  return n;
                });
              };
              const stop = (e: React.SyntheticEvent) => e.stopPropagation();
              /** Size / position field: live while typing, one undo step when the field is left. */
              const field = (key: 'dx' | 'dy' | 'dz' | 'cx' | 'cy' | 'cz' | 'yaw', label: string) => {
                const shown = key === 'yaw' ? Math.round((b.yaw * 180) / Math.PI) : Number(b[key].toFixed(2));
                return (
                  <label key={key} className="obj-field flex items-center gap-1.5 min-w-0">
                    <span className="w-4 shrink-0 text-st-text2">{label}</span>
                    <input
                      type="number"
                      step={key === 'yaw' ? 1 : 0.05}
                      min={key.startsWith('d') ? 0.1 : undefined}
                      disabled={isLocked}
                      defaultValue={shown}
                      key={`${b.id}-${key}-${shown}`}
                      onClick={stop}
                      onKeyDown={(e) => {
                        e.stopPropagation();
                        if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                      }}
                      onBlur={(e) => {
                        const v = Number(e.target.value);
                        if (!Number.isFinite(v) || (key.startsWith('d') && v < 0.1) || v === shown) return;
                        updateBox({ ...b, [key]: key === 'yaw' ? normalizeYaw((v * Math.PI) / 180) : v });
                      }}
                      className="w-full min-w-0 h-7 px-1.5 rounded-sm bg-st-bg border border-st-border text-st-text tabular-nums focus-visible:outline focus-visible:outline-1 focus-visible:outline-acc"
                    />
                  </label>
                );
              };
              return (
                <div
                  key={b.id}
                  ref={(row) => { if (row) objectRows.current.set(b.id, row); else objectRows.current.delete(b.id); }}
                  onClick={() => setSelectedId(b.id)}
                  onDoubleClick={(e) => {
                    if ((e.target as HTMLElement).closest('button, input, select, textarea')) return;
                    setSelectedId(b.id);
                    requestFocus(b);
                  }}
                  title={`${b.id} · ${SOURCE_TAG[b.source ?? 'manual'] ?? 'MAN'}${b.source === 'auto_label' && b.score != null ? ` ${b.score.toFixed(2)}` : ''}`}
                  className={`obj-row relative pl-4 pr-2.5 py-2 border-b border-st-bg/70 cursor-pointer text-xs text-st-text2 ${
                    isSel ? 'is-sel text-st-text shadow-[inset_0_0_0_2px_var(--color-acc)]' : ''
                  } ${isHidden ? 'opacity-50' : ''}`}
                  style={{ '--row-c': classColor(b.class) } as React.CSSProperties}
                >
                  <span className="absolute left-0 top-0 bottom-0 w-1.5" style={{ background: classColor(b.class) }} />
                  <div className="flex items-center gap-2">
                    <div className="w-[74px] shrink-0 leading-tight">
                      <div className="text-[13px] text-st-text tabular-nums font-semibold">{idx + 1}</div>
                      <div className="text-[10px] text-st-text2">{b.track_id ? t('cuboid track', 'cuboid track') : t('cuboid shape', 'cuboid đơn')}</div>
                    </div>
                    <button type="button"
                      onClick={(e) => { e.stopPropagation(); setSelectedId(b.id); setExpandedObjectId((id) => id === b.id ? null : b.id); }}
                      onDoubleClick={stop} aria-expanded={isSel && expandedObjectId === b.id}
                      aria-controls={`object-properties-${b.id}`}
                      aria-label={t('Expand / collapse object properties', 'Mở / thu gọn thuộc tính object')}
                      title={t('Expand / collapse properties', 'Mở / thu gọn thuộc tính')}
                      className="p-1 rounded-sm hover:bg-st-hover text-st-text2 cursor-pointer">
                      {isSel && expandedObjectId === b.id ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
                    </button>
                    {/* class picker on the bar itself, as in CVAT */}
                    <LabelPicker value={b.class} labels={labelClasses} label={classLabel}
                      disabled={isLocked} ariaLabel={t('Label', 'Nhãn')}
                      onChange={(c) => updateBox({ ...b, class: c })} />
                    <button onClick={toggle(setHidden)} className="p-1 rounded-sm hover:bg-st-hover hover:text-st-text cursor-pointer" aria-label={t('Show or hide', 'Hiện hoặc ẩn')}>
                      {isHidden ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                    <button onClick={toggle(setLocked)} className="p-1 rounded-sm hover:bg-st-hover hover:text-st-text cursor-pointer" aria-label={t('Lock', 'Khoá')}>
                      {isLocked ? <Lock className="w-4 h-4 text-warn" /> : <Unlock className="w-4 h-4" />}
                    </button>
                  </div>
                  <div className="mt-1 flex items-center gap-1.5 text-[11px] text-st-text2 tabular-nums">
                    <span className="flex-1 min-w-0 truncate">
                      {pointCounts.get(b.id) ?? 0} {t('pts', 'điểm')} · {Math.hypot(b.cx, b.cy).toFixed(1)} m
                    </span>
                    {b.outside && (
                      <span className="px-1 rounded-xs bg-st-bg/80 border border-st-border text-st-faint" title={t('Outside the frame', 'Nằm ngoài frame')}>
                        OUT
                      </span>
                    )}
                    {b.occluded && (
                      <span className="px-1 rounded-xs bg-st-bg/80 border border-warn/50 text-warn" title={t('Occluded', 'Bị che')}>
                        OCC
                      </span>
                    )}
                    {conflictMap.has(b.id) && (
                      <span className="px-1 rounded-xs bg-st-bg/80 border border-red-400/70 text-red-300" title={conflictText(conflictMap.get(b.id)!)}>
                        {t('CONFLICT', 'XUNG ĐỘT')}
                      </span>
                    )}
                  </div>
                  {/* Details of the selected cuboid: size, position, heading (CVAT "Details") */}
                  {isSel && expandedObjectId === b.id && (
                    <div className="mt-2 pt-2 border-t border-st-bg/60 space-y-1.5" onClick={stop}>
                      <div className="text-[11px] text-st-text2">{t('Size (m)', 'Kích thước (m)')}</div>
                      <div className="grid grid-cols-3 gap-1.5">
                        {field('dx', 'L')}
                        {field('dy', 'W')}
                        {field('dz', 'H')}
                      </div>
                      <div className="text-[11px] text-st-text2">{t('Position (m) and heading (°)', 'Vị trí (m) và hướng (°)')}</div>
                      <div className="grid grid-cols-4 gap-1.5">
                        {field('cx', 'X')}
                        {field('cy', 'Y')}
                        {field('cz', 'Z')}
                        {field('yaw', '∠')}
                      </div>
                      {conflictMap.has(b.id) && <div className="text-[11px] text-red-300 leading-snug">{conflictText(conflictMap.get(b.id)!)}</div>}
                    </div>
                  )}
          {isSel && expandedObjectId === b.id && selected && (
            <div id={`object-properties-${b.id}`} className="mt-2 border-t border-st-border pt-3 space-y-3" onClick={stop} onDoubleClick={stop}>
              <div className="flex items-center justify-between">
                <span className="text-xs text-st-muted">
                  {t('Attributes', 'Thuộc tính')} · {selected.id}
                </span>
                <span className="text-xs text-acc">
                  {pointCounts.get(selected.id) ?? 0} {t('pts inside', 'điểm bên trong')}
                </span>
              </div>
              {/* Custom attributes of this label (CVAT-style) */}
              {(() => {
                const spec = labelSpecs.find((x) => x.name === selected.class);
                if (!spec?.attributes.length) return null;
                const vals = attributeValues(spec, selected.attributes);
                const dis = locked.has(selected.id);
                const setAttr = (a: AttrSpec, v: string) => {
                  if (vals[a.name] === v) return;
                  if (!a.mutable && selected.track_id && onSetTrackAttribute) onSetTrackAttribute(selected.track_id, a.name, v);
                  else updateBox({ ...selected, attributes: { ...(selected.attributes ?? {}), [a.name]: v } });
                  setStatus(t(`${selected.id}: ${a.name} = ${v}`, `${selected.id}: ${a.name} = ${v}`));
                };
                const input =
                  'flex-1 min-w-0 bg-st-panel border border-st-border rounded-sm text-xs text-st-text px-1.5 py-0.5 focus-visible:outline focus-visible:outline-1 focus-visible:outline-acc';
                return (
                  <div className="space-y-1 pb-1">
                    <div className="text-[10px] text-st-muted">
                      {t('Attributes', 'Thuộc tính')} · {spec.name}
                    </div>
                    {spec.attributes.map((a) => (
                      <div key={a.name} className="flex items-center gap-2 text-xs text-st-text2">
                        <span
                          className="w-24 shrink-0 truncate"
                          title={
                            a.mutable
                              ? t('Can change from frame to frame along a track', 'Có thể đổi theo từng frame của track')
                              : t('One value for the whole track', 'Một giá trị cho cả track')
                          }
                        >
                          {a.name}
                          {!a.mutable && <span className="text-st-faint"> {t('(track)', '(cả track)')}</span>}
                        </span>
                        {a.input_type === 'checkbox' ? (
                          <input
                            type="checkbox"
                            checked={vals[a.name] === 'true'}
                            disabled={dis}
                            onChange={(e) => setAttr(a, e.target.checked ? 'true' : 'false')}
                            className="accent-[var(--color-acc,#00E0FF)] cursor-pointer"
                          />
                        ) : a.input_type === 'radio' ? (
                          <div className="flex flex-wrap gap-1">
                            {a.values.map((v) => (
                              <button
                                key={v}
                                disabled={dis}
                                onClick={() => setAttr(a, v)}
                                aria-pressed={vals[a.name] === v}
                                className={`px-1.5 py-0.5 rounded-sm border text-[10px] cursor-pointer ${
                                  vals[a.name] === v ? 'border-acc text-acc' : 'border-st-border text-st-muted hover:text-st-text'
                                }`}
                              >
                                {v}
                              </button>
                            ))}
                          </div>
                        ) : a.input_type === 'select' ? (
                          <select value={vals[a.name]} disabled={dis} onChange={(e) => setAttr(a, e.target.value)} className={`${input} cursor-pointer`}>
                            {a.values.map((v) => (
                              <option key={v} value={v}>
                                {v}
                              </option>
                            ))}
                          </select>
                        ) : (
                          <input
                            key={`${selected.id}-${a.name}-${vals[a.name]}`}
                            type={a.input_type === 'number' ? 'number' : 'text'}
                            defaultValue={vals[a.name]}
                            disabled={dis}
                            {...(a.input_type === 'number' ? { min: a.values[0], max: a.values[1], step: a.values[2] } : {})}
                            onBlur={(e) => setAttr(a, e.target.value)}
                            onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
                            className={input}
                          />
                        )}
                      </div>
                    ))}
                  </div>
                );
              })()}
              <div className="grid grid-cols-2 gap-1">
                {(
                  [
                    ['outside', 'O', t('Outside', 'Outside')],
                    ['occluded', 'Q', t('Occluded', 'Bị che')],
                  ] as const
                ).map(([attr, key, label]) => (
                  <button
                    key={attr}
                    className={`${actBtn} ${selected[attr] ? 'border-acc! text-acc!' : ''}`}
                    onClick={() => toggleAttr(attr)}
                    disabled={locked.has(selected.id)}
                    aria-pressed={!!selected[attr]}
                    title={key}
                  >
                    <span className="w-2.5 h-2.5 rounded-xs border border-current flex items-center justify-center text-[9px] leading-none">
                      {selected[attr] ? '✓' : ''}
                    </span>
                    {label}
                  </button>
                ))}
              </div>
              {/* Rare actions as one row of icons, the name and key in the tooltip */}
              <div className="grid grid-cols-6 gap-1">
                <button className={`${actBtn} justify-center`} onClick={flipHeading} title={t('Flip heading (R)', 'Đảo hướng (R)')} aria-label={t('Flip heading', 'Đảo hướng')} disabled={locked.has(selected.id)}>
                  <ArrowLeftRight className="w-4 h-4" />
                </button>
                <button className={`${actBtn} justify-center`} onClick={snapSelected} title={t('Snap to ground (G)', 'Đặt sát mặt đất (G)')} aria-label={t('Snap to ground', 'Đặt sát mặt đất')}>
                  <ArrowDownToLine className="w-4 h-4" />
                </button>
                <button className={`${actBtn} justify-center`} onClick={duplicateSelected} title={t('Duplicate (Ctrl+D)', 'Nhân bản (Ctrl+D)')} aria-label={t('Duplicate', 'Nhân bản')}>
                  <Copy className="w-4 h-4" />
                </button>
                <button
                  className={`${actBtn} justify-center`}
                  onClick={copySelected}
                  disabled={copying}
                  title={t('Copy with its points (Ctrl+C) — saved to the Object Bank', 'Copy kèm điểm (Ctrl+C) — lưu vào Object Bank')}
                  aria-label={t('Copy with points', 'Copy kèm điểm')}
                >
                  <ClipboardCopy className="w-4 h-4" />
                </button>
                <button className={`${actBtn} justify-center`} onClick={pasteClip} title={t('Paste cuboid + points (Ctrl+V), on any frame', 'Dán cuboid + điểm (Ctrl+V), ở frame bất kỳ')} aria-label={t('Paste', 'Dán')}>
                  <ClipboardPaste className="w-4 h-4" />
                </button>
                <button className={`${actBtn} justify-center text-red-400`} onClick={deleteSelected} title={t('Delete (Del)', 'Xoá (Del)')} aria-label={t('Delete', 'Xoá')}>
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
              {/* Track: span, keyframes, speed (CVAT-style) */}
              {frameCount > 1 && onSetTrackRange && getTrackSpan && (
                <TrackPanel
                  key={`${selected.id}-${frameIndex}`}
                  box={selected}
                  frameIndex={frameIndex}
                  frameCount={frameCount}
                  span={selected.track_id ? getTrackSpan(selected.track_id) : null}
                  speed={selected.track_id ? trackSpeeds[selected.track_id] : undefined}
                  t={t}
                  onGoto={(i) => onGotoFrame?.(i)}
                  onMakeTrack={(start, end) => {
                    const tid = newTrackId();
                    commit(annotations.map((b) => (b.id === selected.id ? { ...b, id: tid, track_id: tid, keyframe: true } : b)));
                    setSelectedId(tid);
                    // the edit above runs the track to the end of the sequence; then set it to [start, end] (start may be earlier)
                    setTimeout(() => onSetTrackRange(tid, start, end), 0);
                  }}
                  onRange={(a, b) => selected.track_id && onSetTrackRange(selected.track_id, a, b)}
                />
              )}
            </div>
          )}
                </div>
              );
            })}
          </div>

          )}

          <section className="shrink-0 border-t border-st-border bg-st-panel text-st-text">
            <button type="button" onClick={() => setAppearanceOpen((v) => !v)} aria-expanded={appearanceOpen} aria-controls="studio-appearance"
              className="w-full h-9 px-3 flex items-center gap-2 bg-st-control text-[13px] font-medium hover:bg-st-hover cursor-pointer">
              {appearanceOpen ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
              {t('Appearance', 'Hiển thị')}
            </button>
            {appearanceOpen && <div id="studio-appearance" className="p-3 space-y-3 text-xs max-h-[40vh] overflow-y-auto">
              <div>
                <div className="mb-1 text-st-muted">{t('Color by', 'Tô màu theo')}</div>
                <div role="group" aria-label={t('Color by', 'Tô màu theo')} className="flex rounded-sm overflow-hidden border border-st-border">
                  {(['label', 'instance', 'group'] as const).map((mode) => <button key={mode} type="button" aria-pressed={appearance.colorBy === mode}
                    title={mode === 'group' ? t('Same track shares a color; untracked objects use their label', 'Cùng track dùng chung màu; object không có track dùng nhóm nhãn') : undefined}
                    onClick={() => setAppearance((v) => ({ ...v, colorBy: mode }))}
                    className={`flex-1 h-8 cursor-pointer border-r last:border-r-0 border-st-border ${appearance.colorBy === mode ? 'bg-acc/15 text-acc font-medium' : 'hover:bg-st-hover'}`}>
                    {{ label: 'Label', instance: 'Instance', group: 'Group' }[mode]}
                  </button>)}
                </div>
              </div>
              {(['opacity', 'selectedOpacity'] as const).map((key) => <label key={key} className="block space-y-1 text-st-muted">
                <span className="flex justify-between"><span>{key === 'opacity' ? t('Opacity', 'Độ đậm box') : t('Selected opacity', 'Độ đậm box đang chọn')}</span><span>{Math.round(appearance[key] * 100)}%</span></span>
                <input type="range" min={0} max={1} step={0.01} value={appearance[key]}
                  onChange={(e) => setAppearance((v) => ({ ...v, [key]: Number(e.target.value) }))} className="w-full accent-[var(--color-acc)] cursor-pointer" />
              </label>)}
              {(['borders', 'orientation'] as const).map((key) => <label key={key} className="flex items-center gap-2 cursor-pointer">
                <input type="checkbox" checked={appearance[key]} onChange={(e) => setAppearance((v) => ({ ...v, [key]: e.target.checked }))} className="accent-[var(--color-acc)]" />
                {key === 'borders' ? t('Outlined borders', 'Đường viền cuboid') : t('Cuboid orientation', 'Hướng cuboid')}
              </label>)}
            </div>}
          </section>

          {/* Agreement with GT */}
          {evalVsGt && (
            <div className="shrink-0 border-t border-st-border p-2.5 text-[11px] font-mono-tech space-y-1">
              <div className="text-[11px] text-st-muted">
                {t('Agreement with nuScenes GT (2 m)', 'Mức khớp với GT nuScenes (2 m)')}
              </div>
              <div className="text-st-text">
                TP <span className="text-ok">{evalVsGt.tp}</span> · FP{' '}
                <span className="text-orange-400">{evalVsGt.fp}</span> · FN <span className="text-red-400">{evalVsGt.fn}</span>
              </div>
              <div className="text-st-muted">
                Precision {(evalVsGt.p * 100).toFixed(0)}% · Recall {(evalVsGt.r * 100).toFixed(0)}%
              </div>
            </div>
          )}
          </div>
        </aside>
      </div>
    </div>
  );
};

const NumberField: React.FC<{
  label: string;
  value: number;
  step: number;
  disabled?: boolean;
  onCommit: (v: number) => void;
}> = ({ label, value, step, disabled, onCommit }) => {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  const commit = () => {
    const v = Number(text);
    if (Number.isFinite(v) && v !== value) onCommit(v);
    else setText(String(value));
  };
  return (
    <label className="flex flex-col gap-0.5">
      <span className="text-[11px] font-mono-tech text-st-faint">{label}</span>
      <input
        type="number"
        step={step}
        value={text}
        disabled={disabled}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
        }}
        className="w-full bg-st-panel border border-st-border rounded-sm text-[11px] font-mono-tech text-st-text px-1.5 py-0.5 disabled:opacity-50"
      />
    </label>
  );
};

/** Track controls for the selected cuboid: its frame span (editable), keyframes to jump to, measured speed. */
const TrackPanel: React.FC<{
  box: Box3D;
  frameIndex: number;
  frameCount: number;
  span: { start: number; end: number; keys: number[]; hits?: number[] } | null;
  speed?: number;
  t: (en: string, vi: string) => string;
  onGoto: (i: number) => void;
  onMakeTrack: (start: number, end: number) => void;
  onRange: (start: number, end: number) => void;
}> = ({ box, frameIndex, frameCount, span, speed, t, onGoto, onMakeTrack, onRange }) => {
  const [a, setA] = React.useState(span ? span.start + 1 : frameIndex + 1);
  const [b, setB] = React.useState(span ? span.end + 1 : frameCount);
  // Follow the track when it is created, re-ranged or another box is selected
  React.useEffect(() => {
    setA(span ? span.start + 1 : frameIndex + 1);
    setB(span ? span.end + 1 : frameCount);
  }, [box.track_id, span?.start, span?.end, frameIndex, frameCount]);
  const clamp = (v: number) => Math.max(1, Math.min(frameCount, Math.round(v) || 1));
  const field = 'w-14 h-8 bg-st-sunken border border-st-border rounded-md text-xs text-st-text px-2';
  const btn = 'h-8 px-3 rounded-md text-xs bg-st-control border border-st-border hover:border-acc text-st-text cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed';
  if (!box.track_id || !span) {
    return (
      <div className="pt-2 border-t border-st-border space-y-1.5">
        <div className="text-[11px] text-st-muted">{t('Make it a track (interpolated over frames)', 'Biến thành track (nội suy qua các frame)')}</div>
        <div className="flex items-center gap-1.5 text-xs text-st-text2">
          {t('from frame', 'từ frame')}
          <input type="number" min={1} max={frameIndex + 1} value={a} onChange={(e) => setA(Math.min(frameIndex + 1, clamp(Number(e.target.value))))} className={field} />
          {t('to', 'đến')}
          <input type="number" min={frameIndex + 1} max={frameCount} value={b} onChange={(e) => setB(clamp(Number(e.target.value)))} className={field} />
          <button className={btn} onClick={() => onMakeTrack(Math.min(frameIndex, a - 1), Math.max(frameIndex, b - 1))}>
            {t('Create', 'Tạo')}
          </button>
        </div>
      </div>
    );
  }
  const prevKey = [...span.keys].reverse().find((k) => k < frameIndex);
  const nextKey = span.keys.find((k) => k > frameIndex);
  return (
    <div className="pt-2 border-t border-st-border space-y-1.5">
      <div className="flex items-center justify-between text-xs">
        <span className="text-st-muted">
          {t('Track', 'Track')} <span className="text-st-text font-mono-tech">{box.track_id}</span> · {box.keyframe ? t('keyframe', 'keyframe') : t('interpolated', 'nội suy')}
        </span>
        {speed !== undefined && <span className="font-mono-tech text-acc">{(speed * 3.6).toFixed(0)} km/h</span>}
      </div>
      <div className="flex items-center gap-1.5 text-xs text-st-text2">
        {t('frames', 'frame')}
        <input type="number" min={1} max={frameCount} value={a} onChange={(e) => setA(clamp(Number(e.target.value)))} className={field} />
        –
        <input type="number" min={1} max={frameCount} value={b} onChange={(e) => setB(clamp(Number(e.target.value)))} className={field} />
        <button className={btn} disabled={a > b || (a === span.start + 1 && b === span.end + 1)} onClick={() => onRange(a - 1, b - 1)}>
          {t('Apply', 'Áp dụng')}
        </button>
      </div>
      <div className="flex items-center gap-1.5 text-xs text-st-muted">
        <button className={btn} disabled={prevKey === undefined} onClick={() => prevKey !== undefined && onGoto(prevKey)} title={t('Previous keyframe', 'Keyframe trước')} aria-label={t('Previous keyframe', 'Keyframe trước')}>
          ◀
        </button>
        <span className="flex-1 text-center" title={t('Move or resize the box on any frame to add a keyframe; frames in between are interpolated.', 'Kéo hoặc chỉnh box ở frame bất kỳ để thêm keyframe; các frame ở giữa được nội suy.')}>
          {span.keys.length} keyframe
        </span>
        <button className={btn} disabled={nextKey === undefined} onClick={() => nextKey !== undefined && onGoto(nextKey)} title={t('Next keyframe', 'Keyframe sau')} aria-label={t('Next keyframe', 'Keyframe sau')}>
          ▶
        </button>
      </div>
      {!!span.hits?.length && (
        <button
          className="w-full text-left text-xs text-red-400 leading-snug cursor-pointer hover:underline"
          onClick={() => onGoto(span.hits!.find((h) => h !== frameIndex) ?? span.hits![0])}
          title={t('Go to the first colliding frame', 'Tới frame va chạm đầu tiên')}
        >
          {t(
            `Collides with another cuboid on ${span.hits.length} frame(s): ${span.hits.slice(0, 6).map((h) => h + 1).join(', ')}${span.hits.length > 6 ? '…' : ''}`,
            `Va chạm cuboid khác ở ${span.hits.length} frame: ${span.hits.slice(0, 6).map((h) => h + 1).join(', ')}${span.hits.length > 6 ? '…' : ''}`,
          )}
        </button>
      )}
    </div>
  );
};
