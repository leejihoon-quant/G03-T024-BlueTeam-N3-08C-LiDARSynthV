import React, { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { Box3D, CameraPreset, ColorMode, DetectorView } from '../types';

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
  syncCamera?: CameraSyncState | null;
  onCameraMove?: (state: CameraSyncState) => void;
  showEgoCar?: boolean;
}

// Convert LiDAR (x-forward, y-left, z-up) -> Three.js (x-right, y-up, z-back)
function lidarToThree(x: number, y: number, z: number): [number, number, number] {
  return [x, z, -y];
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
  if (box.source === 'inserted_vn_bank' || box.source === 'live_inserted') return 0x00ff66;
  return 0x64748b;
}

// Deterministic hash in [0, 1) so rain slider doesn't flicker randomly
function fastHash(i: number): number {
  const s = Math.sin(i * 12.9898 + 78.233) * 43758.5453;
  return s - Math.floor(s);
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
  syncCamera,
  onCameraMove,
  showEgoCar = true,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const controlsRef = useRef<OrbitControls | null>(null);
  const pointsGroupRef = useRef<THREE.Group | null>(null);
  const boxesGroupRef = useRef<THREE.Group | null>(null);
  const presetRef = useRef<CameraPreset>(cameraPreset);
  const isApplyingSyncRef = useRef<boolean>(false);

  presetRef.current = cameraPreset;

  // Initialize pure #000000 Foxglove/Cinema Three.js scene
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
        pts.push(new THREE.Vector3(Math.cos(a) * r, -1.75, Math.sin(a) * r));
      }
      const geom = new THREE.BufferGeometry().setFromPoints(pts);
      scene.add(new THREE.Line(geom, new THREE.LineBasicMaterial({ color, transparent: true, opacity: op })));
    });

    if (showEgoCar) {
      const egoGroup = new THREE.Group();
      const egoBody = new THREE.BoxGeometry(4.75, 1.55, 1.93);
      const egoWire = new THREE.LineSegments(
        new THREE.EdgesGeometry(egoBody),
        new THREE.LineBasicMaterial({ color: 0x00e0ff })
      );
      const egoFill = new THREE.Mesh(
        egoBody,
        new THREE.MeshBasicMaterial({ color: 0x00e0ff, transparent: true, opacity: 0.14 })
      );
      egoGroup.add(egoWire, egoFill);
      egoGroup.position.set(0, -0.95, 0);
      scene.add(egoGroup);

      const beacon = new THREE.Mesh(
        new THREE.SphereGeometry(0.16, 16, 16),
        new THREE.MeshBasicMaterial({ color: 0x00ff66 })
      );
      beacon.position.set(0, 0.06, 0);
      scene.add(beacon);
    }

    const pointsGroup = new THREE.Group();
    const boxesGroup = new THREE.Group();
    scene.add(pointsGroup, boxesGroup);

    cameraRef.current = camera;
    controlsRef.current = controls;
    pointsGroupRef.current = pointsGroup;
    boxesGroupRef.current = boxesGroup;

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
        // Cinematic FPV street dive inspired by youtube-video.mp4 & youtube-video (1).mp4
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
      controls.removeEventListener('change', handleControlChange);
      controls.dispose();
      renderer.dispose();
      if (el.contains(renderer.domElement)) el.removeChild(renderer.domElement);
    };
  }, [showEgoCar]);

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
      cam.position.set(10, 48, 0.01);
      ctrl.target.set(10, -1.5, 0);
      ctrl.update();
    }
  }, [cameraPreset]);

  // Update Point Cloud Geometry with Live Client-Side Beer-Lambert Rain Filter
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

    const stride = 5;
    const baseCount = Math.floor(pointsBuffer.length / stride);
    const alpha = liveRainMmH > 1 ? 0.2 * 0.0085 * Math.pow(liveRainMmH, 0.63) : 0;
    const nRainNoise = liveRainMmH > 1 ? Math.floor(Math.min(1200, liveRainMmH * 14)) : 0;
    const extraPtsPerObj = 110;

    const posList: number[] = [];
    const colList: number[] = [];
    const c = new THREE.Color();

    for (let i = 0; i < baseCount; i++) {
      const x = pointsBuffer[i * stride];
      const y = pointsBuffer[i * stride + 1];
      const z = pointsBuffer[i * stride + 2];
      let intensity = pointsBuffer[i * stride + 3];
      const label = Math.round(pointsBuffer[i * stride + 4]);

      // Apply live Beer-Lambert attenuation when slider > 0
      if (alpha > 0) {
        const dist = Math.hypot(x, y, z);
        const trans = Math.exp(-2.0 * alpha * dist);
        intensity *= trans;
        const isGround = z < -1.45;
        const dropProb = (1 - trans) * 0.85 + (isGround ? (liveRainMmH / 60) * 0.28 : 0);
        if (fastHash(i) < dropProb) continue;
      }

      const [tx, ty, tz] = lidarToThree(x, y, z);
      posList.push(tx, ty, tz);

      if (colorMode === 'cinema') {
        // Signature youtube-video.mp4 palette: Deep Electric Blue (#0055FF) -> Neon Emerald (#00FF66) by height
        const hNorm = Math.max(0, Math.min(1, (z + 2.0) / 4.8));
        c.setRGB(
          0.02 + hNorm * 0.08,
          0.22 + hNorm * 0.78,
          1.0 - hNorm * 0.62
        );
      } else if (colorMode === 'physics') {
        if (label === 3) {
          c.setHex(0xf43f5e); // Rain backscatter
        } else if (label === 4) {
          c.setHex(0xc084fc); // Tire spray
        } else if (label === 2) {
          c.setHex(0x00ff66); // Inserted VN object
        } else if (label === 1 || z < -1.45) {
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
      colList.push(c.r, c.g, c.b);
    }

    // Dynamic near-field raindrop backscatter returns when liveRainMmH > 1
    for (let r = 0; r < nRainNoise; r++) {
      const dist = 1.5 + fastHash(r + 9001) * 20.0;
      const az = (fastHash(r + 3001) - 0.5) * Math.PI * 2;
      const el = (fastHash(r + 5001) - 0.5) * 0.45;
      const rx = dist * Math.cos(el) * Math.cos(az);
      const ry = dist * Math.cos(el) * Math.sin(az);
      const rz = dist * Math.sin(el) + 0.2;
      const [tx, ty, tz] = lidarToThree(rx, ry, rz);
      posList.push(tx, ty, tz);
      c.setHex(colorMode === 'cinema' ? 0x00e0ff : 0xf43f5e);
      colList.push(c.r, c.g, c.b);
    }

    // Live-inserted VN objects
    extraBoxes.forEach((b, bIdx) => {
      for (let k = 0; k < extraPtsPerObj; k++) {
        const lx = (fastHash(bIdx * 500 + k * 3) - 0.5) * b.dx;
        const ly = (fastHash(bIdx * 500 + k * 3 + 1) - 0.5) * b.dy;
        const lz = (fastHash(bIdx * 500 + k * 3 + 2) - 0.5) * b.dz;
        const cosY = Math.cos(b.yaw);
        const sinY = Math.sin(b.yaw);
        const [tx, ty, tz] = lidarToThree(b.cx + lx * cosY - ly * sinY, b.cy + lx * sinY + ly * cosY, b.cz + lz);
        posList.push(tx, ty, tz);
        c.setHex(b.class === 'motorbike' ? 0x00ff66 : 0xfbbf24);
        colList.push(c.r, c.g, c.b);
      }
    });

    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.Float32BufferAttribute(posList, 3));
    geom.setAttribute('color', new THREE.Float32BufferAttribute(colList, 3));
    const mat = new THREE.PointsMaterial({
      size: pointSize,
      vertexColors: true,
      sizeAttenuation: true,
      transparent: true,
      opacity: 0.94,
    });
    group.add(new THREE.Points(geom, mat));
  }, [pointsBuffer, extraBoxes, colorMode, pointSize, liveRainMmH]);

  // Update 3D Bounding Boxes
  useEffect(() => {
    const group = boxesGroupRef.current;
    if (!group) return;
    while (group.children.length > 0) group.remove(group.children[0]);

    const addBoxMesh = (box: Box3D, mode: 'gt' | 'e0' | 'e5' | 'missed' | 'fp') => {
      const boxGeom = new THREE.BoxGeometry(box.dx, box.dz, box.dy);
      const color = getBoxColor(box, mode);
      const line = new THREE.LineSegments(
        new THREE.EdgesGeometry(boxGeom),
        new THREE.LineBasicMaterial({ color })
      );
      const fill = new THREE.Mesh(
        boxGeom,
        new THREE.MeshBasicMaterial({
          color,
          transparent: true,
          opacity: mode === 'missed' ? 0.22 : 0.1,
        })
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
      // Split-screen Left Pane: show E0's detected boxes in Violet + objects missed by E0 (caught by E5_v2) in Crimson Red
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
      // Compare Mode: match E0 detections against E5/GT by 2.2m center distance -> highlight E0 misses in Crimson Red!
      const isMatchedByE0 = (b: Box3D) =>
        predE0.some((p) => p.class === b.class && Math.hypot(p.cx - b.cx, p.cy - b.cy) <= 2.2);

      [...predE5, ...extraBoxes].forEach((b) => {
        const missed = b.source !== 'live_inserted' && !isMatchedByE0(b);
        addBoxMesh(b, missed ? 'missed' : 'e5');
      });
    }
  }, [gtBoxes, predE0, predE5, extraBoxes, detectorView]);

  return <div ref={containerRef} className="w-full h-full cursor-grab active:cursor-grabbing" />;
};
