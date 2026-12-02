# Bộ Tin Nhắn Giao Việc Đóng Gói Sẵn Cho 4 Thành Viên Vệ Tinh

> **Cách dùng:** Copy từng khối bên dưới gửi thẳng vào Zalo/Messenger cho từng bạn. Mọi đầu việc đều **độc lập 100%**, các bạn chỉ cần dùng AI (ChatGPT/Gemini/Claude) làm theo hướng dẫn và nộp đúng 1 sản phẩm đầu ra, **không cần đụng vào code trục lõi của bạn**.

---

## Gửi Thành viên 2 — Bằng chứng Gán nhãn Thủ công & Bảng ROI (Deadline: Ngày 9)

```text
[NHIỆM VỤ CỦA BẠN — ĐỘC LẬP, KHÔNG CẦN CODE]
Mục tiêu: Tạo bằng chứng sống cho bài thuyết trình thấy việc vẽ tay box 3D trên LiDAR cực kỳ tốn thời gian, từ đó làm nổi bật giá trị công cụ tự động của nhóm.

Các bước làm (tổng cộng ~1 buổi chiều):
1. Tải công cụ gán nhãn 3D mã nguồn mở `LabelCloud` (pip install labelCloud) hoặc `SUSTechPOINTS`.
2. Nhận 5 file point cloud mẫu từ mình (mình gửi vào Ngày 4).
3. Quay màn hình (dùng OBS hoặc công cụ quay có sẵn của Windows Win+G) quá trình bạn tự tay vẽ khung 3D (Bounding Box) cho các ô tô, xe máy, người đi bộ trên 5 frame đó, đồng thời bấm giờ từng frame.
4. Nhờ AI tính toán & lập 1 file Google Sheet gồm:
   - Thời gian trung bình vẽ tay 1 box của team mình (so với mốc chuẩn paper là 114 giây/box).
   - Ước tính giờ công & chi phí tiết kiệm khi áp dụng cho quy mô 100.000 box của VinFast.

Đầu ra cần nộp:
1. 1 video tua nhanh (4x, dài ~20-30 giây) cảnh ngồi vẽ tay box 3D (để ghép vào Video Pitch).
2. 1 file Google Sheet tổng hợp số liệu bấm giờ & ROI.
```

---

## Gửi Thành viên 3 — Storytelling & Thiết kế Slide Pitch Deck (Deadline: Bản nháp Ngày 10, Chốt Ngày 17)

```text
[NHIỆM VỤ CỦA BẠN — ĐỘC LẬP, CHUYÊN KỂ CHUYỆN & SLIDE]
Mục tiêu: Thiết kế bộ Slide Pitch Deck 12-14 trang (Canva / Figma / Google Slides, tông màu tối Dark-mode hiện đại giống Tesla/VinFast) để "bán câu chuyện" ứng dụng cho xe tự lái VinFast tại Việt Nam.

Dàn ý 5 hồi bắt buộc:
- Hồi 1 (Nỗi đau VN): Mưa nhiệt đới lớn, đường ngập, đêm tối (camera bị lóa đèn pha → sống còn dựa vào LiDAR) + giao thông đông xe máy. Thu thập & vẽ tay nhãn 3D cực đắt.
- Hồi 2 (Giải pháp): Pipeline sinh dữ liệu vật lý — từ 1 cảnh trời quang → chèn xe máy/người đi bộ chuẩn che khuất → áp mưa nhiệt đới → tự động sinh 100% nhãn 3D.
- Hồi 3 (Demo Live): Trang dẫn vào phần Demo trực tiếp Website 3D (chừa sẵn ảnh chụp màn hình mình gửi ở Ngày 14).
- Hồi 4 (Bằng chứng & ROI): Biểu đồ tăng độ chính xác (AP) trên mưa thật + bảng tiết kiệm hàng nghìn giờ gán nhãn (lấy từ TV 2).
- Hồi 5 (Triển vọng VinFast): Lộ trình nâng cấp thương mại (Hiệu chỉnh theo cảm biến VinFast → Kết hợp Generative AI → Vòng lặp tự học Closed-loop).

Đầu ra cần nộp: Link Slide Pitch Deck hoàn chỉnh (sạch, ít chữ, nhiều hình ảnh & số liệu nổi bật).
```

---

## Gửi Thành viên 4 — Dựng Video Minh Họa 75 Giây (Deadline: Ngày 18)

```text
[NHIỆM VỤ CỦA BẠN — VIDEO PRODUCER]
Mục tiêu: Dựng 1 video minh họa ấn tượng dài 60–75 giây (1080p, 60fps, nhạc nền công nghệ dồn dập) bằng CapCut Pro / DaVinci Resolve.

Kịch bản khung:
- 00–15s (Hook): Dùng AI tạo ảnh/video (hoặc clip thực tế đường phố VN mưa đêm tầm tã) + phụ đề nêu nỗi đau: "Mưa đêm Việt Nam: Camera mờ nhòe, xe máy chen làn, dữ liệu LiDAR thiếu trầm trọng". Ghép nhanh 5 giây clip vẽ tay box 3D khổ sở (từ TV 2).
- 15–45s (Giải pháp): Ghép các đoạn quay màn hình Web 3D mượt mà (mình gửi ở Ngày 16): kéo thanh mưa 0 → 55 mm/h, bấm nút chèn xe máy VN, bảng nhãn 3D tự động nhảy ra tức thì.
- 45–65s (Bằng chứng): Hiệu ứng chia đôi màn hình (Before/After): Model cũ bỏ sót xe máy (box đỏ) vs Model mới bắt chuẩn (box xanh) + nhảy số liệu tiết kiệm >80% giờ gán nhãn.
- 65–75s (Outro): Logo dự án + thông điệp đồng hành cùng hệ sinh thái xe tự lái thông minh VinFast tại Việt Nam.

Đầu ra cần nộp: 1 file Video MP4 (1080p 60fps) có phụ đề rõ nét.
```

---

## Gửi Thành viên 5 — QA Web 3D, Lời thoại & Luyện Phản biện Q&A (Deadline: Ngày 18)

```text
[NHIỆM VỤ CỦA BẠN — QA & CHIẾN LƯỢC Q&A]
Mục tiêu: Đảm bảo buổi thuyết trình không bị bất ngờ trước câu hỏi khó và Web 3D không có lỗi ngớ ngẩn khi demo.

Các việc cần làm:
1. (Tuần 1-2): Dùng AI soạn bộ 15-20 câu hỏi phản biện khó nhất mà ban giám khảo / kỹ sư VinFast sẽ hỏi (VD: "LiDAR có bị ảnh hưởng bởi bóng tối không?", "Tại sao không dùng dữ liệu tuyết?", "Dữ liệu giả lập có giống thật không?", "Hướng phát triển tiếp theo là gì?") kèm câu trả lời ngắn gọn <45 giây/câu.
2. (Ngày 15): Mở link Web 3D MVP mình gửi, bấm thử tất cả các nút trên cả Chrome và Edge, ghi lại mọi lỗi chữ/lỗi hiển thị để mình sửa ngay.
3. (Ngày 17-18): Viết lời thoại thuyết trình (Speaker Notes) khớp từng slide của TV 3 sao cho tổng thời gian trình bày gọn trong 6-7 phút + đóng vai ban giám khảo hỏi khó cho cả team tập dượt ở Ngày 19-20.

Đầu ra cần nộp: 1 file Google Docs gồm (1) Speaker Notes, (2) Bộ 20 câu Q&A, (3) Checklist bug UI Web 3D.
```
