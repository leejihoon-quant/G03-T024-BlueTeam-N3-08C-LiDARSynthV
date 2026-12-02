"""
NB1 (Wave 1) — LiDARSynthV Data Factory & Real Vietnam Object Bank
==================================================================
100% Automated, NO LOGIN REQUIRED!
Downloads official public nuScenes metadata + LiDAR-only blobs (parts 01 & 02 ~27 GB total),
extracts ONLY LiDAR keyframes (samples/LIDAR_TOP) to keep Shared Google Drive compact (~3 GB),
splits scenes into Train-Clear / Val-Rain / Test-Rain / Test-Clear (prioritizing Singapore),
and builds a large REAL Vietnam Object Bank (up to 500 motorbikes, 500 pedestrians, 500 cars).

Outputs in /content/drive/MyDrive/LiDARSynthV/subset_vn/:
  - v1.0-trainval/          (metadata JSONs)
  - samples/LIDAR_TOP/      (compact LiDAR keyframe .pcd.bin files)
  - splits.json             (scene splits: train_clear, val_rain, test_rain, test_clear)
  - vn_object_bank.npz      (cropped real motorbike/pedestrian/car point clouds + boxes)
  - nb1_data_report.json    (summary statistics for Gate 1 review)
"""

import json
import os
import subprocess
import sys
import tarfile
from pathlib import Path
from typing import Dict, List

import numpy as np

REPO_ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO_ROOT / "python_pipeline"))

DRIVE_ROOT = Path("/content/drive/MyDrive/LiDARSynthV")
SUBSET_DIR = DRIVE_ROOT / "subset_vn"
LOCAL_WORK = Path("/content/nuscenes_build")

BASE_URL = "https://d36yt3mvayqw5m.cloudfront.net/public/v1.0"
META_FILE = "v1.0-trainval_meta.tgz"
# 2 LiDAR-only parts (~13.75 GB each) -> ~170 real scenes, rich Singapore rain/night/motorbikes
LIDAR_PARTS = [
    "v1.0-trainval01_blobs_lidar.tgz",
    "v1.0-trainval02_blobs_lidar.tgz",
]

VN_CLASS_MAP = {
    "vehicle.car": "car",
    "vehicle.motorcycle": "motorbike",
    "vehicle.bicycle": "motorbike",
    "human.pedestrian.adult": "pedestrian",
    "human.pedestrian.child": "pedestrian",
    "human.pedestrian.construction_worker": "pedestrian",
    "vehicle.truck": "car",
    "vehicle.bus.rigid": "car",
}


def sh(cmd: str):
    print(f"$ {cmd}", flush=True)
    res = subprocess.run(cmd, shell=True)
    if res.returncode != 0:
        raise RuntimeError(f"Command failed ({res.returncode}): {cmd}")


def extract_keyframes_only(tgz_path: Path, dest_dir: Path) -> int:
    """Extracts ONLY samples/LIDAR_TOP/*.pcd.bin (skips 10Hz sweeps -> saves ~85% Drive space)."""
    extracted = 0
    with tarfile.open(tgz_path, "r:gz") as tf:
        members = [m for m in tf.getmembers() if m.name.startswith("samples/LIDAR_TOP/") and m.name.endswith(".pcd.bin")]
        print(f"  Found {len(members)} LiDAR keyframes in {tgz_path.name}, extracting...", flush=True)
        for m in members:
            target = dest_dir / m.name
            if not target.exists():
                tf.extract(m, path=dest_dir)
                extracted += 1
    return extracted


