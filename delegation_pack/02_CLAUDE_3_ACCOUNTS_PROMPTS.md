# Bộ Prompt Chạy Song Song Cho 3 Tài Khoản Claude Pro

Copy-paste trực tiếp từng prompt dưới đây vào 3 cửa sổ **Claude Pro** khác nhau để tăng tốc gấp 3 lần mà không bị trùng lặp bối cảnh.

---

## Claude Pro #1 — Lead Physics & OpenPCDet Engineer
*Dùng khi bạn cần hoàn thiện script nối giữa `physics_engine.py` và `OpenPCDet` (xuất format `.pkl` + export kết quả dự đoán `E0`/`E5` ra file `.json` cho Web 3D).*

```text
Tôi đang xây dựng MVP sinh dữ liệu LiDAR 3D (chèn vật thể giao thông Việt Nam + mô phỏng mưa nhiệt đới & đường ướt) cho bài toán xe tự lái VinFast trong 3 tuần.
Tôi đã có module `physics_engine.py` (tách mặt đất, chèn xe máy/người đi bộ với Range Image Z-buffer occlusion, mô phỏng mưa Beer-Lambert + LISA backscatter + wet road).

Hãy viết giúp tôi 1 script Python gọn nhẹ chạy trên Google Colab Pro để:
1. Đọc danh sách file `.pkl` infos của nuScenes trong OpenPCDet.
2. Áp dụng `physics_engine.py` lên tập train trời quang để tạo tập `E3` (chỉ mưa) và `E5` (chèn xe máy/người đi bộ + mưa), cập nhật chuẩn lại `gt_boxes` và `gt_names` trong file `.pkl`.
3. Viết thêm hàm `export_predictions_to_web_json(pred_dicts_e0, pred_dicts_e5, lidar_pts, gt_boxes)` xuất đúng schema JSON gồm `gt_boxes`, `pred_e0`, `pred_e5` (mỗi box gồm `id, class, cx, cy, cz, dx, dy, dz, yaw, score`) để nạp thẳng vào Web 3D Three.js của tôi.

Ưu tiên code sạch, có comment rõ ràng, chạy ổn định bằng NumPy/PyTorch không cần biên dịch C++ phức tạp.
```

---

## Claude Pro #2 — Lead 3D Web UI/UX Polisher
*Dùng ở Tuần 2 khi bạn muốn nâng cấp giao diện Web 3D MVP thêm hiệu ứng "wow" cho sân khấu thuyết trình.*

```text
Tôi đã có Web 3D LiDAR MVP viết bằng React + TypeScript + Three.js + Tailwind CSS (đang load file `.bin` point cloud 60fps với các chế độ màu Physics/Intensity/Height và so sánh 3D Bounding Box của E0 vs E5).

Hãy giúp tôi nâng cấp 2 tính năng "ăn tiền" cho màn hình thuyết trình trước VinFast:
1. Thêm chế độ **Split-Screen Slider** (hoặc Side-by-Side 2 viewport đồng bộ camera OrbitControls): bên trái hiển thị kết quả `E0 (Clear Baseline)` với nhãn đỏ nổi bật các xe máy bị bỏ sót trong mưa; bên phải hiển thị `E5 (VinFast Synthetic)` bắt chuẩn từng box 3D kèm confidence score floating label.
2. Thêm hiệu ứng hạt mưa rơi nhẹ 3D trong không gian (subtle ambient rain streaks) tỷ lệ thuận với thanh trượt `rain_rate_mm_h` để người xem không chuyên kỹ thuật cảm nhận ngay độ khắc nghiệt của cơn mưa nhiệt đới Việt Nam.

Giữ code tối ưu 60fps, không thêm thư viện nặng.
```

---

## Claude Pro #3 — Pitch Deck, Storytelling & Q&A Strategist
*Dùng để đánh bóng câu chuyện bán sản phẩm, viết lời thoại thuyết trình và luyện phản biện.*

```text
Team tôi đang thuyết trình dự án MVP: "Hệ thống Sinh dữ liệu LiDAR 3D & Tự động Gán nhãn cho Xe Tự Lái VinFast tại Việt Nam" (tập trung vào mưa nhiệt đới, đường ướt/ngập, đêm tối và giao thông đông xe máy).
Định hướng của team: Bán câu chuyện thực tiễn + chứng minh bằng Demo Web 3D chạy mượt + chỉ số ROI tiết kiệm giờ gán nhãn + lộ trình phát triển tiếp (triển vọng thương mại), không sa đà lý thuyết hàn lâm.

Hãy viết giúp tôi:
1. Dàn ý chi tiết 12 slide Pitch Deck (mỗi slide ghi rõ: Tiêu đề gây chú ý, 3 gạch đầu dòng ngắn gọn, Hình ảnh/Demo nên đặt vào, và Lời thoại 30–45 giây).
2. Bộ 15 câu hỏi phản biện sắc bén nhất mà kỹ sư ADAS của VinFast hoặc ban giám khảo sẽ hỏi (đặc biệt về: LiDAR ban đêm có bị mù không? Khoảng cách sim-to-real? Tại sao dùng mô phỏng vật lý thay vì Generative AI? Cách mở rộng lên cảm biến thật của VinFast?) kèm câu trả lời ngắn gọn, tự tin, đánh thẳng vào triển vọng sản phẩm.
```
