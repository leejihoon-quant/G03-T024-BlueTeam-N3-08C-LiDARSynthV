import React, { useEffect, useRef } from 'react';
import * as THREE from 'three';
import type { SceneManifest } from '../types';

/**
 * The landing hero, one continuous loop:
 * 1. real footage of a rain-wet boulevard at dusk, pulling gently back from the road's vanishing point;
 * 2. a scan front sweeps across the frame and bursts every pixel into a depth-estimated point cloud;
 * 3. rain arrives, the points fly apart and land as the real Singapore rain LiDAR scan;
 * 4. the scan drives forward under a spinning beam for one orbit, then the loop starts again.
 */

export type HeroPhase = 'video' | 'cloud' | 'scan';

interface HeroSequenceProps {
  /** false holds the sequence (the pause control). */
  playing: boolean;
  /** Bump to replay from the start. */
  replayKey: number;
  onPhase?: (phase: HeroPhase) => void;
}

const VIDEO_SRC = '/landing/hero-boulevard.mp4';
const POSTER_SRC = '/landing/hero-boulevard-poster.jpg';
const DEPTH_SRC = '/landing/hero-boulevard-depth.png';
const SCENE_ID = 'sg_true_rain_1';

/** Seconds. */
const T = {
  zoomEnd: 5.6,
  sweep0: 6.2,
  sweep1: 8.2,
  pull0: 6.6,
  extrude0: 6.8,
  extrude1: 9.0,
  lidar0: 7.2,
  lidar1: 9.2,
  rain0: 8.6,
  rain1: 9.8,
  morph0: 10.0,
  morph1: 12.8,
  orbit: 24,
};
const LOOP_END = T.morph1 + 22;
const FADE = 0.9;

/** Where the shot starts, as a video frame position (y down): the road's vanishing area. */
const ANCHOR = { x: 0.5, y: 0.58 };
const ZOOM_MAX = 1.6;

const PLANE_W = 16;
const PLANE_H = 9;
const FOV = 32;
const SCAN_K = 0.13;
const SCAN_C = new THREE.Vector3(0, -1.2, -5);
const ORBIT_R = 14;
const ORBIT_H = 6.5;
const ORBIT_A0 = -0.5;

const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
const smooth = (a: number, b: number, t: number) => {
  const x = clamp01((t - a) / (b - a));
  return x * x * (3 - 2 * x);
};
const easeInOut = (x: number) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);
const easeInOutSine = (x: number) => -(Math.cos(Math.PI * x) - 1) / 2;

const HASH = /* glsl */ `
  float hash21(vec2 c) { return fract(sin(dot(c, vec2(127.1, 311.7))) * 43758.5453); }
  float frontProgress(vec2 uv, vec2 grid, float front) {
    float n = hash21(floor(uv * grid));
    float edge = uv.x * 0.86 + (n - 0.5) * 0.16 + (0.5 - uv.y) * 0.1;
    return smoothstep(edge - 0.02, edge + 0.12, front);
  }
`;

const PLANE_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }
`;

const PLANE_FRAG = /* glsl */ `
  uniform sampler2D uMap;
  uniform float uFront;
  uniform float uFade;
  uniform vec2 uGrid;
  varying vec2 vUv;
  ${HASH}
  void main() {
    if (frontProgress(vUv, uGrid, uFront) > 0.001) discard;
    gl_FragColor = vec4(texture2D(uMap, vUv).rgb * (1.0 - uFade), 1.0);
    #include <colorspace_fragment>
  }
