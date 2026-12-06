"""
Object Bank theo track (docs: OBJECT_BANK_TRACKS.md)
====================================================
Đơn vị là track: chuỗi annotation của cùng `instance_token` qua các keyframe LIDAR_TOP liên tiếp.
Mỗi frame lưu pose đầy đủ trong hệ LIDAR_TOP nguồn (cx, cy, cz, yaw) và point cloud đã crop sang
hệ vật thể (object_local_z_up), để chèn vật có chuyển động liên tục vào chuỗi LiDAR khác.

Bản này đọc dữ liệu đã giải nén sẵn trên đĩa (`<dataroot>/samples/LIDAR_TOP/*.pcd.bin`), không đọc
từ .tgz. Chỉ hỗ trợ 2 Hz (keyframe): dataset hiện có không có sweep.

Metadata trainval lớn (sample_data ~1,3 GB, ego_pose ~0,6 GB) nên được đọc kiểu stream, chỉ giữ
bản ghi cần thiết. Cảnh được chọn theo `splits.json` của dự án (mặc định `train_clear`) để không lọt
vật từ cảnh test sang dữ liệu train.

Đầu ra (--out):
    tracks.jsonl            1 dòng / track được giữ
    samples.jsonl           1 dòng / frame của track được giữ
    tracks/<track_id>.bin   float32 LE, 5 cột x,y,z,intensity(0..1),ring, hệ vật thể, nối theo frame_idx
    tracks_rejected.jsonl   track bị loại + lý do
    report.json             thống kê lớp × khoảng cách × góc nhìn

Quy ước giống extract_object_bank.py: intensity /255, size nuScenes [w, l, h] -> l = trục X.

Giấy phép: nuScenes CC BY-NC-SA 4.0, chỉ dùng phi thương mại; import lên web ở chế độ private.

Ví dụ:
    python python_pipeline/extract_object_bank_tracks.py ^
        --dataroot "E:/AI VIN/Build/DuLieuTrainColab/extracted/LiDARSynthV/subset_vn" ^
        --out D:/object_bank_tracks/v1
"""

from __future__ import annotations

import argparse
import json
import math
import os
import sys
import time
from collections import Counter, defaultdict
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path
from typing import Callable, Dict, Iterator, List, Optional

import numpy as np

try:
    import orjson

    _loads = orjson.loads
except ImportError:  # pragma: no cover
    _loads = json.loads

sys.path.insert(0, str(Path(__file__).resolve().parent))
from fast_nuscenes import quat_to_rot_matrix, rot_matrix_to_yaw  # noqa: E402
from extract_object_bank import DEFAULT_CLASS_MAP  # noqa: E402

BANK_VERSION = "tracks-v1"
DEFAULT_CLASSES = [
    "vehicle.car", "vehicle.truck", "vehicle.bus.rigid", "vehicle.bus.bendy",
    "vehicle.motorcycle", "vehicle.bicycle",
    "human.pedestrian.adult", "human.pedestrian.child",
    "human.pedestrian.construction_worker", "human.pedestrian.police_officer",
]
# (l_min, l_max, w_min, w_max, h_min, h_max) theo vn_class, đơn vị m
SIZE_RANGES = {
    "car": (2.8, 6.2, 1.4, 2.5, 1.2, 2.5),
    "truck": (3.5, 16.0, 1.6, 3.3, 1.6, 4.8),
    "bus": (6.0, 20.0, 2.2, 3.5, 2.4, 4.8),
    "motorcycle": (1.2, 2.6, 0.4, 1.3, 0.8, 2.1),
    "bicycle": (1.0, 2.3, 0.3, 1.1, 0.6, 2.1),
    "pedestrian": (0.2, 1.3, 0.2, 1.3, 0.8, 2.3),
}
RANGE_BINS = [(0, 10), (10, 20), (20, 35), (35, 50)]
GAP_SPLIT_S = 0.8  # khoảng trống > 0,8 s giữa 2 annotation liên tiếp -> tách track


# ----------------------------------------------------------------------------- metadata (stream)
def iter_records(path: Path, keep: Optional[Callable[[bytes], bool]] = None) -> Iterator[dict]:
    """Duyệt mảng JSON nuScenes (mỗi trường 1 dòng, không có object lồng nhau) mà không nạp cả file."""
    buf: List[bytes] = []
    inside = False
    with open(path, "rb", buffering=16 << 20) as f:
        for line in f:
            s = line.strip()
            if not inside:
                if s == b"{":
                    inside = True
                    buf = [b"{"]
                continue
            if s.startswith(b"}"):
                buf.append(b"}")
                raw = b"".join(buf)
                inside = False
                if keep is None or keep(raw):
                    yield _loads(raw)
            else:
                buf.append(s)


