"""
Studio simulator v2: the Python port of the web Studio's insertion + weather algorithm
(web_3d_mvp/src/lib/{objectBank,lidarSim,weather,geometry}.ts), for batch data generation in Colab.

What differs from the v1 training augmentation (physics_engine.py):
  * Insertion keeps the view angle the object was scanned at (it is rotated about the sensor, not slid
    sideways), so the sensor always sees the side it really scanned; heading is matched by choosing the
    bank scan whose view angle fits the traffic direction (optionally mirrored).
  * A scan is only ever moved *outward* (never closer than it was scanned, up to 2x its range), and its
    returns are re-sampled onto the HDL-32E beam pattern at the new range: far objects get sparser the way
    a real far object is, instead of keeping their near-range density.
  * The object stands on the local ground as it stood in its scan (cz0 - ground_z above the road).
  * Placement is rejected on BEV overlap, on scene returns already standing in the footprint, and where no
    road is visible.
  * Occlusion both ways on the real beam grid: inserted objects hide the scene behind them, and real
    objects (GT boxes) and scene returns hide inserted points behind them.
  * Rain: two-way Beer-Lambert extinction with drop-out, wet-road specular drop-out growing with grazing
    angle, near-field backscatter, and tyre spray ray-marched along the real lasers behind every vehicle,
    hidden where a nearer surface sits on the same laser.

Point labels: 0 scene, 1 ground, 2 inserted, 3 backscatter, 4 spray.
"""
from __future__ import annotations

import math
from dataclasses import dataclass
from pathlib import Path
from typing import Dict, List, Optional, Tuple

import numpy as np

# HDL-32E (nuScenes LIDAR_TOP)
EL0_DEG = -30.67
EL_STEP_DEG = 1.333
RINGS = 32
AZ_STEP_DEG = 0.33
AZ_STEP = math.radians(AZ_STEP_DEG)
AZ_BINS = int(math.ceil(360 / AZ_STEP_DEG))
BEAM_CELLS = RINGS * AZ_BINS

RANGE_TOL = 1.0
GROUND_TOL = 0.25
OCC_EPS = 0.3
ELLIPSOID = {"pedestrian", "motorbike", "bicycle"}


def wrap(a):
    return (np.asarray(a) + np.pi) % (2 * np.pi) - np.pi


def beam_cell(x, y, z):
    """Range-image cell (ring * AZ_BINS + azimuth bin), -1 outside the lasers."""
    dh = np.hypot(x, y)
    e = np.degrees(np.arctan2(z, dh))
    k = np.rint((e - EL0_DEG) / EL_STEP_DEG).astype(np.int64)
    u = (np.floor((np.arctan2(y, x) + np.pi) / AZ_STEP).astype(np.int64)) % AZ_BINS
    cell = k * AZ_BINS + u
    return np.where((k >= 0) & (k < RINGS), cell, -1)


def ego_mask(p: np.ndarray) -> np.ndarray:
    """Returns from the ego vehicle itself (nuScenes LIDAR_TOP frame: y forward)."""
    x, y, z = p[:, 0], p[:, 1], p[:, 2]
    return (x * x + y * y + z * z < 1.0) | ((np.abs(x) <= 1.15) & (y >= -2.2) & (y <= 3.1) & (z < 0.3))


