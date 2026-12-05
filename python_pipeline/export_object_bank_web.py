"""
Export a real LiDAR object bank for the web Studio (web_3d_mvp/public/object_bank/).

Two sources, same output:

  1. The NB1 bank (preferred, ~1,500 objects cut from train_clear scenes, no leakage):
       python export_object_bank_web.py --npz vn_object_bank.npz --meta vn_object_bank_meta.json

  2. Demo fallback, from the labelled scans already in the repo (a few dozen objects):
       python export_object_bank_web.py --scenes ../web_3d_mvp/public/real_demo_assets/scenes/sg_true_rain_*.json \
           ../web_3d_mvp/public/real_demo_assets/calib_scenes/calib_sg_0.json
     These scans belong to the true-rain TEST split, so the bank is flagged `demo_only`
     and the Studio stamps that into every export: never train on it.

Output
  bank.bin   float32 x 4 per point: x, y, z in the object's box frame (x along heading, y left,
             z up, origin at the box centre) and intensity in 0..1
  bank.json  { source, demo_only, objects: [{ id, class, dx, dy, dz, orig_range, view_rel,
             num_points, offset, count, source_scene, source_rain_mm_h }] }

`view_rel` = heading minus the azimuth the sensor saw the object from. Placing an object at a new
azimuth `az` with yaw = az + view_rel keeps the faces the LiDAR actually saw facing the sensor, so
the cut-out stays physically consistent (no points on faces that were never visible).
"""
from __future__ import annotations

import argparse
import glob
import json
import math
from pathlib import Path

import numpy as np

OUT_DIR = Path(__file__).resolve().parent.parent / "web_3d_mvp" / "public" / "object_bank"
MIN_PTS = {"motorbike": 10, "bicycle": 15, "pedestrian": 15, "car": 15, "truck": 25}
MAX_RANGE = 45.0  # NB1 itself keeps motorbikes with >= 20 points; 10 lets the small demo bank hold a few


def wrap(a: float) -> float:
    return (a + math.pi) % (2 * math.pi) - math.pi


def to_box_frame(rel: np.ndarray, yaw: float) -> np.ndarray:
    """Rotate centre-relative points by -yaw into the box frame."""
    c, s = math.cos(-yaw), math.sin(-yaw)
    out = rel.copy()
    out[:, 0] = rel[:, 0] * c - rel[:, 1] * s
    out[:, 1] = rel[:, 0] * s + rel[:, 1] * c
    return out


def norm_intensity(i: np.ndarray) -> np.ndarray:
    i = i.astype(np.float32)
    return np.clip(i / 255.0 if i.max(initial=0) > 1.5 else i, 0, 1)


def from_scenes(paths: list[str]) -> tuple[list[dict], list[np.ndarray]]:
    objs, chunks = [], []
    for jp in paths:
        meta = json.loads(Path(jp).read_text(encoding="utf-8"))
        pts = np.fromfile(Path(jp).with_suffix(".bin"), dtype=np.float32).reshape(-1, 5)
        rain = float(meta.get("weather", {}).get("rain_rate_mm_h", 0.0))
        for b in meta.get("gt_boxes", []):
            cls = b["class"]
            rng = math.hypot(b["cx"], b["cy"])
            if rng < 3 or rng > MAX_RANGE:
                continue
            rel = pts[:, :3] - np.array([b["cx"], b["cy"], b["cz"]], dtype=np.float32)
            loc = to_box_frame(rel, b["yaw"])
            m = (np.abs(loc[:, 0]) <= b["dx"] / 2) & (np.abs(loc[:, 1]) <= b["dy"] / 2) & (np.abs(loc[:, 2]) <= b["dz"] / 2)
            if m.sum() < MIN_PTS.get(cls, 15):
                continue
            chunks.append(np.c_[loc[m], norm_intensity(pts[m, 3])].astype(np.float32))
            objs.append({
                "id": f"{meta.get('scene_id', Path(jp).stem)}:{b.get('id', len(objs))}",
                "class": cls,
                "dx": b["dx"], "dy": b["dy"], "dz": b["dz"],
                "orig_range": round(rng, 2),
                "view_rel": round(wrap(b["yaw"] - math.atan2(b["cy"], b["cx"])), 4),
                "num_points": int(m.sum()),
                "source_scene": meta.get("scene_id", Path(jp).stem),
                "source_rain_mm_h": rain,
            })
    return objs, chunks


def from_npz(npz_path: str, meta_path: str) -> tuple[list[dict], list[np.ndarray]]:
    bank = np.load(npz_path)
    meta = json.loads(Path(meta_path).read_text(encoding="utf-8"))
    objs, chunks = [], []
    for cls, items in meta.items():
        for i, m in enumerate(items):
            key = f"{cls}_{i}"
            if key not in bank:
                continue
            arr = bank[key]  # centre-relative, sensor-frame orientation (v2 adds a ring column)
            exact = "cx" in m  # bank v2 (nb1_object_bank_v2.py) stores the true centre
            if exact:
                az = math.atan2(m["cy"], m["cx"])
            else:
                # v1: the visible faces lie on the sensor side, so the mean offset points back at the
                # sensor; the object's azimuth is the opposite direction.
                mx, my = float(arr[:, 0].mean()), float(arr[:, 1].mean())
                az = math.atan2(-my, -mx)
            loc = to_box_frame(arr[:, :3].astype(np.float32), m["orig_yaw"])
            chunks.append(np.c_[loc, norm_intensity(arr[:, 3])].astype(np.float32))
            objs.append({
                "id": str(m.get("id", key)),
                "class": cls,
                "dx": m["dx"], "dy": m["dy"], "dz": m["dz"],
                "orig_range": m["orig_range"],
                "view_rel": round(wrap(m["orig_yaw"] - az), 4),
                # v2 only: centre height and local ground in the LiDAR frame at scan time
                "cz0": m.get("cz"),
                "ground_z": m.get("ground_z"),
                "exact_pose": exact,
                "num_points": int(len(arr)),
                "source_scene": "nuScenes train_clear",
                "source_rain_mm_h": 0.0,
            })
    return objs, chunks


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--npz")
    ap.add_argument("--meta")
    ap.add_argument("--scenes", nargs="*")
    args = ap.parse_args()

    if args.npz:
        objs, chunks = from_npz(args.npz, args.meta)
        source, demo_only = "NB1 vn_object_bank (train_clear)", False
    else:
        paths = sorted({p for pat in (args.scenes or []) for p in glob.glob(pat)})
        objs, chunks = from_scenes(paths)
        source, demo_only = "demo: labelled scans in the repo (true-rain test split)", True

    offset = 0
    for o, c in zip(objs, chunks):
        o["offset"], o["count"] = offset, len(c)
        offset += len(c)

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    (np.concatenate(chunks) if chunks else np.zeros((0, 4), np.float32)).astype("<f4").tofile(OUT_DIR / "bank.bin")
    (OUT_DIR / "bank.json").write_text(
        json.dumps({"source": source, "demo_only": demo_only, "objects": objs}, indent=1, ensure_ascii=False),
        encoding="utf-8",
    )
    counts: dict[str, int] = {}
    for o in objs:
        counts[o["class"]] = counts.get(o["class"], 0) + 1
    print(f"{len(objs)} objects, {offset} points -> {OUT_DIR}  {counts}")


if __name__ == "__main__":
    main()