def field(raw: bytes, name: bytes) -> bytes:
    """Giá trị chuỗi của trường `name` trong bản ghi thô (không parse)."""
    i = raw.find(b'"' + name + b'": "')
    if i < 0:
        return b""
    i += len(name) + 5
    return raw[i: raw.find(b'"', i)]


def load_json(path: Path):
    return _loads(path.read_bytes())


# ----------------------------------------------------------------------------- geometry
def wrap(a: float) -> float:
    a = (a + math.pi) % (2 * math.pi) - math.pi
    return math.pi if a == -math.pi else a


def crop_job(args):
    """Chạy trong process con: đọc 1 file LiDAR, crop mọi box của file đó."""
    path, boxes, margin = args
    out = []
    if not os.path.exists(path):
        return path, None
    raw = np.fromfile(path, dtype="<f4")
    if raw.size % 5:
        return path, None
    pts = raw.reshape(-1, 5)
    pts = pts[np.isfinite(pts).all(axis=1)]
    xyz = pts[:, :3].astype(np.float64)
    for key, cx, cy, cz, l, w, h, yaw, gcut in boxes:
        c, s = math.cos(yaw), math.sin(yaw)
        dx, dy, dz = xyz[:, 0] - cx, xyz[:, 1] - cy, xyz[:, 2] - cz
        lx = c * dx + s * dy
        ly = -s * dx + c * dy
        zfloor = -h / 2 + gcut
        in_z = (dz >= zfloor) & (dz <= h / 2 + margin)
        in_box = (np.abs(lx) <= l / 2) & (np.abs(ly) <= w / 2) & (dz >= zfloor) & (dz <= h / 2)
        in_ext = (np.abs(lx) <= l / 2 + margin) & (np.abs(ly) <= w / 2 + margin) & in_z
        n_box = int(in_box.sum())
        n_shell = int(in_ext.sum()) - n_box
        sel = np.flatnonzero(in_ext)
        local = np.empty((sel.size, 5), dtype="<f4")
        local[:, 0] = lx[sel]
        local[:, 1] = ly[sel]
        local[:, 2] = dz[sel]
        local[:, 3] = np.clip(pts[sel, 3] / 255.0, 0.0, 1.0)
        local[:, 4] = pts[sel, 4]
        out.append((key, local, n_box, n_shell))
    return path, out


