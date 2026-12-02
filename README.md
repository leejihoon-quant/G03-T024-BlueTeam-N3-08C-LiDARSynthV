# LiDARSynthV (LSV) — Physics-Driven 3D LiDAR Synthetic Data Engine

Dự án MVP **LiDARSynthV (LSV)** — Sinh dữ liệu LiDAR 3D & Tự động Gán nhãn cho Xe Tự Lái **VinFast tại Việt Nam** (tập trung vào mưa nhiệt đới cường độ cao, mặt đường ướt/ngập, đêm tối và giao thông đông xe máy).

## Cấu trúc dự án

- `python_pipeline/` — Lõi Python vật lý (`physics_engine.py`, `01_colab_nuscenes_subset.py`, `generate_demo_scenes.py`).
- `colab_orchestrator/` — Hệ thống điều khiển song song 3 tài khoản Google Colab Pro qua GitHub (`colab_worker.py`, `controller.py`, `SETUP_5_MINUTES.md`).
- `web_3d_mvp/` — Website 3D Interactive MVP (React + TypeScript + Three.js + Tailwind CSS):
  - **3D LiDAR Studio:** 60fps point cloud viewer, cường độ mưa `0–55 mm/h`, so sánh `E0` vs `E5`, chèn trực tiếp xe máy/người đi bộ, chế độ quay tự động làm Video Pitch.
  - **Auto-Labels:** Bảng nhãn 3D tự sinh + tải JSON manifest.
  - **Benchmark & ROI:** Biểu đồ AP (`E0–E5`) + máy tính ROI tiết kiệm giờ gán nhãn & chi phí cho VinFast.
- `delegation_pack/` — Bộ script/prompt tối ưu 3 Google AI Pro + 3 Claude Pro.

## Chạy Web 3D MVP tại máy
```bash
cd web_3d_mvp
npm install
npm run dev
```
