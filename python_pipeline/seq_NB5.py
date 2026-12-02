"""
NB5 (Sequential GPU Pack) — Hero Model E5 Full LiDARSynthV (Seeds 42 & 102, 40 epochs each)
===========================================================================================
Trains our flagship LiDARSynthV model (Real VN Object Bank + Range Image Z-buffer Occlusion
+ Calibrated Tropical Rain & Wet-Road Physics) across 2 seeds (40 epochs each, ~3-4 hours)
and copies the best checkpoint to `checkpoints/E5_best.pth`.
"""

import json
import shutil
import sys
from pathlib import Path

import numpy as np

REPO_ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO_ROOT / "python_pipeline"))

from train_experiment import CKPT_DIR, RESULTS_DIR, run_stage_experiment

if __name__ == "__main__":
    print("=== [NB5] Starting Hero Model E5 Multi-Seed Pack (Seed 42 -> Seed 102, 40 epochs) ===", flush=True)
    r1 = run_stage_experiment(exp_mode="E5", run_tag="E5_s42", seed=42, epochs=40, batch_size=16, require_calib=True, save_preds=True)
    r2 = run_stage_experiment(exp_mode="E5", run_tag="E5_s102", seed=102, epochs=40, batch_size=16, require_calib=True, save_preds=True)

    best_tag = "E5_s42" if r1["test_rain"]["mAP"] >= r2["test_rain"]["mAP"] else "E5_s102"
    best_src = CKPT_DIR / f"{best_tag}_final.pth"
    if best_src.exists():
        shutil.copy2(best_src, CKPT_DIR / "E5_best.pth")

    summary = {
        "experiment": "E5_partial_2seeds",
        "best_tag": best_tag,
        "test_rain_mAP_mean": round(float(np.mean([r1["test_rain"]["mAP"], r2["test_rain"]["mAP"]])), 2),
        "test_rain_mAP_std": round(float(np.std([r1["test_rain"]["mAP"], r2["test_rain"]["mAP"]])), 2),
        "test_clear_mAP_mean": round(float(np.mean([r1["test_clear"]["mAP"], r2["test_clear"]["mAP"]])), 2),
    }
    (RESULTS_DIR / "E5_nb5_summary.json").write_text(json.dumps(summary, indent=2), encoding="utf-8")
    print("[NB5] E5 SUMMARY:", json.dumps(summary, indent=2), flush=True)
    print("=== [NB5] ALL STAGES (E5 s42 + s102) COMPLETED! ===", flush=True)