# ---------------------------------------------------------------- ground
class Ground:
    """2 m grid, 10th percentile of each cell's heights; empty cells take the scene's low fallback."""

    def __init__(self, pts: np.ndarray, cell: float = 2.0, extent: float = 80.0):
        keep = ~ego_mask(pts)
        p = pts[keep]
        near = p[(np.abs(p[:, 0]) < 30) & (np.abs(p[:, 1]) < 30), 2]
        self.fallback = float(np.quantile(near, 0.15)) if len(near) else -1.8
        self.cell, self.extent = cell, extent
        self.n = int(math.ceil(2 * extent / cell))
        ix = np.floor((p[:, 0] + extent) / cell).astype(np.int64)
        iy = np.floor((p[:, 1] + extent) / cell).astype(np.int64)
        ok = (ix >= 0) & (iy >= 0) & (ix < self.n) & (iy < self.n)
        key = iy[ok] * self.n + ix[ok]
        z = p[ok, 2]
        h = np.full(self.n * self.n, np.nan, dtype=np.float32)
        if len(key):
            order = np.lexsort((z, key))
            ks, zs = key[order], z[order]
            uk, start, cnt = np.unique(ks, return_index=True, return_counts=True)
            sel = cnt >= 3
            idx = start[sel] + np.floor(cnt[sel] * 0.1).astype(np.int64)
            h[uk[sel]] = zs[idx]
        # a cell much higher than the fallback is a roof or a car body, not road
        h[h > self.fallback + 1.2] = np.nan
        self.h = h

    def at(self, x, y):
        x = np.asarray(x, dtype=np.float64)
        y = np.asarray(y, dtype=np.float64)
        ix = np.clip(np.floor((x + self.extent) / self.cell).astype(np.int64), 0, self.n - 1)
        iy = np.clip(np.floor((y + self.extent) / self.cell).astype(np.int64), 0, self.n - 1)
        v = self.h[iy * self.n + ix]
        return np.where(np.isnan(v), self.fallback, v)


# ---------------------------------------------------------------- boxes
def box_contains(b: Dict, p: np.ndarray, margin: float = 0.0) -> np.ndarray:
    c, s = math.cos(b["yaw"]), math.sin(b["yaw"])
    dx, dy = p[:, 0] - b["cx"], p[:, 1] - b["cy"]
    lx, ly = dx * c + dy * s, -dx * s + dy * c
    return (
        (np.abs(lx) <= b["dx"] / 2 + margin)
        & (np.abs(ly) <= b["dy"] / 2 + margin)
        & (np.abs(p[:, 2] - b["cz"]) <= b["dz"] / 2 + margin)
    )


def bev_corners(b: Dict) -> np.ndarray:
    c, s = math.cos(b["yaw"]), math.sin(b["yaw"])
    hx, hy = b["dx"] / 2, b["dy"] / 2
    loc = np.array([[hx, hy], [hx, -hy], [-hx, -hy], [-hx, hy]])
    return np.stack([b["cx"] + loc[:, 0] * c - loc[:, 1] * s, b["cy"] + loc[:, 0] * s + loc[:, 1] * c], 1)


def bev_overlap(a: Dict, b: Dict, margin: float = 0.3) -> bool:
    """Separating-axis test of the two footprints, each grown by `margin`."""
    ga = dict(a, dx=a["dx"] + 2 * margin, dy=a["dy"] + 2 * margin)
    pa, pb = bev_corners(ga), bev_corners(b)
    for poly in (pa, pb):
        for i in range(4):
            e = poly[(i + 1) % 4] - poly[i]
            nrm = np.array([-e[1], e[0]])
            ra, rb = pa @ nrm, pb @ nrm
            if ra.max() < rb.min() or rb.max() < ra.min():
                return False
    return True


def segment_hits_box(b: Dict, p: np.ndarray, shrink: float = 0.9, clearance: float = 0.25) -> np.ndarray:
    """True where the laser from the sensor to p passes through the box's core first (t < 0.985).
    The core is shrunk and its bottom `clearance` left open, so the road under a car is still seen."""
    dz = max(0.1, b["dz"] - clearance)
    hx, hy, hz = b["dx"] * shrink / 2, b["dy"] * shrink / 2, dz * shrink / 2
    cz = b["cz"] + (b["dz"] - dz) / 2
    c, s = math.cos(b["yaw"]), math.sin(b["yaw"])
    ox, oy, oz = -b["cx"] * c - b["cy"] * s, b["cx"] * s - b["cy"] * c, -cz  # sensor in box frame
    ddx = p[:, 0] * c + p[:, 1] * s
    ddy = -p[:, 0] * s + p[:, 1] * c
    ddz = p[:, 2]
    if b["class"] in ELLIPSOID:
        ax, ay, az = ox / hx, oy / hy, oz / hz
        bx, by, bz = ddx / hx, ddy / hy, ddz / hz
        A = bx * bx + by * by + bz * bz
        B = 2 * (ax * bx + ay * by + az * bz)
        C = ax * ax + ay * ay + az * az - 1
        disc = B * B - 4 * A * C
        t = np.where(disc >= 0, (-B - np.sqrt(np.maximum(disc, 0))) / (2 * A + 1e-12), np.inf)
        return (t > 0) & (t < 0.985)
    with np.errstate(divide="ignore", invalid="ignore"):
        t0 = np.full(len(p), -np.inf)
        t1 = np.full(len(p), np.inf)
        for o, d, h in ((ox, ddx, hx), (oy, ddy, hy), (oz, ddz, hz)):
            ta = (-h - o) / d
            tb = (h - o) / d
            lo, hi = np.minimum(ta, tb), np.maximum(ta, tb)
            par = np.abs(d) < 1e-12
            inside = abs(o) <= h
            lo = np.where(par, -np.inf if inside else np.inf, lo)
            hi = np.where(par, np.inf if inside else -np.inf, hi)
            t0, t1 = np.maximum(t0, lo), np.minimum(t1, hi)
    return (t1 >= t0) & (t0 > 0) & (t0 < 0.985)


