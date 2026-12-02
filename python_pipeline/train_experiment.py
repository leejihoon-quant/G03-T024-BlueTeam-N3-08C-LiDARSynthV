"""
Shared GPU Training & Evaluation Engine for Sequential 6-Notebook Pipeline (E0 -> E6)
=====================================================================================
Supports ALL ablation experiments with deterministic seeds & automatic stage-resume:
  - E0: Clear-only Baseline (no augmentation)
  - E1: Standard 3D Augmentation (global rotation +/-15 deg, Y-flip, scale 0.95-1.05)
  - E2: Standard Aug + Naive Random Noise (random point drop + uniform noise points)
  - E3: Standard Aug + Calibrated Tropical Rain & Wet-Road Physics (from NB1 Stage 2)
  - E4: Standard Aug + Real VN Object Bank Insertion with Range Image Z-buffer Occlusion (clear)
  - E5: Full LiDARSynthV (Standard Aug + VN Object Bank Insertion + Occlusion + Calibrated Rain)
  - E6: Upper-Bound Reference (E5 + real `val_rain` fine-tuning)

Features:
  - Auto-resume: if `results/{run_tag}_metrics.json` already exists on Drive, skips cleanly!
  - Evaluates AP per class (car, motorbike, pedestrian) AND per range bin (0-15m, 15-30m, 30-48m)
    on BOTH `test_clear` and `test_rain` (Real Singapore Rain/Night).
  - AMP float16 mixed precision + CosineAnnealingLR for blazing fast L4/A100/T4 training.
"""

from __future__ import annotations

import json
import math
import random
import shutil
import tarfile
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Dict, List, Optional, Tuple

import numpy as np
import torch
from torch.utils.data import DataLoader, Dataset

from centerpoint_pillars import (
    CenterPointPillars,
    build_centerpoint_targets,
    centerpoint_loss,
    decode_predictions,
    evaluate_center_distance_ap,
    voxelize_pillars_numpy,
)
from fast_nuscenes import FastNuScenes
from physics_engine import (
    WeatherParams,
    estimate_ground_mask,
    insert_objects_with_occlusion,
    simulate_tropical_rain,
)

def resolve_drive_root() -> Path:
    """Auto-discovers the real shared LiDARSynthV folder inside MyDrive (handles shortcuts/renames)."""
    my_drive = Path("/content/drive/MyDrive")
    if not my_drive.exists():
        return Path("/content/drive/MyDrive/LiDARSynthV")
    candidates = [my_drive / "LiDARSynthV"] + sorted(my_drive.glob("LiDARSynthV*"))
    for cand in candidates:
        if (cand / "subset_vn" / "splits.json").exists():
            return cand
    return my_drive / "LiDARSynthV"


DRIVE_ROOT = resolve_drive_root()
SUBSET_DIR = DRIVE_ROOT / "subset_vn"
CALIB_DIR = DRIVE_ROOT / "calibration"
CKPT_DIR = DRIVE_ROOT / "checkpoints"
RESULTS_DIR = DRIVE_ROOT / "results"
WEB_EXPORT_DIR = DRIVE_ROOT / "web_exports" / "final_demo_scenes"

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


def set_all_seeds(seed: int):
    random.seed(seed)
    np.random.seed(seed)
    torch.manual_seed(seed)
    if torch.cuda.is_available():
        torch.cuda.manual_seed_all(seed)