# ----------------------------------------------------------------------------- main
def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--dataroot", required=True, help="thư mục có <version>/, samples/LIDAR_TOP/, splits.json")
    ap.add_argument("--version", default="v1.0-trainval")
    ap.add_argument("--out", required=True)
    ap.add_argument("--splits", default="train_clear",
                    help="tên split trong splits.json, phân tách bằng dấu phẩy ('all' = mọi cảnh có LiDAR)")
    ap.add_argument("--classes", default=",".join(DEFAULT_CLASSES))
    ap.add_argument("--hz", type=int, default=2, choices=[2])
    ap.add_argument("--min-points", type=int, default=15)
    ap.add_argument("--min-visibility", type=int, default=2)
    ap.add_argument("--max-range", type=float, default=50.0)
    ap.add_argument("--min-range", type=float, default=3.0)
    ap.add_argument("--crop-margin", type=float, default=0.10)
    ap.add_argument("--ground-cut", type=float, default=0.15)
    ap.add_argument("--ground-cut-ped", type=float, default=0.06)
    ap.add_argument("--min-run", type=int, default=4, help="longest_usable_run tối thiểu (frame)")
    ap.add_argument("--max-outside-ratio", type=float, default=0.35,
                    help="trung vị tỉ lệ điểm nằm ngay ngoài box / trong box; lớn = box lệch")
    ap.add_argument("--workers", type=int, default=max(1, (os.cpu_count() or 4) - 2))
    ap.add_argument("--limit-scenes", type=int, default=0, help="chạy thử trên N cảnh đầu")
    args = ap.parse_args()

    t0 = time.time()
    root = Path(args.dataroot)
    meta = root / args.version
    out = Path(args.out)
    (out / "tracks").mkdir(parents=True, exist_ok=True)
    classes = set(c.strip() for c in args.classes.split(",") if c.strip())

    def log(msg):
        print(f"[{time.time() - t0:7.1f}s] {msg}", flush=True)

    # --- cảnh
    scenes = {s["token"]: s for s in load_json(meta / "scene.json")}
    split_of: Dict[str, str] = {}
    splits = load_json(root / "splits.json")
    for name, lst in splits.items():
        for s in lst:
            split_of[s["token"]] = name
    if args.splits == "all":
        chosen = set(scenes)
    else:
        want = [x.strip() for x in args.splits.split(",")]
        missing = [w for w in want if w not in splits]
        if missing:
            raise SystemExit(f"split không có trong splits.json: {missing} (có: {list(splits)})")
        chosen = {s["token"] for w in want for s in splits[w]}
    if args.limit_scenes:
        chosen = set(sorted(chosen, key=lambda t: scenes[t]["name"])[: args.limit_scenes])

    samples = {s["token"]: s for s in load_json(meta / "sample.json") if s["scene_token"] in chosen}
    sample_keys = {t.encode() for t in samples}
    log(f"{len(chosen)} cảnh ({args.splits}), {len(samples)} sample")

    # --- sample_data: chỉ keyframe LIDAR_TOP của sample đã chọn
    lidar_sd: Dict[str, dict] = {}
    for sd in iter_records(meta / "sample_data.json",
                           lambda r: b"samples/LIDAR_TOP/" in r and field(r, b"sample_token") in sample_keys):
        lidar_sd[sd["sample_token"]] = sd
    lidar_dir = root / "samples" / "LIDAR_TOP"
    present = set(os.listdir(lidar_dir))
    have_file = {st for st, sd in lidar_sd.items() if sd["filename"].rsplit("/", 1)[-1] in present}
    log(f"sample_data: {len(lidar_sd)} keyframe LIDAR_TOP, {len(have_file)} có file trên đĩa")

    # --- ego_pose, calibrated_sensor
    need_ego = {sd["ego_pose_token"].encode() for sd in lidar_sd.values()}
    ego = {e["token"]: e for e in iter_records(meta / "ego_pose.json", lambda r: field(r, b"token") in need_ego)}
    calib = {c["token"]: c for c in load_json(meta / "calibrated_sensor.json")}
    log(f"ego_pose: {len(ego)}")

    # --- category / instance / annotation
    cat_name = {c["token"]: c["name"] for c in load_json(meta / "category.json")}
    instances = {i["token"]: i for i in load_json(meta / "instance.json") if cat_name[i["category_token"]] in classes}
    inst_keys = {t.encode() for t in instances}
    anns = {a["token"]: a for a in iter_records(
        meta / "sample_annotation.json",
        lambda r: field(r, b"sample_token") in sample_keys and field(r, b"instance_token") in inst_keys)}
    log(f"annotation: {len(anns)} thuộc {len(classes)} lớp")

    # --- pose sensor <- global cho từng sample
    pose: Dict[str, tuple] = {}
    for st, sd in lidar_sd.items():
        e = ego[sd["ego_pose_token"]]
        c = calib[sd["calibrated_sensor_token"]]
        r_inv = quat_to_rot_matrix(c["rotation"]).T @ quat_to_rot_matrix(e["rotation"]).T
        pose[st] = (r_inv, np.array(e["translation"]), np.array(c["translation"]),
                    quat_to_rot_matrix(c["rotation"]).T, quat_to_rot_matrix(e["rotation"]).T)

    # --- dựng track
    tracks: List[dict] = []
    n_split = 0
    for it, inst in instances.items():
        chain = []
        tok = inst["first_annotation_token"]
        while tok:
            a = anns.get(tok)
            if a is None:
                break
            chain.append(a)
            tok = a["next"]
        chain = [a for a in chain if a["sample_token"] in lidar_sd]
        if not chain:
            continue
        segs, cur = [], [chain[0]]
        for a, b in zip(chain, chain[1:]):
            dt = (lidar_sd[b["sample_token"]]["timestamp"] - lidar_sd[a["sample_token"]]["timestamp"]) / 1e6
            if dt > GAP_SPLIT_S:
                segs.append(cur)
                cur = []
            cur.append(b)
        segs.append(cur)
        n_split += len(segs) - 1
        cat = cat_name[inst["category_token"]]
        for k, seg in enumerate(segs):
            tid = it if len(segs) == 1 else f"{it}-{k}"
            tracks.append({"track_id": tid, "instance_token": it, "category": cat,
                           "vn_class": DEFAULT_CLASS_MAP.get(cat), "anns": seg})
    log(f"{len(tracks)} track thô ({n_split} lần tách do khoảng trống > {GAP_SPLIT_S}s)")

    # --- box trong hệ LIDAR_TOP + vận tốc
    frames: Dict[tuple, dict] = {}
    jobs_by_file: Dict[str, list] = defaultdict(list)
    for tr in tracks:
        seg = tr["anns"]
        gcut = args.ground_cut_ped if tr["category"].startswith("human.") else args.ground_cut
        g_centers = [np.array(a["translation"], dtype=np.float64) for a in seg]
        g_ts = [lidar_sd[a["sample_token"]]["timestamp"] / 1e6 for a in seg]
        for k, a in enumerate(seg):
            st = a["sample_token"]
            sd = lidar_sd[st]
            r_inv, t_ego, t_cs, r_cs_inv, r_ego_inv = pose[st]
            ctr = r_cs_inv @ (r_ego_inv @ (g_centers[k] - t_ego) - t_cs)
            yaw = rot_matrix_to_yaw(r_inv @ quat_to_rot_matrix(a["rotation"]))
            w, l, h = (float(v) for v in a["size"])
            i0, i1 = max(0, k - 1), min(len(seg) - 1, k + 1)
            if i1 > i0:
                v_g = (g_centers[i1] - g_centers[i0]) / (g_ts[i1] - g_ts[i0])
                v_l = r_inv @ v_g
                vx, vy = float(v_l[0]), float(v_l[1])
            else:
                vx = vy = None
            cx, cy, cz = (float(v) for v in ctr)
            rng = math.hypot(cx, cy)
            fr = {
                "track_id": tr["track_id"], "frame_idx": k, "timestamp_us": int(sd["timestamp"]),
                "scene_token": samples[st]["scene_token"], "sample_token": st,
                "sample_data_token": sd["token"], "annotation_token": a["token"], "interpolated": False,
                "lidar_file": sd["filename"],
                "cx": cx, "cy": cy, "cz": cz, "yaw": yaw, "l": l, "w": w, "h": h,
                "range_xy": rng, "view_angle": wrap(yaw - math.atan2(cy, cx)),
                "elevation": math.atan2(cz, rng), "vx": vx, "vy": vy,
                "num_points": 0, "num_lidar_pts_nusc": int(a.get("num_lidar_pts", 0)),
                "visibility": int(a["visibility_token"] or 0), "outside_ratio": None,
                "usable": False, "offset": 0, "count": 0,
            }
            frames[(tr["track_id"], k)] = fr
            if st in have_file and rng <= args.max_range + 5:
                path = str(lidar_dir / sd["filename"].rsplit("/", 1)[-1])
                jobs_by_file[path].append(((tr["track_id"], k), cx, cy, cz, l, w, h, yaw, gcut))

    # --- crop song song theo file
    crops: Dict[tuple, np.ndarray] = {}
    files = list(jobs_by_file.items())
    log(f"crop {sum(len(v) for _, v in files)} box trên {len(files)} file, {args.workers} worker")
    done = 0
    with ProcessPoolExecutor(max_workers=args.workers) as ex:
        it_ = ex.map(crop_job, ((p, b, args.crop_margin) for p, b in files), chunksize=16)
        for path, res in it_:
            done += 1
            if done % 2000 == 0:
                log(f"  {done}/{len(files)} file")
            if res is None:
                continue
            for key, local, n_box, n_shell in res:
                fr = frames[key]
                fr["num_points"] = n_box
                fr["outside_ratio"] = round(n_shell / n_box, 4) if n_box else None
                fr["usable"] = (n_box >= args.min_points and fr["visibility"] >= args.min_visibility
                                and args.min_range <= fr["range_xy"] <= args.max_range)
                if fr["usable"]:
                    crops[key] = local
    log(f"crop xong: {len(crops)} frame usable")

    # --- tổng hợp track, lọc, ghi
    kept, rejected = [], []
    reasons = Counter()
    for tr in tracks:
        tid = tr["track_id"]
        frs = [frames[(tid, k)] for k in range(len(tr["anns"]))]
        run = best = 0
        for f in frs:
            run = run + 1 if f["usable"] else 0
            best = max(best, run)
        ls = np.array([[f["l"], f["w"], f["h"]] for f in frs])
        lwh = ls.mean(axis=0)
        centers_g = np.array([a["translation"] for a in tr["anns"]], dtype=np.float64)
        path_len = float(np.linalg.norm(np.diff(centers_g[:, :2], axis=0), axis=1).sum()) if len(frs) > 1 else 0.0
        dur = (frs[-1]["timestamp_us"] - frs[0]["timestamp_us"]) / 1e6
        ors = [f["outside_ratio"] for f in frs if f["usable"] and f["outside_ratio"] is not None]
        med_or = float(np.median(ors)) if ors else None
        rngs = [f["range_xy"] for f in frs]
        rec = {
            "track_id": tid, "instance_token": tr["instance_token"], "category": tr["category"],
            "vn_class": tr["vn_class"], "scene_token": frs[0]["scene_token"],
            "scene_name": scenes[frs[0]["scene_token"]]["name"], "split": split_of.get(frs[0]["scene_token"]),
            "num_frames": len(frs), "num_usable": sum(f["usable"] for f in frs), "longest_usable_run": best,
            "l_mean": float(lwh[0]), "w_mean": float(lwh[1]), "h_mean": float(lwh[2]),
            "lwh_max_dev": float(np.abs(ls - lwh).max()),
            "path_length_m": path_len, "duration_s": dur,
            "speed_mean_mps": path_len / dur if dur > 0 else 0.0,
            "range_min": min(rngs), "range_max": max(rngs),
            "outside_ratio_median": med_or, "hz": args.hz, "bank_version": BANK_VERSION,
        }
        why = []
        if best < args.min_run:
            why.append("short_run")
        rg = SIZE_RANGES.get(tr["vn_class"])
        if rg and not (rg[0] <= lwh[0] <= rg[1] and rg[2] <= lwh[1] <= rg[3] and rg[4] <= lwh[2] <= rg[5]):
            why.append("size")
        if med_or is not None and med_or > args.max_outside_ratio:
            why.append("box_offset")
        if why:
            rec["reject"] = why
            reasons.update(why)
            rejected.append(rec)
            continue
        # ghi bin
        off = 0
        with open(out / "tracks" / f"{tid}.bin", "wb") as bf:
            for f in frs:
                arr = crops.get((tid, f["frame_idx"]))
                f["offset"] = off
                f["count"] = 0 if arr is None else int(arr.shape[0])
                if arr is not None:
                    arr.tofile(bf)
                    off += arr.shape[0]
        rec["file_size"] = off * 20
        kept.append((rec, frs))

    with open(out / "tracks.jsonl", "w", encoding="utf-8") as ft, \
            open(out / "samples.jsonl", "w", encoding="utf-8") as fs:
        for rec, frs in kept:
            ft.write(json.dumps(rec) + "\n")
            for f in frs:
                fs.write(json.dumps(f) + "\n")
    with open(out / "tracks_rejected.jsonl", "w", encoding="utf-8") as fr_:
        for rec in rejected:
            fr_.write(json.dumps(rec) + "\n")

    # --- report
    va_bins = [f"{-180 + 45 * i}..{-135 + 45 * i}" for i in range(8)]
    grid = defaultdict(lambda: defaultdict(lambda: defaultdict(int)))
    per_class = defaultdict(lambda: Counter())
    for rec, frs in kept:
        c = rec["vn_class"]
        per_class[c]["tracks"] += 1
        per_class[c]["frames"] += rec["num_frames"]
        per_class[c]["usable_frames"] += rec["num_usable"]
        for f in frs:
            if not f["usable"]:
                continue
            rb = next((f"{a}-{b}" for a, b in RANGE_BINS if a <= f["range_xy"] < b), None)
            if rb is None:
                continue
            vb = va_bins[min(7, int((math.degrees(f["view_angle"]) + 180) // 45))]
            grid[c][rb][vb] += 1
    empty = [f"{c} | {rb} m | {vb}°" for c in grid for rb in (f"{a}-{b}" for a, b in RANGE_BINS)
             for vb in va_bins if grid[c][rb][vb] == 0]
    report = {
        "bank_version": BANK_VERSION, "hz": args.hz, "dataroot": str(root), "splits": args.splits,
        "scenes": len(chosen), "params": {k: v for k, v in vars(args).items() if k not in ("dataroot", "out")},
        "tracks_raw": len(tracks), "tracks_kept": len(kept), "tracks_rejected": len(rejected),
        "reject_reasons": dict(reasons), "gap_splits": n_split,
        "per_class": {c: dict(v) for c, v in sorted(per_class.items())},
        "usable_samples_class_range_view": {c: {rb: dict(v) for rb, v in g.items()} for c, g in grid.items()},
        "empty_cells": empty,
        "total_points": int(sum(r["file_size"] for r, _ in kept) // 20),
        "elapsed_s": round(time.time() - t0, 1),
        "license": "nuScenes CC BY-NC-SA 4.0 (non-commercial); import private",
    }
    (out / "report.json").write_text(json.dumps(report, indent=2, ensure_ascii=False), encoding="utf-8")
    log(f"giữ {len(kept)} / {len(tracks)} track, loại: {dict(reasons)}")
    for c, v in sorted(per_class.items()):
        log(f"  {c:12s} {dict(v)}")
    log(f"xong -> {out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
