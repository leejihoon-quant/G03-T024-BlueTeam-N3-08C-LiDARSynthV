# Tài liệu đặc tả và thiết kế

## 1. Bài toán

Xe tự lái nhận ra người và xe nhờ mô hình học từ dữ liệu. Ở Việt Nam, những lúc nguy hiểm nhất lại có rất ít dữ liệu. Đó là mưa lớn (tới 55 mm/h), đường ngập, nước bắn, ban đêm và xe máy dày đặc.

Thu thập dữ liệu thật trong các tình huống này tốn kém vì hai lý do:

- Phải chờ đúng thời tiết.
- Phải vẽ tay hộp 3D cho từng vật thể, trung bình khoảng 114 giây cho một hộp.

**Mục tiêu:** từ bản quét LiDAR thật lúc trời khô ráo, tạo ra dữ liệu mưa giống thật, có sẵn nhãn 3D, và chứng minh được rằng dữ liệu đó giúp mô hình nhận diện tốt hơn trong **mưa thật**.

## 2. Người dùng

| Người dùng | Cần gì |
|---|---|
| Kỹ sư dữ liệu của hãng xe | Tạo nhanh dữ liệu cho tình huống hiếm, xuất đúng định dạng huấn luyện |
| Người gán nhãn | Gán nhãn 3D nhanh hơn, có gợi ý tự động, có cảnh báo lỗi |
| Nhà nghiên cứu | Thí nghiệm có thể lặp lại, số liệu có khoảng tin cậy |
| Nhà đầu tư, ban giám khảo | Hiểu dự án nhanh qua trang giới thiệu và phim |

## 3. Yêu cầu chức năng

| Mã | Yêu cầu | Nơi thực hiện |
|---|---|---|
| F1 | Mở bản quét LiDAR (`.bin`, `.pcd`, nuScenes) và xem dạng 3D | Studio |
| F2 | Mô phỏng mưa 0 đến 60 mm/h, sương mù, đường ướt, nước bắn sau bánh xe | Studio, `python_pipeline` |
| F3 | Chèn vật thể thật (xe máy, người đi bộ, ô tô…) lấy từ kho 2.002 vật thể cắt từ bản quét nuScenes thật | Studio, Object Bank API |
| F4 | Che khuất đúng vật lý: vật ở trước che điểm ở sau, theo từng tia laser | Studio, `physics_engine.py` |
| F5 | Mỗi vật chèn có sẵn hộp 3D; gán nhãn tự động cho phần còn lại | Studio |
| F6 | Theo dõi vật thể qua nhiều khung hình (khung chính và nội suy) | Studio |
| F7 | Cảnh báo xung đột: vật đè nhau, lơ lửng, lún đất, sai hướng | Studio |
| F8 | Sao chép vật thể kèm điểm sang khung hình khác | Studio, Object Bank API |
| F9 | Xuất dữ liệu: OpenPCDet, KITTI, CVAT (KITTI Raw, Datumaro 3D, Sly Point Cloud) | Studio |
| F10 | Đăng ký, đăng nhập bằng email hoặc Google; lưu cảnh của từng người | Máy chủ API |
| F11 | Trang giới thiệu song ngữ Việt và Anh, có kết quả thực nghiệm | Trang giới thiệu |
| F12 | Phim giới thiệu dự án | `/video` |

## 4. Yêu cầu phi chức năng

| Yêu cầu | Mức đạt |
|---|---|
| Tốc độ | Kéo thanh trượt mưa thì cảnh cập nhật ngay trên trình duyệt, không cần gửi lên máy chủ |
| Giống thật | Mưa mô phỏng phải gần mưa thật hơn nhiễu ngẫu nhiên, đo bằng độ lệch Jensen-Shannon |
| Lặp lại được | Cùng tham số và `seed` thì ra cùng kết quả; mỗi thí nghiệm chạy 3 lần |
| Trung thực số liệu | Kết quả mưa thật và kết quả mưa mô phỏng luôn ghi rõ, không vẽ chung một trục |
| Bảo mật | Mật khẩu được băm bằng PBKDF2 (100.000 vòng); bí mật (khóa OAuth, khóa gửi email) không nằm trong mã nguồn |
| Truy cập | Hỗ trợ bàn phím, có chữ thay thế cho hình ảnh, tôn trọng chế độ giảm chuyển động |

## 5. Thiết kế mô phỏng vật lý

Áp dụng lần lượt trên mỗi khung hình:

1. **Tách mặt đường.** Chia mặt phẳng thành ô 2 m, lấy độ cao thấp nhất mỗi ô làm mặt đất.
2. **Chèn vật thể.**
   - Đặt vật sao cho đáy chạm mặt đường.
   - Kiểm tra va chạm nhìn từ trên xuống.
   - Lấy mẫu lại điểm theo đúng 32 tia laser ở khoảng cách mới: càng xa thì điểm càng thưa.
