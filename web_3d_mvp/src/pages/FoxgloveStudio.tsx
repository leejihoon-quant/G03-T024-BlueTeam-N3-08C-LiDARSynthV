import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Play,
  Pause,
  SkipBack,
  SkipForward,
  Sliders,
  CloudRain,
  ChevronLeft,
  ChevronRight,
  LogOut,
  UserCircle2,
  UploadCloud,
  ChevronDown,
} from 'lucide-react';
import { AnnotationWorkspace } from '../components/AnnotationWorkspace';
import { ACCEPT, DatasetPanel } from '../components/DatasetPanel';
import {
  type UploadedFrame,
  boxToSource,
  buildZip,
  downloadBlob,
  parseCuboidJson,
  readPointCloudFile,
  parseSequenceJson,
  toSourceBin,
} from '../lib/pointCloudIO';
import { LangToggle, useI18n } from '../i18n';
import { useAuth } from '../auth';
import { bevOverlap, classColor } from '../lib/geometry';
import { DEFAULT_AUTO_LABEL, autoLabelScene } from '../lib/autoLabel';
import { applyFrameEdit, nextTrackId, setTrackRange, trackSpan, trackSpeeds, type Poses } from '../lib/tracks';
import { importNuScenes, isNuScenesTables } from '../lib/nuscenesImport';
import { ensureBankPoints, fitTrackTemplates, getObjectBank, loadObjectBank } from '../lib/objectBank';
import { classNamesForConfig, datasetFiles, type ExportFormat, type FrameExport } from '../lib/exportFormats';
import { attributeValues, cvatRawLabels, loadLabelSpecs, saveLabelSpecs, type LabelSpec } from '../lib/labelClasses';
import { deleteCloud, listSavedClouds, loadLabels, loadSavedFrame, saveLabels, uploadFrame } from '../lib/cloudStore';
import {
  buildCloud,
  DEFAULT_WEATHER,
  WEATHER_PRESETS,
  extinction,
  halfPowerRange,
  type WeatherSim,
} from '../lib/weather';
import {
  buildDatasetZip,
  safeName,
  CVAT_DATASET_FORMATS,
  type CvatDatasetFormat,
  type CvatFrame,
  type CvatPointFormat,
} from '../utils/cvatExport';
import type { Box3D, CameraPreset, ColorMode, SceneManifest } from '../types';

/** Uploaded frames have no GT / detector outputs; wrap them in a minimal manifest. */
function frameManifest(f: UploadedFrame): SceneManifest {
  return {
    scene_id: f.name,
    binary_file: f.fileName,
    num_points: f.numPoints,
    weather: { rain_rate_mm_h: 0, wet_road_level: 0, enable_spray: false, sensor_max_range: 75, seed: 42 },
    gt_boxes: [],
    pred_e0: [],
    pred_e5: [],
    metadata: { title: f.name, note: f.format },
  };
}

const nextObjId = (boxes: Box3D[]) => {
  let max = 0;
  boxes.forEach((b) => {
    const m = /^obj_(\d+)$/.exec(b.id);
    if (m) max = Math.max(max, Number(m[1]));
  });
  return `obj_${max + 1}`;
};

/** Delay between frames while auto-play (Space) is on. */
const SCENE_AUTOPLAY_MS = 500;

const tick = () => new Promise((res) => setTimeout(res, 0));

interface FoxgloveStudioProps {
  onBackLanding: () => void;
}

