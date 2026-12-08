// Export from a nuScenes v1.0-mini download (metadata + samples/LIDAR_TOP only):
//  1. a short LiDAR track for the Studio: N consecutive keyframes of one scene as .bin, the nuScenes ground
//     truth per frame as <frame>_cuboids.json (instance -> track_id), and sequence.json (timestamps + sensor
//     poses in a world frame anchored at the first frame, so Studio tracks interpolate in world coordinates);
//  2. real objects of the classes the bank lacks (bus, truck, bicycle, motorbike with rider) appended to the
//     Studio's object bank (public/object_bank), cut out of every mini keyframe with their exact pose and the
//     local ground height at scan time.
//
// usage: node nusc_export.mjs <nuscenes-root> <web_3d_mvp dir> [scene=scene-0796] [first=10] [count=20]
import fs from 'node:fs';
import path from 'node:path';

const [root, web, sceneName = 'scene-0796', firstArg = '10', countArg = '20'] = process.argv.slice(2);
if (!root || !web) {
  console.error('usage: node nusc_export.mjs <nuscenes-root> <web_3d_mvp dir> [scene] [first] [count]');
  process.exit(1);
}
const meta = (n) => JSON.parse(fs.readFileSync(path.join(root, 'v1.0-mini', `${n}.json`), 'utf8'));
const byToken = (arr) => new Map(arr.map((x) => [x.token, x]));

const scenes = meta('scene');
const samples = byToken(meta('sample'));
const sampleData = meta('sample_data');
const egoPoses = byToken(meta('ego_pose'));
const calib = byToken(meta('calibrated_sensor'));
const sensors = byToken(meta('sensor'));
const anns = meta('sample_annotation');
const instances = byToken(meta('instance'));
const cats = byToken(meta('category'));
const attrs = byToken(meta('attribute'));

// ── quaternion / rotation helpers (w, x, y, z) ──
const qmat = ([w, x, y, z]) => [
  [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
  [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
  [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)],
];
const mul = (A, B) => A.map((r) => [0, 1, 2].map((j) => r[0] * B[0][j] + r[1] * B[1][j] + r[2] * B[2][j]));
const tr = (A) => [0, 1, 2].map((i) => [0, 1, 2].map((j) => A[j][i]));
const mv = (A, v) => A.map((r) => r[0] * v[0] + r[1] * v[1] + r[2] * v[2]);
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));

/** LIDAR_TOP pose in the global frame for one sample: R (3x3) and t. */
function lidarPose(sampleToken) {
  const sd = sampleData.find(
    (d) => d.sample_token === sampleToken && d.is_key_frame && sensors.get(calib.get(d.calibrated_sensor_token).sensor_token).channel === 'LIDAR_TOP',
  );
  const cs = calib.get(sd.calibrated_sensor_token);
  const ep = egoPoses.get(sd.ego_pose_token);
  const Re = qmat(ep.rotation);
  const Rc = qmat(cs.rotation);
  const R = mul(Re, Rc);
  const t = mv(Re, cs.translation).map((v, i) => v + ep.translation[i]);
  return { sd, R, t, timestamp: sd.timestamp / 1e6 };
}

function classOf(ann) {
  const c = cats.get(instances.get(ann.instance_token).category_token).name;
  const at = ann.attribute_tokens.map((a) => attrs.get(a).name);
  if (c === 'vehicle.car') return 'car';
  if (c === 'vehicle.truck') return 'truck';
  if (c.startsWith('vehicle.bus')) return 'bus';
  if (c === 'vehicle.motorcycle') return at.includes('cycle.with_rider') ? 'motorbike' : 'motorbike_parked';
  if (c === 'vehicle.bicycle') return at.includes('cycle.with_rider') ? 'bicycle' : 'bicycle_parked';
  if (c.startsWith('human.pedestrian') && c !== 'human.pedestrian.personal_mobility' && c !== 'human.pedestrian.stroller' && c !== 'human.pedestrian.wheelchair')
    return 'pedestrian';
  return null;
}

