"""
Acc 1 — NB1 (Mega GPU Pack): E0 (Clear) -> E1 (Seed 42 & 102) -> E2 (Random Noise)
==================================================================================
Runs 4 sequential 35-epoch baseline stages (~2.5-3.5h on L4/A100/T4) with auto-resume.
"""

import json
import math
import sys
from pathlib import Path
import numpy as np

REPO_ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO_ROOT / "python_pipeline"))

from train_experiment import RESULTS_DIR, run_stage_experiment, wait_for_data_ready


def purge_nan_result(run_tag: str):
    """Deletes any prior metrics JSON whose training history contained NaN loss."""
    f = RESULTS_DIR / f"{run_tag}_metrics.json"
    if not f.exists():
        return
    try:
        data = json.loads(f.read_text(encoding="utf-8"))
        has_nan = any(
            (x.get("hm") is None or math.isnan(float(x.get("hm", 0.0))) or math.isnan(float(x.get("loss", 0.0))))
            for x in data.get("loss_history", [])
        )
        if has_nan:
            print(f"[CLEANUP] Removing NaN-polluted result {f.name} so it retrains cleanly in float32.", flush=True)
            f.unlink(missing_ok=True)
    except Exception:
        f.unlink(missing_ok=True)


if __name__ == "__main__":
    print("=== [Acc 1 · NB1 MEGA] Baselines Pack (float32 loss): E0 -> E1(s42, s102) -> E2 ===", flush=True)
    wait_for_data_ready()
    for tag in ("E0_s42", "E1_s42", "E1_s102", "E2_s42"):
        purge_nan_result(tag)
    run_stage_experiment(exp_mode="E0", run_tag="E0_s42", seed=42, epochs=35, batch_size=16, require_calib=False, save_preds=True, is_cache_builder=True)
    r1 = run_stage_experiment(exp_mode="E1", run_tag="E1_s42", seed=42, epochs=35, batch_size=16, require_calib=False)
    r2 = run_stage_experiment(exp_mode="E1", run_tag="E1_s102", seed=102, epochs=35, batch_size=16, require_calib=False)

    e1_sum = {
        "experiment": "E1",
        "seeds": [42, 102],
        "clear_mAP_mean": round(float(np.mean([r1["test_clear"]["mAP"], r2["test_clear"]["mAP"]])), 2),
        "clear_mAP_std": round(float(np.std([r1["test_clear"]["mAP"], r2["test_clear"]["mAP"]])), 2),
        "rain_mAP_mean": round(float(np.mean([r1["test_rain"]["mAP"], r2["test_rain"]["mAP"]])), 2),
        "rain_mAP_std": round(float(np.std([r1["test_rain"]["mAP"], r2["test_rain"]["mAP"]])), 2),
    }
    (RESULTS_DIR / "E1_multiseed_summary.json").write_text(json.dumps(e1_sum, indent=2), encoding="utf-8")

    run_stage_experiment(exp_mode="E2", run_tag="E2_s42", seed=42, epochs=35, batch_size=16, require_calib=False)
    print("=== [Acc 1 · NB1 MEGA] ALL 4 BASELINE STAGES COMPLETED! ===", flush=True)
