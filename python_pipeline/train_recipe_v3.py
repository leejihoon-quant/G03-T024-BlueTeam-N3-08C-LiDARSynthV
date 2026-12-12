"""
E8 — the next training round: the Studio v2 data (E7) plus the training recipe that worked in the
teammate's PillarNet rounds 1-5 (MyDrive/LiDARSynthV/train_result, notebook/), tested on REAL rain.

What is inherited from the teammate's rounds (all standard OpenPCDet / CenterPoint practice):
  * GT sampling (copy-paste) of real motorbikes (x3) and pedestrians (x4) cut from training frames,
    no overlaps, switched off for the last 2 epochs
  * empty boxes (no LiDAR point left) are not used as targets
  * EMA weights (decay 0.999) are what gets evaluated and saved
  * centre-offset loss x2
  * flips on both axes + rotation +-45 deg + scaling as training augmentation
  * evaluation: flip test-time augmentation (4 mirrored copies, heat maps averaged), detections kept
    down to score 0.02 / top 300, and boxes with no LiDAR point are not scored (nuScenes rule)

The teammate scored on held-out frames of the same 55 mm/h synthetic rain they trained on. Here every
model is scored on the real nuScenes rain scenes (never trained on), like E0..E7.

Runs (3 seeds each, same 2600 clear training frames, same epochs):
  R1  new recipe, plain data            -> what the recipe alone buys
  R8  new recipe + Studio v2 data       -> R8 - R1 is what the Studio buys under the best recipe
Existing E1 / E7 checkpoints are re-scored with both protocols so nothing is compared across protocols.

    python train_recipe_v3.py --stages bank,gen,train,eval --seeds 42,102,202
"""
from __future__ import annotations

import argparse
import copy
import json
import math
import random
import sys
import time
from pathlib import Path
from typing import Dict, List

import numpy as np
import torch
import torch.nn.functional as F
from torch.utils.data import DataLoader, Dataset

sys.path.insert(0, str(Path(__file__).resolve().parent))
import train_experiment as T  # noqa: E402
import train_studio_v2 as V  # noqa: E402
import studio_sim as S  # noqa: E402
from centerpoint_pillars import (  # noqa: E402
    CenterPointPillars,
    build_centerpoint_targets,
    decode_predictions,
    evaluate_center_distance_ap,
    voxelize_pillars_numpy,
)
from fast_nuscenes import FastNuScenes  # noqa: E402

GT_SAMPLE = {"motorbike": 3, "pedestrian": 4}
GT_SAMPLE_OFF_LAST = 2
EMA_DECAY = 0.999
REG_W = torch.tensor([2, 2, 1, 1, 1, 1, 1, 1], dtype=torch.float32)
DET_THR, DET_K = 0.02, 300
FLIPS4 = [(0, 0), (1, 0), (0, 1), (1, 1)]
FLIPS_OLD = [(0, 0), (0, 1)]  # E0..E7 were trained with y flips only


# ------------------------------------------------------------------ data
def augment_v3(pts: np.ndarray, boxes: List[Dict], rng) -> tuple:
    pts = pts.copy()
    bx = [dict(b) for b in boxes]
    if rng.random() < 0.5:
        pts[:, 0] = -pts[:, 0]
        for b in bx:
            b["cx"], b["yaw"] = -b["cx"], math.pi - b["yaw"]
    if rng.random() < 0.5:
        pts[:, 1] = -pts[:, 1]
        for b in bx:
            b["cy"], b["yaw"] = -b["cy"], -b["yaw"]
    a = float(rng.uniform(-math.pi / 4, math.pi / 4))
    c, s = math.cos(a), math.sin(a)
    x, y = pts[:, 0].copy(), pts[:, 1].copy()
    pts[:, 0], pts[:, 1] = x * c - y * s, x * s + y * c
    for b in bx:
        b["cx"], b["cy"], b["yaw"] = b["cx"] * c - b["cy"] * s, b["cx"] * s + b["cy"] * c, b["yaw"] + a
    k = float(rng.uniform(0.95, 1.05))
    pts[:, :3] *= k
    for b in bx:
        for key in ("cx", "cy", "cz", "dx", "dy", "dz"):
            b[key] *= k
    return pts, bx


