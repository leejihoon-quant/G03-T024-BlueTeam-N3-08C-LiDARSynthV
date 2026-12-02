"""
Acc 3 — NB3 (Mega GPU Pack): E5 (Seed 42 & 202) -> E6 (Upper-Bound) -> Final Benchmark & Top-5 Web 3D Export
============================================================================================================
Completes 3-seed Hero E5 (combined with NB2's E5_s102), runs E6 upper-bound reference,
aggregates FINAL_BENCHMARK_SUMMARY.json across E0..E6, and exports Top-5 real Singapore
rain scenes where E5 beats E0 most dramatically for the Web 3D MVP!
"""

import json
import math
import shutil
import sys
import time
from pathlib import Path

import numpy as np

REPO_ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO_ROOT / "python_pipeline"))

from fast_nuscenes import FastNuScenes
from physics_engine import WeatherParams, export_web_scene_bundle
from train_experiment import (
    CKPT_DIR,
    RESULTS_DIR,
    SUBSET_DIR,
    VN_CLASS_MAP,
    WEB_EXPORT_DIR,
    run_stage_experiment,
)


def count_matched_vn_objects(preds, gts, thresh=2.0) -> int:
    matched = 0
    for g in gts:
        if g["class"] not in ("motorbike", "pedestrian"):
            continue
        for p in preds:
            if p["class"] == g["class"] and math.hypot(p["cx"] - g["cx"], p["cy"] - g["cy"]) <= thresh:
                matched += 1
                break
    return matched


