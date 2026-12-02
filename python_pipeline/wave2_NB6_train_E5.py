"""NB6 (Wave 2 — GPU A100/L4): Full E5 LiDARSynthV (VN Objects + Calibrated Rain) + Web 3D Export"""
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO_ROOT / "python_pipeline"))

from train_experiment import run_wave2_experiment

if __name__ == "__main__":
    run_wave2_experiment(
        exp_mode="E5",
        epochs=30,
        batch_size=16,
        max_train_frames=2400,
        max_test_frames=400,
        require_calib=True,
        export_web_demo=True,
    )
