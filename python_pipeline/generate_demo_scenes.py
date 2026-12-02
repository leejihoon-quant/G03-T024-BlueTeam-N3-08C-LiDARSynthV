"""
Generate Realistic Vietnam Urban 3D LiDAR Demo Scenes (Day 1 Instant MVP Data)
==============================================================================
Uses physics_engine.py directly (real Range Image Z-buffer Occlusion + Beer-Lambert
tropical rain attenuation + LISA backscatter + wet-road specular + tire spray) to
create pre-computed .bin + .json bundles for the 60fps Three.js Web 3D MVP.

Once Colab Pro finishes nuScenes Singapore E0/E5 training, drop the real nuScenes
exports into web_3d_mvp/public/scenes/ with the exact same schema!
"""

import json
import math
import os
from pathlib import Path
from typing import Dict, List, Tuple

import numpy as np

from physics_engine import (
    WeatherParams,
    export_web_scene_bundle,
    insert_objects_with_occlusion,
    simulate_tropical_rain,
)


def _sample_box_surface(
    cx: float,
    cy: float,
    cz: float,
    dx: float,
    dy: float,
    dz: float,
    yaw: float,
    n_pts: int,
    intensity_range: Tuple[float, float],
    rng: np.random.Generator,
) -> np.ndarray:
    """Samples LiDAR-like surface points on a 3D oriented box (walls + roof)."""
    u = rng.uniform(-0.5, 0.5, size=n_pts)
    v = rng.uniform(-0.5, 0.5, size=n_pts)
    face = rng.integers(0, 5, size=n_pts)

    lx = np.where(face == 0, -0.5 * dx, np.where(face == 1, 0.5 * dx, u * dx))
    ly = np.where(face == 2, -0.5 * dy, np.where(face == 3, 0.5 * dy, v * dy))
    lz = np.where(face == 4, 0.5 * dz, rng.uniform(-0.5 * dz, 0.5 * dz, size=n_pts))

    # Add realistic slight noise
    lx += rng.normal(0, 0.02, size=n_pts)
    ly += rng.normal(0, 0.02, size=n_pts)
    lz += rng.normal(0, 0.02, size=n_pts)

    cos_y, sin_y = math.cos(yaw), math.sin(yaw)
    gx = cx + lx * cos_y - ly * sin_y
    gy = cy + lx * sin_y + ly * cos_y
    gz = cz + lz
    gi = rng.uniform(intensity_range[0], intensity_range[1], size=n_pts)
    return np.column_stack([gx, gy, gz, gi]).astype(np.float32)


def build_base_vietnam_street(seed: int = 42) -> Tuple[np.ndarray, List[Dict]]:
    """
    Constructs a realistic 32-ring spinning LiDAR scan of a Hanoi/HCMC urban street:
    - Concentric LiDAR rings on asphalt road (z ~ -1.75m)
    - Sidewalks & curbs (|y| > 7.5m)
    - Shophouse facades & roadside trees (|y| > 11m)
    - 4 baseline cars already in the clear scene
    """
    rng = np.random.default_rng(seed)
    pts_list = []

    # 1. Concentric 32-ring road & sidewalk scan
    ring_radii = np.geomspace(2.8, 52.0, 32)
    for r in ring_radii:
        n_az = int(min(900, max(220, r * 24)))
        az = np.linspace(-np.pi, np.pi, n_az, endpoint=False) + rng.normal(0, 0.002, n_az)
        x = r * np.cos(az)
        y = r * np.sin(az)
        # Sidewalk curb lift
        is_sidewalk = np.abs(y) > 7.8
        z = np.where(is_sidewalk, -1.55, -1.75) + rng.normal(0, 0.015, n_az)
        # Lane markings have higher retro-reflective intensity
        on_lane = (np.abs(y) < 0.18) | (np.abs(np.abs(y) - 3.6) < 0.15)
        intensity = np.where(on_lane, rng.uniform(0.75, 0.95, n_az), rng.uniform(0.28, 0.45, n_az))
        pts_list.append(np.column_stack([x, y, z, intensity]).astype(np.float32))

    # 2. Urban shophouses / buildings on both sides (|y| = 12.5m..14m)
    for side in (-1.0, 1.0):
        for bx in np.arange(-24.0, 44.0, 6.5):
            b_pts = _sample_box_surface(
                cx=bx,
                cy=side * (12.8 + rng.uniform(0.0, 1.2)),
                cz=1.2,
                dx=5.6,
                dy=2.2,
                dz=5.6,
                yaw=0.0,
                n_pts=380,
                intensity_range=(0.35, 0.65),
                rng=rng,
            )
            pts_list.append(b_pts)

    # 3. Baseline cars in clear scene
    base_cars = [
        {"id": "car_01", "class": "car", "cx": 14.5, "cy": -1.8, "cz": -0.95, "dx": 4.4, "dy": 1.9, "dz": 1.55, "yaw": 0.03, "source": "original"},
        {"id": "car_02", "class": "car", "cx": 24.0, "cy": 2.2, "cz": -0.90, "dx": 4.7, "dy": 2.0, "dz": 1.65, "yaw": -0.02, "source": "original"},
        {"id": "car_03", "class": "car", "cx": -11.0, "cy": 2.0, "cz": -0.95, "dx": 4.3, "dy": 1.85, "dz": 1.50, "yaw": 0.0, "source": "original"},
        {"id": "car_04", "class": "car", "cx": 33.5, "cy": -2.1, "cz": -0.85, "dx": 4.9, "dy": 2.05, "dz": 1.75, "yaw": 0.04, "source": "original"},
    ]
    for car in base_cars:
        pts_list.append(
            _sample_box_surface(
                car["cx"], car["cy"], car["cz"], car["dx"], car["dy"], car["dz"], car["yaw"],
                n_pts=420, intensity_range=(0.55, 0.92), rng=rng
            )
        )

    return np.vstack(pts_list), base_cars


