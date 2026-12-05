import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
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
  toSourceBin,
} from '../lib/pointCloudIO';
import { LangToggle, useI18n } from '../i18n';
import { useAuth } from '../auth';
import { bevOverlap, classColor } from '../lib/geometry';
import { DEFAULT_AUTO_LABEL, autoLabelScene } from '../lib/autoLabel';
import { applyFrameEdit, nextTrackId } from '../lib/tracks';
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


  const [colorMode, setColorMode] = useState<ColorMode>('cinema');
  const [cameraPreset, setCameraPreset] = useState<CameraPreset>('ego3d');
  const [pointSize, setPointSize] = useState<number>(0.16);
  const [weather, setWeather] = useState<WeatherSim>({ ...DEFAULT_WEATHER, spray: true, animateRain: true });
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
  const [autoThreshold, setAutoThreshold] = useState<number>(
    () => {
      const v = Number(localStorage.getItem('lidarsynthv.autoLabelThr') ?? NaN);
      return Number.isFinite(v) ? Math.min(0.5, Math.max(0, v)) : DEFAULT_AUTO_LABEL.scoreThreshold;
    },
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
  // Track cuboids are propagated / interpolated over the other frames of the dataset
  const setSceneAnnotations = useCallback(
    (boxes: Box3D[]) => setAnnoStore((s) => applyFrameEdit(s, frameOrder, sceneKey, boxes)),
    [frameOrder, sceneKey],
  );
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
          added.push(await readPointCloudFile(clouds[i], { forward: 'y', binLayout: 'auto' }));
        } catch (err) {
          errors.push(err instanceof Error ? err.message : String(err));
        }
      }
      // Pair label files by name: <frame>.json or <frame>_cuboids.json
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
      setDatasetBusy('');
      setDatasetMsg(
        t(
          `Loaded ${added.length} frame(s)${paired ? `, ${paired} label file(s)` : ''}${errors.length ? ` · ${errors.length} error(s): ${errors[0]}` : ''}`,
          `Đã nạp ${added.length} frame${paired ? `, ${paired} file label` : ''}${errors.length ? ` · ${errors.length} lỗi: ${errors[0]}` : ''}`,
        ),
      );
    },
    [t, uploaded],
  );

  const importLabelsForActive = useCallback(
    async (files: File[]) => {
      if (!activeFrame || !files[0]) return;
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
    const files: { path: string; data: Uint8Array | string }[] = [];
    const frames: unknown[] = [];
    for (let i = 0; i < uploaded.length; i++) {
      const f = uploaded[i];
      setDatasetBusy(t(`Simulating rain ${i + 1}/${uploaded.length}: ${f.name}`, `Đang mô phỏng mưa ${i + 1}/${uploaded.length}: ${f.name}`));
      await tick();
      const boxes = annoStore[f.id] ?? [];
      const sim = buildCloud({ buf: f.buffer, colorMode: 'cinema', weather, inserted: [], sprayBoxes: boxes, emitRaw: true });
      files.push({ path: `velodyne_rain/${f.name}.bin`, data: toSourceBin(sim.raw!, f.forward) });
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
        };
      });
      files.push({
        path: `labels/${f.name}.json`,
        data: JSON.stringify(
          { format: 'LiDARSynthV-cuboid-v1', frame: f.name, forward_axis: f.forward, weather, objects },
          null,
          2,
        ),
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
      });
    }
    files.unshift({
      path: 'manifest.json',
      data: JSON.stringify(
        {
          generator: 'LiDARSynthV Studio',
          created: new Date().toISOString(),
          weather,
          point_format: 'float32 × 5: x, y, z, intensity (0..1), label (0 scene · 2 inserted · 3 rain backscatter · 4 tire spray)',
          coordinate_system: 'Each frame keeps the axes of its source file (see labels/*.json forward_axis); metres; yaw in radians CCW from +x',
          frames,
        },
        null,
        2,
      ),
    });
    setDatasetBusy(t('Packing .zip…', 'Đang đóng gói .zip…'));
    await tick();
    downloadBlob(buildZip(files), `lidarsynthv_rain_${weather.rainMmH}mmh_${uploaded.length}frames.zip`);
    setDatasetBusy('');
    setDatasetMsg(
      t(
        `Exported ${uploaded.length} rainy frames (${weather.rainMmH} mm/h) + labels`,
        `Đã xuất ${uploaded.length} frame mưa (${weather.rainMmH} mm/h) + label`,
      ),
    );
  }, [annoStore, t, uploaded, weather]);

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
    const labels = [...names].sort().map((name) => ({ name, color: classColor(name), type: 'any', attributes: [] }));
    downloadBlob(new Blob([JSON.stringify(labels, null, 2)], { type: 'application/json' }), 'cvat_labels.json');
    setDatasetMsg(t(`Exported ${labels.length} labels: ${[...names].join(', ')}`, `Đã xuất ${labels.length} nhãn: ${[...names].join(', ')}`));
  }, [annoStore, t, uploaded]);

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
      cvatFrames.push({ name: f.name, points: sim.raw!, boxes });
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
      generator: 'LiDARSynthV Studio (CVAT export)',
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
    const zip = buildDatasetZip(cvatFormat, cvatFrames, { pointFormat: cvatPointFormat, report });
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
  }, [annoStore, cvatFormat, cvatName, cvatPointFormat, t, uploaded, weather]);

  const removeFrame = useCallback(
    (id: string) => {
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
      <div className="flex justify-between text-[11px] font-mono-tech text-[#a2a9b0]">
        <span>{label}</span>
        <span className="text-white">{display}</span>
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="w-full accent-[#00E0FF]"
      />
    </div>
  );

  const toggle = (label: string, value: boolean, onChange: (v: boolean) => void) => (
    <button
      onClick={() => onChange(!value)}
      className={`py-1 px-2 rounded-sm text-[11px] font-mono-tech border cursor-pointer ${
        value ? 'bg-[#00E0FF]/15 border-[#00E0FF] text-[#00E0FF]' : 'bg-[#121619] border-[#343a3f] text-[#a2a9b0] hover:text-white'
      }`}
    >
      {value ? '● ' : '○ '}
      {label}
    </button>
  );

  return (
    <div className="h-screen w-screen flex flex-col bg-[#121619] text-slate-100 overflow-hidden select-none">
      {cvatDialog && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/60" onClick={() => setCvatDialog(false)}>
          <div
            className="w-[440px] max-w-[92vw] rounded-md bg-[#1a1f22] border border-[#343a3f] p-5 text-sm text-slate-200 shadow-xl select-text"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between mb-4">
              <span className="font-semibold text-white">
                {t(`Export ${uploaded.length} frame(s) as a CVAT dataset`, `Xuất ${uploaded.length} frame thành dataset CVAT`)}
              </span>
              <button onClick={() => setCvatDialog(false)} className="text-[#a2a9b0] hover:text-white cursor-pointer">
                ✕
              </button>
            </div>
            <label className="block text-xs mb-1">
              <span className="text-red-400">*</span> Export format
            </label>
            <select
              value={cvatFormat}
              onChange={(e) => setCvatFormat(e.target.value as CvatDatasetFormat)}
              className="w-full mb-1 px-2 py-1.5 rounded-sm bg-[#121619] border border-[#343a3f] text-xs text-white"
            >
              {CVAT_DATASET_FORMATS.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.label}
                </option>
              ))}
            </select>
            <p className="text-[10px] text-[#a2a9b0] mb-3">{CVAT_DATASET_FORMATS.find((f) => f.id === cvatFormat)?.note}</p>
            <label className="block text-xs mb-1">{t('Point cloud file', 'File point cloud')}</label>
            <select
              value={cvatFormat === 'kitti_raw' ? cvatPointFormat : 'pcd'}
              disabled={cvatFormat !== 'kitti_raw'}
              onChange={(e) => setCvatPointFormat(e.target.value as CvatPointFormat)}
              className="w-full mb-3 px-2 py-1.5 rounded-sm bg-[#121619] border border-[#343a3f] text-xs text-white disabled:opacity-50"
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
                className="flex-1 px-2 py-1.5 rounded-sm bg-[#121619] border border-[#343a3f] text-xs text-white"
              />
              <span className="text-xs text-[#a2a9b0]">.zip</span>
            </div>
            <div className="flex justify-end gap-2">
              <button
                onClick={() => setCvatDialog(false)}
                className="px-3 py-1.5 rounded-sm bg-[#21272a] border border-[#343a3f] text-xs cursor-pointer"
              >
                Cancel
              </button>
              <button
                onClick={() => {
                  setCvatDialog(false);
                  void exportCvat();
                }}
                className="px-4 py-1.5 rounded-sm bg-[#00E0FF] hover:bg-[#38e8ff] text-black font-semibold text-xs cursor-pointer"
              >
                OK
              </button>
            </div>
          </div>
        </div>
      )}
      {/* TOP CHROME BAR */}
      <header className="h-11 shrink-0 bg-[#121619] border-b border-[#343a3f] px-3 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <button
            onClick={onBackLanding}
            className="flex items-center gap-1.5 px-2.5 py-1 rounded-sm text-xs text-[#a2a9b0] hover:text-white hover:bg-[#21272a] border border-transparent hover:border-[#343a3f] transition-colors cursor-pointer"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            {t('Home', 'Trang chủ')}
          </button>
          <span className="h-4 w-px bg-[#343a3f]" />
          <div className="flex items-center gap-1.5 font-display font-semibold text-sm tracking-[-0.03em] truncate">
            <img src="/brand/logo-wordmark.png" alt="LiDARSynthV" className="h-6 w-auto shrink-0 select-none" draggable={false} />
            <span className="text-[11px] font-mono-tech font-normal text-[#a2a9b0] px-1.5 py-0.5 rounded-sm bg-[#21272a] border border-[#343a3f]">
              STUDIO
            </span>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <LangToggle variant="studio" />
          <span className="h-4 w-px bg-[#343a3f]" />
          <div
            className="hidden sm:flex items-center gap-1.5 text-xs text-[#a2a9b0] max-w-[160px]"
            title={user ? `${user.full_name} <${user.email}>` : undefined}
          >
            <UserCircle2 className="w-4 h-4 shrink-0 text-[#00E0FF]" />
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
            className="px-2.5 py-1 rounded-sm text-xs text-[#a2a9b0] hover:text-white hover:bg-[#21272a] border border-[#343a3f] flex items-center gap-1.5 cursor-pointer disabled:opacity-60 disabled:cursor-wait"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span className="hidden md:inline">{t('Sign out', 'Đăng xuất')}</span>
          </button>
        </div>
      </header>

      <div className="flex-1 flex min-h-0 overflow-hidden">
        {/* LEFT INSPECTOR SIDEBAR */}
          <aside
            className={`shrink-0 bg-[#121619] border-r border-[#343a3f] flex flex-col transition-all duration-200 ${
              sidebarOpen ? 'w-72' : 'w-9'
            }`}
          >
            <div className="h-9 px-2.5 border-b border-[#343a3f] flex items-center justify-between">
              {sidebarOpen && (
                <span className="text-[11px] font-mono-tech uppercase tracking-wider text-[#a2a9b0] flex items-center gap-1.5">
                  <Sliders className="w-3 h-3 text-[#00E0FF]" />
                  {t('Scene & Physics Controls', 'Điều khiển Scene & Vật lý')}
                </span>
              )}
              <button
                onClick={() => setSidebarOpen((v) => !v)}
                className="p-1 text-[#a2a9b0] hover:text-white cursor-pointer"
                title={sidebarOpen ? t('Collapse sidebar', 'Thu gọn thanh bên') : t('Expand sidebar', 'Mở rộng thanh bên')}
              >
                {sidebarOpen ? <ChevronLeft className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
              </button>
            </div>

            {sidebarOpen && (
              <div className="flex-1 overflow-y-auto p-3 space-y-4">
                  <DatasetPanel
                    frames={uploaded}
                    activeId={activeUpload}
                    labelCounts={Object.fromEntries(uploaded.map((f) => [f.id, annoStore[f.id]?.length ?? 0]))}
                    onFiles={handleFiles}
                    onImportLabels={importLabelsForActive}
                    onSelect={setActiveUpload}
                    onRemove={removeFrame}
                    onAutoLabelAll={autoLabelAll}
                    onExport={exportDataset}
                    onExportCvat={() => setCvatDialog(true)}
                    onExportLabels={exportCvatLabels}
                    busy={datasetBusy}
                    message={datasetMsg}
                  />

                {/* Weather simulation */}
                <div className="p-3 rounded-sm bg-[#21272a] border border-[#343a3f] space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-mono-tech text-slate-200 flex items-center gap-1.5">
                      <CloudRain className="w-3.5 h-3.5 text-[#00E0FF]" />
                      Weather Simulation
                    </span>
                    <span className="text-xs font-mono-tech font-semibold text-[#00E0FF]">{weather.rainMmH} mm/h</span>
                  </div>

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
                        className="py-1 rounded-sm text-[10px] font-mono-tech border border-[#343a3f] bg-[#121619] text-[#a2a9b0] hover:text-white hover:border-[#00E0FF]/60 cursor-pointer"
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
                  {slider('Backscatter', weather.backscatter, `${Math.round(weather.backscatter * 100)}%`, 0, 1, 0.05, (v) =>
                    setW({ backscatter: v }),
                  )}
                  {slider(t('Sensor max range', 'Tầm xa tối đa của Sensor'), weather.maxRange, `${weather.maxRange} m`, 20, 100, 5, (v) =>
                    setW({ maxRange: v }),
                  )}
                  <div className="grid grid-cols-2 gap-1.5">
                    {toggle(t('Tire spray', 'Bụi nước bánh xe'), weather.spray, (v) => setW({ spray: v }))}
                    {toggle(t('Falling rain', 'Hạt mưa rơi'), weather.animateRain, (v) => setW({ animateRain: v }))}
                  </div>

                  <div className="pt-1.5 border-t border-[#343a3f] grid grid-cols-2 gap-x-2 gap-y-0.5 text-[10px] font-mono-tech">
                    <span className="text-[#a2a9b0]">α ({t('extinction', 'suy hao')})</span>
                    <span className="text-right text-white">{alpha.toFixed(4)} /m</span>
                    <span className="text-[#a2a9b0]">{t('Half-power range', 'Tầm còn 50% tín hiệu')}</span>
                    <span className="text-right text-[#00E0FF]">{effRange.toFixed(0)} m</span>
                  </div>
                </div>

                {/* Rendering options */}
                <div className="p-3 rounded-sm bg-[#21272a] border border-[#343a3f] space-y-3">
                  <div className="text-[10px] font-mono-tech uppercase tracking-wider text-[#a2a9b0]">
                    {t('Point Cloud Palette', 'Bảng màu Point Cloud')}
                  </div>
                  <div className="grid grid-cols-2 gap-1.5">
                    {(['cinema', 'physics', 'intensity', 'height'] as ColorMode[]).map((m) => (
                      <button
                        key={m}
                        onClick={() => setColorMode(m)}
                        className={`py-1.5 px-2 rounded-sm text-[11px] font-mono-tech capitalize border cursor-pointer ${
                          colorMode === m
                            ? 'bg-[#00E0FF]/15 border-[#00E0FF] text-[#00E0FF]'
                            : 'bg-[#121619] border-[#343a3f] text-[#a2a9b0] hover:text-white'
                        }`}
                      >
                        {t(m, ({ cinema: 'điện ảnh', physics: 'vật lý', intensity: 'intensity', height: 'độ cao' } as Record<ColorMode, string>)[m])}
                      </button>
                    ))}
                  </div>

                  {slider(t('Point Size', 'Kích thước điểm'), pointSize, pointSize.toFixed(2), 0.08, 0.3, 0.01, setPointSize)}
                </div>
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
            <div className="absolute inset-0 z-30 bg-[#00E0FF]/10 border-2 border-dashed border-[#00E0FF] flex items-center justify-center pointer-events-none">
              <div className="px-4 py-3 rounded-sm bg-[#121619] border border-[#00E0FF] text-sm font-mono-tech text-[#00E0FF]">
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
              autoThreshold={autoThreshold}
              onAutoThreshold={updateAutoThreshold}
            />

          </>
          ) : (
            <div className="flex-1 flex items-center justify-center p-6">
              <div className="max-w-md w-full flex flex-col items-center text-center gap-3 px-6 py-10 rounded-sm border-2 border-dashed border-[#343a3f]">
                <UploadCloud className="w-10 h-10 text-[#00E0FF]" />
                <div className="text-sm font-semibold text-white">
                  {t('No point cloud loaded', 'Chưa có point cloud nào')}
                </div>
                <p className="text-xs text-[#a2a9b0] leading-relaxed">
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
                  className="px-3 py-1.5 rounded-sm bg-[#00E0FF] hover:bg-[#38e8ff] text-black font-semibold text-xs flex items-center gap-1.5 cursor-pointer disabled:opacity-60 disabled:cursor-wait"
                >
                  <UploadCloud className="w-3.5 h-3.5" />
                  {datasetBusy || t('Upload files', 'Tải file lên')}
                </button>
              </div>
            </div>
          )}

          {/* BOTTOM TIMELINE & CAMERA BAR */}
          {activeFrame && (
            <div className="h-11 shrink-0 bg-[#121619] border-t border-[#343a3f] px-3 flex items-center justify-between gap-4">
              <div className="flex items-center gap-2 min-w-0 flex-1">
                <button
                  onClick={() => stepScene(-1)}
                  className="p-1.5 rounded-sm bg-[#21272a] hover:bg-[#2c3438] border border-[#343a3f] text-slate-200 cursor-pointer"
                  title={`${t('Previous scene', 'Scene trước')} (D)`}
                >
                  <SkipBack className="w-3.5 h-3.5" />
                </button>
                <button
                  onClick={() => setAutoPlayScenes((v) => !v)}
                  className="p-1.5 rounded-sm bg-[#00E0FF] hover:bg-[#38e8ff] text-black cursor-pointer"
                  title={`${autoPlayScenes ? t('Pause scene cycle', 'Dừng chuyển scene') : t('Auto-cycle scenes', 'Tự động chuyển scene')} (Space)`}
                >
                  {autoPlayScenes ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                </button>
                <button
                  onClick={() => stepScene(1)}
                  className="p-1.5 rounded-sm bg-[#21272a] hover:bg-[#2c3438] border border-[#343a3f] text-slate-200 cursor-pointer"
                  title={`${t('Next scene', 'Scene tiếp theo')} (F)`}
                >
                  <SkipForward className="w-3.5 h-3.5" />
                </button>

                <span className="text-[11px] font-mono-tech text-[#a2a9b0] truncate">
                  {t('Dataset', 'Dataset')} {uploaded.findIndex((f) => f.id === activeFrame.id) + 1}/{uploaded.length} ·{' '}
                  <span className="text-slate-200">{activeFrame.name}</span>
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
                          ? 'bg-[#21272a] border-[#00E0FF] text-[#00E0FF]'
                          : 'bg-transparent border-[#343a3f] text-[#a2a9b0] hover:text-white'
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