def wait_for_data_ready(poll_sec: int = 30):
    """Checks non-hidden splits.json (with test_rain > 0) across MyDrive/LiDARSynthV*."""
    global DRIVE_ROOT, SUBSET_DIR, CALIB_DIR, CKPT_DIR, RESULTS_DIR, WEB_EXPORT_DIR
    waited = 0
    while True:
        DRIVE_ROOT = resolve_drive_root()
        SUBSET_DIR = DRIVE_ROOT / "subset_vn"
        CALIB_DIR = DRIVE_ROOT / "calibration"
        CKPT_DIR = DRIVE_ROOT / "checkpoints"
        RESULTS_DIR = DRIVE_ROOT / "results"
        WEB_EXPORT_DIR = DRIVE_ROOT / "web_exports" / "final_demo_scenes"

        splits_file = SUBSET_DIR / "splits.json"
        if splits_file.exists():
            try:
                sp = json.loads(splits_file.read_text(encoding="utf-8"))
                if len(sp.get("test_rain", [])) > 0:
                    print(f"[GATE OPEN] Found real dataset at {SUBSET_DIR} (test_rain={len(sp['test_rain'])})", flush=True)
                    return
            except Exception:
                pass

        if waited == 0:
            my_d = Path("/content/drive/MyDrive")
            listing = [p.name for p in my_d.iterdir()] if my_d.exists() else []
            print(f"[DIAGNOSTIC] MyDrive contents: {listing}", flush=True)
        print(f"[GATE WAIT] Waiting for {SUBSET_DIR}/splits.json (with test_rain)... elapsed={waited}s", flush=True)
        time.sleep(poll_sec)
        waited += poll_sec


def wait_for_flag(flag_path: Path, label: str, poll_sec: int = 30):
    waited = 0
    while not flag_path.exists():
        print(f"[GATE WAIT] Waiting for {label} ({flag_path})... elapsed={waited}s", flush=True)
        time.sleep(poll_sec)
        waited += poll_sec
    print(f"[GATE OPEN] Ready: {label} ({flag_path})", flush=True)


def standard_3d_augment(pts: np.ndarray, boxes: List[Dict], rng: np.random.Generator) -> Tuple[np.ndarray, List[Dict]]:
    pts = pts.copy()
    new_boxes = [dict(b) for b in boxes]

    if rng.random() < 0.5:
        pts[:, 1] = -pts[:, 1]
        for b in new_boxes:
            b["cy"] = -b["cy"]
            b["yaw"] = -b["yaw"]

    ang = float(rng.uniform(-math.radians(15), math.radians(15)))
    ca, sa = math.cos(ang), math.sin(ang)
    x_new = pts[:, 0] * ca - pts[:, 1] * sa
    y_new = pts[:, 0] * sa + pts[:, 1] * ca
    pts[:, 0], pts[:, 1] = x_new, y_new
    for b in new_boxes:
        cx, cy = b["cx"], b["cy"]
        b["cx"] = cx * ca - cy * sa
        b["cy"] = cx * sa + cy * ca
        b["yaw"] = b["yaw"] + ang

    sc = float(rng.uniform(0.95, 1.05))
    pts[:, :3] *= sc
    for b in new_boxes:
        b["cx"] *= sc
        b["cy"] *= sc
        b["cz"] *= sc
        b["dx"] *= sc
        b["dy"] *= sc
        b["dz"] *= sc

    return pts, new_boxes


def naive_random_noise_e2(pts: np.ndarray, rng: np.random.Generator) -> np.ndarray:
    drop_p = float(rng.uniform(0.15, 0.40))
    sub = pts[rng.random(len(pts)) > drop_p].copy()
    n_noise = int(rng.integers(150, 500))
    noise = np.column_stack([
        rng.uniform(-25.0, 25.0, n_noise),
        rng.uniform(-25.0, 25.0, n_noise),
        rng.uniform(-1.5, 2.5, n_noise),
        rng.uniform(0.05, 0.40, n_noise),
    ]).astype(np.float32)
    return np.vstack([sub, noise])


