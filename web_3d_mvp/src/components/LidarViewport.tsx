import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type {
  Box3D,
  CameraPreset,
  ColorMode,
  DetectorView,
  PhysicsControls,
  StudioTool,
} from '../types';
import { EGO_BOX, boxContains, classColor, getGround, matchDetections } from '../lib/geometry';
import { buildCloud, DEFAULT_WEATHER, type CloudStats, type WeatherSim } from '../lib/weather';

export interface CameraSyncState {
  pos: [number, number, number];
  target: [number, number, number];
}

/** `double` = second click of a double-click (same spot, within DOUBLE_CLICK_MS). */
export type PickHit = { kind: 'box'; id: string; double: boolean } | { kind: 'ground'; x: number; y: number; double: boolean };

const DOUBLE_CLICK_MS = 350;

interface LidarViewportProps {
  pointsBuffer: Float32Array | null;
  gtBoxes: Box3D[];
  predE0: Box3D[];
  predE5: Box3D[];
  extraBoxes: Box3D[];
  /** Boxes that throw tyre spray; defaults to ground truth + extraBoxes. */
  sprayBoxes?: Box3D[];
  /** Insert tool: draw the target range as a ring on the ground (m). */
  rangeRing?: number | null;
  colorMode: ColorMode;
  /** Paint the points inside each annotation cuboid in its label's colour (annotate view). */
  labelTint?: boolean;
  detectorView: DetectorView;
  cameraPreset: CameraPreset;
  pointSize: number;
  /** Shortcut for the rain rate; `weather` overrides it. */
  liveRainMmH?: number;
  /** Synth & Draw studio physics panel; mapped onto the weather sim when provided. */
  physics?: PhysicsControls;
  weather?: Partial<WeatherSim>;
  activeTool?: StudioTool;
  selectedBoxId?: string | null;
  onPlaceObject?: (cls: 'motorbike' | 'pedestrian' | 'car', x: number, y: number) => void;
  onDrawBoxComplete?: (box: { cx: number; cy: number; dx: number; dy: number }) => void;
  onPointCountChange?: (count: number) => void;
  syncCamera?: CameraSyncState | null;
  onCameraMove?: (state: CameraSyncState) => void;
  showEgoCar?: boolean;
  /** Show the ego vehicle's own returns (grey) instead of hiding them. */
  showEgoPoints?: boolean;
  /** Annotation mode (detectorView = 'annotate') */
  annotations?: Box3D[];
  selectedId?: string | null;
  hiddenIds?: Set<string>;
  onPick?: (hit: PickHit) => void;
  focus?: { key: string; x: number; y: number; z: number; size?: number } | null;
  onStats?: (stats: CloudStats) => void;
  cursor?: 'grab' | 'crosshair';
}

const GROUND_Y = -1.75;

// Convert LiDAR (x-forward, y-left, z-up) -> Three.js (x-right, y-up, z-back)
function lidarToThree(x: number, y: number, z: number): [number, number, number] {
  return [x, z, -y];
}

// Inverse: Three.js (tx, ty, tz) -> LiDAR (x, y, z)
function threeToLidar(tx: number, ty: number, tz: number): [number, number, number] {
  return [tx, -tz, ty];
}

const COLOR_E0 = 0x937af6; // violet
const COLOR_FP = 0xf97316; // orange
const COLOR_MISSED = 0xef4444; // crimson

function hexOf(css: string): number {
  return parseInt(css.replace('#', ''), 16);
}

function getToolDims(tool: StudioTool): { dx: number; dy: number; dz: number; color: number } {
  if (tool === 'place_motorbike') return { dx: 2.0, dy: 0.85, dz: 1.52, color: 0x6cc495 };
  if (tool === 'place_pedestrian') return { dx: 0.7, dy: 0.7, dz: 1.72, color: 0xf0a0c0 };
  return { dx: 4.5, dy: 1.95, dz: 1.6, color: 0x00e0ff };
}

