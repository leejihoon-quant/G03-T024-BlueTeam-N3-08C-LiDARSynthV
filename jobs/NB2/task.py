"""
Acc 2 — NB2 (Mega GPU Pack): E3 (Rain Only) -> E4 (VN Objects Only) -> E5 (Seed 102)
====================================================================================
Runs component ablations + 2nd seed of Hero E5 sequentially (~2-3h on L4/A100/T4).
"""

import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO_ROOT / "python_pipeline"))

from train_experiment import run_stage_experiment

if __name__ == "__main__":
    print("=== [Acc 2 · NB2 MEGA] Ablation + E5 Seed 102 Pack: E3 -> E4 -> E5(s102) ===", flush=True)
    run_stage_experiment(exp_mode="E3", run_tag="E3_s42", seed=42, epochs=35, batch_size=16, require_calib=True)
    run_stage_experiment(exp_mode="E4", run_tag="E4_s42", seed=42, epochs=35, batch_size=16, require_calib=False)
    run_stage_experiment(exp_mode="E5", run_tag="E5_s102", seed=102, epochs=40, batch_size=16, require_calib=True, save_preds=True)
    print("=== [Acc 2 · NB2 MEGA] ALL 3 STAGES (E3, E4, E5_s102) COMPLETED! ===", flush=True)