class VNObjectBank:
    """Eagerly loads all 1,500 real LiDAR objects into RAM dict (100% fork-safe for DataLoader workers)."""

    def __init__(self, npz_path: Path, meta_path: Path):
        self.meta = json.loads(meta_path.read_text(encoding="utf-8"))
        with np.load(npz_path) as npz:
            self.arrays = {k: npz[k].copy() for k in npz.files}

    def sample_objects_for_scene(
        self,
        rng: np.random.Generator,
        n_motorbikes: int = 2,
        n_pedestrians: int = 2,
        scene_pts: Optional[np.ndarray] = None,
    ) -> List[Tuple[np.ndarray, Dict]]:
        objs: List[Tuple[np.ndarray, Dict]] = []
        ground_pts = None
        if scene_pts is not None and len(scene_pts) > 50:
            g_mask, _ = estimate_ground_mask(scene_pts)
            g_cand = scene_pts[g_mask]
            if len(g_cand) > 20:
                ground_pts = g_cand

        for cls_name, count in (("motorbike", n_motorbikes), ("pedestrian", n_pedestrians)):
            cls_list = self.meta.get(cls_name, [])
            if not cls_list:
                continue
            for _ in range(count):
                idx = int(rng.integers(0, len(cls_list)))
                m = cls_list[idx]
                local_pts = self.arrays[f"{cls_name}_{idx}"].copy()
                dx, dy, dz = float(m["dx"]), float(m["dy"]), float(m["dz"])

                # Pick realistic road/crosswalk position snapped to actual local ground_z
                cx, cy, gz = None, None, -1.75
                if ground_pts is not None:
                    gx, gy, gz_arr = ground_pts[:, 0], ground_pts[:, 1], ground_pts[:, 2]
                    if cls_name == "motorbike":
                        valid = (gx >= 6.0) & (gx <= 32.0) & (np.abs(gy) <= 5.5)
                    else:
                        valid = (gx >= 6.0) & (gx <= 28.0) & (np.abs(gy) >= 2.5) & (np.abs(gy) <= 7.5)
                    v_idx = np.flatnonzero(valid)
                    if len(v_idx) > 0:
                        pick = int(rng.choice(v_idx))
                        cx, cy, gz = float(gx[pick]), float(gy[pick]), float(gz_arr[pick])

                if cx is None:
                    target_r = float(np.clip(m["orig_range"] * rng.uniform(0.85, 1.15), 6.0, 30.0))
                    az = float(rng.uniform(-0.35, 0.35))
                    cx = target_r * math.cos(az)
                    cy = target_r * math.sin(az)

                cz = gz + 0.5 * dz
                yaw = float(m["orig_yaw"])

                world_pts = local_pts.copy()
                world_pts[:, 0] += cx
                world_pts[:, 1] += cy
                world_pts[:, 2] += cz

                box = {
                    "id": f"ins_{cls_name}_{idx}",
                    "class": cls_name,
                    "cx": cx,
                    "cy": cy,
                    "cz": cz,
                    "dx": dx,
                    "dy": dy,
                    "dz": dz,
                    "yaw": yaw,
                }
                objs.append((world_pts, box))
        return objs