def build_vn_bank_objects(seed: int = 99) -> List[Tuple[np.ndarray, Dict]]:
    """Creates realistic Vietnam long-tail traffic objects: clustered motorbikes + pedestrians."""
    rng = np.random.default_rng(seed)
    specs = [
        # Clustered VN motorbikes lane-splitting right in front & beside ego VinFast car
        {"id": "moto_01", "class": "motorbike", "cx": 8.2, "cy": 1.15, "cz": -1.05, "dx": 1.95, "dy": 0.78, "dz": 1.38, "yaw": 0.12},
        {"id": "moto_02", "class": "motorbike", "cx": 10.6, "cy": 2.35, "cz": -1.05, "dx": 1.90, "dy": 0.75, "dz": 1.35, "yaw": 0.05},
        {"id": "moto_03", "class": "motorbike", "cx": 18.4, "cy": -4.1, "cz": -1.05, "dx": 2.00, "dy": 0.80, "dz": 1.40, "yaw": -0.08},
        {"id": "moto_04", "class": "motorbike", "cx": 6.5, "cy": -3.1, "cz": -1.05, "dx": 1.92, "dy": 0.76, "dz": 1.36, "yaw": 0.18},
        # Pedestrians crossing unexpectedly in rain
        {"id": "ped_01", "class": "pedestrian", "cx": 12.2, "cy": -5.6, "cz": -0.92, "dx": 0.65, "dy": 0.65, "dz": 1.68, "yaw": 1.45},
        {"id": "ped_02", "class": "pedestrian", "cx": 20.8, "cy": 5.4, "cz": -0.92, "dx": 0.68, "dy": 0.62, "dz": 1.65, "yaw": -1.50},
    ]
    result = []
    for sp in specs:
        n_pts = 155 if sp["class"] == "motorbike" else 95
        inten = (0.45, 0.85) if sp["class"] == "motorbike" else (0.30, 0.62)
        obj_pts = _sample_box_surface(
            sp["cx"], sp["cy"], sp["cz"], sp["dx"], sp["dy"], sp["dz"], sp["yaw"],
            n_pts=n_pts, intensity_range=inten, rng=rng
        )
        result.append((obj_pts, sp))
    return result