def occluded_by(boxes: List[Dict], p: np.ndarray, skip: Optional[int] = None) -> np.ndarray:
    out = np.zeros(len(p), dtype=bool)
    if not len(p):
        return out
    r = np.hypot(p[:, 0], p[:, 1])
    az = np.arctan2(p[:, 1], p[:, 0])
    for i, b in enumerate(boxes):
        if i == skip:
            continue
        cor = bev_corners(b)
        mid = math.atan2(b["cy"], b["cx"])
        half = float(np.abs(wrap(np.arctan2(cor[:, 1], cor[:, 0]) - mid)).max()) + 0.01
        near = max(0.0, math.hypot(b["cx"], b["cy"]) - math.hypot(b["dx"], b["dy"]) / 2)
        cand = (~out) & (r >= near) & (np.abs(wrap(az - mid)) <= half)
        if cand.any():
            idx = np.flatnonzero(cand)
            out[idx] |= segment_hits_box(b, p[idx])
    return out


# ---------------------------------------------------------------- beams
def resample_to_beams(p: np.ndarray, scale: float) -> np.ndarray:
    """Keep the returns a sensor would still get from this object at 1/scale times its scan range:
    rings within half a ring step * scale of a laser, and an evenly spread fraction `scale` along each ring."""
    if not len(p):
        return p
    sc = float(min(1.0, max(0.0, scale)))
    e = np.degrees(np.arctan2(p[:, 2], np.hypot(p[:, 0], p[:, 1])))
    k = np.rint((e - EL0_DEG) / EL_STEP_DEG).astype(np.int64)
    ok = (k >= 0) & (k < RINGS) & (np.abs(e - (EL0_DEG + k * EL_STEP_DEG)) <= EL_STEP_DEG / 2 * sc + 1e-9)
    idx = np.flatnonzero(ok)
    if not len(idx):
        return p[:0]
    az = np.arctan2(p[idx, 1], p[idx, 0])
    order = np.lexsort((az, k[idx]))
    idx, kk = idx[order], k[idx][order]
    # position within its ring
    first = np.r_[True, kk[1:] != kk[:-1]]
    grp_start = np.maximum.accumulate(np.where(first, np.arange(len(kk)), 0))
    j = np.arange(len(kk)) - grp_start
    acc = (1 - 1e-6) + (j + 1) * sc
    prev = (1 - 1e-6) + j * sc
    keep = np.floor(acc) > np.floor(prev)
    return p[idx[keep]]


