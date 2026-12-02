"""
NB1 Job #10 (FINAL) — Push Top-5 Real Singapore Rain Demo Scenes + Final JSON Reports to GitHub
                      & Auto-Shutdown Colab GPU Runtime
===============================================================================================
Pushes compact final assets (~3-5 MB) to branch `assets/final_demo` on GitHub so the local
Web 3D MVP can pull them immediately without manual Drive downloads, then unassigns GPU.
"""

import json
import os
import shutil
import subprocess
from pathlib import Path

DRIVE_ROOT = Path("/content/drive/MyDrive/LiDARSynthV")
GITHUB_REPO = os.environ["GITHUB_REPO"].replace("https://github.com/", "").strip("/")
GITHUB_TOKEN = os.environ["GITHUB_TOKEN"].strip()
AUTH_URL = f"https://x-access-token:{GITHUB_TOKEN}@github.com/{GITHUB_REPO}.git"

STAGE_DIR = Path("/content/final_assets_push")


def run(cmd, cwd=None):
    res = subprocess.run(cmd, cwd=cwd, capture_output=True, text=True)
    if res.returncode != 0:
        raise RuntimeError(f"Command failed: {cmd}\n{res.stderr}")
    return res.stdout


def main():
    print("=== [NB1 · Job #10 FINAL] Packaging Real SG Rain Scenes + Final Metrics to GitHub ===", flush=True)
    if STAGE_DIR.exists():
        shutil.rmtree(STAGE_DIR)
    (STAGE_DIR / "scenes").mkdir(parents=True, exist_ok=True)
    (STAGE_DIR / "reports").mkdir(parents=True, exist_ok=True)

    # 1. Copy Top-5 Real Singapore Rain Demo scenes (.bin + .json + index.json)
    demo_src = DRIVE_ROOT / "web_exports" / "final_true_rain_demo"
    if demo_src.exists():
        for f in demo_src.iterdir():
            if f.is_file():
                shutil.copy2(f, STAGE_DIR / "scenes" / f.name)
                print(f"  Staged scene asset: {f.name} ({f.stat().st_size / 1024:.1f} KB)", flush=True)

    # 2. Copy 4 Calibrated Real Singapore rain-sweep scenes (0/15/35/55 mm/h)
    calib_web = DRIVE_ROOT / "web_exports" / "calibrated_real_sg"
    if calib_web.exists():
        (STAGE_DIR / "calib_scenes").mkdir(parents=True, exist_ok=True)
        for f in calib_web.iterdir():
            if f.is_file():
                shutil.copy2(f, STAGE_DIR / "calib_scenes" / f.name)
                print(f"  Staged calib asset: {f.name} ({f.stat().st_size / 1024:.1f} KB)", flush=True)

    # 3. Copy final JSON benchmark & calibration reports
    for rel in [
        "results/TRUE_RAIN_BENCHMARK_FINAL.json",
        "results/FINAL_SPLIT_BENCHMARK.json",
        "results/E0_s42_metrics.json",
        "results/E1_s42_metrics.json",
        "results/E1_s102_metrics.json",
        "results/E2_s42_metrics.json",
        "results/E3_s42_metrics.json",
        "results/E5_s42_metrics.json",
        "results/E5_v2_s42_metrics.json",
        "results/E6_upperbound_metrics.json",
        "calibration/wave2_calibration_report.json",
        "calibration/best_weather_params.json",
        "subset_vn/nb1_data_report.json",
    ]:
        src = DRIVE_ROOT / rel
        if src.exists():
            shutil.copy2(src, STAGE_DIR / "reports" / src.name)
            print(f"  Staged report: {src.name}", flush=True)

    # Push cleanly to dedicated branch `assets/final_demo`
    run(["git", "init"], cwd=STAGE_DIR)
    run(["git", "config", "user.name", "NB1-FinalExporter"], cwd=STAGE_DIR)
    run(["git", "config", "user.email", "nb1@lidarsynthv.local"], cwd=STAGE_DIR)
    run(["git", "checkout", "-b", "assets/final_demo"], cwd=STAGE_DIR)
    run(["git", "add", "."], cwd=STAGE_DIR)
    run(["git", "commit", "-m", "assets: final Top-5 real Singapore rain scenes + calibrated scenes + E0-E6 JSON reports"], cwd=STAGE_DIR)
    run(["git", "remote", "add", "origin", AUTH_URL], cwd=STAGE_DIR)
    run(["git", "push", "-f", "origin", "assets/final_demo"], cwd=STAGE_DIR)
    print("=== [NB1 · Job #10] PUSHED ALL FINAL ASSETS TO origin/assets/final_demo! ===", flush=True)


if __name__ == "__main__":
    main()
