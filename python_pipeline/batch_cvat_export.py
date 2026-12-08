#!/usr/bin/env python3
"""
Batch scene generator + CVAT packager (task N3-08C)
===================================================
Takes clear LiDAR base scenes, inserts Vietnam traffic objects (motorbike /
pedestrian / car) with cuboids, applies tropical rain, validates every scene
and packs N frames into ONE KITTI Raw 3D zip that CVAT can import.

Two placement modes are measured on the same seeds (baseline -> pilot):
  naive  random position, fixed road height, NO collision / road checks
  aware  snap to local ground, reject overlap with boxes and real points

Reported metrics (batch_report.json inside the zip + stdout):
  valid_rate        share of scenes where every inserted box is valid
                    (no overlap, on road surface, inside sensor range)
  scenes_per_hour   generation throughput (wall clock, incl. validation)

Usage (from anywhere, needs numpy only):
  python batch_cvat_export.py --n 40 --out batch.zip
  python batch_cvat_export.py --n 100 --mode aware --only-valid --rain 0,15,35,55

CVAT import: create a 3D task from the zip (velodyne_points/data/*.bin),
then Upload annotations -> "KITTI Raw" with the same zip.
"""

from __future__ import annotations

import argparse
import json
import math
import sys
import time
import zipfile
from pathlib import Path
from typing import Dict, List, Optional, Tuple

import numpy as np

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

from physics_engine import WeatherParams, insert_objects_with_occlusion, simulate_tropical_rain  # noqa: E402
from generate_demo_scenes import _sample_box_surface  # noqa: E402

# --------------------------------------------------------------------------
# Config (mirrors web_3d_mvp/src/utils/sceneValidity.ts)
# --------------------------------------------------------------------------
V = dict(
    overlap_margin=0.3,
    ground_search_pad=1.0,
    min_ground_points=6,
    max_ground_spread=0.35,
    max_ground_gap=0.25,
    occupied_min_points=6,
    occupied_z_clearance=0.3,
    max_range=60.0,
    ego_half_x=2.4,
    ego_half_y=1.2,
)

DIMS = {  # dx (length), dy (width), dz (height)
    "motorbike": (2.0, 0.85, 1.52),
    "pedestrian": (0.7, 0.7, 1.72),
    "car": (4.5, 1.95, 1.6),
}
N_PTS = {"motorbike": 155, "pedestrian": 95, "car": 420}
INTENSITY = {"motorbike": (0.45, 0.85), "pedestrian": (0.30, 0.62), "car": (0.35, 0.80)}
CLASS_MIX = (("motorbike", 0.5), ("pedestrian", 0.3), ("car", 0.2))
NAIVE_GROUND_Z = -1.75  # the old fixed road height used before ground snapping


# --------------------------------------------------------------------------
# Validity (Python port of sceneValidity.ts)
# --------------------------------------------------------------------------
def _corners(b: Dict, margin: float = 0.0) -> np.ndarray:
    c, s = math.cos(b["yaw"]), math.sin(b["yaw"])
    hx, hy = b["dx"] / 2 + margin, b["dy"] / 2 + margin
    loc = np.array([[hx, hy], [hx, -hy], [-hx, -hy], [-hx, hy]])
    return np.column_stack([b["cx"] + loc[:, 0] * c - loc[:, 1] * s, b["cy"] + loc[:, 0] * s + loc[:, 1] * c])


def bev_overlap(a: Dict, b: Dict, margin: float = V["overlap_margin"]) -> bool:
    pa, pb = _corners(a, margin / 2), _corners(b, margin / 2)
    for poly in (pa, pb):
        for i in range(2):
            x1, y1 = poly[i]
            x2, y2 = poly[i + 1]
            ax, ay = -(y2 - y1), x2 - x1
            da, db = pa @ [ax, ay], pb @ [ax, ay]
            if da.max() < db.min() or db.max() < da.min():
                return False
    return True


