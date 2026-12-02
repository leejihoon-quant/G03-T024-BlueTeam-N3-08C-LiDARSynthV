"""
Google Colab Pro #1 — nuScenes Singapore Subset Builder & Synthetic Data Generator
===================================================================================
Run this script in Google Colab Pro #1 (T4/L4 GPU or High-RAM CPU) to:
1. Load nuScenes-mini (instant Day 1 test) or filtered nuScenes Singapore scenes.
2. Separate Clear vs Real-Rain/Night scenes (avoiding Snow; focusing on SE Asia urban traffic).
3. Extract a Vietnam-focused Object Bank (motorcycle, pedestrian, car).
4. Generate E3 (+Tropical Rain) and E5 (+VN Object Insertion + Tropical Rain) augmented scans.
5. Export lightweight binary scenes (.bin + .json) for the Next.js/Three.js Web 3D MVP.

Colab Setup Cell:
    !pip install -q nuscenes-devkit pyquaternion numpy tqdm
"""

import os
import json
import numpy as np
from pathlib import Path
from typing import List, Dict, Tuple

from physics_engine import (
    WeatherParams,
    insert_objects_with_occlusion,
    simulate_tropical_rain,
    export_web_scene_bundle,
)

# Map nuScenes fine-grained classes -> 3 core Vietnam MVP classes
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


def load_nuscenes_lidar(lidar_path: str) -> np.ndarray:
    """Loads nuScenes .pcd.bin (Nx5 float32: x, y, z, intensity, ring) -> Nx4 [x, y, z, norm_intensity]."""
    raw = np.fromfile(lidar_path, dtype=np.float32).reshape(-1, 5)
    pts = raw[:, :4].copy()
    pts[:, 3] = np.clip(pts[:, 3] / 255.0, 0.0, 1.0)
    return pts


def filter_singapore_scenes(nusc) -> Dict[str, List]:
    """Splits nuScenes scenes into Singapore Clear, Singapore Rain, and Night."""
    splits = {"sg_clear": [], "sg_rain": [], "sg_night": [], "other_clear": []}
    for scene in nusc.scene:
        log = nusc.get("log", scene["log_token"])
        location = log["location"].lower()
        desc = scene["description"].lower()
        is_sg = "singapore" in location
        is_rain = "rain" in desc or "wet" in desc
        is_night = "night" in desc

        if is_sg and is_rain:
            splits["sg_rain"].append(scene)
        elif is_sg and is_night:
            splits["sg_night"].append(scene)
        elif is_sg:
            splits["sg_clear"].append(scene)
        elif not is_rain:
            splits["other_clear"].append(scene)
    return splits