def main():
    print("=== [LiDARSynthV · NB1] Starting Automated Data Factory (Zero-Pip FastLoader) ===", flush=True)

    SUBSET_DIR.mkdir(parents=True, exist_ok=True)
    LOCAL_WORK.mkdir(parents=True, exist_ok=True)

    # 1. Download & extract metadata (~461 MB)
    if not (SUBSET_DIR / "v1.0-trainval" / "scene.json").exists():
        meta_tgz = LOCAL_WORK / META_FILE
        sh(f"wget -q --show-progress --progress=dot:giga '{BASE_URL}/{META_FILE}' -O '{meta_tgz}'")
        print("[NB1] Extracting metadata to Google Drive...", flush=True)
        sh(f"tar -xzf '{meta_tgz}' -C '{SUBSET_DIR}'")
        meta_tgz.unlink(missing_ok=True)
    else:
        print("[NB1] Metadata v1.0-trainval already present in Drive.", flush=True)

    # 2. Download LiDAR-only parts & extract ONLY samples/LIDAR_TOP keyframes
    total_extracted = 0
    for part in LIDAR_PARTS:
        marker = SUBSET_DIR / f".done_{part}"
        if marker.exists():
            print(f"[NB1] Skipping already extracted part: {part}", flush=True)
            continue
        part_tgz = LOCAL_WORK / part
        print(f"[NB1] Downloading {part} (~13.75 GB)...", flush=True)
        sh(f"wget -q --show-progress --progress=dot:giga '{BASE_URL}/{part}' -O '{part_tgz}'")
        n = extract_keyframes_only(part_tgz, SUBSET_DIR)
        total_extracted += n
        part_tgz.unlink(missing_ok=True)  # Free local Colab SSD immediately
        marker.write_text(f"extracted={n}\n", encoding="utf-8")
        print(f"[NB1] Finished {part}: +{n} keyframes saved to Drive.", flush=True)

    # 3. Inspect available scenes & build clean Train/Val/Test splits using zero-pip FastNuScenes
    from fast_nuscenes import FastNuScenes

    print("[NB1] Loading NuScenes metadata via FastNuScenes...", flush=True)
    nusc = FastNuScenes(SUBSET_DIR, version="v1.0-trainval")

    available_clear_sg = []
    available_clear_other = []
    available_rain_sg = []
    available_rain_other = []
    available_night_sg = []

    for sc in nusc.scenes:
        sd = nusc.sample_lidar.get(sc["first_sample_token"])
        if sd is None or not (SUBSET_DIR / sd["filename"]).exists():
            continue

        loc = nusc.get_scene_location(sc).lower()
        desc = sc["description"].lower()
        is_sg = "singapore" in loc
        is_rain = ("rain" in desc) or ("wet" in desc)
        is_night = "night" in desc

        info = {"token": sc["token"], "name": sc["name"], "location": loc, "description": sc["description"]}
        if is_sg and is_rain:
            available_rain_sg.append(info)
        elif is_rain:
            available_rain_other.append(info)
        elif is_sg and is_night:
            available_night_sg.append(info)
        elif is_sg:
            available_clear_sg.append(info)
        else:
            available_clear_other.append(info)

    # Hold out 15% of clear scenes for test_clear, split real rain/night scenes 40% val_rain / 60% test_rain
    all_clear = available_clear_sg + available_clear_other
    all_rain = available_rain_sg + available_rain_other + available_night_sg

    n_test_clear = max(4, int(0.15 * len(all_clear)))
    n_val_rain = max(2, int(0.4 * len(all_rain)))

    splits = {
        "train_clear": all_clear[n_test_clear:],
        "test_clear": all_clear[:n_test_clear],
        "val_rain": all_rain[:n_val_rain],
        "test_rain": all_rain[n_val_rain:],
    }
    (SUBSET_DIR / "splits.json").write_text(json.dumps(splits, indent=2, ensure_ascii=False), encoding="utf-8")
    print("[NB1] Splits summary:", {k: len(v) for k, v in splits.items()}, flush=True)

    # 4. Extract Real Vietnam Object Bank from train_clear ONLY (strictly no data leakage!)
    max_per_cls = {"motorbike": 500, "pedestrian": 500, "car": 500}
    bank_pts: Dict[str, List[np.ndarray]] = {"motorbike": [], "pedestrian": [], "car": []}
    bank_meta: Dict[str, List[Dict]] = {"motorbike": [], "pedestrian": [], "car": []}

    train_tokens = {s["token"] for s in splits["train_clear"]}
    print(f"[NB1] Extracting Real VN Object Bank from {len(train_tokens)} train_clear scenes...", flush=True)

    for sc in nusc.scenes:
        if sc["token"] not in train_tokens:
            continue
        tok = sc["first_sample_token"]
        while tok:
            res = nusc.load_lidar_and_boxes(tok, VN_CLASS_MAP, max_xy=46.0)
            if res is not None:
                pts, boxes = res
                for b in boxes:
                    vn_cls = b["class"]
                    if len(bank_meta[vn_cls]) >= max_per_cls[vn_cls]:
                        continue
                    rng_m = float(np.hypot(b["cx"], b["cy"]))
                    if rng_m < 3.0 or rng_m > 45.0:
                        continue
                    center = np.array([b["cx"], b["cy"], b["cz"]], dtype=np.float32)
                    rel = pts[:, :3] - center
                    cos_y, sin_y = np.cos(-b["yaw"]), np.sin(-b["yaw"])
                    rx = rel[:, 0] * cos_y - rel[:, 1] * sin_y
                    ry = rel[:, 0] * sin_y + rel[:, 1] * cos_y
                    rz = rel[:, 2]
                    in_box = (
                        (np.abs(rx) <= b["dx"] / 2)
                        & (np.abs(ry) <= b["dy"] / 2)
                        & (np.abs(rz) <= b["dz"] / 2)
                    )
                    obj_pts = pts[in_box]
                    min_pts = 20 if vn_cls == "motorbike" else 15
                    if len(obj_pts) >= min_pts:
                        local_pts = obj_pts.copy()
                        local_pts[:, :3] -= center
                        bank_pts[vn_cls].append(local_pts)
                        bank_meta[vn_cls].append({
                            "id": b["id"],
                            "class": vn_cls,
                            "orig_range": round(rng_m, 2),
                            "dx": b["dx"],
                            "dy": b["dy"],
                            "dz": b["dz"],
                            "orig_yaw": b["yaw"],
                            "num_points": int(len(obj_pts)),
                        })
            tok = nusc.samples[tok]["next"]
            if all(len(bank_meta[c]) >= max_per_cls[c] for c in max_per_cls):
                break
        if all(len(bank_meta[c]) >= max_per_cls[c] for c in max_per_cls):
            break

    # Save bank compactly
    npz_payload = {}
    for cls_name in ("motorbike", "pedestrian", "car"):
        for idx, arr in enumerate(bank_pts[cls_name]):
            npz_payload[f"{cls_name}_{idx}"] = arr
    np.savez_compressed(SUBSET_DIR / "vn_object_bank.npz", **npz_payload)
    (SUBSET_DIR / "vn_object_bank_meta.json").write_text(
        json.dumps(bank_meta, indent=2, ensure_ascii=False), encoding="utf-8"
    )

    report = {
        "lidar_parts_downloaded": LIDAR_PARTS,
        "keyframes_extracted_this_run": total_extracted,
        "scene_counts": {
            "sg_clear": len(available_clear_sg),
            "other_clear": len(available_clear_other),
            "sg_rain": len(available_rain_sg),
            "other_rain": len(available_rain_other),
            "sg_night": len(available_night_sg),
        },
        "splits": {k: len(v) for k, v in splits.items()},
        "vn_object_bank_counts": {k: len(v) for k, v in bank_meta.items()},
    }
    (SUBSET_DIR / "nb1_data_report.json").write_text(json.dumps(report, indent=2, ensure_ascii=False), encoding="utf-8")
    print("[NB1] DATA REPORT:", json.dumps(report, indent=2, ensure_ascii=False), flush=True)
    print("=== [LiDARSynthV · NB1] COMPLETED SUCCESSFULLY! ===", flush=True)


if __name__ == "__main__":
    main()
