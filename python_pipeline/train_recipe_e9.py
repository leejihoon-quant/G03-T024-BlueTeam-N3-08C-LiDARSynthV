"""
E9 - why did Studio data hurt under the teammate's recipe (E8: R8 - R1 = -3 mAP, car AP -6), and does a
matched dose fix it?

E8 findings this run answers:
  * E7 (Studio v2 data, old recipe) beat E1 on real rain: +1.7 to +2.6 mAP, CI above 0, motorbike AP x2.
  * R8 (same Studio data + new recipe) lost 3 mAP to R1 on every test set, mostly cars (-6 to -7 AP),
    even on the clear set. R1 already got the motorbike gain from GT sampling.
Two suspects, both removed here:
  1. Dose. Only ~16 % of Studio v2 variants were clean; 65 % carried 5-55 mm/h rain plus spray and a quarter
     fog. The real nuScenes rain scenes are light rain, so most of the training signal was a heavier world
     than the test, thinning car returns the model then learned to expect.
  2. Double insertion. GT sampling pasted 3 motorbikes + 4 pedestrians on top of frames the Studio had
     already filled, crowding the scene and carving shadows into cars.

R9 = the E8 recipe, with:
  * half of the samples the plain real frame (GT sampling on), half a Studio variant (GT sampling off)
  * Studio variants regenerated with light rain matched to the test scenes: 1-15 mm/h, no fog,
    calibrated extinction (x0.8-1.2 instead of x0.8-1.6), 2 variants per frame
Compared with R1 / E1 (existing checkpoints) under the same two protocols, scene-level bootstrap.

    python train_recipe_e9.py --stages gen,train,eval --seeds 42,102,202
"""
from __future__ import annotations

import argparse
import gc
import json
import random
import shutil
import sys
from pathlib import Path

import numpy as np
import torch

sys.path.insert(0, str(Path(__file__).resolve().parent))
import train_experiment as T  # noqa: E402
import train_studio_v2 as V  # noqa: E402
import studio_sim as S  # noqa: E402
import train_recipe_v3 as R  # noqa: E402
from fast_nuscenes import FastNuScenes  # noqa: E402

WORK_E9 = Path("/content/studio_e9")
P_STUDIO = 0.5  # share of samples drawn from the Studio variants
RAIN_MM_H = (1.0, 15.0)


def light_weather(rng: np.random.Generator, alpha_scale: float = 0.2) -> S.Weather:
    """Light tropical rain, the range of the real test scenes: no fog, calibrated extinction."""
    rain = float(rng.uniform(*RAIN_MM_H))
    return S.Weather(
        rain_mm_h=rain,
        wet_road=float(np.clip(rain / 40 + rng.normal(0, 0.1), 0.2, 0.8)),
        spray=True,
        fog_vis_m=0.0,
        backscatter=float(rng.uniform(0.2, 0.6)),
        alpha_scale=float(alpha_scale * rng.uniform(0.8, 1.2)),
    )


def use_e9_generation() -> None:
    """Point the Studio v2 generator at the E9 folder and the light-rain dose (also inside spawned workers,
    which re-import this module: see _init_gen_e9)."""
    V.WORK, V.FRAMES = WORK_E9, WORK_E9 / "frames"
    V.VARIANTS, V.P_RAIN = 2, 0.5
    S.random_weather = light_weather


def _init_gen_e9(alpha_scale: float, work: str):
    use_e9_generation()
    V._init_gen(alpha_scale, work)
    V.VARIANTS, V.P_RAIN = 2, 0.5
    S.random_weather = light_weather


def generate_e9(root: Path, tokens, alpha: float, nusc) -> None:
    WORK_E9.mkdir(parents=True, exist_ok=True)
    for f in ("bank_v2.npz", "bank_v2.json"):  # the same real-object bank as E7 / E8
        src = Path("/content/studio_v2") / f
        if not (WORK_E9 / f).exists():
            if src.exists():
                shutil.copy(src, WORK_E9 / f)
    use_e9_generation()
    if not (WORK_E9 / "bank_v2.npz").exists():
        V.build_bank(nusc, tokens)
    orig = V._init_gen
    V._init_gen = _init_gen_e9  # generate() passes it to the worker pool
    try:
        V.generate(root, tokens, alpha, nusc)
    finally:
        V._init_gen = orig


