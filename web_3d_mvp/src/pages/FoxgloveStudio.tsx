import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  Columns2,
  Box,
  FileJson,
  BarChart3,
  Film,
  Download,
  Copy,
  Check,
  Plus,
  RotateCcw,
  Play,
  Pause,
  SkipBack,
  SkipForward,
  Sliders,
  Eye,
  CloudRain,
  ChevronLeft,
  ChevronRight,
  PenSquare,
  LogOut,
  UserCircle2,
  MousePointer2,
  Bike,
  User,
  Car,
  SquareDashedMousePointer,
  Trash2,
} from 'lucide-react';
import { LidarViewport, type CameraSyncState } from '../components/LidarViewport';
import { RoiDashboard } from '../components/RoiDashboard';
import { AnnotationWorkspace } from '../components/AnnotationWorkspace';
import { DatasetPanel } from '../components/DatasetPanel';
import { synthesizePointCloud } from '../utils/clientPhysics';
import {
  type BinLayout,
  type ForwardAxis,
  type UploadedFrame,
  boxToSource,
  buildZip,
  downloadBlob,
  parseCuboidJson,
  readPointCloudFile,
  toSourceBin,
} from '../lib/pointCloudIO';
import { REAL_DEMO_SCENES } from '../data/realMetrics';
import { LangToggle, useI18n } from '../i18n';
import { useAuth } from '../auth';
import { bevOverlap, classColor, findFreePlacement, getGround, matchDetections } from '../lib/geometry';
import { DEFAULT_AUTO_LABEL, autoLabelScene } from '../lib/autoLabel';
import {
  buildCloud,
  DEFAULT_WEATHER,
  WEATHER_PRESETS,
  extinction,
  halfPowerRange,
  type CloudStats,
  type WeatherSim,
} from '../lib/weather';
import type { Box3D, CameraPreset, ColorMode, DetectorView, SceneManifest, StudioTool } from '../types';

export type StudioTab = '3d' | 'split' | 'annotate' | 'json' | 'roi';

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

const tick = () => new Promise((res) => setTimeout(res, 0));

interface FoxgloveStudioProps {
  initialTab?: StudioTab;
  onBackLanding: () => void;
  onOpenVideo: () => void;
}

