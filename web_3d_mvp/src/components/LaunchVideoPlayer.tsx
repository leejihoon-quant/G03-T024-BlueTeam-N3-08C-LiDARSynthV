import React, { useEffect, useState } from 'react';
import { Play, Pause, RotateCcw, Maximize2, Minimize2, ArrowLeft } from 'lucide-react';
import { LidarViewport } from './LidarViewport';
import { WORLDQUANT_JSON_STREAM } from '../data/realMetrics';
import type { SceneManifest } from '../types';
import { LangToggle, useI18n } from '../i18n';

interface LaunchVideoPlayerProps {
  embedded?: boolean;
  onExit?: () => void;
  onLaunchStudio?: () => void;
}

const TOTAL_DURATION = 60.0; // 60-second English Launch Sequence

export const LaunchVideoPlayer: React.FC<LaunchVideoPlayerProps> = ({
  embedded = false,
  onExit,
  onLaunchStudio,
}) => {
  const { t } = useI18n();
  const [timeSec, setTimeSec] = useState<number>(embedded ? 13.0 : 0.0);
  const [playing, setPlaying] = useState<boolean>(true);
  const [cleanRecordMode, setCleanRecordMode] = useState<boolean>(false);

  const [manifest, setManifest] = useState<SceneManifest | null>(null);
  const [pointsBuffer, setPointsBuffer] = useState<Float32Array | null>(null);

  // Preload Top-1 Real Singapore Rain Scene (sg_true_rain_1: +34 boxes / +32 Moto+Ped over E0!)
  useEffect(() => {
    let cancelled = false;
    async function loadRealScene() {
      try {
        const rJ = await fetch('/real_demo_assets/scenes/sg_true_rain_1.json');
        const meta: SceneManifest = await rJ.json();
        const rB = await fetch(`/real_demo_assets/scenes/${meta.binary_file}`);
        const buf = await rB.arrayBuffer();
        if (!cancelled) {
          setManifest(meta);
          setPointsBuffer(new Float32Array(buf));
        }
      } catch (err) {
        console.error('Failed to preload real Singapore scene for video player:', err);
      }
    }
    loadRealScene();
    return () => {
      cancelled = true;
    };
  }, []);

  // Smooth 60fps sequence timer
  useEffect(() => {
    if (!playing) return;
    let last = performance.now();
    let raf = 0;
    const tick = (now: number) => {
      const dt = (now - last) / 1000;
      last = now;
      setTimeSec((prev) => {
        const next = prev + dt;
        return next >= TOTAL_DURATION ? 0 : next;
      });
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing]);

  // Determine current act (1..5). In embedded Hero mode, stay in clean Act 2 LiDAR flythrough so Hero typography never collides.
  const act = embedded
    ? 2
    : timeSec < 12
      ? 1
      : timeSec < 26
        ? 2
        : timeSec < 38
          ? 3
          : timeSec < 52
            ? 4
            : 5;

  const formatTC = (s: number) => {
    const mins = Math.floor(s / 60);
    const secs = Math.floor(s % 60);
    const frames = Math.floor((s % 1) * 30);
    return `00:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}:${String(frames).padStart(2, '0')}`;
  };

  const liveRain = embedded
    ? 18 + 18 * (0.5 + 0.5 * Math.sin(timeSec * 0.35))
    : act === 2
      ? Math.min(55, Math.max(0, (timeSec - 15) * 5.2))
      : act === 4
        ? 35
        : 25;

  // Support ESC key to exit OBS Clean Record Mode
  useEffect(() => {
    if (embedded) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setCleanRecordMode(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [embedded]);

  return (
    <div
      className={`relative w-full ${
        embedded ? 'h-full' : 'h-screen'
      } bg-black text-white overflow-hidden select-none`}
    >
      {/* Background Live 3D Real Singapore LiDAR Canvas (Active in Acts 2, 3, 4) */}
      <div
        className={`absolute inset-0 transition-opacity duration-700 ${
          act === 1 || act === 5 ? 'opacity-20' : act === 3 ? 'opacity-35' : 'opacity-100'
        }`}
      >
        <LidarViewport
          pointsBuffer={pointsBuffer}
          gtBoxes={manifest?.gt_boxes ?? []}
          predE0={manifest?.pred_e0 ?? []}
          predE5={manifest?.pred_e5 ?? []}
          extraBoxes={[]}
          colorMode={act === 2 ? 'cinema' : 'physics'}
          detectorView={embedded ? 'none' : act === 4 ? 'compare' : 'gt'}
          cameraPreset={act === 2 ? 'flythrough' : 'orbit'}
          pointSize={embedded ? 0.14 : act === 2 ? 0.16 : 0.14}
          liveRainMmH={liveRain}
          showEgoCar={!embedded && act !== 2}
        />
      </div>

      {/* ACT 1 (00-12s): Anthropic-inspired Minimalist Opening */}
      {act === 1 && (
        <div className="absolute inset-0 bg-black/80 flex flex-col items-center justify-center px-8 text-center">
          <p className="font-mono-tech text-[11px] uppercase tracking-[0.28em] text-[#00E0FF] mb-6">
            {t('01 / THE QUESTION', '01 / CÂU HỎI')}
          </p>
          {timeSec < 4.5 && (
            <h2 className="font-display text-3xl md:text-6xl font-light tracking-[-0.04em] max-w-4xl leading-tight">
              {t(
                'Every year, 1.19 million lives are lost on the road.',
                'Mỗi năm, 1,19 triệu người thiệt mạng vì tai nạn giao thông.',
              )}
            </h2>
          )}
          {timeSec >= 4.5 && timeSec < 8.5 && (
            <h2 className="font-display text-3xl md:text-6xl font-light tracking-[-0.04em] max-w-4xl leading-tight">
              {t(
                "In Vietnam's monsoon nights, cameras go blind—and motorbikes weave inches from danger.",
                'Trong những đêm mưa gió mùa ở Việt Nam, camera trở nên "mù"—và xe máy len lỏi chỉ cách hiểm họa trong gang tấc.',
              )}
            </h2>
          )}
          {timeSec >= 8.5 && (
            <h2 className="font-display text-4xl md:text-7xl font-normal tracking-[-0.05em] max-w-5xl leading-tight">
              {t(
                <>
                  Can we engineer a world of{' '}
                  <span className="text-[#00E0FF]">safer vision</span>?
                </>,
                <>
                  Liệu chúng ta có thể kiến tạo một thế giới với{' '}
                  <span className="text-[#00E0FF]">tầm nhìn an toàn hơn</span>?
                </>,
              )}
            </h2>
          )}
        </div>
      )}

      {/* ACT 2 (12-26s): youtube-video.mp4 Electric Blue/Green LiDAR Flythrough + REC Telemetry HUD */}
      {act === 2 && (
        <div className="absolute inset-0 pointer-events-none">
          {/* Top-Right REC Telemetry (exact youtube-video.mp4 aesthetic) */}
          <div className={`absolute ${embedded ? 'top-20' : 'top-6'} right-8 font-mono-tech text-xs text-white/90 text-right space-y-1`}>
            <div className="flex items-center justify-end gap-2">
              <span className="w-2.5 h-2.5 rounded-full bg-red-500 animate-pulse" />
              <span>REC {formatTC(timeSec)}</span>
            </div>
            <div className="text-[11px] text-white/60">1920p × 1080p · 60fps · LiDAR 32-CH</div>
          </div>

          {/* Bottom-Left Location & Live Physics Rain HUD (full film only; Hero has its own headline bottom-left) */}
          {!embedded && (
            <div className="absolute bottom-20 left-8 font-mono-tech text-xs space-y-1 text-white/90">
              <div className="text-[11px] text-[#00FF66] uppercase tracking-widest">
                {t('SE ASIA MONSOON PROXY · REAL SINGAPORE SCAN', 'ĐẠI DIỆN GIÓ MÙA ĐÔNG NAM Á · BẢN QUÉT THẬT SINGAPORE')}
              </div>
              <div>Lat 1.2966° N &nbsp;·&nbsp; Lon 103.7764° E</div>
              <div className="text-[#00E0FF]">
                {t('BEER-LAMBERT RAIN', 'MƯA BEER-LAMBERT')}: {liveRain.toFixed(1)} mm/h &nbsp;|&nbsp;{' '}
                {t('WET ROAD', 'ĐƯỜNG ƯỚT')}: 90%
              </div>
            </div>
          )}

          {!embedded && (
            <div className="absolute top-1/2 left-8 -translate-y-1/2 max-w-lg">
              <div className="font-display text-3xl md:text-5xl font-medium tracking-[-0.05em] leading-[1.05]">
                {t('Physics-driven tropical rain.', 'Mưa nhiệt đới dựa trên vật lý.')}
                <br />
                <span className="text-[#00FF66]">
                  {t('Zero manual box drawing.', 'Không cần vẽ box thủ công.')}
                </span>
              </div>
            </div>
          )}
        </div>
      )}

      {/* ACT 3 (26-38s): WorldQuant Real JSON Data Cascade */}
      {act === 3 && (
        <div className="absolute inset-0 bg-black/75 flex items-center justify-center px-6">
          <div className="max-w-5xl w-full grid grid-cols-1 md:grid-cols-12 gap-8 items-center">
            <div className="md:col-span-5 space-y-4">
              <div className="font-mono-tech text-[11px] uppercase tracking-[0.25em] text-[#00E0FF]">
                {t('03 / VERIFIED PHYSICS FIDELITY', '03 / ĐỘ TRUNG THỰC VẬT LÝ ĐÃ XÁC THỰC')}
              </div>
              <h2 className="font-display text-3xl md:text-5xl font-medium tracking-[-0.05em] leading-[1.05]">
                {t('+77.38% closer to real tropical rain.', 'Sát mưa nhiệt đới thật hơn 77.38%.')}
              </h2>
              <p className="font-editorial text-sm md:text-base text-white/75 leading-relaxed">
                {t(
                  'Calibrated against real Southeast Asian rain scans via Jensen-Shannon Divergence (js_range = 0.0004). Every synthetic scan exports a reproducible JSON manifest and 100% accurate 3D bounding boxes.',
                  'Được calibration với các bản quét mưa thật ở Đông Nam Á bằng Jensen-Shannon Divergence (js_range = 0.0004). Mỗi bản quét tổng hợp xuất ra một manifest JSON có thể tái lập và 3D bounding box chính xác 100%.',
                )}
              </p>
            </div>
            <div className="md:col-span-7 h-72 md:h-96 overflow-hidden border border-white/15 bg-black/85 p-4 relative rounded-sm">
              <div className="absolute inset-x-0 top-0 h-10 bg-gradient-to-b from-black to-transparent z-10" />
              <div className="absolute inset-x-0 bottom-0 h-10 bg-gradient-to-t from-black to-transparent z-10" />
              <pre className="font-mono-tech text-[11px] leading-relaxed text-[#00FF66]/90 animate-json-stream whitespace-pre-wrap">
                {WORLDQUANT_JSON_STREAM + '\n' + WORLDQUANT_JSON_STREAM}
              </pre>
            </div>
          </div>
        </div>
      )}

      {/* ACT 4 (38-52s): Real Singapore Rain Proof (E0 Missed vs E5_v2 Detected) */}
      {act === 4 && (
        <div className="absolute inset-0 pointer-events-none flex flex-col justify-between p-8 pb-20">
          <div className="flex items-start justify-between">
            <div className="bg-black/80 border border-white/15 px-4 py-3 rounded-sm backdrop-blur-md">
              <div className="font-mono-tech text-[10px] uppercase tracking-[0.2em] text-[#00E0FF]">
                {t('04 / REAL SINGAPORE RAIN PROOF', '04 / BẰNG CHỨNG TRÊN MƯA THẬT SINGAPORE')} · sg_true_rain_1
              </div>
              <div className="font-display text-xl md:text-2xl font-medium mt-1">
                E0 Baseline: <span className="text-red-400">18/61 {t('boxes', 'box')}</span> &nbsp;→&nbsp;{' '}
                LiDARSynth<span className="text-[#00E0FF]">V</span>:{' '}
                <span className="text-[#00FF66]">
                  {t('50/61 boxes (+32 Moto/Ped)', '50/61 box (+32 xe máy/người đi bộ)')}
                </span>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap gap-3 font-mono-tech text-xs">
            <div className="bg-black/85 border border-[#00FF66]/40 px-3.5 py-2 rounded-sm">
              {t('SG Rain Motorbike AP', 'AP xe máy mưa SG')}: <strong className="text-[#00FF66]">9.29 (9.2× E0)</strong>
            </div>
            <div className="bg-black/85 border border-[#00E0FF]/40 px-3.5 py-2 rounded-sm">
              {t('0–15m Braking Zone Car AP', 'AP ô tô vùng phanh 0–15m')}: <strong className="text-[#00E0FF]">90.96%</strong>
            </div>
            <div className="bg-black/85 border border-red-500/40 px-3.5 py-2 rounded-sm text-red-300">
              {t(
                'Red Wireframes = Vulnerable Road Users Missed by E0',
                'Khung đỏ = người tham gia giao thông dễ bị tổn thương mà E0 bỏ sót',
              )}
            </div>
          </div>
        </div>
      )}

      {/* ACT 5 (52-60s): 2021 Space Odyssey Minimalist Reveal */}
      {act === 5 && (
        <div className="absolute inset-0 bg-black/92 flex flex-col items-center justify-center text-center px-6">
          <h1 className="font-display text-5xl md:text-8xl font-medium tracking-[-0.06em] text-white">
            LiDARSynth<span className="text-[#00E0FF]">V</span>
          </h1>
          <div className="mt-4 font-mono-tech text-xs md:text-sm uppercase tracking-[0.35em] text-[#00FF66]">
            Vision · Vietnam · VinFast
          </div>
          <p className="mt-6 font-editorial text-lg md:text-2xl text-white/80 tracking-tight">
            {t('For a Clearer Autonomous Vision.', 'Vì một tầm nhìn tự hành rõ nét hơn.')}
          </p>
        </div>
      )}

      {/* Controls Bar (hidden when embedded in Hero or in Clean OBS Record Mode) */}
      {!embedded && !cleanRecordMode && (
        <div className="absolute bottom-4 inset-x-6 bg-[#121619]/90 border border-[#343a3f] backdrop-blur-md px-4 py-2.5 rounded-sm flex flex-wrap items-center justify-between gap-3 z-30">
          <div className="flex items-center gap-2">
            {onExit && (
              <button
                onClick={onExit}
                className="px-2.5 py-1 text-xs font-mono-tech text-[#c1c7cd] hover:text-white border border-[#343a3f] rounded-sm flex items-center gap-1"
              >
                <ArrowLeft className="w-3.5 h-3.5" /> {t('Landing', 'Trang chủ')}
              </button>
            )}
            <button
              onClick={() => setPlaying((p) => !p)}
              className="px-3 py-1 bg-[#00E0FF] text-black font-semibold text-xs rounded-sm flex items-center gap-1.5"
            >
              {playing ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
              {playing ? t('Pause', 'Tạm dừng') : t('Play', 'Phát')}
            </button>
            <button
              onClick={() => {
                setTimeSec(0);
                setPlaying(true);
              }}
              className="p-1.5 text-[#c1c7cd] hover:text-white border border-[#343a3f] rounded-sm"
              title={t('Restart 60s Film', 'Phát lại phim 60s')}
            >
              <RotateCcw className="w-3.5 h-3.5" />
            </button>
            <span className="font-mono-tech text-xs text-[#00E0FF] ml-2">
              {timeSec.toFixed(1)}s / 60.0s ({t('Act', 'Phần')} {act}/5)
            </span>
          </div>

          {/* Act Jump Pills */}
          <div className="flex items-center gap-1 font-mono-tech text-[11px]">
            {[
              { n: 1, t: 0, lbl: t('1. Question', '1. Câu hỏi') },
              { n: 2, t: 12, lbl: '2. LiDAR FPV' },
              { n: 3, t: 26, lbl: t('3. JSON Wall', '3. Bức tường JSON') },
              { n: 4, t: 38, lbl: '4. E0 vs E5' },
              { n: 5, t: 52, lbl: t('5. Reveal', '5. Hé lộ') },
            ].map((s) => (
              <button
                key={s.n}
                onClick={() => setTimeSec(s.t)}
                className={`px-2 py-1 rounded-sm border ${
                  act === s.n
                    ? 'bg-[#00E0FF]/20 border-[#00E0FF] text-white'
                    : 'bg-[#21272a] border-[#343a3f] text-[#a2a9b0] hover:text-white'
                }`}
              >
                {s.lbl}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2">
            <LangToggle variant="studio" />
            <button
              onClick={() => setCleanRecordMode(true)}
              className="px-2.5 py-1 text-xs font-mono-tech border border-[#00FF66]/60 text-[#00FF66] hover:bg-[#00FF66]/10 rounded-sm flex items-center gap-1.5"
              title={t(
                'Hide controls for clean OBS 60fps capture (press ESC to exit)',
                'Ẩn thanh điều khiển để quay OBS 60fps sạch (nhấn ESC để thoát)',
              )}
            >
              <Maximize2 className="w-3.5 h-3.5" /> {t('OBS Clean Record', 'Quay OBS sạch')}
            </button>
            {onLaunchStudio && (
              <button
                onClick={onLaunchStudio}
                className="px-3 py-1 bg-white text-[#0A092F] font-semibold text-xs rounded-sm"
              >
                {t('Open 3D Studio →', 'Mở 3D Studio →')}
              </button>
            )}
          </div>
        </div>
      )}

      {/* Subtle corner restore button in OBS Clean Mode */}
      {!embedded && cleanRecordMode && (
        <button
          onClick={() => setCleanRecordMode(false)}
          className="fixed bottom-3 right-3 opacity-20 hover:opacity-100 bg-black/80 border border-white/20 text-white text-[10px] font-mono-tech px-2 py-1 rounded-sm z-40 flex items-center gap-1 transition"
        >
          <Minimize2 className="w-3 h-3" /> {t('Show HUD', 'Hiện HUD')}
        </button>
      )}
    </div>
  );
};