def gt_paste(pts: np.ndarray, boxes: List[Dict], bank: S.StudioBank, rng) -> tuple:
    """Copy-paste of real objects at the pose they were scanned at (OpenPCDet GT sampling)."""
    occ = [(b["cx"], b["cy"], 0.5 * math.hypot(b["dx"], b["dy"])) for b in boxes]
    new_b, new_p = [], []
    for cls, want in GT_SAMPLE.items():
        objs = bank.objs.get(cls) or []
        got = 0
        for j in rng.integers(0, len(objs), want * 3) if objs else []:
            if got >= want:
                break
            o = objs[int(j)]
            r = 0.5 * math.hypot(o["dx"], o["dy"])
            if any((o["cx"] - x) ** 2 + (o["cy"] - y) ** 2 < (r + rr + 0.3) ** 2 for x, y, rr in occ):
                continue
            c, s = math.cos(o["orig_yaw"]), math.sin(o["orig_yaw"])
            loc = o["pts"]
            w = np.empty_like(loc)
            w[:, 0] = loc[:, 0] * c - loc[:, 1] * s + o["cx"]
            w[:, 1] = loc[:, 0] * s + loc[:, 1] * c + o["cy"]
            w[:, 2] = loc[:, 2] + o["cz"]
            w[:, 3] = loc[:, 3]
            b = {"id": f"gt_{cls}_{j}", "class": cls, "cx": o["cx"], "cy": o["cy"], "cz": o["cz"],
                 "dx": o["dx"], "dy": o["dy"], "dz": o["dz"], "yaw": o["orig_yaw"]}
            occ.append((o["cx"], o["cy"], r))
            new_b.append(b)
            new_p.append(w)
            got += 1
    if not new_b:
        return pts, boxes
    keep = np.ones(len(pts), bool)
    for b in new_b:
        keep &= ~S.box_contains(b, pts, 0.15)
    return np.concatenate([pts[keep]] + new_p).astype(np.float32), list(boxes) + new_b


class RecipeDataset(Dataset):
    def __init__(self, nusc, tokens, studio: bool, bank, seed: int):
        self.nusc, self.tokens, self.studio, self.bank, self.seed = nusc, tokens, studio, bank, seed
        self.paste_on = True

    def __len__(self):
        return len(self.tokens)

    def _load(self, idx, rng):
        if self.studio:
            f = V.FRAMES / f"{idx:05d}_{int(rng.integers(0, V.VARIANTS))}.npz"
            if f.exists():
                with np.load(f) as z:
                    if "pts" in z.files:
                        return z["pts"][:, :4].astype(np.float32), json.loads(str(z["boxes"]))
        res = self.nusc.load_lidar_and_boxes(self.tokens[idx], T.VN_CLASS_MAP, max_xy=47.5)
        return res if res is not None else (np.zeros((10, 4), np.float32), [])

    def __getitem__(self, idx):
        rng = np.random.default_rng(self.seed * 7919 + idx + random.randint(0, 1_000_000))
        pts, boxes = self._load(idx, rng)
        if self.paste_on and self.bank is not None:
            pts, boxes = gt_paste(pts, boxes, self.bank, rng)
        pts, boxes = augment_v3(pts, boxes, rng)
        boxes = [b for b in boxes if S.box_contains(b, pts).any()]  # empty boxes are not targets
        bev = voxelize_pillars_numpy(pts)
        hm, reg, mask = build_centerpoint_targets(boxes)
        return torch.from_numpy(bev), torch.from_numpy(hm), torch.from_numpy(reg), torch.from_numpy(mask)


