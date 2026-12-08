import type { Box3D, PhysicsControls } from '../types';

// Deterministic hash in [0, 1) so sliders never flicker randomly
export function fastHash(i: number): number {
  const s = Math.sin(i * 12.9898 + 78.233) * 43758.5453;
  return s - Math.floor(s);
}

/**
 * Generates realistic LiDAR-like silhouette points (local coords) for inserted VN actors
 * so placed Motorbikes, Pedestrians, and Cars look like recognizable 3D point clusters.
 */
export function generateActorPoints(box: Box3D, seedOffset: number): Array<[number, number, number, number]> {
  const pts: Array<[number, number, number, number]> = [];
  const cosY = Math.cos(box.yaw);
  const sinY = Math.sin(box.yaw);

  const pushLocal = (lx: number, ly: number, lz: number, intensity: number) => {
    const wx = box.cx + lx * cosY - ly * sinY;
    const wy = box.cy + lx * sinY + ly * cosY;
    const wz = box.cz + lz;
    pts.push([wx, wy, wz, intensity]);
  };

  if (box.class === 'motorbike') {
    // Lower chassis & wheels (100 pts) + seated rider silhouette (70 pts)
    for (let k = 0; k < 100; k++) {
      const lx = (fastHash(seedOffset + k * 3) - 0.5) * box.dx;
      const ly = (fastHash(seedOffset + k * 3 + 1) - 0.5) * box.dy * 0.65;
      const lz = -box.dz * 0.5 + fastHash(seedOffset + k * 3 + 2) * (box.dz * 0.52);
      pushLocal(lx, ly, lz, 0.72);
    }
    for (let k = 0; k < 70; k++) {
      const lx = -0.15 + (fastHash(seedOffset + 500 + k * 3) - 0.5) * (box.dx * 0.42);
      const ly = (fastHash(seedOffset + 500 + k * 3 + 1) - 0.5) * (box.dy * 0.55);
      const lz = fastHash(seedOffset + 500 + k * 3 + 2) * (box.dz * 0.48);
      pushLocal(lx, ly, lz, 0.64);
    }
  } else if (box.class === 'pedestrian') {
    // Vertical human column (legs + torso + head)
    for (let k = 0; k < 110; k++) {
      const h = fastHash(seedOffset + k * 3 + 2);
      const radiusScale = h > 0.82 ? 0.38 : h > 0.45 ? 0.82 : 0.62;
      const lx = (fastHash(seedOffset + k * 3) - 0.5) * box.dx * radiusScale;
      const ly = (fastHash(seedOffset + k * 3 + 1) - 0.5) * box.dy * radiusScale;
      const lz = (h - 0.5) * box.dz;
      pushLocal(lx, ly, lz, 0.58);
    }
  } else {
    // Car / custom vehicle shell: emphasize outer surfaces like real LiDAR hits
    for (let k = 0; k < 240; k++) {
      const face = k % 5;
      const u = fastHash(seedOffset + k * 3) - 0.5;
      const v = fastHash(seedOffset + k * 3 + 1) - 0.5;
      let lx = u * box.dx;
      let ly = v * box.dy;
      let lz = (fastHash(seedOffset + k * 3 + 2) - 0.5) * box.dz;
      if (face === 0) ly = -box.dy * 0.5;
      else if (face === 1) ly = box.dy * 0.5;
      else if (face === 2) lx = -box.dx * 0.5;
      else if (face === 3) lx = box.dx * 0.5;
      else {
        lx = u * box.dx * 0.65;
        ly = v * box.dy * 0.85;
        lz = box.dz * 0.46;
      }
      pushLocal(lx, ly, lz, 0.78);
    }
  }

  return pts;
}

/**
 * Runs deterministic client-side physics (Beer-Lambert attenuation, wet-road specular drop,
 * tire spray, inserted VN actors, and spherical Z-buffer occlusion) and returns a 5-float
 * stride Float32Array [x, y, z, intensity, label] ready for WebGL rendering or .bin export.
 */
