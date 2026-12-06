import React, { useEffect, useRef } from 'react';

/**
 * Procedural point-cloud artwork for the sign-in screen: a standing figure scanned as
 * LiDAR points, a halo ring above it, a ground disc, and a column of points raining
 * down onto the ring. Pure canvas 2D, no assets. Always animated (see `reduced` below).
 */

type P3 = [number, number, number];

/** Seeded PRNG so the figure looks identical on every load. */
function mulberry32(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface FigurePoint {
  p: P3;
  n: P3; // outward normal, for simple shading
}

function buildFigure(rand: () => number): FigurePoint[] {
  const pts: FigurePoint[] = [];
  /** Sample the surface of a capsule from a to b, radius r (rz = depth radius). */
  const capsule = (a: P3, b: P3, r: number, count: number, rz = r) => {
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const len = Math.hypot(dx, dy) || 1;
    // Perpendicular in the x/y plane; z is the other axis.
    const px = -dy / len;
    const py = dx / len;
    for (let i = 0; i < count; i++) {
      const t = rand();
      const ang = rand() * Math.PI * 2;
      const c = Math.cos(ang);
      const s = Math.sin(ang);
      const bulge = 1 - 0.25 * Math.pow(2 * t - 1, 2);
      const x = a[0] + dx * t + px * c * r * bulge;
      const y = a[1] + dy * t + py * c * r * bulge;
      const z = s * rz * bulge;
      pts.push({ p: [x, y, z], n: [px * c, py * c, s] });
    }
  };
  const sphere = (c: P3, rx: number, ry: number, rz: number, count: number) => {
    for (let i = 0; i < count; i++) {
      const u = rand() * 2 - 1;
      const th = rand() * Math.PI * 2;
      const q = Math.sqrt(1 - u * u);
      const n: P3 = [q * Math.cos(th), u, q * Math.sin(th)];
      pts.push({ p: [c[0] + n[0] * rx, c[1] + n[1] * ry, c[2] + n[2] * rz], n });
    }
  };

  sphere([0, 1.66, 0], 0.095, 0.12, 0.1, 380); // head
  capsule([0, 1.5, 0], [0, 1.58, 0], 0.05, 60); // neck
  sphere([0, 1.3, 0], 0.18, 0.22, 0.11, 900); // chest
  sphere([0, 1.02, 0], 0.16, 0.16, 0.11, 520); // pelvis
  capsule([0, 1.1, 0], [0, 1.25, 0], 0.15, 220, 0.1); // waist
  for (const side of [-1, 1]) {
    sphere([side * 0.21, 1.43, 0], 0.07, 0.06, 0.07, 120); // shoulder
    capsule([side * 0.25, 1.42, 0], [side * 0.33, 1.14, 0], 0.05, 260); // upper arm
    capsule([side * 0.33, 1.14, 0], [side * 0.39, 0.88, 0.02], 0.042, 220); // forearm
    sphere([side * 0.4, 0.83, 0.02], 0.035, 0.06, 0.03, 70); // hand
    capsule([side * 0.1, 0.97, 0], [side * 0.11, 0.52, 0], 0.08, 440); // thigh
    capsule([side * 0.11, 0.52, 0], [side * 0.11, 0.08, 0], 0.06, 360); // shin
    sphere([side * 0.11, 0.04, 0.04], 0.045, 0.035, 0.09, 90); // foot
  }
  return pts;
}

interface Drop {
  x: number;
  z: number;
  y: number;
  v: number;
}

export const ParticleHero: React.FC<{ className?: string }> = ({ className = '' }) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const rand = mulberry32(20260412);
    const figure = buildFigure(rand);

    // Halo ring above the head.
    const ring: { a: number; r: number; y: number }[] = [];
    for (let i = 0; i < 900; i++) {
      ring.push({ a: rand() * Math.PI * 2, r: 0.62 + (rand() - 0.5) * 0.06, y: 2.28 + (rand() - 0.5) * 0.06 });
    }
    // Ground disc, denser near the feet.
    const ground: P3[] = [];
    for (let i = 0; i < 2600; i++) {
      const r = Math.pow(rand(), 0.75) * 1.35;
      const a = rand() * Math.PI * 2;
      ground.push([Math.cos(a) * r, (rand() - 0.5) * 0.02, Math.sin(a) * r]);
    }

    const TOP = 6.2; // world height where the falling column starts
    const RING_Y = 2.28;
    const spawn = (d: Drop, anywhere: boolean) => {
      // Narrow, dense column at the top that spreads as it falls.
      const g = (rand() + rand() + rand() - 1.5) / 1.5;
      d.x = g * 0.32;
      d.z = (rand() + rand() - 1) * 0.3;
      d.y = anywhere ? RING_Y + rand() * (TOP - RING_Y) : TOP + rand() * 0.4;
      d.v = 0.35 + rand() * 0.55;
    };
    const drops: Drop[] = Array.from({ length: 1400 }, () => {
      const d = { x: 0, y: 0, z: 0, v: 0 };
      spawn(d, true);
      return d;
    });

    let w = 0;
    let h = 0;
    let dpr = 1;
    const resize = () => {
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      const rect = canvas.getBoundingClientRect();
      w = rect.width;
      h = rect.height;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();

    const pitch = 0.16; // camera looks slightly down
    const cp = Math.cos(pitch);
    const sp = Math.sin(pitch);
    const camDist = 9;

    let yaw = 0;
    const project = (x: number, y: number, z: number) => {
      const cy = Math.cos(yaw);
      const sy = Math.sin(yaw);
      const rx = x * cy + z * sy;
      const rz = -x * sy + z * cy;
      // pitch around x (pivot at chest height)
      const yy = y - 1.2;
      const ry = yy * cp - rz * sp;
      const rz2 = yy * sp + rz * cp;
      const scale = camDist / (camDist + rz2);
      const unit = Math.min(h * 0.125, w * 0.3);
      return {
        sx: w * 0.5 + rx * unit * scale,
        sy: h * 0.75 - (ry + 1.2) * unit * scale,
        depth: rz2,
      };
    };

    // Always animated: the artwork is the screen's main visual, and many Windows machines report
    // prefers-reduced-motion (Animation effects off) without the user asking for it here.
    // Set to window.matchMedia('(prefers-reduced-motion: reduce)').matches to honour that setting again.
    const reduced = false;
    let raf = 0;
    let last = performance.now();
    const start = last;

    const draw = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      const time = (now - start) / 1000;
      yaw = reduced ? 0.35 : Math.sin(time * 0.15) * 0.5;

      ctx.clearRect(0, 0, w, h);
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, w, h);

      // Ground disc
      for (const g of ground) {
        const { sx, sy, depth } = project(g[0], g[1], g[2]);
        const r = Math.hypot(g[0], g[2]);
        const a = Math.max(0, 0.85 - r * 0.55) * (depth > 0 ? 0.75 : 1);
        ctx.fillStyle = `rgba(0,224,255,${a * 0.7})`;
        ctx.fillRect(sx, sy, 1.2, 1.2);
      }

      // Figure: lambert-ish shading from a light above / in front.
      const L: P3 = [0.25, 0.75, -0.6];
      const cyw = Math.cos(yaw);
      const syw = Math.sin(yaw);
      for (let i = 0; i < figure.length; i++) {
        const { p, n } = figure[i];
        const { sx, sy } = project(p[0], p[1], p[2]);
        const nx = n[0] * cyw + n[2] * syw;
        const nz = -n[0] * syw + n[2] * cyw;
        const lit = Math.max(0, nx * L[0] + n[1] * L[1] + nz * L[2]);
        const shimmer = reduced ? 1 : 0.85 + 0.15 * Math.sin(time * 3 + i * 1.7);
        const a = (0.2 + 0.8 * lit) * shimmer;
        // Lit side near-white, shadow side tinted toward the cyan accent.
        ctx.fillStyle = lit > 0.45 ? `rgba(235,252,255,${a})` : `rgba(120,225,245,${a})`;
        const s = lit > 0.6 ? 1.6 : 1.2;
        ctx.fillRect(sx, sy, s, s);
      }

      // Halo ring, slowly spinning.
      for (const q of ring) {
        const a = q.a + (reduced ? 0 : time * 0.35);
        const { sx, sy, depth } = project(Math.cos(a) * q.r, q.y, Math.sin(a) * q.r);
        ctx.fillStyle = `rgba(0,224,255,${depth > 0 ? 0.4 : 0.95})`;
        ctx.fillRect(sx, sy, 1.5, 1.5);
      }

      // Falling column, fading out as it reaches the ring.
      for (const d of drops) {
        if (!reduced) {
          d.y -= d.v * dt;
          if (d.y < RING_Y) spawn(d, false);
        }
        const spread = 1 + (TOP - d.y) * 0.12;
        const { sx, sy } = project(d.x * spread, d.y, d.z * spread);
        const fadeIn = Math.min(1, (TOP + 0.4 - d.y) * 2);
        const fadeOut = Math.min(1, (d.y - RING_Y) / 1.6);
        const a = Math.max(0, fadeIn * fadeOut) * (0.35 + 0.65 * (d.y / TOP));
        ctx.fillStyle = `rgba(150,238,255,${a})`;
        ctx.fillRect(sx, sy, 1.4, 1.4);
      }

      if (!reduced) raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);

    // Resizing a canvas clears it. With reduced motion there is no animation loop to repaint it,
    // so draw the still frame again after every resize (ResizeObserver also fires once on observe).
    const ro = new ResizeObserver(() => {
      resize();
      if (reduced) {
        cancelAnimationFrame(raf);
        raf = requestAnimationFrame(draw);
      }
    });
    ro.observe(canvas);

    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, []);

  return <canvas ref={canvasRef} className={`block w-full h-full ${className}`} aria-hidden="true" />;
};