def extract_vn_object_bank(nusc, scenes: List, max_objects_per_class: int = 80) -> Dict[str, List[Tuple[np.ndarray, Dict]]]:
    """Crops real LiDAR point clusters for motorbike, pedestrian, car from clear scenes."""
    from pyquaternion import Quaternion

    bank: Dict[str, List[Tuple[np.ndarray, Dict]]] = {"motorbike": [], "pedestrian": [], "car": []}

    for scene in scenes:
        sample_token = scene["first_sample_token"]
        while sample_token:
            sample = nusc.get("sample", sample_token)
            sd = nusc.get("sample_data", sample["data"]["LIDAR_TOP"])
            pts = load_nuscenes_lidar(os.path.join(nusc.dataroot, sd["filename"]))
            cs = nusc.get("calibrated_sensor", sd["calibrated_sensor_token"])
            ego = nusc.get("ego_pose", sd["ego_pose_token"])

            for ann_token in sample["anns"]:
                ann = nusc.get("sample_annotation", ann_token)
                vn_cls = VN_CLASS_MAP.get(ann["category_name"])
                if vn_cls is None or len(bank[vn_cls]) >= max_objects_per_class:
                    continue

                # Transform box center from global -> ego -> lidar frame
                center = np.array(ann["translation"]) - np.array(ego["translation"])
                center = Quaternion(ego["rotation"]).inverse.rotate(center)
                center = center - np.array(cs["translation"])
                center = Quaternion(cs["rotation"]).inverse.rotate(center)

                w, l, h = ann["size"]  # nuScenes order: width, length, height
                rot = Quaternion(cs["rotation"]).inverse * Quaternion(ego["rotation"]).inverse * Quaternion(ann["rotation"])
                yaw = rot.yaw_pitch_roll[0]

                # Crop points inside bounding box
                rel = pts[:, :3] - center
                cos_y, sin_y = np.cos(-yaw), np.sin(-yaw)
                rx = rel[:, 0] * cos_y - rel[:, 1] * sin_y
                ry = rel[:, 0] * sin_y + rel[:, 1] * cos_y
                rz = rel[:, 2]
                in_box = (np.abs(rx) <= l / 2) & (np.abs(ry) <= w / 2) & (np.abs(rz) <= h / 2)
                obj_pts = pts[in_box]

                if len(obj_pts) >= (18 if vn_cls == "motorbike" else 12):
                    box_dict = {
                        "id": ann_token[:8],
                        "class": vn_cls,
                        "cx": float(center[0]),
                        "cy": float(center[1]),
                        "cz": float(center[2]),
                        "dx": float(l),
                        "dy": float(w),
                        "dz": float(h),
                        "yaw": float(yaw),
                    }
                    bank[vn_cls].append((obj_pts, box_dict))

            sample_token = sample["next"]
            if all(len(v) >= max_objects_per_class for v in bank.values()):
                return bank
    return bank


def run_colab_pipeline(dataroot: str = "/content/data/nuscenes", version: str = "v1.0-mini", out_dir: str = "/content/output_e5"):
    from nuscenes.nuscenes import NuScenes

    print(f"[1/4] Loading NuScenes ({version}) from {dataroot} ...")
    nusc = NuScenes(version=version, dataroot=dataroot, verbose=False)
    splits = filter_singapore_scenes(nusc)
    print({k: len(v) for k, v in splits.items()})

    source_scenes = splits["sg_clear"] + splits["other_clear"]
    print("[2/4] Extracting Vietnam Object Bank (motorbike / pedestrian / car) ...")
    bank = extract_vn_object_bank(nusc, source_scenes, max_objects_per_class=40)
    print({k: len(v) for k, v in bank.items()})

    print("[3/4] Generating E5 augmented sample (Inserted VN Motorbikes + 35 mm/h Tropical Rain) ...")
    if not source_scenes:
        print("No clear scenes found.")
        return

    first_scene = source_scenes[0]
    sample = nusc.get("sample", first_scene["first_sample_token"])
    sd = nusc.get("sample_data", sample["data"]["LIDAR_TOP"])
    clear_pts = load_nuscenes_lidar(os.path.join(dataroot, sd["filename"]))

    # Insert up to 3 motorbikes + 2 pedestrians from bank
    to_insert = bank["motorbike"][:3] + bank["pedestrian"][:2]
    merged_pts, merged_boxes, merged_lbl = insert_objects_with_occlusion(clear_pts, [], to_insert)

    weather = WeatherParams(rain_rate_mm_h=35.0, wet_road_level=0.75, enable_spray=True, seed=2026)
    rainy_pts, rainy_lbl = simulate_tropical_rain(merged_pts, merged_boxes, merged_lbl, weather)

    os.makedirs(out_dir, exist_ok=True)
    export_web_scene_bundle(
        output_dir=out_dir,
        scene_id="nuscenes_sg_e5_rain35",
        points=rainy_pts,
        labels=rainy_lbl,
        gt_boxes=merged_boxes,
        pred_e0=[],  # Populate after OpenPCDet E0 inference
        pred_e5=[],  # Populate after OpenPCDet E5 inference
        weather=weather,
        metadata={"dataset": version, "location": "Singapore (VN Proxy)"},
    )
    print(f"[4/4] Done! Exported Web 3D bundle to {out_dir}")


if __name__ == "__main__":
    run_colab_pipeline()
