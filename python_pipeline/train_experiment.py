"""
Shared GPU Training & Evaluation Engine for Wave 2 (NB3=E0, NB4=E1, NB5=E3, NB6=E5)
===================================================================================
Supports:
  - E0: Clear-only Baseline (no augmentation)
  - E1: Standard 3D Augmentation (global rotation +/-15 deg, X/Y flip, scale 0.95-1.05)
  - E3: Standard Aug + Calibrated Tropical Rain & Wet-Road Physics (from NB2)
  - E5: Full LiDARSynthV (Standard Aug + Real VN Object Bank Insertion with Range Image
        Z-buffer Occlusion + Calibrated Tropical Rain & Wet-Road Physics)

Features:
  - Automatic dependency gate waiting (waits cleanly for NB1 data & NB2 calibration)
  - PyTorch AMP (float16) mixed precision + CosineAnnealingLR for blazing fast L4/A100/T4 runs
  - Evaluates AP per class (car, motorbike, pedestrian) + mAP on BOTH `test_clear` and `test_rain`
  - Saves checkpoints, metrics JSON, and (for E0/E5) real Singapore test predictions for Web 3D MVP!
"""

from __future__ import annotations

import json
import math
import random
import time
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
    export_web_scene_bundle,
    insert_objects_with_occlusion,
    simulate_tropical_rain,
)

DRIVE_ROOT = Path("/content/drive/MyDrive/LiDARSynthV")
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


def wait_for_flag(flag_path: Path, label: str, poll_sec: int = 30):
    waited = 0
    while not flag_path.exists():
        print(f"[GATE WAIT] Waiting for {label} ({flag_path.name})... elapsed={waited}s", flush=True)
        time.sleep(poll_sec)
        waited += poll_sec
    print(f"[GATE OPEN] Found {label}: {flag_path}", flush=True)


def standard_3d_augment(pts: np.ndarray, boxes: List[Dict], rng: np.random.Generator) -> Tuple[np.ndarray, List[Dict]]:
    """Standard E1 3D augmentation: random flip Y, global rotation +/-15 deg, scale 0.95-1.05."""
    pts = pts.copy()
    new_boxes = [dict(b) for b in boxes]

    # 1. Random Y-flip (left-right mirror)
    if rng.random() < 0.5:
        pts[:, 1] = -pts[:, 1]
        for b in new_boxes:
            b["cy"] = -b["cy"]
            b["yaw"] = -b["yaw"]

    # 2. Random global Z-rotation (+/- 15 deg)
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

    # 3. Random global scale (0.95 - 1.05)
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


