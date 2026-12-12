# Tài liệu kiểm thử

Kiểm thử ở 4 mức:

| Mức | Kiểm cái gì | Công cụ |
|---|---|---|
| 1. Kiểm thử đơn vị | Lõi mô phỏng vật lý viết bằng Python | `pytest` |
| 2. Kiểm tra bản dựng | Mã TypeScript đúng kiểu, đóng gói chạy được | `tsc`, `vite build` |
| 3. Kiểm thử đầu cuối | Người dùng đi qua các trang và tính năng chính | Trình duyệt, kịch bản Playwright |
| 4. Kiểm định mô hình | Dữ liệu Synthetic có giúp mô hình nhận diện tốt hơn trong mưa thật không | Notebook Colab, bootstrap |

Lần chạy gần nhất: **13/12/2026**, trên nhánh `main`.

---

## 1. Kiểm thử đơn vị lõi vật lý

**Cách chạy** (từ thư mục gốc):

```bash
pip install numpy pytest
python -m pytest tests -q
```

**Dữ liệu dùng để kiểm:** một cảnh nhân tạo nhỏ, gồm mặt đường phẳng rộng 120 m và một bức tường cách cảm biến 30 m. Không cần tải dữ liệu.

| # | Ca kiểm thử | Điều phải đúng | Kết quả |
|---|---|---|---|
| U1 | Tách mặt đường | Trên 95% điểm mặt đường được nhận là mặt đất; điểm tường cao hơn 0,5 m thì không | Đạt |
| U2 | Trời khô ráo | Không mưa, đường khô thì dữ liệu ra giống hệt dữ liệu vào | Đạt |
| U3 | Lặp lại được | Cùng tham số và `seed` thì ra cùng một kết quả | Đạt |
| U4 | Mưa càng lớn, càng mất điểm | Số điểm thật còn lại giảm dần ở 5, 35 và 55 mm/h | Đạt |
| U5 | Tán xạ ngược nằm gần cảm biến | Mưa 55 mm/h có thêm điểm nhiễu, và tất cả nằm trong khoảng 1,2 đến 24 m | Đạt |
| U6 | Cường độ hợp lệ | Cường độ luôn nằm trong khoảng 0 đến 1, kể cả mưa to và đường ngập | Đạt |
| U7 | Nước bắn đúng chỗ | Ô tô trên đường ướt thì có nước bắn; đường khô thì không; người đi bộ thì không | Đạt |
| U8 | Chèn vật thể | Vật chèn có hộp 3D và có điểm nhìn thấy được | Đạt |
| U9 | Che khuất | Vùng tường nằm sau xe máy chèn vào mất hơn một nửa số điểm | Đạt |
| U10 đến U13 | Định dạng đầu ra | Ở 0, 15, 35, 55 mm/h, đầu ra luôn là mảng `N × 4` kiểu float32, đủ nhãn cho mọi điểm | Đạt |

**Kết quả:** `13 passed in 0.68s`.

---

## 2. Kiểm tra bản dựng

```bash
cd web_3d_mvp
npm install
npm run build
```

`npm run build` chạy lần lượt ba bước:

1. Kiểm tra kiểu cho ứng dụng web (`tsc`).
2. Kiểm tra kiểu cho máy chủ API (`tsc -p worker`).
3. Đóng gói (`vite build`).

| Bước | Kết quả |
|---|---|
| Kiểm tra kiểu ứng dụng web | Không lỗi |
| Kiểm tra kiểu máy chủ API | Không lỗi |
| Đóng gói | Thành công trong 11 giây |

Đóng gói có một cảnh báo về dung lượng: gói JavaScript lớn hơn 500 kB, vì Three.js và Studio nằm chung một gói. Cảnh báo này không làm hỏng chức năng. Việc tách gói để trang tải nhanh hơn được ghi ở mục Việc còn lại.

---

## 3. Kiểm thử đầu cuối

### 3.1. Điều hướng và trang giới thiệu

Kiểm trên bản chạy thử, sau khi đã gộp trang giới thiệu, Studio và phim vào một ứng dụng.

| # | Thao tác | Mong đợi | Kết quả |
|---|---|---|---|
| E1 | Mở `/` | Trang giới thiệu hiện đầy đủ, tiêu đề tab đúng | Đạt |
| E2 | Xem bảng điều khiển trình duyệt (console) | Không có lỗi | Đạt |
| E3 | Bấm "Launch Studio" | Chuyển sang `/studio`, Studio tải được cảnh và danh sách vật thể | Đạt |
| E4 | Trong Studio, bấm logo Synthetic | Quay về trang giới thiệu mới (lỗi trước đây: quay về trang cũ) | Đạt |
| E5 | Mở `/video` | Phim tải được, dài 78 giây | Đạt |
| E6 | Bấm "English" / "Tiếng Việt" | Toàn bộ nội dung đổi ngôn ngữ, tiêu đề tab đổi theo | Đạt |
| E7 | Tải lại trang sau khi chọn tiếng Việt | Trang vẫn giữ tiếng Việt | Đạt |
| E8 | Chưa đăng nhập mà mở `/studio` | Chuyển sang `/login` | Đạt (theo mã điều hướng trong `App.tsx`) |

### 3.2. Tính năng Studio

Các tính năng dưới đây được chạy bằng kịch bản tự động Playwright (`film/rec/demo_segments.py`, không nằm trong kho mã). Kịch bản thao tác trên Studio như người dùng thật, và cũng là nguồn của video trình diễn `studio-showcase.mp4`.

