import React, { useEffect, useRef, useState } from 'react';
import { Play } from 'lucide-react';
import { REAL_BENCHMARK_ROWS, REAL_CALIBRATION_STATS, REAL_DEMO_SCENES, REAL_E7_RESULT, REAL_FINAL_DETECTOR } from '../data/realMetrics';
import { COPY, LOCALES, fmt, initialLang, saveLang, type Lang } from './landingCopy';
import { InView, LockOn, PointSculpture, ScanNumber } from './landingMotion';

const V31 = '/landing/v31';
import './landing.css';

interface LandingPageProps {
  onOpenStudio: (initialTab?: 'synth' | 'split' | 'roi') => void;
  onOpenVideo: () => void;
}

const HERO_SCENE_ID = 'sg_true_rain_1';

export const LandingPage: React.FC<LandingPageProps> = ({ onOpenStudio, onOpenVideo }) => {
  const [scrolled, setScrolled] = useState(false);
  const held = false;
  const heroVideo = useRef<HTMLVideoElement>(null);
  const [lang, setLang] = useState<Lang>(initialLang);
  const t = COPY[lang];
  const loc = LOCALES[lang];
  const f = (n: number, digits = 0) => fmt(lang, n, digits);

  useEffect(() => {
    const prevLang = document.documentElement.lang;
    const prevTitle = document.title;
    return () => {
      document.documentElement.lang = prevLang || 'en';
      document.title = prevTitle;
    };
  }, []);

  useEffect(() => {
    document.documentElement.lang = lang;
    document.title = t.title;
    saveLang(lang);
  }, [lang, t.title]);

  useEffect(() => {
    const v = heroVideo.current;
    if (!v) return;
    if (held) v.pause();
    else void v.play().catch(() => undefined);
  }, [held]);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 40);
    window.addEventListener('scroll', onScroll, { passive: true });
    onScroll();
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  const scrollToSection = (id: string) => {
    document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const e0 = REAL_BENCHMARK_ROWS.find((r) => r.id === 'E0')!;
  const e5 = REAL_BENCHMARK_ROWS.find((r) => r.id === 'E5_v2')!;
  const heroScene = REAL_DEMO_SCENES.find((s) => s.id === HERO_SCENE_ID)!;
  const cal = REAL_CALIBRATION_STATS;
  const jsMax = Math.max(cal.e2CombinedJs, cal.physicsCombinedJs);
  const e7 = REAL_E7_RESULT;
  const fd = REAL_FINAL_DETECTOR;
  const signed = (n: number, d = 1) => `${n >= 0 ? '+' : '−'}${f(Math.abs(n), d)}`;

  return (
    <div className="lsv" lang={lang}>
      <a className="skip" href="#main">
        {t.skip}
      </a>

      <header className={`nav ${scrolled ? 'is-solid' : ''}`}>
        <div className="container">
          <button type="button" className="wordmark" onClick={() => scrollToSection('top')}>
            <img src="/brand/synthetic-icon.png" alt="" width="29" height="36" />
            <span className="wordmark__text">Synthetic</span>
          </button>
          <nav className="nav__links" aria-label={t.nav.aria}>
            <button type="button" className="link" onClick={() => scrollToSection('vision')}>
              {t.nav.vision}
            </button>
            <button type="button" className="link" onClick={() => scrollToSection('simulate')}>
              {t.nav.simulate}
            </button>
            <button type="button" className="link" onClick={() => scrollToSection('benchmarks')}>
              {t.nav.benchmarks}
            </button>
            <button type="button" className="link" onClick={onOpenVideo}>
              {t.nav.film}
            </button>
          </nav>
          <div className="nav__end">
            <button
              type="button"
              className="link"
              lang={lang === 'en' ? 'vi' : 'en'}
              aria-label={t.langSwitch.aria}
              onClick={() => setLang((l) => (l === 'en' ? 'vi' : 'en'))}
            >
              {t.langSwitch.label}
            </button>
            <button type="button" className="btn btn--line btn--sm" onClick={() => onOpenStudio('synth')}>
              {t.nav.studio}
            </button>
          </div>
        </div>
      </header>

      <main id="main">
        {/* 1. Hero: footage, zoom out, burst into points, land on the real scan */}
        <section id="top" className="hero" aria-labelledby="hero-title">
          <div className="hero__cloud" aria-hidden="true">
            <video ref={heroVideo} className="hero__video" src={`${V31}/hero-open.mp4`} poster={`${V31}/hero-open.jpg`}
              autoPlay muted loop playsInline preload="auto" />
          </div>
          <div className="hero__scrim" aria-hidden="true" />

          <div className="container hero__body">
            <div className="hero__text">
              <h1 id="hero-title">{t.hero.title}</h1>
              <p className="lead">{t.hero.lead}</p>
              <div className="hero__actions">
                <button type="button" className="btn" onClick={() => onOpenStudio('synth')}>
                  {t.hero.open}
                </button>
                <button type="button" className="btn btn--line" onClick={onOpenVideo}>
                  <Play aria-hidden="true" />
                  {t.hero.watch}
                </button>
              </div>
            </div>

            <div className="hero__meta">
              <div className="hero__controls">
              </div>
            </div>
          </div>
        </section>

        {/* 2. One rainy frame, on white; the car drives across the seam */}
        <section className="section tone-light frame" aria-labelledby="frame-title">
          <PointSculpture className="cutout--seam" keys={['car']} />
          <div className="container">
            <InView as="h2" className="rise" threshold={0.6} id="frame-title">{t.frame.title}</InView>
            <div className="figures figures--xl">
              <div>
                <LockOn tag="gt" kind="gt"><span className="num">{f(heroScene.gtCount ?? 0)}</span></LockOn>
                <span className="small">{t.frame.gt}</span>
              </div>
              <div>
                <LockOn tag="E0" kind="miss" delay={180}><span className="num">{f(heroScene.e0Count ?? 0)}</span></LockOn>
                <span className="small">{t.frame.e0}</span>
              </div>
              <div className="is-found">
                <LockOn tag="E5_v2" kind="hit" delay={360}><span className="num">{f(heroScene.e5Count ?? 0)}</span></LockOn>
                <span className="small">{t.frame.e5}</span>
              </div>
            </div>
          </div>
          <PointSculpture className="cutout--walkers" keys={['ped', 'ped2']} />
        </section>

        {/* 3. The hard cases, from the film: one storm, four cases; then the camera goes blind */}
        <section id="vision" className="section tone-dark cases" aria-labelledby="cases-title">
          <div className="container">
            <div className="split-head">
              <InView as="h2" className="rise" threshold={0.6} id="cases-title">{t.cases.title}</InView>
              <p className="lead">{t.cases.lead}</p>
            </div>
            <InView as="figure" className="rise media-frame" threshold={0.25}>
              <img src={`${V31}/hard-cases.jpg`} width={1600} height={900} loading="lazy" alt={t.cases.alt} />
            </InView>
            <div className="cases__blind">
              <InView as="figure" className="rise media-frame" threshold={0.25}>
                <img src={`${V31}/city-rain.jpg`} width={1600} height={900} loading="lazy" alt={t.cases.blindAlt} />
              </InView>
              <div>
                <h3>{t.cases.blindTitle}</h3>
                <p className="lead">{t.cases.blindBody}</p>
                <p className="gap__figure">
                  <ScanNumber className="num" text={f(e0.sgMotoAp, 2)} />
                  <span className="small">{t.gap.figureLabel}</span>
                </p>
              </div>
            </div>
          </div>
        </section>

        {/* 4. Simulate / Label, the film's chapters, on Studio captures */}
        <section id="simulate" className="section tone-dark chapters" aria-labelledby="chapters-title">
          <div className="container">
            <InView className="neon-panel" threshold={0.5}>
              <span className="neon-panel__bar" aria-hidden="true" />
              <div className="neon-panel__body">
                <h2 id="chapters-title">{t.chapters.title}</h2>
                <p className="lead">{t.chapters.lead}</p>
              </div>
            </InView>
            <ol className="chapters__list">
              {t.chapters.items.map((it, i) => (
                <li key={it.video} className={i % 2 ? 'is-flip' : ''}>
                  <InView as="figure" className="rise media-frame" threshold={0.25}>
                    <video src={`${V31}/${it.video}.mp4`} autoPlay muted loop playsInline preload="metadata" aria-label={it.title} />
                  </InView>
                  <div className="chapters__text">
                    <span className="kicker">{it.kicker}</span>
                    <h3>{it.title}</h3>
                    <p>{it.body}</p>
                  </div>
                </li>
              ))}
            </ol>
          </div>
        </section>

        {/* 4. The engine, on fog */}
        <section id="physics" className="section tone-fog" aria-labelledby="engine-title">
          <div className="container">
            <InView as="h2" className="rise engine__title" threshold={0.6} id="engine-title">{t.engine.title}</InView>

            <div className="bento">
              <InView className="tile ticks tile--7 tile--lead" threshold={0.4}>
                <h3>{t.engine.js.title}</h3>
                <div className="bars" role="list">
                  <div className="bar" role="listitem">
                    <span className="small">{t.engine.js.naive}</span>
                    <span className="bar__track">
                      <span className="bar__fill" style={{ '--v': (cal.e2CombinedJs / jsMax).toFixed(4) } as React.CSSProperties} />
                    </span>
                    <span className="num">{f(cal.e2CombinedJs, 4)}</span>
                  </div>
                  <div className="bar bar--found" role="listitem">
                    <span className="small">{t.engine.js.physics}</span>
                    <span className="bar__track">
                      <span className="bar__fill" style={{ '--v': (cal.physicsCombinedJs / jsMax).toFixed(4) } as React.CSSProperties} />
                    </span>
                    <span className="num">{f(cal.physicsCombinedJs, 4)}</span>
                  </div>
                </div>
                <p className="big num">
                  {f(cal.improvementVsE2Pct, 2)}
                  <span className="u">{t.engine.js.closer}</span>
                </p>
              </InView>

              <InView className="tile ticks tile--5" threshold={0.4}>
                <h3>{t.engine.beer.title}</h3>
                <div className="kv">
                  <div>
                    <span className="num">{f(cal.alphaScale, 1)}</span>
                    <span className="small">{t.engine.beer.alpha}</span>
                  </div>
                  <div>
                    <span className="num">{f(cal.backscatterScale, 1)}</span>
                    <span className="small">{t.engine.beer.backscatter}</span>
                  </div>
                  <div>
                    <span className="num">{f(cal.jsRange, 4)}</span>
                    <span className="small">{t.engine.beer.jsRange}</span>
                  </div>
                </div>
              </InView>

              <InView className="tile ticks tile--5 tile--media" threshold={0.3}>
                <figure>
                  <img src="/landing/screen--studio-desktop.png" width={2880} height={1800} loading="lazy" alt={t.engine.zbuf.alt} />
                </figure>
                <div className="tile__cap">
                  <h3>{t.engine.zbuf.title}</h3>
                  <p>{t.engine.zbuf.body}</p>
                </div>
              </InView>

              <InView className="tile ticks tile--7 tile--bank" threshold={0.3}>
                <h3>{t.engine.bank.title}</h3>
                <p className="big num">
                  {f(cal.vnBankTotal)}
                </p>
                <p>{t.engine.bank.body}</p>
                <PointSculpture className="cutout--bank" keys={['car', 'moto2', 'ped3']} turn={0.35} />
              </InView>

              <InView className="tile ticks tile--12" threshold={0.4}>
                <div className="split-head" style={{ marginBottom: 0 }}>
                  <div>
                    <h3>{t.engine.labels.title}</h3>
                    <p>{t.engine.labels.body}</p>
                  </div>
                  <div className="kv">
                    <div>
                      <span className="num">
                        {f(100)}
                        <span className="u">%</span>
                      </span>
                      <span className="small">{t.engine.labels.auto}</span>
                    </div>
                    <div>
                      <span className="num">
                        ~{f(14)}
                        <span className="u">×</span>
                      </span>
                      <span className="small">{t.engine.labels.faster}</span>
                    </div>
                  </div>
                </div>
              </InView>
            </div>
          </div>
        </section>

        {/* 5. The record, back on the dark */}
        <section id="benchmarks" className="section tone-dark" aria-labelledby="bench-title">
          <div className="container">
            <div className="split-head">
              <div>
                <span className="kicker">{t.result.kicker}</span>
                <InView as="h2" className="rise" threshold={0.6} id="bench-title">{t.result.title}</InView>
              </div>
              <p className="lead">{t.result.lead}</p>
            </div>

            <div className="figures figures--lead">
              <div className="is-found">
                <ScanNumber className="num" text={signed(e7.rain.diff)}>
                  <span className="u">mAP</span>
                </ScanNumber>
                <span className="small">{t.result.rain}</span>
                <span className="small">{t.result.ci(signed(e7.rain.ci[0]), signed(e7.rain.ci[1]))} · {t.result.base(`${f(e7.rain.base, 1)} → ${f(e7.rain.ours, 1)}`)}</span>
              </div>
              <div className="is-found">
                <span className="num">{signed(e7.night.diff)}<span className="u">mAP</span></span>
                <span className="small">{t.result.night}</span>
                <span className="small">{t.result.ci(signed(e7.night.ci[0]), signed(e7.night.ci[1]))} · {t.result.base(`${f(e7.night.base, 1)} → ${f(e7.night.ours, 1)}`)}</span>
              </div>
              <div>
                <span className="num">{signed(e7.rainMotoDiff)}<span className="u">AP</span></span>
                <span className="small">{t.result.moto}</span>
              </div>
            </div>

            <div className="split-head bench__earlier">
              <h3>{t.result.finalTitle}</h3>
              <p className="small">{t.result.finalLead}</p>
            </div>

            <div className="final">
              <div className="is-found">
                <ScanNumber className="num" text={f(fd.map, 1)}>
                  <span className="u">mAP</span>
                </ScanNumber>
                <span className="small">{t.result.finalMap(f(fd.testFrames))}</span>
              </div>
              <div className="bars final__bars" role="list">
                {fd.classes.map((c) => (
                  <div className="bar bar--found" role="listitem" key={c.id}>
                    <span className="small">{t.result.cls[c.id]}</span>
                    <span className="bar__track">
                      <span className="bar__fill" style={{ '--v': (c.ap / 100).toFixed(3) } as React.CSSProperties} />
                    </span>
                    <span className="num">{f(c.ap, 1)}</span>
                  </div>
                ))}
              </div>
            </div>
            <p className="small table-note">{t.result.finalNote}</p>
          </div>
        </section>

        {/* 6. Close: the whole Studio, uncropped, as the focal point */}
        <section className="section tone-dark section--close" aria-labelledby="close-title">
          <div className="container">
            <div className="close__head">
              <InView as="h2" className="rise" threshold={0.6} id="close-title">{t.close.title}</InView>
              <div className="close__side">
                <p className="lead">{t.close.lead}</p>
                <div className="hero__actions">
                  <button type="button" className="btn" onClick={() => onOpenStudio('split')}>
                    {t.close.launch}
                  </button>
                </div>
              </div>
            </div>
            <InView as="figure" className="rise close__shot" threshold={0.15}>
              <img src={`${V31}/studio-full.jpg`} width={2240} height={1172} loading="lazy" alt={t.close.alt} />
            </InView>
          </div>
        </section>
      </main>

      <footer className="footer">
        <div className="container">
          <p className="footer__sign">{t.footer.sign}</p>
          <div className="footer__row">
            <dl className="footer__team">
              {t.footer.team.map((m) => (
                <div key={m.role}>
                  <dt className="small">{m.role}</dt>
                  <dd>{m.names}</dd>
                </div>
              ))}
            </dl>
            <div className="footer__links">
              <button type="button" className="link" onClick={onOpenVideo}>
                {t.footer.film}
              </button>
              <button type="button" className="link" onClick={() => onOpenStudio('synth')}>
                {t.footer.studio}
              </button>
            </div>
          </div>
        </div>
      </footer>
    </div>
  );
};