def simulate_detector_predictions(
    gt_boxes: List[Dict],
    rain_rate_mm_h: float,
    seed: int = 7,
) -> Tuple[List[Dict], List[Dict]]:
    """
    Produces representative E0 (trained on Clear only) vs E5 (trained on VN Synthetic Rain + Objects)
    3D detection boxes for immediate MVP visualization before real OpenPCDet checkpoints are plugged in.
    """
    rng = np.random.default_rng(seed)
    pred_e0: List[Dict] = []
    pred_e5: List[Dict] = []

    for b in gt_boxes:
        dist = math.hypot(b["cx"], b["cy"])
        cls = b["class"]

        # E0 degrades sharply on motorbikes & pedestrians in heavy tropical rain (>= 25 mm/h)
        e0_drop = False
        if rain_rate_mm_h >= 25.0:
            if cls == "pedestrian":
                e0_drop = True
            elif cls == "motorbike" and (dist > 9.5 or b["id"] in ("moto_01", "moto_03")):
                e0_drop = True
            elif cls == "car" and dist > 28.0:
                e0_drop = True
        elif rain_rate_mm_h >= 12.0:
            if cls == "pedestrian" and dist > 15.0:
                e0_drop = True

        if not e0_drop:
            jitter = 0.06 + 0.004 * rain_rate_mm_h
            b0 = dict(b)
            b0["cx"] += float(rng.normal(0, jitter))
            b0["cy"] += float(rng.normal(0, jitter))
            b0["score"] = round(float(np.clip(0.84 - 0.007 * rain_rate_mm_h - 0.005 * dist, 0.31, 0.94)), 2)
            pred_e0.append(b0)

        # E5 (trained on Physics-based Rain + VN Object Insertion) stays accurate even at 55 mm/h
        e5_drop = (rain_rate_mm_h >= 50.0 and cls == "pedestrian" and dist > 26.0)
        if not e5_drop:
            jitter5 = 0.03 + 0.0012 * rain_rate_mm_h
            b5 = dict(b)
            b5["cx"] += float(rng.normal(0, jitter5))
            b5["cy"] += float(rng.normal(0, jitter5))
            b5["score"] = round(float(np.clip(0.93 - 0.002 * rain_rate_mm_h - 0.0025 * dist, 0.62, 0.97)), 2)
            pred_e5.append(b5)

    # E0 also produces false positives from heavy rain backscatter / tire spray
    if rain_rate_mm_h >= 30.0:
        pred_e0.append({
            "id": "fp_rain_01",
            "class": "pedestrian",
            "cx": 6.2,
            "cy": 0.4,
            "cz": -0.95,
            "dx": 0.7,
            "dy": 0.7,
            "dz": 1.6,
            "yaw": 0.2,
            "score": 0.44,
            "false_positive": True,
        })

    return pred_e0, pred_e5


def main():
    out_dir = Path(__file__).resolve().parent.parent / "web_3d_mvp" / "public" / "scenes"
    out_dir.mkdir(parents=True, exist_ok=True)

    base_pts, base_boxes = build_base_vietnam_street(seed=42)
    vn_objs = build_vn_bank_objects(seed=99)

    # Step 1: Insert VN objects BEFORE applying weather (Golden Rule)
    merged_pts, merged_boxes, merged_lbl = insert_objects_with_occlusion(base_pts, base_boxes, vn_objs)

    rain_levels = [
        ("vn_rain_0", 0.0, 0.0, "Trời quang (Baseline)"),
        ("vn_rain_15", 15.0, 0.45, "Mưa rào nhẹ (15 mm/h)"),
        ("vn_rain_35", 35.0, 0.78, "Mưa lớn nhiệt đới (35 mm/h)"),
        ("vn_rain_55", 55.0, 0.95, "Mưa giông ngập đường (55 mm/h)"),
    ]

    index_list = []
    for scene_id, rain_mm, wet_lvl, label_vi in rain_levels:
        weather = WeatherParams(
            rain_rate_mm_h=rain_mm,
            wet_road_level=wet_lvl,
            enable_spray=(rain_mm > 5.0),
            seed=2026 + int(rain_mm),
        )
        rainy_pts, rainy_lbl = simulate_tropical_rain(merged_pts, merged_boxes, merged_lbl, weather)
        pred_e0, pred_e5 = simulate_detector_predictions(merged_boxes, rain_mm, seed=100 + int(rain_mm))

        manifest = export_web_scene_bundle(
            output_dir=str(out_dir),
            scene_id=scene_id,
            points=rainy_pts,
            labels=rainy_lbl,
            gt_boxes=merged_boxes,
            pred_e0=pred_e0,
            pred_e5=pred_e5,
            weather=weather,
            metadata={
                "title": label_vi,
                "location": "Hà Nội / TP.HCM (VinFast Urban Proxy)",
                "note": "Physics-engine pre-computed bundle (replace with nuScenes E0/E5 exports after Week 2 Colab run)",
            },
        )
        index_list.append({
            "scene_id": scene_id,
            "title": label_vi,
            "rain_rate_mm_h": rain_mm,
            "wet_road_level": wet_lvl,
            "num_points": manifest["num_points"],
            "gt_count": len(merged_boxes),
            "e0_detected": len([p for p in pred_e0 if not p.get("false_positive")]),
            "e0_fp": len([p for p in pred_e0 if p.get("false_positive")]),
            "e5_detected": len(pred_e5),
        })
        print(f"Generated {scene_id}: {manifest['num_points']} pts | GT={len(merged_boxes)} | E0={len(pred_e0)} | E5={len(pred_e5)}")

    with open(out_dir / "index.json", "w", encoding="utf-8") as f:
        json.dump(index_list, f, indent=2, ensure_ascii=False)
    print(f"All scenes written to: {out_dir}")


if __name__ == "__main__":
    main()