def _is_ground(points5: np.ndarray) -> np.ndarray:
    return (np.round(points5[:, 4]) == 1) | (points5[:, 2] < -1.45)


def estimate_ground(points5: np.ndarray, cx: float, cy: float, radius: float):
    m = (np.hypot(points5[:, 0] - cx, points5[:, 1] - cy) <= radius) & (points5[:, 2] <= 0.5)
    m &= _is_ground(points5)
    z = np.sort(points5[m, 2])
    if len(z) < V["min_ground_points"]:
        return None
    pct = lambda p: z[min(len(z) - 1, max(0, int(math.floor(p * (len(z) - 1)))))]
    return float(pct(0.5)), float(pct(0.85) - pct(0.15))


def snap_center_z(points5: np.ndarray, cx, cy, dx, dy, dz) -> Optional[float]:
    g = estimate_ground(points5, cx, cy, max(dx, dy) / 2 + V["ground_search_pad"])
    return None if g is None else round(g[0] + dz / 2, 2)


def count_occupied(points5: np.ndarray, box: Dict, ground_z: float) -> int:
    c, s = math.cos(box["yaw"]), math.sin(box["yaw"])
    reach = math.hypot(box["dx"], box["dy"]) / 2
    px, py, z = points5[:, 0] - box["cx"], points5[:, 1] - box["cy"], points5[:, 2]
    m = (np.abs(px) <= reach) & (np.abs(py) <= reach)
    m &= (z >= ground_z + V["occupied_z_clearance"]) & (z <= ground_z + box["dz"]) & ~_is_ground(points5)
    lx, ly = px[m] * c + py[m] * s, -px[m] * s + py[m] * c
    return int(np.sum((np.abs(lx) <= box["dx"] / 2) & (np.abs(ly) <= box["dy"] / 2)))


EGO = dict(id="__ego__", cx=0.0, cy=0.0, cz=-1.0, dx=V["ego_half_x"] * 2, dy=V["ego_half_y"] * 2, dz=1.8, yaw=0.0)


def validate_box(points5: np.ndarray, box: Dict, others: List[Dict]) -> List[str]:
    reasons: List[str] = []
    if any(o is not box and bev_overlap(box, o) for o in others):
        reasons.append("overlap_box")
    if bev_overlap(box, EGO, 0.0):
        reasons.append("on_ego")
    if math.hypot(box["cx"], box["cy"]) > V["max_range"]:
        reasons.append("out_of_range")
    g = estimate_ground(points5, box["cx"], box["cy"], max(box["dx"], box["dy"]) / 2 + V["ground_search_pad"])
    if g is None:
        reasons.append("no_ground")
    else:
        gz, spread = g
        if spread > V["max_ground_spread"]:
            reasons.append("uneven_ground")
        if abs(box["cz"] - box["dz"] / 2 - gz) > V["max_ground_gap"]:
            reasons.append("floating")
        if count_occupied(points5, box, gz) >= V["occupied_min_points"]:
            reasons.append("overlap_points")
    return reasons


def validate_scene(points5: np.ndarray, inserted: List[Dict], existing: List[Dict]) -> List[Dict]:
    everything = existing + inserted
    out = []
    for b in inserted:
        r = validate_box(points5, b, everything)
        out.append({"id": b["id"], "class": b["class"], "valid": not r, "reasons": r})
    return out


# --------------------------------------------------------------------------
# Base scenes
# --------------------------------------------------------------------------
def load_base_scenes(dirs: List[Path], allow_rainy: bool) -> List[Dict]:
    scenes = []
    for d in dirs:
        for jf in sorted(d.glob("*.json")):
            try:
                meta = json.loads(jf.read_text(encoding="utf-8"))
            except Exception:
                continue
            if not isinstance(meta, dict) or "binary_file" not in meta or "gt_boxes" not in meta:
                continue
            rain = float(meta.get("weather", {}).get("rain_rate_mm_h", 0.0))
            if rain > 0 and not allow_rainy:
                continue  # rain is added by the physics engine; never stack it on rainy scans
            raw = np.fromfile(jf.parent / meta["binary_file"], dtype=np.float32)
            if raw.size % 5 != 0:
                continue
            pts5 = raw.reshape(-1, 5)
            scenes.append({"id": meta["scene_id"], "points5": pts5, "gt_boxes": meta["gt_boxes"]})
    return scenes


