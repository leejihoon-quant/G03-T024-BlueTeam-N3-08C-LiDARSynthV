"""
PA1 on NB1 — Stage 1: E3 (Rain Only) -> Stage 2: E5_v2 (Ground-aligned VN Objects + Rain)
             -> Stage 3: Strict Split Benchmark (test_clear vs test_rain_only vs test_night_dry)
================================================================================================
Runs directly on NB1 (Tesla T4, local NVMe SSD already warm -> ~30-35 min total).
"""

import json
import sys
from pathlib import Path

import torch

REPO_ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO_ROOT / "python_pipeline"))

from centerpoint_pillars import CenterPointPillars
from fast_nuscenes import FastNuScenes
from train_experiment import (
    CKPT_DIR,
    LOCAL_CACHE_DIR,
    RESULTS_DIR,
    SUBSET_DIR,
    collect_tokens_for_scenes,
    evaluate_model_on_tokens,
    run_stage_experiment,
    wait_for_data_ready,
)


def run_strict_split_evaluation():
    print("\n================ [STAGE 3/3: STRICT SPLIT BENCHMARK (CLEAR vs TRUE RAIN vs NIGHT DRY)] ================", flush=True)
    wait_for_data_ready()
    data_root = LOCAL_CACHE_DIR if (LOCAL_CACHE_DIR / ".local_ready").exists() else SUBSET_DIR
    nusc = FastNuScenes(data_root, version="v1.0-trainval")
    splits = json.loads((SUBSET_DIR / "splits.json").read_text(encoding="utf-8"))

    # Strictly separate TRUE RAIN scenes (rain/wet in description) from DRY NIGHT scenes!
    all_eval_adverse = splits.get("test_rain", [])
    true_rain_scenes = [s for s in all_eval_adverse if ("rain" in s["description"].lower() or "wet" in s["description"].lower())]
    night_dry_scenes = [s for s in all_eval_adverse if not ("rain" in s["description"].lower() or "wet" in s["description"].lower())]

    # Also include val_rain true-rain scenes ONLY for diagnostic check if test_rain has few true-rain scenes
    clear_toks = collect_tokens_for_scenes(nusc, splits["test_clear"], max_frames=400)
    rain_only_toks = collect_tokens_for_scenes(nusc, true_rain_scenes, max_frames=400)
    night_dry_toks = collect_tokens_for_scenes(nusc, night_dry_scenes, max_frames=400)
    print(
        f"[SPLIT EVAL] Scenes: test_clear={len(splits['test_clear'])} ({len(clear_toks)} fr) | "
        f"test_rain_only={len(true_rain_scenes)} ({len(rain_only_toks)} fr) | "
        f"test_night_dry={len(night_dry_scenes)} ({len(night_dry_toks)} fr)",
        flush=True,
    )

    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    tags = ["E0_s42", "E1_s42", "E1_s102", "E2_s42", "E3_s42", "E5_s42", "E5_s202", "E5_v2_s42", "E6_upperbound"]
    table = {}

    for tag in tags:
        ckpt = CKPT_DIR / f"{tag}_final.pth"
        if not ckpt.exists():
            continue
        model = CenterPointPillars().to(device)
        model.load_state_dict(torch.load(ckpt, map_location=device))
        c_m, _, _ = evaluate_model_on_tokens(model, nusc, clear_toks, device, save_limit=0)
        r_m, r_rng, _ = evaluate_model_on_tokens(model, nusc, rain_only_toks, device, save_limit=0) if rain_only_toks else ({}, {}, [])
        n_m, _, _ = evaluate_model_on_tokens(model, nusc, night_dry_toks, device, save_limit=0) if night_dry_toks else ({}, {}, [])
        table[tag] = {
            "test_clear": c_m,
            "test_rain_only": r_m,
            "test_rain_only_by_range": r_rng,
            "test_night_dry": n_m,
        }
        print(
            f"  {tag:14s} | Clear={c_m.get('mAP',0):5.2f} | TRUE_RAIN={r_m.get('mAP',0):5.2f} "
            f"(Car={r_m.get('AP_car',0):5.2f}, Moto={r_m.get('AP_motorbike',0):5.2f}, Ped={r_m.get('AP_pedestrian',0):5.2f}) "
            f"| NightDry={n_m.get('mAP',0):5.2f}",
            flush=True,
        )

    out_path = RESULTS_DIR / "FINAL_SPLIT_BENCHMARK.json"
    out_path.write_text(json.dumps(table, indent=2), encoding="utf-8")
    print(f"=== [PA1 DONE] Saved strict split benchmark to {out_path} ===", flush=True)


if __name__ == "__main__":
    print("=== [NB1 · PA1] Stage 1: E3_s42 -> Stage 2: E5_v2_s42 (Ground-Aligned) -> Stage 3: Strict Split Eval ===", flush=True)
    run_stage_experiment(exp_mode="E3", run_tag="E3_s42", seed=42, epochs=35, batch_size=16, require_calib=True, save_preds=False)
    run_stage_experiment(exp_mode="E5", run_tag="E5_v2_s42", seed=42, epochs=40, batch_size=16, require_calib=True, save_preds=True)
    run_strict_split_evaluation()
