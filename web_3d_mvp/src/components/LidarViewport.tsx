import React, { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { Box3D, CameraPreset, ColorMode, DetectorView } from '../types';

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
}

// Convert LiDAR (x-forward, y-left, z-up) -> Three.js (x-right, y-up, z-back)
function lidarToThree(x: number, y: number, z: number): [number, number, number] {
  return [x, z, -y];
}

function getBoxColor(box: Box3D, mode: 'gt' | 'e0' | 'e5' | 'missed' | 'fp'): number {
  if (mode === 'missed') return 0xef4444; // Crimson Red (Missed by E0)
  if (mode === 'fp') return 0xf97316; // Orange (False Positive Rain Noise)
  if (mode === 'e5') {
    if (box.class === 'motorbike') return 0x10b981; // Emerald
    if (box.class === 'pedestrian') return 0xfbbf24; // Amber
    return 0x38bdf8; // Sky Cyan
  }
  if (mode === 'e0') return 0xa78bfa; // Violet
  // GT
  if (box.source === 'inserted_vn_bank' || box.source === 'live_inserted') return 0x34d399;
  return 0x94a3b8;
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
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<THREE.Scene | null>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const controlsRef = useRef<OrbitControls | null>(null);
  const pointsGroupRef = useRef<THREE.Group | null>(null);
  const boxesGroupRef = useRef<THREE.Group | null>(null);
  const autoOrbitRef = useRef<boolean>(false);

  // Initialize Three.js Scene once
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color('#060911');
    scene.fog = new THREE.FogExp2('#060911', 0.0085);

    const camera = new THREE.PerspectiveCamera(55, el.clientWidth / el.clientHeight, 0.2, 250);
    camera.position.set(-14, 11, 14);

    const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    renderer.setSize(el.clientWidth, el.clientHeight);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    el.appendChild(renderer.domElement);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.06;
    controls.target.set(12, -1, 0);
    controls.maxDistance = 95;

    // Subtle radar distance rings (10m, 20m, 30m, 40m)
    const ringMat = new THREE.LineBasicMaterial({ color: 0x1e293b, transparent: true, opacity: 0.65 });
    [10, 20, 30, 40].forEach((radius) => {
      const segs = 96;
      const pts: THREE.Vector3[] = [];
      for (let i = 0; i <= segs; i++) {
        const a = (i / segs) * Math.PI * 2;
        pts.push(new THREE.Vector3(Math.cos(a) * radius, -1.75, Math.sin(a) * radius));
      }
      const geom = new THREE.BufferGeometry().setFromPoints(pts);
      scene.add(new THREE.Line(geom, ringMat));
    });

    // Ego VinFast VF8/VF9 Vehicle Silhouette at Origin
    const egoGroup = new THREE.Group();
    const egoBody = new THREE.BoxGeometry(4.75, 1.55, 1.93);
    const egoEdges = new THREE.EdgesGeometry(egoBody);
    const egoWire = new THREE.LineSegments(
      egoEdges,
      new THREE.LineBasicMaterial({ color: 0x06b6d4 })
    );
    const egoFill = new THREE.Mesh(
      egoBody,
      new THREE.MeshBasicMaterial({ color: 0x0891b2, transparent: true, opacity: 0.22 })
    );
    egoGroup.add(egoWire, egoFill);
    egoGroup.position.set(0, -0.95, 0);
    scene.add(egoGroup);

    // LiDAR Roof Sensor Beacon
    const sensorDot = new THREE.Mesh(
      new THREE.SphereGeometry(0.18, 16, 16),
      new THREE.MeshBasicMaterial({ color: 0x22d3ee })
    );
    sensorDot.position.set(0, 0.05, 0);
    scene.add(sensorDot);

    const pointsGroup = new THREE.Group();
    const boxesGroup = new THREE.Group();
    scene.add(pointsGroup, boxesGroup);

    sceneRef.current = scene;
    cameraRef.current = camera;
    controlsRef.current = controls;
    pointsGroupRef.current = pointsGroup;
    boxesGroupRef.current = boxesGroup;

    let animId = 0;
    const clock = new THREE.Clock();

    const animate = () => {
      animId = requestAnimationFrame(animate);
      const t = clock.getElapsedTime();
      if (autoOrbitRef.current && cameraRef.current && controlsRef.current) {
        const angle = t * 0.35;
        cameraRef.current.position.set(
          10 + Math.cos(angle) * 26,
          12 + Math.sin(t * 0.5) * 2.5,
          Math.sin(angle) * 26
        );
        controlsRef.current.target.set(12, -1, 0);
      }
      controls.update();
      renderer.render(scene, camera);
    };
    animate();

    const onResize = () => {
      if (!el) return;
      camera.aspect = el.clientWidth / el.clientHeight;
      camera.updateProjectionMatrix();
      renderer.setSize(el.clientWidth, el.clientHeight);
    };
    window.addEventListener('resize', onResize);

    return () => {
      cancelAnimationFrame(animId);
      window.removeEventListener('resize', onResize);
      controls.dispose();
      renderer.dispose();
      if (el.contains(renderer.domElement)) {
        el.removeChild(renderer.domElement);
      }
    };
  }, []);

  // Handle Camera Presets
  useEffect(() => {
    const cam = cameraRef.current;
    const ctrl = controlsRef.current;
    if (!cam || !ctrl) return;
    autoOrbitRef.current = cameraPreset === 'orbit';

    if (cameraPreset === 'ego3d') {
      cam.position.set(-14, 10.5, 13.5);
      ctrl.target.set(12, -1, 0);
    } else if (cameraPreset === 'bev') {
      cam.position.set(12, 46, 0.01);
      ctrl.target.set(12, -1.5, 0);
    }
    ctrl.update();
  }, [cameraPreset]);

  // Update Point Cloud Geometry & Colors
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

    const stride = 5; // [x, y, z, intensity, label]
    const baseCount = Math.floor(pointsBuffer.length / stride);

    // Also synthesize sparse surface points for live-inserted objects
    const extraPtsPerObj = 110;
    const totalCount = baseCount + extraBoxes.length * extraPtsPerObj;

    const positions = new Float32Array(totalCount * 3);
    const colors = new Float32Array(totalCount * 3);
    const c = new THREE.Color();

    for (let i = 0; i < baseCount; i++) {
      const x = pointsBuffer[i * stride];
      const y = pointsBuffer[i * stride + 1];
      const z = pointsBuffer[i * stride + 2];
      const intensity = pointsBuffer[i * stride + 3];
      const label = Math.round(pointsBuffer[i * stride + 4]);

      const [tx, ty, tz] = lidarToThree(x, y, z);
      positions[i * 3] = tx;
      positions[i * 3 + 1] = ty;
      positions[i * 3 + 2] = tz;

      if (colorMode === 'physics') {
        if (label === 3) {
          c.setHex(0xf43f5e); // Raindrop backscatter (neon rose)
        } else if (label === 4) {
          c.setHex(0xc084fc); // Tire spray (violet)
        } else if (label === 2) {
          c.setHex(0x34d399); // Inserted VN motorbike/pedestrian (emerald)
        } else if (label === 1) {
          // Ground asphalt scaled by intensity (wet road looks darker)
          const v = 0.14 + intensity * 0.38;
          c.setRGB(v * 0.75, v * 0.92, v * 1.25);
        } else {
          // Cars / buildings
          const v = 0.45 + intensity * 0.55;
          c.setRGB(v * 0.65, v * 0.95, v);
        }
      } else if (colorMode === 'intensity') {
        c.setHSL(0.62 - Math.min(1, intensity) * 0.55, 0.9, 0.52);
      } else {
        const hNorm = Math.max(0, Math.min(1, (z + 2.0) / 5.5));
        c.setHSL(0.66 - hNorm * 0.58, 0.88, 0.55);
      }

      colors[i * 3] = c.r;
      colors[i * 3 + 1] = c.g;
      colors[i * 3 + 2] = c.b;
    }

    // Live-inserted VN objects
    let offset = baseCount;
    extraBoxes.forEach((b) => {
      for (let k = 0; k < extraPtsPerObj; k++) {
        const lx = (Math.random() - 0.5) * b.dx;
        const ly = (Math.random() - 0.5) * b.dy;
        const lz = (Math.random() - 0.5) * b.dz;
        const cosY = Math.cos(b.yaw);
        const sinY = Math.sin(b.yaw);
        const gx = b.cx + lx * cosY - ly * sinY;
        const gy = b.cy + lx * sinY + ly * cosY;
        const gz = b.cz + lz;
        const [tx, ty, tz] = lidarToThree(gx, gy, gz);

        positions[offset * 3] = tx;
        positions[offset * 3 + 1] = ty;
        positions[offset * 3 + 2] = tz;
        c.setHex(b.class === 'motorbike' ? 0x10b981 : 0xfbbf24);
        colors[offset * 3] = c.r;
        colors[offset * 3 + 1] = c.g;
        colors[offset * 3 + 2] = c.b;
        offset++;
      }
    });

    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geom.setAttribute('color', new THREE.BufferAttribute(colors, 3));

    const mat = new THREE.PointsMaterial({
      size: pointSize,
      vertexColors: true,
      sizeAttenuation: true,
      transparent: true,
      opacity: 0.92,
    });

    group.add(new THREE.Points(geom, mat));
  }, [pointsBuffer, extraBoxes, colorMode, pointSize]);

  // Update 3D Bounding Boxes
  useEffect(() => {
    const group = boxesGroupRef.current;
    if (!group) return;

    while (group.children.length > 0) {
      const obj = group.children[0];
      group.remove(obj);
    }

    const addBoxMesh = (box: Box3D, mode: 'gt' | 'e0' | 'e5' | 'missed' | 'fp') => {
      const boxGeom = new THREE.BoxGeometry(box.dx, box.dz, box.dy);
      const edges = new THREE.EdgesGeometry(boxGeom);
      const color = getBoxColor(box, mode);
      const line = new THREE.LineSegments(
        edges,
        new THREE.LineBasicMaterial({ color })
      );
      const fill = new THREE.Mesh(
        boxGeom,
        new THREE.MeshBasicMaterial({
          color,
          transparent: true,
          opacity: mode === 'missed' ? 0.22 : mode === 'fp' ? 0.25 : 0.1,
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

    if (detectorView === 'gt') {
      allGT.forEach((b) => addBoxMesh(b, 'gt'));
    } else if (detectorView === 'e0') {
      predE0.forEach((b) => addBoxMesh(b, b.false_positive ? 'fp' : 'e0'));
    } else if (detectorView === 'e5') {
      [...predE5, ...extraBoxes].forEach((b) => addBoxMesh(b, 'e5'));
    } else {
      // Compare Mode: show E5 detections in Emerald/Cyan + highlight objects MISSED by E0 in Crimson Red!
      const e0Ids = new Set(predE0.filter((b) => !b.false_positive).map((b) => b.id));
      [...predE5, ...extraBoxes].forEach((b) => {
        const missedByE0 = !e0Ids.has(b.id) && b.source !== 'live_inserted';
        addBoxMesh(b, missedByE0 ? 'missed' : 'e5');
      });
      predE0
        .filter((b) => b.false_positive)
        .forEach((b) => addBoxMesh(b, 'fp'));
    }
  }, [gtBoxes, predE0, predE5, extraBoxes, detectorView]);

  return <div ref={containerRef} className="w-full h-full cursor-grab active:cursor-grabbing" />;
};