# --------------------------------------------------------------------------
# Scene synthesis
# --------------------------------------------------------------------------
def _pick_class(rng: np.random.Generator) -> str:
    names, probs = zip(*CLASS_MIX)
    return str(rng.choice(names, p=probs))


def _sample_xy_yaw(rng: np.random.Generator, cls: str) -> Tuple[float, float, float]:
    x = float(rng.uniform(5.0, 35.0))
    y = float(rng.uniform(-14.0, 14.0))
    yaw = float(rng.uniform(-math.pi, math.pi)) if cls == "pedestrian" else float(rng.normal(0.0, 0.25))
    return x, y, yaw


def place_objects(base5: np.ndarray, gt_boxes: List[Dict], n_obj: int, mode: str, rng: np.random.Generator) -> List[Dict]:
    boxes: List[Dict] = []
    for k in range(n_obj):
        cls = _pick_class(rng)
        dx, dy, dz = DIMS[cls]
        tries = 25 if mode == "aware" else 1
        for _ in range(tries):
            x, y, yaw = _sample_xy_yaw(rng, cls)
            if mode == "aware":
                cz = snap_center_z(base5, x, y, dx, dy, dz)
                if cz is None:
                    continue
            else:
                cz = round(NAIVE_GROUND_Z + dz / 2, 2)
            cand = dict(id=f"ins_{cls}_{k}", **{"class": cls}, cx=round(x, 2), cy=round(y, 2), cz=cz,
                        dx=dx, dy=dy, dz=dz, yaw=round(yaw, 3), source="live_inserted")
            if mode == "aware" and validate_box(base5, cand, gt_boxes + boxes):
                continue
            boxes.append(cand)
            break
    return boxes


def synthesize_frame(scene: Dict, mode: str, rain: float, seed: int, n_obj: int) -> Dict:
    rng = np.random.default_rng(seed)
    base5 = scene["points5"]
    inserted = place_objects(base5, scene["gt_boxes"], n_obj, mode, rng)

    objects = []
    for b in inserted:
        pts = _sample_box_surface(b["cx"], b["cy"], b["cz"], b["dx"], b["dy"], b["dz"], b["yaw"],
                                  N_PTS[b["class"]], INTENSITY[b["class"]], rng)
        objects.append((pts, dict(b)))

    merged_pts, merged_boxes, merged_lbl = insert_objects_with_occlusion(
        base5[:, :4].astype(np.float32), scene["gt_boxes"], objects, check_collision=(mode == "aware"))

    wet = min(0.9, rain / 45.0) if rain > 0 else 0.2
    params = WeatherParams(rain_rate_mm_h=rain, wet_road_level=wet, seed=seed)
    final_pts, _ = simulate_tropical_rain(merged_pts, merged_boxes, merged_lbl, params)

    # Our boxes are identified by id prefix: some base scenes (e.g. vn_rain_0) already carry
    # boxes whose source is "inserted_vn_bank", and those are existing scene content.
    ins_boxes = [b for b in merged_boxes if str(b.get("id", "")).startswith("ins_")]
    validity = validate_scene(base5, ins_boxes, scene["gt_boxes"])
    return {
        "points": final_pts.astype(np.float32),
        "boxes": merged_boxes,
        "inserted": len(ins_boxes),
        "validity": validity,
        "valid": all(v["valid"] for v in validity),
    }