# ------------------------------------------------------------------ training
def loss_v3(hm_logits, reg_pred, hm_gt, reg_gt, reg_mask):
    pred = torch.clamp(torch.sigmoid(hm_logits.float()), 1e-4, 1 - 1e-4)
    g = hm_gt.float()
    pos = (g >= 0.99).float()
    pos_l = -torch.log(pred) * (1 - pred) ** 2 * pos
    neg_l = -torch.log(1 - pred) * pred ** 2 * (1 - g) ** 4 * (1 - pos)
    hm_l = (pos_l.sum() + neg_l.sum()) / torch.clamp(pos.sum(), min=1.0)
    w = REG_W.to(reg_pred.device).view(1, 8, 1, 1)
    m = reg_mask.float().unsqueeze(1)
    l1 = (F.l1_loss(reg_pred.float(), reg_gt.float(), reduction="none") * w * m).sum() / torch.clamp(m.sum() * w.sum(), min=1.0)
    return hm_l + 2.0 * l1, float(hm_l.item()), float(l1.item())


def train_run(tag: str, studio: bool, seed: int, epochs: int, nusc, tokens, bank, lr=2e-3, bs=16, ds=None):
    final = T.CKPT_DIR / f"{tag}_final.pth"
    if final.exists():
        print(f"[{tag}] done already, skipping", flush=True)
        return
    T.set_all_seeds(seed)
    dev = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    amp = dev.type == "cuda"
    if ds is None:
        ds = RecipeDataset(nusc, tokens, studio, bank, seed)
    model = CenterPointPillars().to(dev)
    ema = copy.deepcopy(model).eval()
    for p in ema.parameters():
        p.requires_grad_(False)
    opt = torch.optim.AdamW(model.parameters(), lr=lr, weight_decay=1e-4)
    sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, T_max=epochs, eta_min=lr * 0.05)
    scaler = torch.amp.GradScaler("cuda", enabled=amp)
    last = T.CKPT_DIR / f"{tag}_last.pth"
    start, step, hist = 1, 0, []
    if last.exists():  # resume after a Colab disconnect
        ck = torch.load(last, map_location=dev)
        model.load_state_dict(ck["model"]); ema.load_state_dict(ck["ema"]); opt.load_state_dict(ck["opt"])
        sched.load_state_dict(ck["sched"]); scaler.load_state_dict(ck["scaler"])
        start, step, hist = ck["epoch"] + 1, ck["step"], ck["hist"]
        print(f"[{tag}] resumed at epoch {start}", flush=True)
    print(f"[{tag}] studio={studio} frames={len(tokens)} epochs={epochs}", flush=True)
    t0 = time.time()
    for ep in range(start, epochs + 1):
        ds.paste_on = ep <= epochs - GT_SAMPLE_OFF_LAST
        loader = DataLoader(ds, batch_size=bs, shuffle=True, num_workers=2, pin_memory=amp, drop_last=True)
        model.train()
        tl = th = tr = 0.0
        for bev, hm, reg, mask in loader:
            bev, hm, reg, mask = (x.to(dev, non_blocking=True) for x in (bev, hm, reg, mask))
            opt.zero_grad(set_to_none=True)
            with torch.amp.autocast("cuda", enabled=amp):
                ho, ro = model(bev)
            loss, h_l, r_l = loss_v3(ho, ro, hm, reg, mask)
            scaler.scale(loss).backward()
            scaler.unscale_(opt)
            torch.nn.utils.clip_grad_norm_(model.parameters(), 10.0)
            scaler.step(opt)
            scaler.update()
            step += 1
            d = min(EMA_DECAY, (1 + step) / (10 + step))
            with torch.no_grad():
                for pe, pm in zip(ema.parameters(), model.parameters()):
                    pe.mul_(d).add_(pm.detach(), alpha=1 - d)
                for be, bm in zip(ema.buffers(), model.buffers()):
                    be.copy_(bm)
            tl, th, tr = tl + loss.item(), th + h_l, tr + r_l
        sched.step()
        n = max(1, len(loader))
        hist.append({"epoch": ep, "loss": round(tl / n, 4), "hm": round(th / n, 4), "l1": round(tr / n, 4)})
        if ep == start or ep % 5 == 0 or ep == epochs:
            print(f"  [{tag}] Ep {ep:02d}/{epochs} | Loss={tl/n:.4f} (hm={th/n:.3f}, l1={tr/n:.3f}) | paste={ds.paste_on} | {(time.time()-t0)/60:.1f}m", flush=True)
        torch.save({"model": model.state_dict(), "ema": ema.state_dict(), "opt": opt.state_dict(), "sched": sched.state_dict(),
                    "scaler": scaler.state_dict(), "epoch": ep, "step": step, "hist": hist}, last)
    torch.save(ema.state_dict(), final)
    (T.RESULTS_DIR / f"{tag}_train.json").write_text(json.dumps({"tag": tag, "studio": studio, "seed": seed, "epochs": epochs,
                                                                  "minutes": round((time.time() - t0) / 60, 1), "history": hist}, indent=2))
    last.unlink(missing_ok=True)
    print(f"<<< [{tag}] trained, EMA weights -> {final.name}", flush=True)