export const LidarViewport: React.FC<LidarViewportProps> = ({
  pointsBuffer,
  gtBoxes,
  predE0,
  predE5,
  extraBoxes,
  sprayBoxes,
  rangeRing = null,
  colorMode,
  labelTint = false,
  detectorView,
  cameraPreset,
  pointSize,
  liveRainMmH,
  physics,
  weather,
  activeTool = 'orbit',
  selectedBoxId = null,
  onPlaceObject,
  onDrawBoxComplete,
  onPointCountChange,
  syncCamera,
  onCameraMove,
  showEgoCar = true,
  showEgoPoints = false,
  annotations,
  selectedId,
  hiddenIds,
  onPick,
  focus,
  onStats,
  cursor = 'grab',
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<THREE.Scene | null>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const controlsRef = useRef<OrbitControls | null>(null);
  const pointsGroupRef = useRef<THREE.Group | null>(null);
  /** Colours of the current cloud before any label tint, and a counter bumped whenever the cloud is rebuilt. */
  const baseColorsRef = useRef<Float32Array | null>(null);
  const [cloudVer, setCloudVer] = useState(0);
  const boxesGroupRef = useRef<THREE.Group | null>(null);
  const overlayGroupRef = useRef<THREE.Group | null>(null);

  const presetRef = useRef<CameraPreset>(cameraPreset);
  const activeToolRef = useRef<StudioTool>(activeTool);
  const onPlaceRef = useRef(onPlaceObject);
  const onDrawRef = useRef(onDrawBoxComplete);
  const isApplyingSyncRef = useRef<boolean>(false);
  const onPickRef = useRef(onPick);
  const onStatsRef = useRef(onStats);
  const groundRef = useRef<ReturnType<typeof getGround> | null>(null);
  const egoMatsRef = useRef<[THREE.LineBasicMaterial, THREE.MeshBasicMaterial] | null>(null);
  const egoArrowRef = useRef<THREE.ArrowHelper | null>(null);

  const focusRef = useRef(focus);
  focusRef.current = focus;
  presetRef.current = cameraPreset;
  activeToolRef.current = activeTool;
  onPlaceRef.current = onPlaceObject;
  onDrawRef.current = onDrawBoxComplete;
  onPickRef.current = onPick;
  onStatsRef.current = onStats;

  // The Synth & Draw physics panel (legacy `physics` prop) maps onto the weather sim so the
  // interactive placement tool and the weather/annotate pipeline share one point-cloud engine.
  // Priority (lowest to highest): DEFAULT_WEATHER -> liveRainMmH -> physics -> weather.
  const sim: WeatherSim = useMemo(
    () => ({
      ...DEFAULT_WEATHER,
      ...(liveRainMmH !== undefined ? { rainMmH: liveRainMmH } : {}),
      ...(physics
        ? {
            rainMmH: physics.rainMmH,
            wetRoad: physics.wetRoadLevel,
            spray: physics.enableSpray,
          }
        : {}),
      ...weather,
    }),
    [liveRainMmH, physics, weather],
  );
  const simRef = useRef(sim);
  simRef.current = sim;
  const simKey = JSON.stringify(sim);

  // Initialize pure #000000 Foxglove/Cinema Three.js scene + ground-plane raycaster
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color('#000000');
    scene.fog = new THREE.FogExp2('#000000', 0.0075);

    const camera = new THREE.PerspectiveCamera(54, el.clientWidth / Math.max(1, el.clientHeight), 0.2, 260);
    camera.position.set(-15, 11.5, 14);

    const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    renderer.setSize(el.clientWidth, el.clientHeight);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    el.appendChild(renderer.domElement);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.065;
    controls.target.set(12, -1, 0);
    controls.maxDistance = 105;

    const handleControlChange = () => {
      if (isApplyingSyncRef.current || !onCameraMove) return;
      onCameraMove({
        pos: [camera.position.x, camera.position.y, camera.position.z],
        target: [controls.target.x, controls.target.y, controls.target.z],
      });
    };
    controls.addEventListener('change', handleControlChange);

    // Wheel zoom anchored on a fixed point instead of the orbit target: the selected object when
    // there is one, otherwise the centre of the ego vehicle. Camera and target are both scaled
    // about the anchor, so the anchor stays put on screen and the viewing direction is kept.
    controls.enableZoom = false;
    const MIN_DIST = 1.5;
    const onWheel = (e: WheelEvent) => {
      if (presetRef.current === 'orbit' || presetRef.current === 'flythrough') return;
      e.preventDefault();
      const f = focusRef.current;
      const anchor = new THREE.Vector3(...(f ? lidarToThree(f.x, f.y, f.z) : lidarToThree(EGO_BOX.cx, EGO_BOX.cy, EGO_BOX.cz)));
      // deltaMode 1 = lines (Firefox), normalise to pixels
      const dy = e.deltaMode === 1 ? e.deltaY * 33 : e.deltaY;
      let s = Math.exp(Math.max(-300, Math.min(300, dy)) * 0.0015);
      // camera–anchor and camera–target distances both scale by s: keep both inside the
      // limits, otherwise OrbitControls would clamp the target distance and drag the view off the ego
      const dist = Math.max(camera.position.distanceTo(anchor), 1e-6);
      const span = Math.max(camera.position.distanceTo(controls.target), 1e-6);
      s = Math.min(Math.max(s, MIN_DIST / dist), controls.maxDistance / Math.max(dist, span));
      camera.position.sub(anchor).multiplyScalar(s).add(anchor);
      controls.target.sub(anchor).multiplyScalar(s).add(anchor);
      controls.update();
      handleControlChange();
    };
    renderer.domElement.addEventListener('wheel', onWheel, { passive: false });

    // Concentric range rings (15 m critical zone tinted cyan, 30 m, 45 m)
    [
      { r: 15, color: 0x0e4f5c, op: 0.75 },
      { r: 30, color: 0x1e252c, op: 0.65 },
      { r: 45, color: 0x151b21, op: 0.55 },
    ].forEach(({ r, color, op }) => {
      const segs = 128;
      const pts: THREE.Vector3[] = [];
      for (let i = 0; i <= segs; i++) {
        const a = (i / segs) * Math.PI * 2;
        pts.push(new THREE.Vector3(Math.cos(a) * r, GROUND_Y, Math.sin(a) * r));
      }
      const geom = new THREE.BufferGeometry().setFromPoints(pts);
      scene.add(new THREE.Line(geom, new THREE.LineBasicMaterial({ color, transparent: true, opacity: op })));
    });

    if (showEgoCar) {
      // Ego vehicle at its real footprint/orientation in the sensor frame (y forward)
      const egoGroup = new THREE.Group();
      const egoBody = new THREE.BoxGeometry(EGO_BOX.dx, EGO_BOX.dz, EGO_BOX.dy);
      const egoWireMat = new THREE.LineBasicMaterial({ color: 0x5fb4c9 });
      const egoFillMat = new THREE.MeshBasicMaterial({ color: 0x5fb4c9, transparent: true, opacity: 0.14, depthWrite: false });
      egoGroup.add(new THREE.LineSegments(new THREE.EdgesGeometry(egoBody), egoWireMat), new THREE.Mesh(egoBody, egoFillMat));
      const [ex, ey, ez] = lidarToThree(EGO_BOX.cx, EGO_BOX.cy, EGO_BOX.cz);
      egoGroup.position.set(ex, ey, ez);
      egoGroup.rotation.y = EGO_BOX.yaw;
      // Driving direction: arrow over the roof along the body's local +x (= sensor +y, forward).
      const egoArrow = new THREE.ArrowHelper(
        new THREE.Vector3(1, 0, 0),
        new THREE.Vector3(-EGO_BOX.dx / 2, EGO_BOX.dz / 2 + 0.08, 0),
        EGO_BOX.dx + 1.6,
        0x5fb4c9,
        0.7,
        0.5,
      );
      egoGroup.add(egoArrow);
      egoArrowRef.current = egoArrow;
      scene.add(egoGroup);
      egoMatsRef.current = [egoWireMat, egoFillMat];

      const beacon = new THREE.Mesh(
        new THREE.SphereGeometry(0.16, 16, 16),
        new THREE.MeshBasicMaterial({ color: 0x6cc495 }),
      );
      beacon.position.set(0, 0.06, 0);
      scene.add(beacon);
    }

    const pointsGroup = new THREE.Group();
    const boxesGroup = new THREE.Group();
    const overlayGroup = new THREE.Group();
    scene.add(pointsGroup, boxesGroup, overlayGroup);

    // Animated falling rain streaks (visual only; the LiDAR effect lives in buildCloud)
    const MAX_DROPS = 4000;
    const dropPos = new Float32Array(MAX_DROPS * 6);
    const dropSeed = new Float32Array(MAX_DROPS * 3);
    for (let i = 0; i < MAX_DROPS; i++) {
      dropSeed[i * 3] = -15 + Math.random() * 60;
      dropSeed[i * 3 + 1] = -2 + Math.random() * 12;
      dropSeed[i * 3 + 2] = -25 + Math.random() * 50;
    }
    const rainGeom = new THREE.BufferGeometry();
    rainGeom.setAttribute('position', new THREE.BufferAttribute(dropPos, 3));
    const rainLines = new THREE.LineSegments(
      rainGeom,
      new THREE.LineBasicMaterial({ color: 0x7dd3fc, transparent: true, opacity: 0.28 }),
    );
    rainLines.frustumCulled = false;
    scene.add(rainLines);

    sceneRef.current = scene;
    cameraRef.current = camera;
    controlsRef.current = controls;
    pointsGroupRef.current = pointsGroup;
    boxesGroupRef.current = boxesGroup;
    overlayGroupRef.current = overlayGroup;

    // Interactive ground-plane raycasting for Click-to-Place and Drag-to-Draw 3D Boxes
    const raycaster = new THREE.Raycaster();
    const groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -GROUND_Y);
    const hitPoint = new THREE.Vector3();
    let dragStart: THREE.Vector3 | null = null;

    const getGroundHit = (e: PointerEvent): THREE.Vector3 | null => {
      const rect = renderer.domElement.getBoundingClientRect();
      const ndc = new THREE.Vector2(
        ((e.clientX - rect.left) / rect.width) * 2 - 1,
        -((e.clientY - rect.top) / rect.height) * 2 + 1,
      );
      raycaster.setFromCamera(ndc, camera);
      const ok = raycaster.ray.intersectPlane(groundPlane, hitPoint);
      if (!ok) return null;
      if (Math.hypot(hitPoint.x, hitPoint.z) > 60) return null;
      return hitPoint.clone();
    };

    const clearOverlay = () => {
      while (overlayGroup.children.length > 0) {
        const ch = overlayGroup.children[0];
        overlayGroup.remove(ch);
      }
    };

    const showGhostBox = (cx: number, cy: number, dx: number, dy: number, dz: number, color: number) => {
      clearOverlay();
      const geom = new THREE.BoxGeometry(dx, dz, dy);
      const wire = new THREE.LineSegments(
        new THREE.EdgesGeometry(geom),
        new THREE.LineBasicMaterial({ color }),
      );
      const fill = new THREE.Mesh(
        geom,
        new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.24 }),
      );
      const g = new THREE.Group();
      g.add(wire, fill);
      const [tx, ty, tz] = lidarToThree(cx, cy, GROUND_Y + dz * 0.5);
      g.position.set(tx, ty, tz);
      overlayGroup.add(g);
    };

    const onPointerMove = (e: PointerEvent) => {
      const tool = activeToolRef.current;
      if (tool === 'orbit') {
        clearOverlay();
        return;
      }
      const pt = getGroundHit(e);
      if (!pt) {
        clearOverlay();
        return;
      }
      if (tool === 'draw_box') {
        if (dragStart) {
          const [sx, sy] = threeToLidar(dragStart.x, GROUND_Y, dragStart.z);
          const [ex, ey] = threeToLidar(pt.x, GROUND_Y, pt.z);
          const cx = (sx + ex) * 0.5;
          const cy = (sy + ey) * 0.5;
          const dx = Math.max(0.4, Math.abs(ex - sx));
          const dy = Math.max(0.4, Math.abs(ey - sy));
          showGhostBox(cx, cy, dx, dy, 1.65, 0x00e0ff);
        } else {
          const [lx, ly] = threeToLidar(pt.x, GROUND_Y, pt.z);
          showGhostBox(lx, ly, 0.5, 0.5, 0.15, 0x00e0ff);
        }
      } else {
        const [lx, ly] = threeToLidar(pt.x, GROUND_Y, pt.z);
        const dims = getToolDims(tool);
        showGhostBox(lx, ly, dims.dx, dims.dy, dims.dz, dims.color);
      }
    };

    const onPointerDown = (e: PointerEvent) => {
      if (e.button !== 0) return; // Left-click only; right-click still orbits
      const tool = activeToolRef.current;
      if (tool === 'orbit') return;
      const pt = getGroundHit(e);
      if (!pt) return;

      if (tool === 'draw_box') {
        dragStart = pt;
      } else {
        const [lx, ly] = threeToLidar(pt.x, GROUND_Y, pt.z);
        const cls =
          tool === 'place_motorbike'
            ? 'motorbike'
            : tool === 'place_pedestrian'
              ? 'pedestrian'
              : 'car';
        onPlaceRef.current?.(cls, Number(lx.toFixed(2)), Number(ly.toFixed(2)));
      }
    };

    const onPointerUp = (e: PointerEvent) => {
      if (e.button !== 0) return;
      if (activeToolRef.current === 'draw_box' && dragStart) {
        const pt = getGroundHit(e);
        if (pt) {
          const [sx, sy] = threeToLidar(dragStart.x, GROUND_Y, dragStart.z);
          const [ex, ey] = threeToLidar(pt.x, GROUND_Y, pt.z);
          const dx = Math.max(0.6, Math.abs(ex - sx));
          const dy = Math.max(0.6, Math.abs(ey - sy));
          const cx = (sx + ex) * 0.5;
          const cy = (sy + ey) * 0.5;
          onDrawRef.current?.({
            cx: Number(cx.toFixed(2)),
            cy: Number(cy.toFixed(2)),
            dx: Number(dx.toFixed(2)),
            dy: Number(dy.toFixed(2)),
          });
        }
        dragStart = null;
        clearOverlay();
      }
    };

    const onPointerLeave = () => {
      dragStart = null;
      clearOverlay();
    };

    const dom = renderer.domElement;
    dom.addEventListener('pointermove', onPointerMove);
    dom.addEventListener('pointerdown', onPointerDown);
    dom.addEventListener('pointerup', onPointerUp);
    dom.addEventListener('pointerleave', onPointerLeave);

    // Click picking for object/ground selection (annotate & detector views). Uses its own
    // raycaster (the ground-plane one above is reserved for the authoring tool) and is only
    // active while the orbit tool is selected, so it never fights the place/draw tool above.
    const pickRaycaster = new THREE.Raycaster();
    let downXY: [number, number] | null = null;
    let lastClick: { t: number; x: number; y: number } | null = null;
    const onDown = (e: PointerEvent) => {
      if (activeToolRef.current !== 'orbit') return;
      downXY = [e.clientX, e.clientY];
    };
    const onUp = (e: PointerEvent) => {
      if (!downXY || !onPickRef.current || activeToolRef.current !== 'orbit') {
        downXY = null;
        return;
      }
      const moved = Math.hypot(e.clientX - downXY[0], e.clientY - downXY[1]);
      downXY = null;
      if (moved > 5) return;
      const now = performance.now();
      const double =
        !!lastClick && now - lastClick.t < DOUBLE_CLICK_MS && Math.hypot(e.clientX - lastClick.x, e.clientY - lastClick.y) < 6;
      // a completed double-click must not chain into a third click
      lastClick = double ? null : { t: now, x: e.clientX, y: e.clientY };
      const rect = renderer.domElement.getBoundingClientRect();
      const ndc = new THREE.Vector2(
        ((e.clientX - rect.left) / rect.width) * 2 - 1,
        -((e.clientY - rect.top) / rect.height) * 2 + 1,
      );
      pickRaycaster.setFromCamera(ndc, camera);
      const hits = pickRaycaster.intersectObjects(boxesGroup.children, true);
      const boxHit = hits.find((h) => h.object.userData.pickId);
      if (boxHit) {
        onPickRef.current({ kind: 'box', id: boxHit.object.userData.pickId as string, double });
        return;
      }
      // Intersect the (locally estimated) ground surface: refine the plane height twice
      const ground = groundRef.current;
      let h = ground ? ground.fallback : GROUND_Y;
      let hit: THREE.Vector3 | null = null;
      for (let it = 0; it < 3; it++) {
        const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -h);
        const p = new THREE.Vector3();
        if (!pickRaycaster.ray.intersectPlane(plane, p)) break;
        hit = p;
        if (!ground) break;
        h = ground.at(p.x, -p.z);
      }
      if (hit) onPickRef.current({ kind: 'ground', x: hit.x, y: -hit.z, double });
    };
    renderer.domElement.addEventListener('pointerdown', onDown);
    renderer.domElement.addEventListener('pointerup', onUp);

    let animId = 0;
    const clock = new THREE.Clock();
    let last = 0;

    const animate = () => {
      animId = requestAnimationFrame(animate);
      const t = clock.getElapsedTime();
      const dt = Math.min(0.05, t - last);
      last = t;
      if (presetRef.current === 'orbit') {
        const angle = t * 0.28;
        camera.position.set(10 + Math.cos(angle) * 28, 12.5 + Math.sin(t * 0.45) * 2.2, Math.sin(angle) * 28);
        controls.target.set(10, -1, 0);
      } else if (presetRef.current === 'flythrough') {
        const cycle = (t * 0.16) % 1.0;
        const x = -12 + cycle * 32;
        const y = 3.2 - Math.sin(cycle * Math.PI) * 1.1;
        const z = Math.sin(cycle * Math.PI * 2) * 3.8;
        camera.position.set(x, y, z);
        controls.target.set(x + 14, -0.8, z * 0.4);
      }

      const w = simRef.current;
      const drops = w.animateRain && w.rainMmH > 1 ? Math.min(MAX_DROPS, Math.round(w.rainMmH * 70)) : 0;
      rainLines.visible = drops > 0;
      if (drops > 0) {
        const speed = 6 + w.rainMmH * 0.12;
        const len = 0.18 + w.rainMmH * 0.006;
        for (let i = 0; i < drops; i++) {
          let y = dropSeed[i * 3 + 1] - speed * dt;
          if (y < -2) y += 12;
          dropSeed[i * 3 + 1] = y;
          const x = dropSeed[i * 3];
          const z = dropSeed[i * 3 + 2];
          dropPos.set([x, y, z, x + 0.02, y + len, z], i * 6);
        }
        rainGeom.setDrawRange(0, drops * 2);
        rainGeom.attributes.position.needsUpdate = true;
      }

      controls.update();
      renderer.render(scene, camera);
    };
    animate();

    const ro = new ResizeObserver(() => {
      camera.aspect = el.clientWidth / Math.max(1, el.clientHeight);
      camera.updateProjectionMatrix();
      renderer.setSize(el.clientWidth, el.clientHeight);
    });
    ro.observe(el);

    return () => {
      cancelAnimationFrame(animId);
      ro.disconnect();
      dom.removeEventListener('pointermove', onPointerMove);
      dom.removeEventListener('pointerdown', onPointerDown);
      dom.removeEventListener('pointerup', onPointerUp);
      dom.removeEventListener('pointerleave', onPointerLeave);
      renderer.domElement.removeEventListener('pointerdown', onDown);
      renderer.domElement.removeEventListener('pointerup', onUp);
      renderer.domElement.removeEventListener('wheel', onWheel);
      controls.removeEventListener('change', handleControlChange);
      controls.dispose();
      renderer.dispose();
      if (el.contains(dom)) el.removeChild(dom);
    };
  }, [showEgoCar]);

  // Toggle OrbitControls left-drag when authoring tool is active (right-drag still orbits!)
  useEffect(() => {
    const ctrl = controlsRef.current;
    if (!ctrl) return;
    if (activeTool === 'orbit') {
      ctrl.mouseButtons = {
        LEFT: THREE.MOUSE.ROTATE,
        MIDDLE: THREE.MOUSE.DOLLY,
        RIGHT: THREE.MOUSE.PAN,
      };
    } else {
      ctrl.mouseButtons = {
        LEFT: null as unknown as THREE.MOUSE,
        MIDDLE: THREE.MOUSE.DOLLY,
        RIGHT: THREE.MOUSE.ROTATE,
      };
    }
    if (overlayGroupRef.current && activeTool === 'orbit') {
      while (overlayGroupRef.current.children.length > 0) {
        overlayGroupRef.current.remove(overlayGroupRef.current.children[0]);
      }
    }
  }, [activeTool]);

  // In labeling mode the ego is drawn neutral grey so it is never mistaken for a (cyan) car label
  useEffect(() => {
    const mats = egoMatsRef.current;
    if (!mats) return;
    const c = detectorView === 'annotate' ? 0x697077 : 0x5fb4c9;
    mats[0].color.setHex(c);
    mats[1].color.setHex(c);
    egoArrowRef.current?.setColor(c);
  }, [detectorView, showEgoCar]);

  // Fog density follows simulated visibility
  useEffect(() => {
    const fog = sceneRef.current?.fog as THREE.FogExp2 | undefined;
    if (fog) fog.density = sim.fogVisM > 0 ? Math.max(0.0075, 1.5 / sim.fogVisM) : 0.0075;
  }, [sim.fogVisM]);

  // Apply external synced camera (for Split-Screen E0 vs E5_v2)
  useEffect(() => {
    if (!syncCamera || !cameraRef.current || !controlsRef.current) return;
    isApplyingSyncRef.current = true;
    cameraRef.current.position.set(...syncCamera.pos);
    controlsRef.current.target.set(...syncCamera.target);
    controlsRef.current.update();
    isApplyingSyncRef.current = false;
  }, [syncCamera]);

  // Camera presets
  useEffect(() => {
    const cam = cameraRef.current;
    const ctrl = controlsRef.current;
    if (!cam || !ctrl) return;
    if (cameraPreset === 'ego3d') {
      cam.position.set(-15, 11.5, 14);
      ctrl.target.set(12, -1, 0);
      ctrl.update();
    } else if (cameraPreset === 'bev') {
      cam.position.set(10, 48, 0.01);
      ctrl.target.set(10, -1.5, 0);
      ctrl.update();
    }
  }, [cameraPreset]);

  // Centre and frame the selected cuboid, keeping the user's viewing direction.
  const focusKey = focus?.key;
  useEffect(() => {
    const cam = cameraRef.current;
    const ctrl = controlsRef.current;
    if (!focus || !cam || !ctrl || presetRef.current === 'orbit' || presetRef.current === 'flythrough') return;
    const [tx, ty, tz] = lidarToThree(focus.x, focus.y, focus.z);
    const offset = cam.position.clone().sub(ctrl.target);
    if (offset.lengthSq() < 1e-6) offset.set(-1, 0.8, 1);
    const halfFov = THREE.MathUtils.degToRad(cam.fov / 2);
    const limitingHalfFov = Math.atan(Math.tan(halfFov) * Math.min(1, cam.aspect));
    const radius = Math.max(1, (focus.size ?? 5) / 2);
    offset.setLength(Math.max(6, radius / Math.sin(limitingHalfFov) * 1.35));
    ctrl.target.set(tx, ty, tz);
    cam.position.set(tx + offset.x, ty + offset.y, tz + offset.z);
    ctrl.update();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusKey]);

  // Insert tool: target-range ring following the ground
  useEffect(() => {
    const scene = sceneRef.current;
    if (!scene || !rangeRing) return;
    const g = pointsBuffer ? getGround(pointsBuffer) : null;
    const pts: THREE.Vector3[] = [];
    for (let i = 0; i <= 180; i++) {
      const a = (i / 180) * Math.PI * 2;
      const x = rangeRing * Math.cos(a);
      const y = rangeRing * Math.sin(a);
      pts.push(new THREE.Vector3(x, (g ? g.at(x, y) : -1.8) + 0.05, -y));
    }
    const ring = new THREE.Line(
      new THREE.BufferGeometry().setFromPoints(pts),
      new THREE.LineDashedMaterial({ color: 0xe3b55c, dashSize: 0.6, gapSize: 0.4, transparent: true, opacity: 0.9 }),
    );
    ring.computeLineDistances();
    scene.add(ring);
    return () => {
      scene.remove(ring);
      ring.geometry.dispose();
      (ring.material as THREE.Material).dispose();
    };
  }, [rangeRing, pointsBuffer]);

  // Point cloud: shared weather/physics simulation engine + inserted/placed objects
  useEffect(() => {
    const group = pointsGroupRef.current;
    if (!group) return;
    while (group.children.length > 0) {
      const child = group.children[0] as THREE.Points;
      child.geometry.dispose();
      (child.material as THREE.Material).dispose();
      group.remove(child);
    }
    if (!pointsBuffer || pointsBuffer.length === 0) return;
    groundRef.current = getGround(pointsBuffer);

    const { positions, colors, stats } = buildCloud({
      buf: pointsBuffer,
      colorMode,
      weather: simRef.current,
      inserted: extraBoxes,
      sprayBoxes: sprayBoxes ?? [...gtBoxes, ...extraBoxes],
      keepEgo: showEgoPoints,
    });
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geom.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    const mat = new THREE.PointsMaterial({
      size: pointSize,
      vertexColors: true,
      sizeAttenuation: true,
      transparent: true,
      opacity: 0.94,
    });
    group.add(new THREE.Points(geom, mat));
    baseColorsRef.current = colors.slice();
    setCloudVer((v) => v + 1);
    onPointCountChange?.(stats.kept + stats.inserted + stats.backscatter + stats.spray);
    onStatsRef.current?.(stats);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pointsBuffer, extraBoxes, sprayBoxes, gtBoxes, colorMode, pointSize, simKey, showEgoPoints, onPointCountChange]);

  // Label tint: points inside a visible annotation cuboid take its label's colour. Only the colour buffer is
  // rewritten (no re-simulation), from the untinted copy, so dragging a box stays cheap.
  useEffect(() => {
    const pts = pointsGroupRef.current?.children[0] as THREE.Points | undefined;
    const base = baseColorsRef.current;
    if (!pts || !base) return;
    const attr = pts.geometry.getAttribute('color') as THREE.BufferAttribute;
    const col = attr.array as Float32Array;
    if (col.length !== base.length) return;
    col.set(base);
    const boxes = labelTint ? (annotations ?? []).filter((b) => !hiddenIds?.has(b.id)) : [];
    if (boxes.length) {
      const pos = pts.geometry.getAttribute('position').array as Float32Array;
      const tints = boxes.map((b) => {
        const c = new THREE.Color(classColor(b.class));
        return { b, r: Math.hypot(b.dx, b.dy) / 2 + 0.1, rgb: [c.r, c.g, c.b] };
      });
      for (let k = 0; k < pos.length; k += 3) {
        const x = pos[k];
        const y = -pos[k + 2];
        const z = pos[k + 1];
        for (const tt of tints) {
          if (Math.abs(x - tt.b.cx) > tt.r || Math.abs(y - tt.b.cy) > tt.r) continue;
          if (!boxContains(tt.b, x, y, z, 0.05)) continue;
          col[k] = tt.rgb[0];
          col[k + 1] = tt.rgb[1];
          col[k + 2] = tt.rgb[2];
          break;
        }
      }
    }
    attr.needsUpdate = true;
  }, [annotations, hiddenIds, labelTint, cloudVer]);

  // 3D bounding boxes
  useEffect(() => {
    const group = boxesGroupRef.current;
    if (!group) return;
    while (group.children.length > 0) {
      const child = group.children[0];
      child.traverse((o) => {
        const m = o as THREE.Mesh;
        m.geometry?.dispose();
        (m.material as THREE.Material | undefined)?.dispose?.();
      });
      group.remove(child);
    }

    const addBox = (box: Box3D, color: number, opts: { fill?: number; pickId?: string; selected?: boolean } = {}) => {
      const boxGeom = new THREE.BoxGeometry(box.dx, box.dz, box.dy);
      const edge = new THREE.LineSegments(
        new THREE.EdgesGeometry(boxGeom),
        box.occluded
          ? new THREE.LineDashedMaterial({ color: opts.selected ? 0xffffff : color, dashSize: 0.3, gapSize: 0.2, depthWrite: false, transparent: true })
          : new THREE.LineBasicMaterial({ color: opts.selected ? 0xffffff : color, depthWrite: false, transparent: true }),
      );
      if (box.occluded) edge.computeLineDistances();
      edge.renderOrder = 2;
      // A second pass reveals only edge fragments hidden by depth-writing scene geometry.
      // Point clouds occlude at their rendered points; no solid surfaces are inferred between them.
      const hiddenEdge = new THREE.LineSegments(
        new THREE.EdgesGeometry(boxGeom),
        new THREE.LineDashedMaterial({
          color: opts.selected ? 0xffffff : color,
          dashSize: 0.3,
          gapSize: 0.2,
          depthFunc: THREE.GreaterDepth,
          depthWrite: false,
          transparent: true,
          opacity: 0.65,
        }),
      );
      hiddenEdge.computeLineDistances();
      hiddenEdge.renderOrder = 3;
      const fill = new THREE.Mesh(
        boxGeom,
        new THREE.MeshBasicMaterial({
          color,
          transparent: true,
          opacity: opts.selected ? 0.3 : (opts.fill ?? 0.1),
          depthWrite: false,
        }),
      );
      const wrapper = new THREE.Group();
      wrapper.add(edge, hiddenEdge, fill);

      // CVAT-style orientation cue: shaded front face + heading arrow on the roof.
      // Box-local frame: +x = heading (front), y = up, z = right side.
      const accent = opts.selected ? 0xffffff : color;
      const frontFace = new THREE.Mesh(
        new THREE.PlaneGeometry(box.dy, box.dz),
        new THREE.MeshBasicMaterial({
          color: accent,
          transparent: true,
          opacity: opts.selected ? 0.45 : 0.28,
          side: THREE.DoubleSide,
          depthWrite: false,
        }),
      );
      frontFace.rotation.y = Math.PI / 2;
      frontFace.position.set(box.dx / 2 + 0.005, 0, 0);
      wrapper.add(frontFace);

      if (detectorView === 'annotate' || opts.selected) {
        const headLen = Math.min(0.6, Math.max(0.3, box.dx * 0.25));
        const arrow = new THREE.ArrowHelper(
          new THREE.Vector3(1, 0, 0),
          new THREE.Vector3(-box.dx / 2, box.dz / 2 + 0.05, 0),
          box.dx + 0.9,
          accent,
          headLen,
          Math.min(0.45, Math.max(0.22, box.dy * 0.45)),
        );
        wrapper.add(arrow);
        if (opts.pickId) arrow.traverse((o) => (o.userData.pickId = opts.pickId));
      } else {
        // Detector views: short heading tick to keep the scene uncluttered
        wrapper.add(
          new THREE.Line(
            new THREE.BufferGeometry().setFromPoints([
              new THREE.Vector3(0, 0, 0),
              new THREE.Vector3(box.dx / 2 + 0.35, 0, 0),
            ]),
            new THREE.LineBasicMaterial({ color: accent }),
          ),
        );
      }
      if (opts.pickId) {
        fill.userData.pickId = opts.pickId;
        frontFace.userData.pickId = opts.pickId;
      }
      const [tx, ty, tz] = lidarToThree(box.cx, box.cy, box.cz);
      wrapper.position.set(tx, ty, tz);
      wrapper.rotation.y = box.yaw;
      group.add(wrapper);
    };

    const allGT = [...gtBoxes, ...extraBoxes];
    const e5All = [...predE5, ...extraBoxes];

    switch (detectorView) {
      case 'none':
        return;
      case 'annotate':
        (annotations ?? []).forEach((b) => {
          if (hiddenIds?.has(b.id)) return;
          addBox(b, hexOf(classColor(b.class)), { pickId: b.id, selected: b.id === selectedId, fill: 0.08 });
        });
        return;
      case 'gt':
        // selectedBoxId highlights a placed/extra object selected in the Synth & Draw side panel
        allGT.forEach((b) => addBox(b, hexOf(classColor(b.class)), { fill: 0.06, selected: b.id === selectedBoxId }));
        return;
      case 'e0': {
        const m = matchDetections(predE0, gtBoxes);
        m.tp.forEach(({ pred }) => addBox(pred, COLOR_E0, { selected: pred.id === selectedBoxId }));
        m.fp.forEach((b) => addBox(b, COLOR_FP, { selected: b.id === selectedBoxId }));
        return;
      }
      case 'e0_missed': {
        // E0 true positives (violet), E0 false positives (orange), GT objects E0 missed (red)
        const m = matchDetections(predE0, gtBoxes);
        m.tp.forEach(({ pred }) => addBox(pred, COLOR_E0, { selected: pred.id === selectedBoxId }));
        m.fp.forEach((b) => addBox(b, COLOR_FP, { selected: b.id === selectedBoxId }));
        m.fn.forEach((b) => addBox(b, COLOR_MISSED, { fill: 0.2, selected: b.id === selectedBoxId }));
        return;
      }
      case 'e5': {
        const m = matchDetections(e5All, allGT);
        m.tp.forEach(({ pred }) => addBox(pred, hexOf(classColor(pred.class)), { selected: pred.id === selectedBoxId }));
        m.fp.forEach((b) => addBox(b, COLOR_FP, { selected: b.id === selectedBoxId }));
        m.fn.forEach((b) => addBox(b, COLOR_MISSED, { fill: 0.2, selected: b.id === selectedBoxId }));
        return;
      }
      default: {
        // compare: E5 detections + GT objects that E0 missed but E5 recovered (red)
        const m5 = matchDetections(e5All, allGT);
        const m0 = matchDetections(predE0, gtBoxes);
        const missedByE0 = new Set(m0.fn.map((b) => b.id));
        m5.tp.forEach(({ pred, gt }) =>
          addBox(pred, missedByE0.has(gt.id) ? COLOR_MISSED : hexOf(classColor(pred.class)), {
            fill: missedByE0.has(gt.id) ? 0.2 : 0.1,
            selected: pred.id === selectedBoxId,
          }),
        );
        m5.fp.forEach((b) => addBox(b, COLOR_FP, { selected: b.id === selectedBoxId }));
      }
    }
  }, [gtBoxes, predE0, predE5, extraBoxes, detectorView, annotations, selectedId, hiddenIds, selectedBoxId]);

  const cursorClass =
    activeTool !== 'orbit' || cursor === 'crosshair'
      ? 'cursor-crosshair'
      : 'cursor-grab active:cursor-grabbing';

  return <div ref={containerRef} className={`w-full h-full ${cursorClass}`} />;
};
