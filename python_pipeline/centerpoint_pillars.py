"""
LiDARSynthV (LSV) — Pure-PyTorch CenterPoint-Pillars 3D Object Detector
=======================================================================
Zero C++ / spconv dependencies -> works cleanly on Python 3.13 + PyTorch 2.14+!
Architecture:
  1. Pillar Scatter Encoder: projects 3D points (x, y, z, intensity) into a 2D BEV grid
     [-48, 48]m x [-48, 48]m at 0.5m resolution (192x192) with per-pillar PointNet statistics
     (max_z, mean_z, max_intensity, mean_intensity, log_density, z_spread).
  2. Multi-scale 2D ResNet-FPN BEV Backbone (stride 1, 2, 4 -> fused to stride 2 = 96x96).
  3. Anchor-Free CenterPoint Detection Head:
     - Heatmap (3 classes: car, motorbike, pedestrian) trained with Focal Loss
     - 3D Box Regression (dx_off, dy_off, cz, log_l, log_w, log_h, sin_yaw, cos_yaw) trained with L1 Loss
  4. Fast BEV 3D AP evaluator (IoU/distance matched) + Web 3D JSON exporter.
"""

from __future__ import annotations

import math
from typing import Dict, List, Tuple

import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F

CLASSES = ["car", "motorbike", "pedestrian"]
CLASS_TO_IDX = {c: i for i, c in enumerate(CLASSES)}

# BEV Grid Config: [-48, 48]m x [-48, 48]m, voxel=0.5m -> 192x192 -> head stride 2 -> 96x96 (1.0m/cell)
X_MIN, X_MAX = -48.0, 48.0
Y_MIN, Y_MAX = -48.0, 48.0
Z_MIN, Z_MAX = -3.0, 4.0
GRID_SIZE = 192
OUT_SIZE = 96
CELL_M = (X_MAX - X_MIN) / GRID_SIZE       # 0.5m
OUT_CELL_M = (X_MAX - X_MIN) / OUT_SIZE    # 1.0m


def voxelize_pillars_numpy(points: np.ndarray) -> np.ndarray:
    """
    Fast vectorized BEV Pillar feature encoding (6 channels x 192 x 192 float32):
      ch0: log1p(point_count) / 4.0
      ch1: max_z (normalized)
      ch2: mean_z (normalized)
      ch3: max_intensity
      ch4: mean_intensity
      ch5: z_height_span = max_z - min_z
    """
    feat = np.zeros((6, GRID_SIZE, GRID_SIZE), dtype=np.float32)
    if len(points) == 0:
        return feat

    x, y, z, inten = points[:, 0], points[:, 1], points[:, 2], points[:, 3]
    mask = (
        (x >= X_MIN) & (x < X_MAX)
        & (y >= Y_MIN) & (y < Y_MAX)
        & (z >= Z_MIN) & (z < Z_MAX)
    )
    if not np.any(mask):
        return feat

    x, y, z, inten = x[mask], y[mask], z[mask], inten[mask]
    ix = np.clip(((x - X_MIN) / CELL_M).astype(np.int32), 0, GRID_SIZE - 1)
    iy = np.clip(((y - Y_MIN) / CELL_M).astype(np.int32), 0, GRID_SIZE - 1)
    flat = iy * GRID_SIZE + ix

    n_cells = GRID_SIZE * GRID_SIZE
    counts = np.bincount(flat, minlength=n_cells).astype(np.float32)
    valid = counts > 0

    sum_z = np.bincount(flat, weights=z, minlength=n_cells).astype(np.float32)
    sum_i = np.bincount(flat, weights=inten, minlength=n_cells).astype(np.float32)

    max_z = np.full(n_cells, -10.0, dtype=np.float32)
    min_z = np.full(n_cells, 10.0, dtype=np.float32)
    max_i = np.zeros(n_cells, dtype=np.float32)
    np.maximum.at(max_z, flat, z)
    np.minimum.at(min_z, flat, z)
    np.maximum.at(max_i, flat, inten)

    mean_z = np.where(valid, sum_z / np.maximum(counts, 1.0), 0.0)
    mean_i = np.where(valid, sum_i / np.maximum(counts, 1.0), 0.0)
    max_z = np.where(valid, max_z, 0.0)
    span_z = np.where(valid, max_z - min_z, 0.0)

    feat[0] = (np.log1p(counts) / 4.0).reshape(GRID_SIZE, GRID_SIZE)
    feat[1] = np.clip((max_z - Z_MIN) / (Z_MAX - Z_MIN), 0.0, 1.0).reshape(GRID_SIZE, GRID_SIZE)
    feat[2] = np.clip((mean_z - Z_MIN) / (Z_MAX - Z_MIN), 0.0, 1.0).reshape(GRID_SIZE, GRID_SIZE)
    feat[3] = np.clip(max_i, 0.0, 1.0).reshape(GRID_SIZE, GRID_SIZE)
    feat[4] = np.clip(mean_i, 0.0, 1.0).reshape(GRID_SIZE, GRID_SIZE)
    feat[5] = np.clip(span_z / 4.0, 0.0, 1.0).reshape(GRID_SIZE, GRID_SIZE)
    return feat