# ------------------------------------------------------------------ evaluation
@torch.no_grad()
def predict_both(model, nusc, tokens, dev, flips):
    """One pass per flip. Returns (old protocol preds, v3 preds, all GT, GT with >=1 point)."""
    model.eval()
    P_old, P_v3, G_all, G_pts = [], [], [], []
    for tok in tokens:
        res = nusc.load_lidar_and_boxes(tok, T.VN_CLASS_MAP, max_xy=47.5)
        if res is None:
            for L in (P_old, P_v3, G_all, G_pts):
                L.append([])
            continue
        pts, boxes = res
        hms, reg0, hm0 = [], None, None
        for fx, fy in flips:
            p = pts.copy()
            if fx:
                p[:, 0] = -p[:, 0]
            if fy:
                p[:, 1] = -p[:, 1]
            hm, reg = model(torch.from_numpy(voxelize_pillars_numpy(p)).unsqueeze(0).to(dev))
            h = torch.sigmoid(hm[0].float())
            if fx:
                h = h.flip(-1)
            if fy:
                h = h.flip(-2)
            hms.append(h)
            if not fx and not fy:
                reg0, hm0 = reg[0].float(), hm[0].float()
        mean = torch.logit(torch.stack(hms).mean(0).clamp(1e-6, 1 - 1e-6))
        P_old.append(decode_predictions(hm0, reg0, score_thresh=0.22))
        P_v3.append(decode_predictions(mean, reg0, score_thresh=DET_THR, max_dets=DET_K))
        G_all.append(boxes)
        G_pts.append([b for b in boxes if S.box_contains(b, pts).any()])
    return P_old, P_v3, G_all, G_pts


CLS = ["car", "motorbike", "pedestrian"]


def match_flags(P: List[List[Dict]], G: List[List[Dict]], thr: float = 2.0) -> Dict:
    """Greedy centre-distance matching, done once per model and set (identical to
    evaluate_center_distance_ap, whose matching inside a frame only depends on that frame's scores)."""
    out = {}
    for cls in CLS:
        sc, tp, fr = [], [], []
        ngt = np.zeros(len(G))
        for f, (ps, gs) in enumerate(zip(P, G)):
            cg = [g for g in gs if g["class"] == cls]
            ngt[f] = len(cg)
            used = [False] * len(cg)
            for p in sorted((p for p in ps if p["class"] == cls), key=lambda p: -p["score"]):
                best, bj = 1e9, -1
                for j, g in enumerate(cg):
                    if not used[j]:
                        d = math.hypot(p["cx"] - g["cx"], p["cy"] - g["cy"])
                        if d < best:
                            best, bj = d, j
                hit = bj >= 0 and best <= thr
                if hit:
                    used[bj] = True
                sc.append(p["score"]); tp.append(1.0 if hit else 0.0); fr.append(f)
        out[cls] = (np.array(sc, np.float64), np.array(tp), np.array(fr, np.int64), ngt)
    return out