`;

const POINT_VERT = /* glsl */ `
  uniform sampler2D uVideo;
  uniform sampler2D uDepth;
  uniform vec2 uGrid;
  uniform float uFront;
  uniform float uExtrude;
  uniform float uLidar;
  uniform float uMorph;
  uniform float uScale;
  uniform float uFlat;
  uniform float uSize;
  uniform float uMaxPx;
  uniform float uTime;
  uniform float uDrive;
  uniform float uSweep;
  uniform float uFade;
  uniform vec3 uCam0;
  attribute vec2 aUv;
  attribute float aRand;
  attribute float aRow;
  attribute vec3 aScan;
  attribute float aFound;
  attribute float aExtra;
  varying vec3 vCol;
  varying float vAlpha;
  varying float vRound;
  ${HASH}

  vec3 toLinear(vec3 c) { return pow(c, vec3(2.2)); }
  vec3 steel(float t) {
    vec3 lo = vec3(0.16, 0.25, 0.34);
    vec3 mid = vec3(0.50, 0.62, 0.70);
    vec3 hi = vec3(0.90, 0.96, 0.98);
    return toLinear(t < 0.5 ? mix(lo, mid, t * 2.0) : mix(mid, hi, (t - 0.5) * 2.0));
  }
  const vec3 ACCENT = vec3(0.0, 0.745, 1.0); /* #00e0ff, linear */

  void main() {
    vec3 base = vec3((aUv.x - 0.5) * ${PLANE_W.toFixed(1)}, (aUv.y - 0.5) * ${PLANE_H.toFixed(1)}, 0.0);
    float d = texture2D(uDepth, aUv).r;

    /* the scan front: each pixel bursts as it passes, then settles into depth */
    float lp = frontProgress(aUv, uGrid, uFront);
    float burst = sin(lp * 3.14159);
    float ex = max(uExtrude, lp * 0.4);
    float s = mix(1.0, 0.82 + 1.9 * pow(1.0 - d, 1.5), ex);
    vec3 lifted = uCam0 + (base - uCam0) * s;
    vec3 rnd = vec3(hash21(aUv * 91.7) - 0.5, hash21(aUv * 13.3) - 0.5, hash21(aUv * 57.1));
    lifted += rnd * burst * vec3(1.4, 1.4, 3.2);
    float alive = max(uLidar, lp * 0.5);
    lifted += vec3(sin(uTime * 1.7 + aRand * 40.0), cos(uTime * 1.3 + aRand * 23.0), sin(uTime * 1.1 + aRand * 7.0)) * 0.035 * alive;

    /* the real scan, driving: everything above the road flows past the sensor */
    vec3 sp = aScan;
    float ground = step(sp.z, -1.45);
    float drive = uDrive * mix(1.0, 0.45, aFound) * (1.0 - ground);
    sp.x = mod(sp.x - drive + 60.0, 120.0) - 60.0;
    float edgeFade = 1.0 - smoothstep(40.0, 58.0, abs(sp.x));
    vec3 target = vec3(-sp.y * ${SCAN_K.toFixed(3)}, sp.z * ${SCAN_K.toFixed(3)}, -sp.x * ${SCAN_K.toFixed(3)})
      + vec3(${SCAN_C.x.toFixed(2)}, ${SCAN_C.y.toFixed(2)}, ${SCAN_C.z.toFixed(2)});

    float m = clamp(uMorph * 1.7 - aRand * 0.7, 0.0, 1.0);
    m = m * m * (3.0 - 2.0 * m);
    vec3 p = mix(lifted, target, m);
    p.y += sin(m * 3.14159) * (0.6 + 1.6 * aRand);

    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    gl_Position = projectionMatrix * mv;

    vec3 vid = texture2D(uVideo, aUv).rgb;
    float lum = dot(pow(vid, vec3(1.0 / 2.2)), vec3(0.299, 0.587, 0.114));
    vec3 cloud = steel(0.15 + 0.85 * d) * (0.45 + 0.9 * lum);
    cloud = mix(cloud, ACCENT, smoothstep(0.62, 0.9, lum));
    vec3 col = mix(vid, cloud, max(uLidar, lp * 0.55));
    col = mix(col, ACCENT * 1.25, burst * 0.8);

    float h = clamp((aScan.z + 2.0) / 5.0, 0.0, 1.0);
    vec3 scan = mix(steel(h), ACCENT, aFound);
    float az = atan(aScan.y, aScan.x);
    float beam = exp(-mod(uSweep - az, 6.28318) * 2.4);
    scan = mix(scan, vec3(1.0), beam * 0.6 * (1.0 - aFound));
    col = mix(col, scan, m);
    vCol = col * (1.0 - uFade);

    float ring = 1.0 - step(0.5, mod(aRow, 3.0));
    float keep = ring * step(aRand, 0.32 + 0.68 * d);
    float vis = mix(1.0, keep, uLidar) * step(0.001, lp);
    vAlpha = mix(vis, (1.0 - aExtra) * step(0.05, edgeFade), m);
    vRound = max(uLidar, m);

    float size = mix(uFlat, uSize, max(uLidar, lp * 0.5));
    size = mix(size, uSize * (0.9 + aFound * 0.6) * (0.4 + 0.6 * edgeFade), m);
    float px = size * uScale / -mv.z;
    px = mix(px, min(px, uMaxPx), max(uLidar, m));
    gl_PointSize = max(1.0, px);
  }
