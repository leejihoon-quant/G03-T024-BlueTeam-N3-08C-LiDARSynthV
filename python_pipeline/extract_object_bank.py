"""
Object Bank extractor for nuScenes (System Objects)
===================================================
Reads labelled nuScenes LIDAR_TOP key frames and writes, per annotation, the points around the
cuboid in the LiDAR frame plus the cuboid itself. `web_3d_mvp/scripts/import-object-bank.mjs`
then posts each crop to the Worker (POST /api/admin/object-bank), which does the exact oriented-box
crop, the object-local transform, validation and the D1 + R2 writes.

Output (--out):
    manifest.jsonl          one JSON object per annotation (see `entry` below)
    crops/<ann_token>.bin   float32 little-endian x,y,z,intensity, LiDAR frame, no header

Conversions (object_bank_r2.json, file_format.nuscenes_conversion):
    * raw LIDAR_TOP records are 5 float32 (x, y, z, intensity, ring): ring is dropped;
    * intensity is stored normalised: raw (0..255) / 255, clipped to [0, 1] (Studio convention);
    * global annotations are moved to the LiDAR frame: global -> ego -> sensor;
    * nuScenes size is [w, l, h]: length (local X) = l, width (local Y) = w.

Licence: nuScenes is CC BY-NC-SA 4.0 (non-commercial). Objects derived from it are imported
private; an admin must confirm the licence before sharing them inside the app. Nothing is uploaded
by this script.

Usage:
    python python_pipeline/extract_object_bank.py --dataroot /data/nuscenes --version v1.0-mini \
        --out object_bank_export --max-objects 500
"""

from __future__ import annotations

import argparse
import json
import math
import sys
from pathlib import Path
from typing import Dict

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
from fast_nuscenes import FastNuScenes, quat_to_rot_matrix, rot_matrix_to_yaw  # noqa: E402

# nuScenes category -> Object Bank class slug (worker/objectBank.ts normalizeClassName).
DEFAULT_CLASS_MAP: Dict[str, str] = {
    "vehicle.car": "car",
    "vehicle.truck": "truck",
    "vehicle.bus.bendy": "bus",
    "vehicle.bus.rigid": "bus",
    "vehicle.trailer": "trailer",
    "vehicle.construction": "construction_vehicle",
    "vehicle.motorcycle": "motorcycle",
    "vehicle.bicycle": "bicycle",
    "human.pedestrian.adult": "pedestrian",
    "human.pedestrian.child": "pedestrian",
    "human.pedestrian.construction_worker": "pedestrian",
    "human.pedestrian.police_officer": "pedestrian",
    "movable_object.trafficcone": "traffic_cone",
    "movable_object.barrier": "barrier",
}


def crop_obb(pts: np.ndarray, center: np.ndarray, l: float, w: float, h: float, yaw: float, margin: float) -> np.ndarray:
    """Points (N,4) inside the oriented box grown by `margin` on every side."""
    c, s = math.cos(yaw), math.sin(yaw)
    d = pts[:, :3].astype(np.float64) - center
    lx = c * d[:, 0] + s * d[:, 1]
    ly = -s * d[:, 0] + c * d[:, 1]
    keep = (np.abs(lx) <= l / 2 + margin) & (np.abs(ly) <= w / 2 + margin) & (np.abs(d[:, 2]) <= h / 2 + margin)
    return pts[keep]


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--dataroot", required=True, help="nuScenes root (contains <version>/ and samples/)")
    ap.add_argument("--version", default="v1.0-mini")
    ap.add_argument("--out", required=True, help="output folder")
    ap.add_argument("--max-objects", type=int, default=1000)
    ap.add_argument("--min-points", type=int, default=20, help="skip annotations with fewer points inside")
    ap.add_argument("--max-distance", type=float, default=50.0, help="skip boxes farther than this from the LiDAR (m)")
    ap.add_argument("--crop-margin", type=float, default=0.2,
                    help="extra metres kept around the box in the crop file; the server crops exactly")
    args = ap.parse_args()

    nusc = FastNuScenes(args.dataroot, args.version)
    out = Path(args.out)
    (out / "crops").mkdir(parents=True, exist_ok=True)
    dataset = f"nuScenes {args.version}"

    written = skipped = 0
    with (out / "manifest.jsonl").open("w", encoding="utf-8") as mf:
        for sample_token, sd in nusc.sample_lidar.items():
            if written >= args.max_objects:
                break
            lp = nusc.dataroot / sd["filename"]
            if not lp.exists():
                continue
            raw = np.fromfile(lp, dtype="<f4").reshape(-1, 5)
            pts = raw[:, :4].copy()  # drop ring
            pts = pts[np.isfinite(pts).all(axis=1)]
            pts[:, 3] = np.clip(pts[:, 3] / 255.0, 0.0, 1.0)

            ego = nusc.ego_poses[sd["ego_pose_token"]]
            cs = nusc.calibrated_sensors[sd["calibrated_sensor_token"]]
            r_ego_inv = quat_to_rot_matrix(ego["rotation"]).T
            r_cs_inv = quat_to_rot_matrix(cs["rotation"]).T
            t_ego = np.array(ego["translation"], dtype=np.float64)
            t_cs = np.array(cs["translation"], dtype=np.float64)

            for ann in nusc.sample_anns.get(sample_token, []):
                if written >= args.max_objects:
                    break
                cls = DEFAULT_CLASS_MAP.get(nusc.get_ann_category(ann))
                if cls is None:
                    continue
                center = r_cs_inv @ (r_ego_inv @ (np.array(ann["translation"], dtype=np.float64) - t_ego) - t_cs)
                if float(np.linalg.norm(center)) > args.max_distance:
                    continue
                w, l, h = (float(v) for v in ann["size"])
                yaw = rot_matrix_to_yaw(r_cs_inv @ r_ego_inv @ quat_to_rot_matrix(ann["rotation"]))

                if len(crop_obb(pts, center, l, w, h, yaw, 0.0)) < args.min_points:
                    skipped += 1
                    continue
                crop = crop_obb(pts, center, l, w, h, yaw, args.crop_margin).astype("<f4")
                rel = f"crops/{ann['token']}.bin"
                crop.tofile(out / rel)

                entry = {
                    "name": f"{cls} {ann['token'][:8]}",
                    "class_name": cls,
                    "source_dataset": dataset,
                    "source_annotation_id": ann["token"],
                    "box": {
                        "cx": float(center[0]), "cy": float(center[1]), "cz": float(center[2]),
                        "dx": l, "dy": w, "dz": h, "yaw": float(yaw),
                    },
                    "points_file": rel,
                    "input_dimension": 4,
                    "sample_token": sample_token,
                }
                mf.write(json.dumps(entry) + "\n")
                written += 1

    print(f"[object-bank] wrote {written} objects ({skipped} skipped, < {args.min_points} pts) to {out}")
    print("[object-bank] nuScenes is CC BY-NC-SA 4.0: imported objects stay private until an admin shares them.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