class MixedDataset(R.RecipeDataset):
    """Half real frames with GT sampling, half light-rain Studio variants without it."""

    def __getitem__(self, idx):
        rng = np.random.default_rng(self.seed * 7919 + idx + random.randint(0, 1_000_000))
        pts = boxes = None
        from_studio = rng.random() < P_STUDIO
        if from_studio:
            f = WORK_E9 / "frames" / f"{idx:05d}_{int(rng.integers(0, 2))}.npz"
            if f.exists():
                with np.load(f) as z:
                    if "pts" in z.files:
                        pts, boxes = z["pts"][:, :4].astype(np.float32), json.loads(str(z["boxes"]))
        if pts is None:  # a real frame (or a clean Studio variant, which is the real frame)
            from_studio = False
            res = self.nusc.load_lidar_and_boxes(self.tokens[idx], T.VN_CLASS_MAP, max_xy=47.5)
            pts, boxes = res if res is not None else (np.zeros((10, 4), np.float32), [])
        if self.paste_on and not from_studio and self.bank is not None:
            pts, boxes = R.gt_paste(pts, boxes, self.bank, rng)
        pts, boxes = R.augment_v3(pts, boxes, rng)
        boxes = [b for b in boxes if S.box_contains(b, pts).any()]
        bev = R.voxelize_pillars_numpy(pts)
        hm, reg, mask = R.build_centerpoint_targets(boxes)
        return torch.from_numpy(bev), torch.from_numpy(hm), torch.from_numpy(reg), torch.from_numpy(mask)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--stages", default="gen,train,eval")
    ap.add_argument("--seeds", default="42,102,202")
    ap.add_argument("--epochs", type=int, default=35)
    args = ap.parse_args()
    stages = set(args.stages.split(","))
    seeds = [int(s) for s in args.seeds.split(",")]
    T.wait_for_data_ready()
    root = T.ensure_local_ssd_cache(is_builder=False, max_train_frames=V.MAX_TRAIN_FRAMES, max_test_frames=400)
    T.CKPT_DIR.mkdir(parents=True, exist_ok=True)
    T.RESULTS_DIR.mkdir(parents=True, exist_ok=True)
    alpha = 0.2
    cf = T.CALIB_DIR / "best_weather_params.json"
    if cf.exists():
        alpha = float(json.loads(cf.read_text(encoding="utf-8")).get("alpha_scale", 0.2))
    if stages & {"gen", "train"}:
        nusc = FastNuScenes(root, version="v1.0-trainval")
        splits = json.loads((T.SUBSET_DIR / "splits.json").read_text(encoding="utf-8"))
        tokens = T.collect_tokens_for_scenes(nusc, splits["train_clear"], max_frames=V.MAX_TRAIN_FRAMES)
        if "gen" in stages:
            generate_e9(root, tokens, alpha, nusc)
        if "train" in stages:
            bank = S.StudioBank(WORK_E9 / "bank_v2.npz", WORK_E9 / "bank_v2.json")
            for s in seeds:
                ds = MixedDataset(nusc, tokens, True, bank, s)
                R.train_run(f"R9_s{s}", True, s, args.epochs, nusc, tokens, bank, ds=ds)
        del nusc
        gc.collect()
    if "eval" in stages:
        nusc = FastNuScenes(root, version="v1.0-trainval")
        R.evaluate_all(nusc, seeds, torch.device("cuda" if torch.cuda.is_available() else "cpu"),
                       groups=("E1", "E7", "R1", "R9"),
                       pairs=(("R9", "R1"), ("R9", "E1"), ("E7", "E1"), ("R1", "E1")),
                       out_name="RECIPE_E9_BENCHMARK.json")


if __name__ == "__main__":
    main()
