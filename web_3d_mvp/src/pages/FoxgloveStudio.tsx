import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Columns2,
  PenTool,
  FileJson,
  BarChart3,
  Film,
  Download,
  Upload,
  Copy,
  Check,
  RotateCcw,
  Play,
  Pause,
  SkipBack,
  SkipForward,
  Sliders,
  CloudRain,
  ChevronLeft,
  ChevronRight,
  MousePointer2,
  Bike,
  User,
  Car,
  SquareDashedMousePointer,
  Trash2,
} from 'lucide-react';
import { LidarViewport, type CameraSyncState } from '../components/LidarViewport';
import { RoiDashboard } from '../components/RoiDashboard';
import { REAL_DEMO_SCENES } from '../data/realMetrics';
import { synthesizePointCloud } from '../utils/clientPhysics';
import type {
  Box3D,
  CameraPreset,
  ColorMode,
  DetectorView,
  PhysicsControls,
  SceneManifest,
  StudioTool,
} from '../types';

export type StudioTab = 'synth' | 'split' | 'json' | 'roi';

interface FoxgloveStudioProps {
  initialTab?: StudioTab;
  onBackLanding: () => void;
  onOpenVideo: () => void;
}

export const FoxgloveStudio: React.FC<FoxgloveStudioProps> = ({
  initialTab = 'synth',
  onBackLanding,
  onOpenVideo,
}) => {
  const [activeTab, setActiveTab] = useState<StudioTab>(initialTab);
  // Start on Clear Singapore scan (calib_sg_0, idx 5) when entering Synth & Draw, or SG Rain #1 (idx 0) in Split mode
  const [sceneIdx, setSceneIdx] = useState<number>(initialTab === 'synth' ? 5 : 0);
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(true);

  const [manifest, setManifest] = useState<SceneManifest | null>(null);
  const [pointsBuffer, setPointsBuffer] = useState<Float32Array | null>(null);
  const [customFileName, setCustomFileName] = useState<string | null>(null);
  const [synthPointCount, setSynthPointCount] = useState<number>(0);
  const [loading, setLoading] = useState<boolean>(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [colorMode, setColorMode] = useState<ColorMode>('cinema');
  const [detectorView, setDetectorView] = useState<DetectorView>('gt');
  const [cameraPreset, setCameraPreset] = useState<CameraPreset>('ego3d');
  const [pointSize, setPointSize] = useState<number>(0.16);

  const [physics, setPhysics] = useState<PhysicsControls>({
    rainMmH: initialTab === 'synth' ? 20 : 35,
    wetRoadLevel: 0.6,
    enableSpray: true,
    enableOcclusion: true,
  });

  // Interactive Synth & Draw state
  const [activeTool, setActiveTool] = useState<StudioTool>('orbit');
  const [extraBoxes, setExtraBoxes] = useState<Box3D[]>([]);
  const [selectedBoxId, setSelectedBoxId] = useState<string | null>(null);
  const [autoPlayScenes, setAutoPlayScenes] = useState<boolean>(false);
  const [copiedJson, setCopiedJson] = useState<boolean>(false);

  const fileInputRef = useRef<HTMLInputElement>(null);

  // Synchronized split-screen camera states
  const [leftSyncCam, setLeftSyncCam] = useState<CameraSyncState | null>(null);
  const [rightSyncCam, setRightSyncCam] = useState<CameraSyncState | null>(null);

  const currentSceneMeta = REAL_DEMO_SCENES[sceneIdx];

  // ESC returns to Orbit tool immediately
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

  // Load selected real binary + JSON manifest from /real_demo_assets/
  useEffect(() => {
    if (customFileName) return;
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
          setPhysics((prev) => ({
            ...prev,
            rainMmH: currentSceneMeta.rainMmH,
            wetRoadLevel: currentSceneMeta.rainMmH > 0 ? Math.min(0.9, currentSceneMeta.rainMmH / 45) : 0.2,
          }));
          setExtraBoxes([]);
          setSelectedBoxId(null);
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
  }, [currentSceneMeta, customFileName]);

  // Optional auto-cycle playback across scenes
  useEffect(() => {
    if (!autoPlayScenes) return;
    const id = window.setInterval(() => {
      setCustomFileName(null);
      setSceneIdx((prev) => (prev + 1) % REAL_DEMO_SCENES.length);
    }, 4500);
    return () => window.clearInterval(id);
  }, [autoPlayScenes]);

  // Click-to-place VN actor directly on the 3D road
  const handlePlaceObject = useCallback(
    (cls: 'motorbike' | 'pedestrian' | 'car', x: number, y: number) => {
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
    },
    [],
  );

  // Drag-to-draw custom 3D bounding box directly on the 3D road
  const handleDrawBoxComplete = useCallback(
    (rect: { cx: number; cy: number; dx: number; dy: number }) => {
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
    },
    [],
  );

  const updateSelectedBox = (patch: Partial<Box3D>) => {
    if (!selectedBoxId) return;
    setExtraBoxes((prev) => prev.map((b) => (b.id === selectedBoxId ? { ...b, ...patch } : b)));
  };

  const deleteBox = (id: string) => {
    setExtraBoxes((prev) => prev.filter((b) => b.id !== id));
    if (selectedBoxId === id) setSelectedBoxId(null);
  };

  // Upload custom LiDAR .bin (supports standard 4-float KITTI/nuScenes or 5-float LSV stride)
  const handleUploadBin = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const rawBuf = await file.arrayBuffer();
      const raw = new Float32Array(rawBuf);
      let normalized: Float32Array;
      if (raw.length % 5 === 0) {
        normalized = raw;
      } else {
        const count = Math.floor(raw.length / 4);
        normalized = new Float32Array(count * 5);
        for (let i = 0; i < count; i++) {
          normalized[i * 5] = raw[i * 4];
          normalized[i * 5 + 1] = raw[i * 4 + 1];
          normalized[i * 5 + 2] = raw[i * 4 + 2];
          normalized[i * 5 + 3] = Math.min(1, Math.max(0, raw[i * 4 + 3] > 1 ? raw[i * 4 + 3] / 255 : raw[i * 4 + 3]));
          normalized[i * 5 + 4] = raw[i * 4 + 2] < -1.45 ? 1 : 0;
        }
      }
      setCustomFileName(file.name);
      setPointsBuffer(normalized);
      setManifest({
        scene_id: file.name.replace(/\.bin$/i, ''),
        binary_file: file.name,
        num_points: Math.floor(normalized.length / 5),
        weather: {
          rain_rate_mm_h: physics.rainMmH,
          wet_road_level: physics.wetRoadLevel,
          enable_spray: physics.enableSpray,
          sensor_max_range: 60,
          seed: 42,
        },
        gt_boxes: [],
        pred_e0: [],
        pred_e5: [],
        metadata: { title: file.name, location: 'Custom Uploaded LiDAR Scan' },
      });
      setExtraBoxes([]);
      setSelectedBoxId(null);
      setLoading(false);
      setLoadError(null);
    } catch {
      setLoadError('Could not parse .bin file (expected float32 x,y,z,i[,label])');
    } finally {
      e.target.value = '';
    }
  };

  // Export synthesized .bin point cloud (exact 5-float stride matching physics_engine.py)
  const handleExportBin = () => {
    if (!pointsBuffer) return;
    const synth = synthesizePointCloud(pointsBuffer, extraBoxes, physics);
    const blob = new Blob([synth.buffer as ArrayBuffer], { type: 'application/octet-stream' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const baseName = manifest?.scene_id ?? 'custom_scene';
    a.href = url;
    a.download = `${baseName}_rain${physics.rainMmH}mmh_lidarsynthv.bin`;
    a.click();
    URL.revokeObjectURL(url);
  };

  // Export live 7-DOF auto-annotation JSON manifest
  const exportPayload = useMemo(() => {
    if (!manifest) return '';
    return JSON.stringify(
      {
        engine: 'LiDARSynthV_Studio_v2.1',
        scene_id: manifest.scene_id,
        physics_params: {
          rain_rate_mm_h: physics.rainMmH,
          wet_road_level: Number(physics.wetRoadLevel.toFixed(2)),
          enable_spray: physics.enableSpray,
          enable_z_buffer_occlusion: physics.enableOcclusion,
        },
        num_points_raw: manifest.num_points,
        num_points_synthesized: synthPointCount || manifest.num_points,
        counts: {
          gt_boxes: manifest.gt_boxes.length + extraBoxes.length,
          pred_e0: manifest.pred_e0.length,
          pred_e5_v2: manifest.pred_e5.length + extraBoxes.length,
          authored_vn_actors: extraBoxes.length,
        },
        authored_boxes_7dof: extraBoxes,
        pred_e5_v2_boxes: manifest.pred_e5.slice(0, 20),
        gt_boxes_preview: manifest.gt_boxes.slice(0, 20),
      },
      null,
      2,
    );
  }, [manifest, physics, extraBoxes, synthPointCount]);

  const handleDownloadJson = () => {
    if (!exportPayload || !manifest) return;
    const blob = new Blob([exportPayload], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${manifest.scene_id}_rain${physics.rainMmH}mmh_autolabels.json`;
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
      // ignore clipboard errors
    }
  };

  const handleLeftCameraMove = useCallback((cam: CameraSyncState) => {
    setRightSyncCam(cam);
  }, []);

  const handleRightCameraMove = useCallback((cam: CameraSyncState) => {
    setLeftSyncCam(cam);
  }, []);

  const selectedBox = useMemo(
    () => extraBoxes.find((b) => b.id === selectedBoxId) ?? null,
    [extraBoxes, selectedBoxId],
  );

  const gtCount = (manifest?.gt_boxes.length ?? 0) + extraBoxes.length;
  const e0Count = manifest?.pred_e0.length ?? 0;
  const e5Count = (manifest?.pred_e5.length ?? 0) + extraBoxes.length;
  const deltaBoxes = e5Count - e0Count;

  const classCounts = useMemo(() => {
    const boxes = [...(manifest?.pred_e5 ?? []), ...extraBoxes];
    return {
      car: boxes.filter((b) => b.class === 'car').length,
      motorbike: boxes.filter((b) => b.class === 'motorbike').length,
      pedestrian: boxes.filter((b) => b.class === 'pedestrian').length,
    };
  }, [manifest, extraBoxes]);

  const toolButtons: Array<{
    id: StudioTool;
    label: string;
    icon: React.FC<{ className?: string }>;
    accent?: string;
  }> = [
    { id: 'orbit', label: 'Orbit', icon: MousePointer2 },
    { id: 'place_motorbike', label: '+ Motorbike', icon: Bike, accent: 'text-[#00FF66]' },
    { id: 'place_pedestrian', label: '+ Pedestrian', icon: User, accent: 'text-amber-300' },
    { id: 'place_car', label: '+ Car', icon: Car, accent: 'text-[#00E0FF]' },
    { id: 'draw_box', label: 'Draw 3D Box', icon: SquareDashedMousePointer, accent: 'text-[#00E0FF]' },
  ];

  return (
    <div className="h-screen w-screen flex flex-col bg-[#121619] text-slate-100 overflow-hidden select-none">
      {/* Hidden file input for custom LiDAR .bin upload */}
      <input
        ref={fileInputRef}
        type="file"
        accept=".bin"
        onChange={handleUploadBin}
        className="hidden"
      />

      {/* FOXGLOVE TOP CHROME BAR (#121619 + 1px #343a3f border) */}
      <header className="h-11 shrink-0 bg-[#121619] border-b border-[#343a3f] px-3 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <button
            onClick={onBackLanding}
            className="flex items-center gap-1.5 px-2.5 py-1 rounded-sm text-xs text-[#a2a9b0] hover:text-white hover:bg-[#21272a] border border-transparent hover:border-[#343a3f] transition-colors cursor-pointer"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            Home
          </button>
          <span className="h-4 w-px bg-[#343a3f]" />
          <div className="flex items-center gap-1.5 font-display font-semibold text-sm tracking-[-0.03em] truncate">
            <span>
              LiDARSynth<span className="text-[#00E0FF]">V</span>
            </span>
            <span className="text-[11px] font-mono-tech font-normal text-[#a2a9b0] px-1.5 py-0.5 rounded-sm bg-[#21272a] border border-[#343a3f]">
              STUDIO
            </span>
          </div>
        </div>

        {/* Center Flat Tabs */}
        <nav className="flex items-center gap-1 bg-black/40 p-0.5 rounded-sm border border-[#343a3f]">
          {[
            { id: 'synth' as const, label: 'Synth & Draw', icon: PenTool },
            { id: 'split' as const, label: 'Split E0 vs E5', icon: Columns2 },
            { id: 'json' as const, label: 'Auto-Labels JSON', icon: FileJson },
            { id: 'roi' as const, label: 'Benchmark & ROI', icon: BarChart3 },
          ].map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                onClick={() => {
                  setActiveTab(tab.id);
                  if (tab.id === 'split' && sceneIdx >= 5 && !customFileName) {
                    setSceneIdx(0);
                  }
                }}
                className={`px-2.5 py-1 rounded-sm text-xs font-medium flex items-center gap-1.5 transition-colors cursor-pointer ${
                  active
                    ? 'bg-[#21272a] text-white border border-[#343a3f]'
                    : 'text-[#a2a9b0] hover:text-white border border-transparent'
                }`}
              >
                <Icon className={`w-3.5 h-3.5 ${active ? 'text-[#00E0FF]' : ''}`} />
                <span className="hidden sm:inline">{tab.label}</span>
              </button>
            );
          })}
        </nav>

        {/* Right Actions */}
        <div className="flex items-center gap-1.5">
          <button
            onClick={onOpenVideo}
            className="px-2.5 py-1 rounded-sm bg-[#21272a] hover:bg-[#2c3438] border border-[#343a3f] text-xs text-[#a2a9b0] hover:text-white font-mono-tech flex items-center gap-1.5 cursor-pointer"
          >
            <Film className="w-3.5 h-3.5 text-[#00E0FF]" />
            <span className="hidden lg:inline">60s Film</span>
          </button>
          <button
            onClick={handleExportBin}
            className="px-2.5 py-1 rounded-sm bg-[#21272a] hover:bg-[#2c3438] border border-[#343a3f] text-xs text-[#00FF66] font-mono-tech flex items-center gap-1.5 cursor-pointer"
            title="Download synthesized LiDAR .bin point cloud"
          >
            <Download className="w-3.5 h-3.5" />
            <span className="hidden md:inline">.BIN</span>
          </button>
          <button
            onClick={handleDownloadJson}
            className="px-2.5 py-1 rounded-sm bg-[#00E0FF] hover:bg-[#38e8ff] text-black font-semibold text-xs flex items-center gap-1.5 cursor-pointer"
            title="Download 7-DOF auto-annotation JSON"
          >
            <Download className="w-3.5 h-3.5" />
            <span className="hidden md:inline">JSON</span>
          </button>
        </div>
      </header>

      {/* MAIN WORKSPACE BODY */}
      <div className="flex-1 flex min-h-0 overflow-hidden">
        {/* LEFT FOXGLOVE SIDEBAR */}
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
                  Physics &amp; Scene
                </span>
              )}
              <button
                onClick={() => setSidebarOpen((v) => !v)}
                className="p-1 text-[#a2a9b0] hover:text-white cursor-pointer"
                title={sidebarOpen ? 'Collapse sidebar' : 'Expand sidebar'}
              >
                {sidebarOpen ? (
                  <ChevronLeft className="w-3.5 h-3.5" />
                ) : (
                  <ChevronRight className="w-3.5 h-3.5" />
                )}
              </button>
            </div>

            {sidebarOpen && (
              <div className="flex-1 overflow-y-auto p-3 space-y-3.5">
                {/* 1. PHYSICS WEATHER SYNTHESIS (Top Priority!) */}
                <div className="p-3 rounded-sm bg-[#21272a] border border-[#343a3f] space-y-3">
                  <div className="text-[10px] font-mono-tech uppercase tracking-wider text-[#00E0FF] flex items-center gap-1.5">
                    <CloudRain className="w-3.5 h-3.5" />
                    Physics Weather Synthesis
                  </div>

                  {/* Rain Rate */}
                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-[11px] font-mono-tech">
                      <span className="text-slate-200">Rain Rate (Beer-Lambert)</span>
                      <span className="text-[#00E0FF] font-semibold">{physics.rainMmH} mm/h</span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={60}
                      step={1}
                      value={physics.rainMmH}
                      onChange={(e) =>
                        setPhysics((p) => ({ ...p, rainMmH: Number(e.target.value) }))
                      }
                      className="w-full accent-[#00E0FF]"
                    />
                  </div>

                  {/* Wet Road Specular */}
                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-[11px] font-mono-tech">
                      <span className="text-slate-200">Wet Road Specular</span>
                      <span className="text-[#00E0FF] font-semibold">
                        {Math.round(physics.wetRoadLevel * 100)}%
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={100}
                      step={5}
                      value={Math.round(physics.wetRoadLevel * 100)}
                      onChange={(e) =>
                        setPhysics((p) => ({ ...p, wetRoadLevel: Number(e.target.value) / 100 }))
                      }
                      className="w-full accent-[#00E0FF]"
                    />
                  </div>

                  {/* Physics Feature Toggles */}
                  <div className="grid grid-cols-2 gap-1.5 pt-0.5">
                    <button
                      onClick={() => setPhysics((p) => ({ ...p, enableSpray: !p.enableSpray }))}
                      className={`py-1.5 px-2 rounded-sm text-[10px] font-mono-tech border cursor-pointer ${
                        physics.enableSpray
                          ? 'bg-[#00E0FF]/15 border-[#00E0FF] text-[#00E0FF]'
                          : 'bg-[#121619] border-[#343a3f] text-[#a2a9b0]'
                      }`}
                    >
                      Tire Spray: {physics.enableSpray ? 'ON' : 'OFF'}
                    </button>
                    <button
                      onClick={() =>
                        setPhysics((p) => ({ ...p, enableOcclusion: !p.enableOcclusion }))
                      }
                      className={`py-1.5 px-2 rounded-sm text-[10px] font-mono-tech border cursor-pointer ${
                        physics.enableOcclusion
                          ? 'bg-[#00FF66]/15 border-[#00FF66] text-[#00FF66]'
                          : 'bg-[#121619] border-[#343a3f] text-[#a2a9b0]'
                      }`}
                    >
                      Z-Buffer: {physics.enableOcclusion ? 'ON' : 'OFF'}
                    </button>
                  </div>
                </div>

                {/* 2. BASE SCAN SOURCE + UPLOAD .BIN */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[10px] font-mono-tech uppercase tracking-wider text-[#a2a9b0]">
                      Base LiDAR Scan
                    </span>
                    <button
                      onClick={() => fileInputRef.current?.click()}
                      className="px-2 py-0.5 rounded-sm bg-[#21272a] hover:bg-[#2c3438] border border-[#343a3f] text-[10px] font-mono-tech text-[#00E0FF] flex items-center gap-1 cursor-pointer"
                    >
                      <Upload className="w-3 h-3" /> Upload .bin
                    </button>
                  </div>

                  {customFileName && (
                    <div className="px-2.5 py-1.5 rounded-sm bg-[#00E0FF]/10 border border-[#00E0FF]/60 text-[11px] font-mono-tech flex items-center justify-between">
                      <span className="truncate text-white">{customFileName}</span>
                      <button
                        onClick={() => setCustomFileName(null)}
                        className="text-[10px] text-[#00E0FF] hover:underline ml-2 cursor-pointer"
                      >
                        Reset
                      </button>
                    </div>
                  )}

                  <div className="space-y-1 max-h-56 overflow-y-auto pr-0.5">
                    {REAL_DEMO_SCENES.map((s, idx) => {
                      const selected = !customFileName && idx === sceneIdx;
                      return (
                        <button
                          key={s.id}
                          onClick={() => {
                            setCustomFileName(null);
                            setSceneIdx(idx);
                          }}
                          className={`w-full text-left px-2.5 py-1.5 rounded-sm border transition-colors cursor-pointer ${
                            selected
                              ? 'bg-[#21272a] border-[#00E0FF]/70 text-white'
                              : 'bg-[#171c20] border-[#343a3f]/60 text-[#a2a9b0] hover:text-white hover:border-[#343a3f]'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[11px] font-medium truncate">{s.title}</span>
                            {s.vnGain !== undefined ? (
                              <span className="text-[10px] font-mono-tech text-[#00FF66] shrink-0">
                                +{s.vnGain}
                              </span>
                            ) : (
                              <span className="text-[10px] font-mono-tech text-[#00E0FF] shrink-0">
                                {s.rainMmH} mm/h
                              </span>
                            )}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* 3. RENDER PALETTE & OVERLAY */}
                <div className="p-3 rounded-sm bg-[#21272a] border border-[#343a3f] space-y-2.5">
                  <div className="text-[10px] font-mono-tech uppercase tracking-wider text-[#a2a9b0]">
                    Display
                  </div>
                  <div className="grid grid-cols-2 gap-1.5">
                    {(['cinema', 'physics', 'intensity', 'height'] as ColorMode[]).map((m) => (
                      <button
                        key={m}
                        onClick={() => setColorMode(m)}
                        className={`py-1 px-2 rounded-sm text-[11px] font-mono-tech capitalize border cursor-pointer ${
                          colorMode === m
                            ? 'bg-[#00E0FF]/15 border-[#00E0FF] text-[#00E0FF]'
                            : 'bg-[#121619] border-[#343a3f] text-[#a2a9b0] hover:text-white'
                        }`}
                      >
                        {m}
                      </button>
                    ))}
                  </div>

                  {activeTab === 'synth' && (
                    <div className="grid grid-cols-2 gap-1.5 pt-1">
                      {(
                        [
                          { id: 'gt', label: 'All Boxes' },
                          { id: 'e5', label: 'E5_v2 + New' },
                          { id: 'compare', label: 'E0 Missed' },
                          { id: 'none', label: 'Points Only' },
                        ] as { id: DetectorView; label: string }[]
                      ).map((opt) => (
                        <button
                          key={opt.id}
                          onClick={() => setDetectorView(opt.id)}
                          className={`py-1 px-2 rounded-sm text-[10px] font-mono-tech border cursor-pointer ${
                            detectorView === opt.id
                              ? 'bg-[#00FF66]/15 border-[#00FF66] text-[#00FF66]'
                              : 'bg-[#121619] border-[#343a3f] text-[#a2a9b0] hover:text-white'
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  )}

                  <div className="space-y-1 pt-0.5">
                    <div className="flex justify-between text-[10px] font-mono-tech text-[#a2a9b0]">
                      <span>Point Size</span>
                      <span className="text-white">{pointSize.toFixed(2)}</span>
                    </div>
                    <input
                      type="range"
                      min={0.08}
                      max={0.3}
                      step={0.01}
                      value={pointSize}
                      onChange={(e) => setPointSize(Number(e.target.value))}
                      className="w-full accent-[#00E0FF]"
                    />
                  </div>
                </div>
              </div>
            )}
          </aside>
        )}

        {/* CENTER CONTENT AREA */}
        <main className="flex-1 flex flex-col min-w-0 bg-black relative">
          {/* TAB 1: SYNTH & DRAW INTERACTIVE 3D AUTHORING */}
          {activeTab === 'synth' && (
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
                physics={physics}
                activeTool={activeTool}
                selectedBoxId={selectedBoxId}
                onPlaceObject={handlePlaceObject}
                onDrawBoxComplete={handleDrawBoxComplete}
                onPointCountChange={setSynthPointCount}
              />

              {/* Floating Minimalist Foxglove Tool Strip (Top-Left) */}
              <div className="absolute top-3 left-3 z-10 flex flex-wrap items-center gap-1.5">
                <div className="flex items-center gap-1 bg-[#21272a]/95 backdrop-blur-md border border-[#343a3f] rounded-sm p-1">
                  {toolButtons.map((t) => {
                    const Icon = t.icon;
                    const active = activeTool === t.id;
                    return (
                      <button
                        key={t.id}
                        onClick={() => setActiveTool(t.id)}
                        className={`px-2.5 py-1.5 rounded-sm text-[11px] font-mono-tech flex items-center gap-1.5 transition-colors cursor-pointer border ${
                          active
                            ? 'bg-[#00E0FF]/20 border-[#00E0FF] text-white'
                            : 'bg-transparent border-transparent text-[#c1c7cd] hover:bg-[#121619] hover:text-white'
                        }`}
                      >
                        <Icon className={`w-3.5 h-3.5 ${active ? 'text-[#00E0FF]' : t.accent ?? ''}`} />
                        <span>{t.label}</span>
                      </button>
                    );
                  })}
                </div>

                {activeTool !== 'orbit' && (
                  <div className="px-2.5 py-1.5 rounded-sm bg-black/85 border border-[#00E0FF]/50 text-[11px] font-mono-tech text-[#00E0FF]">
                    {activeTool === 'draw_box'
                      ? 'Drag on road to draw 3D box · Right-drag orbit · ESC exit'
                      : 'Click anywhere on 3D road to place · Right-drag orbit · ESC exit'}
                  </div>
                )}
              </div>

              {/* Right Docked Authoring & Telemetry Inspector (#21272a) */}
              <div className="absolute top-3 right-3 z-10 w-64 bg-[#21272a]/92 backdrop-blur-md border border-[#343a3f] rounded-sm p-3 space-y-3 text-xs font-mono-tech max-h-[calc(100%-24px)] overflow-y-auto">
                <div className="flex items-center justify-between border-b border-[#343a3f] pb-1.5">
                  <span className="text-[11px] text-[#00E0FF] uppercase tracking-wider">
                    Scene Telemetry
                  </span>
                  <span className="text-[10px] text-[#00FF66]">
                    {synthPointCount.toLocaleString()} pts
                  </span>
                </div>

                <div className="grid grid-cols-2 gap-y-1 text-[11px]">
                  <span className="text-[#a2a9b0]">Rain / Wet</span>
                  <span className="text-right text-white">
                    {physics.rainMmH} mm/h · {Math.round(physics.wetRoadLevel * 100)}%
                  </span>
                  <span className="text-[#a2a9b0]">Authored Actors</span>
                  <span className="text-right text-[#00FF66]">{extraBoxes.length}</span>
                  <span className="text-[#a2a9b0]">Total 3D Labels</span>
                  <span className="text-right text-white">{gtCount}</span>
                </div>

                {/* Authored / Drawn Object List */}
                <div className="border-t border-[#343a3f] pt-2.5 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[10px] uppercase tracking-wider text-[#a2a9b0]">
                      Created Objects ({extraBoxes.length})
                    </span>
                    {extraBoxes.length > 0 && (
                      <button
                        onClick={() => {
                          setExtraBoxes([]);
                          setSelectedBoxId(null);
                        }}
                        className="text-[10px] text-red-400 hover:text-red-300 flex items-center gap-1 cursor-pointer"
                      >
                        <RotateCcw className="w-3 h-3" /> Clear
                      </button>
                    )}
                  </div>

                  {extraBoxes.length === 0 ? (
                    <div className="text-[11px] text-[#a2a9b0] bg-[#121619] border border-[#343a3f] rounded-sm p-2 leading-relaxed">
                      Pick <span className="text-[#00FF66]">+ Motorbike</span>,{' '}
                      <span className="text-amber-300">+ Pedestrian</span>, or{' '}
                      <span className="text-[#00E0FF]">Draw 3D Box</span> above and click on the
                      3D road.
                    </div>
                  ) : (
                    <div className="space-y-1 max-h-32 overflow-y-auto">
                      {extraBoxes.map((b) => {
                        const sel = b.id === selectedBoxId;
                        return (
                          <div
                            key={b.id}
                            onClick={() => setSelectedBoxId(b.id)}
                            className={`px-2 py-1.5 rounded-sm border flex items-center justify-between cursor-pointer ${
                              sel
                                ? 'bg-[#00E0FF]/15 border-[#00E0FF] text-white'
                                : 'bg-[#121619] border-[#343a3f] text-slate-300 hover:border-[#525960]'
                            }`}
                          >
                            <span className="text-[11px] truncate">
                              {b.class} ({b.cx.toFixed(1)}, {b.cy.toFixed(1)})
                            </span>
                            <button
                              onClick={(ev) => {
                                ev.stopPropagation();
                                deleteBox(b.id);
                              }}
                              className="text-[#a2a9b0] hover:text-red-400 p-0.5 cursor-pointer"
                              title="Delete object"
                            >
                              <Trash2 className="w-3 h-3" />
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* Selected Object Transform Inspector (X / Y / Yaw / Class) */}
                {selectedBox && (
                  <div className="border-t border-[#343a3f] pt-2.5 space-y-2">
                    <div className="text-[10px] uppercase tracking-wider text-[#00E0FF]">
                      Edit Selected Box
                    </div>

                    <div className="grid grid-cols-3 gap-1">
                      {(['motorbike', 'pedestrian', 'car'] as const).map((cls) => (
                        <button
                          key={cls}
                          onClick={() => updateSelectedBox({ class: cls })}
                          className={`py-1 rounded-sm text-[10px] capitalize border cursor-pointer ${
                            selectedBox.class === cls
                              ? 'bg-[#00E0FF]/20 border-[#00E0FF] text-white'
                              : 'bg-[#121619] border-[#343a3f] text-[#a2a9b0]'
                          }`}
                        >
                          {cls.slice(0, 4)}
                        </button>
                      ))}
                    </div>

                    <div className="space-y-1">
                      <div className="flex justify-between text-[10px] text-[#a2a9b0]">
                        <span>X (Forward)</span>
                        <span className="text-white">{selectedBox.cx.toFixed(1)} m</span>
                      </div>
                      <input
                        type="range"
                        min={-30}
                        max={45}
                        step={0.5}
                        value={selectedBox.cx}
                        onChange={(e) => updateSelectedBox({ cx: Number(e.target.value) })}
                        className="w-full accent-[#00E0FF]"
                      />
                    </div>

                    <div className="space-y-1">
                      <div className="flex justify-between text-[10px] text-[#a2a9b0]">
                        <span>Y (Lateral)</span>
                        <span className="text-white">{selectedBox.cy.toFixed(1)} m</span>
                      </div>
                      <input
                        type="range"
                        min={-25}
                        max={25}
                        step={0.5}
                        value={selectedBox.cy}
                        onChange={(e) => updateSelectedBox({ cy: Number(e.target.value) })}
                        className="w-full accent-[#00E0FF]"
                      />
                    </div>

                    <div className="space-y-1">
                      <div className="flex justify-between text-[10px] text-[#a2a9b0]">
                        <span>Yaw (Heading)</span>
                        <span className="text-white">
                          {Math.round((selectedBox.yaw * 180) / Math.PI)}°
                        </span>
                      </div>
                      <input
                        type="range"
                        min={-180}
                        max={180}
                        step={5}
                        value={Math.round((selectedBox.yaw * 180) / Math.PI)}
                        onChange={(e) =>
                          updateSelectedBox({
                            yaw: Number(((Number(e.target.value) * Math.PI) / 180).toFixed(3)),
                          })
                        }
                        className="w-full accent-[#00FF66]"
                      />
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* TAB 2: SYNCHRONIZED SPLIT-SCREEN (E0 vs E5_v2) */}
          {activeTab === 'split' && (
            <div className="flex-1 grid grid-cols-1 lg:grid-cols-2 divide-y lg:divide-y-0 lg:divide-x divide-[#343a3f] min-h-0 relative">
              {/* Left Pane: E0 Clear-Only Baseline */}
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
                  physics={physics}
                  syncCamera={leftSyncCam}
                  onCameraMove={handleLeftCameraMove}
                />

                <div className="absolute top-3 left-3 z-10 bg-[#21272a]/92 backdrop-blur-md border border-[#343a3f] rounded-sm px-3 py-2 space-y-1 pointer-events-none">
                  <div className="flex items-center gap-2 text-[11px] font-mono-tech text-red-400 uppercase tracking-wider">
                    <span className="w-2 h-2 rounded-full bg-red-500" />
                    E0 · Clear-Only Baseline
                  </div>
                  <div className="text-xs font-mono-tech text-slate-200">
                    Detected: <strong className="text-white">{e0Count}</strong> / {gtCount} GT ·{' '}
                    <span className="text-red-400">Missed: {Math.max(0, gtCount - e0Count)}</span>
                  </div>
                </div>
              </div>

              {/* Right Pane: E5_v2 LiDARSynthV */}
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
                  physics={physics}
                  syncCamera={rightSyncCam}
                  onCameraMove={handleRightCameraMove}
                />

                <div className="absolute top-3 left-3 z-10 bg-[#21272a]/92 backdrop-blur-md border border-[#00FF66]/45 rounded-sm px-3 py-2 space-y-1 pointer-events-none">
                  <div className="flex items-center gap-2 text-[11px] font-mono-tech text-[#00FF66] uppercase tracking-wider">
                    <span className="w-2 h-2 rounded-full bg-[#00FF66]" />
                    E5_v2 · LiDARSynthV Engine
                  </div>
                  <div className="text-xs font-mono-tech text-slate-200">
                    Detected: <strong className="text-[#00FF66]">{e5Count}</strong> / {gtCount} GT ·{' '}
                    <span className="text-[#00E0FF]">
                      {deltaBoxes >= 0 ? `+${deltaBoxes}` : deltaBoxes} vs E0
                    </span>
                  </div>
                </div>

                <div className="absolute top-3 right-3 z-10 bg-[#21272a]/90 backdrop-blur-md border border-[#343a3f] rounded-sm px-2.5 py-2 text-[10px] font-mono-tech space-y-1 text-slate-300 pointer-events-none">
                  <div className="flex items-center gap-1.5">
                    <span className="w-2 h-2 rounded-xs bg-[#00FF66]" /> Motorbike ({classCounts.motorbike})
                  </div>
                  <div className="flex items-center gap-1.5">
                    <span className="w-2 h-2 rounded-xs bg-[#00E0FF]" /> Car ({classCounts.car})
                  </div>
                  <div className="flex items-center gap-1.5">
                    <span className="w-2 h-2 rounded-xs bg-amber-400" /> Pedestrian ({classCounts.pedestrian})
                  </div>
                  <div className="flex items-center gap-1.5">
                    <span className="w-2 h-2 rounded-xs bg-red-500" /> Missed by E0
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* TAB 3: AUTO-LABELS JSON INSPECTOR */}
          {activeTab === 'json' && (
            <div className="flex-1 bg-[#121619] p-5 overflow-hidden flex flex-col gap-3">
              <div className="flex items-center justify-between bg-[#21272a] border border-[#343a3f] rounded-sm px-4 py-2.5">
                <div className="space-y-0.5">
                  <div className="text-xs font-semibold text-white">
                    Auto-Generated 3D Bounding-Box Manifest (7-DOF LiDAR Coordinates)
                  </div>
                  <div className="text-[11px] font-mono-tech text-[#a2a9b0]">
                    {manifest?.scene_id ?? '...'} · {gtCount} total labels · {extraBoxes.length} authored
                    in Studio
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    onClick={handleCopyJson}
                    className="px-3 py-1.5 rounded-sm bg-[#121619] hover:bg-black border border-[#343a3f] text-xs font-mono-tech text-slate-200 flex items-center gap-1.5 cursor-pointer"
                  >
                    {copiedJson ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-[#00FF66]" /> Copied
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5" /> Copy JSON
                      </>
                    )}
                  </button>
                  <button
                    onClick={handleDownloadJson}
                    className="px-3 py-1.5 rounded-sm bg-[#00E0FF] text-black font-semibold text-xs flex items-center gap-1.5 cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" /> Download JSON
                  </button>
                </div>
              </div>
              <pre className="flex-1 overflow-auto bg-black border border-[#343a3f] rounded-sm p-4 font-mono-tech text-xs text-slate-300 leading-relaxed select-text">
                {exportPayload || 'Loading scene manifest...'}
              </pre>
            </div>
          )}

          {/* TAB 4: VERIFIED BENCHMARK & ROI CALCULATOR */}
          {activeTab === 'roi' && (
            <div className="flex-1 min-h-0 overflow-hidden bg-[#121619]">
              <RoiDashboard />
            </div>
          )}

          {/* Loading / Error Overlay on 3D views */}
          {(activeTab === 'synth' || activeTab === 'split') && (loading || loadError) && (
            <div className="absolute inset-0 z-20 bg-black/75 flex items-center justify-center">
              <div className="px-4 py-3 rounded-sm bg-[#21272a] border border-[#343a3f] text-xs font-mono-tech text-slate-200">
                {loadError ? `Error: ${loadError}` : `Loading ${currentSceneMeta.id} point cloud...`}
              </div>
            </div>
          )}

          {/* FOXGLOVE BOTTOM TIMELINE & CAMERA BAR */}
          {(activeTab === 'synth' || activeTab === 'split') && (
            <div className="h-11 shrink-0 bg-[#121619] border-t border-[#343a3f] px-3 flex items-center justify-between gap-4">
              <div className="flex items-center gap-2 min-w-0 flex-1">
                <button
                  onClick={() => {
                    setCustomFileName(null);
                    setSceneIdx(
                      (prev) => (prev - 1 + REAL_DEMO_SCENES.length) % REAL_DEMO_SCENES.length,
                    );
                  }}
                  className="p-1.5 rounded-sm bg-[#21272a] hover:bg-[#2c3438] border border-[#343a3f] text-slate-200 cursor-pointer"
                  title="Previous scene"
                >
                  <SkipBack className="w-3.5 h-3.5" />
                </button>
                <button
                  onClick={() => setAutoPlayScenes((v) => !v)}
                  className="p-1.5 rounded-sm bg-[#00E0FF] hover:bg-[#38e8ff] text-black cursor-pointer"
                  title={autoPlayScenes ? 'Pause scene cycle' : 'Auto-cycle scenes'}
                >
                  {autoPlayScenes ? (
                    <Pause className="w-3.5 h-3.5" />
                  ) : (
                    <Play className="w-3.5 h-3.5" />
                  )}
                </button>
                <button
                  onClick={() => {
                    setCustomFileName(null);
                    setSceneIdx((prev) => (prev + 1) % REAL_DEMO_SCENES.length);
                  }}
                  className="p-1.5 rounded-sm bg-[#21272a] hover:bg-[#2c3438] border border-[#343a3f] text-slate-200 cursor-pointer"
                  title="Next scene"
                >
                  <SkipForward className="w-3.5 h-3.5" />
                </button>

                <div className="hidden sm:flex items-center gap-1 flex-1 max-w-md mx-2">
                  {REAL_DEMO_SCENES.map((s, idx) => (
                    <button
                      key={s.id}
                      onClick={() => {
                        setCustomFileName(null);
                        setSceneIdx(idx);
                      }}
                      title={s.title}
                      className={`h-2 flex-1 rounded-xs transition-colors cursor-pointer ${
                        !customFileName && idx === sceneIdx
                          ? 'bg-[#00E0FF]'
                          : idx < 5
                            ? 'bg-[#343a3f] hover:bg-[#525960]'
                            : 'bg-[#21272a] hover:bg-[#343a3f]'
                      }`}
                    />
                  ))}
                </div>

                <span className="text-[11px] font-mono-tech text-[#a2a9b0] truncate">
                  {customFileName
                    ? `Custom · ${customFileName}`
                    : `${sceneIdx + 1}/${REAL_DEMO_SCENES.length} · ${currentSceneMeta.title}`}
                </span>
              </div>

              <div className="flex items-center gap-1">
                {(
                  [
                    { id: 'ego3d', label: 'Ego 3D' },
                    { id: 'bev', label: 'BEV' },
                    { id: 'orbit', label: 'Orbit' },
                    { id: 'flythrough', label: 'FPV' },
                  ] as { id: CameraPreset; label: string }[]
                ).map((cam) => (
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