| # | Tính năng | Thao tác | Điều kiểm | Kết quả |
|---|---|---|---|---|
| S1 | Mở dữ liệu | Mở 21 khung hình nuScenes | Point cloud hiện, tô màu theo độ cao | Đạt |
| S2 | Thời tiết | Lần lượt chọn Drizzle, Monsoon, Storm | Số điểm giảm dần; có điểm nhiễu gần cảm biến | Đạt |
| S3 | Chèn vật thể | Nhập khoảng cách và hướng, nháy đúp; bấm B để đổi vật khác | Vật nằm đúng tia laser; điểm phía sau bị che | Đạt |
| S4 | Danh sách vật thể kiểu CVAT | Sửa kích thước, vị trí, hướng | Cả 4 khung nhìn (3D, trên, cạnh, trước) cập nhật cùng lúc | Đạt |
| S5 | Sao chép kèm điểm | Ctrl+C ở khung 1, Ctrl+V ở khung khác | Vật mang theo điểm thật; chỗ chồng lấn bị đánh dấu | Đạt |
| S6 | Theo dõi vật thể | Tạo track, đặt khung chính | Hộp bám theo vật qua các khung hình | Đạt |
| S7 | Gán nhãn tự động | Bấm Auto-label ở ngưỡng chặt nhất | Hộp đề xuất được đánh dấu "cần duyệt" | Đạt |
| S8 | Xuất dữ liệu | Xuất OpenPCDet, KITTI 3D, JSON, CVAT | File tải về đúng định dạng, có cả mưa | Đạt |

### 3.3. Máy chủ API

Kho mã có sẵn kịch bản `npm run object-bank:smoke`. Kịch bản này kiểm tra API Object Bank: liệt kê, tìm theo loại và khoảng cách, tải file điểm. Kịch bản cần máy chủ API đang chạy (`npm run dev`) và khóa dịch vụ trong `.dev.vars`.

---

## 4. Kiểm định mô hình

Đây là phép kiểm quan trọng nhất: dữ liệu Synthetic có thật sự có ích không.

**Nguyên tắc:**

- Không dùng khung hình mưa thật nào để huấn luyện.
- Mỗi cấu hình chạy 3 lần (3 `seed`).
- Khoảng tin cậy 95% tính bằng bootstrap theo cảnh: lấy mẫu lại theo cảnh, không theo khung hình, để không đếm trùng các khung liền nhau.

| Phép kiểm | Bộ kiểm tra | Kết quả | Kết luận |
|---|---|---|---|
| Mưa mô phỏng có giống mưa thật | Phân bố điểm của mưa thật ở Singapore | Độ lệch JS 0,0100 (nhiễu ngẫu nhiên: 0,0442) | Đạt: gần hơn 77% |
| E7 so với E1, mưa thật | 446 khung hình mưa thật | +2,6 mAP, KTC 95% từ +1,5 đến +4,1 | Đạt: khoảng tin cậy không chứa 0 |
| E7 so với E1, ban đêm | Khung hình ban đêm | +2,8 mAP, KTC 95% từ +0,4 đến +5,2 | Đạt: khoảng tin cậy không chứa 0 |
| Giữ hiệu năng lúc trời đẹp | Khung hình trời khô ráo | E5_v2 kém E1 0,27 mAP | Chấp nhận được |
| Mô hình hoàn chỉnh | 3.000 khung hình mưa mô phỏng (30 mm/h) chưa dùng khi huấn luyện | 49,4 mAP | Chỉ là kết quả trên mưa mô phỏng |

Báo cáo gốc dạng JSON nằm trong `web_3d_mvp/public/real_demo_assets/reports/`.

---

## 5. Lỗi đã tìm thấy và đã sửa

| Lỗi | Cách phát hiện | Cách sửa |
|---|---|---|
| Bấm logo trong Studio thì về trang giới thiệu cũ | Người dùng báo | Gộp trang giới thiệu mới vào cùng ứng dụng với Studio; logo quay về `/` |
| Xuất CVAT thiếu điểm của vật chèn, nên nhãn bị rỗng | Mở lại file xuất trong CVAT | Tải vật chèn từ kho trước khi đóng gói; vật bị che hoàn toàn thì bỏ nhãn |
| Vật chèn vẫn hiện ở xa khi trời mưa, vượt tầm xa tối đa | Kiểm tra bằng mắt ở chế độ Fog | Cắt vật chèn theo tầm xa giống cảnh |
| Xe buýt, xe chở hàng bị coi là hình elip khi tính che khuất | Kiểm tra bằng mắt | Đổi sang hình hộp |
| Máy Colab hết bộ nhớ, khởi động lại liên tục | Nhật ký Colab | Mỗi bước chỉ nạp một bản metadata nuScenes |
| Huấn luyện ra NaN khi dùng float16 | Chỉ số huấn luyện | Tính hàm mất mát bằng float32 và giới hạn độ lớn gradient |

---

## 6. Việc còn lại

- Tách gói JavaScript để trang giới thiệu tải nhanh hơn: Studio chỉ tải khi mở `/studio`.
- Viết kiểm thử đơn vị cho phần mô phỏng TypeScript (`src/lib/weather.ts`, `lidarSim.ts`).
- Thêm khung hình mưa thật từ cảm biến khác để kiểm tra mô hình có dùng được trên cảm biến khác không.