def build_centerpoint_targets(boxes: List[Dict]) -> Tuple[np.ndarray, np.ndarray, np.ndarray]:
    """
    Creates CenterPoint anchor-free targets on 96x96 BEV map:
      hm:       (3, 96, 96) Gaussian center heatmap
      reg:      (8, 96, 96) [ox, oy, cz, log(dx), log(dy), log(dz), sin(yaw), cos(yaw)]
      reg_mask: (96, 96)    binary mask at object centers
    """
    hm = np.zeros((len(CLASSES), OUT_SIZE, OUT_SIZE), dtype=np.float32)
    reg = np.zeros((8, OUT_SIZE, OUT_SIZE), dtype=np.float32)
    reg_mask = np.zeros((OUT_SIZE, OUT_SIZE), dtype=np.float32)

    for b in boxes:
        cls_idx = CLASS_TO_IDX.get(b["class"])
        if cls_idx is None:
            continue
        cx, cy = b["cx"], b["cy"]
        if not (X_MIN <= cx < X_MAX and Y_MIN <= cy < Y_MAX):
            continue

        fx = (cx - X_MIN) / OUT_CELL_M
        fy = (cy - Y_MIN) / OUT_CELL_M
        ix, iy = int(fx), int(fy)
        if not (0 <= ix < OUT_SIZE and 0 <= iy < OUT_SIZE):
            continue

        # Draw Gaussian splat (radius 2 for cars, 1 for motorbikes/pedestrians)
        rad = 2 if cls_idx == 0 else 1
        sigma = max(0.7, rad / 2.0)
        for dy_g in range(-rad, rad + 1):
            for dx_g in range(-rad, rad + 1):
                gx, gy = ix + dx_g, iy + dy_g
                if 0 <= gx < OUT_SIZE and 0 <= gy < OUT_SIZE:
                    val = math.exp(-(dx_g * dx_g + dy_g * dy_g) / (2 * sigma * sigma))
                    if val > hm[cls_idx, gy, gx]:
                        hm[cls_idx, gy, gx] = val

        reg[0, iy, ix] = fx - ix
        reg[1, iy, ix] = fy - iy
        reg[2, iy, ix] = b["cz"]
        reg[3, iy, ix] = math.log(max(0.2, b["dx"]))
        reg[4, iy, ix] = math.log(max(0.2, b["dy"]))
        reg[5, iy, ix] = math.log(max(0.2, b["dz"]))
        reg[6, iy, ix] = math.sin(b["yaw"])
        reg[7, iy, ix] = math.cos(b["yaw"])
        reg_mask[iy, ix] = 1.0

    return hm, reg, reg_mask


