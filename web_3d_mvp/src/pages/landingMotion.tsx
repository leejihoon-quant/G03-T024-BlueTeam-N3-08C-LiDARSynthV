import React, { useEffect, useRef, useState } from 'react';

/** Scroll-driven motion for the landing page. Everything renders its final state first, so it reads with scripting off. */

/** True once the element has entered the viewport (fires once). */
export function useInView<T extends Element>(threshold = 0.35): [React.RefObject<T | null>, boolean] {
  const ref = useRef<T | null>(null);
  const [inView, setInView] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || inView) return;
    const io = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) {
          setInView(true);
          io.disconnect();
        }
      },
      { threshold },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [threshold, inView]);
  return [ref, inView];
}

const reducedMotion = () => typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * True when the element starts below the fold: only then is it worth revealing. Reduced motion still reveals,
 * but calmly (opacity only, nothing travels), see the CSS and `calm` below.
 */
function useArmed<T extends Element>(ref: React.RefObject<T | null>): boolean {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (el && el.getBoundingClientRect().top > window.innerHeight * 0.9) setArmed(true);
  }, [ref]);
  return armed;
}

/**
 * A figure that arrives the way a spinning LiDAR sees it: the glyphs are sampled into rings of returns,
 * a beam sweeps across in azimuth, each return lands with a little range noise that settles, then the
 * solid figure takes over. The real text is always in the DOM; with motion off or scripting off it simply shows.
 */
