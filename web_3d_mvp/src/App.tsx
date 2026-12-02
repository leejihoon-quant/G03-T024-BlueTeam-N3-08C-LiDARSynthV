import React, { useEffect, useState } from 'react';
import {
  CloudRain,
  Layers,
  BarChart3,
  FileJson,
  Plus,
  RotateCcw,
  Eye,
  Video,
  Download,
  AlertTriangle,
  CheckCircle2,
  Bike,
  PersonStanding,
} from 'lucide-react';
import { LidarViewport } from './components/LidarViewport';
import { RoiDashboard } from './components/RoiDashboard';
import type {
  Box3D,
  CameraPreset,
  ColorMode,
  DetectorView,
  SceneIndexItem,
  SceneManifest,
} from './types';

type ActiveTab = 'studio' | 'labels' | 'roi';

export default function App() {
  const [activeTab, setActiveTab] = useState<ActiveTab>('studio');
  const [sceneIndex, setSceneIndex] = useState<SceneIndexItem[]>([]);
  const [selectedSceneId, setSelectedSceneId] = useState<string>('vn_rain_35');
  const [manifest, setManifest] = useState<SceneManifest | null>(null);
  const [pointsBuffer, setPointsBuffer] = useState<Float32Array | null>(null);
  const [loading, setLoading] = useState<boolean>(true);

  const [colorMode, setColorMode] = useState<ColorMode>('physics');
  const [detectorView, setDetectorView] = useState<DetectorView>('compare');
  const [cameraPreset, setCameraPreset] = useState<CameraPreset>('ego3d');
  const [pointSize, setPointSize] = useState<number>(0.15);
  const [extraBoxes, setExtraBoxes] = useState<Box3D[]>([]);

  // Load index.json once
  useEffect(() => {
    fetch('/scenes/index.json')
      .then((r) => r.json())
      .then((data: SceneIndexItem[]) => {
        setSceneIndex(data);
      })
      .catch((err) => console.error('Failed to load scene index:', err));
  }, []);

  // Load selected scene (.json + .bin)
  useEffect(() => {
    let cancelled = false;
    setLoading(true);

    async function loadScene() {
      try {
        const resJson = await fetch(`/scenes/${selectedSceneId}.json`);
        const meta: SceneManifest = await resJson.json();
        const resBin = await fetch(`/scenes/${meta.binary_file}`);
        const buf = await resBin.arrayBuffer();
        if (!cancelled) {
          setManifest(meta);
          setPointsBuffer(new Float32Array(buf));
          setLoading(false);
        }
      } catch (e) {
        console.error('Error loading scene:', e);
        if (!cancelled) setLoading(false);
      }
    }
    loadScene();
    return () => {
      cancelled = true;
    };
  }, [selectedSceneId]);

  const handleInsertObject = (cls: 'motorbike' | 'pedestrian') => {
    const idx = extraBoxes.length + 1;
    const cx = 7 + Math.random() * 14;
    const cy = (Math.random() - 0.5) * 8.5;
    const newBox: Box3D =
      cls === 'motorbike'
        ? {
            id: `live_moto_${idx}`,
            class: 'motorbike',
            cx: Number(cx.toFixed(2)),
            cy: Number(cy.toFixed(2)),
            cz: -1.05,
            dx: 1.95,
            dy: 0.78,
            dz: 1.38,
            yaw: Number(((Math.random() - 0.5) * 0.25).toFixed(2)),
            source: 'live_inserted',
            score: 0.94,
          }
        : {
            id: `live_ped_${idx}`,
            class: 'pedestrian',
            cx: Number(cx.toFixed(2)),
            cy: Number((cy > 0 ? 4.8 : -4.8).toFixed(2)),
            cz: -0.92,
            dx: 0.65,
            dy: 0.65,
            dz: 1.68,
            yaw: 1.5,
            source: 'live_inserted',
            score: 0.91,
          };
    setExtraBoxes((prev) => [...prev, newBox]);
  };

  const handleDownloadJson = () => {
    if (!manifest) return;
    const payload = {
      ...manifest,
      gt_boxes: [...manifest.gt_boxes, ...extraBoxes],
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${manifest.scene_id}_auto_labels.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const currentSummary = sceneIndex.find((s) => s.scene_id === selectedSceneId);
  const allGtBoxes = [...(manifest?.gt_boxes ?? []), ...extraBoxes];
  const missedCount =
    currentSummary ? Math.max(0, currentSummary.gt_count - currentSummary.e0_detected) : 0;

  return (
    <div className="h-screen w-screen flex flex-col bg-[#060911] text-slate-100 overflow-hidden">
      {/* Top Navigation Bar */}
      <header className="h-14 shrink-0 border-b border-slate-800/80 bg-slate-950/80 backdrop-blur-md px-5 flex items-center justify-between z-20">
        <div className="flex items-center gap-3">
          <div className="w-8 h-8 rounded-lg bg-gradient-to-br from-cyan-400 to-blue-600 flex items-center justify-center font-extrabold text-slate-950 text-xs tracking-tighter shadow-lg shadow-cyan-500/20">
            LSV
          </div>
          <div>
            <h1 className="text-sm font-bold tracking-tight text-white flex items-center gap-2">
              <span>
                LiDARSynth<span className="text-cyan-400">V</span>
              </span>
              <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-cyan-500/15 text-cyan-300 border border-cyan-500/30">
                LSV · VIETNAM MVP
              </span>
            </h1>
            <p className="text-[11px] text-slate-400">
              Physics-based Tropical Rain Simulation &amp; Auto-Annotation for VinFast
            </p>
          </div>
        </div>

        {/* Navigation Tabs */}
        <nav className="flex items-center gap-1 bg-slate-900/90 p-1 rounded-xl border border-slate-800">
          <button
            onClick={() => setActiveTab('studio')}
            className={`px-3.5 py-1.5 rounded-lg text-xs font-medium flex items-center gap-1.5 transition ${
              activeTab === 'studio'
                ? 'bg-cyan-500/20 text-cyan-300 border border-cyan-500/30'
                : 'text-slate-400 hover:text-white'
            }`}
          >
            <Layers className="w-3.5 h-3.5" /> 3D LiDAR Studio
          </button>
          <button
            onClick={() => setActiveTab('labels')}
            className={`px-3.5 py-1.5 rounded-lg text-xs font-medium flex items-center gap-1.5 transition ${
              activeTab === 'labels'
                ? 'bg-cyan-500/20 text-cyan-300 border border-cyan-500/30'
                : 'text-slate-400 hover:text-white'
            }`}
          >
            <FileJson className="w-3.5 h-3.5" /> Auto-Labels ({allGtBoxes.length})
          </button>
          <button
            onClick={() => setActiveTab('roi')}
            className={`px-3.5 py-1.5 rounded-lg text-xs font-medium flex items-center gap-1.5 transition ${
              activeTab === 'roi'
                ? 'bg-cyan-500/20 text-cyan-300 border border-cyan-500/30'
                : 'text-slate-400 hover:text-white'
            }`}
          >
            <BarChart3 className="w-3.5 h-3.5" /> Benchmark &amp; ROI
          </button>
        </nav>

        <div className="hidden md:flex items-center gap-2 text-xs text-slate-400">
          <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
          <span>60 FPS WebGL · Pre-computed + Live</span>
        </div>
      </header>

      {/* Main Content Area */}
      <main className="flex-1 relative overflow-hidden">
        {activeTab === 'studio' && (
          <div className="w-full h-full flex">
            {/* Left Control Sidebar */}
            <aside className="w-80 shrink-0 border-r border-slate-800/80 bg-slate-950/90 backdrop-blur-md p-4 flex flex-col gap-4 overflow-y-auto z-10">
              {/* Rain Intensity Control */}
              <div className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-slate-200 flex items-center gap-1.5">
                    <CloudRain className="w-4 h-4 text-cyan-400" /> Cường độ mưa nhiệt đới VN
                  </span>
                  <span className="text-xs font-mono text-cyan-300">
                    {manifest?.weather.rain_rate_mm_h ?? 0} mm/h
                  </span>
                </div>

                <div className="grid grid-cols-2 gap-1.5">
                  {sceneIndex.map((item) => (
                    <button
                      key={item.scene_id}
                      onClick={() => setSelectedSceneId(item.scene_id)}
                      className={`text-left px-2.5 py-2 rounded-lg border text-xs transition ${
                        selectedSceneId === item.scene_id
                          ? 'bg-cyan-500/20 border-cyan-400/60 text-white'
                          : 'bg-slate-900/70 border-slate-800 text-slate-400 hover:border-slate-700 hover:text-slate-200'
                      }`}
                    >
                      <div className="font-semibold">{item.rain_rate_mm_h} mm/h</div>
                      <div className="text-[10px] opacity-75 truncate">
                        {item.rain_rate_mm_h === 0
                          ? 'Trời quang'
                          : item.rain_rate_mm_h <= 15
                          ? 'Mưa rào nhẹ'
                          : item.rain_rate_mm_h <= 35
                          ? 'Mưa lớn VN'
                          : 'Mưa giông ngập'}
                      </div>
                    </button>
                  ))}
                </div>
              </div>

              {/* Detector Before/After Comparison */}
              <div className="space-y-2 pt-3 border-t border-slate-800/80">
                <span className="text-xs font-semibold text-slate-200 flex items-center gap-1.5">
                  <Eye className="w-4 h-4 text-emerald-400" /> So sánh Detector (E0 vs E5)
                </span>
                <div className="grid grid-cols-2 gap-1.5">
                  {[
                    { id: 'compare', label: 'So sánh Diff (E0/E5)' },
                    { id: 'e5', label: 'E5 · Ours (Mưa+VN)' },
                    { id: 'e0', label: 'E0 · Clear Baseline' },
                    { id: 'gt', label: 'Ground Truth Box' },
                  ].map((opt) => (
                    <button
                      key={opt.id}
                      onClick={() => setDetectorView(opt.id as DetectorView)}
                      className={`px-2.5 py-1.5 rounded-lg border text-[11px] font-medium transition ${
                        detectorView === opt.id
                          ? 'bg-emerald-500/20 border-emerald-400/60 text-emerald-200'
                          : 'bg-slate-900/70 border-slate-800 text-slate-400 hover:text-white'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>

                {/* Live Alert Summary */}
                {currentSummary && (
                  <div className="p-3 rounded-xl bg-slate-900/90 border border-slate-800 space-y-1.5 text-xs">
                    <div className="flex items-center justify-between">
                      <span className="text-slate-400">E0 (Train trời quang):</span>
                      <span className={missedCount > 0 ? 'text-rose-400 font-semibold' : 'text-slate-200'}>
                        {currentSummary.e0_detected}/{currentSummary.gt_count} box
                        {currentSummary.e0_fp > 0 ? ` (+${currentSummary.e0_fp} FP)` : ''}
                      </span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-slate-400">E5 (Dữ liệu sinh VN):</span>
                      <span className="text-emerald-400 font-semibold">
                        {currentSummary.e5_detected + extraBoxes.length}/
                        {currentSummary.gt_count + extraBoxes.length} box
                      </span>
                    </div>
                    {missedCount > 0 ? (
                      <div className="flex items-center gap-1.5 text-[11px] text-rose-300 pt-1">
                        <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                        <span>Box đỏ: E0 bỏ sót {missedCount} xe máy/người trong mưa!</span>
                      </div>
                    ) : (
                      <div className="flex items-center gap-1.5 text-[11px] text-emerald-300 pt-1">
                        <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                        <span>Trời quang: cả hai model đều ổn định.</span>
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Live Insert VN Objects */}
              <div className="space-y-2 pt-3 border-t border-slate-800/80">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-slate-200 flex items-center gap-1.5">
                    <Plus className="w-4 h-4 text-amber-400" /> Chèn vật thể VN trực tiếp
                  </span>
                  {extraBoxes.length > 0 && (
                    <button
                      onClick={() => setExtraBoxes([])}
                      className="text-[11px] text-slate-400 hover:text-rose-400 flex items-center gap-1"
                    >
                      <RotateCcw className="w-3 h-3" /> Reset
                    </button>
                  )}
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    onClick={() => handleInsertObject('motorbike')}
                    className="px-2.5 py-2 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/40 text-emerald-200 text-xs font-medium flex items-center justify-center gap-1.5 transition"
                  >
                    <Bike className="w-3.5 h-3.5" /> + Xe máy
                  </button>
                  <button
                    onClick={() => handleInsertObject('pedestrian')}
                    className="px-2.5 py-2 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/40 text-amber-200 text-xs font-medium flex items-center justify-center gap-1.5 transition"
                  >
                    <PersonStanding className="w-3.5 h-3.5" /> + Người đi bộ
                  </button>
                </div>
                <p className="text-[10px] text-slate-400">
                  Mỗi vật thể chèn vào sẽ tự động sinh nhãn 3D Box trong tab Auto-Labels.
                </p>
              </div>

              {/* Color & Camera Settings */}
              <div className="space-y-2.5 pt-3 border-t border-slate-800/80">
                <span className="text-xs font-semibold text-slate-200">Hiển thị &amp; Góc máy</span>
                <div className="grid grid-cols-3 gap-1">
                  {(['physics', 'intensity', 'height'] as ColorMode[]).map((m) => (
                    <button
                      key={m}
                      onClick={() => setColorMode(m)}
                      className={`py-1 rounded-md text-[11px] border capitalize ${
                        colorMode === m
                          ? 'bg-slate-800 border-cyan-500/50 text-cyan-300'
                          : 'bg-slate-900/50 border-slate-800 text-slate-400'
                      }`}
                    >
                      {m}
                    </button>
                  ))}
                </div>

                <div className="grid grid-cols-3 gap-1">
                  <button
                    onClick={() => setCameraPreset('ego3d')}
                    className={`py-1.5 rounded-md text-[11px] border ${
                      cameraPreset === 'ego3d'
                        ? 'bg-slate-800 border-cyan-500/50 text-white'
                        : 'bg-slate-900/50 border-slate-800 text-slate-400'
                    }`}
                  >
                    3D Ego
                  </button>
                  <button
                    onClick={() => setCameraPreset('bev')}
                    className={`py-1.5 rounded-md text-[11px] border ${
                      cameraPreset === 'bev'
                        ? 'bg-slate-800 border-cyan-500/50 text-white'
                        : 'bg-slate-900/50 border-slate-800 text-slate-400'
                    }`}
                  >
                    BEV Top
                  </button>
                  <button
                    onClick={() => setCameraPreset('orbit')}
                    className={`py-1.5 rounded-md text-[11px] border flex items-center justify-center gap-1 ${
                      cameraPreset === 'orbit'
                        ? 'bg-rose-500/20 border-rose-500/60 text-rose-200'
                        : 'bg-slate-900/50 border-slate-800 text-slate-400'
                    }`}
                  >
                    <Video className="w-3 h-3" /> Quay
                  </button>
                </div>

                <div>
                  <div className="flex justify-between text-[11px] text-slate-400 mb-1">
                    <span>Kích thước điểm LiDAR</span>
                    <span>{pointSize.toFixed(2)}</span>
                  </div>
                  <input
                    type="range"
                    min={0.08}
                    max={0.32}
                    step={0.02}
                    value={pointSize}
                    onChange={(e) => setPointSize(Number(e.target.value))}
                    className="w-full accent-cyan-400"
                  />
                </div>
              </div>
            </aside>

            {/* 3D Canvas Viewport */}
            <div className="flex-1 relative bg-[#060911]">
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
              />

              {/* Top-Right Telemetry HUD */}
              <div className="absolute top-4 right-4 bg-slate-950/75 backdrop-blur-md border border-slate-800/80 rounded-xl px-3.5 py-2.5 text-xs space-y-1 pointer-events-none">
                <div className="font-semibold text-white">
                  {manifest?.metadata.title ?? 'Loading scene...'}
                </div>
                <div className="text-[11px] text-slate-400 font-mono">
                  Points: {(manifest?.num_points ?? 0).toLocaleString()} | Wetness:{' '}
                  {Math.round((manifest?.weather.wet_road_level ?? 0) * 100)}%
                </div>
              </div>

              {/* Bottom Legend HUD */}
              <div className="absolute bottom-4 left-4 right-4 flex flex-wrap items-center justify-between gap-2 pointer-events-none">
                <div className="bg-slate-950/80 backdrop-blur-md border border-slate-800/80 rounded-xl px-3.5 py-2 flex flex-wrap items-center gap-4 text-[11px] text-slate-300">
                  <span className="flex items-center gap-1.5">
                    <span className="w-2.5 h-2.5 rounded-full bg-emerald-400" /> Vật thể VN chèn / E5 bắt chuẩn
                  </span>
                  <span className="flex items-center gap-1.5">
                    <span className="w-2.5 h-2.5 rounded-full bg-rose-500" /> Hạt mưa tán xạ / E0 bỏ sót
                  </span>
                  <span className="flex items-center gap-1.5">
                    <span className="w-2.5 h-2.5 rounded-full bg-purple-400" /> Nước bắn bánh xe (Spray)
                  </span>
                  <span className="flex items-center gap-1.5">
                    <span className="w-2.5 h-2.5 rounded-full bg-orange-500" /> False Positive (E0)
                  </span>
                </div>
              </div>

              {loading && (
                <div className="absolute inset-0 bg-slate-950/60 flex items-center justify-center text-sm text-cyan-300">
                  Đang nạp point cloud 3D...
                </div>
              )}
            </div>
          </div>
        )}

        {activeTab === 'labels' && (
          <div className="max-w-6xl mx-auto p-6 h-full flex flex-col gap-4 overflow-hidden">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-lg font-bold text-white">Auto-Annotation &amp; Reproducible Manifest</h2>
                <p className="text-xs text-slate-400">
                  Mọi khung hình sinh ra đều lưu seed={manifest?.weather.seed}, tham số mưa và 100% nhãn 3D Box tự động (chuẩn KITTI/nuScenes).
                </p>
              </div>
              <button
                onClick={handleDownloadJson}
                className="px-4 py-2 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-semibold text-xs flex items-center gap-2 transition"
              >
                <Download className="w-4 h-4" /> Tải bộ nhãn JSON
              </button>
            </div>

            <div className="flex-1 overflow-auto rounded-2xl border border-slate-800 bg-slate-900/60">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-950/90 text-slate-400 sticky top-0">
                  <tr>
                    <th className="p-3">ID</th>
                    <th className="p-3">Lớp vật thể</th>
                    <th className="p-3">Tâm (cx, cy, cz)</th>
                    <th className="p-3">Kích thước (dx, dy, dz)</th>
                    <th className="p-3">Yaw (rad)</th>
                    <th className="p-3">Nguồn sinh nhãn</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70 font-mono">
                  {allGtBoxes.map((b) => (
                    <tr key={b.id} className="hover:bg-slate-800/40">
                      <td className="p-3 text-cyan-300">{b.id}</td>
                      <td className="p-3">
                        <span
                          className={`px-2 py-0.5 rounded-full text-[11px] font-sans font-medium ${
                            b.class === 'motorbike'
                              ? 'bg-emerald-500/15 text-emerald-300'
                              : b.class === 'pedestrian'
                              ? 'bg-amber-500/15 text-amber-300'
                              : 'bg-sky-500/15 text-sky-300'
                          }`}
                        >
                          {b.class}
                        </span>
                      </td>
                      <td className="p-3 text-slate-300">
                        ({b.cx.toFixed(1)}, {b.cy.toFixed(1)}, {b.cz.toFixed(1)})
                      </td>
                      <td className="p-3 text-slate-300">
                        {b.dx.toFixed(2)} × {b.dy.toFixed(2)} × {b.dz.toFixed(2)}
                      </td>
                      <td className="p-3 text-slate-400">{b.yaw.toFixed(2)}</td>
                      <td className="p-3 font-sans text-slate-300">
                        {b.source === 'inserted_vn_bank'
                          ? 'Auto-Label (VN Bank)'
                          : b.source === 'live_inserted'
                          ? 'Live Web Inserted'
                          : 'Original Clear Scan'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {activeTab === 'roi' && <RoiDashboard />}
      </main>
    </div>
  );
}