# ---------------------------------------------------------------- object bank
class StudioBank:
    """Real objects cut from train_clear scans (nb1_object_bank_v2.py), stored in their box frame."""

    def __init__(self, npz_path: Path, meta_path: Path):
        import json

        meta = json.loads(Path(meta_path).read_text(encoding="utf-8"))
        self.objs: Dict[str, List[Dict]] = {}
        with np.load(npz_path) as npz:
            for cls, lst in meta.items():
                out = []
                for i, m in enumerate(lst):
                    key = f"{cls}_{i}"
                    if key not in npz.files:
                        continue
                    a = npz[key]
                    c, s = math.cos(m["orig_yaw"]), math.sin(m["orig_yaw"])
                    loc = np.empty((len(a), 4), dtype=np.float32)
                    loc[:, 0] = a[:, 0] * c + a[:, 1] * s
                    loc[:, 1] = -a[:, 0] * s + a[:, 1] * c
                    loc[:, 2] = a[:, 2]
                    loc[:, 3] = a[:, 3]
                    cx, cy = m.get("cx"), m.get("cy")
                    az0 = math.atan2(cy, cx) if cx is not None else 0.0
                    out.append(dict(
                        m,
                        pts=loc,
                        view_rel=float(wrap(m["orig_yaw"] - az0)),
                        above=(m["cz"] - m["ground_z"]) if ("cz" in m and "ground_z" in m) else m["dz"] / 2,
                    ))
                self.objs[cls] = out
        self.range = {c: np.array([o["orig_range"] for o in v]) for c, v in self.objs.items()}
        self.view = {c: np.array([o["view_rel"] for o in v]) for c, v in self.objs.items()}

    def best(self, cls: str, r: float, want_rel: float, rng: np.random.Generator, top: int = 4):
        """A scan that can stand at range r (scanned at r +- tol, or closer down to r/2), whose view angle
        (or its mirror) fits want_rel; chosen at random among the `top` best to keep variety."""
        R = self.range.get(cls)
        if R is None or not len(R):
            return None
        pool = np.flatnonzero((R <= r + RANGE_TOL) & (R >= r / 2 - RANGE_TOL))
        if not len(pool):
            return None
        v = self.view[cls][pool]
        err = np.stack([np.abs(wrap(v - want_rel)), np.abs(wrap(-v - want_rel))], 1)  # [plain, mirror]
        mirror = err[:, 1] < err[:, 0]
        e = np.degrees(err.min(1))
        at = np.where(np.abs(R[pool] - r) <= RANGE_TOL, R[pool], r)
        score = e + 1.5 * np.abs(at - R[pool])
        order = np.argsort(score)[:top]
        pick = int(rng.choice(order))
        return self.objs[cls][pool[pick]], bool(mirror[pick]), float(at[pick]), float(e[pick])


def place(o: Dict, mirror: bool, r: float, az: float, ground: Ground) -> Dict:
    x, y = r * math.cos(az), r * math.sin(az)
    exact = abs(r - o["orig_range"]) < 1e-6 and "cz" in o
    cz = o["cz"] if exact else float(ground.at(x, y)) + o["above"]
    return {
        "id": f"ins_{o['class']}_{o.get('id', '')}",
        "class": o["class"],
        "cx": x, "cy": y, "cz": cz,
        "dx": o["dx"], "dy": o["dy"], "dz": o["dz"],
        "yaw": float(wrap(az + (-o["view_rel"] if mirror else o["view_rel"]))),
        "source": "inserted",
        "_obj": o, "_mirror": mirror,
    }


def object_points_world(box: Dict) -> np.ndarray:
    o = box["_obj"]
    loc = o["pts"]
    c, s = math.cos(box["yaw"]), math.sin(box["yaw"])
    ly = loc[:, 1] * (-1 if box["_mirror"] else 1)
    w = np.empty_like(loc)
    w[:, 0] = box["cx"] + loc[:, 0] * c - ly * s
    w[:, 1] = box["cy"] + loc[:, 0] * s + ly * c
    w[:, 2] = box["cz"] + loc[:, 2]
    w[:, 3] = loc[:, 3]
    r = math.hypot(box["cx"], box["cy"])
    return resample_to_beams(w, o["orig_range"] / r if r > 0.5 else 1.0)


def placement_ok(pts: np.ndarray, is_ground: np.ndarray, box: Dict, ground: Ground) -> bool:
    """Nothing already standing in the footprint, road visible around it."""
    rr = max(box["dx"], box["dy"]) / 2 + 1.0
    near = (np.abs(pts[:, 0] - box["cx"]) <= rr) & (np.abs(pts[:, 1] - box["cy"]) <= rr)
    p = pts[near]
    if not len(p):
        return False
    h = p[:, 2] - ground.at(p[:, 0], p[:, 1])
    road = (h < 0.25) & (np.hypot(p[:, 0] - box["cx"], p[:, 1] - box["cy"]) <= rr)
    grown = dict(box, dx=box["dx"] + 0.4, dy=box["dy"] + 0.4)
    c, s = math.cos(grown["yaw"]), math.sin(grown["yaw"])
    dx, dy = p[:, 0] - box["cx"], p[:, 1] - box["cy"]
    inside = (np.abs(dx * c + dy * s) <= grown["dx"] / 2) & (np.abs(-dx * s + dy * c) <= grown["dy"] / 2)
    occupied = int((inside & (h >= 0.25) & (h < box["dz"] + 0.3)).sum())
    return occupied <= 6 and int(road.sum()) >= 3


