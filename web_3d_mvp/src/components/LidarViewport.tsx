import React, { useEffect, useRef } from 'react';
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
import { synthesizePointCloud } from '../utils/clientPhysics';

export interface CameraSyncState {
  pos: [number, number, number];
  target: [number, number, number];
}

interface LidarViewportProps {
  pointsBuffer: Float32Array | null;
  gtBoxes: Box3D[];
  predE0: Box3D[];
  predE5: Box3D[];
  extraBoxes: Box3D[];
  colorMode: ColorMode;
  detectorView: DetectorView;
  cameraPreset: CameraPreset;
  pointSize: number;
  liveRainMmH?: number;
  physics?: PhysicsControls;
  activeTool?: StudioTool;
  selectedBoxId?: string | null;
  onPlaceObject?: (cls: 'motorbike' | 'pedestrian' | 'car', x: number, y: number) => void;
  onDrawBoxComplete?: (box: { cx: number; cy: number; dx: number; dy: number }) => void;
  onPointCountChange?: (count: number) => void;
  syncCamera?: CameraSyncState | null;
  onCameraMove?: (state: CameraSyncState) => void;
  showEgoCar?: boolean;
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

function getBoxColor(box: Box3D, mode: 'gt' | 'e0' | 'e5' | 'missed' | 'fp'): number {
  if (mode === 'missed') return 0xef4444; // Crimson Red (Missed by E0)
  if (mode === 'fp') return 0xf97316; // Orange
  if (mode === 'e5') {
    if (box.class === 'motorbike') return 0x00ff66; // Electric Emerald
    if (box.class === 'pedestrian') return 0xfbbf24; // Amber
    return 0x00e0ff; // Electric Cyan
  }
  if (mode === 'e0') return 0x937af6; // Violet
  if (box.source === 'inserted_vn_bank' || box.source === 'live_inserted') {
    if (box.class === 'motorbike') return 0x00ff66;
    if (box.class === 'pedestrian') return 0xfbbf24;
    return 0x00e0ff;
  }
  return 0x64748b;
}

function getToolDims(tool: StudioTool): { dx: number; dy: number; dz: number; color: number } {
  if (tool === 'place_motorbike') return { dx: 2.0, dy: 0.85, dz: 1.52, color: 0x00ff66 };
  if (tool === 'place_pedestrian') return { dx: 0.7, dy: 0.7, dz: 1.72, color: 0xfbbf24 };
  return { dx: 4.5, dy: 1.95, dz: 1.6, color: 0x00e0ff };
}

export const LidarViewport: React.FC<LidarViewportProps> = ({
  pointsBuffer,
  gtBoxes,
  predE0,
  predE5,
  extraBoxes,
  colorMode,
  detectorView,
  cameraPreset,
  pointSize,
  liveRainMmH = 0,
  physics,
  activeTool = 'orbit',
  selectedBoxId = null,
  onPlaceObject,
  onDrawBoxComplete,
  onPointCountChange,
  syncCamera,
  onCameraMove,
  showEgoCar = true,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const controlsRef = useRef<OrbitControls | null>(null);
  const pointsGroupRef = useRef<THREE.Group | null>(null);
  const boxesGroupRef = useRef<THREE.Group | null>(null);
  const overlayGroupRef = useRef<THREE.Group | null>(null);

  const presetRef = useRef<CameraPreset>(cameraPreset);
  const activeToolRef = useRef<StudioTool>(activeTool);
  const onPlaceRef = useRef(onPlaceObject);
  const onDrawRef = useRef(onDrawBoxComplete);
  const isApplyingSyncRef = useRef<boolean>(false);

  presetRef.current = cameraPreset;
  activeToolRef.current = activeTool;
  onPlaceRef.current = onPlaceObject;
  onDrawRef.current = onDrawBoxComplete;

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

    // Subtle Foxglove-grade concentric range rings (15m critical zone in cyan tint, 30m, 45m)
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
      const egoGroup = new THREE.Group();
      const egoBody = new THREE.BoxGeometry(4.75, 1.55, 1.93);
      const egoWire = new THREE.LineSegments(
        new THREE.EdgesGeometry(egoBody),
        new THREE.LineBasicMaterial({ color: 0x00e0ff }),
      );
      const egoFill = new THREE.Mesh(
        egoBody,
        new THREE.MeshBasicMaterial({ color: 0x00e0ff, transparent: true, opacity: 0.14 }),
      );
      egoGroup.add(egoWire, egoFill);
      egoGroup.position.set(0, -0.95, 0);
      scene.add(egoGroup);

      const beacon = new THREE.Mesh(
        new THREE.SphereGeometry(0.16, 16, 16),
        new THREE.MeshBasicMaterial({ color: 0x00ff66 }),
      );
      beacon.position.set(0, 0.06, 0);
      scene.add(beacon);
    }

    const pointsGroup = new THREE.Group();
    const boxesGroup = new THREE.Group();
    const overlayGroup = new THREE.Group();
    scene.add(pointsGroup, boxesGroup, overlayGroup);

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

    let animId = 0;
    const clock = new THREE.Clock();

    const animate = () => {
      animId = requestAnimationFrame(animate);
      const t = clock.getElapsedTime();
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
      controls.update();
      renderer.render(scene, camera);
    };
    animate();

    const ro = new ResizeObserver(() => {
      if (!el) return;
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

  // Apply external synced camera (for Split-Screen E0 vs E5_v2)
  useEffect(() => {
    if (!syncCamera || !cameraRef.current || !controlsRef.current) return;
    isApplyingSyncRef.current = true;
    cameraRef.current.position.set(...syncCamera.pos);
    controlsRef.current.target.set(...syncCamera.target);
    controlsRef.current.update();
    isApplyingSyncRef.current = false;
  }, [syncCamera]);

  // Apply Camera Presets
  useEffect(() => {
    const cam = cameraRef.current;
    const ctrl = controlsRef.current;
    if (!cam || !ctrl) return;
    if (cameraPreset === 'ego3d') {
      cam.position.set(-15, 11.5, 14);
      ctrl.target.set(12, -1, 0);
      ctrl.update();
    } else if (cameraPreset === 'bev') {
      cam.position.set(12, 46, 0.01);
      ctrl.target.set(12, -1.5, 0);
      ctrl.update();
    }
  }, [cameraPreset]);

  // Update Point Cloud Geometry with Shared Client-Side Physics Engine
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

    const effectivePhysics: PhysicsControls = physics ?? {
      rainMmH: liveRainMmH,
      wetRoadLevel: liveRainMmH > 1 ? Math.min(0.95, liveRainMmH / 60) : 0,
      enableSpray: true,
      enableOcclusion: true,
    };

    const synth = synthesizePointCloud(pointsBuffer, extraBoxes, effectivePhysics);
    const count = Math.floor(synth.length / 5);
    onPointCountChange?.(count);

    const posList = new Float32Array(count * 3);
    const colList = new Float32Array(count * 3);
    const c = new THREE.Color();

    for (let i = 0; i < count; i++) {
      const x = synth[i * 5];
      const y = synth[i * 5 + 1];
      const z = synth[i * 5 + 2];
      const intensity = synth[i * 5 + 3];
      const label = Math.round(synth[i * 5 + 4]);

      const [tx, ty, tz] = lidarToThree(x, y, z);
      posList[i * 3] = tx;
      posList[i * 3 + 1] = ty;
      posList[i * 3 + 2] = tz;

      if (label === 2) {
        c.setHex(0x00ff66); // Inserted VN object points pop crisply
      } else if (label === 4) {
        c.setHex(0xc084fc); // Tire spray
      } else if (label === 3) {
        c.setHex(colorMode === 'cinema' ? 0x00e0ff : 0xf43f5e); // Raindrop backscatter
      } else if (colorMode === 'cinema') {
        const hNorm = Math.max(0, Math.min(1, (z + 2.0) / 4.8));
        c.setRGB(0.02 + hNorm * 0.08, 0.22 + hNorm * 0.78, 1.0 - hNorm * 0.62);
      } else if (colorMode === 'physics') {
        if (label === 1 || z < -1.45) {
          const v = 0.14 + intensity * 0.42;
          c.setRGB(v * 0.65, v * 0.9, v * 1.25);
        } else {
          const v = 0.45 + intensity * 0.55;
          c.setRGB(v * 0.55, v * 0.95, v);
        }
      } else if (colorMode === 'intensity') {
        c.setHSL(0.62 - Math.min(1, intensity) * 0.55, 0.95, 0.54);
      } else {
        const hNorm = Math.max(0, Math.min(1, (z + 2.0) / 5.5));
        c.setHSL(0.64 - hNorm * 0.46, 0.92, 0.54);
      }

      colList[i * 3] = c.r;
      colList[i * 3 + 1] = c.g;
      colList[i * 3 + 2] = c.b;
    }

    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(posList, 3));
    geom.setAttribute('color', new THREE.BufferAttribute(colList, 3));
    const mat = new THREE.PointsMaterial({
      size: pointSize,
      vertexColors: true,
      sizeAttenuation: true,
      transparent: true,
      opacity: 0.94,
    });
    group.add(new THREE.Points(geom, mat));
  }, [pointsBuffer, extraBoxes, colorMode, pointSize, liveRainMmH, physics, onPointCountChange]);

