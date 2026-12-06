"""
Kiểm tra Object Bank track (OBJECT_BANK_TRACKS.md mục 6).

1. Liên tục: frame_idx đủ 0..num_frames-1, timestamp tăng, dt ~0,5 s.
2. Hệ toạ độ: lấy ngẫu nhiên N frame, đưa điểm hệ vật thể về LIDAR_TOP bằng (cx, cy, cz, yaw)
   rồi so với point cloud gốc: mỗi điểm phải trùng một điểm gốc (sai số float32).
3. Kích thước: l/w/h không đổi giữa các frame của track.
4. Mật độ: trung vị num_points theo dải khoảng cách cho từng lớp (phải giảm dần).

    python python_pipeline/verify_object_bank_tracks.py --bank D:/object_bank_tracks/v1 \
        --dataroot "E:/AI VIN/Build/DuLieuTrainColab/extracted/LiDARSynthV/subset_vn"
"""

from __future__ import annotations

import argparse
import json
import math
import random
from collections import defaultdict
from pathlib import Path

import numpy as np


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--bank", required=True)
    ap.add_argument("--dataroot", required=True)
    ap.add_argument("--n-check", type=int, default=20)
    ap.add_argument("--seed", type=int, default=0)
    args = ap.parse_args()
    bank, root = Path(args.bank), Path(args.dataroot)

    tracks = {t["track_id"]: t for t in map(json.loads, open(bank / "tracks.jsonl", encoding="utf-8"))}
    by_track = defaultdict(list)
    for s in map(json.loads, open(bank / "samples.jsonl", encoding="utf-8")):
        by_track[s["track_id"]].append(s)
    errors = []

    # 1 + 3. liên tục, kích thước, offset/count khớp file
    dts = []
    for tid, t in tracks.items():
        frs = sorted(by_track[tid], key=lambda f: f["frame_idx"])
        if [f["frame_idx"] for f in frs] != list(range(t["num_frames"])):
            errors.append(f"{tid}: frame_idx không liên tục")
        ts = [f["timestamp_us"] for f in frs]
        if any(b <= a for a, b in zip(ts, ts[1:])):
            errors.append(f"{tid}: timestamp không tăng")
        dts += [(b - a) / 1e6 for a, b in zip(ts, ts[1:])]
        lwh = np.array([[f["l"], f["w"], f["h"]] for f in frs])
        if np.abs(lwh - lwh.mean(0)).max() > 1e-3:
            errors.append(f"{tid}: l/w/h thay đổi giữa các frame")
        size = (bank / "tracks" / f"{tid}.bin").stat().st_size
        end = max((f["offset"] + f["count"] for f in frs), default=0)
        if end * 20 != size or sum(f["count"] for f in frs) * 20 != size:
            errors.append(f"{tid}: offset/count không khớp kích thước file")
        if any(f["count"] and not f["usable"] for f in frs):
            errors.append(f"{tid}: frame usable=false nhưng có điểm")
    dts = np.array(dts)
    print(f"[1] {len(tracks)} track, {sum(len(v) for v in by_track.values())} frame; "
          f"dt: median {np.median(dts):.3f}s, min {dts.min():.3f}s, max {dts.max():.3f}s, "
          f">0.6s: {(dts > 0.6).sum()}")

    # 2. hệ toạ độ
    usable = [f for v in by_track.values() for f in v if f["usable"] and f["count"]]
    random.Random(args.seed).shuffle(usable)
    worst = 0.0
    for f in usable[: args.n_check]:
        pts = np.fromfile(bank / "tracks" / f"{f['track_id']}.bin", dtype="<f4").reshape(-1, 5)
        loc = pts[f["offset"]: f["offset"] + f["count"]].astype(np.float64)
        c, s = math.cos(f["yaw"]), math.sin(f["yaw"])
        xyz = np.stack([c * loc[:, 0] - s * loc[:, 1] + f["cx"],
                        s * loc[:, 0] + c * loc[:, 1] + f["cy"],
                        loc[:, 2] + f["cz"]], axis=1)
        raw = np.fromfile(root / f["lidar_file"], dtype="<f4").reshape(-1, 5)
        src = raw[:, :3].astype(np.float64)
        # điểm gần nhất (brute force trên vùng quanh box)
        near_idx = np.flatnonzero(np.abs(src - [f["cx"], f["cy"], f["cz"]]).max(1) < max(f["l"], f["w"], f["h"]) + 1)
        dist = np.sqrt(((xyz[:, None, :] - src[near_idx][None, :, :]) ** 2).sum(-1))
        worst = max(worst, float(dist.min(1).max()))
        # ring và intensity cũng phải khớp
        idx = near_idx[dist.argmin(1)]
        if not np.array_equal(raw[idx, 4], loc[:, 4].astype("<f4")):
            errors.append(f"{f['track_id']}#{f['frame_idx']}: ring không khớp")
        if not np.allclose(np.clip(raw[idx, 3] / 255.0, 0, 1), loc[:, 3], atol=1e-6):
            errors.append(f"{f['track_id']}#{f['frame_idx']}: intensity không khớp")
    print(f"[2] {min(args.n_check, len(usable))} frame dựng lại trong LIDAR_TOP: sai lệch lớn nhất {worst * 1000:.3f} mm")
    if worst > 1e-3:
        errors.append(f"sai lệch hệ toạ độ {worst:.4f} m")

    # 4. mật độ
    bins = [(0, 10), (10, 20), (20, 35), (35, 50)]
    dens = defaultdict(lambda: defaultdict(list))
    for tid, v in by_track.items():
        for f in v:
            if f["usable"]:
                for a, b in bins:
                    if a <= f["range_xy"] < b:
                        dens[tracks[tid]["vn_class"]][f"{a}-{b}"].append(f["num_points"])
    print("[4] trung vị num_points theo khoảng cách (m):")
    for c, d in sorted(dens.items()):
        row = "  ".join(f"{k:>5}: {int(np.median(d[k])) if d[k] else '-':>5} (n={len(d[k])})"
                        for k in (f"{a}-{b}" for a, b in bins))
        meds = [np.median(d[f"{a}-{b}"]) for a, b in bins if d[f"{a}-{b}"]]
        flag = "" if all(x >= y for x, y in zip(meds, meds[1:])) else "  <- không giảm đều"
        print(f"    {c:12s} {row}{flag}")

    print(f"\n{len(errors)} lỗi")
    for e in errors[:30]:
        print("  -", e)
    return 1 if errors else 0


if __name__ == "__main__":
    raise SystemExit(main())
