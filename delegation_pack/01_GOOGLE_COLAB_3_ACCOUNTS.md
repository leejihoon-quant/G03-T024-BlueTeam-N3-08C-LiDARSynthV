# Hướng dẫn Chạy Song Song 3 Tài Khoản Google AI Pro (Colab Pro + AI Studio)

Mục tiêu: Chia tải đều lên **3 tài khoản Colab Pro** dùng chung 1 thư mục Google Drive (Share folder `VinFast_LiDAR_MVP` ở chế độ Editor cho cả 3 Gmail) để **rút ngắn thời gian train xuống còn 1/2** và không bị cháy Compute Units.

---

## Colab Pro #1 — Data & Physics Factory (Chọn GPU: T4 hoặc L4, High-RAM)

**Nhiệm vụ:** Tải `nuScenes-mini` (test ngày 1) + lọc subset Singapore (ngày 2–3), sinh bộ dữ liệu `E3` và `E5`, xuất file `.bin` + `.json` cho Web 3D.

```python
# CELL 1: Mount Drive & cài thư viện
from google.colab import drive
drive.mount('/content/drive')

!pip install -q nuscenes-devkit pyquaternion numpy tqdm
!mkdir -p /content/data/nuscenes /content/drive/MyDrive/VinFast_LiDAR_MVP/datasets
```

```python
# CELL 2: Tải nuScenes-mini (~4GB, chạy thử trong 5 phút)
!wget -q --show-progress https://www.nuscenes.org/data/v1.0-mini.tgz -O /content/v1.0-mini.tgz
!tar -xzf /content/v1.0-mini.tgz -C /content/data/nuscenes
```

```python
# CELL 3: Upload 2 file physics_engine.py & 01_colab_nuscenes_subset.py từ máy bạn lên /content/
# Sau đó chạy sinh dữ liệu mẫu & export Web 3D bundle:
!python /content/01_colab_nuscenes_subset.py
!cp -r /content/output_e5 /content/drive/MyDrive/VinFast_LiDAR_MVP/web_exports/
```

---

## Colab Pro #2 — Training Worker A (`E0` & `E1`, Chọn GPU: L4 hoặc A100)

**Nhiệm vụ:** Cài `OpenPCDet`, tải pretrained `PointPillars` (nuScenes), đánh giá `E0` (Clear Baseline) và fine-tune `E1` (Standard Augmentation).

```bash
# CELL 1: Mount Drive & Cài OpenPCDet nhanh trên Colab
from google.colab import drive
drive.mount('/content/drive')

!pip install -q spconv-cu120 pcdet nuscenes-devkit kornia==0.6.12
!git clone --depth 1 https://github.com/open-mmlab/OpenPCDet.git /content/OpenPCDet
%cd /content/OpenPCDet
!python setup.py develop
```

```bash
# CELL 2: Tải Pretrained PointPillars checkpoint & chạy đánh giá E0 trên tập Mưa thật Singapore
# (Sửa đường dẫn config sang cfgs/nuscenes_models/cbgs_pp_multihead.yaml)
!python tools/test.py \
  --cfg_file cfgs/nuscenes_models/cbgs_pp_multihead.yaml \
  --ckpt /content/drive/MyDrive/VinFast_LiDAR_MVP/checkpoints/pp_multihead_nds5823.pth \
  --batch_size 8
```

```bash
# CELL 3: Fine-tune E1 (10-15 epochs từ pretrained, LR nhỏ 0.0003)
!python tools/train.py \
  --cfg_file cfgs/nuscenes_models/cbgs_pp_multihead.yaml \
  --pretrained_model /content/drive/MyDrive/VinFast_LiDAR_MVP/checkpoints/pp_multihead_nds5823.pth \
  --epochs 12 --batch_size 8 --extra_tag E1_standard_aug
```

---

## Colab Pro #3 — Training Worker B (`E3` & `E5`, Chọn GPU: L4 hoặc A100)

**Nhiệm vụ:** Chạy **song song** với Colab #2 — Fine-tune `E3` (+ Mưa nhiệt đới) và `E5` (+ Chèn Xe máy VN & Mưa nhiệt đới), sau đó lưu kết quả dự đoán 3D Box (`pred_e5`) của 5 cảnh đẹp nhất để thay vào Web 3D MVP.

```bash
# CELL 1: Cài OpenPCDet tương tự Colab #2
# CELL 2: Fine-tune E3 (dữ liệu mưa từ Drive do Colab #1 sinh ra)
!python tools/train.py \
  --cfg_file cfgs/nuscenes_models/cbgs_pp_multihead_e3.yaml \
  --pretrained_model /content/drive/MyDrive/VinFast_LiDAR_MVP/checkpoints/pp_multihead_nds5823.pth \
  --epochs 12 --batch_size 8 --extra_tag E3_tropical_rain

# CELL 3: Fine-tune E5 (dữ liệu Chèn xe máy VN + Mưa nhiệt đới)
!python tools/train.py \
  --cfg_file cfgs/nuscenes_models/cbgs_pp_multihead_e5.yaml \
  --pretrained_model /content/drive/MyDrive/VinFast_LiDAR_MVP/checkpoints/pp_multihead_nds5823.pth \
  --epochs 12 --batch_size 8 --extra_tag E5_vn_objects_rain
```

---

## Google AI Studio (Gemini 1M+ Context) — Trợ lý Debug & Tạo Media

**Prompt mẫu để dùng khi debug OpenPCDet / CUDA trên Colab:**
> "Tôi đang chạy OpenPCDet (`cbgs_pp_multihead.yaml`) trên Google Colab Pro (PyTorch 2.x, CUDA 12.x) để fine-tune PointPillars trên tập con nuScenes Singapore (chỉ lấy 3 lớp: car, motorcycle, pedestrian). Hãy sửa giúp tôi file YAML config tối giản để fine-tune 12 epochs từ pretrained checkpoint mà không bị lỗi mismatch số lớp hoặc OOM trên GPU L4 24GB."