def run_final_packager():
    print("\n=== [Acc 3 · NB3 FINAL] Master Benchmark Aggregator & Top-5 Web 3D Showcase Miner ===", flush=True)
    expected = ["E0_s42", "E1_s42", "E1_s102", "E2_s42", "E3_s42", "E4_s42", "E5_s42", "E5_s102", "E5_s202", "E6_upperbound"]
    for _ in range(60):  # Wait up to 60 min for Acc 1 & Acc 2 to finish
        missing = [t for t in expected if not (RESULTS_DIR / f"{t}_metrics.json").exists()]
        if not missing:
            break
        print(f"  [NB3-FINAL] Waiting for peer notebooks ({len(missing)} left): {missing}", flush=True)
        time.sleep(60)

    all_reports = {}
    for t in expected:
        fp = RESULTS_DIR / f"{t}_metrics.json"
        if fp.exists():
            all_reports[t] = json.loads(fp.read_text(encoding="utf-8"))

    # Copy best E5 checkpoint to E5_best.pth
    e5_tags = [t for t in ("E5_s42", "E5_s102", "E5_s202") if t in all_reports]
    if e5_tags:
        best_e5 = max(e5_tags, key=lambda t: all_reports[t]["test_rain"]["mAP"])
        src = CKPT_DIR / f"{best_e5}_final.pth"
        if src.exists():
            shutil.copy2(src, CKPT_DIR / "E5_best.pth")

    def agg_group(tags):
        present = [all_reports[t] for t in tags if t in all_reports]
        if not present:
            return None
        return {
            "n_seeds": len(present),
            "clear_mAP_mean": round(float(np.mean([x["test_clear"]["mAP"] for x in present])), 2),
            "clear_mAP_std": round(float(np.std([x["test_clear"]["mAP"] for x in present])), 2),
            "rain_mAP_mean": round(float(np.mean([x["test_rain"]["mAP"] for x in present])), 2),
            "rain_mAP_std": round(float(np.std([x["test_rain"]["mAP"] for x in present])), 2),
            "rain_AP_car": round(float(np.mean([x["test_rain"]["AP_car"] for x in present])), 2),
            "rain_AP_motorbike": round(float(np.mean([x["test_rain"]["AP_motorbike"] for x in present])), 2),
            "rain_AP_pedestrian": round(float(np.mean([x["test_rain"]["AP_pedestrian"] for x in present])), 2),
        }

    master_summary = {
        "E0_clear_only": agg_group(["E0_s42"]),
        "E1_standard_aug": agg_group(["E1_s42", "E1_s102"]),
        "E2_random_noise": agg_group(["E2_s42"]),
        "E3_tropical_rain": agg_group(["E3_s42"]),
        "E4_vn_objects_only": agg_group(["E4_s42"]),
        "E5_LiDARSynthV_full": agg_group(["E5_s42", "E5_s102", "E5_s202"]),
        "E6_upperbound_real_val": agg_group(["E6_upperbound"]),
    }
    (RESULTS_DIR / "FINAL_BENCHMARK_SUMMARY.json").write_text(json.dumps(master_summary, indent=2), encoding="utf-8")
    print("\n================ [FINAL MASTER BENCHMARK E0 -> E6] ================", flush=True)
    print(json.dumps(master_summary, indent=2), flush=True)

    e0_file = RESULTS_DIR / "E0_s42_test_rain_preds.json"
    e5_file = next((RESULTS_DIR / f"{t}_test_rain_preds.json" for t in ("E5_s42", "E5_s202", "E5_s102") if (RESULTS_DIR / f"{t}_test_rain_preds.json").exists()), None)
    if e0_file.exists() and e5_file is not None:
        e0_map = {x["sample_token"]: x for x in json.loads(e0_file.read_text(encoding="utf-8"))}
        e5_list = json.loads(e5_file.read_text(encoding="utf-8"))
        scored = []
        for item in e5_list:
            tok = item["sample_token"]
            if tok not in e0_map:
                continue
            gts = item["gt_boxes"]
            c_e5 = count_matched_vn_objects(item["preds"], gts)
            c_e0 = count_matched_vn_objects(e0_map[tok]["preds"], gts)
            scored.append((c_e5 - c_e0, c_e5, len(gts), tok, gts, e0_map[tok]["preds"], item["preds"]))
        scored.sort(key=lambda x: (x[0], x[1], x[2]), reverse=True)

        WEB_EXPORT_DIR.mkdir(parents=True, exist_ok=True)
        local_root = Path("/content/local_subset_vn")
        nusc = FastNuScenes(local_root if (local_root / ".local_ready").exists() else SUBSET_DIR, version="v1.0-trainval")
        index_items = []
        for rank, (gain, c_e5, n_gt, tok, gts, p0, p5) in enumerate(scored[:5], start=1):
            res = nusc.load_lidar_and_boxes(tok, VN_CLASS_MAP, max_xy=47.5)
            if res is None:
                continue
            pts, _ = res
            sid = f"real_sg_win_{rank}"
            export_web_scene_bundle(
                output_dir=str(WEB_EXPORT_DIR),
                scene_id=sid,
                points=pts,
                labels=np.zeros(len(pts), dtype=np.int8),
                gt_boxes=gts,
                pred_e0=p0,
                pred_e5=p5,
                weather=WeatherParams(rain_rate_mm_h=35.0, wet_road_level=0.85),
                metadata={"title": f"Real Singapore Rain Showcase #{rank} (+{gain} VN Moto/Ped by E5)", "sample_token": tok},
            )
            index_items.append({"scene_id": sid, "vn_gain_e5_over_e0": gain, "gt_count": n_gt, "e0_boxes": len(p0), "e5_boxes": len(p5)})
            print(f"  Exported Top-{rank} Web 3D Showcase: {sid} (E5 gain = +{gain} VN objects over E0!)", flush=True)
        (WEB_EXPORT_DIR / "showcase_index.json").write_text(json.dumps(index_items, indent=2), encoding="utf-8")

    print("=== [Acc 3 · NB3 MEGA] ALL STAGES + FINAL BENCHMARK COMPLETED! ===", flush=True)


if __name__ == "__main__":
    print("=== [Acc 3 · NB3 MEGA] Hero E5 (s42, s202) -> E6 Upper-Bound -> Master Packager ===", flush=True)
    run_stage_experiment(exp_mode="E5", run_tag="E5_s42", seed=42, epochs=40, batch_size=16, require_calib=True, save_preds=True)
    run_stage_experiment(exp_mode="E5", run_tag="E5_s202", seed=202, epochs=40, batch_size=16, require_calib=True, save_preds=True)
    run_stage_experiment(
        exp_mode="E6",
        run_tag="E6_upperbound",
        seed=202,
        epochs=15,
        batch_size=16,
        require_calib=True,
        init_ckpt_path=CKPT_DIR / "E5_s202_final.pth",
        include_val_rain=True,
        lr=5e-4,
    )
    run_final_packager()