export const ScanNumber: React.FC<{ text: string; className?: string; children?: React.ReactNode }> = ({ text, className = '', children }) => {
  const [ref, inView] = useInView<HTMLSpanElement>(0.6);
  const armed = useArmed(ref);
  const txtRef = useRef<HTMLSpanElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [phase, setPhase] = useState<'wait' | 'scan' | 'done'>('wait');
  const started = useRef(false);

  useEffect(() => {
    if (!armed || !inView || started.current) return;
    const span = txtRef.current;
    const canvas = canvasRef.current;
    if (!span || !canvas) return;
    started.current = true;
    const cs = getComputedStyle(span);
    const rect = span.getBoundingClientRect();
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.ceil(rect.width);
    const h = Math.ceil(rect.height);
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    canvas.style.width = `${w}px`;
    canvas.style.height = `${h}px`;
    // the inline text's own box (its content area), placed where it sits inside the figure
    const host = ref.current!.getBoundingClientRect();
    canvas.style.left = `${rect.left - host.left}px`;
    canvas.style.top = `${rect.top - host.top}px`;

    // rasterize the glyphs exactly as the DOM sets them, then sample rings of returns
    const off = document.createElement('canvas');
    off.width = w;
    off.height = h;
    const o = off.getContext('2d')!;
    o.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
    (o as CanvasRenderingContext2D & { letterSpacing?: string }).letterSpacing = cs.letterSpacing;
    const m = o.measureText(text);
    // an inline span's box is the font's content area: the baseline sits one ascent below its top
    const baseline = m.fontBoundingBoxAscent;
    o.fillText(text, 0, baseline);
    const data = o.getImageData(0, 0, w, h).data;
    const fs = parseFloat(cs.fontSize);
    const ring = Math.max(3, Math.round(fs / 20)); // vertical gap between beams
    const step = Math.max(2, Math.round(ring * 0.6)); // returns along a ring
    const pts: { x: number; y: number; n: number; s: number }[] = [];
    let row = 0;
    for (let y = Math.floor(ring / 2); y < h; y += ring, row++) {
      for (let x = (row % 2) * (step / 2); x < w; x += step) {
        if (data[(Math.floor(y) * w + Math.floor(x)) * 4 + 3] > 120) pts.push({ x, y, n: (Math.random() - 0.5) * ring * 3, s: Math.random() });
      }
    }

    // the beam spans the glyphs only, never the caption under a tall figure
    const y0 = pts.length ? Math.max(0, Math.min(...pts.map((p) => p.y)) - ring) : 0;
    const y1 = pts.length ? Math.min(h, Math.max(...pts.map((p) => p.y)) + ring) : h;
    const ink = cs.color;
    const beam = cs.getPropertyValue('--color-accent-text').trim() || ink; // the section's own accent: ink on the cyan band, cyan on dark
    const ctx = canvas.getContext('2d')!;
    ctx.scale(dpr, dpr);
    const r = Math.max(1, ring * 0.32);
    const calm = reducedMotion(); // no range noise, no sweeping beam: returns just fade in left to right
    const SWEEP = 1100;
    const SETTLE = 380;
    let raf = 0;
    const t0 = performance.now();
    setPhase('scan');
    const draw = (now: number) => {
      const t = now - t0;
      const sweepX = (t / SWEEP) * (w + 40) - 20;
      ctx.clearRect(0, 0, w, h);
      ctx.fillStyle = ink;
      for (const p of pts) {
        const born = (p.x / w) * SWEEP + p.s * 60;
        const age = t - born;
        if (age < 0) continue;
        const k = Math.min(1, age / SETTLE);
        ctx.globalAlpha = 0.35 + 0.65 * k;
        ctx.fillRect(p.x + (calm ? 0 : p.n * (1 - k) * (1 - k)) - r / 2, p.y - r / 2, r, r);
      }
      if (!calm && sweepX < w + 20) {
        const trail = Math.max(40, fs * 0.5);
        const g = ctx.createLinearGradient(sweepX - trail, 0, sweepX, 0);
        g.addColorStop(0, 'transparent');
        g.addColorStop(1, beam);
        ctx.globalAlpha = 0.28;
        ctx.fillStyle = g;
        ctx.fillRect(sweepX - trail, y0, trail, y1 - y0);
        ctx.globalAlpha = 1;
        ctx.fillStyle = beam;
        ctx.fillRect(sweepX - 1, y0, 2, y1 - y0);
      }
      ctx.globalAlpha = 1;
      if (t < SWEEP + SETTLE + 120) raf = requestAnimationFrame(draw);
      else setPhase('done');
    };
    raf = requestAnimationFrame(draw);
    // a background tab never paints: the figure must still appear
    const fallback = window.setTimeout(() => setPhase('done'), SWEEP + SETTLE + 900);
    return () => {
      cancelAnimationFrame(raf);
      window.clearTimeout(fallback);
      setPhase('done'); // unmounted or text changed mid-scan: show the figure, never leave it hidden
    };
  }, [armed, inView, text]);

  const state = armed && phase !== 'done' ? 'is-scanning' : '';
  return (
    <span ref={ref} className={`scan ${state} ${className}`}>
      <span ref={txtRef} className="scan__txt">
        {text}
      </span>
      {children}
      {armed && phase !== 'done' && <canvas ref={canvasRef} className="scan__pts" aria-hidden="true" />}
    </span>
  );
};

/**
 * A figure framed the way an annotator frames an object: four corner brackets close in on it and a label
 * tag snaps on. `kind` follows the frame: ground truth, a detector's misses, a detector's finds.
 */
export const LockOn: React.FC<{ tag: string; kind: 'gt' | 'miss' | 'hit'; delay?: number; children: React.ReactNode }> = ({
  tag,
  kind,
  delay = 0,
  children,
}) => {
  const [ref, inView] = useInView<HTMLSpanElement>(0.6);
  const armed = useArmed(ref);
  return (
    <span
      ref={ref}
      className={`lock lock--${kind} ${armed ? 'is-armed' : ''} ${inView ? 'is-in' : ''}`}
      style={{ '--d': `${delay}ms` } as React.CSSProperties}
    >
      <span className="lock__c lock__c--tl" aria-hidden="true" />
      <span className="lock__c lock__c--tr" aria-hidden="true" />
      <span className="lock__c lock__c--bl" aria-hidden="true" />
      <span className="lock__c lock__c--br" aria-hidden="true" />
      <span className="lock__tag">{tag}</span>
      {children}
    </span>
  );
};

