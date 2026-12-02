"""
NB3 (Sequential GPU Pack) — Standard Aug Baseline E1 (2 Seeds: 42 & 102) + Mean/Std Summary
===========================================================================================
Runs 2 full 35-epoch seeds of E1 sequentially (~2.5-3.5 hours total on L4/A100/T4)
to establish statistically solid Mean +/- Std for the standard-augmentation baseline.
"""

import json
import sys
from pathlib import Path

import numpy as np

REPO_ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO_ROOT / "python_pipeline"))

from train_experiment import RESULTS_DIR, run_stage_experiment

if __name__ == "__main__":
    print("=== [NB3] Starting Sequential E1 Multi-Seed Pack (Seed 42 -> Seed 102) ===", flush=True)
    r1 = run_stage_experiment(exp_mode="E1", run_tag="E1_s42", seed=42, epochs=35, batch_size=16, require_calib=False)
    r2 = run_stage_experiment(exp_mode="E1", run_tag="E1_s102", seed=102, epochs=35, batch_size=16, require_calib=False)

    summary = {
        "experiment": "E1",
        "seeds": [42, 102],
        "test_clear_mAP_mean": round(float(np.mean([r1["test_clear"]["mAP"], r2["test_clear"]["mAP"]])), 2),
        "test_clear_mAP_std": round(float(np.std([r1["test_clear"]["mAP"], r2["test_clear"]["mAP"]])), 2),
        "test_rain_mAP_mean": round(float(np.mean([r1["test_rain"]["mAP"], r2["test_rain"]["mAP"]])), 2),
        "test_rain_mAP_std": round(float(np.std([r1["test_rain"]["mAP"], r2["test_rain"]["mAP"]])), 2),
        "test_rain_moto_mean": round(float(np.mean([r1["test_rain"]["AP_motorbike"], r2["test_rain"]["AP_motorbike"]])), 2),
    }
    (RESULTS_DIR / "E1_multiseed_summary.json").write_text(json.dumps(summary, indent=2), encoding="utf-8")
    print("[NB3] E1 MULTI-SEED SUMMARY:", json.dumps(summary, indent=2), flush=True)
    print("=== [NB3] ALL STAGES (E1 s42 + s102) COMPLETED! ===", flush=True)
