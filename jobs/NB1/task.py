"""
NB1 Job #9 (90-second True-Rain Benchmark & Top-5 Real Singapore Rain Web 3D Exporter)
======================================================================================
Evaluates ALL saved checkpoints (E0, E1, E2, E3, E5, E5_v2) on the ACTUAL 38 REAL RAIN scenes
(16 Singapore Rain + 22 Boston Rain — none of which were ever seen during E0..E5_v2 training!)
and exports the Top-5 real Singapore rain frames where E5/E5_v2 beats E0 most dramatically.
"""

import json
import math
import sys
from pathlib import Path

import numpy as np
import torch

REPO_ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO_ROOT / "python_pipeline"))

from centerpoint_pillars import CenterPointPillars, decode_predictions, evaluate_center_distance_ap, voxelize_pillars_numpy
from fast_nuscenes import FastNuScenes
from physics_engine import WeatherParams, export_web_scene_bundle
from train_experiment import (
    CKPT_DIR,
    DRIVE_ROOT,
    LOCAL_CACHE_DIR,
    RESULTS_DIR,
    SUBSET_DIR,
    VN_CLASS_MAP,
    collect_tokens_for_scenes,
    evaluate_model_on_tokens,
    wait_for_data_ready,
)


def count_matched(preds, gts, classes=("motorbike", "pedestrian"), thresh=2.0) -> int:
    matched = 0
    for g in gts:
        if g["class"] not in classes:
            continue
        for p in preds:
            if p["class"] == g["class"] and math.hypot(p["cx"] - g["cx"], p["cy"] - g["cy"]) <= thresh:
                matched += 1
                break
    return matched


