"""
NB3 (Wave 1 — Job #2) — Pure-PyTorch CenterPoint-Pillars E0 Baseline Smoke & Benchmark
======================================================================================
Replaces legacy OpenPCDet/spconv (incompatible with Colab Python 3.13) with our clean
Pure-PyTorch CenterPoint-Pillars detector (`centerpoint_pillars.py`).

1. Verifies GPU (T4/L4/A100) and PyTorch 2.x speed.
2. Loads `v1.0-mini` (cached in Drive) -> splits Clear scenes (Train) vs Real Singapore Rain/Night (Test).
3. Trains E0 (Clear-only CenterPoint-Pillars) for 25 epochs (~2-3 mins on GPU) and evaluates
   AP on Clear vs Real Rain/Night -> immediately validates the entire training & AP pipeline!
4. Saves E0 checkpoint + metrics to /content/drive/MyDrive/LiDARSynthV/checkpoints/e0_mini.pth.
"""

import json
import os
import subprocess
import sys
import time
from pathlib import Path

import numpy as np
import torch
from torch.utils.data import DataLoader, Dataset

REPO_ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO_ROOT / "python_pipeline"))

DRIVE_ROOT = Path("/content/drive/MyDrive/LiDARSynthV")
CKPT_DIR = DRIVE_ROOT / "checkpoints"
DATA_MINI_DIR = Path("/content/data/nuscenes")
CACHE_MINI_TGZ = DRIVE_ROOT / "datasets" / "v1.0-mini.tgz"
NUSCENES_MINI_URL = "https://d36yt3mvayqw5m.cloudfront.net/public/v1.0/v1.0-mini.tgz"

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


class NuScenesMiniPillarDataset(Dataset):
    def __init__(self, samples_data):
        self.samples_data = samples_data

    def __len__(self):
        return len(self.samples_data)

    def __getitem__(self, idx):
        from centerpoint_pillars import voxelize_pillars_numpy, build_centerpoint_targets

        pts, boxes = self.samples_data[idx]
        bev = voxelize_pillars_numpy(pts)
        hm, reg, mask = build_centerpoint_targets(boxes)
        return (
            torch.from_numpy(bev),
            torch.from_numpy(hm),
            torch.from_numpy(reg),
            torch.from_numpy(mask),
        )


def load_scenes_samples(nusc, scenes):
    out = []
    for sc in scenes:
        tok = sc["first_sample_token"]
        while tok:
            res = nusc.load_lidar_and_boxes(tok, VN_CLASS_MAP, max_xy=47.0)
            if res is not None:
                out.append(res)
            tok = nusc.samples[tok]["next"]
    return out


def main():
    print("=== [LiDARSynthV · NB3] Pure-PyTorch CenterPoint-Pillars E0 Baseline (Zero-Pip) ===", flush=True)
    CKPT_DIR.mkdir(parents=True, exist_ok=True)
    DATA_MINI_DIR.mkdir(parents=True, exist_ok=True)

    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    gpu_name = torch.cuda.get_device_name(0) if torch.cuda.is_available() else "CPU (WARNING: Switch NB3 to GPU!)"
    print(f"[NB3] PyTorch={torch.__version__} | Device={device} | GPU={gpu_name}", flush=True)

    if not (DATA_MINI_DIR / "v1.0-mini").exists():
        if CACHE_MINI_TGZ.exists() and CACHE_MINI_TGZ.stat().st_size > 1_000_000_000:
            sh(f"tar -xzf '{CACHE_MINI_TGZ}' -C '{DATA_MINI_DIR}'")
        else:
            tmp = Path("/content/v1.0-mini.tgz")
            sh(f"wget -q --show-progress '{NUSCENES_MINI_URL}' -O '{tmp}'")
            sh(f"tar -xzf '{tmp}' -C '{DATA_MINI_DIR}'")

    from fast_nuscenes import FastNuScenes
    from centerpoint_pillars import (
        CenterPointPillars,
        centerpoint_loss,
        decode_predictions,
        evaluate_center_distance_ap,
        voxelize_pillars_numpy,
    )

    nusc = FastNuScenes(DATA_MINI_DIR, version="v1.0-mini")
    train_clear_scenes = []
    test_rain_night_scenes = []
    for sc in nusc.scenes:
        desc = sc["description"].lower()
        if "rain" in desc or "night" in desc:
            test_rain_night_scenes.append(sc)
        else:
            train_clear_scenes.append(sc)

    train_data = load_scenes_samples(nusc, train_clear_scenes)
    test_data = load_scenes_samples(nusc, test_rain_night_scenes)
    print(f"[NB3] Loaded frames -> Train Clear: {len(train_data)} | Test Rain/Night: {len(test_data)}", flush=True)

    train_loader = DataLoader(NuScenesMiniPillarDataset(train_data), batch_size=8, shuffle=True, num_workers=2)
    model = CenterPointPillars().to(device)
    opt = torch.optim.AdamW(model.parameters(), lr=1.5e-3, weight_decay=1e-4)
    epochs = 25 if torch.cuda.is_available() else 5

    t0 = time.time()
    for ep in range(1, epochs + 1):
        model.train()
        tot_loss = 0.0
        for bev, hm, reg, mask in train_loader:
            bev, hm, reg, mask = bev.to(device), hm.to(device), reg.to(device), mask.to(device)
            opt.zero_grad()
            hm_out, reg_out = model(bev)
            loss, _, _ = centerpoint_loss(hm_out, reg_out, hm, reg, mask)
            loss.backward()
            opt.step()
            tot_loss += float(loss.item())
        if ep % 5 == 0 or ep == 1 or ep == epochs:
            print(f"  [E0] Epoch {ep:02d}/{epochs} | Loss={tot_loss/len(train_loader):.4f} | Elapsed={time.time()-t0:.1f}s", flush=True)

    # Evaluate on Train-Clear subset & Held-out Rain/Night Singapore scenes
    model.eval()
    def eval_split(split_data):
        preds_all, gts_all = [], []
        for pts, boxes in split_data:
            bev = torch.from_numpy(voxelize_pillars_numpy(pts)).unsqueeze(0).to(device)
            with torch.no_grad():
                hm_out, reg_out = model(bev)
            preds_all.append(decode_predictions(hm_out[0], reg_out[0], score_thresh=0.22))
            gts_all.append(boxes)
        return evaluate_center_distance_ap(preds_all, gts_all, dist_thresh=2.0)

    clear_metrics = eval_split(train_data[:40])
    rain_metrics = eval_split(test_data)

    torch.save(model.state_dict(), CKPT_DIR / "e0_mini_centerpoint_pillars.pth")
    report = {
        "model": "CenterPoint-Pillars (Pure PyTorch 2.x)",
        "device": gpu_name,
        "epochs": epochs,
        "e0_clear_metrics": clear_metrics,
        "e0_rain_night_metrics": rain_metrics,
    }
    (CKPT_DIR / "nb3_e0_mini_report.json").write_text(json.dumps(report, indent=2), encoding="utf-8")
    print("\n=== [NB3 E0 BASELINE REPORT] ===", flush=True)
    print(json.dumps(report, indent=2), flush=True)
    print("=== [LiDARSynthV · NB3] COMPLETED SUCCESSFULLY! ===", flush=True)


if __name__ == "__main__":
    main()
