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
} from 'lucide-react';
import { LidarViewport, type CameraSyncState } from '../components/LidarViewport';
import { RoiDashboard } from '../components/RoiDashboard';
import { REAL_DEMO_SCENES } from '../data/realMetrics';
import { LangToggle, useI18n } from '../i18n';
import type {
  Box3D,
  CameraPreset,
  ColorMode,
  DetectorView,
  SceneManifest,
} from '../types';

interface FoxgloveStudioProps {
  initialTab?: '3d' | 'split' | 'json' | 'roi';
  onBackLanding: () => void;
  onOpenVideo: () => void;
}

export const FoxgloveStudio: React.FC<FoxgloveStudioProps> = ({
  initialTab = 'split',
  onBackLanding,
  onOpenVideo,
}) => {
  const { t } = useI18n();
  const [activeTab, setActiveTab] = useState<'3d' | 'split' | 'json' | 'roi'>(initialTab);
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
  const [liveRainMmH, setLiveRainMmH] = useState<number>(35);
  const [extraBoxes, setExtraBoxes] = useState<Box3D[]>([]);
  const [autoPlayScenes, setAutoPlayScenes] = useState<boolean>(false);
  const [copiedJson, setCopiedJson] = useState<boolean>(false);

  // Synchronized split-screen camera states
  const [leftSyncCam, setLeftSyncCam] = useState<CameraSyncState | null>(null);
  const [rightSyncCam, setRightSyncCam] = useState<CameraSyncState | null>(null);

  const currentSceneMeta = REAL_DEMO_SCENES[sceneIdx];

  // Load selected real binary + JSON manifest from /real_demo_assets/
  useEffect(() => {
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
          setLiveRainMmH(currentSceneMeta.rainMmH);
          setExtraBoxes([]);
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
  }, [currentSceneMeta]);

  // Optional auto-cycle playback across scenes
  useEffect(() => {
    if (!autoPlayScenes) return;
    const id = window.setInterval(() => {
      setSceneIdx((prev) => (prev + 1) % REAL_DEMO_SCENES.length);
    }, 4500);
    return () => window.clearInterval(id);
  }, [autoPlayScenes]);

  // Inject ground-aligned Vietnamese road actor live
  const injectVnActor = (cls: 'motorbike' | 'pedestrian') => {
    const idx = extraBoxes.length + 1;
    const x = 9 + ((idx * 4.7) % 16);
    const y = (idx % 2 === 0 ? 1 : -1) * (1.8 + ((idx * 1.9) % 5.5));
    const dz = cls === 'motorbike' ? 1.52 : 1.72;
    const newBox: Box3D = {
      id: `live_${cls}_${idx}`,
      class: cls,
      cx: Number(x.toFixed(2)),
      cy: Number(y.toFixed(2)),
      cz: Number((-1.75 + dz * 0.5).toFixed(2)),
      dx: cls === 'motorbike' ? 1.95 : 0.65,
      dy: cls === 'motorbike' ? 0.8 : 0.65,
      dz,
      yaw: 0.04 * (idx % 3 === 0 ? -1 : 1),
      source: 'live_inserted',
      score: 0.99,
    };
    setExtraBoxes((prev) => [...prev, newBox]);
  };

  // Export live JSON manifest
  const exportPayload = useMemo(() => {
    if (!manifest) return '';
    return JSON.stringify(
      {
        engine: 'LiDARSynthV_Studio_v2.0',
        scene_id: manifest.scene_id,
        live_rain_mm_h: liveRainMmH,
        num_points_raw: manifest.num_points,
        counts: {
          gt_boxes: manifest.gt_boxes.length + extraBoxes.length,
          pred_e0: manifest.pred_e0.length,
          pred_e5_v2: manifest.pred_e5.length + extraBoxes.length,
          live_injected_vn_actors: extraBoxes.length,
        },
        live_injected_boxes: extraBoxes,
        pred_e5_v2_boxes: manifest.pred_e5.slice(0, 20),
        gt_boxes_preview: manifest.gt_boxes.slice(0, 20),
      },
      null,
      2,
    );
  }, [manifest, liveRainMmH, extraBoxes]);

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

  const handleLeftCameraMove = useCallback((cam: CameraSyncState) => {
    setRightSyncCam(cam);
  }, []);

  const handleRightCameraMove = useCallback((cam: CameraSyncState) => {
    setLeftSyncCam(cam);
  }, []);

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

  return (
    <div className="h-screen w-screen flex flex-col bg-[#121619] text-slate-100 overflow-hidden select-none">
      {/* FOXGLOVE TOP CHROME BAR (#121619 + 1px #343a3f border) */}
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
            { id: 'split' as const, label: t('Split E0 vs E5', 'So sánh E0 vs E5'), icon: Columns2 },
            { id: '3d' as const, label: '3D Viewport', icon: Box },
            { id: 'json' as const, label: 'Auto-Labels JSON', icon: FileJson },
            { id: 'roi' as const, label: 'Benchmark & ROI', icon: BarChart3 },
          ].map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                onClick={() => setActiveTab(tab.id)}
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
        </div>
      </header>

      {/* MAIN WORKSPACE BODY */}
      <div className="flex-1 flex min-h-0 overflow-hidden">
        {/* LEFT FOXGLOVE INSPECTOR SIDEBAR (Hidden on ROI tab for full-width analytics) */}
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
                {sidebarOpen ? (
                  <ChevronLeft className="w-3.5 h-3.5" />
                ) : (
                  <ChevronRight className="w-3.5 h-3.5" />
                )}
              </button>
            </div>

            {sidebarOpen && (
              <div className="flex-1 overflow-y-auto p-3 space-y-4">
                {/* Real Dataset Selector */}
                <div className="space-y-2">
                  <div className="text-[10px] font-mono-tech uppercase tracking-wider text-[#a2a9b0]">
                    {t('Real Singapore LiDAR Scenes (8)', 'Scene LiDAR thật Singapore (8)')}
                  </div>
                  <div className="space-y-1">
                    {REAL_DEMO_SCENES.map((s, idx) => {
                      const selected = idx === sceneIdx;
                      return (
                        <button
                          key={s.id}
                          onClick={() => setSceneIdx(idx)}
                          className={`w-full text-left px-2.5 py-2 rounded-sm border transition-colors cursor-pointer ${
                            selected
                              ? 'bg-[#21272a] border-[#00E0FF]/70 text-white'
                              : 'bg-[#171c20] border-[#343a3f]/60 text-[#a2a9b0] hover:text-white hover:border-[#343a3f]'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs font-medium truncate">{t(s.title, s.titleVi)}</span>
                            {s.vnGain !== undefined ? (
                              <span className="text-[10px] font-mono-tech text-[#00FF66] shrink-0">
                                +{s.vnGain} VRU
                              </span>
                            ) : (
                              <span className="text-[10px] font-mono-tech text-[#00E0FF] shrink-0">
                                {s.rainMmH} mm/h
                              </span>
                            )}
                          </div>
                          <div className="text-[10px] text-[#a2a9b0] truncate mt-0.5">
                            {t(s.subtitle, s.subtitleVi)}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Live Beer-Lambert Rain Slider */}
                <div className="p-3 rounded-sm bg-[#21272a] border border-[#343a3f] space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-mono-tech text-slate-200 flex items-center gap-1.5">
                      <CloudRain className="w-3.5 h-3.5 text-[#00E0FF]" />
                      {t('Live Rain Rate', 'Lượng mưa trực tiếp')}
                    </span>
                    <span className="text-xs font-mono-tech font-semibold text-[#00E0FF]">
                      {liveRainMmH} mm/h
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={60}
                    step={1}
                    value={liveRainMmH}
                    onChange={(e) => setLiveRainMmH(Number(e.target.value))}
                    className="w-full accent-[#00E0FF]"
                  />
                  <div className="flex justify-between text-[10px] font-mono-tech text-[#a2a9b0]">
                    <span>{t('0 Clear', '0 Quang')}</span>
                    <span>{t('35 Monsoon', '35 Gió mùa')}</span>
                    <span>{t('60 Storm', '60 Bão')}</span>
                  </div>
                </div>

                {/* Rendering & Point Cloud Options */}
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

                  <div className="space-y-1 pt-1">
                    <div className="flex justify-between text-[11px] font-mono-tech text-[#a2a9b0]">
                      <span>{t('Point Size', 'Kích thước điểm')}</span>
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

                {/* Live VN Object Injection */}
                <div className="p-3 rounded-sm bg-[#21272a] border border-[#343a3f] space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="text-[10px] font-mono-tech uppercase tracking-wider text-[#a2a9b0]">
                      {t('VN Actor Injection', 'Object Insertion VN')}
                    </span>
                    {extraBoxes.length > 0 && (
                      <button
                        onClick={() => setExtraBoxes([])}
                        className="text-[10px] font-mono-tech text-red-400 hover:text-red-300 flex items-center gap-1 cursor-pointer"
                      >
                        <RotateCcw className="w-3 h-3" /> {t('Reset', 'Đặt lại')} ({extraBoxes.length})
                      </button>
                    )}
                  </div>
                  <div className="grid grid-cols-2 gap-1.5">
                    <button
                      onClick={() => injectVnActor('motorbike')}
                      className="py-1.5 px-2 rounded-sm bg-[#121619] hover:bg-[#1a2228] border border-[#00FF66]/45 text-[#00FF66] text-[11px] font-mono-tech flex items-center justify-center gap-1 cursor-pointer"
                    >
                      <Plus className="w-3 h-3" /> {t('Motorbike', 'Xe máy')}
                    </button>
                    <button
                      onClick={() => injectVnActor('pedestrian')}
                      className="py-1.5 px-2 rounded-sm bg-[#121619] hover:bg-[#1a2228] border border-amber-400/45 text-amber-300 text-[11px] font-mono-tech flex items-center justify-center gap-1 cursor-pointer"
                    >
                      <Plus className="w-3 h-3" /> {t('Pedestrian', 'Người đi bộ')}
                    </button>
                  </div>
                </div>
              </div>
            )}
          </aside>
        )}

        {/* CENTER CONTENT AREA */}
        <main className="flex-1 flex flex-col min-w-0 bg-black relative">
          {/* TAB 1: SYNCHRONIZED SPLIT-SCREEN (E0 vs E5_v2) */}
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
                  liveRainMmH={liveRainMmH}
                  syncCamera={leftSyncCam}
                  onCameraMove={handleLeftCameraMove}
                />

                {/* Foxglove Docked Floating Badge — Left */}
                <div className="absolute top-3 left-3 z-10 bg-[#21272a]/92 backdrop-blur-md border border-[#343a3f] rounded-sm px-3 py-2 space-y-1 pointer-events-none">
                  <div className="flex items-center gap-2 text-[11px] font-mono-tech text-red-400 uppercase tracking-wider">
                    <span className="w-2 h-2 rounded-full bg-red-500" />
                    {t('E0 · Clear-Only Baseline', 'E0 · Baseline chỉ trời quang')}
                  </div>
                  <div className="text-xs font-mono-tech text-slate-200">
                    {t('Detected', 'Phát hiện')}: <strong className="text-white">{e0Count}</strong> / {gtCount} GT ·{' '}
                    <span className="text-red-400">
                      {t('Missed', 'Bỏ sót')}: {Math.max(0, gtCount - e0Count)}
                    </span>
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
                  liveRainMmH={liveRainMmH}
                  syncCamera={rightSyncCam}
                  onCameraMove={handleRightCameraMove}
                />

                {/* Foxglove Docked Floating Badge — Right */}
                <div className="absolute top-3 left-3 z-10 bg-[#21272a]/92 backdrop-blur-md border border-[#00FF66]/45 rounded-sm px-3 py-2 space-y-1 pointer-events-none">
                  <div className="flex items-center gap-2 text-[11px] font-mono-tech text-[#00FF66] uppercase tracking-wider">
                    <span className="w-2 h-2 rounded-full bg-[#00FF66]" />
                    E5_v2 · LiDARSynthV Engine
                  </div>
                  <div className="text-xs font-mono-tech text-slate-200">
                    {t('Detected', 'Phát hiện')}: <strong className="text-[#00FF66]">{e5Count}</strong> / {gtCount} GT ·{' '}
                    <span className="text-[#00E0FF]">
                      {deltaBoxes >= 0 ? `+${deltaBoxes}` : deltaBoxes} {t('vs E0', 'so với E0')}
                    </span>
                  </div>
                </div>

                {/* Top-Right Compact Legend */}
                <div className="absolute top-3 right-3 z-10 bg-[#21272a]/90 backdrop-blur-md border border-[#343a3f] rounded-sm px-2.5 py-2 text-[10px] font-mono-tech space-y-1 text-slate-300 pointer-events-none">
                  <div className="flex items-center gap-1.5">
                    <span className="w-2 h-2 rounded-xs bg-[#00FF66]" /> {t('Motorbike', 'Xe máy')} ({classCounts.motorbike})
                  </div>
                  <div className="flex items-center gap-1.5">
                    <span className="w-2 h-2 rounded-xs bg-[#00E0FF]" /> {t('Car', 'Ô tô')} ({classCounts.car})
                  </div>
                  <div className="flex items-center gap-1.5">
                    <span className="w-2 h-2 rounded-xs bg-amber-400" /> {t('Pedestrian', 'Người đi bộ')} ({classCounts.pedestrian})
                  </div>
                  <div className="flex items-center gap-1.5">
                    <span className="w-2 h-2 rounded-xs bg-red-500" /> {t('Missed by E0', 'E0 bỏ sót')}
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* TAB 2: FULL SINGLE 3D VIEWPORT */}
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
                liveRainMmH={liveRainMmH}
              />

              {/* Docked Foxglove Floating Telemetry Inspector */}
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
                  <span className="text-[#a2a9b0]">{t('Raw Points', 'Số điểm gốc')}</span>
                  <span className="text-right text-white">
                    {(manifest?.num_points ?? 0).toLocaleString()}
                  </span>
                  <span className="text-[#a2a9b0]">{t('Rain Rate', 'Lượng mưa')}</span>
                  <span className="text-right text-[#00E0FF]">{liveRainMmH} mm/h</span>
                  <span className="text-[#a2a9b0]">E0 Baseline</span>
                  <span className="text-right text-red-400">{e0Count} {t('boxes', 'box')}</span>
                  <span className="text-[#a2a9b0]">E5_v2 LiDARSynthV</span>
                  <span className="text-right text-[#00FF66]">{e5Count} {t('boxes', 'box')}</span>
                  <span className="text-[#a2a9b0]">Ground Truth</span>
                  <span className="text-right text-white">{gtCount} {t('boxes', 'box')}</span>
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
                    {t(
                      'Auto-Generated 3D Bounding-Box Manifest (7-DOF LiDAR Coordinates)',
                      'Manifest 3D Bounding Box tự sinh (Coordinate System LiDAR 7-DOF)',
                    )}
                  </div>
                  <div className="text-[11px] font-mono-tech text-[#a2a9b0]">
                    {manifest?.scene_id ?? '...'} ·{' '}
                    {t(
                      `${gtCount} GT boxes · ${extraBoxes.length} live inserted · 100% deterministic`,
                      `${gtCount} box GT · ${extraBoxes.length} chèn trực tiếp · 100% tất định`,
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

          {/* TAB 4: VERIFIED BENCHMARK & ROI CALCULATOR */}
          {activeTab === 'roi' && (
            <div className="flex-1 min-h-0 overflow-hidden bg-[#121619]">
              <RoiDashboard />
            </div>
          )}

          {/* Loading / Error Overlay on 3D views */}
          {(activeTab === '3d' || activeTab === 'split') && (loading || loadError) && (
            <div className="absolute inset-0 z-20 bg-black/75 flex items-center justify-center">
              <div className="px-4 py-3 rounded-sm bg-[#21272a] border border-[#343a3f] text-xs font-mono-tech text-slate-200">
                {loadError
                  ? `${t('Error', 'Lỗi')}: ${loadError}`
                  : t(
                      `Loading ${currentSceneMeta.id} point cloud...`,
                      `Đang tải point cloud ${currentSceneMeta.id}...`,
                    )}
              </div>
            </div>
          )}

          {/* FOXGLOVE BOTTOM TIMELINE & CAMERA BAR (on 3D / Split views) */}
          {(activeTab === '3d' || activeTab === 'split') && (
            <div className="h-11 shrink-0 bg-[#121619] border-t border-[#343a3f] px-3 flex items-center justify-between gap-4">
              {/* Scene Playback Scrubber */}
              <div className="flex items-center gap-2 min-w-0 flex-1">
                <button
                  onClick={() =>
                    setSceneIdx((prev) => (prev - 1 + REAL_DEMO_SCENES.length) % REAL_DEMO_SCENES.length)
                  }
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
                  {autoPlayScenes ? (
                    <Pause className="w-3.5 h-3.5" />
                  ) : (
                    <Play className="w-3.5 h-3.5" />
                  )}
                </button>
                <button
                  onClick={() => setSceneIdx((prev) => (prev + 1) % REAL_DEMO_SCENES.length)}
                  className="p-1.5 rounded-sm bg-[#21272a] hover:bg-[#2c3438] border border-[#343a3f] text-slate-200 cursor-pointer"
                  title={t('Next scene', 'Scene tiếp theo')}
                >
                  <SkipForward className="w-3.5 h-3.5" />
                </button>

                {/* Timeline ticks */}
                <div className="hidden sm:flex items-center gap-1 flex-1 max-w-md mx-2">
                  {REAL_DEMO_SCENES.map((s, idx) => (
                    <button
                      key={s.id}
                      onClick={() => setSceneIdx(idx)}
                      title={t(s.title, s.titleVi)}
                      className={`h-2 flex-1 rounded-xs transition-colors cursor-pointer ${
                        idx === sceneIdx
                          ? 'bg-[#00E0FF]'
                          : idx < 5
                            ? 'bg-[#343a3f] hover:bg-[#525960]'
                            : 'bg-[#21272a] hover:bg-[#343a3f]'
                      }`}
                    />
                  ))}
                </div>

                <span className="text-[11px] font-mono-tech text-[#a2a9b0] truncate">
                  {sceneIdx + 1}/{REAL_DEMO_SCENES.length} ·{' '}
                  <span className="text-slate-200">{t(currentSceneMeta.title, currentSceneMeta.titleVi)}</span>
                </span>
              </div>

              {/* Camera Presets */}
              <div className="flex items-center gap-1">
                {(
                  [
                    { id: 'ego3d', label: 'Ego 3D' },
                    { id: 'bev', label: 'BEV' },
                    { id: 'orbit', label: t('Orbit', 'Quỹ đạo') },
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
