import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Globe2, Maximize2, Minimize2, Minus, Plus, Scan } from 'lucide-react';
import type { Box3D } from '../types';
import { STRIDE, classColor, isEgoPoint, localDeltaToWorld, normalizeYaw, toLocal } from '../lib/geometry';

export type ProjectionAxis = 'top' | 'side' | 'front';

interface ProjectionViewProps {
  axis: ProjectionAxis;
  title: string;
  hint: string;
  pointsBuffer: Float32Array | null;
  box: Box3D | null;
  locked?: boolean;
  onChange: (next: Box3D, final: boolean) => void;
  maximized?: boolean;
  onToggleMaximize?: () => void;
  labels?: { zoomIn: string; zoomOut: string; fit: string; whole: string; maximize: string; restore: string; help: string };
}

type DragOp = { kind: 'move' } | { kind: 'edge'; side: 'u+' | 'u-' | 'v+' | 'v-' } | { kind: 'rotate' };

const MIN_ZOOM = 0.005; // absolute floor; the effective floor is ~½ of the whole-map zoom
const SHADES = 8;
/** Slate for road surface → light steel for raised structures (bright enough on black at any zoom). */
const SHADE_COLORS = Array.from({ length: SHADES }, (_, k) => {
  const c = Math.round(96 + (k / (SHADES - 1)) * 120);
  return `rgb(${Math.round(c * 0.78)},${Math.round(c * 0.9)},${c})`;
});
const MAX_ZOOM = 16;

/** Map a point to the view's (u, v) plane in the local frame of `frame`. */
function project(axis: ProjectionAxis, frame: Box3D, x: number, y: number, z: number): [number, number, number] {
  const [lx, ly, lz] = toLocal(frame, x, y, z);
  if (axis === 'top') return [lx, ly, lz];
  if (axis === 'side') return [lx, lz, ly];
  return [-ly, lz, lx];
}

function corners(b: Box3D): [number, number, number][] {
  const out: [number, number, number][] = [];
  for (const sx of [-1, 1])
    for (const sy of [-1, 1])
      for (const sz of [-1, 1]) {
        const [wx, wy] = localDeltaToWorld(b.yaw, (sx * b.dx) / 2, (sy * b.dy) / 2);
        out.push([b.cx + wx, b.cy + wy, b.cz + (sz * b.dz) / 2]);
      }
  return out;
}

/**
 * CVAT-style orthographic projection of the selected cuboid in its own local frame.
 *  top   : u = heading (local x), v = left (local y) — move · resize L/W · rotate yaw
 *  side  : u = heading,           v = z               — move · resize L/H
 *  front : u = right (−local y),  v = z               — move · resize W/H
 * Wheel = zoom at cursor · drag empty space / middle button = pan · double-click = fit.
 * The frame is frozen while dragging so the view does not chase the box.
 */