def ap_weighted(fl: Dict, w: np.ndarray) -> Dict[str, float]:
    """101-point AP per class and mAP, with every frame counted w[f] times (bootstrap)."""
    m, aps = {}, []
    grid = np.linspace(0, 1, 101)
    for cls in CLS:
        sc, tp, fr, ngt = fl[cls]
        total = float((ngt * w).sum())
        if total == 0:
            m[f"AP_{cls}"] = 0.0
            continue
        ww = w[fr] if len(fr) else np.zeros(0)
        k = ww > 0
        o = np.argsort(-sc[k], kind="stable")
        t, ww2 = tp[k][o], ww[k][o]
        ctp, cfp = np.cumsum(t * ww2), np.cumsum((1 - t) * ww2)
        rec = ctp / total
        prec = ctp / np.maximum(ctp + cfp, 1e-6)
        if len(prec):
            pmax = np.maximum.accumulate(prec[::-1])[::-1]
            idx = np.searchsorted(rec, grid, side="left")
            vals = np.where(idx < len(rec), pmax[np.minimum(idx, len(rec) - 1)], 0.0)
            ap = float(vals.mean()) * 100
        else:
            ap = 0.0
        m[f"AP_{cls}"] = round(ap, 2)
        aps.append(ap)
    m["mAP"] = round(float(np.mean(aps)) if aps else 0.0, 2)
    return m


def boot(fa: List[Dict], fb: List[Dict], scene_of: List[str], n: int = 1000, seed: int = 0) -> Dict:
    scenes = sorted(set(scene_of))
    sidx = np.array([scenes.index(s) for s in scene_of])
    rng = np.random.default_rng(seed)
    keys = ["mAP", "AP_car", "AP_motorbike", "AP_pedestrian"]
    d = {k: [] for k in keys}
    for _ in range(n):
        cnt = np.bincount(rng.integers(0, len(scenes), len(scenes)), minlength=len(scenes))
        w = cnt[sidx].astype(np.float64)
        ma = [ap_weighted(f, w) for f in fa]
        mb = [ap_weighted(f, w) for f in fb]
        for k in keys:
            d[k].append(np.mean([x[k] for x in ma]) - np.mean([x[k] for x in mb]))
    res = {}
    for k in keys:
        v = np.array(d[k])
        res[k] = {"mean_diff": round(float(v.mean()), 2), "ci95": [round(float(np.percentile(v, 2.5)), 2), round(float(np.percentile(v, 97.5)), 2)],
                  "p_le_0": round(float((v <= 0).mean()), 3)}
    return {"scenes": len(scenes), "resamples": n, **res}


