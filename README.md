# Synthetic (LiDARSynthV): kiến tạo hệ thống dữ liệu trọn vẹn

**Nhóm G03-T024 · BlueTeam · N3-08C**

Synthetic tạo dữ liệu LiDAR cho xe tự lái trong những tình huống hiếm gặp ở Việt Nam: mưa lớn, mặt đường ướt, nước bắn, vật bị che khuất, xe máy dày đặc. Hệ thống làm 4 việc:

1. Lấy bản quét LiDAR thật lúc trời khô ráo.
2. Thêm mưa theo đúng vật lý.
3. Chèn người và xe thật vào cảnh.
4. Xuất dữ liệu có sẵn nhãn 3D để huấn luyện mô hình.

## Sản phẩm gồm 3 phần

| Phần | Đường dẫn | Dùng để làm gì |
|---|---|---|
| Trang giới thiệu | `/` | Giới thiệu dự án và kết quả thực nghiệm, song ngữ Việt và Anh |
| Synthetic Studio | `/studio` (cần đăng nhập) | Công cụ 3D: mô phỏng mưa, chèn vật thể, gán nhãn, theo dõi vật thể, xuất dữ liệu |
| Phim giới thiệu | `/video` | Phim 78 giây về dự án |

Video trình diễn Studio dài 146 giây, có nhạc nền, nằm tại `web_3d_mvp/public/landing/v31/studio-showcase.mp4`.

## Chạy trên máy

Cần **Node.js 18 trở lên**.

```bash
git clone https://github.com/leejihoon-quant/G03-T024-BlueTeam-N3-08C-LiDARSynthV.git
cd G03-T024-BlueTeam-N3-08C-LiDARSynthV/web_3d_mvp
npm install
npm run dev
```

Mở `http://localhost:5173/`. Lệnh `npm run dev` chạy cùng lúc hai thứ:

- trang web (Vite);
- máy chủ API: Cloudflare Worker ở cổng 8787, kèm cơ sở dữ liệu D1 chạy trên máy.

Chỉ muốn xem giao diện, không cần đăng nhập: chạy `npm run dev:web`.

## Kết quả chính

| Kết quả | Con số | Ghi chú |
|---|---|---|
| Nhận diện trong **mưa thật** | **+2,6 mAP** (KTC 95%: +1,5 đến +4,1) | CenterPoint-Pillars trên nuScenes, 446 khung hình mưa thật, mỗi cấu hình chạy 3 lần |
| Nhận diện ban đêm | **+2,8 mAP** (KTC 95%: +0,4 đến +5,2) | Cùng thí nghiệm |
| Xe máy trong mưa thật | **+2,5 AP** | Cùng thí nghiệm |
| Độ giống mưa thật | **gần hơn 77%** so với nhiễu ngẫu nhiên | Độ lệch JS: 0,0100 so với 0,0442 |
| Mô hình hoàn chỉnh (PillarNet-18) | **49,4 mAP** | Đo trên 3.000 khung hình **mưa mô phỏng**, không phải mưa thật |

Con số +2,6 mAP và con số 49,4 mAP đo trên hai bộ kiểm tra khác nhau. Không so sánh trực tiếp hai con số này.

## Tài liệu

| Tài liệu | Nội dung |
|---|---|
| [Sơ đồ kiến trúc](docs/KIEN_TRUC.md) | Các khối của hệ thống và cách chúng nối với nhau |
| [Đặc tả và thiết kế](docs/DAC_TA_THIET_KE.md) | Yêu cầu, tính năng, dữ liệu, API, giao diện |
| [Kiểm thử](docs/KIEM_THU.md) | Cách kiểm thử, các ca kiểm thử và kết quả |
| [Nhật ký tuần](docs/NHAT_KY_TUAN.md) | Nhóm đã làm gì mỗi tuần |
| [Hướng dẫn dự án](docs/PROJECT_GUIDE.md) | Giới thiệu dự án cho thành viên mới |
| [Tính năng Studio](STUDIO_SHOWCASE.md) | Các tính năng chính của Studio và cách trình diễn |
| [Object Bank](docs/OBJECT_BANK.md), [Object Bank Tracks](docs/OBJECT_BANK_TRACKS.md) | Kho vật thể thật dùng để chèn vào cảnh |

## Cấu trúc thư mục

| Thư mục | Nội dung |
|---|---|
| `web_3d_mvp/src/pages/` | Trang giới thiệu (`LandingPage.tsx`; nội dung Việt và Anh trong `landingCopy.ts`) và Studio (`FoxgloveStudio.tsx`) |
| `web_3d_mvp/src/components/` | Khung nhìn 3D, trình phát phim, gán nhãn, đăng nhập, bảng dữ liệu |
| `web_3d_mvp/src/lib/`, `src/utils/` | Mô phỏng thời tiết và cảm biến trên trình duyệt, gán nhãn tự động, theo dõi vật thể, kiểm tra xung đột, xuất dữ liệu |
| `web_3d_mvp/worker/` | Máy chủ API: đăng nhập, Object Bank, lưu point cloud |
| `web_3d_mvp/migrations/` | Cấu trúc cơ sở dữ liệu D1 |
| `python_pipeline/` | Lõi vật lý (`physics_engine.py`, `studio_sim.py`), huấn luyện và đánh giá mô hình |
| `notebooks/` | Notebook Colab cho các thí nghiệm E7, E8, E9 |
| `colab_orchestrator/`, `jobs/` | Điều phối nhiều máy Colab chạy song song |
| `tests/` | Kiểm thử tự động cho lõi vật lý |

## Kiểm thử nhanh

```bash
pip install numpy pytest
python -m pytest tests -q
cd web_3d_mvp && npm run build
```

- Lệnh `pytest` chạy 13 ca kiểm thử lõi vật lý.
- Lệnh `npm run build` kiểm tra kiểu TypeScript và đóng gói bản chạy thật.

## Nhóm

| Thành viên | Vai trò |
|---|---|
| Hoan Thien | Trưởng nhóm nghiên cứu |
| Thanh Duc, Tien Dung | Dữ liệu và huấn luyện |
| Quang Chung | Thuật toán |
| Minh Hieu | Máy chủ và hạ tầng cloud |

## Nguồn dữ liệu

- **nuScenes (Motional):** bản quét LiDAR, dùng cho nghiên cứu phi thương mại.
- **Toronto-3D:** đám mây điểm đường phố, chỉ dùng cho hình minh họa (giấy phép CC BY-NC 4.0).
