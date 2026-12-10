# LiDARSynthV Studio: các tính năng chính và cách chứng minh đóng góp cho việc train

## 1. Các tính năng đột phá nên trình diễn

Thứ tự dưới đây cũng là thứ tự nên demo: từ dữ liệu thô, đến dữ liệu khó, đến nhãn sạch.

| # | Tính năng | Vì sao khác biệt | Demo trong Studio |
|---|---|---|---|
| 1 | **Mô phỏng mưa và sương vật lý** | Mưa và sương làm yếu tín hiệu theo khoảng cách, đi cả chiều đi lẫn chiều về (Beer-Lambert). Mặt đường ướt phản xạ gương nên mất điểm ở xa. Giọt mưa sát cảm biến tạo điểm nhiễu (backscatter). Tầm xa tối đa bị cắt. Tất cả có preset Drizzle, Monsoon, Storm, Fog. | Bấm qua các preset, so số điểm trước và sau. |
| 2 | **Vệt nước bắn sau bánh xe** | Mỗi loại xe có cách bố trí bánh và vệt nước riêng, phụ thuộc tốc độ lấy từ track. Vệt nước được dò theo đúng tia laser, nên bị vật ở gần che. | Bật Storm, chọn một track đang chạy, xem vệt tím sau bánh. |
| 3 | **Chèn vật thật kèm cuboid** | Điểm là điểm LiDAR thật cắt từ nuScenes, không vẽ thêm. Khi chọn khoảng cách và hướng, kho tự chọn bản quét phù hợp. Vật được xoay quanh cảm biến và lấy mẫu lại theo đúng các vòng tia ở khoảng cách mới. | Chọn Insert, nhập khoảng cách và hướng, double-click. Bấm B để đổi ứng viên. |
| 4 | **Che khuất vật lý hai chiều** *(nhánh này)* | Z-buffer theo tia laser, nới thêm 1 ô góc ngang để bản quét thưa vẫn che được. Thêm kiểm tra **bóng khối đặc**: thân vật chèn che phần cảnh phía sau; vật thật đã gán nhãn hoặc vật chèn khác che điểm của vật chèn phía sau, kể cả ở chỗ bản quét có khe hở. | Chèn một xe máy sau một ô tô thật: phần bị che biến mất; tường sau xe chèn có "bóng". |
| 5 | **Vật chèn đi qua cùng thời tiết với cảnh** *(nhánh này)* | Vật chèn chịu cùng độ suy hao và cùng giới hạn tầm xa như cảnh, nên không "sáng" bất thường khi trời mưa. | Đặt Fog 120 m: vật chèn ở xa mất điểm giống cảnh. |
| 6 | **Copy và paste cuboid kèm điểm sang frame khác** *(nhánh này)* | Ctrl+C trên cuboid tự vẽ sẽ lưu cuboid và điểm vào Object Bank trên server. Ctrl+V ở frame bất kỳ dán lại cả hai, giữ độ cao so với mặt đất. Số điểm được nội suy theo khoảng cách mới: xa hơn thì thưa đi, rồi qua che khuất và thời tiết của frame đó. | Copy một xe ở frame 1, sang frame 10, Ctrl+V. |
| 7 | **Cảnh báo xung đột khi chèn hoặc dán** *(nhánh này)* | Không tự sửa ngầm mà gắn nhãn XUNG ĐỘT trên dòng object, di chuột vào để xem lý do: lệch hướng so với bản quét, đè lên cuboid khác hoặc xe ego, lơ lửng hay lún so với mặt đất, đặt gần hơn lúc quét (sẽ thưa điểm), trùng điểm cảnh. | Dán đè lên một xe khác và đọc cảnh báo. |
| 8 | **Track kiểu CVAT** | Keyframe, nội suy giữa các keyframe, giữ vị trí trong hệ toạ độ thế giới theo pose của xe ego, đặt khoảng frame, tính tốc độ (dùng cho vệt nước). Mỗi track chèn dùng một bản quét chung cho mọi frame. **Mới:** báo các frame mà track va chạm cuboid khác, bấm vào để nhảy tới. | Tạo track, kéo khoảng frame, xem dòng cảnh báo va chạm. |
| 9 | **Auto pre-label một cú bấm** | Gom cụm, fit hình chữ nhật, dùng kích thước chuẩn của class, có ngưỡng điểm tin cậy. Box đã sửa tay không bị chạy lại ghi đè. | Bấm Auto-label scene. |
| 10 | **Các tính năng CVAT cơ bản** | Phím tắt kiểu CVAT, undo và redo, khoá hoặc ẩn object, thuộc tính outside và occluded, ba hình chiếu Top, Side, Front, nhập GT, xuất KITTI Raw, Datumaro 3D, Sly Point Cloud, OpenPCDet. **Export CVAT nay có cả điểm của vật chèn.** | Xuất CVAT zip rồi mở lại trong CVAT. |

### Sửa lỗi trong nhánh này

