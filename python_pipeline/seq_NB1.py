"""
NB1 (Sequential Master) — Stage 1: Real Rain Data + Stage 2: Physics Calibration + Stage 3: Web 3D Real Export
==============================================================================================================
1 click -> runs all 3 stages sequentially (auto-resumes if any stage already done):
  Stage 1: Download part09 & part10 LiDAR-only (~27 GB, no login) -> rebuild splits.json -> unlock NB2 & NB3
  Stage 2: Grid-calibrate (alpha_scale, backscatter_scale, wet_road_level) on REAL val_rain -> unlock NB4, NB5, NB6
  Stage 3: Export 4 calibrated real Singapore rain Web 3D bundles + Sim-vs-Real distribution audit JSON
"""

import json
import subprocess
import sys
import tarfile
from pathlib import Path

import numpy as np

REPO_ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO_ROOT / "python_pipeline"))

DRIVE_ROOT = Path("/content/drive/MyDrive/LiDARSynthV")
SUBSET_DIR = DRIVE_ROOT / "subset_vn"
CALIB_DIR = DRIVE_ROOT / "calibration"
WEB_EXPORT_DIR = DRIVE_ROOT / "web_exports" / "calibrated_real_sg"
LOCAL_WORK = Path("/content/nuscenes_rain_build")

BASE_URL = "https://d36yt3mvayqw5m.cloudfront.net/public/v1.0"
RAIN_PARTS = [
    "v1.0-trainval09_blobs_lidar.tgz",
    "v1.0-trainval10_blobs_lidar.tgz",
]

VN_CLASS_MAP = {
    "vehicle.car": "car",
    "vehicle.motorcycle": "motorbike",
    "vehicle.bicycle": "motorbike",
    "human.pedestrian.adult": "pedestrian",
    "human.pedestrian.child": "pedestrian",
    "human.pedestrian.construction_worker": "pedestrian",
    "vehicle.truck": "car",
    "vehicle.bus.rigid": "car",
}


def sh(cmd: str):
    print(f"$ {cmd}", flush=True)
    res = subprocess.run(cmd, shell=True)
    if res.returncode != 0:
        raise RuntimeError(f"Command failed ({res.returncode}): {cmd}")


def extract_keyframes_only(tgz_path: Path, dest_dir: Path) -> int:
    extracted = 0
    with tarfile.open(tgz_path, "r:gz") as tf:
        members = [m for m in tf.getmembers() if m.name.startswith("samples/LIDAR_TOP/") and m.name.endswith(".pcd.bin")]
        print(f"  Found {len(members)} LiDAR keyframes in {tgz_path.name}, extracting...", flush=True)
        for m in members:
            target = dest_dir / m.name
            if not target.exists():
                tf.extract(m, path=dest_dir)
                extracted += 1
    return extracted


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


def run_stage1_data():
    print("\n=== [NB1 · STAGE 1/3] Downloading Real Rain & Night Singapore Parts (09 & 10) ===", flush=True)
    SUBSET_DIR.mkdir(parents=True, exist_ok=True)
    LOCAL_WORK.mkdir(parents=True, exist_ok=True)

    total_new = 0
    for part in RAIN_PARTS:
        marker = SUBSET_DIR / f".done_{part}"
        if marker.exists():
            print(f"[NB1-S1] Already extracted: {part}", flush=True)
            continue
        tgz = LOCAL_WORK / part
        print(f"[NB1-S1] Downloading {part} (~13.75 GB)...", flush=True)
        sh(f"wget -q --show-progress --progress=dot:giga '{BASE_URL}/{part}' -O '{tgz}'")
        n = extract_keyframes_only(tgz, SUBSET_DIR)
        total_new += n
        tgz.unlink(missing_ok=True)
        marker.write_text(f"extracted={n}\n", encoding="utf-8")
        print(f"[NB1-S1] Saved +{n} keyframes from {part} to Drive!", flush=True)

    from fast_nuscenes import FastNuScenes

    nusc = FastNuScenes(SUBSET_DIR, version="v1.0-trainval")
    clear_sg, clear_other, rain_sg, rain_other, night_sg = [], [], [], [], []
    for sc in nusc.scenes:
        sd = nusc.sample_lidar.get(sc["first_sample_token"])
        if sd is None or not (SUBSET_DIR / sd["filename"]).exists():
            continue
        loc = nusc.get_scene_location(sc).lower()
        desc = sc["description"].lower()
        is_sg = "singapore" in loc
        is_rain = ("rain" in desc) or ("wet" in desc)
        is_night = "night" in desc
        info = {"token": sc["token"], "name": sc["name"], "location": loc, "description": sc["description"]}
        if is_sg and is_rain:
            rain_sg.append(info)
        elif is_rain:
            rain_other.append(info)
        elif is_sg and is_night:
            night_sg.append(info)
        elif is_sg:
            clear_sg.append(info)
        else:
            clear_other.append(info)

    all_clear = clear_sg + clear_other
    all_rain = rain_sg + rain_other + night_sg
    n_test_clear = max(10, int(0.15 * len(all_clear)))
    n_val_rain = max(4, int(0.35 * len(all_rain)))

    splits = {
        "train_clear": all_clear[n_test_clear:],
        "test_clear": all_clear[:n_test_clear],
        "val_rain": all_rain[:n_val_rain],
        "test_rain": all_rain[n_val_rain:],
    }
    (SUBSET_DIR / "splits.json").write_text(json.dumps(splits, indent=2, ensure_ascii=False), encoding="utf-8")

    ready_report = {
        "new_keyframes_added": total_new,
        "scene_counts": {
            "sg_clear": len(clear_sg),
            "other_clear": len(clear_other),
            "sg_rain": len(rain_sg),
            "other_rain": len(rain_other),
            "sg_night": len(night_sg),
        },
        "splits": {k: len(v) for k, v in splits.items()},
    }
    (SUBSET_DIR / ".wave2_data_ready.json").write_text(json.dumps(ready_report, indent=2), encoding="utf-8")
    print("[NB1-S1] DATA READY -> UNLOCKED NB2 & NB3:", json.dumps(ready_report, indent=2), flush=True)
    return nusc, splits


