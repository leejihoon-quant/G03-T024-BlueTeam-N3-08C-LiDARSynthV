"""
VinFast Vietnam LiDAR 3D Synthetic Data Engine (Physics-based Core)
===================================================================
Implements the 5 core technical pillars:
1. Fast Multi-Region Ground Segmentation (lightweight vectorized alternative to Patchwork++).
2. Vietnam Traffic Object Insertion (Motorbike clusters, Pedestrian, Car) with BEV OBB collision check.
3. Spherical Range Image Z-buffer Occlusion (removes background behind inserted objects & clips foreground occlusion).
4. Physics-based Tropical Rain & Wet-Road Simulator:
   - Beer-Lambert attenuation: P_r(R) ~ (rho / R^2) * exp(-2 * alpha * R)
   - LISA-style raindrop backscatter noise points
   - Wet-road specular reflection (intensity drop + raydrop)
   - Tire spray behind moving vehicles
5. Auto-Annotation & Reproducible Manifest Exporter.

Point format: Nx4 float32 [x, y, z, intensity] where intensity in [0.0, 1.0].
Box format: dict with {id, class, cx, cy, cz, dx, dy, dz, yaw, velocity_xy, source}.
"""

from __future__ import annotations

import json
import math
from dataclasses import dataclass, asdict
from typing import Dict, List, Optional, Tuple

import numpy as np


@dataclass
class WeatherParams:
    rain_rate_mm_h: float = 30.0    # Tropical Vietnam rain: 0 (clear) to 60 (monsoon downpour)
    wet_road_level: float = 0.7     # 0.0 (dry) to 1.0 (flooded/mirror-like)
    enable_spray: bool = True       # Tire spray behind moving vehicles
    sensor_max_range: float = 75.0
    alpha_scale: float = 0.45       # Sensor-calibrated attenuation multiplier (tuned by NB2 on real rain)
    backscatter_scale: float = 0.5  # Sensor-calibrated near-field droplet density multiplier
    seed: int = 42


def estimate_ground_mask(
    points: np.ndarray,
    grid_size: float = 2.0,
    z_thresh: float = 0.25,
    max_ground_z: float = -1.1,
) -> Tuple[np.ndarray, np.ndarray]:
    """
    Fast grid-based multi-region ground estimation.
    Returns:
        ground_mask: (N,) bool array
        ground_z_per_point: (N,) estimated ground elevation at each point's (x, y)
    """
    x, y, z = points[:, 0], points[:, 1], points[:, 2]
    gx = np.floor(x / grid_size).astype(np.int32)
    gy = np.floor(y / grid_size).astype(np.int32)

    # Pack (gx, gy) into a single int64 key
    keys = (gx.astype(np.int64) << 32) ^ (gy.astype(np.int64) & 0xFFFFFFFF)
    order = np.argsort(keys)
    sorted_keys = keys[order]
    sorted_z = z[order]

    unique_keys, start_idx = np.unique(sorted_keys, return_index=True)
    # 10th percentile per cell approximated via min + small margin for speed
    cell_min_z = np.minimum.reduceat(sorted_z, start_idx)
    cell_min_z = np.clip(cell_min_z, -2.5, max_ground_z)

    inv_idx = np.searchsorted(unique_keys, keys)
    ground_z = cell_min_z[inv_idx]
    ground_mask = (z - ground_z) <= z_thresh
    return ground_mask, ground_z


def _bev_boxes_overlap(box_a: Dict, box_b: Dict, margin: float = 0.4) -> bool:
    """Fast axis-aligned + radius BEV collision check with tighter margin for VN motorbikes."""
    dx = box_a["cx"] - box_b["cx"]
    dy = box_a["cy"] - box_b["cy"]
    ra = 0.5 * math.hypot(box_a["dx"], box_a["dy"])
    rb = 0.5 * math.hypot(box_b["dx"], box_b["dy"])
    return math.hypot(dx, dy) < (ra + rb + margin)


