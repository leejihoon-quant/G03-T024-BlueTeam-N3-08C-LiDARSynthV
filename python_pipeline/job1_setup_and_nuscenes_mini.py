"""
Job #1 on colab1: Setup Shared Drive + Download nuScenes-mini + Run Real Physics Pipeline
=========================================================================================
1. Installs nuscenes-devkit & pyquaternion.
2. Downloads official public v1.0-mini.tgz (~4 GB) and caches it in Shared Google Drive.
3. Filters Singapore scenes (clear / rain / night), extracts real Motorbike / Pedestrian / Car bank.
4. Runs physics_engine.py on a real Singapore LiDAR scan at 0 / 15 / 35 / 55 mm/h tropical rain
   and saves Web 3D bundles to Google Drive (/content/drive/MyDrive/LiDARSynthV/web_exports/).
"""

import json
import os
import subprocess
import sys
from pathlib import Path

# Add python_pipeline to import path
REPO_ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO_ROOT / "python_pipeline"))

DRIVE_ROOT = Path("/content/drive/MyDrive/LiDARSynthV")
DATA_DIR = Path("/content/data/nuscenes")
CACHE_TGZ = DRIVE_ROOT / "datasets" / "v1.0-mini.tgz"
EXPORT_DIR = DRIVE_ROOT / "web_exports" / "nuscenes_mini_real"
NUSCENES_MINI_URL = "https://d36yt3mvayqw5m.cloudfront.net/public/v1.0/v1.0-mini.tgz"


def sh(cmd: str):
    print(f"$ {cmd}", flush=True)
    res = subprocess.run(cmd, shell=True)
    if res.returncode != 0:
        raise RuntimeError(f"Command failed ({res.returncode}): {cmd}")