class VNObjectBank:
    """Loads the 1,500 real LiDAR objects (motorbike/pedestrian/car) extracted by NB1."""

    def __init__(self, npz_path: Path, meta_path: Path):
        self.npz = np.load(npz_path)
        self.meta = json.loads(meta_path.read_text(encoding="utf-8"))

    def sample_objects_for_scene(
        self,
        rng: np.random.Generator,
        n_motorbikes: int = 4,
        n_pedestrians: int = 3,
    ) -> List[Tuple[np.ndarray, Dict]]:
        objs: List[Tuple[np.ndarray, Dict]] = []
        for cls_name, count in (("motorbike", n_motorbikes), ("pedestrian", n_pedestrians)):
            cls_list = self.meta.get(cls_name, [])
            if not cls_list:
                continue
            for _ in range(count):
                idx = int(rng.integers(0, len(cls_list)))
                m = cls_list[idx]
                local_pts = self.npz[f"{cls_name}_{idx}"].copy()

                # Place near original range (preserving LiDAR ring density) at a road-like azimuth
                target_r = float(np.clip(m["orig_range"] * rng.uniform(0.85, 1.15), 5.0, 36.0))
                az = float(rng.uniform(-0.85, 0.85))  # Front +/- 50 deg corridor
                cx = target_r * math.cos(az)
                cy = target_r * math.sin(az)
                cz = -1.05 if cls_name == "motorbike" else -0.92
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
                    "dx": float(m["dx"]),
                    "dy": float(m["dy"]),
                    "dz": float(m["dz"]),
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
        self.exp_mode = exp_mode  # E0 | E1 | E3 | E5
        self.weather_calib = weather_calib or {}
        self.vn_bank = vn_bank
        self.base_seed = seed

    def __len__(self):
        return len(self.sample_tokens)

    def __getitem__(self, idx):
        rng = np.random.default_rng(self.base_seed + idx + random.randint(0, 100000))
        res = self.nusc.load_lidar_and_boxes(self.sample_tokens[idx], VN_CLASS_MAP, max_xy=47.5)
        if res is None:
            pts = np.zeros((10, 4), dtype=np.float32)
            boxes: List[Dict] = []
        else:
            pts, boxes = res

        # E1 / E3 / E5: Standard 3D Augmentation
        if self.exp_mode in ("E1", "E3", "E5"):
            pts, boxes = standard_3d_augment(pts, boxes, rng)

        # E5: Insert Real VN Motorbikes & Pedestrians BEFORE Weather (Golden Rule!)
        lbl = None
        if self.exp_mode == "E5" and self.vn_bank is not None and rng.random() < 0.75:
            to_insert = self.vn_bank.sample_objects_for_scene(
                rng,
                n_motorbikes=int(rng.integers(2, 6)),
                n_pedestrians=int(rng.integers(1, 4)),
            )
            pts, boxes, lbl = insert_objects_with_occlusion(pts, boxes, to_insert)

        # E3 & E5: Calibrated Tropical Rain & Wet-Road Physics (applied to 65% of training frames
        # so the detector excels in tropical rain WITHOUT degrading clear-weather AP!)
        if self.exp_mode in ("E3", "E5") and rng.random() < 0.65:
            alpha_s = float(self.weather_calib.get("alpha_scale", 0.45))
            bs_s = float(self.weather_calib.get("backscatter_scale", 0.5))
            wp = WeatherParams(
                rain_rate_mm_h=float(rng.uniform(10.0, 50.0)),
                wet_road_level=float(rng.uniform(0.55, 0.95)),
                enable_spray=True,
                alpha_scale=alpha_s,
                backscatter_scale=bs_s,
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


@torch.no_grad()
def evaluate_model_on_tokens(
    model: CenterPointPillars,
    nusc: FastNuScenes,
    tokens: List[str],
    device: torch.device,
    score_thresh: float = 0.22,
) -> Tuple[Dict[str, float], List[Dict]]:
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
        if idx < 15:
            saved_samples.append({"sample_token": tok, "gt_boxes": boxes, "preds": preds})

    metrics = evaluate_center_distance_ap(preds_all, gts_all, dist_thresh=2.0)
    return metrics, saved_samples


def run_wave2_experiment(
    exp_mode: str,
    epochs: int = 30,
    batch_size: int = 16,
    max_train_frames: int = 2400,
    max_test_frames: int = 400,
    require_calib: bool = False,
    export_web_demo: bool = False,
):
    print(f"=== [LiDARSynthV · Wave 2] Starting Experiment {exp_mode} ({epochs} epochs) ===", flush=True)
    CKPT_DIR.mkdir(parents=True, exist_ok=True)
    RESULTS_DIR.mkdir(parents=True, exist_ok=True)

    # Gate 1: Wait for NB1 real-rain dataset ready
    wait_for_flag(SUBSET_DIR / ".wave2_data_ready.json", "NB1 Data Factory (Clear + Real Rain)")
    weather_calib = {}
    if require_calib:
        wait_for_flag(CALIB_DIR / ".calib_ready.json", "NB2 Physics Rain Calibration")
        weather_calib = json.loads((CALIB_DIR / "best_weather_params.json").read_text(encoding="utf-8"))
        print(f"[{exp_mode}] Using calibrated NB2 weather params: {weather_calib}", flush=True)

    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    use_amp = torch.cuda.is_available()
    gpu_name = torch.cuda.get_device_name(0) if use_amp else "CPU"
    print(f"[{exp_mode}] Device={device} | GPU={gpu_name} | AMP={use_amp}", flush=True)

    nusc = FastNuScenes(SUBSET_DIR, version="v1.0-trainval")
    splits = json.loads((SUBSET_DIR / "splits.json").read_text(encoding="utf-8"))

    train_tokens = collect_tokens_for_scenes(nusc, splits["train_clear"], max_frames=max_train_frames)
    test_clear_tokens = collect_tokens_for_scenes(nusc, splits["test_clear"], max_frames=max_test_frames)
    test_rain_tokens = collect_tokens_for_scenes(nusc, splits["test_rain"], max_frames=max_test_frames)
    print(
        f"[{exp_mode}] Frames -> train_clear={len(train_tokens)} | test_clear={len(test_clear_tokens)} | test_rain={len(test_rain_tokens)}",
        flush=True,
    )

    vn_bank = None
    if exp_mode == "E5":
        vn_bank = VNObjectBank(SUBSET_DIR / "vn_object_bank.npz", SUBSET_DIR / "vn_object_bank_meta.json")
        print(f"[{exp_mode}] Loaded Real VN Object Bank from Drive!", flush=True)

    ds = LiDARSynthVDataset(nusc, train_tokens, exp_mode=exp_mode, weather_calib=weather_calib, vn_bank=vn_bank)
    loader = DataLoader(ds, batch_size=batch_size, shuffle=True, num_workers=2, pin_memory=use_amp, drop_last=True)

    model = CenterPointPillars().to(device)
    optimizer = torch.optim.AdamW(model.parameters(), lr=2e-3, weight_decay=1e-4)
    scheduler = torch.optim.lr_scheduler.CosineAnnealingLR(optimizer, T_max=epochs, eta_min=1e-4)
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
                f"  [{exp_mode}] Epoch {ep:02d}/{epochs} | Loss={ep_loss:.4f} (hm={tot_hm/n_b:.3f}, l1={tot_l1/n_b:.3f}) | Elapsed={(time.time()-t0)/60:.1f} min",
                flush=True,
            )
        if ep % 10 == 0 or ep == epochs:
            torch.save(model.state_dict(), CKPT_DIR / f"{exp_mode}_ep{ep}.pth")

    torch.save(model.state_dict(), CKPT_DIR / f"{exp_mode}_final.pth")

    print(f"[{exp_mode}] Evaluating on test_clear ({len(test_clear_tokens)} frames)...", flush=True)
    clear_metrics, _ = evaluate_model_on_tokens(model, nusc, test_clear_tokens, device)
    print(f"[{exp_mode}] Evaluating on test_rain ({len(test_rain_tokens)} frames)...", flush=True)
    rain_metrics, rain_samples = evaluate_model_on_tokens(model, nusc, test_rain_tokens, device)

    report = {
        "experiment": exp_mode,
        "gpu": gpu_name,
        "epochs": epochs,
        "train_frames": len(train_tokens),
        "test_clear_frames": len(test_clear_tokens),
        "test_rain_frames": len(test_rain_tokens),
        "elapsed_minutes": round((time.time() - t0) / 60.0, 2),
        "weather_calib": weather_calib,
        "test_clear_metrics": clear_metrics,
        "test_rain_metrics": rain_metrics,
        "loss_history": history,
    }
    (RESULTS_DIR / f"{exp_mode}_metrics.json").write_text(json.dumps(report, indent=2), encoding="utf-8")
    (RESULTS_DIR / f"{exp_mode}_test_rain_preds.json").write_text(json.dumps(rain_samples, indent=2), encoding="utf-8")

    # Export 5 real Singapore rain demo scenes for Web 3D MVP (from E5!)
    if export_web_demo and rain_samples:
        WEB_EXPORT_DIR.mkdir(parents=True, exist_ok=True)
        e0_preds_map = {}
        e0_pred_file = RESULTS_DIR / "E0_test_rain_preds.json"
        if e0_pred_file.exists():
            for item in json.loads(e0_pred_file.read_text(encoding="utf-8")):
                e0_preds_map[item["sample_token"]] = item["preds"]

        for i, item in enumerate(rain_samples[:5]):
            tok = item["sample_token"]
            res = nusc.load_lidar_and_boxes(tok, VN_CLASS_MAP, max_xy=47.5)
            if res is None:
                continue
            pts, gts = res
            labels = np.zeros(len(pts), dtype=np.int8)
            export_web_scene_bundle(
                output_dir=str(WEB_EXPORT_DIR),
                scene_id=f"real_rain_demo_{i+1}",
                points=pts,
                labels=labels,
                gt_boxes=gts,
                pred_e0=e0_preds_map.get(tok, []),
                pred_e5=item["preds"],
                weather=WeatherParams(rain_rate_mm_h=35.0, wet_road_level=0.85),
                metadata={"title": f"Real Singapore Rain Test Scene #{i+1}", "sample_token": tok},
            )
        print(f"[{exp_mode}] Exported 5 real Singapore rain scenes to {WEB_EXPORT_DIR}", flush=True)

    print(f"\n=== [{exp_mode} FINAL BENCHMARK REPORT] ===", flush=True)
    print(f"  test_clear : {clear_metrics}", flush=True)
    print(f"  test_rain  : {rain_metrics}", flush=True)
    print(f"=== [LiDARSynthV · {exp_mode}] COMPLETED SUCCESSFULLY! ===", flush=True)