export const FoxgloveStudio: React.FC<FoxgloveStudioProps> = ({ initialTab = 'split', onBackLanding, onOpenVideo }) => {
  const { t } = useI18n();
  const { user, logout } = useAuth();
  const [loggingOut, setLoggingOut] = useState<boolean>(false);
  const [activeTab, setActiveTab] = useState<StudioTab>(initialTab);
  const [sceneIdx, setSceneIdx] = useState<number>(0);
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(true);

  const [manifest, setManifest] = useState<SceneManifest | null>(null);
  const [pointsBuffer, setPointsBuffer] = useState<Float32Array | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [colorMode, setColorMode] = useState<ColorMode>('cinema');
  const [detectorView, setDetectorView] = useState<DetectorView>('compare');
  const [cameraPreset, setCameraPreset] = useState<CameraPreset>('ego3d');
  const [pointSize, setPointSize] = useState<number>(0.16);
  const [weather, setWeather] = useState<WeatherSim>({ ...DEFAULT_WEATHER, spray: true, animateRain: true });
  const [cloudStats, setCloudStats] = useState<CloudStats | null>(null);
  const [extraBoxes, setExtraBoxes] = useState<Box3D[]>([]);
  const [injectNotice, setInjectNotice] = useState<string>('');

  // Interactive Synth & Draw placement tool (3D Viewport tab only)
  const [activeTool, setActiveTool] = useState<StudioTool>('orbit');
  const [selectedBoxId, setSelectedBoxId] = useState<string | null>(null);
  const [autoPlayScenes, setAutoPlayScenes] = useState<boolean>(false);
  const [copiedJson, setCopiedJson] = useState<boolean>(false);
  const [annoStore, setAnnoStore] = useState<Record<string, Box3D[]>>({});

  // User-uploaded dataset
  const [uploaded, setUploaded] = useState<UploadedFrame[]>([]);
  const [activeUpload, setActiveUpload] = useState<string | null>(null);
  const [uploadForward, setUploadForward] = useState<ForwardAxis>('y');
  const [binLayout, setBinLayout] = useState<BinLayout>('auto');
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

  const [leftSyncCam, setLeftSyncCam] = useState<CameraSyncState | null>(null);
  const [rightSyncCam, setRightSyncCam] = useState<CameraSyncState | null>(null);

  const currentSceneMeta = REAL_DEMO_SCENES[sceneIdx];
  const setW = (patch: Partial<WeatherSim>) => setWeather((w) => ({ ...w, ...patch }));

  // Load selected real binary + JSON manifest from /real_demo_assets/
  useEffect(() => {
    if (activeFrame) {
      setManifest(frameManifest(activeFrame));
      setPointsBuffer(activeFrame.buffer);
      setExtraBoxes([]);
      setSelectedBoxId(null);
      setInjectNotice('');
      setLoadError(null);
      setLoading(false);
      return;
    }
    let cancelled = false;
    async function fetchScene() {
      setLoading(true);
      setLoadError(null);
      try {
        const base = `/real_demo_assets/${currentSceneMeta.folder}`;
        const rJ = await fetch(`${base}/${currentSceneMeta.id}.json`);
        if (!rJ.ok) throw new Error(`HTTP ${rJ.status} loading ${currentSceneMeta.id}.json`);
        const meta: SceneManifest = await rJ.json();
        const rB = await fetch(`${base}/${meta.binary_file}`);
        if (!rB.ok) throw new Error(`HTTP ${rB.status} loading ${meta.binary_file}`);
        const buf = await rB.arrayBuffer();
        if (!cancelled) {
          setManifest(meta);
          setPointsBuffer(new Float32Array(buf));
          setWeather((w) => ({ ...w, rainMmH: currentSceneMeta.rainMmH }));
          setExtraBoxes([]);
          setSelectedBoxId(null);
          setInjectNotice('');
          setLoading(false);
        }
      } catch (err) {
        if (!cancelled) {
          setLoadError(err instanceof Error ? err.message : 'Failed to load scene');
          setLoading(false);
        }
      }
    }
    fetchScene();
    return () => {
      cancelled = true;
    };
  }, [currentSceneMeta, activeFrame]);

  useEffect(() => {
    if (!autoPlayScenes) return;
    const id = window.setInterval(() => setSceneIdx((prev) => (prev + 1) % REAL_DEMO_SCENES.length), 4500);
    return () => window.clearInterval(id);
  }, [autoPlayScenes]);

  // Synth & Draw: ESC returns to Orbit immediately, Delete/Backspace removes the selected object
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setActiveTool('orbit');
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && selectedBoxId) {
        const tag = (e.target as HTMLElement)?.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA') return;
        setExtraBoxes((prev) => prev.filter((b) => b.id !== selectedBoxId));
        setSelectedBoxId(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectedBoxId]);

  // Leaving the 3D Viewport tab always drops back to Orbit so a stray tool isn't left armed
  useEffect(() => {
    if (activeTab !== '3d') setActiveTool('orbit');
  }, [activeTab]);

  // Insert a VN road actor: collision-free, ground-aligned, ray-cast returns + occlusion
  const injectVnActor = (cls: 'motorbike' | 'pedestrian' | 'car') => {
    if (!pointsBuffer || !manifest) return;
    const ground = getGround(pointsBuffer);
    const existing = [...manifest.gt_boxes, ...extraBoxes];
    const id = `live_${cls}_${extraBoxes.length + 1}`;
    const placed = findFreePlacement(pointsBuffer, ground, cls, existing, extraBoxes.length + 1, id);
    if (!placed) {
      setInjectNotice(t('No free, ground-supported spot found near the road', 'Không tìm được chỗ trống có mặt đường đỡ'));
      return;
    }
    setExtraBoxes((prev) => [...prev, placed]);
    setInjectNotice(
      t(
        `Placed at (${placed.cx.toFixed(1)}, ${placed.cy.toFixed(1)}) m · ground z ${(placed.cz - placed.dz / 2).toFixed(2)} m`,
        `Đã đặt tại (${placed.cx.toFixed(1)}, ${placed.cy.toFixed(1)}) m · mặt đất z ${(placed.cz - placed.dz / 2).toFixed(2)} m`,
      ),
    );
  };

  // Click-to-place VN actor directly on the 3D road (Synth & Draw tool)
  const handlePlaceObject = useCallback((cls: 'motorbike' | 'pedestrian' | 'car', x: number, y: number) => {
    const dims =
      cls === 'motorbike'
        ? { dx: 2.0, dy: 0.85, dz: 1.52 }
        : cls === 'pedestrian'
          ? { dx: 0.7, dy: 0.7, dz: 1.72 }
          : { dx: 4.5, dy: 1.95, dz: 1.6 };
    const id = `synth_${cls}_${Date.now().toString(36).slice(-4)}`;
    const newBox: Box3D = {
      id,
      class: cls,
      cx: x,
      cy: y,
      cz: Number((-1.75 + dims.dz * 0.5).toFixed(2)),
      dx: dims.dx,
      dy: dims.dy,
      dz: dims.dz,
      yaw: 0,
      source: 'live_inserted',
      score: 1.0,
    };
    setExtraBoxes((prev) => [...prev, newBox]);
    setSelectedBoxId(id);
  }, []);

  // Drag-to-draw a custom 3D bounding box directly on the 3D road (Synth & Draw tool)
  const handleDrawBoxComplete = useCallback((rect: { cx: number; cy: number; dx: number; dy: number }) => {
    const cls: 'motorbike' | 'pedestrian' | 'car' =
      rect.dx * rect.dy < 1.0 ? 'pedestrian' : rect.dx * rect.dy < 3.2 ? 'motorbike' : 'car';
    const dz = cls === 'pedestrian' ? 1.72 : cls === 'motorbike' ? 1.52 : 1.65;
    const id = `drawn_${cls}_${Date.now().toString(36).slice(-4)}`;
    const newBox: Box3D = {
      id,
      class: cls,
      cx: rect.cx,
      cy: rect.cy,
      cz: Number((-1.75 + dz * 0.5).toFixed(2)),
      dx: rect.dx,
      dy: rect.dy,
      dz,
      yaw: 0,
      source: 'live_inserted',
      score: 1.0,
    };
    setExtraBoxes((prev) => [...prev, newBox]);
    setSelectedBoxId(id);
  }, []);

  const deleteExtraBox = (id: string) => {
    setExtraBoxes((prev) => prev.filter((b) => b.id !== id));
    if (selectedBoxId === id) setSelectedBoxId(null);
  };

  // Export the synthesized .bin point cloud (shares the Weather Simulation panel's settings)
  const handleExportBin = () => {
    if (!pointsBuffer) return;
    const synth = synthesizePointCloud(pointsBuffer, extraBoxes, {
      rainMmH: weather.rainMmH,
      wetRoadLevel: weather.wetRoad,
      enableSpray: weather.spray,
      enableOcclusion: true,
    });
    const blob = new Blob([synth.buffer as ArrayBuffer], { type: 'application/octet-stream' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const baseName = manifest?.scene_id ?? 'custom_scene';
    a.href = url;
    a.download = `${baseName}_rain${weather.rainMmH}mmh_lidarsynthv.bin`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const sceneKey = activeFrame?.id ?? currentSceneMeta.id;
  const sceneTitle = activeFrame ? activeFrame.name : t(currentSceneMeta.title, currentSceneMeta.titleVi);
  const sceneAnnotations = annoStore[sceneKey] ?? [];
  const setSceneAnnotations = useCallback(
    (boxes: Box3D[]) => setAnnoStore((s) => ({ ...s, [sceneKey]: boxes })),
    [sceneKey],
  );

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
          added.push(await readPointCloudFile(clouds[i], { forward: uploadForward, binLayout }));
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
        setActiveTab('annotate');
      }
      setDatasetBusy('');
      setDatasetMsg(
        t(
          `Loaded ${added.length} frame(s)${paired ? `, ${paired} label file(s)` : ''}${errors.length ? ` · ${errors.length} error(s): ${errors[0]}` : ''}`,
          `Đã nạp ${added.length} frame${paired ? `, ${paired} file label` : ''}${errors.length ? ` · ${errors.length} lỗi: ${errors[0]}` : ''}`,
        ),
      );
    },
    [binLayout, t, uploadForward, uploaded],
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

  const removeFrame = useCallback(
    (id: string) => {
      setUploaded((u) => u.filter((f) => f.id !== id));
      setAnnoStore((s) => {
        const n = { ...s };
        delete n[id];
        return n;
      });
      if (activeUpload === id) setActiveUpload(null);
    },
    [activeUpload],
  );

  const stepScene = (dir: 1 | -1) => {
    if (activeFrame && uploaded.length) {
      const i = uploaded.findIndex((f) => f.id === activeFrame.id);
      setActiveUpload(uploaded[(i + dir + uploaded.length) % uploaded.length].id);
      return;
    }
    setSceneIdx((prev) => (prev + dir + REAL_DEMO_SCENES.length) % REAL_DEMO_SCENES.length);
  };

  const exportPayload = useMemo(() => {
    if (!manifest) return '';
    return JSON.stringify(
      {
        engine: 'LiDARSynthV_Studio_v2.1',
        scene_id: manifest.scene_id,
        weather,
        num_points_raw: manifest.num_points,
        counts: {
          gt_boxes: manifest.gt_boxes.length + extraBoxes.length,
          pred_e0: manifest.pred_e0.length,
          pred_e5_v2: manifest.pred_e5.length + extraBoxes.length,
          live_injected_vn_actors: extraBoxes.length,
          manual_cuboids: sceneAnnotations.length,
        },
        live_injected_boxes: extraBoxes,
        manual_cuboids: sceneAnnotations,
        pred_e5_v2_boxes: manifest.pred_e5.slice(0, 20),
        gt_boxes_preview: manifest.gt_boxes.slice(0, 20),
      },
      null,
      2,
    );
  }, [manifest, weather, extraBoxes, sceneAnnotations]);

  const handleDownloadJson = () => {
    if (!exportPayload || !manifest) return;
    const blob = new Blob([exportPayload], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${manifest.scene_id}_lidarsynthv_autolabels.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleCopyJson = async () => {
    if (!exportPayload) return;
    try {
      await navigator.clipboard.writeText(exportPayload);
      setCopiedJson(true);
      setTimeout(() => setCopiedJson(false), 1800);
    } catch {
      // ignore clipboard errors in headless browsers
    }
  };

  const handleLeftCameraMove = useCallback((cam: CameraSyncState) => setRightSyncCam(cam), []);
  const handleRightCameraMove = useCallback((cam: CameraSyncState) => setLeftSyncCam(cam), []);

  // Proper detection metrics (nuScenes 2 m centre-distance matching)
  const metrics = useMemo(() => {
    const gt = manifest?.gt_boxes ?? [];
    const allGt = [...gt, ...extraBoxes];
    const m0 = matchDetections(manifest?.pred_e0 ?? [], gt);
    const m5 = matchDetections([...(manifest?.pred_e5 ?? []), ...extraBoxes], allGt);
    const byClass: Record<string, number> = { car: 0, motorbike: 0, pedestrian: 0 };
    m5.tp.forEach(({ pred }) => {
      byClass[pred.class] = (byClass[pred.class] ?? 0) + 1;
    });
    return { gt: gt.length, allGt: allGt.length, m0, m5, byClass };
  }, [manifest, extraBoxes]);

  const is3dTab = activeTab === '3d' || activeTab === 'split' || activeTab === 'annotate';
  const alpha = extinction(weather);
  const effRange = halfPowerRange(weather);

  const tabs = [
    { id: 'split' as const, label: t('Split E0 vs E5', 'So sánh E0 vs E5'), icon: Columns2 },
    { id: '3d' as const, label: '3D Viewport', icon: Box },
    { id: 'annotate' as const, label: t('3D Labeling', 'Label 3D'), icon: PenSquare },
    { id: 'json' as const, label: 'Auto-Labels JSON', icon: FileJson },
    { id: 'roi' as const, label: 'Benchmark & ROI', icon: BarChart3 },
  ];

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

        <nav className="flex items-center gap-1 bg-black/40 p-0.5 rounded-sm border border-[#343a3f]">
          {tabs.map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                onClick={() => setActiveTab(tab.id)}
                title={tab.label}
                className={`px-2.5 py-1 rounded-sm text-xs font-medium flex items-center gap-1.5 transition-colors cursor-pointer ${
                  active ? 'bg-[#21272a] text-white border border-[#343a3f]' : 'text-[#a2a9b0] hover:text-white border border-transparent'
                }`}
              >
                <Icon className={`w-3.5 h-3.5 ${active ? 'text-[#00E0FF]' : ''}`} />
                <span className="hidden lg:inline">{tab.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="flex items-center gap-2">
          <LangToggle variant="studio" />
          <button
            onClick={onOpenVideo}
            className="px-2.5 py-1 rounded-sm bg-[#21272a] hover:bg-[#2c3438] border border-[#343a3f] text-xs text-[#00E0FF] font-mono-tech flex items-center gap-1.5 cursor-pointer"
          >
            <Film className="w-3.5 h-3.5" />
            <span className="hidden md:inline">{t('60s Film', 'Phim 60s')}</span>
          </button>
          <button
            onClick={handleDownloadJson}
            className="px-2.5 py-1 rounded-sm bg-[#00E0FF] hover:bg-[#38e8ff] text-black font-semibold text-xs flex items-center gap-1.5 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            <span className="hidden md:inline">{t('Export JSON', 'Xuất JSON')}</span>
          </button>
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
        {activeTab !== 'roi' && (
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
                {activeTab === 'annotate' && (
                  <DatasetPanel
                    frames={uploaded}
                    activeId={activeUpload}
                    labelCounts={Object.fromEntries(uploaded.map((f) => [f.id, annoStore[f.id]?.length ?? 0]))}
                    forward={uploadForward}
                    onForward={setUploadForward}
                    binLayout={binLayout}
                    onBinLayout={setBinLayout}
                    onFiles={handleFiles}
                    onImportLabels={importLabelsForActive}
                    onSelect={setActiveUpload}
                    onRemove={removeFrame}
                    onAutoLabelAll={autoLabelAll}
                    onExport={exportDataset}
                    busy={datasetBusy}
                    message={datasetMsg}
                  />
                )}
                {/* Scene list (hidden on the 3D Labeling tab, which uses the dataset panel) */}
                {activeTab !== 'annotate' && (
                  <div className="space-y-2">
                    <div className="text-[10px] font-mono-tech uppercase tracking-wider text-[#a2a9b0]">
                      {t('Real Singapore LiDAR Scenes (8)', 'Scene LiDAR thật Singapore (8)')}
                    </div>
                    <div className="space-y-1">
                      {REAL_DEMO_SCENES.map((s, idx) => {
                        const selected = !activeFrame && idx === sceneIdx;
                        const nAnno = annoStore[s.id]?.length ?? 0;
                        return (
                          <button
                            key={s.id}
                            onClick={() => {
                              setActiveUpload(null);
                              setSceneIdx(idx);
                            }}
                            className={`w-full text-left px-2.5 py-2 rounded-sm border transition-colors cursor-pointer ${
                              selected
                                ? 'bg-[#21272a] border-[#00E0FF]/70 text-white'
                                : 'bg-[#171c20] border-[#343a3f]/60 text-[#a2a9b0] hover:text-white hover:border-[#343a3f]'
                            }`}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-xs font-medium truncate">{t(s.title, s.titleVi)}</span>
                              {nAnno > 0 ? (
                                <span className="text-[10px] font-mono-tech text-amber-300 shrink-0">{nAnno} ▣</span>
                              ) : s.vnGain !== undefined ? (
                                <span className="text-[10px] font-mono-tech text-[#00FF66] shrink-0">+{s.vnGain} VRU</span>
                              ) : (
                                <span className="text-[10px] font-mono-tech text-[#00E0FF] shrink-0">{s.rainMmH} mm/h</span>
                              )}
                            </div>
                            <div className="text-[10px] text-[#a2a9b0] truncate mt-0.5">{t(s.subtitle, s.subtitleVi)}</div>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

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
                    {cloudStats && (
                      <>
                        <span className="text-[#a2a9b0]">{t('Points kept', 'Điểm giữ lại')}</span>
                        <span className="text-right text-white">
                          {cloudStats.kept.toLocaleString()} / {cloudStats.raw.toLocaleString()}
                        </span>
                        <span className="text-[#a2a9b0]">{t('Lost to rain/fog', 'Mất do mưa/sương')}</span>
                        <span className="text-right text-red-300">{cloudStats.droppedWeather.toLocaleString()}</span>
                        <span className="text-[#a2a9b0]">{t('Lost on wet road', 'Mất trên đường ướt')}</span>
                        <span className="text-right text-red-300">{cloudStats.droppedWetRoad.toLocaleString()}</span>
                        <span className="text-[#a2a9b0]">Backscatter</span>
                        <span className="text-right text-[#f43f5e]">+{cloudStats.backscatter.toLocaleString()}</span>
                        <span className="text-[#a2a9b0]">{t('Spray', 'Bụi nước')}</span>
                        <span className="text-right text-[#c084fc]">+{cloudStats.spray.toLocaleString()}</span>
                        {(cloudStats.inserted > 0 || cloudStats.occluded > 0) && (
                          <>
                            <span className="text-[#a2a9b0]">{t('Inserted / occluded', 'Chèn / bị che')}</span>
                            <span className="text-right text-[#00FF66]">
                              +{cloudStats.inserted} / −{cloudStats.occluded}
                            </span>
                          </>
                        )}
                      </>
                    )}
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

                  {activeTab === '3d' && (
                    <div className="space-y-1.5 pt-1">
                      <div className="text-[10px] font-mono-tech uppercase tracking-wider text-[#a2a9b0] flex items-center gap-1">
                        <Eye className="w-3 h-3" /> {t('Detector Overlay', 'Lớp phủ Detector')}
                      </div>
                      <div className="grid grid-cols-2 gap-1.5">
                        {(
                          [
                            { id: 'compare', label: t('Compare', 'So sánh') },
                            { id: 'e5', label: t('E5_v2 Only', 'Chỉ E5_v2') },
                            { id: 'e0', label: t('E0 Only', 'Chỉ E0') },
                            { id: 'gt', label: 'Ground Truth' },
                          ] as { id: DetectorView; label: string }[]
                        ).map((opt) => (
                          <button
                            key={opt.id}
                            onClick={() => setDetectorView(opt.id)}
                            className={`py-1.5 px-2 rounded-sm text-[11px] font-mono-tech border cursor-pointer ${
                              detectorView === opt.id
                                ? 'bg-[#00FF66]/15 border-[#00FF66] text-[#00FF66]'
                                : 'bg-[#121619] border-[#343a3f] text-[#a2a9b0] hover:text-white'
                            }`}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  {slider(t('Point Size', 'Kích thước điểm'), pointSize, pointSize.toFixed(2), 0.08, 0.3, 0.01, setPointSize)}
                </div>

                {/* Object insertion (hidden in labeling mode, which edits its own cuboids) */}
                {activeTab !== 'annotate' && (
                  <div className="p-3 rounded-sm bg-[#21272a] border border-[#343a3f] space-y-2.5">
                    <div className="flex items-center justify-between">
                      <span className="text-[10px] font-mono-tech uppercase tracking-wider text-[#a2a9b0]">
                        {t('VN Actor Injection', 'Object Insertion VN')}
                      </span>
                      {extraBoxes.length > 0 && (
                        <button
                          onClick={() => {
                            setExtraBoxes([]);
                            setSelectedBoxId(null);
                            setInjectNotice('');
                          }}
                          className="text-[10px] font-mono-tech text-red-400 hover:text-red-300 flex items-center gap-1 cursor-pointer"
                        >
                          <RotateCcw className="w-3 h-3" /> {t('Reset', 'Đặt lại')} ({extraBoxes.length})
                        </button>
                      )}
                    </div>
                    <div className="grid grid-cols-3 gap-1.5">
                      {(
                        [
                          ['motorbike', t('Motorbike', 'Xe máy')],
                          ['pedestrian', t('Pedestrian', 'Người đi bộ')],
                          ['car', t('Car', 'Ô tô')],
                        ] as const
                      ).map(([cls, label]) => (
                        <button
                          key={cls}
                          onClick={() => injectVnActor(cls)}
                          disabled={!pointsBuffer}
                          className="py-1.5 px-1 rounded-sm bg-[#121619] hover:bg-[#1a2228] border text-[11px] font-mono-tech flex items-center justify-center gap-1 cursor-pointer disabled:opacity-40"
                          style={{ color: classColor(cls), borderColor: `${classColor(cls)}73` }}
                        >
                          <Plus className="w-3 h-3" /> {label}
                        </button>
                      ))}
                    </div>
                    <p className="text-[10px] text-[#a2a9b0] leading-relaxed">
                      {injectNotice ||
                        t(
                          'Ground Alignment + Collision Detection + ray-cast returns with Occlusion of background points.',
                          'Ground Alignment + Collision Detection + mô phỏng tia LiDAR, có Occlusion các điểm nền phía sau.',
                        )}
                    </p>
                  </div>
                )}

                {/* Synth & Draw: click-to-place / drag-to-draw tool, 3D Viewport tab only */}
                {activeTab === '3d' && (
                  <div className="p-3 rounded-sm bg-[#21272a] border border-[#343a3f] space-y-2.5">
                    <div className="flex items-center justify-between">
                      <span className="text-[10px] font-mono-tech uppercase tracking-wider text-[#a2a9b0]">
                        {t('Synth & Draw Tool', 'Công cụ Synth & Draw')}
                      </span>
                      <button
                        onClick={handleExportBin}
                        disabled={!pointsBuffer}
                        className="text-[10px] font-mono-tech text-[#00FF66] hover:text-[#5dffa0] flex items-center gap-1 cursor-pointer disabled:opacity-40"
                        title={t('Download synthesized LiDAR .bin point cloud', 'Tải xuống point cloud .bin đã tổng hợp')}
                      >
                        <Download className="w-3 h-3" /> .BIN
                      </button>
                    </div>
                    <div className="grid grid-cols-5 gap-1">
                      {(
                        [
                          { id: 'orbit' as const, icon: MousePointer2, title: t('Orbit', 'Quỹ đạo') },
                          { id: 'place_motorbike' as const, icon: Bike, title: t('Place motorbike', 'Đặt xe máy') },
                          { id: 'place_pedestrian' as const, icon: User, title: t('Place pedestrian', 'Đặt người đi bộ') },
                          { id: 'place_car' as const, icon: Car, title: t('Place car', 'Đặt ô tô') },
                          { id: 'draw_box' as const, icon: SquareDashedMousePointer, title: t('Draw 3D box', 'Vẽ box 3D') },
                        ]
                      ).map((tool) => {
                        const Icon = tool.icon;
                        const active = activeTool === tool.id;
                        return (
                          <button
                            key={tool.id}
                            onClick={() => setActiveTool(tool.id)}
                            title={tool.title}
                            className={`py-1.5 rounded-sm flex items-center justify-center border cursor-pointer ${
                              active
                                ? 'bg-[#00E0FF]/15 border-[#00E0FF] text-[#00E0FF]'
                                : 'bg-[#121619] border-[#343a3f] text-[#a2a9b0] hover:text-white'
                            }`}
                          >
                            <Icon className="w-3.5 h-3.5" />
                          </button>
                        );
                      })}
                    </div>
                    <p className="text-[10px] text-[#a2a9b0] leading-relaxed">
                      {t(
                        'Click the road to place, or drag to draw a custom box. Esc returns to Orbit · Delete removes the selected object.',
                        'Bấm vào mặt đường để đặt, hoặc kéo để vẽ box tuỳ ý. Esc để về Quỹ đạo · Delete để xoá object đang chọn.',
                      )}
                    </p>
                    {extraBoxes.length > 0 && (
                      <div className="space-y-1 pt-1 border-t border-[#343a3f] max-h-40 overflow-y-auto">
                        {extraBoxes.map((b) => {
                          const sel = b.id === selectedBoxId;
                          return (
                            <button
                              key={b.id}
                              onClick={() => setSelectedBoxId(sel ? null : b.id)}
                              className={`w-full flex items-center justify-between gap-2 px-2 py-1 rounded-sm border text-[11px] font-mono-tech cursor-pointer ${
                                sel
                                  ? 'bg-[#121619] border-[#00E0FF]/70 text-white'
                                  : 'bg-[#171c20] border-[#343a3f]/60 text-[#a2a9b0] hover:text-white'
                              }`}
                            >
                              <span className="truncate" style={{ color: classColor(b.class) }}>
                                {b.id}
                              </span>
                              <Trash2
                                className="w-3 h-3 shrink-0 text-red-400 hover:text-red-300"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  deleteExtraBox(b.id);
                                }}
                              />
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </aside>
        )}

        {/* CENTER CONTENT */}
        <main
          className="flex-1 flex flex-col min-w-0 bg-black relative"
          onDragOver={(e) => {
            if (activeTab !== 'annotate' || !e.dataTransfer.types.includes('Files')) return;
            e.preventDefault();
            setDragOver(true);
          }}
          onDragLeave={(e) => {
            if (e.currentTarget === e.target) setDragOver(false);
          }}
          onDrop={(e) => {
            if (activeTab !== 'annotate') return;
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
          {activeTab === 'split' && (
            <div className="flex-1 grid grid-cols-1 lg:grid-cols-2 divide-y lg:divide-y-0 lg:divide-x divide-[#343a3f] min-h-0 relative">
              <div className="relative min-h-0 bg-black">
                <LidarViewport
                  pointsBuffer={pointsBuffer}
                  gtBoxes={manifest?.gt_boxes ?? []}
                  predE0={manifest?.pred_e0 ?? []}
                  predE5={manifest?.pred_e5 ?? []}
                  extraBoxes={[]}
                  colorMode={colorMode}
                  detectorView="e0_missed"
                  cameraPreset={cameraPreset}
                  pointSize={pointSize}
                  weather={weather}
                  syncCamera={leftSyncCam}
                  onCameraMove={handleLeftCameraMove}
                />
                <div className="absolute top-3 left-3 z-10 bg-[#21272a]/92 backdrop-blur-md border border-[#343a3f] rounded-sm px-3 py-2 space-y-1 pointer-events-none">
                  <div className="flex items-center gap-2 text-[11px] font-mono-tech text-red-400 uppercase tracking-wider">
                    <span className="w-2 h-2 rounded-full bg-red-500" />
                    {t('E0 · Clear-Only Baseline', 'E0 · Baseline chỉ trời quang')}
                  </div>
                  <div className="text-xs font-mono-tech text-slate-200">
                    TP <strong className="text-white">{metrics.m0.tp.length}</strong> / {metrics.gt} GT ·{' '}
                    <span className="text-red-400">
                      {t('Missed', 'Bỏ sót')}: {metrics.m0.fn.length}
                    </span>{' '}
                    · <span className="text-orange-400">FP {metrics.m0.fp.length}</span>
                  </div>
                </div>
                <div className="absolute top-3 right-3 z-10 bg-[#21272a]/90 backdrop-blur-md border border-[#343a3f] rounded-sm px-2.5 py-2 text-[10px] font-mono-tech space-y-1 text-slate-300 pointer-events-none">
                  <div className="flex items-center gap-1.5">
                    <span className="w-2 h-2 rounded-xs bg-[#937af6]" /> E0 TP
                  </div>
                  <div className="flex items-center gap-1.5">
                    <span className="w-2 h-2 rounded-xs bg-red-500" /> {t('Missed GT (FN)', 'GT bị bỏ sót (FN)')}
                  </div>
                  <div className="flex items-center gap-1.5">
                    <span className="w-2 h-2 rounded-xs bg-orange-500" /> {t('False positive', 'Phát hiện sai (FP)')}
                  </div>
                </div>
              </div>

              <div className="relative min-h-0 bg-black">
                <LidarViewport
                  pointsBuffer={pointsBuffer}
                  gtBoxes={manifest?.gt_boxes ?? []}
                  predE0={manifest?.pred_e0 ?? []}
                  predE5={manifest?.pred_e5 ?? []}
                  extraBoxes={extraBoxes}
                  colorMode={colorMode}
                  detectorView="e5"
                  cameraPreset={cameraPreset}
                  pointSize={pointSize}
                  weather={weather}
                  syncCamera={rightSyncCam}
                  onCameraMove={handleRightCameraMove}
                  onStats={setCloudStats}
                />
                <div className="absolute top-3 left-3 z-10 bg-[#21272a]/92 backdrop-blur-md border border-[#00FF66]/45 rounded-sm px-3 py-2 space-y-1 pointer-events-none">
                  <div className="flex items-center gap-2 text-[11px] font-mono-tech text-[#00FF66] uppercase tracking-wider">
                    <span className="w-2 h-2 rounded-full bg-[#00FF66]" />
                    E5_v2 · LiDARSynthV Engine
                  </div>
                  <div className="text-xs font-mono-tech text-slate-200">
                    TP <strong className="text-[#00FF66]">{metrics.m5.tp.length}</strong> / {metrics.allGt} GT ·{' '}
                    <span className="text-red-400">
                      {t('Missed', 'Bỏ sót')}: {metrics.m5.fn.length}
                    </span>{' '}
                    · <span className="text-orange-400">FP {metrics.m5.fp.length}</span>
                  </div>
                  <div className="text-[11px] font-mono-tech text-[#00E0FF]">
                    {t('Recovered vs E0', 'Phát hiện thêm so với E0')}:{' '}
                    {metrics.m5.tp.length - metrics.m0.tp.length >= 0 ? '+' : ''}
                    {metrics.m5.tp.length - metrics.m0.tp.length} TP
                  </div>
                </div>
                <div className="absolute top-3 right-3 z-10 bg-[#21272a]/90 backdrop-blur-md border border-[#343a3f] rounded-sm px-2.5 py-2 text-[10px] font-mono-tech space-y-1 text-slate-300 pointer-events-none">
                  <div className="flex items-center gap-1.5">
                    <span className="w-2 h-2 rounded-xs bg-[#00FF66]" /> {t('Motorbike', 'Xe máy')} TP ({metrics.byClass.motorbike ?? 0})
                  </div>
                  <div className="flex items-center gap-1.5">
                    <span className="w-2 h-2 rounded-xs bg-[#00E0FF]" /> {t('Car', 'Ô tô')} TP ({metrics.byClass.car ?? 0})
                  </div>
                  <div className="flex items-center gap-1.5">
                    <span className="w-2 h-2 rounded-xs bg-amber-400" /> {t('Pedestrian', 'Người đi bộ')} TP ({metrics.byClass.pedestrian ?? 0})
                  </div>
                  <div className="flex items-center gap-1.5">
                    <span className="w-2 h-2 rounded-xs bg-red-500" /> {t('Missed GT (FN)', 'GT bị bỏ sót (FN)')}
                  </div>
                  <div className="flex items-center gap-1.5">
                    <span className="w-2 h-2 rounded-xs bg-orange-500" /> {t('False positive', 'Phát hiện sai (FP)')}
                  </div>
                </div>
              </div>
            </div>
          )}

          {activeTab === '3d' && (
            <div className="flex-1 relative min-h-0 bg-black">
              <LidarViewport
                pointsBuffer={pointsBuffer}
                gtBoxes={manifest?.gt_boxes ?? []}
                predE0={manifest?.pred_e0 ?? []}
                predE5={manifest?.pred_e5 ?? []}
                extraBoxes={extraBoxes}
                colorMode={colorMode}
                detectorView={detectorView}
                cameraPreset={cameraPreset}
                pointSize={pointSize}
                weather={weather}
                onStats={setCloudStats}
                activeTool={activeTool}
                selectedBoxId={selectedBoxId}
                onPlaceObject={handlePlaceObject}
                onDrawBoxComplete={handleDrawBoxComplete}
              />
              <div className="absolute top-3 right-3 z-10 w-64 bg-[#21272a]/92 backdrop-blur-md border border-[#343a3f] rounded-sm p-3 space-y-2.5 text-xs font-mono-tech">
                <div className="flex items-center justify-between border-b border-[#343a3f] pb-1.5">
                  <span className="text-[11px] text-[#00E0FF] uppercase tracking-wider">
                    {t('Frame Telemetry', 'Telemetry của Frame')}
                  </span>
                  <span className="text-[10px] text-[#00FF66]">LIVE</span>
                </div>
                <div className="grid grid-cols-2 gap-y-1.5 text-[11px]">
                  <span className="text-[#a2a9b0]">Scene</span>
                  <span className="text-right text-white truncate">{currentSceneMeta.id}</span>
                  <span className="text-[#a2a9b0]">{t('Points shown', 'Điểm hiển thị')}</span>
                  <span className="text-right text-white">
                    {(cloudStats ? cloudStats.kept + cloudStats.inserted + cloudStats.backscatter + cloudStats.spray : 0).toLocaleString()}
                  </span>
                  <span className="text-[#a2a9b0]">{t('Rain Rate', 'Lượng mưa')}</span>
                  <span className="text-right text-[#00E0FF]">{weather.rainMmH} mm/h</span>
                  <span className="text-[#a2a9b0]">E0 TP / FP</span>
                  <span className="text-right text-red-400">
                    {metrics.m0.tp.length} / {metrics.m0.fp.length}
                  </span>
                  <span className="text-[#a2a9b0]">E5_v2 TP / FP</span>
                  <span className="text-right text-[#00FF66]">
                    {metrics.m5.tp.length} / {metrics.m5.fp.length}
                  </span>
                  <span className="text-[#a2a9b0]">Ground Truth</span>
                  <span className="text-right text-white">
                    {metrics.allGt} {t('boxes', 'box')}
                  </span>
                </div>
              </div>
            </div>
          )}

          {activeTab === 'annotate' && (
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
              autoThreshold={autoThreshold}
              onAutoThreshold={updateAutoThreshold}
            />
          )}

          {activeTab === 'json' && (
            <div className="flex-1 bg-[#121619] p-5 overflow-hidden flex flex-col gap-3">
              <div className="flex items-center justify-between bg-[#21272a] border border-[#343a3f] rounded-sm px-4 py-2.5">
                <div className="space-y-0.5">
                  <div className="text-xs font-semibold text-white">
                    {t(
                      'Auto-Generated 3D Bounding-Box Manifest (7-DOF LiDAR Coordinates)',
                      'Manifest 3D Bounding Box tự sinh (Coordinate System LiDAR 7-DOF)',
                    )}
                  </div>
                  <div className="text-[11px] font-mono-tech text-[#a2a9b0]">
                    {manifest?.scene_id ?? '...'} ·{' '}
                    {t(
                      `${metrics.allGt} GT boxes · ${extraBoxes.length} live inserted · ${sceneAnnotations.length} manual cuboids`,
                      `${metrics.allGt} box GT · ${extraBoxes.length} chèn trực tiếp · ${sceneAnnotations.length} cuboid gán tay`,
                    )}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    onClick={handleCopyJson}
                    className="px-3 py-1.5 rounded-sm bg-[#121619] hover:bg-black border border-[#343a3f] text-xs font-mono-tech text-slate-200 flex items-center gap-1.5 cursor-pointer"
                  >
                    {copiedJson ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-[#00FF66]" /> {t('Copied', 'Đã sao chép')}
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5" /> {t('Copy JSON', 'Sao chép JSON')}
                      </>
                    )}
                  </button>
                  <button
                    onClick={handleDownloadJson}
                    className="px-3 py-1.5 rounded-sm bg-[#00E0FF] text-black font-semibold text-xs flex items-center gap-1.5 cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" /> {t('Download', 'Tải xuống')}
                  </button>
                </div>
              </div>
              <pre className="flex-1 overflow-auto bg-black border border-[#343a3f] rounded-sm p-4 font-mono-tech text-xs text-slate-300 leading-relaxed select-text">
                {exportPayload || t('Loading scene manifest...', 'Đang tải manifest của scene...')}
              </pre>
            </div>
          )}

          {activeTab === 'roi' && (
            <div className="flex-1 min-h-0 overflow-hidden bg-[#121619]">
              <RoiDashboard />
            </div>
          )}

          {is3dTab && (loading || loadError) && (
            <div className="absolute inset-0 z-20 bg-black/75 flex items-center justify-center">
              <div className="px-4 py-3 rounded-sm bg-[#21272a] border border-[#343a3f] text-xs font-mono-tech text-slate-200">
                {loadError
                  ? `${t('Error', 'Lỗi')}: ${loadError}`
                  : t(`Loading ${currentSceneMeta.id} point cloud...`, `Đang tải point cloud ${currentSceneMeta.id}...`)}
              </div>
            </div>
          )}

          {/* BOTTOM TIMELINE & CAMERA BAR */}
          {is3dTab && (
            <div className="h-11 shrink-0 bg-[#121619] border-t border-[#343a3f] px-3 flex items-center justify-between gap-4">
              <div className="flex items-center gap-2 min-w-0 flex-1">
                <button
                  onClick={() => stepScene(-1)}
                  className="p-1.5 rounded-sm bg-[#21272a] hover:bg-[#2c3438] border border-[#343a3f] text-slate-200 cursor-pointer"
                  title={t('Previous scene', 'Scene trước')}
                >
                  <SkipBack className="w-3.5 h-3.5" />
                </button>
                <button
                  onClick={() => setAutoPlayScenes((v) => !v)}
                  className="p-1.5 rounded-sm bg-[#00E0FF] hover:bg-[#38e8ff] text-black cursor-pointer"
                  title={autoPlayScenes ? t('Pause scene cycle', 'Dừng chuyển scene') : t('Auto-cycle scenes', 'Tự động chuyển scene')}
                >
                  {autoPlayScenes ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                </button>
                <button
                  onClick={() => stepScene(1)}
                  className="p-1.5 rounded-sm bg-[#21272a] hover:bg-[#2c3438] border border-[#343a3f] text-slate-200 cursor-pointer"
                  title={t('Next scene', 'Scene tiếp theo')}
                >
                  <SkipForward className="w-3.5 h-3.5" />
                </button>

                <div className="hidden sm:flex items-center gap-1 flex-1 max-w-md mx-2">
                  {REAL_DEMO_SCENES.map((s, idx) => (
                    <button
                      key={s.id}
                      onClick={() => {
                        setActiveUpload(null);
                        setSceneIdx(idx);
                      }}
                      title={t(s.title, s.titleVi)}
                      className={`h-2 flex-1 rounded-xs transition-colors cursor-pointer ${
                        !activeFrame && idx === sceneIdx
                          ? 'bg-[#00E0FF]'
                          : idx < 5
                            ? 'bg-[#343a3f] hover:bg-[#525960]'
                            : 'bg-[#21272a] hover:bg-[#343a3f]'
                      }`}
                    />
                  ))}
                </div>

                <span className="text-[11px] font-mono-tech text-[#a2a9b0] truncate">
                  {activeFrame
                    ? `${t('Dataset', 'Dataset')} ${uploaded.findIndex((f) => f.id === activeFrame.id) + 1}/${uploaded.length}`
                    : `${sceneIdx + 1}/${REAL_DEMO_SCENES.length}`}{' '}
                  · <span className="text-slate-200">{sceneTitle}</span>
                </span>
              </div>

              <div className="flex items-center gap-1">
                {(
                  [
                    { id: 'ego3d', label: 'Ego 3D' },
                    { id: 'bev', label: 'BEV' },
                    { id: 'orbit', label: t('Orbit', 'Quỹ đạo') },
                    { id: 'flythrough', label: 'FPV' },
                  ] as { id: CameraPreset; label: string }[]
                )
                  .filter((c) => activeTab !== 'annotate' || c.id === 'ego3d' || c.id === 'bev')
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