export const FoxgloveStudio: React.FC<FoxgloveStudioProps> = ({ onBackLanding }) => {
  const { t } = useI18n();
  const { user, logout } = useAuth();
  const [loggingOut, setLoggingOut] = useState<boolean>(false);
  const emptyFileRef = useRef<HTMLInputElement>(null);
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(true);
  const [weatherOpen, setWeatherOpen] = useState(false);
  const [weatherMore, setWeatherMore] = useState(false);
  const [viewOpen, setViewOpen] = useState(false);


  const [colorMode, setColorMode] = useState<ColorMode>('cinema');
  const [cameraPreset, setCameraPreset] = useState<CameraPreset>('ego3d');
  const [pointSize, setPointSize] = useState<number>(0.16);
  const [weather, setWeather] = useState<WeatherSim>({ ...DEFAULT_WEATHER, spray: true, animateRain: true });
  const [exportFormat, setExportFormat] = useState<ExportFormat>('openpcdet');
  const [autoPlayScenes, setAutoPlayScenes] = useState<boolean>(false);
  const [annoStore, setAnnoStore] = useState<Record<string, Box3D[]>>({});

  // User-uploaded dataset
  const [uploaded, setUploaded] = useState<UploadedFrame[]>([]);
  const [activeUpload, setActiveUpload] = useState<string | null>(null);
  const [cvatDialog, setCvatDialog] = useState<boolean>(false);
  const [cvatFormat, setCvatFormat] = useState<CvatDatasetFormat>('kitti_raw');
  const [cvatPointFormat, setCvatPointFormat] = useState<CvatPointFormat>('pcd');
  const [cvatName, setCvatName] = useState<string>('');
  const [datasetBusy, setDatasetBusy] = useState<string>('');
  const [datasetMsg, setDatasetMsg] = useState<string>('');
  const [dragOver, setDragOver] = useState<boolean>(false);
  // Per-user storage: labels as last saved (JSON per frame id), saved frames removed since, save state.
  const [savedLabels, setSavedLabels] = useState<Record<string, string>>({});
  const [pendingDeletes, setPendingDeletes] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [autoThreshold, setAutoThreshold] = useState<number>(
    () => {
      const v = Number(localStorage.getItem('lidarsynthv.autoLabelThr') ?? NaN);
      return Number.isFinite(v) ? Math.min(0.5, Math.max(0, v)) : DEFAULT_AUTO_LABEL.scoreThreshold;
    },
  );
  const [labelSpecs, setLabelSpecs] = useState<LabelSpec[]>(loadLabelSpecs);
  const labelClasses = useMemo(() => labelSpecs.map((s) => s.name), [labelSpecs]);
  const specOf = useCallback((cls: string) => labelSpecs.find((s) => s.name === cls), [labelSpecs]);
  const updateLabelSpecs = useCallback((specs: LabelSpec[]) => {
    setLabelSpecs(specs);
    saveLabelSpecs(specs);
  }, []);
  /** An immutable attribute holds one value for a whole track: set it on every frame. */
  const setTrackAttribute = useCallback(
    (trackId: string, name: string, value: string) =>
      setAnnoStore((s) =>
        Object.fromEntries(
          Object.entries(s).map(([fid, list]) => [
            fid,
            list.some((b) => b.track_id === trackId)
              ? list.map((b) => (b.track_id === trackId ? { ...b, attributes: { ...(b.attributes ?? {}), [name]: value } } : b))
              : list,
          ]),
        ),
      ),
    [],
  );
  const updateAutoThreshold = useCallback((v: number) => {
    setAutoThreshold(v);
    localStorage.setItem('lidarsynthv.autoLabelThr', String(v));
  }, []);
  const activeFrame = activeUpload ? (uploaded.find((f) => f.id === activeUpload) ?? null) : null;

  const setW = (patch: Partial<WeatherSim>) => setWeather((w) => ({ ...w, ...patch }));

  // Only user-uploaded frames are edited; with none uploaded the editor stays empty.
  const manifest = useMemo(() => (activeFrame ? frameManifest(activeFrame) : null), [activeFrame]);
  const pointsBuffer = activeFrame?.buffer ?? null;

  useEffect(() => {
    if (!autoPlayScenes || uploaded.length < 2) return;
    const id = window.setInterval(
      () =>
        setActiveUpload((cur) => {
          const i = uploaded.findIndex((f) => f.id === cur);
          return uploaded[(i + 1) % uploaded.length].id;
        }),
      SCENE_AUTOPLAY_MS,
    );
    return () => window.clearInterval(id);
  }, [autoPlayScenes, uploaded]);

  const sceneKey = activeFrame?.id ?? '';
  const sceneAnnotations = annoStore[sceneKey] ?? [];
  const frameOrder = useMemo(() => uploaded.map((f) => f.id), [uploaded]);
  // Ego poses / timestamps from a sequence sidecar: tracks interpolate in the world frame and get real speeds
  const poses = useMemo<Poses>(() => Object.fromEntries(uploaded.map((f) => [f.id, f.pose])), [uploaded]);
  const frameTimes = useMemo(() => uploaded.map((f) => f.timestamp), [uploaded]);
  const frameIndex = frameOrder.indexOf(sceneKey);
  // Inserted tracks carry one real scan, made at about their closest approach (objectBank.fitTrackTemplates)
  const withTrackScans = (st: Record<string, Box3D[]>) => {
    const b = getObjectBank();
    return b ? fitTrackTemplates(b, st) : st;
  };
  // Track cuboids are propagated / interpolated over the other frames of the dataset
  const setSceneAnnotations = useCallback(
    (boxes: Box3D[]) => setAnnoStore((s) => withTrackScans(applyFrameEdit(s, frameOrder, sceneKey, boxes, poses))),
    [frameOrder, sceneKey, poses],
  );
  const trackSpeedsHere = useMemo(
    () => (frameIndex >= 0 ? trackSpeeds(annoStore, frameOrder, frameIndex, poses, frameTimes) : {}),
    [annoStore, frameOrder, frameIndex, poses, frameTimes],
  );
  const getTrackSpan = useCallback((tid: string) => trackSpan(annoStore, frameOrder, tid), [annoStore, frameOrder]);
  const applyTrackRange = useCallback(
    (tid: string, start: number, end: number) => setAnnoStore((s) => withTrackScans(setTrackRange(s, frameOrder, tid, start, end, poses))),
    [frameOrder, poses],
  );
  const gotoFrame = useCallback((i: number) => frameOrder[i] && setActiveUpload(frameOrder[i]), [frameOrder]);
  const newTrackId = useCallback(() => nextTrackId(annoStore), [annoStore]);

  // ── Dataset upload / auto-label / export ──
  const handleFiles = useCallback(
    async (files: File[]) => {
      const clouds = files.filter((f) => !f.name.toLowerCase().endsWith('.json'));
      const labels = files.filter((f) => f.name.toLowerCase().endsWith('.json'));
      const added: UploadedFrame[] = [];
      const errors: string[] = [];
      for (let i = 0; i < clouds.length; i++) {
        setDatasetBusy(t(`Reading ${i + 1}/${clouds.length}: ${clouds[i].name}`, `Đang đọc ${i + 1}/${clouds.length}: ${clouds[i].name}`));
        await tick();
        try {
          added.push({ ...(await readPointCloudFile(clouds[i], { forward: 'y', binLayout: 'auto' })), source: clouds[i] });
        } catch (err) {
          errors.push(err instanceof Error ? err.message : String(err));
        }
      }
      // Pair label files by name: <frame>.json or <frame>_cuboids.json
      // A sequence sidecar (sequence.json) gives each frame its timestamp and ego pose
      const remaining: File[] = [];
      for (const lf of labels) {
        const seq = parseSequenceJson(await lf.text());
        if (!seq) {
          remaining.push(lf);
          continue;
        }
        added.forEach((f, k) => {
          const m = seq.get(f.name);
          if (m) added[k] = { ...f, ...m };
        });
        setUploaded((u) => u.map((f) => (seq.get(f.name) ? { ...f, ...seq.get(f.name) } : f)));
      }
      labels.splice(0, labels.length, ...remaining);
      const pool = [...uploaded, ...added];
      const store: Record<string, Box3D[]> = {};
      let paired = 0;
      for (const lf of labels) {
        const base = lf.name.replace(/\.json$/i, '').replace(/_cuboids$/i, '');
        const frame = pool.find((f) => f.name === base);
        if (!frame) continue;
        try {
          store[frame.id] = parseCuboidJson(await lf.text(), frame.forward);
          paired++;
        } catch (err) {
          errors.push(`${lf.name}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      setUploaded((u) => [...u, ...added]);
      if (paired) setAnnoStore((s) => ({ ...s, ...store }));
      if (added.length) {
        setActiveUpload(added[0].id);
      }

      // Uploaded files are saved to the user's storage at once (no Save needed), with any label file
      // that came with them. Later label edits are still saved with Save / Ctrl+S.
      let stored = 0;
      const cloudIds: Record<string, string> = {};
      for (let i = 0; i < added.length; i++) {
        const f = added[i];
        setDatasetBusy(t(`Saving ${i + 1}/${added.length}: ${f.fileName}`, `Đang lưu ${i + 1}/${added.length}: ${f.fileName}`));
        try {
          const id = await uploadFrame(f);
          cloudIds[f.id] = id;
          stored++;
          setUploaded((u) => u.map((x) => (x.id === f.id ? { ...x, cloudId: id, source: undefined } : x)));
        } catch (err) {
          errors.push(`${f.fileName}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      for (const [frameId, boxes] of Object.entries(store)) {
        const cloudId = cloudIds[frameId] ?? pool.find((f) => f.id === frameId)?.cloudId;
        if (!cloudId) continue;
        try {
          await saveLabels(cloudId, boxes);
          setSavedLabels((s) => ({ ...s, [frameId]: JSON.stringify(boxes) }));
        } catch (err) {
          errors.push(err instanceof Error ? err.message : String(err));
        }
      }
      setDatasetBusy('');
      setDatasetMsg(
        t(
          `Loaded ${added.length} frame(s)${paired ? `, ${paired} label file(s)` : ''} · saved ${stored}/${added.length}${errors.length ? ` · ${errors.length} error(s): ${errors[0]}` : ''}`,
          `Đã nạp ${added.length} frame${paired ? `, ${paired} file label` : ''} · đã lưu ${stored}/${added.length}${errors.length ? ` · ${errors.length} lỗi: ${errors[0]}` : ''}`,
        ),
      );
    },
    [t, uploaded],
  );

  const importLabelsForActive = useCallback(
    async (files: File[]) => {
      if (!activeFrame || !files[0]) return;
      if (isNuScenesTables(files)) {
        setDatasetMsg(
          t(
            'sample_annotation.json is a nuScenes table: use Import label → All frames and select sample_annotation, sample_data, ego_pose, calibrated_sensor, instance and category.json together.',
            'sample_annotation.json là bảng nuScenes: dùng Import label → Toàn bộ frame và chọn cùng lúc sample_annotation, sample_data, ego_pose, calibrated_sensor, instance, category.json.',
          ),
        );
        return;
      }
      try {
        const boxes = parseCuboidJson(await files[0].text(), activeFrame.forward);
        setAnnoStore((s) => ({ ...s, [activeFrame.id]: boxes }));
        setDatasetMsg(t(`Imported ${boxes.length} cuboids`, `Đã nhập ${boxes.length} cuboid`));
      } catch (err) {
        setDatasetMsg(`${t('Error', 'Lỗi')}: ${err instanceof Error ? err.message : String(err)}`);
      }
    },
    [activeFrame, t],
  );

  /** Label files for many frames at once, paired by name: <frame>.json or <frame>_cuboids.json. */
  const importLabelsAll = useCallback(
    async (files: File[]) => {
      // nuScenes tables (sample_annotation.json + sample_data, ego_pose, ...): matched by sample, not by file name.
      if (isNuScenesTables(files)) {
        setDatasetBusy(t('Reading nuScenes tables…', 'Đang đọc bảng nuScenes…'));
        await tick();
        try {
          const r = await importNuScenes(files, uploaded, labelClasses);
          if (r.framesMatched) setAnnoStore((s) => ({ ...s, ...r.byFrame }));
          const skipped = Object.entries(r.skippedClass)
            .sort((a, b) => b[1] - a[1])
            .map(([c, n]) => `${c} ${n}`)
            .join(', ');
          setDatasetMsg(
            t(
              `nuScenes: labels for ${r.framesMatched}/${uploaded.length} frame(s), ${r.boxes} cuboids${r.skippedEmpty ? ` · ${r.skippedEmpty} without LiDAR points skipped` : ''}${skipped ? ` · classes not in your label list skipped: ${skipped}` : ''}`,
              `nuScenes: nhãn cho ${r.framesMatched}/${uploaded.length} frame, ${r.boxes} cuboid${r.skippedEmpty ? ` · bỏ ${r.skippedEmpty} box không có điểm LiDAR` : ''}${skipped ? ` · bỏ các class không có trong danh sách label: ${skipped}` : ''}`,
            ),
          );
        } catch (err) {
          setDatasetMsg(`${t('Error', 'Lỗi')}: ${err instanceof Error ? err.message : String(err)}`);
        } finally {
          setDatasetBusy('');
        }
        return;
      }
      const store: Record<string, Box3D[]> = {};
      const unmatched: string[] = [];
      const errors: string[] = [];
      let boxes = 0;
      for (const lf of files) {
        const base = lf.name.replace(/\.json$/i, '').replace(/_cuboids$/i, '');
        const frame = uploaded.find((f) => f.name === base);
        if (!frame) {
          unmatched.push(lf.name);
          continue;
        }
        try {
          store[frame.id] = parseCuboidJson(await lf.text(), frame.forward);
          boxes += store[frame.id].length;
        } catch (err) {
          errors.push(`${lf.name}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      const n = Object.keys(store).length;
      if (n) setAnnoStore((s) => ({ ...s, ...store }));
      setDatasetMsg(
        t(
          `Imported labels for ${n}/${uploaded.length} frame(s), ${boxes} cuboids${unmatched.length ? ` · ${unmatched.length} file(s) match no frame: ${unmatched[0]}` : ''}${errors.length ? ` · ${errors.length} error(s): ${errors[0]}` : ''}`,
          `Đã nhập label cho ${n}/${uploaded.length} frame, ${boxes} cuboid${unmatched.length ? ` · ${unmatched.length} file không khớp frame nào: ${unmatched[0]}` : ''}${errors.length ? ` · ${errors.length} lỗi: ${errors[0]}` : ''}`,
        ),
      );
    },
    [labelClasses, t, uploaded],
  );

  const autoLabelAll = useCallback(async () => {
    let total = 0;
    const next: Record<string, Box3D[]> = {};
    for (let i = 0; i < uploaded.length; i++) {
      const f = uploaded[i];
      setDatasetBusy(t(`Auto-labelling ${i + 1}/${uploaded.length}: ${f.name}`, `Đang auto-label ${i + 1}/${uploaded.length}: ${f.name}`));
      await tick();
      // replace the untouched proposals of a previous run; keep manual / edited boxes
      let list = (annoStore[f.id] ?? []).filter((b) => b.source !== 'auto_label');
      for (const p of autoLabelScene(f.buffer, { scoreThreshold: autoThreshold })) {
        if (list.some((b) => bevOverlap(b, p, 0))) continue;
        list = [...list, { ...p, id: nextObjId(list) }];
        total++;
      }
      next[f.id] = list;
    }
    setAnnoStore((s) => ({ ...s, ...next }));
    setDatasetBusy('');
    setDatasetMsg(
      t(
        `Auto-label (score ≥ ${autoThreshold.toFixed(2)}): +${total} proposals across ${uploaded.length} frames — review them in 3D Labeling`,
        `Auto-label (score ≥ ${autoThreshold.toFixed(2)}): +${total} đề xuất trên ${uploaded.length} frame — hãy duyệt lại trong Label 3D`,
      ),
    );
  }, [annoStore, autoThreshold, t, uploaded]);

  const exportDataset = useCallback(async () => {
    const exports: FrameExport[] = [];
    let droppedLabels = 0;
    const frames: unknown[] = [];
    // Inserted objects carry only a bank id: download their points from the Object Bank first.
    const bankIds = uploaded.flatMap((f) => (annoStore[f.id] ?? []).map((b) => b.bank_id).filter(Boolean));
    if (bankIds.length) {
      setDatasetBusy(t('Loading inserted objects from the Object Bank…', 'Đang tải vật chèn từ Object Bank…'));
      await loadObjectBank();
      await ensureBankPoints(bankIds);
    }
    for (let i = 0; i < uploaded.length; i++) {
      const f = uploaded[i];
      setDatasetBusy(t(`Simulating rain ${i + 1}/${uploaded.length}: ${f.name}`, `Đang mô phỏng mưa ${i + 1}/${uploaded.length}: ${f.name}`));
      await tick();
      const allBoxes = annoStore[f.id] ?? [];
      const sp = trackSpeeds(annoStore, frameOrder, i, poses, frameTimes);
      const sprayBoxes = allBoxes.map((b) => (b.track_id && sp[b.track_id] !== undefined ? { ...b, speed: sp[b.track_id] } : b));
      const sim = buildCloud({ buf: f.buffer, colorMode: 'cinema', weather, inserted: allBoxes.filter((b) => b.bank_id), sprayBoxes, emitRaw: true });
      // An inserted object that kept no return after occlusion and weather is not in the frame: no label.
      // The others are graded by the share of their returns that survived (KITTI "occluded" 0/1/2).
      const per = sim.stats.perInserted;
      const boxes = allBoxes.filter((b) => !b.bank_id || (per[b.id]?.kept ?? 0) > 0);
      const occlusion: Record<string, number> = {};
      boxes.forEach((b) => {
        const p = per[b.id];
        if (p) occlusion[b.id] = p.kept / Math.max(1, p.raw) >= 0.8 ? 0 : p.kept / Math.max(1, p.raw) >= 0.4 ? 1 : 2;
      });
      droppedLabels += allBoxes.length - boxes.length;
      const objects = boxes.map((b) => {
        const s = boxToSource(b, f.forward);
        return {
          id: s.id,
          label: s.class,
          position: { x: s.cx, y: s.cy, z: s.cz },
          dimensions: { length: s.dx, width: s.dy, height: s.dz },
          yaw: s.yaw,
          source: s.source ?? 'manual',
          score: s.score ?? null,
          track_id: s.track_id ?? null,
          keyframe: s.track_id ? !!s.keyframe : null,
          outside: !!s.outside,
          occluded: !!s.occluded,
          attributes: attributeValues(specOf(b.class), b.attributes),
          bank_id: s.bank_id ?? null,
          mirror: s.mirror ?? null,
          points_bank: per[b.id]?.raw ?? null,
          points_after_sim: per[b.id]?.kept ?? null,
          occlusion_level: occlusion[b.id] ?? null,
        };
      });
      exports.push({
        name: f.name,
        forward: f.forward,
        raw: sim.raw!,
        boxes,
        occlusion,
        nativeBin: toSourceBin(sim.raw!, f.forward),
        nativeLabel: { format: 'LiDARSynthV-cuboid-v1', frame: f.name, forward_axis: f.forward, weather, objects },
      });
      frames.push({
        frame: f.name,
        source_file: f.fileName,
        source_format: f.format,
        points_in: f.numPoints,
        points_out: sim.raw!.length / 5,
        dropped_by_rain_fog: sim.stats.droppedWeather,
        dropped_wet_road: sim.stats.droppedWetRoad,
        ego_points_removed: sim.stats.egoRemoved,
        backscatter_added: sim.stats.backscatter,
        spray_added: sim.stats.spray,
        cuboids: boxes.length,
        inserted_objects: boxes.filter((b) => b.bank_id).length,
        inserted_points: sim.stats.inserted,
        occluded_points: sim.stats.occluded,
      });
    }
    const files = datasetFiles(exportFormat, exports);
    files.unshift({
      path: 'manifest.json',
      data: JSON.stringify(
        {
          generator: 'VSynthetic Studio',
          created: new Date().toISOString(),
          weather,
          object_bank: getObjectBank()
            ? { source: getObjectBank()!.source, objects: getObjectBank()!.objects.length }
            : null,
          export_format: exportFormat,
          inserted_labels_dropped_fully_hidden: droppedLabels,
          class_names: classNamesForConfig(labelClasses),
          point_format:
            exportFormat === 'native'
              ? 'float32 × 5: x, y, z, intensity (0..1), label (0 scene · 2 inserted · 3 rain backscatter · 4 tire spray)'
              : 'float32 × 4: x, y, z, intensity (0..1); per-point labels in point_labels/*.bin (uint8: 0 scene · 2 inserted · 3 rain backscatter · 4 tire spray)',
          coordinate_system:
            exportFormat === 'native'
              ? 'Each frame keeps the axes of its source file (see labels/*.json forward_axis); metres; yaw in radians CCW from +x'
              : exportFormat === 'openpcdet'
              ? 'LiDAR x forward, y left, z up; box centre; heading in radians CCW from +x'
              : 'Points: LiDAR x forward, y left, z up. Labels: KITTI camera frame via calib (bottom centre, h w l, rotation_y). No images: 2D boxes are placeholders.',
          frames,
        },
        null,
        2,
      ),
    });
    setDatasetBusy(t('Packing .zip…', 'Đang đóng gói .zip…'));
    await tick();
    downloadBlob(buildZip(files), `lidarsynthv_${exportFormat}_rain_${weather.rainMmH}mmh_${uploaded.length}frames.zip`);
    setDatasetBusy('');
    setDatasetMsg(
      t(
        `Exported ${uploaded.length} rainy frames (${weather.rainMmH} mm/h) + labels`,
        `Đã xuất ${uploaded.length} frame mưa (${weather.rainMmH} mm/h) + label`,
      ),
    );
  }, [annoStore, exportFormat, frameOrder, frameTimes, poses, specOf, t, uploaded, weather]);

  /** Labels used by the boxes of ALL uploaded frames -> JSON for CVAT's "Raw" label constructor. */
  const exportCvatLabels = useCallback(() => {
    const names = new Set<string>();
    for (const f of uploaded) for (const b of annoStore[f.id] ?? []) names.add(safeName(b.class || 'object'));
    if (!names.size) {
      setDatasetMsg(
        t('No labelled boxes in any frame yet — import or auto-label first.', 'Chưa có box nào ở các frame — hãy import hoặc auto-label trước.'),
      );
      return;
    }
    // Same names as the boxes carry, with the attributes defined for that label in Dataset > Label classes
    const labels = cvatRawLabels(
      [...names].sort().map((name) => specOf(name) ?? labelSpecs.find((s) => safeName(s.name) === name) ?? { name, attributes: [] }).map((s) => ({ ...s, name: safeName(s.name) })),
      classColor,
    );
    downloadBlob(new Blob([JSON.stringify(labels, null, 2)], { type: 'application/json' }), 'cvat_labels.json');
    setDatasetMsg(t(`Exported ${labels.length} labels: ${[...names].join(', ')}`, `Đã xuất ${labels.length} nhãn: ${[...names].join(', ')}`));
  }, [annoStore, labelSpecs, specOf, t, uploaded]);

  /** All uploaded frames -> one multi-frame CVAT zip (rain simulated, cuboids as labelled). */
  const exportCvat = useCallback(async () => {
    const t0 = performance.now();
    const cvatFrames: CvatFrame[] = [];
    const perFrame: Record<string, unknown>[] = [];
    for (let i = 0; i < uploaded.length; i++) {
      const f = uploaded[i];
      setDatasetBusy(t(`CVAT: simulating ${i + 1}/${uploaded.length}: ${f.name}`, `CVAT: đang mô phỏng ${i + 1}/${uploaded.length}: ${f.name}`));
      await tick();
      const boxes = annoStore[f.id] ?? [];
      const sim = buildCloud({ buf: f.buffer, colorMode: 'cinema', weather, inserted: [], sprayBoxes: boxes, emitRaw: true });
      // Points and cuboids both stay in the studio's internal axes (x forward, y left, z up).
      cvatFrames.push({ name: f.name, points: sim.raw!, boxes: boxes.map((b) => ({ ...b, attributes: attributeValues(specOf(b.class), b.attributes) })) });
      let overlapPairs = 0;
      for (let a = 0; a < boxes.length; a++) {
        for (let b = a + 1; b < boxes.length; b++) if (bevOverlap(boxes[a], boxes[b], 0)) overlapPairs++;
      }
      perFrame.push({
        index: i,
        frame: f.name,
        points_out: sim.raw!.length / 5,
        cuboids: boxes.length,
        overlapping_box_pairs: overlapPairs,
        valid: overlapPairs === 0,
      });
    }
    const elapsedS = Math.max((performance.now() - t0) / 1000, 0.001);
    const validFrames = perFrame.filter((p) => p.valid).length;
    const report = {
      generator: 'VSynthetic Studio (CVAT export)',
      format: cvatFormat,
      rain_mm_h: weather.rainMmH,
      frames: uploaded.length,
      valid_frames: validFrames,
      valid_rate: Number((validFrames / Math.max(uploaded.length, 1)).toFixed(3)),
      elapsed_s: Number(elapsedS.toFixed(2)),
      scenes_per_hour: Number(((uploaded.length / elapsedS) * 3600).toFixed(1)),
      note: 'valid = no two cuboids overlap in bird-eye view',
      per_frame: perFrame,
    };
    setDatasetBusy(t('Packing .zip…', 'Đang đóng gói .zip…'));
    await tick();
    const zip = buildDatasetZip(cvatFormat, cvatFrames, { pointFormat: cvatPointFormat, report, labelSpecs });
    downloadBlob(
      new Blob([zip.buffer as ArrayBuffer], { type: 'application/zip' }),
      `${safeName(cvatName.trim() || `lidarsynthv_cvat_${cvatFormat}_${uploaded.length}frames`)}.zip`,
    );
    setDatasetBusy('');
    setDatasetMsg(
      t(
        `CVAT export: ${uploaded.length} frames · valid ${validFrames}/${uploaded.length} · ${report.scenes_per_hour} scenes/h`,
        `Xuất CVAT: ${uploaded.length} frame · hợp lệ ${validFrames}/${uploaded.length} · ${report.scenes_per_hour} scene/giờ`,
      ),
    );
  }, [annoStore, cvatFormat, cvatName, cvatPointFormat, labelSpecs, specOf, t, uploaded, weather]);

  const removeFrame = useCallback(
    (id: string) => {
      // A saved frame is deleted from storage on the next Save, so a mistaken removal is undone by reloading.
      const cloudId = uploaded.find((f) => f.id === id)?.cloudId;
      if (cloudId) setPendingDeletes((d) => [...d, cloudId]);
      setUploaded((u) => u.filter((f) => f.id !== id));
      setAnnoStore((s) => {
        const n = { ...s };
        delete n[id];
        return n;
      });
      // keep a frame open: move to the neighbour of the removed one (empty screen only when none is left)
      if (activeUpload === id) {
        const i = uploaded.findIndex((f) => f.id === id);
        const rest = uploaded.filter((f) => f.id !== id);
        setActiveUpload(rest.length ? rest[Math.min(i, rest.length - 1)].id : null);
      }
    },
    [activeUpload, uploaded],
  );

  const removeAllFrames = useCallback(() => {
    if (!uploaded.length) return;
    if (
      !window.confirm(
        t(
          `Remove all ${uploaded.length} frames and their labels from the list? Saved frames are deleted from your storage on the next Save.`,
          `Gỡ toàn bộ ${uploaded.length} frame cùng nhãn khỏi danh sách? Frame đã lưu sẽ bị xoá khỏi kho khi bạn bấm Save.`,
        ),
      )
    )
      return;
    // Same as removing each frame: saved ones are deleted from storage on the next Save.
    const cloudIds = uploaded.map((f) => f.cloudId).filter((x): x is string => !!x);
    if (cloudIds.length) setPendingDeletes((d) => [...d, ...cloudIds]);
    const ids = new Set(uploaded.map((f) => f.id));
    setUploaded([]);
    setAnnoStore((s) => Object.fromEntries(Object.entries(s).filter(([k]) => !ids.has(k))));
    setActiveUpload(null);
  }, [t, uploaded]);

  // ── Per-user storage: load on open, Save button / Ctrl+S ──
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const clouds = await listSavedClouds();
        if (cancelled || !clouds.length) return;
        const frames: UploadedFrame[] = [];
        const store: Record<string, Box3D[]> = {};
        const snap: Record<string, string> = {};
        const errors: string[] = [];
        for (let i = 0; i < clouds.length; i++) {
          if (cancelled) return;
          setDatasetBusy(t(`Loading saved frame ${i + 1}/${clouds.length}…`, `Đang tải frame đã lưu ${i + 1}/${clouds.length}…`));
          try {
            const frame = await loadSavedFrame(clouds[i]);
            const boxes = clouds[i].labels ? await loadLabels(clouds[i].id) : [];
            frames.push(frame);
            store[frame.id] = boxes;
            snap[frame.id] = JSON.stringify(boxes);
          } catch (err) {
            errors.push(`${clouds[i].file_name}: ${err instanceof Error ? err.message : String(err)}`);
          }
        }
        if (cancelled) return;
        // Saved frames come back in upload order only to the second: put a sequence back in time (or name) order
        frames.sort((p, q) =>
          p.timestamp != null && q.timestamp != null ? p.timestamp - q.timestamp : p.name.localeCompare(q.name, undefined, { numeric: true }),
        );
        setUploaded((u) => [...frames, ...u]);
        setAnnoStore((s) => ({ ...store, ...s }));
        setSavedLabels((s) => ({ ...s, ...snap }));
        setActiveUpload((cur) => cur ?? frames[0]?.id ?? null);
        setDatasetMsg(
          t(
            `Loaded ${frames.length} saved frame(s)${errors.length ? ` · ${errors.length} error(s): ${errors[0]}` : ''}`,
            `Đã tải ${frames.length} frame đã lưu${errors.length ? ` · ${errors.length} lỗi: ${errors[0]}` : ''}`,
          ),
        );
      } catch (err) {
        if (!cancelled) setDatasetMsg(`${t('Could not load saved data', 'Không tải được dữ liệu đã lưu')}: ${err instanceof Error ? err.message : String(err)}`);
      } finally {
        if (!cancelled) setDatasetBusy('');
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per Studio visit
  }, []);

  const unsaved = useMemo(
    () =>
      pendingDeletes.length > 0 ||
      uploaded.some((f) => !f.cloudId || (savedLabels[f.id] ?? '[]') !== JSON.stringify(annoStore[f.id] ?? [])),
    [annoStore, pendingDeletes, savedLabels, uploaded],
  );

  const saveDataset = useCallback(async () => {
    if (saving || !unsaved) return;
    if (
      pendingDeletes.length &&
      !window.confirm(
        t(
          `Delete ${pendingDeletes.length} removed frame(s) and their labels from your storage? This cannot be undone.`,
          `Xoá vĩnh viễn ${pendingDeletes.length} frame đã gỡ cùng nhãn của chúng khỏi kho lưu trữ của bạn?`,
        ),
      )
    )
      return;
    setSaving(true);
    const frames = uploaded;
    const labels = annoStore; // snapshot: edits made while saving stay unsaved
    const errors: string[] = [];
    let uploadedN = 0;
    let labelN = 0;
    try {
      for (const cloudId of pendingDeletes) {
        try {
          await deleteCloud(cloudId);
          setPendingDeletes((d) => d.filter((x) => x !== cloudId));
        } catch (err) {
          errors.push(err instanceof Error ? err.message : String(err));
        }
      }
      for (let i = 0; i < frames.length; i++) {
        const f = frames[i];
        let cloudId = f.cloudId;
        if (!cloudId) {
          setDatasetBusy(t(`Uploading ${i + 1}/${frames.length}: ${f.fileName}`, `Đang tải lên ${i + 1}/${frames.length}: ${f.fileName}`));
          try {
            const id = await uploadFrame(f);
            cloudId = id;
            uploadedN++;
            setUploaded((u) => u.map((x) => (x.id === f.id ? { ...x, cloudId: id, source: undefined } : x)));
          } catch (err) {
            errors.push(`${f.fileName}: ${err instanceof Error ? err.message : String(err)}`);
            continue;
          }
        }
        const text = JSON.stringify(labels[f.id] ?? []);
        if (text === (savedLabels[f.id] ?? (f.cloudId ? '[]' : null))) continue;
        setDatasetBusy(t(`Saving labels ${i + 1}/${frames.length}`, `Đang lưu nhãn ${i + 1}/${frames.length}`));
        try {
          await saveLabels(cloudId, labels[f.id] ?? []);
          labelN++;
          setSavedLabels((s) => ({ ...s, [f.id]: text }));
        } catch (err) {
          errors.push(`${f.fileName}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    } finally {
      setSaving(false);
      setDatasetBusy('');
    }
    setDatasetMsg(
      errors.length
        ? t(`Save incomplete: ${errors.length} error(s): ${errors[0]}`, `Lưu chưa xong: ${errors.length} lỗi: ${errors[0]}`)
        : t(
            `Saved · ${uploadedN} new frame(s), labels of ${labelN} frame(s)`,
            `Đã lưu · ${uploadedN} frame mới, nhãn của ${labelN} frame`,
          ),
    );
  }, [annoStore, pendingDeletes, savedLabels, saving, t, unsaved, uploaded]);

  // Ctrl+S / Cmd+S saves (also from text fields); the browser's "save page" never opens.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.key === 's' || e.key === 'S')) {
        e.preventDefault();
        saveDataset();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [saveDataset]);

  // Warn before leaving with unsaved changes.
  useEffect(() => {
    if (!unsaved) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [unsaved]);

  const stepScene = useCallback(
    (dir: 1 | -1) => {
      if (!activeFrame || !uploaded.length) return;
      const i = uploaded.findIndex((f) => f.id === activeFrame.id);
      setActiveUpload(uploaded[(i + dir + uploaded.length) % uploaded.length].id);
    },
    [activeFrame, uploaded],
  );

  // Frame shortcuts: Space = auto-play on/off · F = next frame · D = previous frame
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      const tag = el?.tagName;
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA' || el?.isContentEditable) return;
      if (e.ctrlKey || e.metaKey || e.altKey || !activeFrame) return;
      if (e.code === 'Space') {
        e.preventDefault(); // no page scroll, no re-click of the focused button
        setAutoPlayScenes((v) => !v);
      } else if (e.key === 'f' || e.key === 'F') {
        e.preventDefault();
        stepScene(1);
      } else if (e.key === 'd' || e.key === 'D') {
        e.preventDefault();
        stepScene(-1);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [activeFrame, stepScene]);

  const alpha = extinction(weather);
  const effRange = halfPowerRange(weather);

  const slider = (
    label: string,
    value: number,
    display: string,
    min: number,
    max: number,
    step: number,
    onChange: (v: number) => void,
  ) => (
    <div className="space-y-0.5">
      <div className="flex justify-between text-xs text-st-muted">
        <span>{label}</span>
        <span className="text-st-text">{display}</span>
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="w-full accent-acc"
      />
    </div>
  );

  const toggle = (label: string, value: boolean, onChange: (v: boolean) => void) => (
    <button
      onClick={() => onChange(!value)}
      className={`h-9 px-2 rounded-md text-xs border cursor-pointer ${
        value ? 'bg-acc/15 border-acc text-acc' : 'bg-st-panel border-st-border text-st-muted hover:text-st-text'
      }`}
    >
      {value ? '● ' : '○ '}
      {label}
    </button>
  );

  return (
    <div className="studio-ui h-screen w-screen flex flex-col bg-st-panel text-st-text overflow-hidden select-none">
      {cvatDialog && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/60" onClick={() => setCvatDialog(false)}>
          <div
            className="w-[440px] max-w-[92vw] rounded-md bg-st-panel border border-st-border p-5 text-sm text-st-text shadow-xl select-text"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between mb-4">
              <span className="font-semibold text-st-text">
                {t(`Export ${uploaded.length} frame(s) as a CVAT dataset`, `Xuất ${uploaded.length} frame thành dataset CVAT`)}
              </span>
              <button onClick={() => setCvatDialog(false)} className="text-st-muted hover:text-st-text cursor-pointer">
                ✕
              </button>
            </div>
            <label className="block text-xs mb-1">
              <span className="text-red-400">*</span> Export format
            </label>
            <select
              value={cvatFormat}
              onChange={(e) => setCvatFormat(e.target.value as CvatDatasetFormat)}
              className="w-full mb-1 px-2 py-1.5 rounded-sm bg-st-panel border border-st-border text-xs text-st-text"
            >
              {CVAT_DATASET_FORMATS.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.label}
                </option>
              ))}
            </select>
            <p className="text-[10px] text-st-muted mb-3">{CVAT_DATASET_FORMATS.find((f) => f.id === cvatFormat)?.note}</p>
            <label className="block text-xs mb-1">{t('Point cloud file', 'File point cloud')}</label>
            <select
              value={cvatFormat === 'kitti_raw' ? cvatPointFormat : 'pcd'}
              disabled={cvatFormat !== 'kitti_raw'}
              onChange={(e) => setCvatPointFormat(e.target.value as CvatPointFormat)}
              className="w-full mb-3 px-2 py-1.5 rounded-sm bg-st-panel border border-st-border text-xs text-st-text disabled:opacity-50"
            >
              <option value="pcd">.pcd</option>
              <option value="bin">.bin</option>
            </select>
            <label className="block text-xs mb-1">Custom name</label>
            <div className="flex items-center gap-2 mb-5">
              <input
                value={cvatName}
                onChange={(e) => setCvatName(e.target.value)}
                placeholder="Custom name for a dataset"
                className="flex-1 px-2 py-1.5 rounded-sm bg-st-panel border border-st-border text-xs text-st-text"
              />
              <span className="text-xs text-st-muted">.zip</span>
            </div>
            <div className="flex justify-end gap-2">
              <button
                onClick={() => setCvatDialog(false)}
                className="px-3 py-1.5 rounded-sm bg-st-control border border-st-border text-xs cursor-pointer"
              >
                Cancel
              </button>
              <button
                onClick={() => {
                  setCvatDialog(false);
                  void exportCvat();
                }}
                className="px-4 py-1.5 rounded-sm bg-acc-fill hover:bg-acc-fill-hi text-white font-semibold text-xs cursor-pointer"
              >
                OK
              </button>
            </div>
          </div>
        </div>
      )}
      {/* TOP CHROME BAR */}
      <header className="h-12 shrink-0 bg-st-panel border-b border-st-border px-3 flex items-center justify-between gap-3">
        <div className="flex items-center gap-1 min-w-0">
          <button
            onClick={onBackLanding}
            title={t('Back to the home page', 'Về trang chủ')}
            aria-label={t('VSynthetic, back to the home page', 'VSynthetic, về trang chủ')}
            className="h-10 px-1.5 -ml-1.5 rounded-md flex items-center hover:bg-st-control cursor-pointer focus-visible:outline focus-visible:outline-2 focus-visible:outline-acc"
          >
            <img src="/brand/vsynthetic-wordmark-dark.svg" alt="" className="h-8 w-auto shrink-0 select-none" draggable={false} />
          </button>
          <span className="ml-0.5 translate-y-[4px] text-[11px] leading-4 text-st-muted px-1.5 py-px rounded-sm bg-st-control border border-st-border">STUDIO</span>
        </div>

        <div className="flex items-center gap-2">
          <LangToggle variant="studio" />
          <span className="h-4 w-px bg-st-border" />
          <div
            className="hidden sm:flex items-center gap-1.5 text-[13px] text-st-muted max-w-[180px]"
            title={user ? `${user.full_name} <${user.email}>` : undefined}
          >
            <UserCircle2 className="w-4 h-4 shrink-0 text-st-text" />
            <span className="truncate">{user?.full_name}</span>
          </div>
          <button
            onClick={async () => {
              if (loggingOut) return;
              setLoggingOut(true);
              await logout().catch(() => undefined);
            }}
            disabled={loggingOut}
            title={t('Sign out', 'Đăng xuất')}
            className="h-8 px-3 rounded-md text-[13px] text-st-muted hover:text-st-text hover:bg-st-control border border-st-border flex items-center gap-2 cursor-pointer disabled:opacity-60 disabled:cursor-wait"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span className="hidden md:inline">{t('Sign out', 'Đăng xuất')}</span>
          </button>
        </div>
      </header>

      <div className="flex-1 flex min-h-0 overflow-hidden">
        {/* LEFT INSPECTOR SIDEBAR */}
          <aside
            className={`shrink-0 bg-st-panel border-r border-st-border flex flex-col transition-all duration-200 ${
              sidebarOpen ? 'w-80' : 'w-10'
            }`}
          >
            <div className="h-11 px-3 border-b border-st-border flex items-center justify-between">
              {sidebarOpen && (
                <span className="text-[13px] font-semibold text-st-text flex items-center gap-2">
                  <Sliders className="w-4 h-4 text-acc" />
                  {t('Dataset', 'Dữ liệu')}
                </span>
              )}
              <button
                onClick={() => setSidebarOpen((v) => !v)}
                className="p-1 text-st-muted hover:text-st-text cursor-pointer"
                title={sidebarOpen ? t('Collapse sidebar', 'Thu gọn thanh bên') : t('Expand sidebar', 'Mở rộng thanh bên')}
              >
                {sidebarOpen ? <ChevronLeft className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
              </button>
            </div>

            {sidebarOpen && (
              <div className="flex-1 overflow-y-auto p-3 space-y-1">
                  <DatasetPanel
                    frames={uploaded}
                    activeId={activeUpload}
                    labelCounts={Object.fromEntries(uploaded.map((f) => [f.id, annoStore[f.id]?.length ?? 0]))}
                    onFiles={handleFiles}
                    onImportLabels={importLabelsForActive}
                    onImportLabelsAll={importLabelsAll}
                    onSelect={setActiveUpload}
                    onRemove={removeFrame}
                    onRemoveAll={removeAllFrames}
                    onAutoLabelAll={autoLabelAll}
                    onExport={exportDataset}
                    exportFormat={exportFormat}
                    onExportFormat={setExportFormat}
                    onExportCvat={() => setCvatDialog(true)}
                    onExportLabels={exportCvatLabels}
                    busy={datasetBusy}
                    message={datasetMsg}
                    labelClasses={labelClasses}
                    labelSpecs={labelSpecs}
                    onLabelSpecs={updateLabelSpecs}
                    onSave={saveDataset}
                    saving={saving}
                    unsaved={unsaved}
                  />

                <button
                  onClick={() => setWeatherOpen((v) => !v)}
                  aria-expanded={weatherOpen}
                  className="w-full h-11 px-1 flex items-center gap-2 text-[13px] text-st-text hover:text-acc cursor-pointer border-t border-st-border"
                >
                  <CloudRain className="w-4 h-4 text-acc" />
                  <span className="flex-1 text-left">{t('Weather', 'Thời tiết')}</span>
                  <span className="text-xs text-st-muted">{weather.rainMmH} mm/h</span>
                  <ChevronDown className={`w-4 h-4 text-st-muted transition-transform ${weatherOpen ? 'rotate-180' : ''}`} />
                </button>
                {weatherOpen && (
                  <div className="pb-3 space-y-3">
                  <div className="grid grid-cols-5 gap-1">
                    {(
                      [
                        ['clear', t('Clear', 'Quang')],
                        ['drizzle', t('Drizzle', 'Mưa phùn')],
                        ['monsoon', t('Monsoon', 'Gió mùa')],
                        ['storm', t('Storm', 'Bão')],
                        ['fog', t('Fog', 'Sương')],
                      ] as const
                    ).map(([key, label]) => (
                      <button
                        key={key}
                        onClick={() => setW(WEATHER_PRESETS[key])}
                        className="h-9 rounded-md text-xs border border-st-border bg-st-control text-st-muted hover:text-st-text hover:border-acc/60 cursor-pointer"
                      >
                        {label}
                      </button>
                    ))}
                  </div>

                  {slider(t('Rain rate', 'Lượng mưa'), weather.rainMmH, `${weather.rainMmH} mm/h`, 0, 60, 1, (v) => setW({ rainMmH: v }))}
                  {slider(t('Wet road', 'Mặt đường ướt'), weather.wetRoad, `${Math.round(weather.wetRoad * 100)}%`, 0, 1, 0.05, (v) =>
                    setW({ wetRoad: v }),
                  )}
                  {slider(
                    t('Fog visibility', 'Tầm nhìn sương mù'),
                    weather.fogVisM,
                    weather.fogVisM > 0 ? `${weather.fogVisM} m` : t('off', 'tắt'),
                    0,
                    1000,
                    10,
                    (v) => setW({ fogVisM: v > 0 && v < 30 ? 30 : v }),
                  )}
                  <div className="grid grid-cols-2 gap-1.5">
                    {toggle(t('Tire spray', 'Bụi nước bánh xe'), weather.spray, (v) => setW({ spray: v }))}
                    {toggle(t('Falling rain', 'Hạt mưa rơi'), weather.animateRain, (v) => setW({ animateRain: v }))}
                  </div>

                    <button onClick={() => setWeatherMore((v) => !v)} className="text-xs text-st-muted hover:text-st-text cursor-pointer" aria-expanded={weatherMore}>
                      {weatherMore ? t('Fewer options', 'Ẩn tuỳ chọn nâng cao') : t('More options', 'Tuỳ chọn nâng cao')}
                    </button>
                    {weatherMore && (
                      <div className="space-y-3">
                  {slider('Backscatter', weather.backscatter, `${Math.round(weather.backscatter * 100)}%`, 0, 1, 0.05, (v) =>
                    setW({ backscatter: v }),
                  )}
                  {slider(t('Sensor max range', 'Tầm xa tối đa của Sensor'), weather.maxRange, `${weather.maxRange} m`, 20, 100, 5, (v) =>
                    setW({ maxRange: v }),
                  )}
                      </div>
                    )}
                  </div>
                )}

                <button
                  onClick={() => setViewOpen((v) => !v)}
                  aria-expanded={viewOpen}
                  className="w-full h-11 px-1 flex items-center gap-2 text-[13px] text-st-text hover:text-acc cursor-pointer border-t border-st-border"
                >
                  <Sliders className="w-4 h-4 text-acc" />
                  <span className="flex-1 text-left">{t('Display', 'Hiển thị')}</span>
                  
                  <ChevronDown className={`w-4 h-4 text-st-muted transition-transform ${viewOpen ? 'rotate-180' : ''}`} />
                </button>
                {viewOpen && (
                  <div className="pb-3 space-y-3">
                  <div className="grid grid-cols-2 gap-1.5">
                    {(['cinema', 'physics', 'intensity', 'height'] as ColorMode[]).map((m) => (
                      <button
                        key={m}
                        onClick={() => setColorMode(m)}
                        className={`h-9 px-2 rounded-md text-xs capitalize border cursor-pointer ${
                          colorMode === m
                            ? 'bg-acc/15 border-acc text-acc'
                            : 'bg-st-control border-st-border text-st-muted hover:text-st-text'
                        }`}
                      >
                        {t(m, ({ cinema: 'điện ảnh', physics: 'vật lý', intensity: 'intensity', height: 'độ cao' } as Record<ColorMode, string>)[m])}
                      </button>
                    ))}
                  </div>

                  {slider(t('Point size', 'Kích thước điểm'), pointSize, pointSize.toFixed(2), 0.08, 0.3, 0.01, setPointSize)}
                  </div>
                )}
              </div>
            )}
          </aside>


        {/* CENTER CONTENT */}
        <main
          className="flex-1 flex flex-col min-w-0 bg-black relative"
          onDragOver={(e) => {
            if (!e.dataTransfer.types.includes('Files')) return;
            e.preventDefault();
            setDragOver(true);
          }}
          onDragLeave={(e) => {
            if (e.currentTarget === e.target) setDragOver(false);
          }}
          onDrop={(e) => {
            e.preventDefault();
            setDragOver(false);
            const files = Array.from(e.dataTransfer.files);
            if (files.length) handleFiles(files);
          }}
        >
          {dragOver && (
            <div className="absolute inset-0 z-30 bg-acc/10 border-2 border-dashed border-acc flex items-center justify-center pointer-events-none">
              <div className="px-4 py-3 rounded-sm bg-st-panel border border-acc text-sm font-mono-tech text-acc">
                {t('Drop point clouds (.bin .pcd .ply .xyz) and label .json files', 'Thả point cloud (.bin .pcd .ply .xyz) và file label .json')}
              </div>
            </div>
          )}
          {activeFrame ? (
          <>
            <AnnotationWorkspace
              sceneId={sceneKey}
              forward={activeFrame?.forward ?? 'y'}
              manifest={manifest}
              pointsBuffer={pointsBuffer}
              weather={weather}
              colorMode={colorMode}
              pointSize={pointSize}
              cameraPreset={cameraPreset}
              annotations={sceneAnnotations}
              onChange={setSceneAnnotations}
              newTrackId={newTrackId}
              frameIndex={frameIndex}
              frameCount={frameOrder.length}
              onGotoFrame={gotoFrame}
              getTrackSpan={getTrackSpan}
              onSetTrackRange={applyTrackRange}
              trackSpeeds={trackSpeedsHere}
              autoThreshold={autoThreshold}
              onAutoThreshold={updateAutoThreshold}
              exportFormat={exportFormat}
              labelClasses={labelClasses}
              labelSpecs={labelSpecs}
              onSetTrackAttribute={setTrackAttribute}
            />

          </>
          ) : (
            <div className="flex-1 flex items-center justify-center p-6">
              <div className="max-w-md w-full flex flex-col items-center text-center gap-3 px-6 py-10 rounded-sm border-2 border-dashed border-st-border">
                <UploadCloud className="w-10 h-10 text-acc" />
                <div className="text-sm font-semibold text-st-text">
                  {t('No point cloud loaded', 'Chưa có point cloud nào')}
                </div>
                <p className="text-xs text-st-muted leading-relaxed">
                  {t(
                    'Drag & drop point clouds (.bin .pcd .ply .xyz) and label .json files here, or pick them from your computer.',
                    'Kéo thả point cloud (.bin .pcd .ply .xyz) và file label .json vào đây, hoặc chọn từ máy tính.',
                  )}
                </p>
                <input
                  ref={emptyFileRef}
                  type="file"
                  multiple
                  accept={ACCEPT}
                  className="hidden"
                  onChange={(e) => {
                    const files = Array.from(e.target.files ?? []);
                    e.target.value = '';
                    if (files.length) handleFiles(files);
                  }}
                />
                <button
                  onClick={() => emptyFileRef.current?.click()}
                  disabled={!!datasetBusy}
                  className="px-3 py-1.5 rounded-sm bg-acc-fill hover:bg-acc-fill-hi text-white font-semibold text-xs flex items-center gap-1.5 cursor-pointer disabled:opacity-60 disabled:cursor-wait"
                >
                  <UploadCloud className="w-3.5 h-3.5" />
                  {datasetBusy || t('Upload files', 'Tải file lên')}
                </button>
              </div>
            </div>
          )}

          {/* BOTTOM TIMELINE & CAMERA BAR */}
          {activeFrame && (
            <div className="h-11 shrink-0 bg-st-panel border-t border-st-border px-3 flex items-center justify-between gap-4">
              <div className="flex items-center gap-2 min-w-0 flex-1">
                <button
                  onClick={() => stepScene(-1)}
                  className="p-1.5 rounded-sm bg-st-control hover:bg-st-hover border border-st-border text-st-text cursor-pointer"
                  title={`${t('Previous scene', 'Scene trước')} (D)`}
                >
                  <SkipBack className="w-3.5 h-3.5" />
                </button>
                <button
                  onClick={() => setAutoPlayScenes((v) => !v)}
                  className="p-1.5 rounded-sm bg-acc-fill hover:bg-acc-fill-hi text-white cursor-pointer"
                  title={`${autoPlayScenes ? t('Pause scene cycle', 'Dừng chuyển scene') : t('Auto-cycle scenes', 'Tự động chuyển scene')} (Space)`}
                >
                  {autoPlayScenes ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                </button>
                <button
                  onClick={() => stepScene(1)}
                  className="p-1.5 rounded-sm bg-st-control hover:bg-st-hover border border-st-border text-st-text cursor-pointer"
                  title={`${t('Next scene', 'Scene tiếp theo')} (F)`}
                >
                  <SkipForward className="w-3.5 h-3.5" />
                </button>

                <span className="text-[11px] font-mono-tech text-st-muted truncate">
                  {t('Dataset', 'Dataset')} {uploaded.findIndex((f) => f.id === activeFrame.id) + 1}/{uploaded.length} ·{' '}
                  <span className="text-st-text">{activeFrame.name}</span>
                </span>
              </div>

              <div className="flex items-center gap-1">
                {(
                  [
                    { id: 'ego3d', label: 'Ego 3D' },
                    { id: 'bev', label: 'BEV' },
                  ] as { id: CameraPreset; label: string }[]
                )
                  .map((cam) => (
                    <button
                      key={cam.id}
                      onClick={() => setCameraPreset(cam.id)}
                      className={`px-2 py-1 rounded-sm text-[11px] font-mono-tech border cursor-pointer ${
                        cameraPreset === cam.id
                          ? 'bg-st-control border-acc text-acc'
                          : 'bg-transparent border-st-border text-st-muted hover:text-st-text'
                      }`}
                    >
                      {cam.label}
                    </button>
                  ))}
              </div>
            </div>
          )}
        </main>
      </div>
    </div>
  );
};
