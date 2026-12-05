"""
NB1 object bank v2 (Colab) — same real objects as vn_object_bank.npz, plus what physically exact
insertion needs:

  - exact box centre in the LiDAR frame (cx, cy, cz) -> exact azimuth, range and height of the scan
  - ring index of every point (nuScenes .pcd.bin column 5)
  - local ground height under the object (ground_z), to reject placements on uneven ground
  - range-balanced sampling (cap per 5 m bin) so far objects are not crowded out by near ones

Run in Colab after NB1 (needs the extracted nuScenes data in subset_vn, as NB1 left it):

    %cd /content/<repo>/python_pipeline
    !python nb1_object_bank_v2.py

Writes subset_vn/vn_object_bank_v2.npz + vn_object_bank_v2_meta.json. Then, on a PC:

    python export_object_bank_web.py --npz vn_object_bank_v2.npz --meta vn_object_bank_v2_meta.json

Objects come from train_clear scenes only (no leakage into the rain test split), as in NB1.
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
from fast_nuscenes import FastNuScenes  # noqa: E402
from wave1_NB1_data_factory import SUBSET_DIR, VN_CLASS_MAP  # noqa: E402

MAX_PER_CLASS = {"motorbike": 800, "pedestrian": 800, "car": 800}
MAX_PER_BIN = 160  # per class per 5 m range bin (3-45 m -> 9 bins)
MIN_PTS = {"motorbike": 20, "pedestrian": 15, "car": 15}
RANGE = (3.0, 45.0)


def ground_under(pts: np.ndarray, b: dict, in_box: np.ndarray) -> float:
    """Local ground height: low percentile of the returns around the footprint (outside the box)."""
    r = max(b["dx"], b["dy"]) / 2 + 1.5
    near = (np.hypot(pts[:, 0] - b["cx"], pts[:, 1] - b["cy"]) < r) & ~in_box
    z = pts[near, 2]
    z = z[z < b["cz"]]  # below the box centre
    return float(np.percentile(z, 10)) if len(z) >= 5 else float(b["cz"] - b["dz"] / 2)


def main() -> None:
    nusc = FastNuScenes(SUBSET_DIR, version="v1.0-trainval")
    splits = json.loads((SUBSET_DIR / "splits.json").read_text(encoding="utf-8"))
    train_tokens = {s["token"] for s in splits["train_clear"]}

    arrays: dict[str, np.ndarray] = {}
    meta: dict[str, list] = {c: [] for c in MAX_PER_CLASS}
    per_bin: dict[tuple[str, int], int] = {}

    for sc in nusc.scenes:
        if sc["token"] not in train_tokens:
            continue
        tok = sc["first_sample_token"]
        while tok:
            res = nusc.load_lidar_and_boxes(tok, VN_CLASS_MAP, max_xy=46.0)
            sd = nusc.sample_lidar.get(tok)
            if res is not None and sd is not None:
                pts, boxes = res
                raw = np.fromfile(nusc.dataroot / sd["filename"], dtype=np.float32).reshape(-1, 5)
                ring = raw[:, 4]
                for b in boxes:
                    cls = b["class"]
                    if len(meta[cls]) >= MAX_PER_CLASS[cls]:
                        continue
                    rng = float(np.hypot(b["cx"], b["cy"]))
                    if not RANGE[0] <= rng <= RANGE[1]:
                        continue
                    key = (cls, int(rng // 5))
                    if per_bin.get(key, 0) >= MAX_PER_BIN:
                        continue
                    c = np.array([b["cx"], b["cy"], b["cz"]], dtype=np.float32)
                    rel = pts[:, :3] - c
                    cy_, sy_ = np.cos(-b["yaw"]), np.sin(-b["yaw"])
                    rx = rel[:, 0] * cy_ - rel[:, 1] * sy_
                    ry = rel[:, 0] * sy_ + rel[:, 1] * cy_
                    m = (np.abs(rx) <= b["dx"] / 2) & (np.abs(ry) <= b["dy"] / 2) & (np.abs(rel[:, 2]) <= b["dz"] / 2)
                    if m.sum() < MIN_PTS[cls]:
                        continue
                    i = len(meta[cls])
                    local = np.c_[rel[m], pts[m, 3], ring[m]].astype(np.float32)  # x, y, z (centre-relative), intensity, ring
                    arrays[f"{cls}_{i}"] = local
                    meta[cls].append({
                        "id": b["id"],
                        "class": cls,
                        "sample_token": tok,
                        "cx": round(b["cx"], 4), "cy": round(b["cy"], 4), "cz": round(b["cz"], 4),
                        "dx": b["dx"], "dy": b["dy"], "dz": b["dz"],
                        "orig_yaw": b["yaw"],
                        "orig_range": round(rng, 3),
                        "ground_z": round(ground_under(pts, b, m), 3),
                        "num_points": int(m.sum()),
                    })
                    per_bin[key] = per_bin.get(key, 0) + 1
            tok = nusc.samples[tok]["next"]
            if all(len(meta[c]) >= MAX_PER_CLASS[c] for c in MAX_PER_CLASS):
                break
        if all(len(meta[c]) >= MAX_PER_CLASS[c] for c in MAX_PER_CLASS):
            break

    np.savez_compressed(SUBSET_DIR / "vn_object_bank_v2.npz", **arrays)
    (SUBSET_DIR / "vn_object_bank_v2_meta.json").write_text(json.dumps(meta, indent=1), encoding="utf-8")
    print({c: len(v) for c, v in meta.items()})
    print("per 5 m bin:", dict(sorted(per_bin.items())))


if __name__ == "__main__":
    main()