/** Annotation box in the LiDAR frame of a sample. */
function boxInLidar(ann, pose) {
  const Rt = tr(pose.R);
  const c = mv(Rt, ann.translation.map((v, i) => v - pose.t[i]));
  const Rb = mul(Rt, qmat(ann.rotation));
  const [w, l, h] = ann.size;
  return { cx: c[0], cy: c[1], cz: c[2], dx: l, dy: w, dz: h, yaw: Math.atan2(Rb[1][0], Rb[0][0]) };
}

const readCloud = (sd) => {
  const b = fs.readFileSync(path.join(root, sd.filename));
  return new Float32Array(b.buffer, b.byteOffset, b.length / 4);
};
const r3 = (v) => Number(v.toFixed(3));

// ───────────────────────── 1. the track ─────────────────────────
const scene = scenes.find((s) => s.name === sceneName);
if (!scene) throw new Error(`no ${sceneName}`);
const order = [];
for (let tok = scene.first_sample_token; tok; tok = samples.get(tok).next) order.push(tok);
const first = Number(firstArg);
const count = Math.min(Number(countArg), order.length - first);
const picked = order.slice(first, first + count);
const outDir = path.join(web, 'public', 'sample_track', sceneName);
fs.mkdirSync(outDir, { recursive: true });
const pose0 = lidarPose(picked[0]);
const seq = { lidarsynthv_sequence: 1, source: `nuScenes v1.0-mini ${sceneName} keyframes ${first}..${first + count - 1} (2 Hz)`, frames: [] };
const yaw0 = Math.atan2(pose0.R[1][0], pose0.R[0][0]);
picked.forEach((tok, i) => {
  const pose = lidarPose(tok);
  const name = `${sceneName}_${String(i).padStart(2, '0')}`;
  fs.copyFileSync(path.join(root, pose.sd.filename), path.join(outDir, `${name}.bin`));
  // sensor pose relative to the first frame's sensor (world frame = first frame, z up)
  const R0t = tr(pose0.R);
  const p = mv(R0t, pose.t.map((v, k) => v - pose0.t[k]));
  const yaw = wrap(Math.atan2(pose.R[1][0], pose.R[0][0]) - yaw0);
  seq.frames.push({ name, timestamp: r3(pose.timestamp - pose0.timestamp), pose: { x: r3(p[0]), y: r3(p[1]), z: r3(p[2]), yaw: Number(yaw.toFixed(5)) } });
  const objects = anns
    .filter((a) => a.sample_token === tok && a.num_lidar_pts > 0)
    .map((a) => {
      const cls = classOf(a);
      if (!cls) return null;
      const b = boxInLidar(a, pose);
      const tid = `nusc_${a.instance_token.slice(0, 6)}`;
      return {
        id: tid,
        label: cls.replace('_parked', ''),
        position: { x: r3(b.cx), y: r3(b.cy), z: r3(b.cz) },
        dimensions: { length: r3(b.dx), width: r3(b.dy), height: r3(b.dz) },
        yaw: Number(b.yaw.toFixed(4)),
        track_id: tid,
        keyframe: true,
        source: 'gt',
      };
    })
    .filter(Boolean);
  fs.writeFileSync(
    path.join(outDir, `${name}_cuboids.json`),
    JSON.stringify({ format: 'LiDARSynthV-cuboid-v1', scene_id: name, sample_token: tok, forward_axis: 'y', objects }, null, 1),
  );
});
fs.writeFileSync(path.join(outDir, 'sequence.json'), JSON.stringify(seq, null, 1));
console.log(`track: ${count} frames of ${sceneName} -> ${outDir}`);