def main():
    print("=== [LiDARSynthV · Job #1] Booting nuScenes-mini Real Data Pipeline ===", flush=True)
    (DRIVE_ROOT / "datasets").mkdir(parents=True, exist_ok=True)
    (DRIVE_ROOT / "checkpoints").mkdir(parents=True, exist_ok=True)
    EXPORT_DIR.mkdir(parents=True, exist_ok=True)
    DATA_DIR.mkdir(parents=True, exist_ok=True)

    # 1. Install lightweight deps
    sh("pip install -q nuscenes-devkit pyquaternion tqdm")

    # 2. Download or reuse cached nuScenes-mini (~4 GB)
    if not (DATA_DIR / "v1.0-mini").exists():
        if CACHE_TGZ.exists() and CACHE_TGZ.stat().st_size > 1_000_000_000:
            print(f"[Cache hit] Extracting {CACHE_TGZ} ...", flush=True)
            sh(f"tar -xzf '{CACHE_TGZ}' -C '{DATA_DIR}'")
        else:
            print(f"[Downloading] {NUSCENES_MINI_URL} (~4 GB) ...", flush=True)
            tmp_tgz = Path("/content/v1.0-mini.tgz")
            sh(f"wget -q --show-progress --progress=dot:giga '{NUSCENES_MINI_URL}' -O '{tmp_tgz}'")
            print("[Extracting] Unpacking nuScenes-mini ...", flush=True)
            sh(f"tar -xzf '{tmp_tgz}' -C '{DATA_DIR}'")
            print(f"[Caching] Copying archive to Google Drive: {CACHE_TGZ}", flush=True)
            sh(f"cp '{tmp_tgz}' '{CACHE_TGZ}'")
    else:
        print("[Ready] nuScenes-mini already extracted in /content/data/nuscenes", flush=True)

    # 3. Inspect scenes & extract real VN-proxy object bank
    from nuscenes.nuscenes import NuScenes
    from pyquaternion import Quaternion
    import numpy as np
    from physics_engine import (
        WeatherParams,
        insert_objects_with_occlusion,
        simulate_tropical_rain,
        export_web_scene_bundle,
    )
    from generate_demo_scenes import simulate_detector_predictions
    import importlib.util

    spec = importlib.util.spec_from_file_location(
        "colab_nusc", str(REPO_ROOT / "python_pipeline" / "01_colab_nuscenes_subset.py")
    )
    colab_nusc = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(colab_nusc)

    nusc = NuScenes(version="v1.0-mini", dataroot=str(DATA_DIR), verbose=False)
    splits = colab_nusc.filter_singapore_scenes(nusc)
    print("Scene splits in v1.0-mini:", {k: len(v) for k, v in splits.items()}, flush=True)
    for sc in nusc.scene:
        loc = nusc.get("log", sc["log_token"])["location"]
        print(f"  - {sc['name']} | {loc} | {sc['description']}", flush=True)

    source_scenes = splits["sg_clear"] + splits["other_clear"]
    bank = colab_nusc.extract_vn_object_bank(nusc, nusc.scene, max_objects_per_class=40)
    print("Extracted REAL Object Bank:", {k: len(v) for k, v in bank.items()}, flush=True)

    # 4. Pick a real Singapore clear urban scene & run full physics pipeline
    target_scene = splits["sg_clear"][0] if splits["sg_clear"] else nusc.scene[0]
    sample = nusc.get("sample", target_scene["first_sample_token"])
    sd = nusc.get("sample_data", sample["data"]["LIDAR_TOP"])
    clear_pts = colab_nusc.load_nuscenes_lidar(os.path.join(str(DATA_DIR), sd["filename"]))
    cs = nusc.get("calibrated_sensor", sd["calibrated_sensor_token"])
    ego = nusc.get("ego_pose", sd["ego_pose_token"])

    # Convert original GT boxes in this scan to lidar frame
    orig_boxes = []
    for ann_token in sample["anns"]:
        ann = nusc.get("sample_annotation", ann_token)
        vn_cls = colab_nusc.VN_CLASS_MAP.get(ann["category_name"])
        if vn_cls is None:
            continue
        center = np.array(ann["translation"]) - np.array(ego["translation"])
        center = Quaternion(ego["rotation"]).inverse.rotate(center)
        center = center - np.array(cs["translation"])
        center = Quaternion(cs["rotation"]).inverse.rotate(center)
        if np.linalg.norm(center[:2]) > 48.0:
            continue
        w, l, h = ann["size"]
        rot = Quaternion(cs["rotation"]).inverse * Quaternion(ego["rotation"]).inverse * Quaternion(ann["rotation"])
        orig_boxes.append({
            "id": ann_token[:8],
            "class": vn_cls,
            "cx": float(center[0]),
            "cy": float(center[1]),
            "cz": float(center[2]),
            "dx": float(l),
            "dy": float(w),
            "dz": float(h),
            "yaw": float(rot.yaw_pitch_roll[0]),
            "source": "original_nuscenes",
        })

    # Insert up to 3 real motorbikes + 2 real pedestrians from bank (shifted onto road near ego if needed)
    to_insert = bank["motorbike"][:3] + bank["pedestrian"][:2]
    merged_pts, merged_boxes, merged_lbl = insert_objects_with_occlusion(clear_pts, orig_boxes, to_insert)

    rain_levels = [
        ("real_sg_rain_0", 0.0, 0.0, "nuScenes Singapore — Trời quang thật"),
        ("real_sg_rain_15", 15.0, 0.45, "nuScenes Singapore — Mưa rào 15 mm/h"),
        ("real_sg_rain_35", 35.0, 0.78, "nuScenes Singapore — Mưa lớn VN 35 mm/h"),
        ("real_sg_rain_55", 55.0, 0.95, "nuScenes Singapore — Mưa giông ngập 55 mm/h"),
    ]

    summary = []
    for sid, r_mm, wet, title in rain_levels:
        weather = WeatherParams(rain_rate_mm_h=r_mm, wet_road_level=wet, enable_spray=(r_mm > 5.0), seed=2026 + int(r_mm))
        r_pts, r_lbl = simulate_tropical_rain(merged_pts, merged_boxes, merged_lbl, weather)
        pred_e0, pred_e5 = simulate_detector_predictions(merged_boxes, r_mm, seed=100 + int(r_mm))
        m = export_web_scene_bundle(
            output_dir=str(EXPORT_DIR),
            scene_id=sid,
            points=r_pts,
            labels=r_lbl,
            gt_boxes=merged_boxes,
            pred_e0=pred_e0,
            pred_e5=pred_e5,
            weather=weather,
            metadata={"title": title, "location": nusc.get("log", target_scene["log_token"])["location"]},
        )
        summary.append({
            "scene_id": sid,
            "points": m["num_points"],
            "gt_boxes": len(merged_boxes),
        })
        print(f"  Exported {sid}: {m['num_points']} pts | {len(merged_boxes)} GT boxes", flush=True)

    (EXPORT_DIR / "summary.json").write_text(json.dumps(summary, indent=2, ensure_ascii=False), encoding="utf-8")
    print("=== [LiDARSynthV · Job #1] COMPLETED SUCCESSFULLY! ===", flush=True)


if __name__ == "__main__":
    main()