def traffic_yaw(boxes: List[Dict], rng: np.random.Generator) -> float:
    """Direction of travel in this scene: a real vehicle's heading, flipped at random for oncoming traffic."""
    veh = [b["yaw"] for b in boxes if b["class"] in ("car", "motorbike")]
    base = float(rng.choice(veh)) if veh else float(rng.uniform(-np.pi, np.pi))
    return float(wrap(base + (np.pi if rng.random() < 0.5 else 0.0) + rng.normal(0, 0.12)))


def plan_insertions(
    pts: np.ndarray,
    boxes: List[Dict],
    bank: StudioBank,
    rng: np.random.Generator,
    want: Dict[str, int],
    r_range: Tuple[float, float] = (6.0, 35.0),
    tries: int = 14,
) -> List[Dict]:
    ground = Ground(pts)
    gz = ground.at(pts[:, 0], pts[:, 1])
    is_ground = pts[:, 2] < gz + 0.25
    rng_xy = np.hypot(pts[:, 0], pts[:, 1])
    road = np.flatnonzero(is_ground & (rng_xy >= r_range[0]) & (rng_xy <= r_range[1]) & ~ego_mask(pts))
    if len(road) < 20:
        return []
    placed: List[Dict] = []
    for cls, n in want.items():
        for _ in range(n):
            for _t in range(tries):
                q = pts[int(rng.choice(road))]
                r = float(math.hypot(q[0], q[1]))
                az = float(math.atan2(q[1], q[0]))
                yaw = traffic_yaw(boxes, rng) if cls != "pedestrian" else float(rng.uniform(-np.pi, np.pi))
                pick = bank.best(cls, r, float(wrap(yaw - az)), rng)
                if pick is None:
                    continue
                o, mirror, r_at, err = pick
                if err > 35:
                    continue
                b = place(o, mirror, r_at, az, ground)
                if abs(r_at - o["orig_range"]) <= RANGE_TOL and "ground_z" in o:
                    if abs(float(ground.at(b["cx"], b["cy"])) - o["ground_z"]) > GROUND_TOL:
                        continue
                if any(bev_overlap(b, e, 0.3) for e in boxes + placed):
                    continue
                if not placement_ok(pts, is_ground, b, ground):
                    continue
                placed.append(b)
                break
    return placed


# ---------------------------------------------------------------- weather
@dataclass
class Weather:
    rain_mm_h: float = 35.0
    wet_road: float = 0.9
    spray: bool = True
    fog_vis_m: float = 0.0
    backscatter: float = 0.5
    max_range: float = 75.0
    alpha_scale: float = 0.2


def extinction(w: Weather) -> float:
    rain = w.alpha_scale * 0.0085 * w.rain_mm_h ** 0.63 if w.rain_mm_h > 0.5 else 0.0
    fog = 3.912 / w.fog_vis_m if w.fog_vis_m > 0 else 0.0
    return rain + fog


SPRAY = {
    "car": dict(wheels=[(-0.3, -0.78, 1), (-0.3, 0.78, 1), (0.3, -0.78, 0.45), (0.3, 0.78, 0.45)], len=2.6, wid=0.45, hgt=0.45, v=11),
    "heavy": dict(wheels=[(-0.28, -0.8, 1.4), (-0.28, 0.8, 1.4), (-0.38, -0.8, 1.2), (-0.38, 0.8, 1.2), (0.32, -0.8, 0.6), (0.32, 0.8, 0.6)], len=4.2, wid=0.7, hgt=0.9, v=10),
    "motorbike": dict(wheels=[(-0.36, 0, 0.55), (0.36, 0, 0.2)], len=1.6, wid=0.3, hgt=0.35, v=9),
}


