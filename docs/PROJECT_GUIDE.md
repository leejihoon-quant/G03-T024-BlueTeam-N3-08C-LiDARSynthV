# LiDARSynthV — Tài Liệu Đọc Hiểu Dự Án (Team Onboarding Guide)

**Thông điệp dự án:** `LiDARSynthV — For a Clearer Autonomous Vision.`  
**Ý nghĩa chữ V:** `Vision` (thị giác 3D LiDAR không phụ thuộc ánh sáng) · `Vietnam` (mưa nhiệt đới + giao thông đông xe máy) · `VinFast` (bài toán thương mại xe tự lái/ADAS trong nước).

---

## 1. Dự án giải quyết vấn đề gì?

- Khi trời mưa lớn ban đêm tại Việt Nam, camera RGB bị lóa đèn pha, nhòe giọt nước và thiếu sáng → hệ thống xe tự lái phụ thuộc lớn vào **LiDAR 3D**.
- Tuy nhiên, thu thập đủ dữ liệu mưa thật và vẽ tay khung 3D (bounding box) trên point cloud cực kỳ tốn kém (~**114 giây/box** theo mốc chuẩn nghiên cứu), đồng thời không thể dàn dựng tình huống xe máy tạt đầu nguy hiểm ngoài đường thật.
- **Giải pháp LiDARSynthV:** Từ một khung quét LiDAR trời quang có sẵn, hệ thống tự động:
  1. **Tách mặt đất cục bộ** để xác định cao độ mặt đường `ground_z`.
  2. **Chèn vật thể Việt Nam** (từ ngân hàng `1.500` vật thể LiDAR thật cắt từ nuScenes Đông Nam Á: `500 motorbike`, `500 pedestrian`, `500 car`) đúng cao độ mặt đường (`cz = ground_z + 0.5*dz`), có kiểm tra va chạm 2D BEV.
  3. **Xử lý che khuất vật lý (Spherical Range Image Z-buffer):** Xóa các điểm hậu cảnh bị vật thể mới chèn che khuất theo đúng tia laser của cảm biến.
  4. **Áp mưa nhiệt đới & mặt đường ướt hiệu chỉnh vật lý:** Suy hao cường độ theo định luật Beer-Lambert (`alpha_scale=0.2`), tán xạ ngược hạt mưa gần cảm biến (`backscatter_scale=0.1`), và suy giảm phản xạ gương mặt đường ướt (`wet_road_level=0.9`).
  5. **Xuất tự động 100% nhãn 3D (7-DOF JSON)** mà không cần con người vẽ lại box.

---

## 2. Dữ liệu & Thực nghiệm đã hoàn tất

Toàn bộ thí nghiệm đã chạy xong trên **Google Colab Pro (Tesla T4, PyTorch 2.x)** và lưu báo cáo gốc tại `web_3d_mvp/public/real_demo_assets/reports/`:

- **Dữ liệu huấn luyện:** `187` scene trời quang (nuScenes `v1.0-trainval`, chỉ tải LiDAR + metadata) + ngân hàng `1.500` vật thể thật. **Không sử dụng bất kỳ khung hình mưa thật nào khi huấn luyện `E0–E5_v2`.**
- **Dữ liệu kiểm thử mưa thật:** `38` scene mưa thật (`16` scene mưa Singapore + `22` scene mưa khác) + `32` scene trời quang kiểm chứng không tụt hiệu năng.
- **Kiểm chứng độ trung thực vật lý (`wave2_calibration_report.json`):**
  - Nhiễu ngẫu nhiên `E2`: `combined_js = 0.0442`
  - Vật lý `LiDARSynthV`: `combined_js = 0.0100` (`js_range = 0.0004`) → **gần phân phối mưa thật hơn `+77.38%`**.