/** Adds `is-in` to its element when it scrolls into view; CSS does the rest. */
export const InView: React.FC<{
  as?: keyof React.JSX.IntrinsicElements;
  className?: string;
  threshold?: number;
  children?: React.ReactNode;
  style?: React.CSSProperties;
  id?: string;
}> = ({ as = 'div', className = '', threshold = 0.3, children, style, id }) => {
  const [ref, inView] = useInView<HTMLElement>(threshold);
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (el && el.getBoundingClientRect().top > window.innerHeight * 0.9) setArmed(true);
  }, [ref]);
  const Tag = as as React.ElementType;
  return (
    <Tag ref={ref} id={id} className={`${className} ${armed ? 'is-armed' : ''} ${inView ? 'is-in' : ''}`} style={style}>
      {children}
    </Tag>
  );
};

/**
 * Writes the element's scroll progress through the viewport (-1 entering below, 0 centred, 1 leaving above)
 * into `--p`, for CSS parallax on cut-outs.
 */
export function useScrollProgress<T extends HTMLElement>(): React.RefObject<T | null> {
  const ref = useRef<T | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let raf = 0;
    const update = () => {
      raf = 0;
      const r = el.getBoundingClientRect();
      const vh = window.innerHeight;
      const p = ((vh / 2) - (r.top + r.height / 2)) / (vh / 2 + r.height / 2);
      el.style.setProperty('--p', Math.max(-1, Math.min(1, p)).toFixed(4));
    };
    const onScroll = () => {
      if (!raf) raf = requestAnimationFrame(update);
    };
    update();
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll);
    return () => {
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
      cancelAnimationFrame(raf);
    };
  }, []);
  return ref;
}

/** A cut-out photo that drifts against the scroll. */
export const Cutout: React.FC<{
  src: string;
  alt: string;
  width: number;
  height: number;
  className?: string;
}> = ({ src, alt, width, height, className = '' }) => {
  const ref = useScrollProgress<HTMLDivElement>();
  return (
    <div ref={ref} className={`cutout ${className}`} aria-hidden={alt ? undefined : true}>
      <img src={src} alt={alt} width={width} height={height} loading="lazy" decoding="async" />
    </div>
  );
};

/* ------------------------------------------------------------------------------------------------
 * Point sculptures: real LiDAR returns of real objects (public/landing/sculpt.json, baked from the
 * Studio's object bank: nuScenes train_clear, HDL-32E), drawn the way an annotator sees them.
 * ---------------------------------------------------------------------------------------------- */

export type SculptKey = 'car' | 'moto' | 'moto2' | 'ped' | 'ped2' | 'ped3';
interface SculptObj { id: string; cls: string; dx: number; dy: number; dz: number; range: number; view: number; n: number; p: number[] }
let sculptData: Promise<Record<string, SculptObj> | null> | null = null;
const loadSculpt = () =>
  (sculptData ??= fetch('/landing/sculpt.json')
    .then((r) => (r.ok ? r.json() : null))
    .then((j) => (j ? (j.objects as Record<string, SculptObj>) : null))
    .catch(() => null));

const EDGES: [number, number][] = [[0, 1], [1, 2], [2, 3], [3, 0], [4, 5], [5, 6], [6, 7], [7, 4], [0, 4], [1, 5], [2, 6], [3, 7]];

/**
 * Real scanned objects as point sculptures. A beam sweeps across and lays the returns down where the sensor saw
 * them, the annotation cuboid draws itself round them, and the tag snaps on. Scrolling turns them slowly, like
 * orbiting a frame in the Studio. Reduced motion: no beam or range noise, and a much smaller turn.
 */
