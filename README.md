# LiDARSynthV — For a Clearer Autonomous Vision.

**Physics-Driven 3D LiDAR Synthetic Data & Auto-Annotation MVP** dành cho bài toán xe tự lái **VinFast tại Việt Nam** (mưa nhiệt đới cường độ cao `0–55 mm/h`, mặt đường ướt phản xạ gương, đêm tối và mật độ xe máy/người đi bộ dày đặc — không dùng kịch bản tuyết).

---

## 1. Chạy nhanh Web 3D trên máy (cho thành viên nhóm)

Yêu cầu: **Node.js >= 18** (`node -v`).

```bash
git clone https://github.com/leejihoon-quant/G03-T024-BlueTeam-N3-08C-LiDARSynthV.git
cd G03-T024-BlueTeam-N3-08C-LiDARSynthV/web_3d_mvp
npm install
npm run dev
```

Mở trình duyệt tại `http://localhost:5173/` để xem đủ **3 màn hình**:
1. **Marketing Landing (`/`):** `http://localhost:5173/` — Giới thiệu dự án (Wayve-style Light-to-Dark), Hero chạy 3D LiDAR thật, khối kiến trúc vật lý + bảng JSON thực nghiệm kiểu WorldQuant, và bảng đối chứng mưa thật.
2. **MVP 3D Studio (`/studio`):** `http://localhost:5173/studio` (cần đăng nhập: `/login`, đăng ký: `/register`) — Giao diện tối giản kiểu Foxglove:
   - **Split E0 vs E5:** So sánh song song đồng bộ camera giữa `E0` (trời quang, box đỏ = bỏ sót) và `E5_v2` (LiDARSynthV) trên 5 cảnh mưa thật Singapore + 3 cảnh physics sweep (`0 / 35 / 55 mm/h`).
   - **3D Viewport:** Thanh trượt mưa Beer-Lambert trực tiếp (`0–60 mm/h`), bảng màu (`cinema / physics / intensity / height`), nút chèn `+ Motorbike` / `+ Pedestrian`.
   - **Auto-Labels JSON:** Xem, copy và tải xuống nhãn 3D 7-DOF tự động sinh.
   - **Benchmark & ROI:** Biểu đồ thực nghiệm thật + máy tính tiết kiệm giờ công & chi phí gán nhãn cho VinFast.
3. **60s Launch Film (`/video`):** `http://localhost:5173/video` — Trình phát 5 Act tiếng Anh chạy 60fps kèm chế độ `OBS Clean Record` để quay video ra mắt.

---

## 2. Kết quả thực nghiệm đã kiểm chứng (Google Colab Pro · Real Rain)

- **Hiệu chỉnh vật lý mưa (`wave2_calibration_report.json`):** So với nhiễu ngẫu nhiên `E2` (`combined_js = 0.0442`), mô hình vật lý Beer-Lambert + Wet Road của `LiDARSynthV` đạt **`combined_js = 0.0100`** (`js_range = 0.0004`) — **gần mưa thật hơn +77.38%**.
- **Đánh giá trên mưa thật (`TRUE_RAIN_BENCHMARK_FINAL.json` — 38 scene mưa thật / 16 scene mưa Singapore, không dùng mưa thật lúc train):**

| Model | Clear mAP | All Rain mAP | SG Rain mAP | SG Rain Motorbike AP | SG Rain Ped AP | 0–15m Car AP | 30–48m Moto AP |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `E0` · Clear-Only Baseline | 15.84 | 13.53 | 15.88 | 1.01 | 7.49 | 73.28 | 0.00 |
| `E1` · Standard 3D Aug (2-seed Mean) | 29.11 | 24.04 | 26.93 | 3.93 | 19.42 | 90.44 | 0.04 |
| `E2` · Naive Random Noise | 28.48 | 25.26 | 27.51 | 6.02 | 17.34 | 90.40 | 0.00 |
| `E3` · Rain Physics Only | 25.81 | 21.70 | 25.09 | 5.87 | 16.86 | 91.01 | 0.00 |
| **`E5_v2` · LiDARSynthV (Full)** | **28.84** | **25.30** | **28.36** | **9.29 (9.2× E0)** | **20.34** | **90.96** | **2.64** |

- **Khung hình tiêu biểu `sg_true_rain_1` (61 GT boxes):** `E0` nhận diện `18/61` vs `E5_v2` nhận diện **`50/61`** (**+32 xe máy & người đi bộ phục hồi**).

---

## 3. Cấu trúc kho mã nguồn (Đọc ở đâu?)

| Thư mục / Tệp | Nội dung |
| :--- | :--- |
| [docs/PROJECT_GUIDE.md](docs/PROJECT_GUIDE.md) | **Tài liệu đọc hiểu tổng quan cho đồng đội** (kiến trúc, vật lý, kết quả, bản đồ file). |
| [VIDEO_PRODUCTION_GUIDE.md](VIDEO_PRODUCTION_GUIDE.md) | Hướng dẫn dựng Video ra mắt 60s (prompt AI Act 1 + quay OBS `/video` & `/studio` + script). |
| `web_3d_mvp/src/pages/LandingPage.tsx` | Trang Marketing Landing (`/`). |
| `web_3d_mvp/src/pages/FoxgloveStudio.tsx` | Trang MVP 3D Studio (`/studio`). |
| `web_3d_mvp/src/components/LaunchVideoPlayer.tsx` | Trình phát Launch Film 60s (`/video`). |
| `web_3d_mvp/src/components/LidarViewport.tsx` | Bộ render point cloud Three.js 60fps + lọc mưa Beer-Lambert + đồng bộ Split-Screen. |
| `web_3d_mvp/src/components/RoiDashboard.tsx` | Bảng thực nghiệm & máy tính ROI VinFast. |
| `web_3d_mvp/src/data/realMetrics.ts` | Toàn bộ số liệu thực nghiệm thật trích từ Colab JSON. |
| `web_3d_mvp/public/real_demo_assets/` | 5 scene mưa thật Singapore `.bin/.json`, 4 scene calibration sweep, và 13 file JSON báo cáo Colab. |
| `python_pipeline/physics_engine.py` | Lõi mô phỏng vật lý (ground seg, VN object insertion, Spherical Z-buffer, Beer-Lambert rain, wet road). |
| `python_pipeline/centerpoint_pillars.py` | Mô hình CenterPoint-Pillars viết thuần PyTorch 2.x (chạy trên Python 3.13 / Colab Pro). |
| `python_pipeline/train_experiment.py` | Pipeline train & đánh giá `E0–E6` theo dải khoảng cách (`0–15m / 15–30m / 30–48m`). |
| `python_pipeline/fast_nuscenes.py` | Bộ đọc nuScenes thuần `json + numpy` không phụ thuộc `nuscenes-devkit`. |
| `colab_orchestrator/` | Bộ điều phối chạy song song nhiều Google Colab Pro qua GitHub (`colab_worker.py`, `controller.py`). |
| `delegation_pack/` | Tài liệu phân công công việc & nội dung cho các thành viên vệ tinh. |