def spray_profile(b: Dict):
    if b["class"] == "pedestrian":
        return None
    if b["class"] == "motorbike":
        return SPRAY["motorbike"]
    return SPRAY["heavy"] if b["dx"] >= 5.5 else SPRAY["car"]


def spray_returns(boxes: List[Dict], w: Weather, ground: Ground, range_image: np.ndarray, alpha: float, rng: np.random.Generator) -> np.ndarray:
    film = w.wet_road * min(1.0, (max(0.0, w.rain_mm_h - 2) / 25) ** 0.7)
    out = []
    if film <= 0:
        return np.zeros((0, 4), np.float32)
    STEP = 0.08
    for b in boxes:
        prof = spray_profile(b)
        if prof is None or math.hypot(b["cx"], b["cy"]) > w.max_range:
            continue
        v = b.get("speed") or prof["v"]
        q = film * min(1.6, (v / 14) ** 2)
        if q < 0.01:
            continue
        gz = float(ground.at(b["cx"], b["cy"]))
        sigma0 = q * 1.6 / prof["wid"]
        c, s = math.cos(b["yaw"]), math.sin(b["yaw"])
        wheels = []
        for fx, fy, wt in prof["wheels"]:
            lx, ly = fx * b["dx"], fy * b["dy"] / 2
            wheels.append((b["cx"] + lx * c - ly * s, b["cy"] + lx * s + ly * c, wt))
        circles = [(px - c * prof["len"] / 2, py - s * prof["len"] / 2, prof["len"] / 2 + prof["wid"] * 1.2 + 0.2) for px, py, _ in wheels]
        circles = [ci for ci in circles if math.hypot(ci[0], ci[1]) > ci[2] + 0.3]
        if not circles:
            continue
        az0 = math.atan2(b["cy"], b["cx"])
        aLo, aHi, nearR, farR = np.inf, -np.inf, np.inf, 0.0
        for x, y, rad in circles:
            dc = math.hypot(x, y)
            mid = float(wrap(math.atan2(y, x) - az0))
            h = math.asin(min(1.0, rad / dc))
            aLo, aHi = min(aLo, mid - h), max(aHi, mid + h)
            nearR, farR = min(nearR, dc - rad), max(farR, dc + rad)
        top = gz + prof["hgt"] * 4
        eA, eB = math.degrees(math.atan2(gz, nearR)), math.degrees(math.atan2(gz, farR))
        eC = math.degrees(max(math.atan2(top, nearR), math.atan2(top, farR)))
        kLo = max(0, math.floor((min(eA, eB) - EL0_DEG) / EL_STEP_DEG))
        kHi = min(RINGS - 1, math.ceil((eC - EL0_DEG) / EL_STEP_DEG))
        if kHi < kLo:
            continue
        el = np.radians(EL0_DEG + np.arange(kLo, kHi + 1) * EL_STEP_DEG)
        az = az0 + np.arange(aLo, aHi + 1e-9, AZ_STEP)
        E, A = np.meshgrid(el, az, indexing="ij")
        E, A = E.ravel(), A.ravel()
        ux, uy = np.cos(A), np.sin(A)
        h0 = np.full(len(A), np.inf)
        h1 = np.full(len(A), -np.inf)
        for x, y, rad in circles:
            tc = x * ux + y * uy
            d2 = x * x + y * y - tc * tc
            okc = (d2 <= rad * rad) & (tc > 0)
            hw = np.sqrt(np.maximum(rad * rad - d2, 0))
            h0 = np.where(okc, np.minimum(h0, tc - hw), h0)
            h1 = np.where(okc, np.maximum(h1, tc + hw), h1)
        ce, se = np.cos(E), np.sin(E)
        dx, dy = ce * ux, ce * uy
        cell = beam_cell(dx, dy, se)
        ok = (h1 > h0) & (cell >= 0)
        if not ok.any():
            continue
        t0 = np.maximum(0.3, h0 / ce)
        t1 = np.minimum(h1 / ce, np.where(cell >= 0, range_image[np.maximum(cell, 0)], 0) - 0.1)
        ok &= t1 > t0
        idx = np.flatnonzero(ok)
        if not len(idx):
            continue
        nsteps = int(np.ceil((t1[idx] - t0[idx]).max() / STEP)) + 1
        T = t0[idx, None] + STEP * np.arange(nsteps)[None, :]
        valid = T <= t1[idx, None]
        X, Y, Z = dx[idx, None] * T, dy[idx, None] * T, se[idx, None] * T
        zg = Z - gz
        rho = np.zeros_like(T)
        for px, py, wt in wheels:
            ddx, ddy = X - px, Y - py
            back = -(ddx * c + ddy * s)
            lat = -ddx * s + ddy * c
            bpos = np.maximum(0, back)
            half = prof["wid"] / 2 * (1 + 1.2 * bpos / prof["len"])
            term = wt * (1 - bpos / prof["len"]) * np.exp(-((lat / half) ** 2)) * np.exp(-zg / prof["hgt"])
            rho += np.where((back >= -0.15) & (back <= prof["len"]), term, 0)
        rho = np.where(valid & (zg >= 0) & (zg <= prof["hgt"] * 4), rho, 0)
        tau = np.cumsum(sigma0 * rho * STEP, axis=1)
        need = -np.log(1 - rng.random(len(idx)) * 0.999)
        hit = tau >= need[:, None]
        has = hit.any(1)
        first = hit.argmax(1)
        rows = np.flatnonzero(has)
        if not len(rows):
            continue
        th = T[rows, first[rows]]
        if alpha > 0:
            keep = rng.random(len(rows)) >= (1 - np.exp(-2 * alpha * th)) * 0.85
            rows, th = rows[keep], th[keep]
        ii = idx[rows]
        out.append(np.stack([dx[ii] * th, dy[ii] * th, se[ii] * th, 0.02 + rng.random(len(ii)) * 0.07], 1))
    return np.concatenate(out).astype(np.float32) if out else np.zeros((0, 4), np.float32)


