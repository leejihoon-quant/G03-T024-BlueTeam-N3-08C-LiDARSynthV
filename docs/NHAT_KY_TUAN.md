# Nhật ký tuần

Ghi lại công việc của nhóm theo từng tuần. Nguồn: lịch sử commit trên GitHub và các bản ghi làm việc của nhóm.

**Thành viên và tài khoản GitHub**

| Thành viên | Vai trò | Tài khoản GitHub |
|---|---|---|
| Hoan Thien | Trưởng nhóm nghiên cứu | `leejihoon-quant` |
| Minh Hieu | Máy chủ và hạ tầng cloud | `Hieudevnekkk`, `Nguyen Minh Hieu` |
| Quang Chung | Thuật toán | `Dương Quang Chung` |
| Thanh Duc, Tien Dung | Dữ liệu và huấn luyện | `viduc2811` và làm việc trên Colab |

---

## Tuần 1 (02/12 đến 08/12/2026): dựng nền tảng và chạy thí nghiệm đầu tiên

**Mục tiêu:** có lõi mô phỏng vật lý, có dữ liệu, có thí nghiệm chứng minh, có bản web đầu tiên.

**Đã làm**

- **02/12: Khởi tạo dự án.** Viết lõi vật lý `physics_engine.py`, gồm tách mặt đường, chèn vật thể, che khuất Z-buffer, mưa Beer-Lambert, đường ướt và nước bắn. Dựng bản web 3D đầu tiên.
- **02/12: Dữ liệu.** Tải LiDAR nuScenes. Tạo kho 1.500 vật thể thật (500 xe máy, 500 người đi bộ, 500 ô tô) để chèn vào cảnh.
- **02/12: Hiệu chỉnh mưa.** Dò tham số trên mưa thật ở Singapore. Kết quả: mưa mô phỏng gần mưa thật hơn nhiễu ngẫu nhiên 77%.
- **02/12: Huấn luyện song song.** Viết bộ điều phối để 3 tài khoản Google Colab chạy cùng lúc. Chạy xong các thí nghiệm E0 đến E6, có thí nghiệm chạy nhiều `seed`.
- **02/12: Đánh giá mưa thật.** Kiểm tra trên 38 cảnh mưa thật (16 cảnh ở Singapore). E5_v2 đạt AP xe máy gấp 9,2 lần E0.
- **02/12 và 03/12: Bản web đầu tiên.** Làm trang giới thiệu, Studio dạng so sánh E0 và E5_v2, và phim 60 giây.
- **03/12: Studio.** Chế độ Synth & Draw: bấm để đặt vật, kéo để vẽ hộp, tải lên và xuất file `.bin`. Thêm tiếng Việt, gán nhãn 3D, gán nhãn tự động.
- **04/12 và 05/12: Máy chủ.** Dựng cơ sở dữ liệu D1, đăng ký và đăng nhập, logo mới.
- **05/12: Xuất dữ liệu.** Thêm xuất CVAT (KITTI Raw, Datumaro 3D, Sly Point Cloud), xuất nhãn cho mọi khung hình, chèn vật thật từ kho nuScenes.
- **06/12: Object Bank.** Làm API kho vật thể, tự lưu khi tải file lên, sửa lỗi đăng ký, tạo kho vật thể chuyển động (Object Bank Track), gán nhãn cho mọi khung hình.
- **08/12: Hoàn thiện giao diện.** Màn hình chờ khi tải, logo hộp 3D, gộp video và logo vào nhánh chính.

**Khó khăn và cách xử lý**

| Khó khăn | Cách xử lý |
|---|---|
| Huấn luyện ra NaN khi dùng float16 | Tính hàm mất mát bằng float32, giới hạn gradient, xóa số liệu lỗi rồi chạy lại |
| Đọc dữ liệu từ Google Drive quá chậm | Đóng gói dữ liệu thành một file, chép sang ổ SSD của máy Colab; mỗi vòng huấn luyện nhanh hơn khoảng 80 lần |
| Thư viện nuScenes gây lỗi phiên bản numpy | Tự viết bộ đọc nuScenes chỉ dùng `json` và `numpy` |

---