export const PointSculpture: React.FC<{ keys: SculptKey[]; className?: string; turn?: number; tags?: boolean }> = ({
  keys,
  className = '',
  turn = 0.55,
  tags = true,
}) => {
  const [ref, inView] = useInView<HTMLDivElement>(0.35);
  const armed = useArmed(ref);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [objs, setObjs] = useState<SculptObj[] | null>(null);
  const [locked, setLocked] = useState(false);
  const keyStr = keys.join(',');

  useEffect(() => {
    let live = true;
    loadSculpt().then((d) => {
      if (live && d) setObjs(keyStr.split(',').map((k) => d[k]).filter(Boolean));
    });
    return () => {
      live = false;
    };
  }, [keyStr]);

  useEffect(() => {
    const host = ref.current;
    const canvas = canvasRef.current;
    if (!host || !canvas || !objs?.length) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const calm = reducedMotion();
    const amp = calm ? turn * 0.25 : turn;
    const PHI = 0.32; // camera elevation (rad)
    const GAP = 0.45; // metres between objects
    const foot = objs.map((o) => Math.hypot(o.dx, o.dy));
    const totalW = foot.reduce((a, b) => a + b, 0) + GAP * (objs.length - 1);
    const maxDz = Math.max(...objs.map((o) => o.dz));
    const maxFoot = Math.max(...foot);
    const upLo = -(maxFoot / 2) * Math.sin(PHI);
    const upHi = maxDz * Math.cos(PHI) + (maxFoot / 2) * Math.sin(PHI);
    // centre of each object along the screen row, in metres
    const offs: number[] = [];
    let acc = -totalW / 2;
    foot.forEach((f) => {
      offs.push(acc + f / 2);
      acc += f + GAP;
    });
    // sweep order: by screen x at the start angle
    const base = objs.map((o) => Math.PI - o.view + 0.4);
    const seed = (i: number) => {
      const s = Math.sin(i * 12.9898) * 43758.5453;
      return s - Math.floor(s);
    };

    let W = 0;
    let H = 0;
    let dpr = 1;
    const size = () => {
      dpr = Math.min(2, window.devicePixelRatio || 1);
      W = host.clientWidth;
      H = host.clientHeight;
      canvas.width = Math.max(1, Math.round(W * dpr));
      canvas.height = Math.max(1, Math.round(H * dpr));
    };
    size();

    let progress = 0; // scroll, -1..1
    let t0 = 0;
    const REVEAL = 1300;
    const BOX = 520;
    const reveal = armed && inView; // play the sweep
    let state: 'wait' | 'sweep' | 'done' = armed ? (inView ? 'sweep' : 'wait') : 'done';

    const draw = (now: number) => {
      const cs = getComputedStyle(host);
      const ink = cs.getPropertyValue('--color-ink').trim() || '#000';
      const acc2 = cs.getPropertyValue('--color-accent-text').trim() || ink;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, W, H);
      if (state === 'wait') return;
      const el = state === 'sweep' ? now - t0 : REVEAL + BOX + 1;
      const sweep = Math.min(1, el / REVEAL); // 0..1 across the width
      const boxP = Math.max(0, Math.min(1, (el - REVEAL * 0.8) / BOX));
      const pad = 10;
      const S = Math.min((W - pad * 2) / totalW, (H - pad * 2 - (tags ? 22 : 0)) / (upHi - upLo));
      const cx = W / 2;
      const baseY = H - pad - (-upLo) * S;
      const sweepX = pad + sweep * (W - pad * 2);
      const r = Math.max(1.3, Math.min(2.4, S / 80));

      objs.forEach((o, k) => {
        const th = base[k] + amp * progress;
        const c = Math.cos(th);
        const s = Math.sin(th);
        const cp = Math.cos(PHI);
        const sp = Math.sin(PHI);
        const proj = (x: number, y: number, z: number): [number, number, number] => {
          const sx = x * s - y * c;
          const d = x * c + y * s;
          const up = (z + o.dz / 2) * cp - d * sp;
          return [cx + (offs[k] + sx) * S, baseY - up * S, d];
        };
        // returns
        ctx.fillStyle = ink;
        const p = o.p;
        for (let i = 0; i < o.n; i++) {
          const x = p[i * 4];
          const y = p[i * 4 + 1];
          const z = p[i * 4 + 2];
          const it = p[i * 4 + 3];
          let [X, Y, D] = proj(x, y, z);
          if (state === 'sweep' && X > sweepX) continue;
          if (!calm && state === 'sweep') {
            const age = Math.max(0, (sweepX - X) / (W * 0.18));
            const n = (seed(i + k * 9973) - 0.5) * 28 * Math.max(0, 1 - age);
            X += n * c * 0.3;
            Y -= n * 0.15;
          }
          const depthA = 0.55 + 0.45 * Math.max(0, Math.min(1, (D + 1.2) / 2.4));
          ctx.globalAlpha = Math.min(1, (0.45 + it * 1.6) * depthA);
          ctx.beginPath();
          ctx.arc(X, Y, r * (0.8 + it), 0, Math.PI * 2);
          ctx.fill();
        }
        // cuboid + heading tick
        if (boxP > 0) {
          const hx = o.dx / 2;
          const hy = o.dy / 2;
          const hz = o.dz / 2;
          const cn = [
            proj(-hx, -hy, -hz), proj(hx, -hy, -hz), proj(hx, hy, -hz), proj(-hx, hy, -hz),
            proj(-hx, -hy, hz), proj(hx, -hy, hz), proj(hx, hy, hz), proj(-hx, hy, hz),
          ];
          ctx.strokeStyle = acc2;
          ctx.lineWidth = 1.25;
          ctx.globalAlpha = 0.9;
          ctx.beginPath();
          for (const [a, b] of EDGES) {
            const A = cn[a];
            const B = cn[b];
            ctx.moveTo(A[0], A[1]);
            ctx.lineTo(A[0] + (B[0] - A[0]) * boxP, A[1] + (B[1] - A[1]) * boxP);
          }
          const f0 = proj(0, 0, -hz);
          const f1 = proj(hx, 0, -hz);
          ctx.moveTo(f0[0], f0[1]);
          ctx.lineTo(f0[0] + (f1[0] - f0[0]) * boxP, f0[1] + (f1[1] - f0[1]) * boxP);
          ctx.stroke();
        }
      });
      // the beam
      if (state === 'sweep' && !calm && sweep < 1) {
        ctx.globalAlpha = 1;
        const g = ctx.createLinearGradient(sweepX - 60, 0, sweepX, 0);
        g.addColorStop(0, 'transparent');
        g.addColorStop(1, acc2);
        ctx.fillStyle = g;
        ctx.globalAlpha = 0.22;
        ctx.fillRect(sweepX - 60, pad, 60, H - pad * 2);
        ctx.globalAlpha = 0.9;
        ctx.fillStyle = acc2;
        ctx.fillRect(sweepX - 1, pad, 2, H - pad * 2);
      }
      ctx.globalAlpha = 1;
    };

    let raf = 0;
    let anim = 0;
    const frame = (now: number) => {
      anim = 0;
      draw(now);
      if (state === 'sweep') {
        if (now - t0 >= REVEAL + BOX) {
          state = 'done';
          setLocked(true);
          draw(now);
        } else anim = requestAnimationFrame(frame);
      }
    };
    const readScroll = () => {
      const rc = host.getBoundingClientRect();
      const vh = window.innerHeight;
      progress = Math.max(-1, Math.min(1, (vh / 2 - (rc.top + rc.height / 2)) / (vh / 2 + rc.height / 2)));
    };
    const onScroll = () => {
      if (raf) return;
      raf = requestAnimationFrame((now) => {
        raf = 0;
        readScroll();
        if (state !== 'sweep') draw(now);
      });
    };
    const onResize = () => {
      size();
      onScroll();
    };
    readScroll();
    let fallback = 0;
    if (state === 'sweep' && reveal) {
      t0 = performance.now();
      anim = requestAnimationFrame(frame);
      fallback = window.setTimeout(() => {
        if (state === 'sweep') {
          state = 'done';
          setLocked(true);
          draw(performance.now());
        }
      }, REVEAL + BOX + 900);
    } else {
      if (state === 'done') setLocked(true);
      draw(performance.now());
    }
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onResize);
      cancelAnimationFrame(raf);
      cancelAnimationFrame(anim);
      clearTimeout(fallback);
    };
  }, [objs, armed, inView, turn, tags]);

  return (
    <div ref={ref} className={`cutout sculpt ${className} ${locked ? 'is-locked' : ''}`} aria-hidden="true">
      <canvas ref={canvasRef} className="sculpt__pts" />
      {tags && objs && (
        <span className="sculpt__tags">
          {objs.map((o) => (
            <span key={o.id} className="sculpt__tag">
              {o.cls} <span className="num">{o.n.toLocaleString('en-US')}</span> pts
            </span>
          ))}
        </span>
      )}
    </div>
  );
};
