"""
NB2 (Wave 1.5) — Full Real-Rain Physics Calibration (alpha_scale & backscatter_scale)
=====================================================================================
Waits for NB1 `.wave2_data_ready.json`, then calibrates `alpha_scale`, `backscatter_scale`,
and `wet_road_level` against REAL Singapore Rain scenes (`val_rain`), minimizing combined
JS-Divergence (Intensity + Range) and proving physics beats E2 random noise!
Writes `calibration/.calib_ready.json` to automatically unlock NB5 (E3) and NB6 (E5)!
"""

import json
import sys
import time
from pathlib import Path

import numpy as np

REPO_ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO_ROOT / "python_pipeline"))

DRIVE_ROOT = Path("/content/drive/MyDrive/LiDARSynthV")
SUBSET_DIR = DRIVE_ROOT / "subset_vn"
CALIB_DIR = DRIVE_ROOT / "calibration"


def js_divergence(p: np.ndarray, q: np.ndarray) -> float:
    p = np.asarray(p, dtype=np.float64) + 1e-12
    q = np.asarray(q, dtype=np.float64) + 1e-12
    p /= p.sum()
    q /= q.sum()
    m = 0.5 * (p + q)
    return float(0.5 * np.sum(p * np.log(p / m)) + 0.5 * np.sum(q * np.log(q / m)))


def extract_stats(scans):
    all_int = np.concatenate([p[:, 3] for p in scans])
    all_rng = np.concatenate([np.linalg.norm(p[:, :3], axis=1) for p in scans])
    int_h, _ = np.histogram(all_int, bins=25, range=(0.0, 1.0))
    rng_h, _ = np.histogram(all_rng, bins=[0, 10, 20, 35, 55, 80])
    return int_h, rng_h, float(np.mean([len(p) for p in scans]))


def naive_e2(pts: np.ndarray, seed: int) -> np.ndarray:
    rng = np.random.default_rng(seed)
    sub = pts[rng.random(len(pts)) > 0.30].copy()
    noise = np.column_stack([
        rng.uniform(-25, 25, 350),
        rng.uniform(-25, 25, 350),
        rng.uniform(-1.5, 2.5, 350),
        rng.uniform(0.05, 0.4, 350),
    ]).astype(np.float32)
    return np.vstack([sub, noise])


def main():
    print("=== [LiDARSynthV · NB2] Waiting for NB1 Real-Rain Dataset ===", flush=True)
    CALIB_DIR.mkdir(parents=True, exist_ok=True)
    flag = SUBSET_DIR / ".wave2_data_ready.json"
    waited = 0
    while not flag.exists():
        print(f"[NB2 WAIT] Waiting for NB1 (.wave2_data_ready.json)... elapsed={waited}s", flush=True)
        time.sleep(30)
        waited += 30

    from fast_nuscenes import FastNuScenes
    from physics_engine import WeatherParams, simulate_tropical_rain

    nusc = FastNuScenes(SUBSET_DIR, version="v1.0-trainval")
    splits = json.loads((SUBSET_DIR / "splits.json").read_text(encoding="utf-8"))

    def sample_scans(scene_list, limit=30):
        scans = []
        wanted = {s["token"] for s in scene_list}
        for sc in nusc.scenes:
            if sc["token"] not in wanted:
                continue
            tok = sc["first_sample_token"]
            taken = 0
            while tok and taken < 4 and len(scans) < limit:
                res = nusc.load_lidar_and_boxes(tok, {})
                if res is not None:
                    scans.append(res[0])
                    taken += 1
                tok = nusc.samples[tok]["next"]
        return scans

    clear_scans = sample_scans(splits["train_clear"], limit=30)
    rain_scans = sample_scans(splits["val_rain"], limit=30)
    print(f"[NB2] Loaded {len(clear_scans)} clear scans vs {len(rain_scans)} REAL val_rain scans", flush=True)

    real_int_h, real_rng_h, real_avg = extract_stats(rain_scans)
    e2_scans = [naive_e2(p, i) for i, p in enumerate(clear_scans)]
    e2_int_h, e2_rng_h, _ = extract_stats(e2_scans)
    e2_comb = 0.6 * js_divergence(real_int_h, e2_int_h) + 0.4 * js_divergence(real_rng_h, e2_rng_h)
    print(f"[NB2] E2 Random Noise Baseline -> Combined JS = {e2_comb:.5f}", flush=True)

    best_cfg = None
    best_score = 1e9
    grid = []
    for alpha_s in [0.15, 0.25, 0.40, 0.60, 0.85]:
        for bs_s in [0.15, 0.35, 0.60]:
            for wet in [0.55, 0.80]:
                sim_scans = []
                for idx, p in enumerate(clear_scans):
                    wp = WeatherParams(
                        rain_rate_mm_h=30.0,
                        wet_road_level=wet,
                        enable_spray=False,
                        alpha_scale=alpha_s,
                        backscatter_scale=bs_s,
                        seed=500 + idx,
                    )
                    sp, _ = simulate_tropical_rain(p, [], None, wp)
                    sim_scans.append(sp)
                si, sr, avg_p = extract_stats(sim_scans)
                ji = js_divergence(real_int_h, si)
                jr = js_divergence(real_rng_h, sr)
                comb = 0.6 * ji + 0.4 * jr
                row = {
                    "alpha_scale": alpha_s,
                    "backscatter_scale": bs_s,
                    "wet_road_level": wet,
                    "js_intensity": round(ji, 5),
                    "js_range": round(jr, 5),
                    "combined_js": round(comb, 5),
                    "avg_points": round(avg_p, 1),
                }
                grid.append(row)
                if comb < best_score:
                    best_score = comb
                    best_cfg = row

    imp = round((1.0 - best_score / max(1e-9, e2_comb)) * 100.0, 2)
    (CALIB_DIR / "best_weather_params.json").write_text(json.dumps(best_cfg, indent=2), encoding="utf-8")
    (CALIB_DIR / "wave2_calibration_report.json").write_text(
        json.dumps({"real_avg_pts": round(real_avg, 1), "e2_combined_js": round(e2_comb, 5), "best": best_cfg, "improvement_vs_e2_pct": imp, "top5": sorted(grid, key=lambda x: x["combined_js"])[:5]}, indent=2),
        encoding="utf-8",
    )
    (CALIB_DIR / ".calib_ready.json").write_text(json.dumps(best_cfg, indent=2), encoding="utf-8")
    print(f"[NB2 WINNER] {best_cfg} | Improvement vs E2: {imp}%", flush=True)
    print("=== [LiDARSynthV · NB2] COMPLETED — NB5 & NB6 UNLOCKED! ===", flush=True)


if __name__ == "__main__":
    main()