def run_mode(scenes: List[Dict], mode: str, n: int, rains: List[float], n_obj: int, seed: int, keep=False):
    frames, t0 = [], time.perf_counter()
    for i in range(n):
        sc = scenes[i % len(scenes)]
        rain = rains[i % len(rains)]
        fr = synthesize_frame(sc, mode, rain, seed + i, n_obj)
        fr.update(scene_id=sc["id"], rain=rain, seed=seed + i, index=i)
        if not keep:
            fr = {k: v for k, v in fr.items() if k not in ("points", "boxes")}
        frames.append(fr)
    elapsed = time.perf_counter() - t0
    valid = sum(1 for f in frames if f["valid"])
    boxes_total = sum(len(f["validity"]) for f in frames)
    boxes_valid = sum(sum(1 for v in f["validity"] if v["valid"]) for f in frames)
    reasons: Dict[str, int] = {}
    for f in frames:
        for v in f["validity"]:
            for r in v["reasons"]:
                reasons[r] = reasons.get(r, 0) + 1
    metrics = {
        "mode": mode,
        "scenes": n,
        "valid_scenes": valid,
        "valid_rate": round(valid / n, 4) if n else 0.0,
        "inserted_boxes": boxes_total,
        "valid_boxes": boxes_valid,
        "box_valid_rate": round(boxes_valid / boxes_total, 4) if boxes_total else 1.0,
        "elapsed_s": round(elapsed, 3),
        "scenes_per_hour": round(n / elapsed * 3600, 1) if elapsed > 0 else None,
        "failure_reasons": reasons,
    }
    return frames, metrics


# --------------------------------------------------------------------------
# CVAT / KITTI Raw 3D packaging (same layout as web cvatExport.ts)
# --------------------------------------------------------------------------
def _safe(s: str) -> str:
    return "".join(c if (c.isalnum() or c in "._-") else "_" for c in s) or "frame"


def tracklet_xml(frames: List[Dict]) -> str:
    items = []
    tail = ("<state>1</state><occlusion>-1</occlusion><occlusion_kf>-1</occlusion_kf><truncation>-1</truncation>"
            "<amt_occlusion>-1</amt_occlusion><amt_occlusion_kf>-1</amt_occlusion_kf><amt_border_l>-1</amt_border_l>"
            "<amt_border_r>-1</amt_border_r><amt_border_kf>-1</amt_border_kf>")
    for idx, f in enumerate(frames):
        for b in f["boxes"]:
            # CVAT imports: position = (tx,ty,tz) is the cuboid CENTRE; scale = (w,h,l) -> (x,y,z).
            # So write w=dx, h=dy, l=dz to get scale (dx,dy,dz); rz = yaw.
            items.append(
                '  <item class_id="1" tracking_level="0" version="1">\n'
                f"    <objectType>{_safe(str(b['class']))}</objectType>\n"
                f"    <h>{b['dy']:.3f}</h><w>{b['dx']:.3f}</w><l>{b['dz']:.3f}</l>\n"
                f"    <first_frame>{idx}</first_frame>\n"
                '    <poses class_id="2" tracking_level="0" version="0">\n'
                "      <count>1</count>\n      <item_version>2</item_version>\n"
                '      <item class_id="3" tracking_level="0" version="2">\n'
                f"        <tx>{b['cx']:.4f}</tx><ty>{b['cy']:.4f}</ty><tz>{b['cz']:.4f}</tz>"
                f"<rx>0</rx><ry>0</ry><rz>{b['yaw']:.4f}</rz>\n"
                f"        {tail}\n"
                "      </item>\n    </poses>\n    <finished>1</finished>\n  </item>"
            )
    return ('<?xml version="1.0" encoding="UTF-8" standalone="yes" ?>\n<!DOCTYPE boost_serialization>\n'
            '<boost_serialization signature="serialization::archive" version="9">\n'
            '<tracklets class_id="0" tracking_level="0" version="0">\n'
            f"  <count>{len(items)}</count>\n  <item_version>1</item_version>\n" + "\n".join(items) +
            "\n</tracklets>\n</boost_serialization>\n")