class LiDARSynthVDataset(Dataset):
    def __init__(
        self,
        nusc: FastNuScenes,
        sample_tokens: List[str],
        exp_mode: str,
        weather_calib: Optional[Dict] = None,
        vn_bank: Optional[VNObjectBank] = None,
        seed: int = 42,
    ):
        self.nusc = nusc
        self.sample_tokens = sample_tokens
        self.exp_mode = exp_mode  # E0 | E1 | E2 | E3 | E4 | E5 | E6
        self.weather_calib = weather_calib or {}
        self.vn_bank = vn_bank
        self.base_seed = seed

    def __len__(self):
        return len(self.sample_tokens)

    def __getitem__(self, idx):
        rng = np.random.default_rng(self.base_seed + idx + random.randint(0, 1_000_000))
        res = self.nusc.load_lidar_and_boxes(self.sample_tokens[idx], VN_CLASS_MAP, max_xy=47.5)
        if res is None:
            pts = np.zeros((10, 4), dtype=np.float32)
            boxes: List[Dict] = []
        else:
            pts, boxes = res

        # Standard 3D Aug for E1..E6
        if self.exp_mode in ("E1", "E2", "E3", "E4", "E5", "E6"):
            pts, boxes = standard_3d_augment(pts, boxes, rng)

        # E2: Naive random noise baseline (no physics)
        if self.exp_mode == "E2" and rng.random() < 0.65:
            pts = naive_random_noise_e2(pts, rng)

        # E4 / E5 / E6: Ground-aligned Real VN Object Insertion BEFORE Weather (Golden Rule)
        lbl = None
        if self.exp_mode in ("E4", "E5", "E6") and self.vn_bank is not None and rng.random() < 0.55:
            to_insert = self.vn_bank.sample_objects_for_scene(
                rng,
                n_motorbikes=int(rng.integers(1, 3)),
                n_pedestrians=int(rng.integers(1, 3)),
                scene_pts=pts,
            )
            pts, boxes, lbl = insert_objects_with_occlusion(pts, boxes, to_insert)

        # E3 / E5 / E6: Calibrated Tropical Rain & Wet-Road Physics (range-dependent attenuation + regularization)
        if self.exp_mode in ("E3", "E5", "E6") and rng.random() < 0.65:
            base_alpha = float(self.weather_calib.get("alpha_scale", 0.25))
            base_bs = float(self.weather_calib.get("backscatter_scale", 0.15))
            wp = WeatherParams(
                rain_rate_mm_h=float(rng.uniform(15.0, 55.0)),
                wet_road_level=float(rng.uniform(0.55, 0.95)),
                enable_spray=True,
                alpha_scale=float(rng.uniform(base_alpha, min(0.50, base_alpha * 2.0))),
                backscatter_scale=float(rng.uniform(base_bs, min(0.35, base_bs * 2.5))),
                seed=int(rng.integers(1, 1_000_000)),
            )
            pts, _ = simulate_tropical_rain(pts, boxes, lbl, wp)

        bev = voxelize_pillars_numpy(pts)
        hm, reg, mask = build_centerpoint_targets(boxes)
        return (
            torch.from_numpy(bev),
            torch.from_numpy(hm),
            torch.from_numpy(reg),
            torch.from_numpy(mask),
        )


