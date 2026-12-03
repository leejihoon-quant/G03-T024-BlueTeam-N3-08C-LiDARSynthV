"""
TransFusion-L pre-label inference server for the LiDARSynthV 3D Labeling studio.

Runs the LiDAR-only TransFusion detector (OpenPCDet `transfusion_lidar.yaml`, trained on
nuScenes) behind a tiny HTTP API that the web studio calls to pre-label a frame.

  GET  /health   -> {"ready", "model", "backend", "device", "classes"}
  POST /predict  -> body: raw little-endian float32 points, N x stride (stride 4 or 5:
                    x, y, z, intensity[, label/ring]) in the nuScenes LIDAR_TOP frame
                    (x right, y forward, z up, metres).
                    query: score_threshold (default 0.3), intensity_scale (default 255:
                    the studio sends intensity in 0..1, nuScenes models expect 0..255)
                 <- {"model", "latency_ms", "num_points", "boxes": [
                       {"label", "x", "y", "z", "dx", "dy", "dz", "yaw", "score"} ]}
                    x, y, z = box centre; dx = length along heading; yaw = CCW from +x (rad).

Usage (Linux / WSL2 with CUDA, OpenPCDet installed — see README.md):
  python transfusion_server.py \
      --pcdet-root ~/OpenPCDet \
      --ckpt ~/checkpoints/cbgs_transfusion_lidar.pth \
      --port 8765
"""

# NOTE: no `from __future__ import annotations` here — FastAPI must resolve the `Request`
# annotation of the endpoint at runtime (it is imported inside create_app).
import argparse
import os
import sys
import time
from pathlib import Path
from typing import List, Protocol

import numpy as np

# nuScenes detection classes (TransFusion-L output order in OpenPCDet's nuScenes config)
NUSCENES_CLASSES = [
    "car", "truck", "construction_vehicle", "bus", "trailer",
    "barrier", "motorcycle", "bicycle", "pedestrian", "traffic_cone",
]


class Backend(Protocol):
    name: str
    model: str
    device: str
    classes: List[str]

    def predict(self, points: np.ndarray, score_threshold: float) -> List[dict]:
        """points: (N, 5) float32 = x, y, z, intensity (0..255), time-lag (0 for a single sweep)."""
        ...


class OpenPCDetTransFusion:
    """TransFusion-L through OpenPCDet (mirrors OpenPCDet's tools/demo.py inference path)."""

    name = "openpcdet"

    def __init__(self, pcdet_root: Path, cfg_file: str, ckpt: Path, device: str = "cuda:0"):
        import torch
        from pcdet.config import cfg, cfg_from_yaml_file
        from pcdet.datasets import DatasetTemplate
        from pcdet.models import build_network, load_data_to_gpu
        from pcdet.utils import common_utils

        # OpenPCDet configs reference their _BASE_CONFIG_ relative to tools/
        os.chdir(pcdet_root / "tools")
        cfg_from_yaml_file(cfg_file, cfg)
        logger = common_utils.create_logger()

        class _InferDataset(DatasetTemplate):
            def __init__(self):
                super().__init__(
                    dataset_cfg=cfg.DATA_CONFIG, class_names=cfg.CLASS_NAMES,
                    training=False, root_path=Path("."), logger=logger,
                )

            def make(self, pts: np.ndarray) -> dict:
                return self.prepare_data(data_dict={"points": pts, "frame_id": 0})

        self._torch = torch
        self._load_data_to_gpu = load_data_to_gpu
        self.dataset = _InferDataset()
        self.net = build_network(model_cfg=cfg.MODEL, num_class=len(cfg.CLASS_NAMES), dataset=self.dataset)
        self.net.load_params_from_file(filename=str(ckpt), logger=logger, to_cpu=device == "cpu")
        self.net.to(device).eval()
        self.classes = list(cfg.CLASS_NAMES)
        self.device = device
        self.model = f"TransFusion-L (OpenPCDet {Path(cfg_file).name}, {ckpt.name})"
        self.n_features = len(cfg.DATA_CONFIG.POINT_FEATURE_ENCODING.src_feature_list)

    def predict(self, points: np.ndarray, score_threshold: float) -> List[dict]:
        pts = points[:, : self.n_features].astype(np.float32)
        data = self.dataset.make(pts)
        batch = self.dataset.collate_batch([data])
        with self._torch.no_grad():
            self._load_data_to_gpu(batch)
            preds, _ = self.net.forward(batch)
        p = preds[0]
        boxes = p["pred_boxes"].detach().cpu().numpy()  # (M, 7 or 9): x, y, z(centre), dx, dy, dz, heading[, vx, vy]
        scores = p["pred_scores"].detach().cpu().numpy()
        labels = p["pred_labels"].detach().cpu().numpy()  # 1-based into CLASS_NAMES
        out = []
        for b, s, l in zip(boxes, scores, labels):
            if s < score_threshold:
                continue
            out.append({
                "label": self.classes[int(l) - 1],
                "x": float(b[0]), "y": float(b[1]), "z": float(b[2]),
                "dx": float(b[3]), "dy": float(b[4]), "dz": float(b[5]),
                "yaw": float(b[6]), "score": float(s),
            })
        return out