class ConvBlock(nn.Module):
    def __init__(self, in_ch: int, out_ch: int, stride: int = 1):
        super().__init__()
        self.net = nn.Sequential(
            nn.Conv2d(in_ch, out_ch, 3, stride=stride, padding=1, bias=False),
            nn.BatchNorm2d(out_ch),
            nn.ReLU(inplace=True),
            nn.Conv2d(out_ch, out_ch, 3, stride=1, padding=1, bias=False),
            nn.BatchNorm2d(out_ch),
            nn.ReLU(inplace=True),
        )

    def forward(self, x):
        return self.net(x)


class CenterPointPillars(nn.Module):
    """Lightweight, fast CenterPoint-Pillars 3D Detector (Pure PyTorch)."""

    def __init__(self, in_ch: int = 6, num_classes: int = 3):
        super().__init__()
        self.stem = ConvBlock(in_ch, 48, stride=1)      # 192x192
        self.down1 = ConvBlock(48, 96, stride=2)        # 96x96
        self.down2 = ConvBlock(96, 160, stride=2)       # 48x48
        self.down3 = ConvBlock(160, 224, stride=2)      # 24x24

        self.up2 = nn.ConvTranspose2d(160, 96, 2, stride=2)
        self.up3 = nn.ConvTranspose2d(224, 96, 4, stride=4)

        self.fuse = ConvBlock(96 * 3, 128, stride=1)    # 96x96
        self.hm_head = nn.Sequential(
            nn.Conv2d(128, 64, 3, padding=1),
            nn.ReLU(inplace=True),
            nn.Conv2d(64, num_classes, 1),
        )
        self.reg_head = nn.Sequential(
            nn.Conv2d(128, 64, 3, padding=1),
            nn.ReLU(inplace=True),
            nn.Conv2d(64, 8, 1),
        )
        # Initialize heatmap bias for focal loss stability
        nn.init.constant_(self.hm_head[-1].bias, -2.19)

    def forward(self, x):
        x0 = self.stem(x)
        x1 = self.down1(x0)
        x2 = self.down2(x1)
        x3 = self.down3(x2)
        fused = self.fuse(torch.cat([x1, self.up2(x2), self.up3(x3)], dim=1))
        return self.hm_head(fused), self.reg_head(fused)


def centerpoint_loss(hm_logits, reg_pred, hm_gt, reg_gt, reg_mask):
    """CenterNet Focal Loss + Masked L1 3D Box Loss computed in float32 (AMP float16 safe)."""
    hm_f32 = hm_logits.float()
    reg_f32 = reg_pred.float()
    hm_gt_f32 = hm_gt.float()
    reg_gt_f32 = reg_gt.float()
    mask_f32 = reg_mask.float()

    pred_sig = torch.clamp(torch.sigmoid(hm_f32), 1e-4, 1.0 - 1e-4)
    pos_mask = (hm_gt_f32 >= 0.99).float()
    neg_weights = torch.pow(1.0 - hm_gt_f32, 4.0)

    pos_loss = -torch.log(pred_sig) * torch.pow(1.0 - pred_sig, 2.0) * pos_mask
    neg_loss = -torch.log(1.0 - pred_sig) * torch.pow(pred_sig, 2.0) * neg_weights * (1.0 - pos_mask)
    num_pos = torch.clamp(pos_mask.sum(), min=1.0)
    hm_loss = (pos_loss.sum() + neg_loss.sum()) / num_pos

    mask = mask_f32.unsqueeze(1)
    l1_loss = (F.l1_loss(reg_f32, reg_gt_f32, reduction="none") * mask).sum() / torch.clamp(mask.sum() * 8.0, min=1.0)
    return hm_loss + 2.0 * l1_loss, float(hm_loss.item()), float(l1_loss.item())