def evaluate_all(nusc, seeds: List[int], dev, groups=("E1", "E7", "R1", "R8"),
                 pairs=(("R8", "R1"), ("R8", "E1"), ("R1", "E1"), ("E7", "E1")), out_name="RECIPE_V3_BENCHMARK.json") -> None:
    splits = json.loads((T.SUBSET_DIR / "splits.json").read_text(encoding="utf-8"))
    pool = splits.get("val_rain", []) + splits.get("test_rain", [])
    is_rain = lambda s: "rain" in s["description"].lower() or "wet" in s["description"].lower()  # noqa: E731
    all_rain = [s for s in pool if is_rain(s)]
    sets = {
        "all_true_rain": T.collect_tokens_for_scenes(nusc, all_rain, max_frames=600),
        "sg_true_rain": T.collect_tokens_for_scenes(nusc, [s for s in all_rain if "singapore" in s["location"].lower()], max_frames=400),
        "clear": T.collect_tokens_for_scenes(nusc, splits["test_clear"], max_frames=400),
        "night_dry": T.collect_tokens_for_scenes(nusc, [s for s in pool if not is_rain(s)], max_frames=400),
    }
    groups = {g: [f"{g}_s{s}" for s in seeds] for g in groups}
    report = {"sets": {k: len(v) for k, v in sets.items()}, "protocols": {
        "old": "no TTA, score >= 0.22, top 50, every GT box scored (as in TRUE_RAIN_BENCHMARK / STUDIO_V2)",
        "v3": "flip TTA (4 flips for R*, the 2 y-flips E* were trained with), score >= 0.02, top 300, GT boxes with no LiDAR point not scored"},
        "metric": "centre-distance AP at 2 m, 101-point, mAP over car / motorbike / pedestrian",
        "models": {}, "group_means": {}, "bootstrap": {}}
    FL = {p: {k: {} for k in sets} for p in ("old", "v3")}
    for tag in [t for g in groups.values() for t in g]:
        ck = T.CKPT_DIR / f"{tag}_final.pth"
        if not ck.exists():
            print(f"[eval] missing {ck.name}", flush=True)
            continue
        model = CenterPointPillars().to(dev)
        model.load_state_dict(torch.load(ck, map_location=dev))
        flips = FLIPS4 if tag.startswith("R") else FLIPS_OLD
        report["models"][tag] = {"old": {}, "v3": {}}
        for name, toks in sets.items():
            po, pv, ga, gp = predict_both(model, nusc, toks, dev, flips)
            for p, P, G in (("old", po, ga), ("v3", pv, gp)):
                FL[p][name][tag] = match_flags(P, G)
                report["models"][tag][p][name] = ap_weighted(FL[p][name][tag], np.ones(len(toks)))
        r = report["models"][tag]
        print(f"[eval] {tag:8s} " + " || ".join(f"{p}: rain={r[p]['all_true_rain']['mAP']:5.2f} sg={r[p]['sg_true_rain']['mAP']:5.2f} "
                                                f"clear={r[p]['clear']['mAP']:5.2f} night={r[p]['night_dry']['mAP']:5.2f}" for p in ("old", "v3")), flush=True)
    have = {g: [t for t in m if t in report["models"]] for g, m in groups.items()}
    for p in ("old", "v3"):
        for g, members in have.items():
            if members:
                report["group_means"].setdefault(p, {})[g] = {
                    name: {k: round(float(np.mean([report["models"][t][p][name][k] for t in members])), 2)
                           for k in ("mAP", "AP_car", "AP_motorbike", "AP_pedestrian")} for name in sets}
    for a, b in pairs:
        if not (have[a] and have[b]):
            continue
        for p in ("old", "v3"):
            for name, toks in sets.items():
                scene_of = [nusc.samples[t]["scene_token"] for t in toks]
                bs = boot([FL[p][name][t] for t in have[a]], [FL[p][name][t] for t in have[b]], scene_of)
                report["bootstrap"].setdefault(f"{a}-{b}", {}).setdefault(p, {})[name] = bs
                print(f"[bootstrap] {a}-{b} {p:3s} {name:13s}: {bs['mAP']}", flush=True)
    out_f = T.RESULTS_DIR / out_name
    out_f.write_text(json.dumps(report, indent=2), encoding="utf-8")
    print(f"[eval] wrote {out_f}", flush=True)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--stages", default="bank,gen,train,eval")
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
    if stages & {"bank", "gen", "train"}:
        nusc = FastNuScenes(root, version="v1.0-trainval")
        splits = json.loads((T.SUBSET_DIR / "splits.json").read_text(encoding="utf-8"))
        tokens = T.collect_tokens_for_scenes(nusc, splits["train_clear"], max_frames=V.MAX_TRAIN_FRAMES)
        if "bank" in stages:
            V.build_bank(nusc, tokens)
        if "gen" in stages:
            V.generate(root, tokens, alpha, nusc)
        if "train" in stages:
            bank = S.StudioBank(V.WORK / "bank_v2.npz", V.WORK / "bank_v2.json")
            for s in seeds:
                train_run(f"R8_s{s}", True, s, args.epochs, nusc, tokens, bank)
                train_run(f"R1_s{s}", False, s, args.epochs, nusc, tokens, bank)
        del nusc
        import gc
        gc.collect()
    if "eval" in stages:
        nusc = FastNuScenes(root, version="v1.0-trainval")
        evaluate_all(nusc, seeds, torch.device("cuda" if torch.cuda.is_available() else "cpu"))


if __name__ == "__main__":
    main()