export function synthesizePointCloud(
  pointsBuffer: Float32Array,
  extraBoxes: Box3D[],
  physics: PhysicsControls,
): Float32Array {
  const stride = 5;
  const baseCount = Math.floor(pointsBuffer.length / stride);
  const { rainMmH, wetRoadLevel, enableSpray, enableOcclusion } = physics;
  const alpha = rainMmH > 1 ? 0.2 * 0.0085 * Math.pow(rainMmH, 0.63) : 0;
  const nRainNoise = rainMmH > 1 ? Math.floor(Math.min(1200, rainMmH * 14)) : 0;

  // Precompute angular shadow bounds for spherical Z-buffer occlusion behind inserted boxes
  const occluders =
    enableOcclusion && extraBoxes.length > 0
      ? extraBoxes.map((b) => {
          const dist = Math.hypot(b.cx, b.cy);
          const az = Math.atan2(b.cy, b.cx);
          const halfW = Math.hypot(b.dx, b.dy) * 0.42;
          const dAz = Math.atan2(halfW, Math.max(1.0, dist));
          const zMin = b.cz - b.dz * 0.5;
          const zMax = b.cz + b.dz * 0.5;
          return { dist, az, dAz, zMin, zMax };
        })
      : [];

  const out: number[] = [];

  for (let i = 0; i < baseCount; i++) {
    const x = pointsBuffer[i * stride];
    const y = pointsBuffer[i * stride + 1];
    const z = pointsBuffer[i * stride + 2];
    let intensity = pointsBuffer[i * stride + 3];
    const label = Math.round(pointsBuffer[i * stride + 4]);

    const dist = Math.hypot(x, y, z);

    // 1. Spherical Z-buffer occlusion behind newly placed objects
    if (occluders.length > 0) {
      const pAz = Math.atan2(y, x);
      let occluded = false;
      for (let j = 0; j < occluders.length; j++) {
        const o = occluders[j];
        if (dist <= o.dist + 0.4) continue;
        let diff = pAz - o.az;
        if (diff > Math.PI) diff -= Math.PI * 2;
        if (diff < -Math.PI) diff += Math.PI * 2;
        if (Math.abs(diff) <= o.dAz && z >= o.zMin - 0.15 && z <= o.zMax + 0.3) {
          occluded = true;
          break;
        }
      }
      if (occluded) continue;
    }

    // 2. Calibrated Beer-Lambert rain attenuation + Wet-road specular dropout
    const isGround = label === 1 || z < -1.45;
    if (alpha > 0 || (isGround && wetRoadLevel > 0.05)) {
      const trans = alpha > 0 ? Math.exp(-2.0 * alpha * dist) : 1.0;
      intensity *= trans;
      if (isGround && wetRoadLevel > 0.05) {
        intensity *= 1.0 - wetRoadLevel * 0.48;
      }
      const rainDrop = alpha > 0 ? (1 - trans) * 0.85 : 0;
      const wetDrop = isGround ? wetRoadLevel * 0.34 : 0;
      if (fastHash(i) < Math.min(0.92, rainDrop + wetDrop)) continue;
    }

    out.push(x, y, z, intensity, label);
  }

  // 3. Near-field LISA raindrop backscatter returns
  for (let r = 0; r < nRainNoise; r++) {
    const dist = 1.5 + fastHash(r + 9001) * 20.0;
    const az = (fastHash(r + 3001) - 0.5) * Math.PI * 2;
    const el = (fastHash(r + 5001) - 0.5) * 0.45;
    const rx = dist * Math.cos(el) * Math.cos(az);
    const ry = dist * Math.cos(el) * Math.sin(az);
    const rz = dist * Math.sin(el) + 0.2;
    out.push(rx, ry, rz, 0.22, 3);
  }

  // 4. Inserted VN actors + optional rear tire spray plumes
  extraBoxes.forEach((b, bIdx) => {
    const actorPts = generateActorPoints(b, (bIdx + 1) * 1000);
    for (let k = 0; k < actorPts.length; k++) {
      const [wx, wy, wz, inten] = actorPts[k];
      out.push(wx, wy, wz, inten, 2);
    }
    if (enableSpray && (rainMmH >= 10 || wetRoadLevel >= 0.4) && b.class !== 'pedestrian') {
      const cosY = Math.cos(b.yaw);
      const sinY = Math.sin(b.yaw);
      const nSpray = b.class === 'car' ? 55 : 28;
      for (let s = 0; s < nSpray; s++) {
        const back = -b.dx * 0.5 - fastHash(bIdx * 700 + s * 3) * 2.6;
        const side = (fastHash(bIdx * 700 + s * 3 + 1) - 0.5) * b.dy * 1.15;
        const h = -b.dz * 0.48 + fastHash(bIdx * 700 + s * 3 + 2) * 0.95;
        const wx = b.cx + back * cosY - side * sinY;
        const wy = b.cy + back * sinY + side * cosY;
        const wz = b.cz + h;
        out.push(wx, wy, wz, 0.25, 4);
      }
    }
  });

  return new Float32Array(out);
}