- **Kết quả nhận diện 3D (`TRUE_RAIN_BENCHMARK_FINAL.json`, CenterPoint-Pillars):**
  - **SG True Rain mAP:** `E5_v2 = 28.36` (cao nhất; vượt `E0` `+12.48`, vượt `E1` `+1.43`, vượt `E2` `+0.85`).
  - **SG Rain Motorbike AP:** `E5_v2 = 9.29` (**gấp `9.2×` E0** `1.01`, **gấp `2.36×` E1** `3.93`).
  - **Vùng phanh khẩn cấp `0–15m` (mưa thật):** Car AP `90.96%`, Motorbike AP `11.84` (`12.9×` E0), mAP `48.81`.
  - **Tầm xa `30–48m` (mưa thật):** `E5_v2` là mô hình duy nhất giữ Motorbike AP `> 0` (`2.64` vs `0.00` ở `E0/E2/E3`).
  - **Giữ hiệu năng trời quang:** Clear mAP `28.84` (chỉ lệch `-0.27` so với `E1` `29.11`, đảm bảo không làm giảm độ chính xác ngày nắng).

---

## 3. Bản đồ mã nguồn Web 3D (`web_3d_mvp/`)

| File | Vai trò |
| :--- | :--- |
| `src/App.tsx` | Điều hướng 3 route: `#/` (Landing), `#/studio` (MVP 3D Studio), `#/video` (Launch Film 60s). |
| `src/pages/LandingPage.tsx` | Trang Marketing thương mại (Wayve Light-to-Dark + Hero 3D LiDAR + bảng JSON kiểu WorldQuant + kết quả đối chứng). |
| `src/pages/FoxgloveStudio.tsx` | Trang sản phẩm MVP tối giản (Foxglove dark theme): Split-Screen `E0` vs `E5_v2` đồng bộ camera, thanh trượt mưa `0–60 mm/h`, chèn xe máy/người đi bộ trực tiếp, xuất JSON, tab ROI. |
| `src/components/LaunchVideoPlayer.tsx` | Trình phát Launch Video 60s (5 Act tiếng Anh) chạy real-time bằng Three.js + nút `OBS Clean Record` để quay màn hình 1080p60. |
| `src/components/LidarViewport.tsx` | Bộ render WebGL/Three.js (`#000000`), bảng màu Electric Blue→Emerald (`cinema`), lọc mưa Beer-Lambert phía client, vẽ box 3D (`E0`, `E0 missed`, `E5_v2`, `GT`). |
| `src/components/RoiDashboard.tsx` | Biểu đồ đối chứng thực nghiệm thật + công thức & thanh trượt ROI VinFast. |
| `src/data/realMetrics.ts` | Dữ liệu chuẩn hóa từ `TRUE_RAIN_BENCHMARK_FINAL.json` và `wave2_calibration_report.json`. |
| `public/real_demo_assets/` | Tài sản point cloud thật (`.bin` + `.json`) đã xuất từ Colab (`sg_true_rain_1..5` và `calib_sg_0/15/35/55`). |

---

## 4. Hướng dẫn đọc nhanh cho từng vai trò trong nhóm

- **Slide Pitch & Storytelling:** Đọc Mục 1–2 của tài liệu này + chạy `http://localhost:5173/` để lấy thông điệp, số liệu và chụp ảnh màn hình Split-Screen (`sg_true_rain_1`: `18/61` vs `50/61`).
- **Video Producer:** Đọc [VIDEO_PRODUCTION_GUIDE.md](../VIDEO_PRODUCTION_GUIDE.md) để lấy prompt Veo/Runway Act 1, hướng dẫn quay OBS từ `#/video` và `#/studio`, cùng kịch bản voiceover 60s.
- **ROI & Gán nhãn thủ công:** Mở tab `Benchmark & ROI` tại `http://localhost:5173/#/studio` để kiểm tra công thức `N* = T_setup / (t_manual - t_QA)` và đối chiếu với mốc thực đo 3–5 frame.
- **QA & Phản biện Q&A:** Chạy thử toàn bộ nút trên `/`, `#/studio`, `#/video`; đối chiếu các số liệu thô tại `web_3d_mvp/public/real_demo_assets/reports/TRUE_RAIN_BENCHMARK_FINAL.json`.
