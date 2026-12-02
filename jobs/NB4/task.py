"""
NB4 (Sequential GPU Pack) — Component Ablation: Stage 1 E3 (Rain Only) -> Stage 2 E4 (VN Objects Only)
======================================================================================================
Proves the isolated contribution of Tropical Rain Physics (E3) and Real VN Object Insertion
with Range Image Occlusion (E4) before combining both in E5! (~2.5-3.5 hours total).
"""

import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO_ROOT / "python_pipeline"))

from train_experiment import run_stage_experiment

if __name__ == "__main__":
    print("=== [NB4] Starting Component Ablation Pack: E3 (Rain Only) -> E4 (VN Objects Only) ===", flush=True)
    run_stage_experiment(
        exp_mode="E3",
        run_tag="E3_s42",
        seed=42,
        epochs=35,
        batch_size=16,
        require_calib=True,
        save_preds=False,
    )
    run_stage_experiment(
        exp_mode="E4",
        run_tag="E4_s42",
        seed=42,
        epochs=35,
        batch_size=16,
        require_calib=False,  # E4 only needs NB1 VN Object Bank
        save_preds=False,
    )
    print("=== [NB4] ALL STAGES (E3 + E4) COMPLETED! ===", flush=True)
