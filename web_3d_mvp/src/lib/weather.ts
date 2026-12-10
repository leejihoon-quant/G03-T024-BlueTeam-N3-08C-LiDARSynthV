/**
 * Client-side LiDAR weather simulation.
 *
 *  - Rain extinction (Beer-Lambert, calibrated alpha = alpha_scale · 0.0085 · R^0.63, two-way)
 *  - Fog extinction (Koschmieder: alpha = 3.912 / visibility)
 *  - Wet-road specular dropout + intensity loss on ground returns
 *  - Near-field raindrop backscatter returns
 *  - Tyre spray: per-vehicle-type plumes ray-marched along the lasers (speed, water film, range, occlusion)
 *  - Sensor max-range cut
 *  - Inserted objects: real returns from the object bank, hidden both ways by
 *      · a range-image z-buffer (same laser, nearer return wins; ±1 azimuth bin so sparse scans still block), and
 *      · solid silhouettes: a scene return behind an inserted body is in its shadow, and an inserted return behind a
 *        labelled real object or another inserted object is hidden, even where the nearer scan has gaps
 *      and put through the same weather as the scene (extinction, max range).
 */
import type { Box3D, ColorMode } from '../types';
import { bankPointsWorld } from './objectBank';
import { BEAM_CELLS, beamCell, sprayReturns } from './lidarSim';
import {
  STRIDE,
  getGround,
  hash01,
  isEgoPoint,
  makeOcclusionTester,
} from './geometry';

export interface WeatherSim {
  rainMmH: number;
  wetRoad: number; // 0..1
  spray: boolean;
  fogVisM: number; // 0 = no fog, else meteorological visibility in metres
  backscatter: number; // 0..1
  maxRange: number; // metres
  alphaScale: number; // calibrated rain extinction scale
  animateRain: boolean;
}

export const DEFAULT_WEATHER: WeatherSim = {
  rainMmH: 35,
  wetRoad: 0.9,
  spray: false,
  fogVisM: 0,
  backscatter: 0.5,
  maxRange: 75,
  alphaScale: 0.2,
  animateRain: false,
};

export const WEATHER_PRESETS: Record<'clear' | 'drizzle' | 'monsoon' | 'storm' | 'fog', Partial<WeatherSim>> = {
  clear: { rainMmH: 0, wetRoad: 0, spray: false, fogVisM: 0, backscatter: 0 },
  drizzle: { rainMmH: 5, wetRoad: 0.4, spray: false, fogVisM: 0, backscatter: 0.3 },
  monsoon: { rainMmH: 35, wetRoad: 0.9, spray: true, fogVisM: 0, backscatter: 0.5 },
  storm: { rainMmH: 55, wetRoad: 1, spray: true, fogVisM: 400, backscatter: 0.8 },
  fog: { rainMmH: 0, wetRoad: 0.3, spray: false, fogVisM: 120, backscatter: 0.2 },
};

/** One-way extinction coefficient (1/m). */
export function extinction(w: WeatherSim): number {
  const rain = w.rainMmH > 0.5 ? w.alphaScale * 0.0085 * Math.pow(w.rainMmH, 0.63) : 0;
  const fog = w.fogVisM > 0 ? 3.912 / w.fogVisM : 0;
  return rain + fog;
}

/** Range at which the two-way transmittance halves (a readable "effective range"). */
export function halfPowerRange(w: WeatherSim): number {
  const a = extinction(w);
  return a > 0 ? Math.min(w.maxRange, Math.log(2) / (2 * a)) : w.maxRange;
}

export interface CloudStats {
  /** Per inserted box: bank returns before, and returns left after occlusion and weather. */
  perInserted: Record<string, { raw: number; kept: number }>;
  /** Per box id: tyre-spray returns behind it. */
  perSpray: Record<string, number>;
  raw: number;
  kept: number;
  droppedWeather: number;
  droppedWetRoad: number;
  droppedRange: number;
  occluded: number;
  egoRemoved: number;
  backscatter: number;
  spray: number;
  inserted: number;
}