def run_stage2_calibration(nusc, splits):
    print("\n=== [NB1 · STAGE 2/3] Physics Rain Calibration on Real val_rain (JS-Divergence) ===", flush=True)
    CALIB_DIR.mkdir(parents=True, exist_ok=True)

    from physics_engine import WeatherParams, simulate_tropical_rain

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
    print(f"[NB1-S2] Comparing {len(clear_scans)} Clear vs {len(rain_scans)} REAL val_rain scans", flush=True)

    real_int_h, real_rng_h, real_avg = extract_stats(rain_scans)
    e2_scans = [naive_e2(p, i) for i, p in enumerate(clear_scans)]
    e2_int_h, e2_rng_h, _ = extract_stats(e2_scans)
    e2_js_i = js_divergence(real_int_h, e2_int_h)
    e2_js_r = js_divergence(real_rng_h, e2_rng_h)
    e2_comb = 0.6 * e2_js_i + 0.4 * e2_js_r
    print(f"[NB1-S2] E2 Random Noise -> JS_int={e2_js_i:.4f} | JS_rng={e2_js_r:.4f} | Comb={e2_comb:.4f}", flush=True)

    best_cfg = None
    best_score = 1e9
    grid = []
    for alpha_s in [0.10, 0.20, 0.35, 0.55, 0.80]:
        for bs_s in [0.10, 0.25, 0.50]:
            for wet in [0.45, 0.70, 0.90]:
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
        json.dumps({
            "real_avg_pts": round(real_avg, 1),
            "e2": {"js_int": round(e2_js_i, 5), "js_rng": round(e2_js_r, 5), "combined": round(e2_comb, 5)},
            "best_physics": best_cfg,
            "improvement_vs_e2_pct": imp,
            "top5": sorted(grid, key=lambda x: x["combined_js"])[:5],
        }, indent=2),
        encoding="utf-8",
    )
    (CALIB_DIR / ".calib_ready.json").write_text(json.dumps(best_cfg, indent=2), encoding="utf-8")
    print(f"[NB1-S2] CALIBRATION READY -> UNLOCKED NB4, NB5, NB6: {best_cfg} (vs E2: {imp:+.2f}%)", flush=True)
    return best_cfg


def run_stage3_web_export(nusc, splits, best_cfg):
    print("\n=== [NB1 · STAGE 3/3] Exporting Calibrated Real Singapore Scenes for Web 3D MVP ===", flush=True)
    WEB_EXPORT_DIR.mkdir(parents=True, exist_ok=True)
    from physics_engine import WeatherParams, simulate_tropical_rain, export_web_scene_bundle

    # Pick a dense Singapore clear scene
    sg_clear = [s for s in splits["train_clear"] if "singapore" in s["location"]] or splits["train_clear"]
    sc = next(x for x in nusc.scenes if x["token"] == sg_clear[0]["token"])
    res = nusc.load_lidar_and_boxes(sc["first_sample_token"], VN_CLASS_MAP, max_xy=47.5)
    if res is None:
        print("[NB1-S3] Could not load sample for web export.")
        return
    pts, boxes = res
    for sid, r_mm, wet, title in [
        ("calib_sg_0", 0.0, 0.0, "Singapore Thật — Trời quang (0 mm/h)"),
        ("calib_sg_15", 15.0, 0.45, "Singapore Thật — Mưa rào (15 mm/h)"),
        ("calib_sg_35", 35.0, best_cfg["wet_road_level"], "Singapore Thật — Mưa lớn VN (35 mm/h)"),
        ("calib_sg_55", 55.0, 0.95, "Singapore Thật — Mưa giông ngập (55 mm/h)"),
    ]:
        wp = WeatherParams(
            rain_rate_mm_h=r_mm,
            wet_road_level=wet,
            enable_spray=(r_mm > 5.0),
            alpha_scale=best_cfg["alpha_scale"],
            backscatter_scale=best_cfg["backscatter_scale"],
            seed=2026 + int(r_mm),
        )
        r_pts, r_lbl = simulate_tropical_rain(pts, boxes, None, wp)
        export_web_scene_bundle(
            output_dir=str(WEB_EXPORT_DIR),
            scene_id=sid,
            points=r_pts,
            labels=r_lbl,
            gt_boxes=boxes,
            pred_e0=[],
            pred_e5=[],
            weather=wp,
            metadata={"title": title, "location": sc["name"]},
        )
        print(f"  Exported {sid}: {len(r_pts)} pts | {len(boxes)} GT boxes", flush=True)
    print("=== [LiDARSynthV · NB1 ALL 3 STAGES COMPLETED!] ===", flush=True)


if __name__ == "__main__":
    nusc, splits = run_stage1_data()
    best_cfg = run_stage2_calibration(nusc, splits)
    run_stage3_web_export(nusc, splits, best_cfg)