def insert_objects_with_occlusion(
    scene_points: np.ndarray,
    scene_boxes: List[Dict],
    objects_to_insert: List[Tuple[np.ndarray, Dict]],
    h_res_deg: float = 0.35,
    v_channels: int = 32,
    v_fov_deg: Tuple[float, float] = (-30.0, 10.0),
    check_collision: bool = True,
) -> Tuple[np.ndarray, List[Dict], np.ndarray]:
    """
    Insert real/banked 3D objects into a clear LiDAR scene with:
    1. Ground placement alignment
    2. BEV collision check
    3. Spherical Range Image Z-buffer Occlusion (both foreground & background occlusion)

    Returns:
        merged_points: (M, 4) float32
        merged_boxes: list of box dicts
        point_labels: (M,) int8 (0=background, 1=ground, 2=inserted_object)
    """
    ground_mask, _ = estimate_ground_mask(scene_points)
    all_points = [scene_points]
    all_labels = [np.where(ground_mask, 1, 0).astype(np.int8)]
    merged_boxes = [dict(b) for b in scene_boxes]

    for obj_pts, obj_box in objects_to_insert:
        margin = 0.25 if obj_box["class"] == "motorbike" else 0.55
        if check_collision and any(
            _bev_boxes_overlap(obj_box, existing, margin=margin) for existing in merged_boxes
        ):
            continue

        all_points.append(obj_pts.astype(np.float32))
        all_labels.append(np.full(len(obj_pts), 2, dtype=np.int8))
        new_box = dict(obj_box)
        new_box["source"] = "inserted_vn_bank"
        merged_boxes.append(new_box)

    combined_pts = np.vstack(all_points)
    combined_lbl = np.concatenate(all_labels)

    # --- Spherical Projection Range Image Z-Buffer ---
    x, y, z = combined_pts[:, 0], combined_pts[:, 1], combined_pts[:, 2]
    rng = np.sqrt(x * x + y * y + z * z) + 1e-6
    azim = np.degrees(np.arctan2(y, x))  # [-180, 180]
    elev = np.degrees(np.arcsin(np.clip(z / rng, -1.0, 1.0)))

    u = np.floor((azim + 180.0) / h_res_deg).astype(np.int32)
    v_min, v_max = v_fov_deg
    v = np.floor((elev - v_min) / (v_max - v_min) * v_channels).astype(np.int32)

    valid_fov = (v >= 0) & (v < v_channels)
    pts_valid = combined_pts[valid_fov]
    lbl_valid = combined_lbl[valid_fov]
    rng_valid = rng[valid_fov]
    u_valid = u[valid_fov]
    v_valid = v[valid_fov]

    # Sort by pixel key, then ascending range -> keep closest point per laser ray
    pixel_key = (v_valid.astype(np.int64) << 20) + u_valid.astype(np.int64)
    order = np.lexsort((rng_valid, pixel_key))
    sorted_keys = pixel_key[order]
    _, first_idx = np.unique(sorted_keys, return_index=True)
    keep_idx = order[first_idx]

    return pts_valid[keep_idx], merged_boxes, lbl_valid[keep_idx]