@torch.no_grad()
def decode_predictions(hm_logits: torch.Tensor, reg_pred: torch.Tensor, score_thresh: float = 0.25, max_dets: int = 50) -> List[Dict]:
    """Decodes single-frame BEV heatmap + regression tensor into 3D bounding boxes."""
    hm = torch.sigmoid(hm_logits)  # (C, H, W)
    # 3x3 max-pool NMS
    hm_max = F.max_pool2d(hm.unsqueeze(0), kernel_size=3, stride=1, padding=1).squeeze(0)
    keep = (hm == hm_max) & (hm >= score_thresh)

    scores = hm[keep]
    if scores.numel() == 0:
        return []

    indices = torch.nonzero(keep, as_tuple=False)  # (K, 3) -> [cls, iy, ix]
    order = torch.argsort(scores, descending=True)[:max_dets]
    boxes = []
    reg_np = reg_pred.cpu().numpy()

    for idx_k, pos in enumerate(order):
        c_idx, iy, ix = indices[pos].tolist()
        sc = float(scores[pos].item())
        ox, oy, cz, log_l, log_w, log_h, s_y, c_y = reg_np[:, iy, ix]
        cx = X_MIN + (ix + float(ox)) * OUT_CELL_M
        cy = Y_MIN + (iy + float(oy)) * OUT_CELL_M
        boxes.append({
            "id": f"det_{idx_k}",
            "class": CLASSES[c_idx],
            "cx": round(cx, 3),
            "cy": round(cy, 3),
            "cz": round(float(cz), 3),
            "dx": round(float(math.exp(np.clip(log_l, -1.5, 2.5))), 3),
            "dy": round(float(math.exp(np.clip(log_w, -1.5, 2.0))), 3),
            "dz": round(float(math.exp(np.clip(log_h, -1.0, 1.8))), 3),
            "yaw": round(float(math.atan2(s_y, c_y)), 3),
            "score": round(sc, 3),
        })
    return boxes


def evaluate_center_distance_ap(
    all_preds: List[List[Dict]],
    all_gts: List[List[Dict]],
    dist_thresh: float = 2.0,
) -> Dict[str, float]:
    """
    nuScenes-style center-distance Average Precision (AP at 2.0m center distance)
    per class + mAP across (car, motorbike, pedestrian).
    """
    metrics: Dict[str, float] = {}
    aps = []
    for cls in CLASSES:
        flat_preds = []
        total_gt = 0
        gt_by_frame = {}
        for f_idx, (preds, gts) in enumerate(zip(all_preds, all_gts)):
            c_gts = [g for g in gts if g["class"] == cls]
            gt_by_frame[f_idx] = (c_gts, [False] * len(c_gts))
            total_gt += len(c_gts)
            for p in preds:
                if p["class"] == cls:
                    flat_preds.append((p["score"], f_idx, p))

        if total_gt == 0:
            metrics[f"AP_{cls}"] = 0.0
            continue

        flat_preds.sort(key=lambda x: x[0], reverse=True)
        tp = np.zeros(len(flat_preds), dtype=np.float32)
        fp = np.zeros(len(flat_preds), dtype=np.float32)

        for i, (_, f_idx, p) in enumerate(flat_preds):
            c_gts, matched = gt_by_frame[f_idx]
            best_d = 1e9
            best_j = -1
            for j, g in enumerate(c_gts):
                if matched[j]:
                    continue
                d = math.hypot(p["cx"] - g["cx"], p["cy"] - g["cy"])
                if d < best_d:
                    best_d = d
                    best_j = j
            if best_j >= 0 and best_d <= dist_thresh:
                tp[i] = 1.0
                matched[best_j] = True
            else:
                fp[i] = 1.0

        cum_tp = np.cumsum(tp)
        cum_fp = np.cumsum(fp)
        rec = cum_tp / max(1, total_gt)
        prec = cum_tp / np.maximum(cum_tp + cum_fp, 1e-6)
        # 101-point interpolated AP
        ap = float(np.mean([np.max(prec[rec >= r]) if np.any(rec >= r) else 0.0 for r in np.linspace(0, 1, 101)])) * 100.0
        metrics[f"AP_{cls}"] = round(ap, 2)
        aps.append(ap)

    metrics["mAP"] = round(float(np.mean(aps)) if aps else 0.0, 2)
    return metrics