export interface CloudResult {
  positions: Float32Array; // Three.js coords (x, z, -y)
  colors: Float32Array;
  stats: CloudStats;
  /** Simulated LiDAR frame (x, y, z, intensity, label) when `emitRaw` is set. Labels: 0 scene · 2 inserted · 3 backscatter · 4 spray */
  raw?: Float32Array;
}

interface BuildArgs {
  buf: Float32Array;
  colorMode: ColorMode;
  weather: WeatherSim;
  inserted: Box3D[];
  sprayBoxes: Box3D[];
  emitRaw?: boolean;
  /**
   * Draw the ego vehicle's own returns (grey, untouched by the weather) instead of dropping them.
   * For display only: exports leave it off, so the ego body never ends up in training data.
   */
  keepEgo?: boolean;
}

const C_BACKSCATTER = [0.957, 0.247, 0.369]; // #f43f5e
const C_SPRAY = [0.753, 0.518, 0.988]; // #c084fc
const C_INSERTED = [0.42, 0.77, 0.58]; // #6cc495, the studio's sage
const C_EGO = [0.52, 0.56, 0.6]; // neutral grey: the ego body, never a label colour

export function buildCloud({ buf, colorMode, weather: w, inserted, sprayBoxes, emitRaw, keepEgo }: BuildArgs): CloudResult {
  const ground = getGround(buf);
  const alpha = extinction(w);
  const base = Math.floor(buf.length / STRIDE);
  // Range-image z-buffer for inserted objects (HDL-32E-like: 0.33° azimuth, 32 rings from -30.67° at 1.333°).
  // A scene return is removed when an inserted object is in front of it on the same laser ray, and an
  // inserted return is removed when the scene (or another inserted object) is in front of it.
  const pix = (x: number, y: number, z: number, d: number) => {
    const u = Math.floor(((Math.atan2(y, x) + Math.PI) * 180) / Math.PI / 0.33);
    const v = Math.round(((Math.asin(Math.max(-1, Math.min(1, z / d))) * 180) / Math.PI + 30.67) / 1.333);
    return v * 4096 + u;
  };
  const insPts = inserted.map((b) => bankPointsWorld(b));
  const insNear = new Map<number, number>();
  insPts.forEach((pts) => {
    for (let k = 0; k < pts.length; k += STRIDE) {
      const d = Math.hypot(pts[k], pts[k + 1], pts[k + 2]);
      const key = pix(pts[k], pts[k + 1], pts[k + 2], d);
      const cur = insNear.get(key);
      if (cur === undefined || d < cur) insNear.set(key, d);
    }
  });
  // Solid silhouettes: inserted bodies cast a shadow on the scene; labelled real objects and other inserted
  // bodies hide inserted returns behind them.
  const insShadow = makeOcclusionTester(inserted);
  const realBodies = makeOcclusionTester(sprayBoxes.filter((b) => !b.bank_id && !inserted.some((i) => i.id === b.id)));
  const nearAny = (m: Map<number, number>, key: number) => {
    let best: number | undefined;
    for (const k of [key, key - 1, key + 1]) {
      const v = m.get(k);
      if (v !== undefined && (best === undefined || v < best)) best = v;
    }
    return best;
  };
  const sceneNear = new Map<number, number>();
  if (insNear.size) {
    for (let i = 0; i < base; i++) {
      const x = buf[i * STRIDE];
      const y = buf[i * STRIDE + 1];
      const z = buf[i * STRIDE + 2];
      const d = Math.hypot(x, y, z);
      const key = pix(x, y, z, d);
      if (!insNear.has(key) && !insNear.has(key - 1) && !insNear.has(key + 1)) continue;
      const cur = sceneNear.get(key);
      if (cur === undefined || d < cur) sceneNear.set(key, d);
    }
  }
  const OCC_EPS = 0.3; // metres: returns closer than this on one ray are the same surface
  const rainWet = Math.min(1, w.rainMmH / 30);

  const pos: number[] = [];
  const col: number[] = [];
  const raw: number[] = [];
  const stats: CloudStats = {
    raw: base,
    kept: 0,
    droppedWeather: 0,
    droppedWetRoad: 0,
    droppedRange: 0,
    occluded: 0,
    egoRemoved: 0,
    backscatter: 0,
    spray: 0,
    inserted: 0,
    perInserted: {},
    perSpray: {},
  };

  const push = (x: number, y: number, z: number, r: number, g: number, b: number, intensity: number, label: number) => {
    pos.push(x, z, -y);
    col.push(r, g, b);
    if (emitRaw) raw.push(x, y, z, intensity, label);
  };

  const colorFor = (z: number, gz: number, intensity: number, isGround: boolean): [number, number, number] => {
    if (colorMode === 'cinema') {
      const h = Math.max(0, Math.min(1, (z + 2.0) / 4.8));
      return [0.02 + h * 0.08, 0.22 + h * 0.78, 1.0 - h * 0.62];
    }
    if (colorMode === 'physics') {
      if (isGround) {
        const v = 0.14 + intensity * 0.42;
        return [v * 0.65, v * 0.9, v * 1.25];
      }
      const v = 0.45 + intensity * 0.55;
      return [v * 0.55, v * 0.95, v];
    }
    if (colorMode === 'intensity') return hsl(0.62 - Math.min(1, intensity) * 0.55, 0.95, 0.54);
    const h = Math.max(0, Math.min(1, (z - gz + 0.3) / 5.5));
    return hsl(0.64 - h * 0.46, 0.92, 0.54);
  };

  // 1) Scene returns
  for (let i = 0; i < base; i++) {
    const x = buf[i * STRIDE];
    const y = buf[i * STRIDE + 1];
    const z = buf[i * STRIDE + 2];
    let intensity = buf[i * STRIDE + 3];
    if (isEgoPoint(x, y, z)) {
      if (keepEgo) push(x, y, z, C_EGO[0], C_EGO[1], C_EGO[2], intensity, 0);
      else stats.egoRemoved++;
      continue;
    }
    const d = Math.hypot(x, y, z);
    if (d > w.maxRange) {
      stats.droppedRange++;
      continue;
    }
    const gz = ground.at(x, y);
    const isGround = z < gz + 0.25;

    if (alpha > 0) {
      const trans = Math.exp(-2 * alpha * d);
      intensity *= trans;
      if (hash01(i) < (1 - trans) * 0.85) {
        stats.droppedWeather++;
        continue;
      }
    }
    if (isGround && w.wetRoad > 0 && w.rainMmH > 0.5) {
      // Specular reflection on a water film: grazing (far) ground returns are lost first
      const grazing = Math.min(1, d / 25);
      const pDrop = w.wetRoad * rainWet * 0.35 * grazing;
      if (hash01(i + 7777) < pDrop) {
        stats.droppedWetRoad++;
        continue;
      }
      intensity *= 1 - 0.5 * w.wetRoad;
    }
    const near = insNear.size ? insNear.get(pix(x, y, z, d)) : undefined;
    if ((near !== undefined && near < d - OCC_EPS) || (inserted.length && insShadow.occludes(x, y, z))) {
      stats.occluded++;
      continue;
    }
    const [r, g, b] = colorFor(z, gz, intensity, isGround);
    push(x, y, z, r, g, b, intensity, 0);
    stats.kept++;
  }

  // 2) Inserted objects: real returns from the bank, z-buffered against the scene and each other
  for (let bi = 0; bi < inserted.length; bi++) {
    const box = inserted[bi];
    const pts = insPts[bi];
    const n = pts.length / STRIDE;
    const tally = (stats.perInserted[box.id] = { raw: n, kept: 0 });
    for (let k = 0; k < n; k++) {
      const x = pts[k * STRIDE];
      const y = pts[k * STRIDE + 1];
      const z = pts[k * STRIDE + 2];
      const d = Math.hypot(x, y, z);
      if (d > w.maxRange) continue;
      const key = pix(x, y, z, d);
      const sn = nearAny(sceneNear, key);
      if (
        (sn !== undefined && sn < d - OCC_EPS) ||
        (insNear.get(key) ?? d) < d - OCC_EPS ||
        realBodies.occludes(x, y, z) ||
        insShadow.occludes(x, y, z, box.id)
      ) {
        stats.occluded++;
        continue;
      }
      if (alpha > 0 && hash01(k * 13 + box.cx * 7) < (1 - Math.exp(-2 * alpha * d)) * 0.85) continue;
      const c =
        colorMode === 'cinema' || colorMode === 'physics'
          ? C_INSERTED
          : colorFor(z, ground.at(x, y), pts[k * STRIDE + 3], false);
      push(x, y, z, c[0], c[1], c[2], pts[k * STRIDE + 3] * (alpha > 0 ? Math.exp(-2 * alpha * d) : 1), 2);
      stats.inserted++;
      tally.kept++;
    }
  }

  // 3) Raindrop backscatter (near-field false returns)
  if (w.rainMmH > 1 && w.backscatter > 0) {
    const n = Math.floor(w.backscatter * Math.min(1500, w.rainMmH * 30));
    const mean = 3 + w.rainMmH / 20;
    for (let r = 0; r < n; r++) {
      const dist = 1.2 - Math.log(1 - hash01(r + 9001) * 0.98) * mean;
      if (dist > 25) continue;
      const az = (hash01(r + 3001) - 0.5) * Math.PI * 2;
      const el = (-15 + hash01(r + 5001) * 25) * (Math.PI / 180);
      const c = colorMode === 'cinema' ? [0, 0.878, 1] : C_BACKSCATTER;
      push(dist * Math.cos(el) * Math.cos(az), dist * Math.cos(el) * Math.sin(az), dist * Math.sin(el), c[0], c[1], c[2], 0.02 + hash01(r + 7001) * 0.06, 3);
      stats.backscatter++;
    }
  }

  // 4) Tyre spray: droplet plumes behind each wheel, ray-marched along the real lasers (lidarSim.ts).
  //    Every vehicle class has its own wheel layout and plume; a nearer surface on the same laser hides it.
  if (w.spray && w.rainMmH > 2 && w.wetRoad > 0) {
    const rangeImage = new Float32Array(BEAM_CELLS).fill(Infinity);
    for (let k = 0; k < pos.length; k += 3) {
      // pos is Three.js (x, z, -y): back to the sensor frame
      const x = pos[k];
      const y = -pos[k + 2];
      const z = pos[k + 1];
      const cell = beamCell(x, y, z);
      if (cell < 0) continue;
      const d = Math.hypot(x, y, z);
      if (d < rangeImage[cell]) rangeImage[cell] = d;
    }
    const plumes = sprayReturns({
      boxes: sprayBoxes,
      rainMmH: w.rainMmH,
      wetRoad: w.wetRoad,
      groundAt: ground.at,
      rangeImage,
      alpha,
      maxRange: w.maxRange,
    });
    const c = colorMode === 'cinema' ? [0.4, 0.85, 1] : C_SPRAY;
    plumes.forEach((pts, id) => {
      stats.perSpray[id] = pts.length / 4;
      for (let k = 0; k < pts.length; k += 4) {
        push(pts[k], pts[k + 1], pts[k + 2], c[0], c[1], c[2], pts[k + 3], 4);
        stats.spray++;
      }
    });
  }

  return {
    positions: new Float32Array(pos),
    colors: new Float32Array(col),
    stats,
    raw: emitRaw ? new Float32Array(raw) : undefined,
  };
}

function hsl(h: number, s: number, l: number): [number, number, number] {
  const hue2rgb = (p: number, q: number, t: number) => {
    let tt = t;
    if (tt < 0) tt += 1;
    if (tt > 1) tt -= 1;
    if (tt < 1 / 6) return p + (q - p) * 6 * tt;
    if (tt < 1 / 2) return q;
    if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
    return p;
  };
  const hh = ((h % 1) + 1) % 1;
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  return [hue2rgb(p, q, hh + 1 / 3), hue2rgb(p, q, hh), hue2rgb(p, q, hh - 1 / 3)];
}