def write_zip(path: Path, frames: List[Dict], report: Dict) -> None:
    names = []
    for i, f in enumerate(frames):
        # zero-padded prefix: CVAT sorts frames by name, so name order == frame index
        names.append(f"{i:04d}_{_safe(f['scene_id'])}_rain{int(f['rain'])}mmh_s{f['seed']}")
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as z:
        for name, f in zip(names, frames):
            z.writestr(f"velodyne_points/data/{name}.bin", np.ascontiguousarray(f["points"][:, :4], dtype=np.float32).tobytes())
        z.writestr("tracklet_labels.xml", tracklet_xml(frames))
        z.writestr("frame_list.txt", "".join(f"{i} {n}\n" for i, n in enumerate(names)))
        report = dict(report, frames=[
            {"index": i, "name": n, "scene": f["scene_id"], "rain_mm_h": f["rain"], "seed": f["seed"],
             "inserted": f["inserted"], "valid": f["valid"], "boxes": [v for v in f["validity"]]}
            for i, (n, f) in enumerate(zip(names, frames))])
        z.writestr("batch_report.json", json.dumps(report, indent=2, ensure_ascii=False))


# --------------------------------------------------------------------------
def main() -> None:
    root = HERE.parent / "web_3d_mvp" / "public"
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--n", type=int, default=20, help="number of scenes to generate")
    ap.add_argument("--mode", choices=("aware", "naive"), default="aware", help="placement mode that is exported")
    ap.add_argument("--no-compare", action="store_true", help="skip measuring the other mode")
    ap.add_argument("--objects", type=int, default=6, help="objects to try to insert per scene")
    ap.add_argument("--rain", default="0,15,35,55", help="comma list of rain rates (mm/h), cycled")
    ap.add_argument("--seed", type=int, default=42)
    ap.add_argument("--only-valid", action="store_true", help="export only valid scenes")
    ap.add_argument("--allow-rainy-base", action="store_true", help="also use already-rainy base scans")
    ap.add_argument("--base-dir", action="append", type=Path,
                    help="folder(s) with <scene>.json + .bin (default: web public scenes)")
    ap.add_argument("--out", type=Path, default=Path("batch_cvat_export.zip"))
    a = ap.parse_args()

    dirs = a.base_dir or [root / "scenes", root / "real_demo_assets" / "calib_scenes",
                          root / "real_demo_assets" / "scenes"]
    scenes = load_base_scenes(dirs, a.allow_rainy_base)
    if not scenes:
        sys.exit("No clear base scenes found (rain_rate_mm_h == 0). Use --base-dir or --allow-rainy-base.")
    rains = [float(x) for x in a.rain.split(",")]
    print(f"base scenes: {[s['id'] for s in scenes]}  rain cycle: {rains}")

    frames, metrics = run_mode(scenes, a.mode, a.n, rains, a.objects, a.seed, keep=True)
    report = {"exported_mode": a.mode, "metrics": {a.mode: metrics}}
    if not a.no_compare:
        other = "naive" if a.mode == "aware" else "aware"
        _, m2 = run_mode(scenes, other, a.n, rains, a.objects, a.seed)
        report["metrics"][other] = m2
        report["baseline_to_pilot"] = {
            "baseline": "naive", "pilot": "aware",
            "valid_rate": [report["metrics"]["naive"]["valid_rate"], report["metrics"]["aware"]["valid_rate"]],
            "scenes_per_hour": [report["metrics"]["naive"]["scenes_per_hour"], report["metrics"]["aware"]["scenes_per_hour"]],
        }
    export = [f for f in frames if f["valid"]] if a.only_valid else frames
    if not export:
        sys.exit("No scene to export (all invalid with --only-valid).")
    write_zip(a.out, export, report)
    print(json.dumps(report.get("baseline_to_pilot") or report["metrics"], indent=2))
    print(f"wrote {a.out} ({len(export)}/{len(frames)} frames)")


if __name__ == "__main__":
    main()
