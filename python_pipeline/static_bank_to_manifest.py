"""
Static web bank -> Object Bank import manifest
==============================================
Turns web_3d_mvp/public/object_bank/{bank.json, bank.bin} (built by export_object_bank_web.py) into
the manifest.jsonl + crops/ layout that web_3d_mvp/scripts/import-object-bank.mjs posts to
POST /api/admin/object-bank (System Objects, D1 + R2).

The static bank stores points already in the box frame (x along heading, y left, z up, centre at
the origin, intensity 0..1) plus the range `orig_range` and the view angle `view_rel` = yaw - azimuth.
The scan azimuth and the true yaw in the source LiDAR frame were not kept. Each object is therefore
re-posed as if seen at azimuth 0: centre (orig_range, 0, 0), yaw = view_rel. The server's crop and
object-local transform then return exactly the stored points; original_distance = orig_range, and
original_yaw is sent as null (unknown) rather than a made-up value.

Usage:
    python python_pipeline/static_bank_to_manifest.py --out object_bank_static_export
"""

from __future__ import annotations

import argparse
import json
import math
from pathlib import Path

import numpy as np

BANK_DIR = Path(__file__).resolve().parent.parent / "web_3d_mvp" / "public" / "object_bank"


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--bank", default=str(BANK_DIR), help="folder with bank.json and bank.bin")
    ap.add_argument("--out", required=True, help="output folder for manifest.jsonl and crops/")
    args = ap.parse_args()

    bank = Path(args.bank)
    meta = json.loads((bank / "bank.json").read_text(encoding="utf-8"))
    pts = np.fromfile(bank / "bank.bin", dtype="<f4").reshape(-1, 4)
    out = Path(args.out)
    (out / "crops").mkdir(parents=True, exist_ok=True)
    dataset = f"nuScenes ({meta.get('source', 'static web bank')})"

    n = 0
    with (out / "manifest.jsonl").open("w", encoding="utf-8") as mf:
        for o in meta["objects"]:
            local = pts[o["offset"]: o["offset"] + o["count"]].astype(np.float64)
            r, yaw = float(o["orig_range"]), float(o["view_rel"])
            c, s = math.cos(yaw), math.sin(yaw)
            frame = np.empty_like(local)
            frame[:, 0] = r + c * local[:, 0] - s * local[:, 1]
            frame[:, 1] = s * local[:, 0] + c * local[:, 1]
            frame[:, 2] = local[:, 2]
            frame[:, 3] = local[:, 3]
            rel = f"crops/{o['id']}.bin"
            frame.astype("<f4").tofile(out / rel)
            mf.write(json.dumps({
                "name": f"{o['class']} {o['id']}",
                "class_name": o["class"],
                "source_dataset": dataset,
                "source_annotation_id": o["id"],
                "box": {"cx": r, "cy": 0.0, "cz": 0.0, "dx": o["dx"], "dy": o["dy"], "dz": o["dz"], "yaw": yaw},
                "points_file": rel,
                "input_dimension": 4,
                "original_yaw": None,
                "expected_points": o["count"],
            }) + "\n")
            n += 1
    print(f"[object-bank] {n} objects -> {out / 'manifest.jsonl'}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