def decode_points(body: bytes, stride: int, intensity_scale: float) -> np.ndarray:
    """Raw float32 bytes -> (N, 5) x, y, z, intensity*scale, time-lag=0. Drops sensor self-returns."""
    if stride not in (4, 5):
        raise ValueError("stride must be 4 or 5")
    if len(body) % (4 * stride):
        raise ValueError(f"body length {len(body)} is not a multiple of {4 * stride} bytes")
    raw = np.frombuffer(body, dtype="<f4").reshape(-1, stride)
    pts = np.zeros((raw.shape[0], 5), dtype=np.float32)
    pts[:, :3] = raw[:, :3]
    pts[:, 3] = raw[:, 3] * intensity_scale
    finite = np.isfinite(pts[:, :4]).all(axis=1)
    near = np.linalg.norm(pts[:, :3], axis=1) < 1.0  # nuScenes loader drops returns within 1 m
    return pts[finite & ~near]


def create_app(backend: Backend, allow_origins: List[str]):
    from fastapi import FastAPI, HTTPException, Request
    from fastapi.middleware.cors import CORSMiddleware

    app = FastAPI(title="LiDARSynthV TransFusion-L pre-label server")
    app.add_middleware(
        CORSMiddleware, allow_origins=allow_origins, allow_methods=["GET", "POST"],
        allow_headers=["*"], expose_headers=["*"],
    )

    @app.get("/health")
    def health():
        return {"ready": True, "model": backend.model, "backend": backend.name,
                "device": backend.device, "classes": backend.classes}

    @app.post("/predict")
    async def predict(request: Request, score_threshold: float = 0.3, intensity_scale: float = 255.0, stride: int = 5):
        body = await request.body()
        try:
            pts = decode_points(body, stride, intensity_scale)
        except ValueError as e:
            raise HTTPException(status_code=400, detail=str(e))
        t0 = time.perf_counter()
        boxes = backend.predict(pts, score_threshold)
        return {"model": backend.model, "latency_ms": round((time.perf_counter() - t0) * 1000, 1),
                "num_points": int(pts.shape[0]), "boxes": boxes}

    return app


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--pcdet-root", type=Path, required=True, help="OpenPCDet repository root")
    ap.add_argument("--cfg", default="cfgs/nuscenes_models/transfusion_lidar.yaml",
                    help="config path relative to <pcdet-root>/tools")
    ap.add_argument("--ckpt", type=Path, required=True, help="TransFusion-L nuScenes checkpoint (.pth)")
    ap.add_argument("--device", default="cuda:0")
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--port", type=int, default=8765)
    ap.add_argument("--allow-origin", action="append", default=None,
                    help="CORS origin allowed to call the API (repeatable). Default: the local Vite dev/preview servers.")
    args = ap.parse_args()

    ckpt = args.ckpt.expanduser().resolve()
    pcdet_root = args.pcdet_root.expanduser().resolve()
    if not ckpt.is_file():
        sys.exit(f"Checkpoint not found: {ckpt}")
    backend = OpenPCDetTransFusion(pcdet_root, args.cfg, ckpt, args.device)
    print(f"[ready] {backend.model} on {backend.device}; classes={backend.classes}", flush=True)

    origins = args.allow_origin or ["http://localhost:5173", "http://127.0.0.1:5173",
                                    "http://localhost:4173", "http://127.0.0.1:4173"]
    import uvicorn
    uvicorn.run(create_app(backend, origins), host=args.host, port=args.port)


if __name__ == "__main__":
    main()
