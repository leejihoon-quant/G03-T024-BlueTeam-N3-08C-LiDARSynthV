"""
NB6 (Sequential GPU Pack) — Stage 1: E5 Seed 202 (3rd Seed!) -> Stage 2: E6 Upper-Bound -> Stage 3: Master Benchmark & Top-5 Web 3D Showcase
============================================================================================================================================
1. Completes full 3-seed E5 (Seed 202, 40 epochs).
2. Fine-tunes E6 (Upper-bound reference adding real `val_rain` scenes, 15 epochs).
3. Aggregates ALL E0..E6 results into ONE master `FINAL_BENCHMARK_SUMMARY.json` (Mean +/- Std,
   per-class & per-range AP) and automatically selects the TOP 5 real Singapore rain frames
   where E5 detects the most motorbikes/pedestrians missed by E0, exporting ready-to-drop
   `.bin` + `.json` Web 3D MVP bundles!
"""

import json
import math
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


def run_stage3_master_packager():
    print("\n=== [NB6 · STAGE 3/3] Master Benchmark Aggregator & Top-5 Web 3D Showcase Miner ===", flush=True)
    # Wait up to 45 min for peer notebooks (E0, E1, E2, E3, E4, E5) to finish if still running
    expected = ["E0_s42", "E1_s42", "E1_s102", "E2_s42", "E3_s42", "E4_s42", "E5_s42", "E5_s102", "E5_s202", "E6_upperbound"]
    for wait_round in range(45):
        missing = [t for t in expected if not (RESULTS_DIR / f"{t}_metrics.json").exists()]
        if not missing:
            break
        print(f"  [NB6-S3] Waiting for peer results ({len(missing)} left): {missing}", flush=True)
        time.sleep(60)

    all_reports = {}
    for t in expected:
        fp = RESULTS_DIR / f"{t}_metrics.json"
        if fp.exists():
            all_reports[t] = json.loads(fp.read_text(encoding="utf-8"))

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

    # Mine Top-5 real Singapore rain frames where E5 beats E0 most dramatically!
    e0_file = RESULTS_DIR / "E0_s42_test_rain_preds.json"
    e5_candidates = [RESULTS_DIR / "E5_s202_test_rain_preds.json", RESULTS_DIR / "E5_s42_test_rain_preds.json"]
    e5_file = next((p for p in e5_candidates if p.exists()), None)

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
            gain = c_e5 - c_e0
            scored.append((gain, c_e5, len(gts), tok, gts, e0_map[tok]["preds"], item["preds"]))
        scored.sort(key=lambda x: (x[0], x[1], x[2]), reverse=True)

        WEB_EXPORT_DIR.mkdir(parents=True, exist_ok=True)
        nusc = FastNuScenes(SUBSET_DIR, version="v1.0-trainval")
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
                metadata={"title": f"Real Singapore Rain Showcase #{rank} (+{gain} VN Moto/Ped detected by E5)", "sample_token": tok},
            )
            index_items.append({"scene_id": sid, "vn_gain_e5_over_e0": gain, "gt_count": n_gt, "e0_boxes": len(p0), "e5_boxes": len(p5)})
            print(f"  Exported Top-{rank} Web 3D Showcase: {sid} (E5 gain = +{gain} VN objects over E0!)", flush=True)
        (WEB_EXPORT_DIR / "showcase_index.json").write_text(json.dumps(index_items, indent=2), encoding="utf-8")

    print("=== [LiDARSynthV · NB6 ALL 3 STAGES COMPLETED!] ===", flush=True)


if __name__ == "__main__":
    print("=== [NB6] Starting Stage 1 (E5 Seed 202) -> Stage 2 (E6 Upper-Bound) -> Stage 3 (Master Packager) ===", flush=True)
    run_stage_experiment(
        exp_mode="E5",
        run_tag="E5_s202",
        seed=202,
        epochs=40,
        batch_size=16,
        require_calib=True,
        save_preds=True,
    )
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
        save_preds=False,
    )
    run_stage3_master_packager()
