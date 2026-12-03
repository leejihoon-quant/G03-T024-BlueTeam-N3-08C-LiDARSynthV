import React, { useEffect, useState } from 'react';
import {
  ArrowRight,
  Play,
  Layers,
  CloudRain,
  ShieldCheck,
  Cpu,
  CheckCircle2,
  Terminal,
  Sparkles,
} from 'lucide-react';
import { LaunchVideoPlayer } from '../components/LaunchVideoPlayer';
import {
  REAL_BENCHMARK_ROWS,
  REAL_CALIBRATION_STATS,
  WORLDQUANT_JSON_STREAM,
} from '../data/realMetrics';

interface LandingPageProps {
  onOpenStudio: (initialTab?: 'synth' | 'split' | 'roi') => void;
  onOpenVideo: () => void;
}

export const LandingPage: React.FC<LandingPageProps> = ({
  onOpenStudio,
  onOpenVideo,
}) => {
  const [scrolled, setScrolled] = useState(false);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 40);
    window.addEventListener('scroll', onScroll, { passive: true });
    onScroll();
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  const scrollToSection = (id: string) => {
    const el = document.getElementById(id);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };

  const e5Row = REAL_BENCHMARK_ROWS.find((r) => r.id === 'E5_v2')!;

  return (
    <div className="min-h-screen bg-white text-[#0A092F] font-editorial selection:bg-[#00E0FF]/25 selection:text-[#0A092F]">
      {/* Fixed Wayve-style Navigation Bar: Dark Glass over Hero -> Crisp Frosted White on Scroll */}
      <header
        className={`fixed top-0 inset-x-0 z-50 h-16 transition-colors duration-150 ${
          scrolled
            ? 'bg-white/95 backdrop-blur-xl border-b border-slate-200 shadow-xs'
            : 'bg-black/35 backdrop-blur-md border-b border-white/10'
        }`}
      >
        <div className="max-w-7xl mx-auto h-full px-6 flex items-center justify-between">
          <button
            type="button"
            onClick={() => scrollToSection('top')}
            className="flex items-center gap-2.5 group cursor-pointer"
          >
            <div
              className={`w-8 h-8 rounded-full flex items-center justify-center font-display font-bold text-sm border ${
                scrolled
                  ? 'bg-[#0A092F] text-[#00E0FF] border-[#0A092F]'
                  : 'bg-white/10 text-[#00E0FF] border-white/25'
              }`}
            >
              V
            </div>
            <span
              className={`font-display font-semibold text-lg tracking-[-0.04em] ${
                scrolled ? 'text-[#0A092F]' : 'text-white'
              }`}
            >
              LiDARSynth<span className="text-[#00E0FF]">V</span>
            </span>
          </button>

          <nav className="hidden md:flex items-center gap-8 text-sm font-medium">
            {[
              { id: 'vision', label: 'Vision' },
              { id: 'physics', label: 'Physics Engine' },
              { id: 'benchmarks', label: 'True-Rain Benchmarks' },
            ].map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => scrollToSection(item.id)}
                className={`cursor-pointer ${
                  scrolled
                    ? 'text-[#0A092F]/80 hover:text-[#0A092F]'
                    : 'text-white/85 hover:text-white'
                }`}
              >
                {item.label}
              </button>
            ))}
            <button
              type="button"
              onClick={onOpenVideo}
              className={`cursor-pointer ${
                scrolled
                  ? 'text-[#0A092F]/80 hover:text-[#0A092F]'
                  : 'text-white/85 hover:text-white'
              }`}
            >
              Launch Film
            </button>
          </nav>

          <button
            type="button"
            onClick={() => onOpenStudio('synth')}
            className={`wayve-pill px-5 py-2 rounded-[1.5em] text-sm font-semibold flex items-center gap-2 cursor-pointer border ${
              scrolled
                ? 'bg-[#0A092F] text-white border-[#0A092F]'
                : 'bg-white text-[#0A092F] border-white'
            }`}
          >
            Launch Studio
            <ArrowRight className="w-4 h-4" />
          </button>
        </div>
      </header>

      {/* SECTION 1: Full-Bleed Dark Cinema Hero (Wayve .promo-a layout + Real 3D LiDAR Backdrop) */}
      <section
        id="top"
        className="relative min-h-[92vh] w-full bg-black text-white overflow-hidden flex items-end"
      >
        {/* Live Three.js Real Singapore Rain Point-Cloud Film */}
        <div className="absolute inset-0">
          <LaunchVideoPlayer embedded />
        </div>

        {/* Dual editorial scrim: bottom + left vignette for razor-sharp typography over live 3D LiDAR */}
        <div
          className="absolute inset-0 pointer-events-none"
          style={{
            background:
              'linear-gradient(90deg, rgba(0,0,0,0.84) 0%, rgba(0,0,0,0.52) 48%, rgba(0,0,0,0.12) 100%), linear-gradient(180deg, rgba(0,0,0,0.35) 0%, rgba(0,0,0,0.10) 45%, rgba(0,0,0,0.90) 100%)',
          }}
        />

        <div className="relative z-10 max-w-7xl mx-auto w-full px-6 pb-16 pt-32">
          <div className="max-w-3xl space-y-6">
            <div className="inline-flex items-center gap-2.5 px-3.5 py-1.5 rounded-full bg-white/10 backdrop-blur-md border border-white/15 text-[11px] font-mono-tech tracking-[0.14em] uppercase text-[#00E0FF]">
              <span className="w-1.5 h-1.5 rounded-full bg-[#00FF66] animate-pulse" />
              Physics-Driven 3D LiDAR Synthesis · Vietnam &amp; VinFast
            </div>

            <h1 className="font-display font-medium text-5xl sm:text-6xl lg:text-[74px] leading-[1.02] tracking-[-0.06em] text-white">
              For a Clearer
              <br />
              Autonomous <span className="text-[#00E0FF]">V</span>ision.
            </h1>

            <p className="text-base sm:text-lg text-slate-300 max-w-2xl leading-relaxed">
              Monsoon downpours, wet specular asphalt, and dense motorbike traffic blind clear-weather
              autonomous detectors. LiDARSynthV synthesizes physically calibrated rain and ground-aligned
              Southeast Asian road users directly in 3D point clouds—with 100% automatic 3D labels.
            </p>

            <div className="flex flex-wrap items-center gap-3.5 pt-2">
              <button
                onClick={() => onOpenStudio('synth')}
                className="wayve-pill px-6 py-3.5 rounded-[1.5em] bg-white text-[#0A092F] font-semibold text-sm flex items-center gap-2.5 cursor-pointer border border-white"
              >
                Open Interactive 3D Studio
                <ArrowRight className="w-4 h-4" />
              </button>

              <button
                onClick={onOpenVideo}
                className="px-6 py-3.5 rounded-[1.5em] bg-white/10 hover:bg-white/15 backdrop-blur-md text-white border border-white/30 hover:border-[#00E0FF] font-semibold text-sm flex items-center gap-2.5 transition-all cursor-pointer"
              >
                <Play className="w-4 h-4 text-[#00E0FF] fill-current" />
                Watch 60s Launch Film
              </button>
            </div>
          </div>

          {/* Bottom-right live verification strip */}
          <div className="mt-12 pt-6 border-t border-white/15 grid grid-cols-2 sm:grid-cols-4 gap-6 text-left">
            <div>
              <div className="font-mono-tech text-2xl sm:text-3xl font-semibold text-white">
                +77.38%
              </div>
              <div className="text-xs text-slate-400 mt-1">
                Closer to real rain physics vs random noise (JS 0.0100)
              </div>
            </div>
            <div>
              <div className="font-mono-tech text-2xl sm:text-3xl font-semibold text-[#00FF66]">
                9.2×
              </div>
              <div className="text-xs text-slate-400 mt-1">
                Motorbike AP gain in real Singapore rain vs clear baseline
              </div>
            </div>
            <div>
              <div className="font-mono-tech text-2xl sm:text-3xl font-semibold text-[#00E0FF]">
                90.96%
              </div>
              <div className="text-xs text-slate-400 mt-1">
                0–15m critical braking-zone Car AP under real rain
              </div>
            </div>
            <div>
              <div className="font-mono-tech text-2xl sm:text-3xl font-semibold text-white">
                100%
              </div>
              <div className="text-xs text-slate-400 mt-1">
                Automatic 3D bounding-box labels (~14× faster than manual QA)
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* SECTION 2: Wayve White Editorial Statement — Why V Matters */}
      <section id="vision" className="bg-white py-24 sm:py-28 px-6">
        <div className="max-w-7xl mx-auto">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-12 items-start">
            <div className="lg:col-span-5">
              <div className="text-xs font-mono-tech uppercase tracking-[0.16em] text-[#50BBCF] font-semibold mb-4">
                01 / THE SAFETY GAP
              </div>
              <h2 className="font-display font-medium text-3xl sm:text-5xl leading-[1.06] tracking-[-0.05em] text-[#0A092F]">
                Vietnam&apos;s monsoon night breaks clear-weather perception.
              </h2>
            </div>

            <div className="lg:col-span-7 space-y-5 text-[#535353] text-base sm:text-lg leading-relaxed">
              <p>
                Autonomous driving stacks validated on dry Western highways fail rapidly on
                Southeast Asian streets: tropical rainfall scatters 905 nm laser pulses, wet
                asphalt causes specular signal dropouts, and closely packed motorbikes disappear
                inside point-cloud noise. On real Singapore rain scans, a clear-weather detector
                drops to just <strong className="text-[#0A092F]">1.01 Motorbike AP</strong>.
              </p>
              <p>
                Collecting and manually annotating 3D LiDAR rain frames costs roughly{' '}
                <strong className="text-[#0A092F]">114 seconds per bounding box</strong> and cannot
                safely stage near-miss edge cases. <strong className="text-[#0A092F]">LiDARSynthV</strong>{' '}
                turns every existing clear-weather fleet scan into calibrated monsoon training data
                with exact ground-truth labels ready for CenterPoint-Pillars training.
              </p>
            </div>
          </div>

          {/* The Three Meanings of V */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-6 mt-16">
            {[
              {
                tag: 'V · 01',
                title: 'Vision',
                desc: 'Preserve 3D LiDAR spatial geometry when cameras suffer glare, low light, and windshield rain distortion.',
              },
              {
                tag: 'V · 02',
                title: 'Vietnam',
                desc: 'Engineered strictly for tropical monsoon rain (0–55 mm/h), wet roads, and high-density motorbikes & pedestrians—zero snow assumptions.',
              },
              {
                tag: 'V · 03',
                title: 'VinFast',
                desc: 'Built as a reproducible data-generation and ROI decision engine tailored for domestic ADAS & urban autonomy fleets.',
              },
            ].map((item) => (
              <div
                key={item.tag}
                className="p-8 rounded-2xl border border-slate-200 bg-white hover:border-[#0A092F]/30 transition-colors"
              >
                <div className="font-mono-tech text-xs text-[#50BBCF] font-semibold tracking-wider">
                  {item.tag}
                </div>
                <h3 className="font-display font-medium text-2xl tracking-[-0.04em] text-[#0A092F] mt-3">
                  {item.title}
                </h3>
                <p className="text-sm text-[#535353] leading-relaxed mt-3">{item.desc}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* SECTION 3: Dark Navy Feature Block + WorldQuant Live Real JSON Stream */}
      <section id="physics" className="bg-[#0A092F] text-white py-24 sm:py-28 px-6">
        <div className="max-w-7xl mx-auto grid grid-cols-1 lg:grid-cols-12 gap-12 items-center">
          {/* Left: 4 Physics Pillars */}
          <div className="lg:col-span-6 space-y-8">
            <div>
              <div className="text-xs font-mono-tech uppercase tracking-[0.16em] text-[#00E0FF] mb-3">
                02 / PHYSICS-DRIVEN ARCHITECTURE
              </div>
              <h2 className="font-display font-medium text-3xl sm:text-5xl leading-[1.06] tracking-[-0.05em]">
                Calibrated to real rainfall. Never random noise.
              </h2>
              <p className="text-slate-300 mt-4 leading-relaxed">
                Every synthetic scan passes through four deterministic physics stages calibrated
                against real Southeast Asian rainy LiDAR sweeps—reducing Jensen-Shannon divergence
                from <span className="font-mono-tech text-red-400">0.0442</span> (naive noise) down
                to <span className="font-mono-tech text-[#00FF66]">0.0100</span>.
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              {[
                {
                  icon: CloudRain,
                  title: 'Beer-Lambert Attenuation',
                  body: `Calibrated α_scale=${REAL_CALIBRATION_STATS.alphaScale}, backscatter=${REAL_CALIBRATION_STATS.backscatterScale}, js_range=${REAL_CALIBRATION_STATS.jsRange.toFixed(4)}.`,
                },
                {
                  icon: Layers,
                  title: 'Range Image Z-Buffer',
                  body: 'Spherical LiDAR ray-casting removes background points physically occluded behind inserted motorbikes.',
                },
                {
                  icon: Cpu,
                  title: 'Ground-Aligned VN Bank',
                  body: `${REAL_CALIBRATION_STATS.vnBankTotal.toLocaleString()} real cropped LiDAR objects placed onto local road Z-planes with BEV collision checks.`,
                },
                {
                  icon: ShieldCheck,
                  title: 'Zero-Cost Auto-Labels',
                  body: 'Every inserted actor and preserved foreground object emits exact 7-DOF 3D bounding boxes automatically.',
                },
              ].map((card) => {
                const Icon = card.icon;
                return (
                  <div
                    key={card.title}
                    className="p-5 rounded-xl bg-white/[0.04] border border-white/10 space-y-2.5"
                  >
                    <Icon className="w-5 h-5 text-[#00E0FF]" />
                    <h3 className="font-display font-medium text-base tracking-[-0.02em] text-white">
                      {card.title}
                    </h3>
                    <p className="text-xs text-slate-300 leading-relaxed">{card.body}</p>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Right: WorldQuant-style Continuous Scrolling Real JSON Telemetry Wall */}
          <div className="lg:col-span-6">
            <div className="rounded-xl bg-black border border-white/15 overflow-hidden shadow-2xl">
              <div className="px-4 py-2.5 bg-[#121619] border-b border-[#343a3f] flex items-center justify-between">
                <div className="flex items-center gap-2 text-xs font-mono-tech text-slate-300">
                  <Terminal className="w-3.5 h-3.5 text-[#00E0FF]" />
                  TRUE_RAIN_BENCHMARK_FINAL.json
                </div>
                <div className="flex items-center gap-2 text-[10px] font-mono-tech text-[#00FF66]">
                  <span className="w-1.5 h-1.5 rounded-full bg-[#00FF66]" />
                  VERIFIED TELEMETRY · HOVER TO PAUSE
                </div>
              </div>

              <div className="relative h-[430px] overflow-hidden bg-black px-5 py-3">
                {/* Top & bottom cinema fade gradients */}
                <div className="pointer-events-none absolute top-0 inset-x-0 h-12 bg-gradient-to-b from-black to-transparent z-10" />
                <div className="pointer-events-none absolute bottom-0 inset-x-0 h-14 bg-gradient-to-t from-black to-transparent z-10" />

                <div className="animate-json-stream font-mono-tech text-[11.5px] leading-[1.65] text-slate-300 whitespace-pre select-text">
                  <div className="pb-6">{WORLDQUANT_JSON_STREAM}</div>
                  <div className="pb-6" aria-hidden="true">
                    {WORLDQUANT_JSON_STREAM}
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* SECTION 4: White Editorial Verified True-Rain Benchmarks */}
      <section id="benchmarks" className="bg-white py-24 sm:py-28 px-6">
        <div className="max-w-7xl mx-auto space-y-14">
          <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-6">
            <div className="max-w-2xl">
              <div className="text-xs font-mono-tech uppercase tracking-[0.16em] text-[#50BBCF] font-semibold mb-3">
                03 / VERIFIED REAL-RAIN PROOF
              </div>
              <h2 className="font-display font-medium text-3xl sm:text-5xl leading-[1.06] tracking-[-0.05em] text-[#0A092F]">
                Trained on synthetic monsoon. Proven on real Singapore rain.
              </h2>
            </div>
            <p className="text-sm text-[#535353] max-w-md">
              Evaluated with CenterPoint-Pillars across 38 held-out real rainy nuScenes sequences
              (16 Singapore urban rain scenes, 150 frames), with zero real rain frames used during
              training.
            </p>
          </div>

          {/* 4 Verified KPI Cards */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
            {[
              {
                label: 'SG True Rain mAP',
                value: `${e5Row.sgRainMap.toFixed(2)}`,
                delta: '+12.48 vs E0 · +1.43 vs E1 · +0.85 vs E2',
                accent: 'text-[#0A092F]',
              },
              {
                label: 'SG Rain Motorbike AP',
                value: `${e5Row.sgMotoAp.toFixed(2)}`,
                delta: '9.2× E0 (1.01) · 2.36× E1 (3.93)',
                accent: 'text-emerald-600',
              },
              {
                label: '0–15m Braking Zone Car',
                value: `${e5Row.near0_15Car.toFixed(2)}%`,
                delta: '0–15m Moto 11.84 (12.9× E0) · mAP 48.81',
                accent: 'text-[#0A092F]',
              },
              {
                label: '30–48m Long-Range Moto',
                value: `${e5Row.far30_48Moto.toFixed(2)}`,
                delta: 'Only model > 0 (E0=0.00, E2=0.00)',
                accent: 'text-sky-600',
              },
            ].map((stat) => (
              <div
                key={stat.label}
                className="p-6 rounded-2xl border border-slate-200 bg-slate-50/50 space-y-2"
              >
                <div className="text-xs font-mono-tech uppercase tracking-wider text-[#535353]">
                  {stat.label}
                </div>
                <div className={`font-display font-semibold text-4xl tracking-[-0.04em] ${stat.accent}`}>
                  {stat.value}
                </div>
                <div className="text-xs text-[#535353] font-mono-tech">{stat.delta}</div>
              </div>
            ))}
          </div>

          {/* Ablation Visual Comparison + Showcase Frame Highlight */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-stretch">
            <div className="lg:col-span-7 p-7 rounded-2xl border border-slate-200 bg-white space-y-5">
              <div className="flex items-center justify-between">
                <h3 className="font-display font-medium text-xl tracking-[-0.03em] text-[#0A092F]">
                  Ablation Study · Singapore True Rain (16 Scenes)
                </h3>
                <span className="text-xs font-mono-tech text-[#535353]">Clear Δ: -0.27 AP</span>
              </div>

              <div className="space-y-4">
                {REAL_BENCHMARK_ROWS.map((row) => (
                  <div key={row.id} className="space-y-1.5">
                    <div className="flex items-center justify-between text-xs">
                      <span
                        className={`font-medium ${
                          row.highlight ? 'text-[#0A092F] font-semibold' : 'text-[#535353]'
                        }`}
                      >
                        {row.name}
                      </span>
                      <span className="font-mono-tech text-[#0A092F]">
                        mAP <strong>{row.sgRainMap.toFixed(2)}</strong> · Moto{' '}
                        <strong className={row.highlight ? 'text-emerald-600' : ''}>
                          {row.sgMotoAp.toFixed(2)}
                        </strong>
                      </span>
                    </div>
                    <div className="h-2.5 w-full rounded-full bg-slate-100 overflow-hidden">
                      <div
                        className={`h-full rounded-full transition-all ${
                          row.highlight
                            ? 'bg-gradient-to-r from-[#0A092F] via-[#00B4D8] to-[#00E0FF]'
                            : 'bg-slate-300'
                        }`}
                        style={{ width: `${Math.min(100, (row.sgRainMap / 32) * 100)}%` }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div className="lg:col-span-5 p-7 rounded-2xl bg-[#0A092F] text-white flex flex-col justify-between space-y-6">
              <div className="space-y-3">
                <div className="inline-flex items-center gap-2 text-xs font-mono-tech text-[#00FF66]">
                  <CheckCircle2 className="w-4 h-4" />
                  LIVE VERIFIED FRAME · sg_true_rain_1
                </div>
                <h3 className="font-display font-medium text-2xl tracking-[-0.04em]">
                  +32 Motorbikes &amp; Pedestrians recovered in a single rainy frame.
                </h3>
                <p className="text-sm text-slate-300 leading-relaxed">
                  Inspect this exact real Singapore rain point cloud side-by-side inside the
                  Foxglove-style 3D Studio. Rotate both synchronized viewports, slide live rain
                  intensity from 0 to 60 mm/h, or inject new motorbikes with instant JSON labels.
                </p>
              </div>

              <div className="grid grid-cols-3 gap-3 text-center">
                <div className="p-3 rounded-lg bg-white/5 border border-white/10">
                  <div className="text-[11px] font-mono-tech text-slate-400">Ground Truth</div>
                  <div className="text-xl font-mono-tech font-semibold text-white mt-1">61</div>
                </div>
                <div className="p-3 rounded-lg bg-red-500/10 border border-red-500/30">
                  <div className="text-[11px] font-mono-tech text-red-300">E0 Baseline</div>
                  <div className="text-xl font-mono-tech font-semibold text-red-400 mt-1">18</div>
                </div>
                <div className="p-3 rounded-lg bg-[#00FF66]/10 border border-[#00FF66]/35">
                  <div className="text-[11px] font-mono-tech text-[#00FF66]">LiDARSynthV</div>
                  <div className="text-xl font-mono-tech font-semibold text-[#00FF66] mt-1">50</div>
                </div>
              </div>

              <button
                onClick={() => onOpenStudio('split')}
                className="wayve-pill w-full py-3.5 px-5 rounded-[1.5em] bg-white text-[#0A092F] font-semibold text-sm flex items-center justify-center gap-2 cursor-pointer border border-white"
              >
                Inspect Split-Screen E0 vs E5_v2
                <ArrowRight className="w-4 h-4" />
              </button>
            </div>
          </div>
        </div>
      </section>

      {/* SECTION 5: Smooth Dark Transition Gateway into Foxglove 3D Studio */}
      <footer className="bg-gradient-to-b from-[#0A092F] via-[#090B1A] to-black text-white py-24 px-6 border-t border-white/10">
        <div className="max-w-5xl mx-auto text-center space-y-6">
          <div className="inline-flex items-center gap-2 text-xs font-mono-tech uppercase tracking-[0.18em] text-[#00E0FF]">
            <Sparkles className="w-3.5 h-3.5" />
            INTERACTIVE PRODUCT MVP
          </div>
          <h2 className="font-display font-medium text-4xl sm:text-6xl tracking-[-0.06em] leading-[1.04]">
            Step inside the 3D point cloud.
          </h2>
          <p className="text-slate-300 max-w-xl mx-auto text-base">
            Explore all 8 real Singapore LiDAR frames, adjust Beer-Lambert rainfall live, compare
            E0 vs E5_v2 detectors side-by-side, and calculate VinFast labeling ROI.
          </p>

          <div className="flex flex-wrap items-center justify-center gap-4 pt-3">
            <button
              onClick={() => onOpenStudio('split')}
              className="wayve-pill px-7 py-3.5 rounded-[1.5em] bg-white text-[#0A092F] font-semibold text-sm flex items-center gap-2.5 cursor-pointer border border-white"
            >
              Launch LiDARSynthV Studio
              <ArrowRight className="w-4 h-4" />
            </button>
            <button
              onClick={() => onOpenStudio('roi')}
              className="px-7 py-3.5 rounded-[1.5em] bg-white/10 hover:bg-white/15 border border-white/25 text-white font-semibold text-sm transition-colors cursor-pointer"
            >
              Open ROI &amp; Ablation Dashboard
            </button>
          </div>

          <div className="pt-14 mt-14 border-t border-white/10 flex flex-col sm:flex-row items-center justify-between gap-4 text-xs text-slate-400 font-mono-tech">
            <div>
              LiDARSynth<span className="text-[#00E0FF]">V</span> — For a Clearer Autonomous Vision.
            </div>
            <div>
              BlueTeam · Verified on Google Colab Pro (CenterPoint-Pillars · nuScenes SE Asia)
            </div>
          </div>
        </div>
      </footer>
    </div>
  );
};