def main():
    print("=== [NB1 · Job #9] TRUE-RAIN BENCHMARK (38 Real Rain Scenes + 16 Singapore Rain) ===", flush=True)
    wait_for_data_ready()
    data_root = LOCAL_CACHE_DIR if (LOCAL_CACHE_DIR / ".local_ready").exists() else SUBSET_DIR
    nusc = FastNuScenes(data_root, version="v1.0-trainval")
    splits = json.loads((SUBSET_DIR / "splits.json").read_text(encoding="utf-8"))

    # Gather ALL true rain scenes from val_rain + test_rain (never used in E0..E5_v2 training!)
    adverse_pool = splits.get("val_rain", []) + splits.get("test_rain", [])
    all_true_rain = [s for s in adverse_pool if ("rain" in s["description"].lower() or "wet" in s["description"].lower())]
    sg_true_rain = [s for s in all_true_rain if "singapore" in s["location"].lower()]
    dry_night = [s for s in adverse_pool if not ("rain" in s["description"].lower() or "wet" in s["description"].lower())]

    clear_toks = collect_tokens_for_scenes(nusc, splits["test_clear"], max_frames=400)
    all_rain_toks = collect_tokens_for_scenes(nusc, all_true_rain, max_frames=600)
    sg_rain_toks = collect_tokens_for_scenes(nusc, sg_true_rain, max_frames=400)
    dry_night_toks = collect_tokens_for_scenes(nusc, dry_night, max_frames=400)

    print(
        f"[TRUE RAIN EVAL] Clear={len(clear_toks)} fr | ALL_TRUE_RAIN={len(all_true_rain)} sc ({len(all_rain_toks)} fr) | "
        f"SG_TRUE_RAIN={len(sg_true_rain)} sc ({len(sg_rain_toks)} fr) | NightDry={len(dry_night_toks)} fr",
        flush=True,
    )

    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    tags = ["E0_s42", "E1_s42", "E1_s102", "E2_s42", "E3_s42", "E5_s42", "E5_s202", "E5_v2_s42"]

    table = {}
    sg_preds_by_tag = {}

    for tag in tags:
        ckpt = CKPT_DIR / f"{tag}_final.pth"
        if not ckpt.exists():
            continue
        model = CenterPointPillars().to(device)
        model.load_state_dict(torch.load(ckpt, map_location=device))

        c_m, _, _ = evaluate_model_on_tokens(model, nusc, clear_toks, device, save_limit=0)
        r_m, r_rng, _ = evaluate_model_on_tokens(model, nusc, all_rain_toks, device, save_limit=0)
        sg_m, _, sg_samples = evaluate_model_on_tokens(
            model, nusc, sg_rain_toks, device, save_limit=120 if tag in ("E0_s42", "E5_s42", "E5_v2_s42") else 0
        )
        n_m, _, _ = evaluate_model_on_tokens(model, nusc, dry_night_toks, device, save_limit=0)

        if sg_samples:
            sg_preds_by_tag[tag] = sg_samples

        table[tag] = {
            "clear": c_m,
            "all_true_rain": r_m,
            "all_true_rain_by_range": r_rng,
            "sg_true_rain": sg_m,
            "night_dry": n_m,
        }
        print(
            f"  {tag:10s} | Clear={c_m['mAP']:5.2f} | ALL_RAIN={r_m['mAP']:5.2f} "
            f"(Car={r_m['AP_car']:5.2f}, Moto={r_m['AP_motorbike']:5.2f}, Ped={r_m['AP_pedestrian']:5.2f}) | "
            f"SG_RAIN={sg_m['mAP']:5.2f} (Moto={sg_m['AP_motorbike']:5.2f}, Ped={sg_m['AP_pedestrian']:5.2f})",
            flush=True,
        )

    out_json = RESULTS_DIR / "TRUE_RAIN_BENCHMARK_FINAL.json"
    out_json.write_text(json.dumps(table, indent=2), encoding="utf-8")

    # Export Top-5 REAL SINGAPORE RAIN frames where best E5 beats E0 most dramatically!
    best_e5_tag = "E5_v2_s42" if "E5_v2_s42" in sg_preds_by_tag else "E5_s42"
    if "E0_s42" in sg_preds_by_tag and best_e5_tag in sg_preds_by_tag:
        e0_map = {x["sample_token"]: x for x in sg_preds_by_tag["E0_s42"]}
        e5_list = sg_preds_by_tag[best_e5_tag]
        scored = []
        for item in e5_list:
            tok = item["sample_token"]
            if tok not in e0_map:
                continue
            gts = item["gt_boxes"]
            e5_all = count_matched(item["preds"], gts, classes=("car", "motorbike", "pedestrian"))
            e0_all = count_matched(e0_map[tok]["preds"], gts, classes=("car", "motorbike", "pedestrian"))
            e5_vn = count_matched(item["preds"], gts, classes=("motorbike", "pedestrian"))
            e0_vn = count_matched(e0_map[tok]["preds"], gts, classes=("motorbike", "pedestrian"))
            scored.append((e5_vn - e0_vn, e5_all - e0_all, len(gts), tok, gts, e0_map[tok]["preds"], item["preds"]))
        scored.sort(key=lambda x: (x[0], x[1], x[2]), reverse=True)

        web_dir = DRIVE_ROOT / "web_exports" / "final_true_rain_demo"
        web_dir.mkdir(parents=True, exist_ok=True)
        idx_out = []
        for rank, (vn_gain, all_gain, n_gt, tok, gts, p0, p5) in enumerate(scored[:5], start=1):
            res = nusc.load_lidar_and_boxes(tok, VN_CLASS_MAP, max_xy=47.5)
            if res is None:
                continue
            pts, _ = res
            sid = f"sg_true_rain_{rank}"
            export_web_scene_bundle(
                output_dir=str(web_dir),
                scene_id=sid,
                points=pts,
                labels=np.zeros(len(pts), dtype=np.int8),
                gt_boxes=gts,
                pred_e0=p0,
                pred_e5=p5,
                weather=WeatherParams(rain_rate_mm_h=35.0, wet_road_level=0.9),
                metadata={
                    "title": f"Real Singapore Rain #{rank} ({best_e5_tag} +{all_gain} boxes, +{vn_gain} Moto/Ped vs E0)",
                    "sample_token": tok,
                },
            )
            idx_out.append({"scene_id": sid, "vn_gain": vn_gain, "all_gain": all_gain, "gt_count": n_gt, "e0": len(p0), "e5": len(p5)})
            print(f"  Exported Top-{rank} Real SG Rain: {sid} | GT={n_gt} | +{all_gain} total boxes (+{vn_gain} Moto/Ped) vs E0", flush=True)
        (web_dir / "index.json").write_text(json.dumps(idx_out, indent=2), encoding="utf-8")

    print("=== [NB1 · Job #9] TRUE-RAIN BENCHMARK & WEB EXPORT COMPLETED! ===", flush=True)


if __name__ == "__main__":
    main()