- **Export CVAT bỏ sót điểm của vật chèn.** Trước đây `buildCloud` được gọi với `inserted: []`, nên file zip có nhãn nhưng không có điểm của vật chèn, tức là nhãn rỗng. Nay vật chèn được tải từ bank và đưa vào. Vật bị che hoàn toàn thì bỏ nhãn.
- **Điểm vật chèn vượt tầm xa tối đa vẫn còn trong mưa và sương.** Nay bị cắt giống cảnh.
- **Bus và xe chở hàng bị xử lý như hình elip khi tính che khuất.** Nay là hình hộp. Người đi bộ, xe đạp, xe máy vẫn là elip.

## 2. Dataset nên chọn để train và test

| Vai trò | Dữ liệu | Ghi chú |
|---|---|---|
| Train và val | nuScenes trainval, các phần 01–04 (đang dùng, 13.854 frame), mô phỏng mưa bằng Studio | Đã có pipeline Colab. |
| Test mưa mô phỏng | nuScenes phần 09 (3.438 frame), mô phỏng mưa | Đang có: mAP 0,402. |
| **Test mưa thật** (bắt buộc để chứng minh) | Các scene nuScenes có chữ "rain" trong mô tả scene, lấy ở các phần **chưa dùng để train**, **không** thêm mưa mô phỏng | Cùng cảm biến HDL-32E nên công bằng. Đây là bằng chứng mạnh nhất. |
| Test thời tiết xấu khác cảm biến (tuỳ chọn) | Seeing Through Fog (DENSE) hoặc Boreas | Kiểm tra khả năng tổng quát. Cần xem giấy phép và khác biệt cảm biến trước khi dùng. |

## 3. Thí nghiệm chứng minh Studio đóng góp cho việc train

Mọi thí nghiệm dùng cùng PillarNet, cùng số frame, cùng số epoch và cùng seed. Chỉ khác dữ liệu train.

| Mã | Câu hỏi | So sánh | Đo gì | Kết quả mong đợi |
|---|---|---|---|---|
| **E1** | Dữ liệu mưa mô phỏng có giúp không? | Mô hình train trên dữ liệu sạch so với train trên dữ liệu mưa Studio | mAP trên phần 09 có mưa và phần 09 sạch | Mô hình mưa hơn rõ trên dữ liệu mưa và không tụt nhiều trên dữ liệu sạch. |
| **E2** | Có chuyển sang mưa thật được không? | Hai mô hình của E1 | mAP trên các scene mưa thật của nuScenes | Mô hình mưa Studio hơn mô hình sạch. Đây là con số chính để trình bày. |
| **E3** | Chèn vật có cứu được lớp hiếm không? | Mô hình mưa không chèn so với có chèn Motorcycle và Bicycle từ Object Bank (cuboid và điểm thật, có che khuất) | AP Motorcycle, AP Bicycle (hiện Bicycle ≈ 0) | AP lớp hiếm tăng. Nhắm thẳng vào điểm yếu đã nêu trong báo cáo train. |
| **E4** | Che khuất vật lý có quan trọng không? | Chèn có che khuất so với dán thẳng (không che khuất, không bóng) | mAP, số phát hiện sai | Dán thẳng gây phát hiện sai nhiều hơn. Chứng minh thuật toán của Studio, không chỉ dữ liệu. |
| **E5** | Studio có tăng tốc gán nhãn không? | Gán tay so với Studio (auto pre-label, track, copy/paste kèm điểm) trên cùng 20 frame | Phút mỗi frame, số box phải sửa, số lỗi QC | Nhanh hơn và ít lỗi hơn. Bổ trợ cho phần chất lượng nhãn. |

Mọi mAP nên báo kèm khoảng tin cậy 95% bằng bootstrap theo frame (1.000 lần lấy mẫu lại), kèm NDS. Nếu khoảng tin cậy của hai mô hình chồng nhau thì không kết luận.

### Thứ tự làm (rẻ nhất trước)

1. **E1 và E2**: dùng lại notebook hiện có, chỉ cần một lần train trên dữ liệu sạch (khoảng 1 phiên T4) và một script lọc scene mưa.
2. **E3**: xuất từ Studio một bộ có chèn xe máy và xe đạp (dùng track và copy/paste để chèn hàng loạt), rồi fine-tune.
3. **E4**: cùng bộ của E3 nhưng tắt che khuất. Cần thêm một cờ debug trong `buildCloud`.
4. **E5**: đo bấm giờ, không cần GPU.

## 4. Kịch bản trình diễn (khoảng 3 phút)

1. Mở một frame nuScenes, chọn Storm: thấy mất điểm, nhiễu backscatter và vệt nước.
2. Chèn một xe máy thật ở 15 m sau một ô tô thật: thấy phần bị che, vệt nước và cảnh báo nếu đặt sai.
3. Copy một cuboid tự vẽ, dán ở frame khác: điểm được nội suy theo khoảng cách mới.
4. Tạo track và xem cảnh báo va chạm theo frame.
5. Auto-label rồi export CVAT hoặc OpenPCDet.
6. Kết thúc bằng bảng E1 và E2: "train trên mưa Studio, test trên mưa thật: +X mAP" (điền khi có số).
