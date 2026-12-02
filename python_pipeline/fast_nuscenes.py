"""
Zero-Dependency Fast nuScenes Loader (Pure Python json + NumPy)
===============================================================
Eliminates `nuscenes-devkit` (which downgrades numpy & breaks matplotlib on Colab Python 3.13).
Loads v1.0-mini or v1.0-trainval metadata in <0.5s with exact quaternion lidar-frame transforms.
"""

from __future__ import annotations

import json
import math
from pathlib import Path
from typing import Dict, List, Optional, Tuple

import numpy as np


def quat_to_rot_matrix(q: List[float]) -> np.ndarray:
    """Converts nuScenes quaternion [w, x, y, z] -> 3x3 rotation matrix."""
    w, x, y, z = q
    return np.array([
        [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
        [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
        [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)],
    ], dtype=np.float64)


def rot_matrix_to_yaw(R: np.ndarray) -> float:
    """Extracts yaw angle (rotation around Z axis) from 3x3 rotation matrix."""
    return float(math.atan2(R[1, 0], R[0, 0]))


class FastNuScenes:
    def __init__(self, dataroot: str | Path, version: str = "v1.0-mini"):
        self.dataroot = Path(dataroot)
        meta_dir = self.dataroot / version

        def _load(name: str) -> Dict[str, Dict]:
            items = json.loads((meta_dir / f"{name}.json").read_text(encoding="utf-8"))
            return {it["token"]: it for it in items}

        self.scenes: List[Dict] = json.loads((meta_dir / "scene.json").read_text(encoding="utf-8"))
        self.logs = _load("log")
        self.samples = _load("sample")
        self.sample_data = _load("sample_data")
        self.ego_poses = _load("ego_pose")
        self.calibrated_sensors = _load("calibrated_sensor")
        self.annotations = _load("sample_annotation")
        self.instances = _load("instance")
        self.categories = _load("category")

        # Build fast lookup: sample_token -> LIDAR_TOP sample_data & annotation list
        self.sample_lidar: Dict[str, Dict] = {}
        for sd in self.sample_data.values():
            if sd.get("is_key_frame") and "LIDAR_TOP" in sd.get("filename", ""):
                self.sample_lidar[sd["sample_token"]] = sd

        self.sample_anns: Dict[str, List[Dict]] = {}
        for ann in self.annotations.values():
            st = ann["sample_token"]
            self.sample_anns.setdefault(st, []).append(ann)

    def get_scene_location(self, scene: Dict) -> str:
        return self.logs[scene["log_token"]]["location"]

    def get_ann_category(self, ann: Dict) -> str:
        inst = self.instances[ann["instance_token"]]
        return self.categories[inst["category_token"]]["name"]

    def load_lidar_and_boxes(
        self,
        sample_token: str,
        class_map: Dict[str, str],
        max_xy: float = 48.0,
    ) -> Optional[Tuple[np.ndarray, List[Dict]]]:
        sd = self.sample_lidar.get(sample_token)
        if sd is None:
            return None
        lp = self.dataroot / sd["filename"]
        if not lp.exists():
            return None

        raw = np.fromfile(lp, dtype=np.float32).reshape(-1, 5)
        pts = raw[:, :4].copy()
        pts[:, 3] = np.clip(pts[:, 3] / 255.0, 0.0, 1.0)

        ego = self.ego_poses[sd["ego_pose_token"]]
        cs = self.calibrated_sensors[sd["calibrated_sensor_token"]]

        t_ego = np.array(ego["translation"], dtype=np.float64)
        R_ego_inv = quat_to_rot_matrix(ego["rotation"]).T
        t_cs = np.array(cs["translation"], dtype=np.float64)
        R_cs_inv = quat_to_rot_matrix(cs["rotation"]).T

        boxes: List[Dict] = []
        for ann in self.sample_anns.get(sample_token, []):
            vn_cls = class_map.get(self.get_ann_category(ann))
            if vn_cls is None:
                continue
            center = np.array(ann["translation"], dtype=np.float64) - t_ego
            center = R_ego_inv @ center
            center = center - t_cs
            center = R_cs_inv @ center
            if abs(center[0]) > max_xy or abs(center[1]) > max_xy:
                continue

            w, l, h = ann["size"]
            R_ann = quat_to_rot_matrix(ann["rotation"])
            R_lidar = R_cs_inv @ R_ego_inv @ R_ann
            yaw = rot_matrix_to_yaw(R_lidar)

            boxes.append({
                "id": ann["token"][:8],
                "class": vn_cls,
                "cx": float(center[0]),
                "cy": float(center[1]),
                "cz": float(center[2]),
                "dx": float(l),
                "dy": float(w),
                "dz": float(h),
                "yaw": yaw,
            })
        return pts, boxes
