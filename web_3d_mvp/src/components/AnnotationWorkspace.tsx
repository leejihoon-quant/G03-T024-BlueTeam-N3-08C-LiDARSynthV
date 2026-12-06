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
} from 'lucide-react';
import { LidarViewport, type PickHit } from './LidarViewport';
import { ProjectionView, type ProjectionAxis } from './ProjectionView';
import type { Box3D, CameraPreset, ColorMode, SceneManifest } from '../types';
import type { WeatherSim } from '../lib/weather';
import {
  type ObjClass,
  autoFitCuboid,
  bevOverlap,
  classColor,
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
  RANGE_TOL,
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
  rangePool,
  yawToHeading,
  type Candidate,
  type ObjectBank,
} from '../lib/objectBank';
import { autoLabelSceneDetailed } from '../lib/autoLabel';
import { boxToSource, type ForwardAxis } from '../lib/pointCloudIO';
import { deleteMyObject, listMyObjects, saveToObjectBank, type ObjectBankObject } from '../lib/objectBankApi';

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
  motorbike: 'Xe máy',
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
}) => {
  const { t, lang } = useI18n();
  const [tool, setTool] = useState<Tool>('draw');
  // Draw mode (CVAT): Shape = this frame only · Track = follows the object over the next frames
  const [drawMode, setDrawMode] = useState<DrawMode>('shape');
  const [activeClass, setActiveClass] = useState<string>(() => (labelClasses.includes('motorbike') ? 'motorbike' : labelClasses[0]));
  // The class list can change in the Dataset panel: keep the active class one of them.
  useEffect(() => {
    if (!labelClasses.includes(activeClass)) setActiveClass(labelClasses[0]);
  }, [activeClass, labelClasses]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const [locked, setLocked] = useState<Set<string>>(new Set());
  const [status, setStatus] = useState<string>('');
  const [savingToBank, setSavingToBank] = useState(false);
  const [showKeys, setShowKeys] = useState(false);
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
  /** Scene + inserted returns (no weather): what the projection views and point counts look at. */
  const viewBuffer = useMemo(() => {
    if (!pointsBuffer || !insertedBoxes.length) return pointsBuffer;
    const extra = insertedBoxes.map((b) => bankPointsWorld(b));
    const out = new Float32Array(pointsBuffer.length + extra.reduce((n, e) => n + e.length, 0));
    out.set(pointsBuffer);
    let o = pointsBuffer.length;
    extra.forEach((e) => {
      out.set(e, o);
      o += e.length;
    });
    return out;
  }, [pointsBuffer, insertedBoxes]);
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
    [annotations, locked, onChange],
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
  const tryInsert = (id: string, az: number, list: Candidate[], start: number, replaceId: string | null) => {
    if (!pointsBuffer || !ground) return;
    const others = annotations.filter((a) => a.id !== replaceId);
    const reasons = { ground: 0, occupied: 0, no_road: 0, collision: 0 };
    for (let k = 0; k < list.length; k++) {
      const idx = (start + k) % list.length;
      const c = list[idx];
      const box = placeCandidate(c, id, az, ground.at);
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
      setSelectedId(id);
      insCycle.current = { boxId: id, az, list, idx };
      const got = yawToHeading(box.yaw);
      setStatus(
        t(
          `Inserted a real ${box.class}${c.o.owner === 'me' ? ' (your object)' : ''}: ${c.o.num_points} pts scanned at ${c.o.orig_range.toFixed(1)} m, heading ${got}° (asked ${insHeading}°, off by ${Math.round(c.headingErr)}°)${c.mirror ? ', mirrored' : ''} · candidate ${idx + 1}/${list.length} · B: next`,
          `Đã chèn ${classLabel(box.class)} thật${c.o.owner === 'me' ? ' (object của bạn)' : ''}: ${c.o.num_points} điểm, quét ở ${c.o.orig_range.toFixed(1)} m, hướng ${got}° (yêu cầu ${insHeading}°, lệch ${Math.round(c.headingErr)}°)${c.mirror ? ', lật gương' : ''} · ứng viên ${idx + 1}/${list.length} · B: vật kế tiếp`,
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
              `The bank has no real ${activeClass} scanned at ${insRange} ± ${RANGE_TOL} m — pick another distance`,
              `Kho không có ${classLabel(activeClass)} thật quét ở ${insRange} ± ${RANGE_TOL} m — chọn khoảng cách khác`,
            ),
          );
          return;
        }
        tryInsert(nextId(), az, list, 0, null);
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
      setSelectedId(id);
      setStatus(
        isTrack
          ? t(
              `New ${activeClass} track ${id} — copied to the following frames; edit it on a later frame to add a keyframe`,
              `Đã tạo track ${classLabel(activeClass)} ${id} — đã chép sang các frame sau; sửa ở frame sau để thêm keyframe`,
            )
          : r.fitted
          ? t(`New ${activeClass} fitted to ${r.points} points`, `Đã tạo ${classLabel(activeClass)} khớp với ${r.points} điểm`)
          : t(`New ${activeClass} placed with class prior size`, `Đã đặt ${classLabel(activeClass)} với kích thước chuẩn của class`),
      );
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [activeClass, annotations, bank, commit, drawMode, ground, insHeading, insRange, newTrackId, nextId, pointsBuffer, t, tool],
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
    setBankBusy(true);
    try {
      setMyObjects(await listMyObjects());
    } catch (e) {
      setStatus(t(`Object Bank: ${(e as Error).message}`, `Object Bank: ${(e as Error).message}`));
    } finally {
      setBankBusy(false);
    }
  }, [t]);

  useEffect(() => {
    if (panelTab === 'bank' && myObjects === null && !bankBusy) refreshMyObjects();
  }, [bankBusy, myObjects, panelTab, refreshMyObjects]);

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

  // Keyboard shortcuts (CVAT-like)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
      const ctrl = e.ctrlKey || e.metaKey;
      const step = e.shiftKey ? 0.5 : 0.1;
      const rot = ((e.shiftKey ? 10 : 2) * Math.PI) / 180;
      const k = e.key;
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
  }, [annotations, autoFitSelected, bank, deleteSelected, duplicateSelected, flipHeading, ground, labelClasses, maxView, nudge, redo, selected, selectedId, setClass, snapSelected, toggleAttr, undo, updateBox]);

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

  const focus = selected ? { key: selected.id, x: selected.cx, y: selected.cy, z: selected.cz } : null;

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

  const toolBtn = (active: boolean) =>
    `px-2 py-1 rounded-sm text-[11px] font-mono-tech flex items-center gap-1.5 border cursor-pointer ${
      active ? 'bg-acc/15 border-acc text-acc' : 'bg-[#121619] border-[#343a3f] text-[#a2a9b0] hover:text-white'
    }`;
  const actBtn =
    'px-2 py-1 rounded-sm text-[11px] font-mono-tech flex items-center gap-1.5 border border-[#343a3f] bg-[#121619] text-slate-200 hover:bg-[#1a2228] disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer';

  return (
    <div className="flex-1 flex flex-col min-h-0 bg-[#121619]">
      {/* Toolbar */}
      <div className="shrink-0 px-2 py-1.5 border-b border-[#343a3f] flex flex-wrap items-center gap-1.5">
        <button className={toolBtn(tool === 'select')} onClick={() => setTool('select')} title="V">
          <MousePointer2 className="w-3.5 h-3.5" /> {t('Select', 'Chọn')}
        </button>
        <button className={toolBtn(tool === 'draw')} onClick={() => setTool('draw')} title="N">
          <BoxSelect className="w-3.5 h-3.5" /> {t('Draw cuboid', 'Vẽ cuboid')}
        </button>
        <button
          className={toolBtn(tool === 'insert')}
          onClick={() => setTool('insert')}
          disabled={!bank}
          title={t(
            `Insert a real object from the bank (${bank?.objects.length ?? 0} scanned objects) — I`,
            `Chèn vật thật từ kho (${bank?.objects.length ?? 0} vật quét thật) — I`,
          )}
        >
          <PackagePlus className="w-3.5 h-3.5" /> {t('Insert real object', 'Chèn vật thật')}
        </button>
        <div className="flex items-center rounded-sm border border-[#343a3f] overflow-hidden" title="T">
          {(
            [
              ['shape', 'Shape', t('Cuboid on this frame only', 'Cuboid chỉ ở frame này')],
              ['track', 'Track', t('Cuboid that follows the object over the next frames', 'Cuboid theo object qua các frame sau')],
            ] as const
          ).map(([id, label, tip]) => (
            <button
              key={id}
              onClick={() => {
                setDrawMode(id);
                setTool('draw');
              }}
              title={`${tip} (T)`}
              className={`px-2 py-1 text-[11px] font-mono-tech cursor-pointer ${
                drawMode === id ? 'bg-acc/15 text-acc' : 'bg-[#121619] text-[#a2a9b0] hover:text-white'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
        <span className="h-5 w-px bg-[#343a3f] mx-0.5" />
        <button className={actBtn} onClick={runAutoLabel} disabled={!pointsBuffer}>
          <Sparkles className="w-3.5 h-3.5 text-ok" /> {t('Auto-label scene', 'Auto-label cả scene')}
        </button>
        <label
          className="flex items-center gap-1.5 px-2 py-1 rounded-sm border border-[#343a3f] bg-[#121619] text-[11px] font-mono-tech text-[#a2a9b0]"
          title={t(
            'Minimum auto-label score (class-size likelihood × point evidence). Higher = fewer, surer boxes; re-run Auto-label to apply.',
            'Score tối thiểu của auto-label (độ khớp kích thước class × số điểm). Cao hơn = ít box hơn nhưng chắc hơn; bấm Auto-label lại để áp dụng.',
          )}
        >
          {t('Score ≥', 'Score ≥')}
          <input
            type="range"
            min={0}
            max={0.5}
            step={0.05}
            value={autoThreshold}
            onChange={(e) => onAutoThreshold(Number(e.target.value))}
            className="w-24 accent-ok"
          />
          <span className="text-white w-8 text-right">{autoThreshold.toFixed(2)}</span>
        </label>
        <button className={actBtn} onClick={autoFitSelected} disabled={!selected} title="A">
          <Wand2 className="w-3.5 h-3.5 text-acc" /> {t('Auto-fit', 'Auto-fit')}
        </button>
        {!!manifest?.gt_boxes.length && (
          <button className={actBtn} onClick={() => importBoxes('gt')}>
            <Import className="w-3.5 h-3.5" /> GT
          </button>
        )}
        {!!manifest?.pred_e5.length && (
          <button className={actBtn} onClick={() => importBoxes('e5')}>
            <Import className="w-3.5 h-3.5" /> E5_v2
          </button>
        )}
        <span className="h-5 w-px bg-[#343a3f] mx-0.5" />
        <button className={actBtn} onClick={undo} disabled={!undoRef.current.length} title="Ctrl+Z">
          <Undo2 className="w-3.5 h-3.5" />
        </button>
        <button className={actBtn} onClick={redo} disabled={!redoRef.current.length} title="Ctrl+Y">
          <Redo2 className="w-3.5 h-3.5" />
        </button>
        <button className={actBtn} onClick={clearAll} disabled={!annotations.length}>
          <Eraser className="w-3.5 h-3.5 text-red-400" />
        </button>
        <button className={actBtn} onClick={() => setShowKeys((v) => !v)}>
          <Keyboard className="w-3.5 h-3.5" />
        </button>
        <div className="flex-1" />
        <button
          onClick={exportJson}
          disabled={!annotations.length}
          className="px-2.5 py-1 rounded-sm bg-acc-fill hover:bg-acc-fill-hi text-white font-semibold text-[11px] flex items-center gap-1.5 disabled:opacity-40 cursor-pointer"
        >
          <Download className="w-3.5 h-3.5" /> {t('Export cuboids', 'Xuất cuboid')} ({annotations.length}) · {EXPORT_FORMATS.find((x) => x.id === exportFormat)?.label}
        </button>
      </div>

      <div className="flex-1 flex min-h-0">
        {/* Viewport + projections */}
        <div ref={columnRef} className="flex-1 flex flex-col min-w-0">
          <div className="flex-1 relative z-10 min-h-0 bg-black">
            <LidarViewport
              showEgoPoints
              pointsBuffer={pointsBuffer}
              gtBoxes={manifest?.gt_boxes ?? []}
              predE0={[]}
              predE5={[]}
              extraBoxes={insertedBoxes}
              rangeRing={tool === 'insert' ? insRange : null}
              colorMode={colorMode}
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
              <div className="absolute top-2 left-2 z-10 w-[300px] bg-[#21272a]/95 backdrop-blur-md border border-[#343a3f] rounded-sm p-2.5 text-[11px] text-slate-200 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="font-semibold">{t('Insert a real object', 'Chèn vật thật')}</span>
                  <span className="text-[#a2a9b0]">{t(`${bank.objects.length} in bank`, `kho ${bank.objects.length} vật`)}</span>
                </div>
                <div className="flex gap-1">
                  {bankClasses.map((c) => (
                    <button
                      key={c}
                      onClick={() => setActiveClass(c)}
                      className={`flex-1 py-1 rounded-sm border cursor-pointer ${
                        activeClass === c ? 'bg-acc/15 border-acc text-acc' : 'bg-[#121619] border-[#343a3f] text-[#a2a9b0] hover:text-white'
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
                        className="w-14 px-1 py-0.5 rounded-sm bg-[#121619] border border-[#343a3f] text-right"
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
                          insHeading === deg ? 'bg-acc/15 border-acc text-acc' : 'bg-[#121619] border-[#343a3f] text-[#a2a9b0] hover:text-white'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
                <p className="text-[#a2a9b0] leading-snug">
                  {t(
                    'Double-click the road in the direction you want. The bank object scanned at this distance and view angle is rotated about the sensor onto the ring: no point is moved off its laser beam. B swaps for the next candidate.',
                    'Double-click lên mặt đường theo hướng muốn đặt. Vật trong kho được quét ở đúng khoảng cách và góc nhìn này sẽ được xoay quanh cảm biến tới vòng tròn: không điểm nào rời khỏi tia laser của nó. B: ứng viên kế tiếp.',
                  )}
                </p>
              </div>
            )}
            <div className={`absolute top-2 left-2 z-10 bg-[#21272a]/92 backdrop-blur-md border border-[#343a3f] rounded-sm px-2.5 py-1.5 text-[11px] font-mono-tech text-slate-200 pointer-events-none max-w-md ${tool === 'insert' ? 'hidden' : ''}`}>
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
              <div className="absolute top-12 left-2 z-30 bg-[#121619]/95 border border-[#343a3f] rounded-sm p-3 text-[11px] font-mono-tech text-slate-300 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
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
              <div className="absolute inset-0 z-20 p-1 bg-[#121619]">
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
            className="h-1.5 shrink-0 bg-[#121619] border-t border-[#343a3f] cursor-row-resize hover:bg-acc/40 transition-colors"
            title={t('Drag to resize · double-click to reset', 'Kéo để đổi chiều cao · double-click để về mặc định')}
          />
          <div className="shrink-0 isolate flex gap-1 p-1 bg-[#121619]" style={{ height: stripH }}>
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
        <aside className="w-72 shrink-0 border-l border-[#343a3f] flex flex-col min-h-0">
          <div className="h-8 shrink-0 border-b border-[#343a3f] grid grid-cols-3 text-[11px] font-mono-tech">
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
                  panelTab === id ? 'border-acc text-white bg-[#171c20]' : 'border-transparent text-[#a2a9b0] hover:text-white'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {panelTab === 'bank' && (
            <div className="flex-1 min-h-0 overflow-y-auto text-[11px]">
              {/* Default bank: the 1500 real nuScenes objects, read-only */}
              <div className="px-2.5 py-2 border-b border-[#343a3f] space-y-1.5">
                <div className="flex items-center justify-between font-mono-tech">
                  <span className="text-slate-200 flex items-center gap-1.5">
                    <Lock className="w-3 h-3 text-[#697077]" /> {t('Default bank', 'Bank mặc định')} ({bank ? bank.objects.filter((o) => o.owner === 'system').length : '…'})
                  </span>
                  <span className="text-[#697077]">{t('read-only', 'không xoá được')}</span>
                </div>
                {bank && (
                  <div className="flex flex-wrap gap-1">
                    {Object.entries(
                      bank.objects
                        .filter((o) => o.owner === 'system')
                        .reduce<Record<string, number>>((m, o) => ((m[o.class] = (m[o.class] ?? 0) + 1), m), {}),
                    ).map(([c, n]) => (
                      <span key={c} className="px-1.5 py-0.5 rounded-xs bg-[#171c20] border border-[#343a3f] font-mono-tech text-[#a2a9b0] flex items-center gap-1">
                        <span className="w-2 h-2 rounded-xs" style={{ background: classColor(c) }} />
                        {classLabel(c)} {n}
                      </span>
                    ))}
                  </div>
                )}
              </div>

              {/* The user's custom objects */}
              <div className="px-2.5 py-2 border-b border-[#343a3f] space-y-1.5">
                <div className="flex items-center justify-between font-mono-tech">
                  <span className="text-slate-200">
                    {t('Your objects', 'Object của bạn')} ({myObjects?.length ?? '…'})
                  </span>
                  <button className="text-[#a2a9b0] hover:text-white cursor-pointer disabled:opacity-40" onClick={refreshMyObjects} disabled={bankBusy}>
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
              {myObjects?.length === 0 && (
                <div className="p-3 text-[#697077] leading-relaxed">
                  {t(
                    'No custom objects yet. Select a labelled cuboid and add it: its points are stored privately in your bank.',
                    'Chưa có object custom. Chọn một cuboid đã gán rồi bấm thêm: điểm trong cuboid được lưu riêng trong bank của bạn.',
                  )}
                </div>
              )}
              {myObjects?.map((o) => (
                <div key={o.id} className="px-2.5 py-1.5 border-b border-[#343a3f]/60 flex items-center gap-2 font-mono-tech">
                  <span className="w-2 h-2 rounded-xs shrink-0" style={{ background: classColor(o.class_name) }} />
                  <div className="flex-1 min-w-0">
                    <div className="text-slate-200 truncate" title={o.name}>
                      {o.name}
                    </div>
                    <div className="text-[#697077] truncate">
                      {classLabel(o.class_name)} · {o.point_count} pts · {o.length.toFixed(1)}×{o.width.toFixed(1)}×{o.height.toFixed(1)} m
                    </div>
                  </div>
                  <button
                    className="text-[#697077] hover:text-red-400 cursor-pointer"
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
              <div className="px-2.5 py-2 text-[11px] text-[#697077] leading-relaxed">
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
                    className={`w-full px-2.5 py-2 border-b border-[#343a3f]/60 flex items-center gap-2 text-left text-[11px] font-mono-tech cursor-pointer ${
                      active ? 'bg-[#21272a] text-white' : 'text-[#a2a9b0] hover:bg-[#171c20] hover:text-white'
                    }`}
                  >
                    <span
                      className="w-3 h-3 rounded-xs shrink-0 border"
                      style={{ background: classColor(c), borderColor: active ? '#ffffff' : 'transparent' }}
                    />
                    <span className="flex-1 truncate">{classLabel(c)}</span>
                    <span className="text-[11px] text-[#a2a9b0]">{count} ▣</span>
                    {i < 9 && (
                      <span className="text-[11px] px-1 rounded-xs bg-black/40 border border-[#343a3f] text-[#697077]">{i + 1}</span>
                    )}
                  </button>
                );
              })}
            </div>
          )}

          {panelTab === 'objects' && (
          <div className="flex-1 min-h-0 overflow-y-auto">
            {annotations.length === 0 && (
              <div className="p-3 text-[11px] text-[#697077] leading-relaxed">
                {t(
                  'No cuboids yet. Use Draw cuboid (N), Auto-label scene, or import GT / E5_v2 as pre-annotations.',
                  'Chưa có cuboid. Dùng Vẽ cuboid (N), Auto-label cả scene, hoặc nhập GT / E5_v2 làm pre-annotation.',
                )}
              </div>
            )}
            {annotations.map((b) => {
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
              return (
                <div
                  key={b.id}
                  onClick={() => setSelectedId(b.id)}
                  className={`px-2.5 py-1.5 border-b border-[#343a3f]/60 flex items-center gap-2 cursor-pointer text-[11px] font-mono-tech ${
                    isSel ? 'bg-[#21272a] text-white' : 'text-[#a2a9b0] hover:bg-[#171c20]'
                  }`}
                >
                  <span className="w-2 h-2 rounded-xs shrink-0" style={{ background: classColor(b.class) }} />
                  <span className="truncate flex-1">
                    {b.id} · {classLabel(b.class)}
                  </span>
                  <span className="text-[11px] px-1 rounded-xs bg-black/40 border border-[#343a3f]">
                    {SOURCE_TAG[b.source ?? 'manual'] ?? 'MAN'}
                    {b.source === 'auto_label' && b.score != null ? ` ${b.score.toFixed(2)}` : ''}
                  </span>
                  {b.track_id && (
                    <span
                      className={`text-[11px] px-1 rounded-xs border ${
                        b.keyframe ? 'border-acc/60 text-acc' : 'border-[#343a3f] text-[#697077]'
                      }`}
                      title={b.keyframe ? t('Track keyframe', 'Keyframe của track') : t('Track, interpolated', 'Track, nội suy')}
                    >
                      {b.keyframe ? 'TRK◆' : 'TRK'}
                    </span>
                  )}
                  {b.outside && (
                    <span className="text-[11px] px-1 rounded-xs border border-[#343a3f] text-[#697077]" title={t('Outside the frame', 'Nằm ngoài frame')}>
                      OUT
                    </span>
                  )}
                  {b.occluded && (
                    <span className="text-[11px] px-1 rounded-xs border border-amber-300/50 text-amber-300" title={t('Occluded', 'Bị che')}>
                      OCC
                    </span>
                  )}
                  <span className="text-[11px] w-9 text-right">{pointCounts.get(b.id) ?? 0}p</span>
                  <button onClick={toggle(setHidden)} className="hover:text-white cursor-pointer">
                    {isHidden ? <EyeOff className="w-3 h-3" /> : <Eye className="w-3 h-3" />}
                  </button>
                  <button onClick={toggle(setLocked)} className="hover:text-white cursor-pointer">
                    {isLocked ? <Lock className="w-3 h-3 text-amber-300" /> : <Unlock className="w-3 h-3" />}
                  </button>
                </div>
              );
            })}
          </div>

          )}

          {/* Attributes */}
          {panelTab === 'objects' && selected && (
            <div className="shrink-0 border-t border-[#343a3f] p-2.5 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-mono-tech text-[#a2a9b0]">
                  {t('Attributes', 'Thuộc tính')} · {selected.id}
                </span>
                <span className="text-[11px] font-mono-tech text-acc">
                  {pointCounts.get(selected.id) ?? 0} {t('pts inside', 'điểm bên trong')}
                </span>
              </div>
              <select
                value={selected.class}
                onChange={(e) => setClass(e.target.value)}
                className="w-full bg-[#121619] border border-[#343a3f] rounded-sm text-[11px] font-mono-tech text-white px-2 py-1"
              >
                {/* an imported box may carry a class that is not in the dataset list: keep it selectable */}
                {(labelClasses.includes(selected.class) ? labelClasses : [...labelClasses, selected.class]).map((c) => (
                  <option key={c} value={c}>
                    {classLabel(c)}
                  </option>
                ))}
              </select>
              <div className="grid grid-cols-3 gap-1">
                {(
                  [
                    ['cx', 'x'],
                    ['cy', 'y'],
                    ['cz', 'z'],
                    ['dx', t('L', 'Dài')],
                    ['dy', t('W', 'Rộng')],
                    ['dz', t('H', 'Cao')],
                  ] as [keyof Box3D, string][]
                ).map(([key, label]) => (
                  <NumberField
                    key={`${selected.id}-${key}`}
                    label={label}
                    value={selected[key] as number}
                    step={0.05}
                    disabled={locked.has(selected.id)}
                    onCommit={(v) => updateBox({ ...selected, [key]: key.startsWith('d') ? Math.max(0.1, v) : v })}
                  />
                ))}
                <NumberField
                  key={`${selected.id}-yaw`}
                  label="yaw°"
                  value={Number(((selected.yaw * 180) / Math.PI).toFixed(1))}
                  step={1}
                  disabled={locked.has(selected.id)}
                  onCommit={(v) => updateBox({ ...selected, yaw: Number(normalizeYaw((v * Math.PI) / 180).toFixed(4)) })}
                />
              </div>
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
                <button className={actBtn} onClick={flipHeading} title="R" disabled={locked.has(selected.id)}>
                  <ArrowLeftRight className="w-3 h-3" /> {t('Flip heading', 'Đảo hướng')}
                </button>
                <button className={actBtn} onClick={snapSelected} title="G">
                  <ArrowDownToLine className="w-3 h-3" /> {t('Ground', 'Mặt đất')}
                </button>
                <button className={actBtn} onClick={duplicateSelected} title="Ctrl+D">
                  <Copy className="w-3 h-3" /> {t('Copy', 'Nhân bản')}
                </button>
                <button className={`${actBtn} text-red-300`} onClick={deleteSelected} title="Del">
                  <Trash2 className="w-3 h-3" /> {t('Delete', 'Xoá')}
                </button>
                <button
                  className={`${actBtn} col-span-2`}
                  onClick={saveSelectedToBank}
                  disabled={!pointsBuffer || savingToBank || (pointCounts.get(selected.id) ?? 0) === 0}
                  title={t('Store the points of this cuboid in your Object Bank (private)', 'Lưu điểm trong cuboid vào Object Bank của bạn (riêng tư)')}
                >
                  <Archive className="w-3 h-3" />{' '}
                  {savingToBank ? t('Saving…', 'Đang lưu…') : t('Save to Object Bank', 'Lưu vào Object Bank')}
                </button>
              </div>
            </div>
          )}

          {/* Agreement with GT */}
          {evalVsGt && (
            <div className="shrink-0 border-t border-[#343a3f] p-2.5 text-[11px] font-mono-tech space-y-1">
              <div className="text-[11px] text-[#a2a9b0]">
                {t('Agreement with nuScenes GT (2 m)', 'Mức khớp với GT nuScenes (2 m)')}
              </div>
              <div className="text-slate-200">
                TP <span className="text-ok">{evalVsGt.tp}</span> · FP{' '}
                <span className="text-orange-400">{evalVsGt.fp}</span> · FN <span className="text-red-400">{evalVsGt.fn}</span>
              </div>
              <div className="text-[#a2a9b0]">
                Precision {(evalVsGt.p * 100).toFixed(0)}% · Recall {(evalVsGt.r * 100).toFixed(0)}%
              </div>
            </div>
          )}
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
      <span className="text-[11px] font-mono-tech text-[#697077]">{label}</span>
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
        className="w-full bg-[#121619] border border-[#343a3f] rounded-sm text-[11px] font-mono-tech text-white px-1.5 py-0.5 disabled:opacity-50"
      />
    </label>
  );
};
