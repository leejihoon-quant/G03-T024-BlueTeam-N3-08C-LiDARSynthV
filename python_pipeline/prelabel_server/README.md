# TransFusion-L pre-label server

Service suy luận cho nút **TransFusion-L** trong tab **Label 3D** của Studio. Web gửi point cloud của frame đang mở. Service chạy TransFusion-L (LiDAR-only, train trên nuScenes, qua OpenPCDet) rồi trả về các 3D Bounding Box. Studio thêm các box này làm pre-label (nguồn `TF`) để người gán label duyệt lại.

TransFusion-L cần GPU CUDA và các thư viện build riêng (spconv, OpenPCDet), nên không chạy được trong trình duyệt. Service này chạy riêng, trên máy có GPU hoặc trên Colab.

## Cách nhanh: Docker Desktop + GPU NVIDIA (Windows)

Đặt checkpoint vào `checkpoints/cbgs_transfusion_lidar.pth` (xem mục 1), rồi chạy trong thư mục này:

```powershell
docker build -t lidarsynthv-prelabel .
docker run --gpus all -p 127.0.0.1:8765:8765 -v "${PWD}/checkpoints:/checkpoints:ro" lidarsynthv-prelabel
```

## 1. Cài đặt thủ công (WSL2 Ubuntu + GPU NVIDIA)

Build OpenPCDet trực tiếp trên Windows rất khó, nên hãy dùng WSL2. RTX 3060 dùng CUDA trong WSL2 bình thường.

```bash
# Ubuntu 22.04 trong WSL2, đã có driver NVIDIA cho WSL
conda create -n tfl python=3.10 -y && conda activate tfl
pip install torch==2.1.2 torchvision==0.16.2 --index-url https://download.pytorch.org/whl/cu118
pip install spconv-cu118

git clone https://github.com/open-mmlab/OpenPCDet.git ~/OpenPCDet
cd ~/OpenPCDet && pip install -r requirements.txt && python setup.py develop

cd <repo>/python_pipeline/prelabel_server && pip install -r requirements.txt
```

**Checkpoint:** tải `cbgs_transfusion_lidar.pth` từ bảng *Model Zoo → nuScenes 3D Object Detection → TransFusion-L* trong README của OpenPCDet, rồi đặt vào ví dụ `~/checkpoints/`.

## 2. Chạy

```bash
python transfusion_server.py \
    --pcdet-root ~/OpenPCDet \
    --ckpt ~/checkpoints/cbgs_transfusion_lidar.pth \
    --port 8765
```

Khi chạy được sẽ in ra dòng `[ready] TransFusion-L (...) on cuda:0`. Mặc định service chỉ cho phép web ở `http://localhost:5173` và `:4173` gọi tới (CORS). Thêm origin khác bằng `--allow-origin <url>`.

Trong Studio: **Label 3D → nút TransFusion-L** → URL `http://localhost:8765` → chấm xanh "online" → **Pre-label frame này** hoặc **Pre-label toàn dataset**.

### Chạy trên Colab (không có GPU ở máy)

Cài như mục 1 trong notebook (bỏ conda, dùng `pip`). Chạy service với `--host 0.0.0.0` và mở tunnel HTTPS:

```bash
python transfusion_server.py --pcdet-root /content/OpenPCDet --ckpt /content/cbgs_transfusion_lidar.pth \
    --host 0.0.0.0 --port 8765 --allow-origin http://localhost:5173 &
cloudflared tunnel --url http://localhost:8765
```

Dán URL `https://…trycloudflare.com` vào ô URL trong Studio. Point cloud sẽ đi qua tunnel công khai, nên chỉ dùng với dữ liệu được phép chia sẻ.

## 3. API

| Endpoint | Mô tả |
|---|---|
| `GET /health` | `{ready, model, backend, device, classes}` |
| `POST /predict?score_threshold=0.3&intensity_scale=255&stride=5` | Body: float32 little-endian, `N × stride` (`x, y, z, intensity[, label]`) trong hệ **nuScenes LIDAR_TOP** (x sang phải, y hướng về phía trước, z hướng lên). Trả về `{model, latency_ms, num_points, boxes:[{label, x, y, z, dx, dy, dz, yaw, score}]}`, trong đó `z` là tâm box và `yaw` tính ngược chiều kim đồng hồ từ +x |

Studio gửi intensity ở thang 0–1. `intensity_scale=255` đưa về thang 0–255 mà model nuScenes dùng lúc train. Các frame KITTI/Waymo đã được Studio chuyển sang hệ trục y hướng về phía trước trước khi gửi.

## 4. Lưu ý về chất lượng

- **Chỉ có 1 sweep:** checkpoint nuScenes train với **10 sweep** gộp lại (cột thứ 5 là time-lag), còn Studio chỉ có 1 sweep (time-lag = 0). Point cloud thưa hơn lúc train, nên recall với object xa và nhỏ sẽ thấp hơn số liệu công bố.
- **Ánh xạ class:** class nuScenes được đổi sang class của Studio như sau: `car→car`; `truck, bus, trailer, construction_vehicle→truck`; `motorcycle→motorbike`; `bicycle→bicycle`; `pedestrian→pedestrian`. `barrier` và `traffic_cone` bị bỏ qua.
- **Dữ liệu khác miền:** model train trên nuScenes (Boston/Singapore). Với dữ liệu khác cảm biến (KITTI 64 tia, Waymo), độ chính xác có thể giảm. Pre-label luôn cần người duyệt lại.