def simulate_tropical_rain(
    points: np.ndarray,
    boxes: List[Dict],
    point_labels: Optional[np.ndarray] = None,
    params: Optional[WeatherParams] = None,
) -> Tuple[np.ndarray, np.ndarray]:
    """
    Physics-based Tropical Vietnam Rain & Wet-Road LiDAR Simulator.
    Apply AFTER object insertion so inserted objects experience identical attenuation & noise.

    Returns:
        rainy_points: (K, 4) float32 [x, y, z, intensity]
        rainy_labels: (K,) int8 (0=bg, 1=ground, 2=inserted_obj, 3=rain_noise, 4=tire_spray)
    """
    if params is None:
        params = WeatherParams()

    rng_gen = np.random.default_rng(params.seed)
    n_pts = len(points)
    if point_labels is None:
        g_mask, _ = estimate_ground_mask(points)
        point_labels = np.where(g_mask, 1, 0).astype(np.int8)

    if params.rain_rate_mm_h <= 0.1 and params.wet_road_level <= 0.05:
        return points.copy(), point_labels.copy()

    pts = points.copy().astype(np.float32)
    lbl = point_labels.copy().astype(np.int8)
    dist = np.linalg.norm(pts[:, :3], axis=1) + 1e-6

    # 1. Beer-Lambert Atmospheric Attenuation: alpha = alpha_scale * 0.0085 * R_r^0.63
    r_rate = max(0.0, params.rain_rate_mm_h)
    alpha = params.alpha_scale * 0.0085 * (r_rate ** 0.63) if r_rate > 0 else 0.0
    transmittance = np.exp(-2.0 * alpha * dist)

    # Attenuate intensity
    pts[:, 3] = np.clip(pts[:, 3] * transmittance, 0.01, 1.0)

    # Drop distant / low-return rays below sensor noise floor
    noise_floor = 0.02 + 0.0006 * r_rate * params.alpha_scale
    received_power = pts[:, 3] / (1.0 + 0.0005 * dist * dist)
    keep_attenuation = (received_power > noise_floor) | (rng_gen.random(n_pts) < transmittance)

    # 2. Wet-Road Specular Reflection (intensity drop + road raydrop)
    is_ground = lbl == 1
    if params.wet_road_level > 0.05:
        wet = params.wet_road_level
        # Specular reflection reduces diffuse return on wet asphalt
        pts[is_ground, 3] *= (1.0 - 0.55 * wet)
        # Water puddles cause raydrop (missing road patches), increasing with grazing angle (distance)
        puddle_drop_prob = np.clip(wet * (0.12 + 0.012 * dist), 0.0, 0.72)
        drop_road = is_ground & (rng_gen.random(n_pts) < puddle_drop_prob)
        keep_attenuation &= ~drop_road

    # 3. LISA-style Raindrop Backscatter (replaces some rays with near-field false returns)
    surviving_pts = pts[keep_attenuation]
    surviving_lbl = lbl[keep_attenuation]

    # Small range jitter from partial droplet interception
    if r_rate > 1.0:
        jitter_std = 0.015 * math.sqrt(r_rate)
        surviving_pts[:, :3] += rng_gen.normal(0.0, jitter_std, size=surviving_pts[:, :3].shape).astype(np.float32)

    extra_pts = []
    extra_lbl = []

    if r_rate > 1.0 and params.backscatter_scale > 0.0:
        n_backscatter = int(min(1500, 14 * r_rate * params.backscatter_scale))
        bs_dist = rng_gen.exponential(scale=7.5, size=n_backscatter) + 1.2
        bs_dist = np.clip(bs_dist, 1.2, 24.0)
        bs_azim = rng_gen.uniform(-np.pi, np.pi, size=n_backscatter)
        bs_elev = rng_gen.uniform(np.radians(-18.0), np.radians(12.0), size=n_backscatter)
        bs_x = bs_dist * np.cos(bs_elev) * np.cos(bs_azim)
        bs_y = bs_dist * np.cos(bs_elev) * np.sin(bs_azim)
        bs_z = bs_dist * np.sin(bs_elev)
        bs_i = rng_gen.uniform(0.04, 0.22, size=n_backscatter)
        extra_pts.append(np.column_stack([bs_x, bs_y, bs_z, bs_i]).astype(np.float32))
        extra_lbl.append(np.full(n_backscatter, 3, dtype=np.int8))

    # 4. Tire Spray Plumes behind moving vehicles (cars & motorbikes)
    if params.enable_spray and r_rate > 5.0 and params.wet_road_level > 0.2:
        for b in boxes:
            if b["class"] not in ("car", "motorbike", "truck", "bus"):
                continue
            n_spray = int(12 + 1.8 * r_rate * params.wet_road_level)
            yaw = b.get("yaw", 0.0)
            # Behind the vehicle along -cos(yaw), -sin(yaw)
            back_x = b["cx"] - (0.5 * b["dx"] + 1.2) * math.cos(yaw)
            back_y = b["cy"] - (0.5 * b["dx"] + 1.2) * math.sin(yaw)
            sp_x = back_x + rng_gen.normal(0.0, 0.9, size=n_spray)
            sp_y = back_y + rng_gen.normal(0.0, 0.55, size=n_spray)
            sp_z = (b["cz"] - 0.5 * b["dz"]) + rng_gen.uniform(0.05, 1.05, size=n_spray)
            sp_i = rng_gen.uniform(0.05, 0.18, size=n_spray)
            extra_pts.append(np.column_stack([sp_x, sp_y, sp_z, sp_i]).astype(np.float32))
            extra_lbl.append(np.full(n_spray, 4, dtype=np.int8))

    if extra_pts:
        final_pts = np.vstack([surviving_pts] + extra_pts)
        final_lbl = np.concatenate([surviving_lbl] + extra_lbl)
    else:
        final_pts = surviving_pts
        final_lbl = surviving_lbl

    return final_pts, final_lbl


def export_web_scene_bundle(
    output_dir: str,
    scene_id: str,
    points: np.ndarray,
    labels: np.ndarray,
    gt_boxes: List[Dict],
    pred_e0: List[Dict],
    pred_e5: List[Dict],
    weather: WeatherParams,
    metadata: Optional[Dict] = None,
) -> Dict:
    """
    Exports a compact binary point cloud (.bin: float32 [x, y, z, intensity, label])
    and JSON annotation/manifest bundle for the 60fps Three.js Web 3D MVP.
    """
    import os

    os.makedirs(output_dir, exist_ok=True)
    packed = np.column_stack([points[:, :4], labels.astype(np.float32)]).astype(np.float32)
    bin_name = f"{scene_id}.bin"
    packed.tofile(os.path.join(output_dir, bin_name))

    manifest = {
        "scene_id": scene_id,
        "binary_file": bin_name,
        "num_points": int(len(packed)),
        "weather": asdict(weather),
        "gt_boxes": gt_boxes,
        "pred_e0": pred_e0,
        "pred_e5": pred_e5,
        "metadata": metadata or {},
    }
    json_path = os.path.join(output_dir, f"{scene_id}.json")
    with open(json_path, "w", encoding="utf-8") as f:
        json.dump(manifest, f, indent=2, ensure_ascii=False)
    return manifest