`;

const POINT_FRAG = /* glsl */ `
  varying vec3 vCol;
  varying float vAlpha;
  varying float vRound;
  void main() {
    if (vAlpha < 0.5) discard;
    if (vRound > 0.5 && length(gl_PointCoord - 0.5) > 0.5) discard;
    gl_FragColor = vec4(vCol, 1.0);
    #include <colorspace_fragment>
  }
`;

const RAIN_VERT = /* glsl */ `
  uniform float uTime;
  uniform vec3 uBoxMin;
  uniform vec3 uBoxSize;
  attribute vec3 aSeed;
  attribute float aEnd;
  varying float vEnd;
  void main() {
    float speed = 9.0 + aSeed.y * 5.0;
    float y = uBoxMin.y + mod(aSeed.y * uBoxSize.y - uTime * speed, uBoxSize.y);
    vec3 p = vec3(uBoxMin.x + aSeed.x * uBoxSize.x, y, uBoxMin.z + aSeed.z * uBoxSize.z);
    p.y += aEnd * 0.32;
    p.x += aEnd * 0.05;
    vEnd = aEnd;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
  }
`;

const RAIN_FRAG = /* glsl */ `
  uniform float uRain;
  varying float vEnd;
  void main() {
    gl_FragColor = vec4(vec3(0.78, 0.86, 0.92), uRain * 0.42 * (0.35 + 0.65 * vEnd));
    #include <colorspace_fragment>
  }