def build_frame(
    pts: np.ndarray,
    boxes: List[Dict],
    inserted: List[Dict],
    w: Optional[Weather],
    rng: np.random.Generator,
) -> Tuple[np.ndarray, np.ndarray, Dict]:
    """The Studio's buildCloud: scene + inserted objects with two-way occlusion, then weather.
    Returns (N, 4) points, (N,) labels and a small stats dict."""
    stats = {"inserted_kept": {}, "spray": 0, "backscatter": 0, "dropped_weather": 0, "occluded": 0}
    keep_scene = ~ego_mask(pts)
    p = pts[keep_scene].astype(np.float32)
    ground = Ground(pts)
    gz = ground.at(p[:, 0], p[:, 1])
    is_ground = p[:, 2] < gz + 0.25
    d = np.linalg.norm(p[:, :3], axis=1)
    alpha = extinction(w) if w else 0.0
    max_range = w.max_range if w else 1e9

    ins_pts = [object_points_world(b) for b in inserted]
    # nearest inserted return per beam cell
    ins_near = np.full(BEAM_CELLS, np.inf)
    for q in ins_pts:
        if len(q):
            cl = beam_cell(q[:, 0], q[:, 1], q[:, 2])
            dq = np.linalg.norm(q[:, :3], axis=1)
            ok = cl >= 0
            np.minimum.at(ins_near, cl[ok], dq[ok])
    cl_s = beam_cell(p[:, 0], p[:, 1], p[:, 2])
    scene_near = np.full(BEAM_CELLS, np.inf)
    ok = cl_s >= 0
    np.minimum.at(scene_near, cl_s[ok], d[ok])

    keep = d <= max_range
    if inserted:
        occ = np.zeros(len(p), dtype=bool)
        occ[ok] = ins_near[cl_s[ok]] < d[ok] - OCC_EPS
        occ |= occluded_by(inserted, p)
        stats["occluded"] += int((occ & keep).sum())
        keep &= ~occ
    lbl = np.where(is_ground, 1, 0).astype(np.int8)
    inten = p[:, 3].copy()

    if alpha > 0:
        trans = np.exp(-2 * alpha * d)
        inten *= trans
        drop = rng.random(len(p)) < (1 - trans) * 0.85
        stats["dropped_weather"] += int((drop & keep).sum())
        keep &= ~drop
    if w and w.wet_road > 0 and w.rain_mm_h > 0.5:
        rain_wet = min(1.0, w.rain_mm_h / 30)
        p_drop = w.wet_road * rain_wet * 0.35 * np.minimum(1, d / 25)
        drop = is_ground & (rng.random(len(p)) < p_drop)
        keep &= ~drop
        inten = np.where(is_ground, inten * (1 - 0.5 * w.wet_road), inten)

    out_p = [np.c_[p[keep, :3], inten[keep]]]
    out_l = [lbl[keep]]

    real = [b for b in boxes]
    for bi, (b, q) in enumerate(zip(inserted, ins_pts)):
        if not len(q):
            stats["inserted_kept"][b["id"]] = 0
            continue
        dq = np.linalg.norm(q[:, :3], axis=1)
        cl = beam_cell(q[:, 0], q[:, 1], q[:, 2])
        okq = dq <= max_range
        sn = np.full(len(q), np.inf)
        own = np.full(len(q), np.inf)
        good = cl >= 0
        for off in (-1, 0, 1):
            cc = np.where(good, cl + off, 0)
            cc = np.clip(cc, 0, BEAM_CELLS - 1)
            sn = np.minimum(sn, np.where(good, scene_near[cc], np.inf))
        own = np.where(good, ins_near[np.maximum(cl, 0)], np.inf)
        occ = (sn < dq - OCC_EPS) | (own < dq - OCC_EPS) | occluded_by(real, q) | occluded_by(inserted, q, skip=bi)
        stats["occluded"] += int((occ & okq).sum())
        okq &= ~occ
        qi = q[:, 3].copy()
        if alpha > 0:
            okq &= rng.random(len(q)) >= (1 - np.exp(-2 * alpha * dq)) * 0.85
            qi = qi * np.exp(-2 * alpha * dq)
        stats["inserted_kept"][b["id"]] = int(okq.sum())
        out_p.append(np.c_[q[okq, :3], qi[okq]])
        out_l.append(np.full(int(okq.sum()), 2, np.int8))

    if w and w.rain_mm_h > 1 and w.backscatter > 0:
        n = int(w.backscatter * min(1500, w.rain_mm_h * 30))
        mean = 3 + w.rain_mm_h / 20
        dist = 1.2 - np.log(1 - rng.random(n) * 0.98) * mean
        dist = dist[dist <= 25]
        az = (rng.random(len(dist)) - 0.5) * 2 * np.pi
        el = np.radians(-15 + rng.random(len(dist)) * 25)
        bs = np.stack([dist * np.cos(el) * np.cos(az), dist * np.cos(el) * np.sin(az), dist * np.sin(el), 0.02 + rng.random(len(dist)) * 0.06], 1)
        out_p.append(bs)
        out_l.append(np.full(len(bs), 3, np.int8))
        stats["backscatter"] = len(bs)

    cloud = np.concatenate(out_p).astype(np.float32)
    labels = np.concatenate(out_l)

    if w and w.spray and w.rain_mm_h > 2 and w.wet_road > 0:
        ri = np.full(BEAM_CELLS, np.inf)
        cl = beam_cell(cloud[:, 0], cloud[:, 1], cloud[:, 2])
        ok = cl >= 0
        np.minimum.at(ri, cl[ok], np.linalg.norm(cloud[ok, :3], axis=1))
        sp = spray_returns(boxes + inserted, w, ground, ri, alpha, rng)
        if len(sp):
            cloud = np.concatenate([cloud, sp])
            labels = np.concatenate([labels, np.full(len(sp), 4, np.int8)])
            stats["spray"] = len(sp)
    return cloud, labels, stats


def clean_box(b: Dict) -> Dict:
    return {k: v for k, v in b.items() if not k.startswith("_")}


def random_weather(rng: np.random.Generator, alpha_scale: float = 0.2) -> Weather:
    """Tropical rain as the Studio presets span it (drizzle .. storm), calibrated extinction scale."""
    rain = float(rng.uniform(5, 55))
    return Weather(
        rain_mm_h=rain,
        wet_road=float(np.clip(rain / 40 + rng.normal(0, 0.1), 0.3, 1.0)),
        spray=True,
        fog_vis_m=float(rng.choice([0, 0, 0, rng.uniform(250, 800)])),
        backscatter=float(rng.uniform(0.2, 0.8)),
        alpha_scale=float(alpha_scale * rng.uniform(0.8, 1.6)),
    )