  // Update 3D Bounding Boxes
  useEffect(() => {
    const group = boxesGroupRef.current;
    if (!group) return;
    while (group.children.length > 0) group.remove(group.children[0]);

    const addBoxMesh = (box: Box3D, mode: 'gt' | 'e0' | 'e5' | 'missed' | 'fp') => {
      const boxGeom = new THREE.BoxGeometry(box.dx, box.dz, box.dy);
      const isSelected = selectedBoxId !== null && box.id === selectedBoxId;
      const color = isSelected ? 0xffffff : getBoxColor(box, mode);
      const line = new THREE.LineSegments(
        new THREE.EdgesGeometry(boxGeom),
        new THREE.LineBasicMaterial({ color }),
      );
      const fill = new THREE.Mesh(
        boxGeom,
        new THREE.MeshBasicMaterial({
          color,
          transparent: true,
          opacity: isSelected ? 0.28 : mode === 'missed' ? 0.22 : 0.1,
        }),
      );
      const wrapper = new THREE.Group();
      wrapper.add(line, fill);
      const [tx, ty, tz] = lidarToThree(box.cx, box.cy, box.cz);
      wrapper.position.set(tx, ty, tz);
      wrapper.rotation.y = box.yaw;
      group.add(wrapper);
    };

    const allGT = [...gtBoxes, ...extraBoxes];
    if (detectorView === 'none') {
      return;
    } else if (detectorView === 'gt') {
      allGT.forEach((b) => addBoxMesh(b, 'gt'));
    } else if (detectorView === 'e0') {
      predE0.forEach((b) => addBoxMesh(b, b.false_positive ? 'fp' : 'e0'));
    } else if (detectorView === 'e0_missed') {
      predE0.forEach((b) => addBoxMesh(b, b.false_positive ? 'fp' : 'e0'));
      const isMatchedByE0 = (b: Box3D) =>
        predE0.some((p) => p.class === b.class && Math.hypot(p.cx - b.cx, p.cy - b.cy) <= 2.2);
      predE5.forEach((b) => {
        if (!isMatchedByE0(b)) {
          addBoxMesh(b, 'missed');
        }
      });
    } else if (detectorView === 'e5') {
      [...predE5, ...extraBoxes].forEach((b) => addBoxMesh(b, 'e5'));
    } else {
      const isMatchedByE0 = (b: Box3D) =>
        predE0.some((p) => p.class === b.class && Math.hypot(p.cx - b.cx, p.cy - b.cy) <= 2.2);

      [...predE5, ...extraBoxes].forEach((b) => {
        const missed = b.source !== 'live_inserted' && !isMatchedByE0(b);
        addBoxMesh(b, missed ? 'missed' : 'e5');
      });
    }
  }, [gtBoxes, predE0, predE5, extraBoxes, detectorView, selectedBoxId]);

  const cursorClass =
    activeTool === 'orbit'
      ? 'cursor-grab active:cursor-grabbing'
      : 'cursor-crosshair';

  return <div ref={containerRef} className={`w-full h-full ${cursorClass}`} />;
};