def collect_tokens_for_scenes(nusc: FastNuScenes, scene_infos: List[Dict], max_frames: Optional[int] = None) -> List[str]:
    wanted = {s["token"] for s in scene_infos}
    tokens = []
    for sc in nusc.scenes:
        if sc["token"] not in wanted:
            continue
        tok = sc["first_sample_token"]
        while tok:
            if tok in nusc.sample_lidar and (nusc.dataroot / nusc.sample_lidar[tok]["filename"]).exists():
                tokens.append(tok)
            tok = nusc.samples[tok]["next"]
    if max_frames and len(tokens) > max_frames:
        step = max(1, len(tokens) // max_frames)
        tokens = tokens[::step][:max_frames]
    return tokens


def evaluate_by_range_bins(all_preds: List[List[Dict]], all_gts: List[List[Dict]]) -> Dict[str, Dict[str, float]]:
    bins = [("0_15m", 0.0, 15.0), ("15_30m", 15.0, 30.0), ("30_48m", 30.0, 48.0)]
    out: Dict[str, Dict[str, float]] = {}
    for name, rmin, rmax in bins:
        fp = [[p for p in frame if rmin <= math.hypot(p["cx"], p["cy"]) < rmax] for frame in all_preds]
        fg = [[g for g in frame if rmin <= math.hypot(g["cx"], g["cy"]) < rmax] for frame in all_gts]
        out[name] = evaluate_center_distance_ap(fp, fg, dist_thresh=2.0)
    return out


@torch.no_grad()
def evaluate_model_on_tokens(
    model: CenterPointPillars,
    nusc: FastNuScenes,
    tokens: List[str],
    device: torch.device,
    score_thresh: float = 0.22,
    save_limit: int = 40,
) -> Tuple[Dict[str, float], Dict[str, Dict[str, float]], List[Dict]]:
    model.eval()
    preds_all, gts_all = [], []
    saved_samples = []

    for idx, tok in enumerate(tokens):
        res = nusc.load_lidar_and_boxes(tok, VN_CLASS_MAP, max_xy=47.5)
        if res is None:
            continue
        pts, boxes = res
        bev = torch.from_numpy(voxelize_pillars_numpy(pts)).unsqueeze(0).to(device)
        hm_out, reg_out = model(bev)
        preds = decode_predictions(hm_out[0], reg_out[0], score_thresh=score_thresh)
        preds_all.append(preds)
        gts_all.append(boxes)
        if idx < save_limit:
            saved_samples.append({"sample_token": tok, "gt_boxes": boxes, "preds": preds})

    overall = evaluate_center_distance_ap(preds_all, gts_all, dist_thresh=2.0)
    by_range = evaluate_by_range_bins(preds_all, gts_all)
    return overall, by_range, saved_samples


LOCAL_CACHE_DIR = Path("/content/local_subset_vn")


def ensure_local_ssd_cache(
    is_builder: bool = False,
    max_train_frames: int = 2600,
    max_test_frames: int = 400,
) -> Path:
    """
    Eliminates Google Drive FUSE I/O bottleneck (>15 min/epoch -> ~10s/epoch):
    - NB1 (is_builder=True) builds a single uncompressed `subset_vn/lidar_cache.tar`
      containing v1.0-trainval metadata JSONs + all needed train/val/test keyframes.
    - NB1, NB2, NB3 extract that single archive once to `/content/local_subset_vn/` (NVMe SSD).
    """
    ready_marker = LOCAL_CACHE_DIR / ".local_ready"
    if ready_marker.exists():
        return LOCAL_CACHE_DIR

    tar_on_drive = SUBSET_DIR / "lidar_cache.tar"
    local_tar = Path("/content/lidar_cache.tar")

    if not tar_on_drive.exists():
        if is_builder:
            print("[SSD-CACHE] Building single archive lidar_cache.tar from Drive (1-time, 8-thread read)...", flush=True)
            t0 = time.time()
            nusc_drive = FastNuScenes(SUBSET_DIR, version="v1.0-trainval")
            splits = json.loads((SUBSET_DIR / "splits.json").read_text(encoding="utf-8"))

            toks = (
                collect_tokens_for_scenes(nusc_drive, splits["train_clear"], max_frames=max_train_frames)
                + collect_tokens_for_scenes(nusc_drive, splits["test_clear"], max_frames=max_test_frames)
                + collect_tokens_for_scenes(nusc_drive, splits["test_rain"], max_frames=max_test_frames)
                + collect_tokens_for_scenes(nusc_drive, splits.get("val_rain", []), max_frames=500)
            )
            rel_files = sorted({nusc_drive.sample_lidar[t]["filename"] for t in toks if t in nusc_drive.sample_lidar})
            print(f"[SSD-CACHE] Packing {len(rel_files)} unique LiDAR keyframes + metadata JSONs...", flush=True)

            LOCAL_CACHE_DIR.mkdir(parents=True, exist_ok=True)
            # Copy metadata JSONs locally
            meta_src = SUBSET_DIR / "v1.0-trainval"
            meta_dst = LOCAL_CACHE_DIR / "v1.0-trainval"
            if not meta_dst.exists():
                shutil.copytree(meta_src, meta_dst)

            # Parallel copy of needed .pcd.bin files from Drive FUSE -> Local NVMe SSD
            def _copy_one(rel_path: str):
                src = SUBSET_DIR / rel_path
                dst = LOCAL_CACHE_DIR / rel_path
                dst.parent.mkdir(parents=True, exist_ok=True)
                if not dst.exists() and src.exists():
                    shutil.copyfile(src, dst)

            with ThreadPoolExecutor(max_workers=8) as ex:
                list(ex.map(_copy_one, rel_files))

            print(f"[SSD-CACHE] Parallel FUSE->SSD copy finished in {time.time()-t0:.1f}s. Packing tar for NB2/NB3...", flush=True)
            with tarfile.open(local_tar, "w") as tf:
                tf.add(meta_dst, arcname="v1.0-trainval")
                tf.add(LOCAL_CACHE_DIR / "samples", arcname="samples")

            tmp_drive_tar = SUBSET_DIR / "lidar_cache.tar.tmp"
            shutil.copyfile(local_tar, tmp_drive_tar)
            tmp_drive_tar.replace(tar_on_drive)
            local_tar.unlink(missing_ok=True)
            ready_marker.write_text("ok", encoding="utf-8")
            print(f"[SSD-CACHE] Published {tar_on_drive} ({tar_on_drive.stat().st_size / 1e6:.1f} MB) in {time.time()-t0:.1f}s!", flush=True)
            return LOCAL_CACHE_DIR
        else:
            waited = 0
            while not tar_on_drive.exists() and waited < 40:
                print(f"[SSD-CACHE WAIT] Checking for lidar_cache.tar... elapsed={waited}s", flush=True)
                time.sleep(20)
                waited += 20

            if not tar_on_drive.exists():
                print("[SSD-CACHE FALLBACK] lidar_cache.tar not visible via Drive shortcut; copying 8-thread directly to local SSD...", flush=True)
                t0 = time.time()
                nusc_drive = FastNuScenes(SUBSET_DIR, version="v1.0-trainval")
                splits = json.loads((SUBSET_DIR / "splits.json").read_text(encoding="utf-8"))
                toks = (
                    collect_tokens_for_scenes(nusc_drive, splits["train_clear"], max_frames=max_train_frames)
                    + collect_tokens_for_scenes(nusc_drive, splits["test_clear"], max_frames=max_test_frames)
                    + collect_tokens_for_scenes(nusc_drive, splits["test_rain"], max_frames=max_test_frames)
                    + collect_tokens_for_scenes(nusc_drive, splits.get("val_rain", []), max_frames=500)
                )
                rel_files = sorted({nusc_drive.sample_lidar[t]["filename"] for t in toks if t in nusc_drive.sample_lidar})
                LOCAL_CACHE_DIR.mkdir(parents=True, exist_ok=True)
                meta_dst = LOCAL_CACHE_DIR / "v1.0-trainval"
                if not meta_dst.exists():
                    shutil.copytree(SUBSET_DIR / "v1.0-trainval", meta_dst)

                def _copy_fb(rel_path: str):
                    src = SUBSET_DIR / rel_path
                    dst = LOCAL_CACHE_DIR / rel_path
                    dst.parent.mkdir(parents=True, exist_ok=True)
                    if not dst.exists() and src.exists():
                        shutil.copyfile(src, dst)

                with ThreadPoolExecutor(max_workers=8) as ex:
                    list(ex.map(_copy_fb, rel_files))
                ready_marker.write_text("ok", encoding="utf-8")
                print(f"[SSD-CACHE FALLBACK] Copied {len(rel_files)} files to {LOCAL_CACHE_DIR} in {time.time()-t0:.1f}s!", flush=True)
                return LOCAL_CACHE_DIR

    # Extract single archive from Drive -> Local NVMe SSD (~10-15s total!)
    t0 = time.time()
    print(f"[SSD-CACHE] Copying single archive {tar_on_drive.name} ({tar_on_drive.stat().st_size / 1e6:.1f} MB) -> local SSD...", flush=True)
    shutil.copyfile(tar_on_drive, local_tar)
    LOCAL_CACHE_DIR.mkdir(parents=True, exist_ok=True)
    with tarfile.open(local_tar, "r") as tf:
        tf.extractall(path=LOCAL_CACHE_DIR)
    local_tar.unlink(missing_ok=True)
    ready_marker.write_text("ok", encoding="utf-8")
    print(f"[SSD-CACHE] Extracted to {LOCAL_CACHE_DIR} in {time.time()-t0:.1f}s! Zero Drive FUSE reads from here on.", flush=True)
    return LOCAL_CACHE_DIR


def run_stage_experiment(
    exp_mode: str,
    run_tag: str,
    seed: int = 42,
    epochs: int = 35,
    batch_size: int = 16,
    max_train_frames: int = 2600,
    max_test_frames: int = 400,
    require_calib: bool = False,
    init_ckpt_path: Optional[Path] = None,
    include_val_rain: bool = False,
    lr: float = 2e-3,
    save_preds: bool = False,
    is_cache_builder: bool = False,
) -> Dict:
    """Runs one complete training + evaluation stage with automatic skip-if-already-completed."""
    print(f"\n================ [STAGE START: {run_tag} | mode={exp_mode} | seed={seed} | ep={epochs}] ================", flush=True)
    set_all_seeds(seed)

    # IMPORTANT: Auto-discover shared Drive shortcut & check non-hidden splits.json before mkdir!
    wait_for_data_ready()
    CKPT_DIR.mkdir(parents=True, exist_ok=True)
    RESULTS_DIR.mkdir(parents=True, exist_ok=True)

    metrics_file = RESULTS_DIR / f"{run_tag}_metrics.json"
    if metrics_file.exists():
        print(f"[AUTO-RESUME] Stage {run_tag} already completed! Skipping & loading {metrics_file.name}.", flush=True)
        return json.loads(metrics_file.read_text(encoding="utf-8"))

    weather_calib = {}
    if require_calib:
        wait_for_flag(CALIB_DIR / "best_weather_params.json", "NB1 Stage 2 Physics Rain Calibration")
        weather_calib = json.loads((CALIB_DIR / "best_weather_params.json").read_text(encoding="utf-8"))
        print(f"[{run_tag}] Loaded calibrated weather params: {weather_calib}", flush=True)

    # Stage local NVMe SSD cache once per Colab session (80-100x faster than Drive FUSE)
    local_root = ensure_local_ssd_cache(
        is_builder=is_cache_builder,
        max_train_frames=max_train_frames,
        max_test_frames=max_test_frames,
    )

    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    use_amp = torch.cuda.is_available()
    gpu_name = torch.cuda.get_device_name(0) if use_amp else "CPU"
    print(f"[{run_tag}] Device={device} | GPU={gpu_name} | AMP={use_amp} | DataRoot={local_root}", flush=True)

    nusc = FastNuScenes(local_root, version="v1.0-trainval")
    splits = json.loads((SUBSET_DIR / "splits.json").read_text(encoding="utf-8"))

    train_tokens = collect_tokens_for_scenes(nusc, splits["train_clear"], max_frames=max_train_frames)
    if include_val_rain and splits.get("val_rain"):
        val_rain_tokens = collect_tokens_for_scenes(nusc, splits["val_rain"], max_frames=500)
        # Oversample real val_rain x3 for E6 upper-bound reference
        train_tokens = train_tokens + val_rain_tokens * 3
        print(f"[{run_tag}] E6 mode: added {len(val_rain_tokens)} real val_rain frames (x3 oversampled)", flush=True)

    test_clear_tokens = collect_tokens_for_scenes(nusc, splits["test_clear"], max_frames=max_test_frames)
    test_rain_tokens = collect_tokens_for_scenes(nusc, splits["test_rain"], max_frames=max_test_frames)
    print(f"[{run_tag}] Frames -> train={len(train_tokens)} | test_clear={len(test_clear_tokens)} | test_rain={len(test_rain_tokens)}", flush=True)

    vn_bank = None
    if exp_mode in ("E4", "E5", "E6"):
        vn_bank = VNObjectBank(SUBSET_DIR / "vn_object_bank.npz", SUBSET_DIR / "vn_object_bank_meta.json")
        print(f"[{run_tag}] Loaded Real VN Object Bank (1,500 real LiDAR objects).", flush=True)

    ds = LiDARSynthVDataset(nusc, train_tokens, exp_mode=exp_mode, weather_calib=weather_calib, vn_bank=vn_bank, seed=seed)
    loader = DataLoader(ds, batch_size=batch_size, shuffle=True, num_workers=2, pin_memory=use_amp, drop_last=True)

    model = CenterPointPillars().to(device)
    if init_ckpt_path and init_ckpt_path.exists():
        model.load_state_dict(torch.load(init_ckpt_path, map_location=device))
        print(f"[{run_tag}] Initialized weights from {init_ckpt_path.name}", flush=True)

    optimizer = torch.optim.AdamW(model.parameters(), lr=lr, weight_decay=1e-4)
    scheduler = torch.optim.lr_scheduler.CosineAnnealingLR(optimizer, T_max=epochs, eta_min=lr * 0.05)
    scaler = torch.amp.GradScaler("cuda", enabled=use_amp)

    t0 = time.time()
    history = []
    for ep in range(1, epochs + 1):
        model.train()
        tot_loss, tot_hm, tot_l1 = 0.0, 0.0, 0.0
        for bev, hm, reg, mask in loader:
            bev = bev.to(device, non_blocking=True)
            hm = hm.to(device, non_blocking=True)
            reg = reg.to(device, non_blocking=True)
            mask = mask.to(device, non_blocking=True)

            optimizer.zero_grad(set_to_none=True)
            with torch.amp.autocast("cuda", enabled=use_amp):
                hm_out, reg_out = model(bev)
                loss, hm_l, l1_l = centerpoint_loss(hm_out, reg_out, hm, reg, mask)
            scaler.scale(loss).backward()
            scaler.unscale_(optimizer)
            torch.nn.utils.clip_grad_norm_(model.parameters(), max_norm=10.0)
            scaler.step(optimizer)
            scaler.update()

            tot_loss += float(loss.item())
            tot_hm += hm_l
            tot_l1 += l1_l

        scheduler.step()
        n_b = max(1, len(loader))
        ep_loss = tot_loss / n_b
        history.append({"epoch": ep, "loss": round(ep_loss, 4), "hm": round(tot_hm / n_b, 4), "l1": round(tot_l1 / n_b, 4)})
        if ep == 1 or ep % 5 == 0 or ep == epochs:
            print(
                f"  [{run_tag}] Ep {ep:02d}/{epochs} | Loss={ep_loss:.4f} (hm={tot_hm/n_b:.3f}, l1={tot_l1/n_b:.3f}) | {(time.time()-t0)/60:.1f}m",
                flush=True,
            )
        if ep % 10 == 0 or ep == epochs:
            torch.save(model.state_dict(), CKPT_DIR / f"{run_tag}_ep{ep}.pth")

    final_ckpt = CKPT_DIR / f"{run_tag}_final.pth"
    torch.save(model.state_dict(), final_ckpt)

    print(f"[{run_tag}] Evaluating on test_clear ({len(test_clear_tokens)}) & test_rain ({len(test_rain_tokens)})...", flush=True)
    clear_m, clear_rng, _ = evaluate_model_on_tokens(model, nusc, test_clear_tokens, device, save_limit=0)
    rain_m, rain_rng, rain_samples = evaluate_model_on_tokens(model, nusc, test_rain_tokens, device, save_limit=50 if save_preds else 0)

    report = {
        "run_tag": run_tag,
        "experiment": exp_mode,
        "seed": seed,
        "gpu": gpu_name,
        "epochs": epochs,
        "elapsed_minutes": round((time.time() - t0) / 60.0, 2),
        "test_clear": clear_m,
        "test_clear_by_range": clear_rng,
        "test_rain": rain_m,
        "test_rain_by_range": rain_rng,
        "weather_calib": weather_calib,
        "loss_history": history,
    }
    metrics_file.write_text(json.dumps(report, indent=2), encoding="utf-8")
    if save_preds and rain_samples:
        (RESULTS_DIR / f"{run_tag}_test_rain_preds.json").write_text(json.dumps(rain_samples, indent=2), encoding="utf-8")

    print(f"<<< [STAGE DONE: {run_tag}] Clear mAP={clear_m['mAP']} | Rain mAP={rain_m['mAP']} (Moto={rain_m['AP_motorbike']}, Ped={rain_m['AP_pedestrian']})", flush=True)
    return report