// ───────────────────────── 2. bank additions ─────────────────────────
const MIN_PTS = { bus: 40, truck: 40, bicycle: 15, motorbike: 15 };
const bankDir = path.join(web, 'public', 'object_bank');
const bank = JSON.parse(fs.readFileSync(path.join(bankDir, 'bank.json'), 'utf8'));
const bin = fs.readFileSync(path.join(bankDir, 'bank.bin'));
// drop a previous run of this script, keep the original NB1 bank
const keep = bank.objects.filter((o) => !String(o.id).startsWith('mini:'));
const keepFloats = keep.reduce((n, o) => Math.max(n, (o.offset + o.count) * 4), 0);
const chunks = [new Float32Array(bin.buffer, bin.byteOffset, keepFloats)];
let offset = keepFloats / 4;
const added = {};
for (const [tok] of samples) {
  const pose = lidarPose(tok);
  let pts = null;
  for (const a of anns) {
    if (a.sample_token !== tok) continue;
    const cls = classOf(a);
    if (!cls || !(cls in MIN_PTS) || a.num_lidar_pts < MIN_PTS[cls]) continue;
    const b = boxInLidar(a, pose);
    const rng = Math.hypot(b.cx, b.cy);
    if (rng < 3 || rng > 50) continue;
    pts ??= readCloud(pose.sd);
    const c = Math.cos(-b.yaw);
    const s = Math.sin(-b.yaw);
    const inside = [];
    const ground = [];
    for (let i = 0; i < pts.length; i += 5) {
      const rx = pts[i] - b.cx;
      const ry = pts[i + 1] - b.cy;
      const rz = pts[i + 2] - b.cz;
      const lx = rx * c - ry * s;
      const ly = rx * s + ry * c;
      const inBox = Math.abs(lx) <= b.dx / 2 && Math.abs(ly) <= b.dy / 2 && Math.abs(rz) <= b.dz / 2;
      if (inBox) inside.push(lx, ly, rz, Math.min(1, pts[i + 3] / 255));
      else if (Math.abs(lx) <= b.dx / 2 + 1.5 && Math.abs(ly) <= b.dy / 2 + 1.5 && rz < -b.dz / 2 + 0.4) ground.push(pts[i + 2]);
    }
    const n = inside.length / 4;
    if (n < MIN_PTS[cls]) continue;
    ground.sort((p, q) => p - q);
    const gz = ground.length >= 5 ? ground[Math.floor(ground.length * 0.3)] : b.cz - b.dz / 2;
    chunks.push(new Float32Array(inside));
    keep.push({
      id: `mini:${a.token.slice(0, 8)}`,
      class: cls,
      dx: r3(b.dx),
      dy: r3(b.dy),
      dz: r3(b.dz),
      orig_range: Number(rng.toFixed(2)),
      view_rel: Number(wrap(b.yaw - Math.atan2(b.cy, b.cx)).toFixed(4)),
      cz0: r3(b.cz),
      ground_z: r3(gz),
      exact_pose: true,
      num_points: n,
      source_scene: `nuScenes v1.0-mini ${scenes.find((sc) => sc.token === samples.get(tok).scene_token).name}`,
      source_rain_mm_h: 0,
      offset,
      count: n,
    });
    offset += n;
    added[cls] = (added[cls] ?? 0) + 1;
  }
}