export const ProjectionView: React.FC<ProjectionViewProps> = ({
  axis,
  title,
  hint,
  pointsBuffer,
  box,
  locked,
  onChange,
  maximized,
  onToggleMaximize,
  labels,
}) => {
  const wrapRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState<[number, number]>([300, 200]);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState<[number, number]>([0, 0]); // metres, in the view's (u, v)
  const [drag, setDrag] = useState<{ op: DragOp; start: Box3D; su: number; sv: number } | null>(null);
  const [panDrag, setPanDrag] = useState<{ x: number; y: number; start: [number, number] } | null>(null);

  const [W, H] = size;

  // Track the real pixel size so the SVG is drawn 1:1 (no letterboxing, crisp when maximized)
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      const r = el.getBoundingClientRect();
      setSize([Math.max(80, Math.round(r.width)), Math.max(60, Math.round(r.height))]);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Re-centre on the newly selected object (keep the zoom level)
  useEffect(() => setPan([0, 0]), [box?.id]);

  const frame = drag?.start ?? box;

  const halfU = frame ? (axis === 'front' ? frame.dy / 2 : frame.dx / 2) : 1;
  const halfV = frame ? (axis === 'top' ? frame.dy / 2 : frame.dz / 2) : 1;
  const fitScale = Math.min(W / 2 / (halfU * 1.6 + 0.6), H / 2 / (halfV * 1.6 + 0.6));
  const scale = fitScale * zoom; // px per metre
  const toScreen = (u: number, v: number): [number, number] => [W / 2 + (u - pan[0]) * scale, H / 2 - (v - pan[1]) * scale];

  // Wheel zoom anchored at the cursor (native listener so preventDefault works)
  const minZoomRef = useRef(MIN_ZOOM);
  const clampZoom = (z: number) => Math.min(MAX_ZOOM, Math.max(minZoomRef.current, z));
  const stateRef = useRef({ zoom, pan, scale, W, H });
  stateRef.current = { zoom, pan, scale, W, H };
  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const s = stateRef.current;
      const rect = svg.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      const nz = Math.min(MAX_ZOOM, Math.max(minZoomRef.current, s.zoom * Math.exp(-e.deltaY * 0.0015)));
      const ns = (s.scale / s.zoom) * nz;
      const u0 = s.pan[0] + (sx - s.W / 2) / s.scale;
      const v0 = s.pan[1] - (sy - s.H / 2) / s.scale;
      setZoom(nz);
      setPan([u0 - (sx - s.W / 2) / ns, v0 + (sy - s.H / 2) / ns]);
    };
    svg.addEventListener('wheel', onWheel, { passive: false });
    return () => svg.removeEventListener('wheel', onWheel);
  }, [box !== null]);

  const zoomBy = (f: number) => setZoom((z) => clampZoom(z * f));
  const fit = () => {
    setZoom(1);
    setPan([0, 0]);
  };

  /**
   * Project the whole frame into this view. Top view: every point of the map (no radius / height
   * limit). Side / front: the slab of points at the cuboid's depth, across the whole map.
   */
  const cloud = useMemo(() => {
    if (!pointsBuffer || !frame) return null;
    const n = Math.floor(pointsBuffer.length / STRIDE);
    const us = new Float32Array(n);
    const vs = new Float32Array(n);
    const shade = new Uint8Array(n); // 0..SHADES-1 height bucket (batched drawing)
    const inside = new Uint8Array(n);
    const kind = new Uint8Array(n); // 0 surface · 1 raindrop backscatter · 2 tyre spray (label column of a simulated frame)
    const depthHalf = axis === 'side' ? frame.dy / 2 + 0.4 : frame.dx / 2 + 0.4;
    const bottom = frame.cz - frame.dz / 2;
    let m = 0;
    for (let i = 0; i < n; i++) {
      const x = pointsBuffer[i * STRIDE];
      const y = pointsBuffer[i * STRIDE + 1];
      const z = pointsBuffer[i * STRIDE + 2];
      if (isEgoPoint(x, y, z)) continue;
      const [u, v, depth] = project(axis, frame, x, y, z);
      if (axis !== 'top' && Math.abs(depth) > depthHalf) continue;
      const [lx, ly, lz] = toLocal(frame, x, y, z);
      us[m] = u;
      vs[m] = v;
      const lab = pointsBuffer[i * STRIDE + 4];
      kind[m] = lab === 3 ? 1 : lab === 4 ? 2 : 0;
      inside[m] = Math.abs(lx) <= frame.dx / 2 && Math.abs(ly) <= frame.dy / 2 && Math.abs(lz) <= frame.dz / 2 ? 1 : 0;
      shade[m] = axis === 'top' ? Math.round(Math.min(1, Math.max(0, (z - bottom + 0.3) / 3)) * (SHADES - 1)) : SHADES >> 1;
      m++;
    }
    // Robust map extent (1st–99th percentile) so a few far returns don't shrink the overview
    const pct = (arr: Float32Array, q: number) => {
      const c = Array.from(arr.subarray(0, m)).sort((a, b) => a - b);
      return c.length ? c[Math.min(c.length - 1, Math.floor(q * c.length))] : 0;
    };
    const uMin = pct(us, 0.01);
    const uMax = pct(us, 0.99);
    const vMin = pct(vs, 0.01);
    const vMax = pct(vs, 0.99);
    return { us, vs, shade, inside, kind, m, uMin, uMax, vMin, vMax };
  }, [pointsBuffer, frame, axis]);

  /** Zoom level at which the whole map fits; zooming out further than ~2× that only shrinks it to a dot. */
  const wholeZoom = cloud && cloud.m
    ? (Math.min(W / Math.max(1, cloud.uMax - cloud.uMin), H / Math.max(1, cloud.vMax - cloud.vMin)) * 0.95) / fitScale
    : 1;
  minZoomRef.current = Math.max(MIN_ZOOM, Math.min(1, wholeZoom * 0.5));

  /** Zoom out so the whole map (all projected points) fits the view. */
  const fitWhole = () => {
    if (!cloud || !cloud.m) return;
    setZoom(clampZoom(wholeZoom));
    setPan([(cloud.uMin + cloud.uMax) / 2, (cloud.vMin + cloud.vMax) / 2]);
  };

  const outline = useMemo(() => {
    if (!box || !frame) return '';
    const pts = corners(box).map(([x, y, z]) => project(axis, frame, x, y, z));
    if (axis === 'top') return [0, 2, 6, 4].map((i) => toScreen(pts[i][0], pts[i][1]).join(',')).join(' ');
    const us = pts.map((p) => p[0]);
    const vs = pts.map((p) => p[1]);
    const [ax, ay] = toScreen(Math.min(...us), Math.max(...vs));
    const [bx, by] = toScreen(Math.max(...us), Math.min(...vs));
    return `${ax},${ay} ${bx},${ay} ${bx},${by} ${ax},${by}`;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [box, frame, axis, scale, pan, W, H]);

  const heading = useMemo(() => {
    if (!box || !frame || axis === 'front') return null;
    const [hx, hy] = localDeltaToWorld(box.yaw, 1, 0);
    const at = (d: number, dz = 0) => {
      const [u, v] = project(axis, frame, box.cx + hx * d, box.cy + hy * d, box.cz + dz);
      return toScreen(u, v);
    };
    const tail = at(0);
    const tip = at(box.dx / 2 + Math.max(0.6, box.dx * 0.2));
    const ang = Math.atan2(tip[1] - tail[1], tip[0] - tail[0]);
    const head = maximized ? 14 : 9;
    const wing = (s: number) => [tip[0] - head * Math.cos(ang + s * 0.45), tip[1] - head * Math.sin(ang + s * 0.45)];
    let front: [number, number][];
    if (axis === 'top') {
      const pts = corners(box).map(([x, y, z]) => project(axis, frame, x, y, z));
      front = [4, 6].map((i) => toScreen(pts[i][0], pts[i][1]));
    } else {
      front = [at(box.dx / 2, box.dz / 2), at(box.dx / 2, -box.dz / 2)];
    }
    return { tail, tip, wingA: wing(1), wingB: wing(-1), front };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [box, frame, axis, scale, pan, W, H, maximized]);

  const color0 = box ? classColor(box.class) : '#a2a9b0';
  useEffect(() => {
    const cv = canvasRef.current;
    if (!cv) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) {
      cv.width = Math.round(W * dpr);
      cv.height = Math.round(H * dpr);
    }
    const ctx = cv.getContext('2d');
    if (!ctx) return;
    // Draw in device pixels with integer-aligned rects: sub-pixel points get anti-aliased into
    // near-black smudges when zoomed out, which made them fade and vanish.
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    const DW = cv.width;
    const DH = cv.height;
    ctx.clearRect(0, 0, DW, DH);
    const k = scale * dpr; // device px per metre
    const cx = DW / 2;
    const cy = DH / 2;

    // Grid: smallest of 0.5/1/2/5/10/20/50/100 m whose lines are ≥ 14 css px apart
    const step = [0.5, 1, 2, 5, 10, 20, 50, 100, 200].find((g) => g * scale >= 14) ?? 500;
    ctx.lineWidth = 1;
    const gLine = (vertical: boolean, g: number, axisLine: boolean) => {
      ctx.strokeStyle = axisLine ? '#27303a' : '#161c21';
      ctx.beginPath();
      if (vertical) {
        const x = Math.round(cx + (g - pan[0]) * k) + 0.5;
        ctx.moveTo(x, 0);
        ctx.lineTo(x, DH);
      } else {
        const y = Math.round(cy - (g - pan[1]) * k) + 0.5;
        ctx.moveTo(0, y);
        ctx.lineTo(DW, y);
      }
      ctx.stroke();
    };
    for (let g = Math.ceil((pan[0] - cx / k) / step) * step; g <= pan[0] + cx / k; g += step) gLine(true, g, Math.abs(g) < 1e-6);
    for (let g = Math.ceil((pan[1] - cy / k) / step) * step; g <= pan[1] + cy / k; g += step) gLine(false, g, Math.abs(g) < 1e-6);

    if (!cloud) return;
    // Point size in device px: never below 2 (or 1 on low-dpi), grows with zoom
    const cssR = Math.min(3.5, Math.max(1, scale * 0.03)) * (maximized ? 1.2 : 1);
    const s0 = Math.max(dpr >= 2 ? 2 : 1, Math.round(cssR * 2 * dpr * 0.75));
    const sIn = Math.max(s0 + 1, Math.round(s0 * 1.35));
    const o0 = s0 >> 1;
    const oIn = sIn >> 1;
    // Batched: one path per colour bucket (one fill() call each) — fast even for 100k+ points
    const paths = Array.from({ length: SHADES }, () => new Path2D());
    const inPath = new Path2D();
    const rainPath = new Path2D();
    const sprayPath = new Path2D();
    for (let i = 0; i < cloud.m; i++) {
      const sx = Math.round(cx + (cloud.us[i] - pan[0]) * k);
      const sy = Math.round(cy - (cloud.vs[i] - pan[1]) * k);
      if (sx < -sIn || sy < -sIn || sx > DW + sIn || sy > DH + sIn) continue;
      if (cloud.kind[i] === 1) rainPath.rect(sx - o0, sy - o0, s0, s0);
      else if (cloud.kind[i] === 2) sprayPath.rect(sx - o0, sy - o0, s0, s0);
      else if (cloud.inside[i]) inPath.rect(sx - oIn, sy - oIn, sIn, sIn);
      else paths[cloud.shade[i]].rect(sx - o0, sy - o0, s0, s0);
    }
    paths.forEach((p, b) => {
      ctx.fillStyle = SHADE_COLORS[b];
      ctx.fill(p);
    });
    ctx.fillStyle = '#f43f5e';
    ctx.fill(rainPath);
    ctx.fillStyle = '#c084fc';
    ctx.fill(sprayPath);
    ctx.fillStyle = color0;
    ctx.fill(inPath);
  }, [cloud, scale, pan, W, H, maximized, color0]);

  const eventToUV = (e: React.PointerEvent): [number, number] => {
    const rect = svgRef.current!.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    return [pan[0] + (sx - W / 2) / scale, pan[1] - (sy - H / 2) / scale];
  };

  const capture = (e: React.PointerEvent) => {
    try {
      svgRef.current?.setPointerCapture(e.pointerId);
    } catch {
      // synthetic / already-released pointers cannot be captured; dragging still works via svg handlers
    }
  };

  const begin = (op: DragOp) => (e: React.PointerEvent) => {
    if (e.button === 1) return; // middle button pans (handled on the svg)
    if (!box || locked) return;
    e.stopPropagation();
    capture(e);
    const [su, sv] = eventToUV(e);
    setDrag({ op, start: box, su, sv });
  };

  const beginPan = (e: React.PointerEvent) => {
    capture(e);
    setPanDrag({ x: e.clientX, y: e.clientY, start: pan });
  };

  const apply = (e: React.PointerEvent, final: boolean) => {
    if (panDrag) {
      setPan([panDrag.start[0] - (e.clientX - panDrag.x) / scale, panDrag.start[1] + (e.clientY - panDrag.y) / scale]);
      return;
    }
    if (!drag) return;
    const [cu, cv] = eventToUV(e);
    const du = cu - drag.su;
    const dv = cv - drag.sv;
    const s = drag.start;
    const next: Box3D = { ...s };
    const localOf = (a: number, b: number): [number, number, number] =>
      axis === 'top' ? [a, b, 0] : axis === 'side' ? [a, 0, b] : [0, -a, b];

    if (drag.op.kind === 'move') {
      const [lx, ly, lz] = localOf(du, dv);
      const [wx, wy] = localDeltaToWorld(s.yaw, lx, ly);
      next.cx = s.cx + wx;
      next.cy = s.cy + wy;
      next.cz = s.cz + lz;
    } else if (drag.op.kind === 'rotate') {
      next.yaw = normalizeYaw(s.yaw + Math.atan2(cv, cu) - Math.atan2(drag.sv, drag.su));
    } else {
      const side = drag.op.side;
      const sign = side[1] === '+' ? 1 : -1;
      const dimKey: 'dx' | 'dy' | 'dz' = side[0] === 'u' ? (axis === 'front' ? 'dy' : 'dx') : axis === 'top' ? 'dy' : 'dz';
      const newDim = Math.max(0.1, s[dimKey] + (side[0] === 'u' ? du : dv) * sign);
      const shift = ((newDim - s[dimKey]) / 2) * sign;
      next[dimKey] = newDim;
      const [lx, ly, lz] = side[0] === 'u' ? localOf(shift, 0) : localOf(0, shift);
      const [wx, wy] = localDeltaToWorld(s.yaw, lx, ly);
      next.cx = s.cx + wx;
      next.cy = s.cy + wy;
      next.cz = s.cz + lz;
    }
    const r = (v: number) => Number(v.toFixed(3));
    onChange({ ...next, cx: r(next.cx), cy: r(next.cy), cz: r(next.cz), dx: r(next.dx), dy: r(next.dy), dz: r(next.dz), yaw: r(next.yaw) }, final);
  };

  const endDrag = (e: React.PointerEvent) => {
    if (drag) apply(e, true);
    setDrag(null);
    setPanDrag(null);
  };

  const color = box ? classColor(box.class) : '#a2a9b0';
  const [cx0, cy0] = toScreen(0, 0);
  const [x0, y0] = toScreen(-halfU, halfV);
  const [x1, y1] = toScreen(halfU, -halfV);
  const boxPx = Math.min(Math.abs(x1 - x0), Math.abs(y1 - y0));
  const showHandles = !locked && !drag && boxPx >= 16;
  const hs = maximized ? 1.5 : 1; // handle scale
  const handle = 'fill-[#121619] stroke-white';

  const ctl =
    'w-6 h-6 rounded-sm bg-[#121619]/90 border border-[#343a3f] text-[#a2a9b0] hover:text-white hover:border-acc/60 flex items-center justify-center cursor-pointer';

  return (
    <div
      ref={wrapRef}
      className={`st-dark group relative min-w-0 bg-black border rounded-sm overflow-hidden ${
        maximized ? 'w-full h-full border-acc/50' : 'flex-1 border-[#343a3f]'
      }`}
    >
      {/* One header row: the title shrinks (…) instead of sliding under the buttons, on a scrim over the points */}
      <div className="absolute top-0 inset-x-0 z-10 flex items-center gap-1 pl-2 pr-1 py-0.5 bg-black/60 pointer-events-none">
        <span className="flex-1 min-w-0 truncate text-[11px] leading-5 font-mono-tech text-[#a2a9b0]" title={title}>
          {title}
          {box && <span className="ml-2 text-[#697077] normal-case">{zoom < 0.1 ? (zoom * 100).toFixed(1) : Math.round(zoom * 100)}%</span>}
        </span>
      <div className="shrink-0 flex items-center gap-1 pointer-events-auto">
        {box && (
          <span className={`flex items-center gap-1 transition-opacity ${maximized ? '' : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100'}`}>
            <button className={ctl} onClick={() => zoomBy(1 / 1.4)} title={labels?.zoomOut}>
              <Minus className="w-3 h-3" />
            </button>
            <button className={ctl} onClick={() => zoomBy(1.4)} title={labels?.zoomIn}>
              <Plus className="w-3 h-3" />
            </button>
            <button className={ctl} onClick={fit} title={labels?.fit}>
              <Scan className="w-3 h-3" />
            </button>
            <button className={ctl} onClick={fitWhole} title={labels?.whole} data-action="whole-map">
              <Globe2 className="w-3 h-3" />
            </button>
          </span>
        )}
        {onToggleMaximize && (
          <button className={ctl} onClick={onToggleMaximize} title={maximized ? labels?.restore : labels?.maximize}>
            {maximized ? <Minimize2 className="w-3 h-3" /> : <Maximize2 className="w-3 h-3" />}
          </button>
        )}
      </div>
      </div>
      {maximized && labels?.help && (
        <div className="absolute bottom-1.5 left-2 z-10 text-[11px] font-mono-tech text-[#697077] pointer-events-none">{labels.help}</div>
      )}
      {!box ? (
        <div className="h-full flex items-center justify-center text-[11px] font-mono-tech text-[#697077] px-4 text-center">
          {hint}
        </div>
      ) : (
        <>
        <canvas ref={canvasRef} className="absolute inset-0 pointer-events-none" style={{ width: W, height: H }} />
        <svg
          ref={svgRef}
          width={W}
          height={H}
          viewBox={`0 0 ${W} ${H}`}
          className="absolute inset-0 touch-none select-none"
          onPointerDown={(e) => {
            if (e.button === 1) {
              e.preventDefault();
              beginPan(e);
            }
          }}
          onPointerMove={(e) => apply(e, false)}
          onPointerUp={endDrag}
          onPointerCancel={() => {
            setDrag(null);
            setPanDrag(null);
          }}
        >
          {/* Background: drag to pan, double-click to fit */}
          <rect
            x={0}
            y={0}
            width={W}
            height={H}
            fill="transparent"
            style={{ cursor: panDrag ? 'grabbing' : 'grab' }}
            onPointerDown={(e) => {
              if (e.button === 0) beginPan(e);
            }}
            onDoubleClick={fit}
          />
          <polygon
            points={outline}
            fill={color}
            fillOpacity={0.08}
            stroke={color}
            strokeWidth={maximized ? 2 : 1.5}
            strokeDasharray={box?.occluded ? '6 4' : undefined}
            data-handle="move"
            style={{ cursor: locked ? 'default' : 'move' }}
            onPointerDown={begin({ kind: 'move' })}
          />
          {heading && (
            <g pointerEvents="none">
              <line
                x1={heading.front[0][0]}
                y1={heading.front[0][1]}
                x2={heading.front[1][0]}
                y2={heading.front[1][1]}
                stroke={color}
                strokeWidth={maximized ? 5 : 4}
                strokeLinecap="round"
              />
              <line x1={heading.tail[0]} y1={heading.tail[1]} x2={heading.tip[0]} y2={heading.tip[1]} stroke={color} strokeWidth={2} />
              <polygon
                points={`${heading.tip[0]},${heading.tip[1]} ${heading.wingA[0]},${heading.wingA[1]} ${heading.wingB[0]},${heading.wingB[1]}`}
                fill={color}
              />
            </g>
          )}
          {axis === 'front' && (
            <g pointerEvents="none">
              <circle cx={cx0} cy={cy0} r={9 * hs} fill="none" stroke={color} strokeWidth={2} />
              <circle cx={cx0} cy={cy0} r={3 * hs} fill={color} />
            </g>
          )}
          {showHandles && (
            <>
              <rect x={x1 - 3 * hs} y={cy0 - 7 * hs} width={6 * hs} height={14 * hs} className={handle} data-handle="u+" style={{ cursor: 'ew-resize' }} onPointerDown={begin({ kind: 'edge', side: 'u+' })} />
              <rect x={x0 - 3 * hs} y={cy0 - 7 * hs} width={6 * hs} height={14 * hs} className={handle} data-handle="u-" style={{ cursor: 'ew-resize' }} onPointerDown={begin({ kind: 'edge', side: 'u-' })} />
              <rect x={cx0 - 7 * hs} y={y0 - 3 * hs} width={14 * hs} height={6 * hs} className={handle} data-handle="v+" style={{ cursor: 'ns-resize' }} onPointerDown={begin({ kind: 'edge', side: 'v+' })} />
              <rect x={cx0 - 7 * hs} y={y1 - 3 * hs} width={14 * hs} height={6 * hs} className={handle} data-handle="v-" style={{ cursor: 'ns-resize' }} onPointerDown={begin({ kind: 'edge', side: 'v-' })} />
              {axis === 'top' && (
                <>
                  <line x1={cx0} y1={y0} x2={cx0} y2={y0 - 16 * hs} stroke="white" strokeWidth={1} strokeDasharray="2 2" pointerEvents="none" />
                  <circle cx={cx0} cy={y0 - 18 * hs} r={5 * hs} fill="#62b6cc" stroke="#e6eef2" data-handle="rotate" style={{ cursor: 'grab' }} onPointerDown={begin({ kind: 'rotate' })} />
                </>
              )}
            </>
          )}
        </svg>
        </>
      )}
    </div>
  );
};
