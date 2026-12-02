"""
NB1 (Wave 1.5) — Download Real Rain & Night Singapore Parts (part09 & part10 LiDAR-only)
========================================================================================
Adds real Rain & Night Singapore scenes to `subset_vn/` (keeping existing part01 & part02
clear scenes & 1,500 VN Object Bank intact), updates `splits.json` with `val_rain` &
`test_rain`, and writes `.wave2_data_ready.json` to automatically unlock NB2–NB6!
"""

import json
import subprocess
import sys
import tarfile
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO_ROOT / "python_pipeline"))

DRIVE_ROOT = Path("/content/drive/MyDrive/LiDARSynthV")
SUBSET_DIR = DRIVE_ROOT / "subset_vn"
LOCAL_WORK = Path("/content/nuscenes_rain_build")

BASE_URL = "https://d36yt3mvayqw5m.cloudfront.net/public/v1.0"
RAIN_PARTS = [
    "v1.0-trainval09_blobs_lidar.tgz",
    "v1.0-trainval10_blobs_lidar.tgz",
]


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


def main():
    print("=== [LiDARSynthV · NB1] Downloading Real Rain & Night Singapore Parts (09 & 10) ===", flush=True)
    SUBSET_DIR.mkdir(parents=True, exist_ok=True)
    LOCAL_WORK.mkdir(parents=True, exist_ok=True)

    total_new = 0
    for part in RAIN_PARTS:
        marker = SUBSET_DIR / f".done_{part}"
        if marker.exists():
            print(f"[NB1] Already extracted: {part}", flush=True)
            continue
        tgz = LOCAL_WORK / part
        print(f"[NB1] Downloading {part} (~13.75 GB)...", flush=True)
        sh(f"wget -q --show-progress --progress=dot:giga '{BASE_URL}/{part}' -O '{tgz}'")
        n = extract_keyframes_only(tgz, SUBSET_DIR)
        total_new += n
        tgz.unlink(missing_ok=True)
        marker.write_text(f"extracted={n}\n", encoding="utf-8")
        print(f"[NB1] Saved +{n} keyframes from {part} to Drive!", flush=True)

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
    print("[NB1] WAVE 2 DATA READY:", json.dumps(ready_report, indent=2), flush=True)
    print("=== [LiDARSynthV · NB1] COMPLETED — NB2..NB6 UNLOCKED! ===", flush=True)


if __name__ == "__main__":
    main()