// ───────────────────────── 3. Vietnamese composites ─────────────────────────
// No dataset scans a Vietnamese cargo motorbike or a "ba gác" (motor tricycle with a cargo bed). They are built
// from a real scan of a motorbike with its rider plus a cargo volume ray-cast with the same HDL-32E beams from
// the same sensor position, z-buffered against each other. Marked `composite: true` in the bank.
const EL = Array.from({ length: 32 }, (_, i) => (-30.67 + i * 1.333) * (Math.PI / 180));
const AZS = (0.2 * Math.PI) / 180; // the bank scans' native azimuth spacing
function slab(o, d, lo, hi) {
  let t0 = 0;
  let t1 = Infinity;
  for (let k = 0; k < 3; k++) {
    if (Math.abs(d[k]) < 1e-9) {
      if (o[k] < lo[k] || o[k] > hi[k]) return null;
      continue;
    }
    let a = (lo[k] - o[k]) / d[k];
    let b = (hi[k] - o[k]) / d[k];
    if (a > b) [a, b] = [b, a];
    t0 = Math.max(t0, a);
    t1 = Math.min(t1, b);
    if (t0 > t1) return null;
  }
  return t0;
}
/** Composite one variant from a base motorbike (box-frame points), cargo boxes given in the base box frame. */
function composite(base, basePts, cargo, keepBase, newDims) {
  // scan geometry of the base: object centre at (r0, 0, cz0), heading view_rel (azimuth 0)
  const r0 = base.orig_range;
  const yaw = base.view_rel;
  const cz = base.cz0 ?? -1.84 + base.dz / 2;
  const c = Math.cos(yaw);
  const s = Math.sin(yaw);
  // sensor position in the base box frame
  const so = [-(r0 * c), r0 * s, -cz];
  const toBox = (dx, dy, dz) => [dx * c + dy * s, -dx * s + dy * c, dz];
  const hits = new Map(); // ray key -> [t, x, y, z, i]
  const key = (az, k) => `${Math.round(az / AZS)}:${k}`;
  // cargo: cast every laser over the cargo's azimuth span
  for (const cb of cargo) {
    let aLo = Infinity;
    let aHi = -Infinity;
    for (const x of [cb.lo[0], cb.hi[0]])
      for (const y of [cb.lo[1], cb.hi[1]]) {
        const wx = r0 + x * c - y * s;
        const wy = x * s + y * c;
        const a = Math.atan2(wy, wx);
        aLo = Math.min(aLo, a);
        aHi = Math.max(aHi, a);
      }
    for (let a = Math.floor(aLo / AZS) * AZS; a <= aHi; a += AZS)
      EL.forEach((e, k) => {
        const dw = [Math.cos(e) * Math.cos(a), Math.cos(e) * Math.sin(a), Math.sin(e)];
        const d = toBox(dw[0], dw[1], dw[2]);
        const t = slab(so, d, cb.lo, cb.hi);
        if (t === null) return;
        const kk = key(a, k);
        const cur = hits.get(kk);
        if (!cur || t < cur[0]) hits.set(kk, [t, so[0] + d[0] * t, so[1] + d[1] * t, so[2] + d[2] * t, cb.intensity]);
      });
  }
  const out = [];
  // base returns survive unless a cargo surface is in front of them on the same laser
  for (let i = 0; i < basePts.length; i += 4) {
    const [x, y, z, it] = [basePts[i], basePts[i + 1], basePts[i + 2], basePts[i + 3]];
    if (!keepBase(x, y, z)) continue;
    const wx = r0 + x * c - y * s;
    const wy = x * s + y * c;
    const wz = z + cz;
    const dist = Math.hypot(wx, wy, wz);
    const e = Math.asin(wz / dist);
    const k = Math.round((e * 180) / Math.PI / 1.333 + 30.67 / 1.333);
    const h = hits.get(key(Math.atan2(wy, wx), k));
    if (h && h[0] < dist - 0.15) continue;
    if (h && h[0] >= dist - 0.15) hits.delete(key(Math.atan2(wy, wx), k));
    out.push(x, y, z, it);
  }
  hits.forEach(([, x, y, z, it]) => out.push(x, y, z, it));
  // re-centre into the new box (newDims gives its centre offset in the base frame)
  const [ox, oz] = [newDims.ox, newDims.oz];
  for (let i = 0; i < out.length; i += 4) {
    out[i] -= ox;
    out[i + 2] -= oz;
  }
  return { pts: out, cz0: cz + oz, ox };
}
const allBin = (() => {
  const total = chunks.reduce((n, ch) => n + ch.length, 0);
  const a = new Float32Array(total);
  let p = 0;
  for (const ch of chunks) {
    a.set(ch, p);
    p += ch.length;
  }
  return a;
})();
const bases = keep.filter((x) => x.class === 'motorbike' && String(x.id).startsWith('mini:') && x.num_points >= 40);
for (const b of bases) {
  const bp = allBin.subarray(b.offset * 4, (b.offset + b.count) * 4);
  const L = b.dx;
  const W = b.dy;
  const bottom = -b.dz / 2;
  // a) cargo motorbike: a load strapped behind the rider, wider than the bike, from the seat up
  const cargoL = 0.75;
  const cargoW = Math.max(W + 0.35, 1.0);
  const cmDz = Math.max(b.dz, 1.55 + 0.1);
  const cm = composite(
    b,
    bp,
    [{ lo: [-L / 2 - 0.25, -cargoW / 2, bottom + 0.55], hi: [-L / 2 - 0.25 + cargoL, cargoW / 2, bottom + 1.55], intensity: 0.35 }],
    () => true,
    { ox: -0.125, oz: (cmDz - b.dz) / 2 },
  );
  // b) ba gác: the bike's front half pulling a cargo bed (1.9 m × 1.35 m, walls to 0.95 m, a load on it)
  const bedL = 1.9;
  const bedW = 1.35;
  const bedFront = 0.1;
  const bedBack = bedFront - bedL;
  const bed = [
    { lo: [bedBack, -bedW / 2, bottom + 0.4], hi: [bedFront, bedW / 2, bottom + 0.55], intensity: 0.3 }, // floor
    { lo: [bedBack, -bedW / 2, bottom + 0.55], hi: [bedBack + 0.04, bedW / 2, bottom + 0.95], intensity: 0.28 }, // tailgate
    { lo: [bedBack, -bedW / 2, bottom + 0.55], hi: [bedFront, -bedW / 2 + 0.04, bottom + 0.95], intensity: 0.28 }, // side
    { lo: [bedBack, bedW / 2 - 0.04, bottom + 0.55], hi: [bedFront, bedW / 2, bottom + 0.95], intensity: 0.28 }, // side
    { lo: [bedBack + 0.2, -bedW / 2 + 0.1, bottom + 0.55], hi: [bedFront - 0.5, bedW / 2 - 0.1, bottom + 1.3], intensity: 0.4 }, // load
    { lo: [bedBack + 0.3, -bedW / 2, bottom], hi: [bedBack + 0.75, -bedW / 2 + 0.12, bottom + 0.55], intensity: 0.15 }, // wheel
    { lo: [bedBack + 0.3, bedW / 2 - 0.12, bottom], hi: [bedBack + 0.75, bedW / 2, bottom + 0.55], intensity: 0.15 }, // wheel
  ];
  const front = L / 2;
  const back = bedBack;
  const bg = composite(b, bp, bed, (x) => x > -0.1, { ox: (front + back) / 2, oz: 0 });
  for (const [cls, res, dx, dy, dz] of [
    ['cargo_motorbike', cm, L + 0.25, cargoW, cmDz],
    ['cargo_tricycle', bg, front - back, bedW, b.dz],
  ]) {
    const n = res.pts.length / 4;
    chunks.push(new Float32Array(res.pts));
    keep.push({
      id: `mini:${cls === 'cargo_motorbike' ? 'cm' : 'bg'}${b.id.slice(5)}`,
      class: cls,
      dx: r3(dx),
      dy: r3(dy),
      dz: r3(dz),
      orig_range: b.orig_range,
      view_rel: b.view_rel,
      cz0: r3(res.cz0),
      ground_z: b.ground_z,
      exact_pose: true,
      composite: true,
      num_points: n,
      source_scene: `${b.source_scene} (composite: real motorbike + ray-cast ${cls === 'cargo_motorbike' ? 'cargo' : 'cargo bed'})`,
      source_rain_mm_h: 0,
      offset,
      count: n,
    });
    offset += n;
    added[cls] = (added[cls] ?? 0) + 1;
  }
}
const all = new Float32Array(offset * 4);
let o = 0;
for (const ch of chunks) {
  all.set(ch, o);
  o += ch.length;
}
fs.writeFileSync(path.join(bankDir, 'bank.bin'), Buffer.from(all.buffer));
bank.objects = keep;
bank.source = `${String(bank.source).replace(/ \+ nuScenes v1\.0-mini.*$/, '')} + nuScenes v1.0-mini (bus, truck, bicycle, motorbike with rider; VN cargo motorbike / ba gác composites)`;
fs.writeFileSync(path.join(bankDir, 'bank.json'), JSON.stringify(bank, null, 1));
console.log('bank additions:', added, 'total objects', keep.length);