3. **Che khuất (Z-buffer).** Với mỗi tia laser, chỉ giữ điểm gần nhất. Vật chèn che cảnh phía sau, và cảnh cũng che vật chèn.
4. **Mưa.**
   - Suy hao Beer-Lambert: cường độ nhân `exp(-2·α·R)`, với `α = alpha_scale · 0,0085 · R_mưa^0,63`.
   - Điểm có tín hiệu dưới ngưỡng nhiễu thì mất.
   - Gần cảm biến có thêm điểm nhiễu do hạt mưa dội tia ngược (tán xạ ngược), trong khoảng 1,2 đến 24 m.
   - Mặt đường ướt phản xạ gương: điểm trên đường yếu đi và mất nhiều hơn ở xa.
   - Xe chạy trên đường ướt sinh vệt nước bắn sau bánh.
5. **Hiệu chỉnh.** `alpha_scale` và `backscatter_scale` được dò trên dữ liệu mưa thật ở Singapore sao cho độ lệch Jensen-Shannon nhỏ nhất. Kết quả: 0,0100, so với 0,0442 của nhiễu ngẫu nhiên.

## 6. Thiết kế dữ liệu

**Điểm:** mảng `N × 4` kiểu float32 `[x, y, z, cường độ]`. Cường độ nằm trong khoảng 0 đến 1. Trục x hướng về trước, y sang trái, z lên trên.

**Hộp 3D:** `{id, class, cx, cy, cz, dx, dy, dz, yaw}`. Có thể có thêm các trường sau:

- `track_id`, `keyframe`: dùng khi theo dõi vật thể.
- `occluded`, `outside`: giống CVAT.
- `bank_id`, `mirror`, `speed`: dùng cho vật chèn.

**Cơ sở dữ liệu D1:**

| Bảng | Lưu gì |
|---|---|
| `users`, `sessions` | Tài khoản và phiên đăng nhập |
| `pending_registrations` | Đăng ký đang chờ xác nhận email |
| `point_cloud_files`, `export_files` | Chỉ mục file của từng người (file thật nằm trong R2) |
| `object_bank` | Vật thể thật: loại, khoảng cách quét, góc nhìn, số điểm, đường dẫn file |
| `object_bank_tracks`, `object_bank_track_samples` | Vật thể chuyển động qua nhiều khung hình |

## 7. Thiết kế API

| Đường dẫn | Việc |
|---|---|
| `/api/auth/*` | Đăng ký, xác nhận email, đăng nhập, đăng xuất, đăng nhập Google |
| `/api/point-clouds` | Tải lên, liệt kê, tải về point cloud của người dùng |
| `/api/object-bank`, `/api/object-bank/catalog` | Tìm vật thể theo loại, khoảng cách, góc nhìn; lưu vật thể mới |
| `/api/object-bank-tracks` | Vật thể chuyển động |
| `/api/admin/object-bank*` | Nhập kho số lượng lớn và đối chiếu kho (cần khóa dịch vụ) |

## 8. Thiết kế giao diện

- **Trang giới thiệu.**
  - Nền tối, một màu nhấn xanh ngọc.
  - Hình là point cloud thật, không dùng hình minh họa máy tính tạo.
  - Kể theo thứ tự: vấn đề, giải pháp, vật lý, kết quả, lời kêu gọi dùng thử.
  - Nút chuyển Việt và Anh; lựa chọn được ghi nhớ.
- **Studio.**
  - Bố cục ba cột kiểu công cụ chuyên nghiệp: cột trái là dữ liệu và thời tiết, giữa là khung nhìn 3D, phải là danh sách vật thể và thuộc tính.
  - Thanh thời gian ở dưới để theo dõi vật thể.
  - Có giao diện sáng và tối, có phím tắt giống CVAT.
- **Phim:** trình phát toàn màn hình, có nút quay lại trang chủ và nút mở Studio.

## 9. Thiết kế thí nghiệm

Mọi thí nghiệm dùng cùng mô hình, cùng số khung hình và cùng số vòng huấn luyện. Chỉ khác dữ liệu huấn luyện.

| Mã | Dữ liệu huấn luyện |
|---|---|
| E0 | Chỉ trời khô ráo, không tăng cường dữ liệu |
| E1 | Tăng cường dữ liệu 3D thông thường |
| E2 | Thêm nhiễu ngẫu nhiên (không theo vật lý) |
| E3 | Chỉ mô phỏng vật lý mưa |
| E5_v2 | Synthetic đầy đủ: vật thể thật, che khuất và mưa |
| E7 | Dữ liệu mưa và ban đêm từ Studio v2, đo trên 446 khung hình mưa thật, 3 lần chạy, bootstrap theo cảnh |
| E8, E9 | Công thức huấn luyện cải tiến; E9 thử trộn mưa nhẹ từ Studio với khung hình thật |

**Nguyên tắc:** không dùng khung hình mưa thật nào để huấn luyện. Mưa thật chỉ dùng để kiểm tra.