## Tuần 2 (09/12 đến 13/12/2026): nâng cấp Studio, chứng minh trên mưa thật, hoàn thiện sản phẩm

**Mục tiêu:** Studio đủ mạnh để tạo dữ liệu thật sự; chứng minh lợi ích bằng số liệu có khoảng tin cậy; hoàn thiện trang giới thiệu, phim, slide và tài liệu nộp bài.

**Đã làm**

- **10/12: Studio.**
  - Che khuất vật lý hai chiều: vật chèn che cảnh, và cảnh cũng che vật chèn.
  - Sao chép và dán hộp 3D kèm điểm sang khung hình khác.
  - Danh sách vật thể kiểu CVAT.
  - Cảnh báo xung đột khi chèn.
- **11/12: Huấn luyện.**
  - Chuyển bộ mô phỏng của Studio sang Python (`studio_sim.py`) để sinh dữ liệu huấn luyện giống hệt Studio.
  - Thí nghiệm E7: **+2,6 mAP trong mưa thật** (KTC 95% từ +1,5 đến +4,1) và **+2,8 mAP ban đêm**, mỗi cấu hình chạy 3 lần.
  - Thí nghiệm E8: công thức huấn luyện cải tiến (lấy mẫu vật thể thật, EMA, lật ảnh khi kiểm tra).
  - Thí nghiệm E9: trộn mưa nhẹ từ Studio với khung hình thật.
  - Sửa lỗi máy Colab hết bộ nhớ.
- **11/12: Studio (Quang Chung).** Chọn vật dễ hơn, bảng thuộc tính thu gọn được, viền cho vật bị che, giao diện sáng, thanh bên gọn, giữ màu điểm gốc.
- **11/12 đến 13/12: Trang giới thiệu mới.**
  - Thiết kế lại toàn bộ: nền tối, hình point cloud thật, kể chuyện từ vấn đề đến kết quả.
  - Song ngữ Việt và Anh; bản tiếng Việt được viết lại cho tự nhiên.
  - Slogan tiếng Việt: "Kiến tạo hệ thống dữ liệu trọn vẹn".
- **11/12 đến 13/12: Phim giới thiệu.** Làm qua 3 phiên bản (v3.1, v3.2, v3.3); bản cuối dài 78 giây. Quay video trình diễn Studio 146 giây bằng kịch bản tự động, có nhạc nền.
- **12/12 và 13/12: Slide thuyết trình.** 19 slide, phong cách tối giản, dùng bố cục SmartArt cho quy trình, chi phí, thị trường, mô hình kinh doanh và lộ trình, có hình minh họa thật.
- **13/12: Bản cuối.**
  - Gộp trang giới thiệu, Studio và phim vào một ứng dụng trên nhánh `main`.
  - Sửa lỗi logo Studio dẫn về trang cũ.
  - Thêm 13 kiểm thử đơn vị cho lõi vật lý.
  - Viết README, sơ đồ kiến trúc, đặc tả và thiết kế, kiểm thử, nhật ký tuần.

**Khó khăn và cách xử lý**

| Khó khăn | Cách xử lý |
|---|---|
| Kết quả cũ chỉ đo trên mưa mô phỏng, chưa đủ thuyết phục | Đo trên 446 khung hình mưa thật, chạy 3 lần, tính khoảng tin cậy bằng bootstrap theo cảnh |
| Dễ nhầm hai loại kết quả (mưa thật và mưa mô phỏng) | Quy ước không bao giờ vẽ hai loại trên cùng một trục; luôn ghi rõ bộ kiểm tra |
| Trang giới thiệu và Studio nằm ở hai ứng dụng khác nhau, gây lỗi điều hướng | Gộp vào một ứng dụng duy nhất |
| Xuất CVAT thiếu điểm của vật chèn | Tải vật chèn từ kho trước khi đóng gói |

---

## Kế hoạch tiếp theo

- Demo Day Online: 14 đến 16/12/2026.
- Mở rộng kho vật thể cho các loại hiếm (xe đạp, xe tải): Object Bank v2.
- Kiểm tra mô hình trên mưa thật từ cảm biến khác.
- Tách gói JavaScript để trang giới thiệu tải nhanh hơn.
