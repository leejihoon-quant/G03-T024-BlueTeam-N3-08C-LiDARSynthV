"""
NB2 (Sequential GPU Pack) — Low Baselines: Stage 1 E0 (Clear) -> Stage 2 E2 (Random Noise)
==========================================================================================
Runs 2 full 35-epoch experiments sequentially (~2-3 hours total on L4/A100/T4).
Auto-skips any stage whose metrics JSON already exists on Drive.
"""

import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO_ROOT / "python_pipeline"))

from train_experiment import run_stage_experiment

if __name__ == "__main__":
    print("=== [NB2] Starting Sequential Baselines Pack: E0 (Clear) -> E2 (Random Noise) ===", flush=True)
    run_stage_experiment(
        exp_mode="E0",
        run_tag="E0_s42",
        seed=42,
        epochs=35,
        batch_size=16,
        require_calib=False,
        save_preds=True,   # Saved for NB6 Top-5 E5-vs-E0 Web 3D Showcase!
    )
    run_stage_experiment(
        exp_mode="E2",
        run_tag="E2_s42",
        seed=42,
        epochs=35,
        batch_size=16,
        require_calib=False,
        save_preds=False,
    )
    print("=== [NB2] ALL STAGES (E0 + E2) COMPLETED! ===", flush=True)