`;

interface ScanData {
  raw: Float32Array; // sensor-frame xyz per point
  found: Float32Array; // 1 if inside a box E5_v2 detected
  count: number;
}

async function loadScan(): Promise<ScanData> {
  const meta: SceneManifest = await (await fetch(`/real_demo_assets/scenes/${SCENE_ID}.json`)).json();
  const data = new Float32Array(await (await fetch(`/real_demo_assets/scenes/${meta.binary_file}`)).arrayBuffer());
  type Box = { cx: number; cy: number; cz: number; dx: number; dy: number; dz: number; yaw: number };
  const boxes = (meta as unknown as { pred_e5?: Box[] }).pred_e5 ?? [];
  const n = Math.floor(data.length / 5);
  const raw = new Float32Array(n * 3);
  const found = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = data[i * 5];
    const y = data[i * 5 + 1];
    const z = data[i * 5 + 2];
    raw[i * 3] = x;
    raw[i * 3 + 1] = y;
    raw[i * 3 + 2] = z;
    for (const b of boxes) {
      const dx = x - b.cx;
      const dy = y - b.cy;
      const c = Math.cos(-b.yaw);
      const s = Math.sin(-b.yaw);
      if (
        Math.abs(dx * c - dy * s) <= b.dx / 2 &&
        Math.abs(dx * s + dy * c) <= b.dy / 2 &&
        Math.abs(z - b.cz) <= b.dz / 2
      ) {
        found[i] = 1;
        break;
      }
    }
  }
  return { raw, found, count: n };
}

export const HeroSequence: React.FC<HeroSequenceProps> = ({ playing, replayKey, onPhase }) => {
  const hostRef = useRef<HTMLDivElement>(null);
  const playingRef = useRef(playing);
  const replayRef = useRef<() => void>(() => {});
  const holdRef = useRef<() => void>(() => {});
  const onPhaseRef = useRef(onPhase);
  onPhaseRef.current = onPhase;

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    let disposed = false;

    const renderer = new THREE.WebGLRenderer({ antialias: false, alpha: true, powerPreference: 'high-performance' });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    renderer.setClearColor(0x000000, 0);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    Object.assign(renderer.domElement.style, { width: '100%', height: '100%', display: 'block' });
    host.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(FOV, 16 / 9, 0.05, 300);
    const halfTan = Math.tan(THREE.MathUtils.degToRad(FOV / 2));
    let fitD = PLANE_H / 2 / halfTan;

    const loader = new THREE.TextureLoader();
    const poster = loader.load(POSTER_SRC);
    poster.colorSpace = THREE.SRGBColorSpace;
    const depth = loader.load(DEPTH_SRC);
    depth.colorSpace = THREE.NoColorSpace;
    depth.minFilter = THREE.LinearFilter;

    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.preload = 'auto';
    video.src = VIDEO_SRC;
    const videoTex = new THREE.VideoTexture(video);
    videoTex.colorSpace = THREE.SRGBColorSpace;
    videoTex.minFilter = THREE.LinearFilter;
    videoTex.generateMipmaps = false;

    const narrow = host.clientWidth < 800;
    const GW = narrow ? 320 : 520;
    const GH = Math.round((GW * 9) / 16);
    const grid = new THREE.Vector2(GW, GH);

    // the footage plane, eaten by the scan front
    const planeMat = new THREE.ShaderMaterial({
      vertexShader: PLANE_VERT,
      fragmentShader: PLANE_FRAG,
      uniforms: { uMap: { value: poster }, uFront: { value: -1 }, uFade: { value: 0 }, uGrid: { value: grid } },
      depthWrite: false,
    });
    const plane = new THREE.Mesh(new THREE.PlaneGeometry(PLANE_W, PLANE_H), planeMat);
    scene.add(plane);

    // the point grid, in random order so a draw range is an even thinning
    const N = GW * GH;
    const order = Array.from({ length: N }, (_, i) => i);
    for (let i = N - 1; i > 0; i--) {
      const r = Math.floor(Math.random() * (i + 1));
      [order[i], order[r]] = [order[r], order[i]];
    }
    const aUv = new Float32Array(N * 2);
    const aRand = new Float32Array(N);
    const aRow = new Float32Array(N);
    const aScan = new Float32Array(N * 3);
    const aFound = new Float32Array(N);
    const aExtra = new Float32Array(N).fill(1);
    const pos = new Float32Array(N * 3);
    for (let k = 0; k < N; k++) {
      const cell = order[k];
      const i = cell % GW;
      const j = Math.floor(cell / GW);
      const u = (i + 0.5) / GW;
      const v = (j + 0.5) / GH;
      aUv[k * 2] = u;
      aUv[k * 2 + 1] = v;
      aRow[k] = j;
      aRand[k] = Math.random();
      pos[k * 3] = (u - 0.5) * PLANE_W;
      pos[k * 3 + 1] = (v - 0.5) * PLANE_H;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('aUv', new THREE.BufferAttribute(aUv, 2));
    geo.setAttribute('aRand', new THREE.BufferAttribute(aRand, 1));
    geo.setAttribute('aRow', new THREE.BufferAttribute(aRow, 1));
    const scanAttr = new THREE.BufferAttribute(aScan, 3);
    const foundAttr = new THREE.BufferAttribute(aFound, 1);
    const extraAttr = new THREE.BufferAttribute(aExtra, 1);
    geo.setAttribute('aScan', scanAttr);
    geo.setAttribute('aFound', foundAttr);
    geo.setAttribute('aExtra', extraAttr);

    const pointMat = new THREE.ShaderMaterial({
      vertexShader: POINT_VERT,
      fragmentShader: POINT_FRAG,
      uniforms: {
        uVideo: { value: poster },
        uDepth: { value: depth },
        uGrid: { value: grid },
        uFront: { value: -1 },
        uExtrude: { value: 0 },
        uLidar: { value: 0 },
        uMorph: { value: 0 },
        uScale: { value: 1 },
        uFlat: { value: (PLANE_W / GW) * 1.25 },
        uSize: { value: 0.05 },
        uMaxPx: { value: 4 },
        uTime: { value: 0 },
        uDrive: { value: 0 },
        uSweep: { value: 0 },
        uFade: { value: 0 },
        uCam0: { value: new THREE.Vector3(0, 0, fitD) },
      },
    });
    const points = new THREE.Points(geo, pointMat);
    points.frustumCulled = false;
    scene.add(points);

    video.addEventListener('playing', () => {
      planeMat.uniforms.uMap.value = videoTex;
      pointMat.uniforms.uVideo.value = videoTex;
    });

    // rain streaks
    const DROPS = narrow ? 900 : 1800;
    const seeds = new Float32Array(DROPS * 6);
    const ends = new Float32Array(DROPS * 2);
    for (let i = 0; i < DROPS; i++) {
      const s = [Math.random(), Math.random(), Math.random()];
      seeds.set(s, i * 6);
      seeds.set(s, i * 6 + 3);
      ends[i * 2 + 1] = 1;
    }
    const rainGeo = new THREE.BufferGeometry();
    rainGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(DROPS * 6), 3));
    rainGeo.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 3));
    rainGeo.setAttribute('aEnd', new THREE.BufferAttribute(ends, 1));
    const rainMat = new THREE.ShaderMaterial({
      vertexShader: RAIN_VERT,
      fragmentShader: RAIN_FRAG,
      transparent: true,
      depthWrite: false,
      uniforms: {
        uTime: { value: 0 },
        uRain: { value: 0 },
        uBoxMin: { value: new THREE.Vector3(-14, -4, -18) },
        uBoxSize: { value: new THREE.Vector3(28, 14, 26) },
      },
    });
    const rain = new THREE.LineSegments(rainGeo, rainMat);
    rain.frustumCulled = false;
    scene.add(rain);

    loadScan()
      .then((scan) => {
        if (disposed) return;
        const take = Math.min(N, scan.count);
        const stride = scan.count / take;
        for (let k = 0; k < N; k++) {
          const src = k < take ? Math.floor(k * stride) : Math.floor(Math.random() * scan.count);
          aScan[k * 3] = scan.raw[src * 3];
          aScan[k * 3 + 1] = scan.raw[src * 3 + 1];
          aScan[k * 3 + 2] = scan.raw[src * 3 + 2];
          aFound[k] = scan.found[src];
          aExtra[k] = k < take ? 0 : 1;
        }
        scanAttr.needsUpdate = true;
        foundAttr.needsUpdate = true;
        extraAttr.needsUpdate = true;
      })
      .catch((err) => console.error('Failed to load the hero LiDAR scan:', err));

    // camera
    const cam0 = new THREE.Vector3();
    const look = new THREE.Vector3();
    const tmpP = new THREE.Vector3();
    const tmpL = new THREE.Vector3();
    const orbitP = new THREE.Vector3();
    const pB = new THREE.Vector3();
    const lB = new THREE.Vector3(0.6, -0.6, -4);

    const placeCamera = (t: number) => {
      cam0.set(0, 0, fitD);
      if (t < T.pull0) {
        // zoom about the car: the anchor holds its place on screen, nothing pans
        const z = Math.pow(ZOOM_MAX, 1 - easeInOutSine(clamp01(t / T.zoomEnd)));
        const cx = ANCHOR.x + (0.5 - ANCHOR.x) / z;
        const cy = ANCHOR.y + (0.5 - ANCHOR.y) / z;
        const x = (cx - 0.5) * PLANE_W;
        const y = (0.5 - cy) * PLANE_H;
        camera.position.set(x, y, fitD / z);
        camera.lookAt(x, y, 0);
        camera.clearViewOffset();
        return;
      }
      pB.set(-5.5, 5.2, fitD * 1.25);
      const b = easeInOut(smooth(T.pull0, T.morph0, t));
      tmpP.copy(cam0).lerp(pB, b);
      tmpL.set(0, 0, 0).lerp(lB, b);
      const o = easeInOut(smooth(T.morph0, T.morph1, t));
      const a = ORBIT_A0 + Math.max(0, t - T.morph0) * ((Math.PI * 2) / T.orbit);
      orbitP.set(SCAN_C.x + Math.sin(a) * ORBIT_R, SCAN_C.y + ORBIT_H, SCAN_C.z + Math.cos(a) * ORBIT_R);
      camera.position.copy(tmpP).lerp(orbitP, o);
      look.copy(tmpL).lerp(SCAN_C, o);
      camera.lookAt(look);
      const w = host.clientWidth;
      const h = host.clientHeight;
      if (w > 900) camera.setViewOffset(w, h, -w * 0.16 * o, 0, w, h);
      else camera.clearViewOffset();
    };

    let lastPhase: HeroPhase | null = null;
    const setPhase = (p: HeroPhase) => {
      if (p !== lastPhase) {
        lastPhase = p;
        onPhaseRef.current?.(p);
      }
    };

    const apply = (t: number) => {
      const u = pointMat.uniforms;
      const front = -0.25 + 1.5 * smooth(T.sweep0, T.sweep1, t);
      const fade = smooth(LOOP_END - FADE, LOOP_END, t);
      planeMat.uniforms.uFront.value = front;
      planeMat.uniforms.uFade.value = fade;
      plane.visible = front < 1.3;
      u.uFront.value = front;
      u.uExtrude.value = easeInOut(smooth(T.extrude0, T.extrude1, t));
      u.uLidar.value = smooth(T.lidar0, T.lidar1, t);
      u.uMorph.value = smooth(T.morph0, T.morph1, t);
      u.uTime.value = t;
      u.uDrive.value = Math.max(0, t - T.morph1) * 6.5;
      u.uSweep.value = (t * Math.PI * 2) / 1.8;
      u.uFade.value = fade;
      u.uCam0.value.set(0, 0, fitD);
      rainMat.uniforms.uRain.value = smooth(T.rain0, T.rain1, t) * (1 - fade);
      rainMat.uniforms.uTime.value = t;
      placeCamera(t);
      setPhase(t < T.sweep0 + 0.6 ? 'video' : t < T.morph0 + 1.2 ? 'cloud' : 'scan');
    };

    const resize = () => {
      const w = Math.max(1, host.clientWidth);
      const h = Math.max(1, host.clientHeight);
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      fitD = w / h > PLANE_W / PLANE_H ? PLANE_W / 2 / (halfTan * (w / h)) : PLANE_H / 2 / halfTan;
      pointMat.uniforms.uScale.value = (h * renderer.getPixelRatio()) / (2 * halfTan);
      pointMat.uniforms.uMaxPx.value = 3.2 * renderer.getPixelRatio();
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(host);

    let t = 0;
    let visible = true;
    const syncVideo = () => {
      const should = playingRef.current && visible && t < T.morph1;
      if (should) {
        if (video.paused) video.play().catch(() => {});
      } else if (!video.paused) video.pause();
    };

    const io = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      syncVideo();
    });
    io.observe(host);

    const restart = () => {
      t = 0;
      planeMat.uniforms.uMap.value = poster;
      pointMat.uniforms.uVideo.value = poster;
      video.currentTime = 0;
      video.playbackRate = 0.45;
      syncVideo();
    };
    replayRef.current = restart;
    holdRef.current = syncVideo;

    // adaptive density: thin the cloud if the machine cannot hold ~38 fps
    let fpsT = 0;
    let fpsN = 0;
    let lod = 1;

    let last = performance.now();
    let raf = 0;
    const frame = (now: number) => {
      raf = requestAnimationFrame(frame);
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      if (!visible) return;
      if (playingRef.current) {
        t += dt;
        if (t < T.zoomEnd) video.playbackRate = 0.45 + 0.55 * smooth(0.35, 1, t / T.zoomEnd);
        else if (video.playbackRate !== 1) video.playbackRate = 1;
        if (t >= T.morph1 && !video.paused) video.pause();
        if (t >= LOOP_END) restart();
      }
      if (t > T.sweep0 && lod > 0.35) {
        fpsT += dt;
        fpsN += 1;
        if (fpsT > 1.5) {
          if (fpsN / fpsT < 38) {
            lod = Math.max(0.35, lod * 0.7);
            geo.setDrawRange(0, Math.floor(N * lod));
          }
          fpsT = 0;
          fpsN = 0;
        }
      }
      apply(t);
      renderer.render(scene, camera);
    };

    video.playbackRate = 0.45;
    syncVideo();
    raf = requestAnimationFrame(frame);

    return () => {
      disposed = true;
      cancelAnimationFrame(raf);
      ro.disconnect();
      io.disconnect();
      video.pause();
      video.removeAttribute('src');
      video.load();
      [geo, rainGeo, plane.geometry].forEach((g) => g.dispose());
      [pointMat, rainMat, planeMat].forEach((m) => m.dispose());
      [poster, depth, videoTex].forEach((tx) => tx.dispose());
      renderer.dispose();
      renderer.domElement.remove();
    };
  }, []);

  useEffect(() => {
    playingRef.current = playing;
    holdRef.current();
  }, [playing]);

  useEffect(() => {
    if (replayKey > 0) replayRef.current();
  }, [replayKey]);

  return <div ref={hostRef} style={{ position: 'absolute', inset: 0 }} />;
};
