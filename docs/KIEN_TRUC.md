# Sơ đồ kiến trúc

Hệ thống có 3 khối:

1. **Ứng dụng web.** Gồm trang giới thiệu, Studio và phim. Viết bằng React và Three.js.
2. **Máy chủ API.** Chạy trên Cloudflare Worker, dùng cơ sở dữ liệu D1 và kho file R2.
3. **Dây chuyền huấn luyện.** Viết bằng Python, chạy trên Google Colab.

## 1. Tổng thể

```mermaid
flowchart LR
    subgraph DATA["Dữ liệu đầu vào"]
        NUS["nuScenes<br/>bản quét LiDAR thật"]
        BANK["Object Bank<br/>1.500 vật thể thật"]
    end

    subgraph WEB["Ứng dụng web (React + Three.js)"]
        LAND["Trang giới thiệu /"]
        STUDIO["Synthetic Studio /studio"]
        FILM["Phim /video"]
    end

    subgraph API["Máy chủ API (Cloudflare Worker)"]
        AUTH["Đăng nhập<br/>email, Google"]
        OB["Object Bank API"]
        PC["Point cloud API"]
        D1[("D1<br/>người dùng, chỉ mục vật thể")]
        R2[("R2<br/>file point cloud")]
    end

    subgraph TRAIN["Huấn luyện (Python, Colab)"]
        SIM["studio_sim.py<br/>mô phỏng giống Studio"]
        MODEL["CenterPoint-Pillars<br/>PillarNet-18"]
        EVAL["Đánh giá trên mưa thật<br/>bootstrap theo cảnh"]
    end

    NUS --> BANK
    NUS --> STUDIO
    BANK --> OB
    STUDIO -- "đăng nhập" --> AUTH
    STUDIO -- "lấy, lưu vật thể" --> OB
    STUDIO -- "tải, lưu cảnh" --> PC
    AUTH --> D1
    OB --> D1
    OB --> R2
    PC --> R2
    STUDIO -- "xuất KITTI, CVAT, OpenPCDet" --> SIM
    NUS --> SIM
    SIM --> MODEL --> EVAL
    EVAL -- "số liệu JSON" --> LAND
    LAND --> STUDIO
    LAND --> FILM
```

## 2. Một khung hình đi qua Studio

Đây là đường đi của một bản quét, từ lúc mở đến lúc xuất dữ liệu có nhãn.

```mermaid
flowchart TD
    A["Bản quét LiDAR thật<br/>trời khô ráo"] --> B["Tách mặt đường<br/>(ước lượng độ cao mặt đất)"]
    B --> C["Chèn vật thể thật từ Object Bank<br/>đặt đúng lên mặt đường"]
    C --> D["Che khuất theo tia laser<br/>(Z-buffer): xóa điểm bị vật che"]
    D --> E["Mô phỏng mưa<br/>suy hao Beer-Lambert, tán xạ ngược,<br/>đường ướt mất điểm, nước bắn sau bánh xe"]
    E --> F["Kiểm tra xung đột<br/>vật đè nhau, lơ lửng, lún đất"]
    F --> G["Nhãn 3D<br/>có sẵn cho vật chèn, tự động cho phần còn lại"]
    G --> H["Xuất dữ liệu<br/>KITTI, CVAT, Datumaro 3D, OpenPCDet"]
```

## 3. Các thành phần chính

| Thành phần | File chính | Vai trò |
|---|---|---|
| Điều hướng | `web_3d_mvp/src/App.tsx` | Chọn trang theo đường dẫn: `/`, `/studio`, `/video`, `/login`, `/register`. Chưa đăng nhập mà vào `/studio` thì chuyển sang `/login` |
| Trang giới thiệu | `src/pages/LandingPage.tsx`, `landingCopy.ts` | Nội dung song ngữ; số liệu lấy từ `src/data/realMetrics.ts` |
| Studio | `src/pages/FoxgloveStudio.tsx` | Giao diện chính của công cụ |
| Khung nhìn 3D | `src/components/LidarViewport.tsx` | Vẽ point cloud và hộp 3D bằng WebGL |
| Mô phỏng thời tiết | `src/lib/weather.ts` | Mưa (Beer-Lambert), sương mù, đường ướt mất điểm, tán xạ ngược, nước bắn, cắt tầm xa; chạy ngay trên trình duyệt |
| Mô phỏng cảm biến | `src/lib/lidarSim.ts` | Lấy mẫu lại vật chèn theo đúng 32 tia laser của cảm biến HDL-32E khi đổi khoảng cách |
| Kho vật thể (phía web) | `src/lib/objectBank.ts`, `objectBankApi.ts` | Chọn bản quét vật thể hợp với khoảng cách và góc nhìn |
| Gán nhãn tự động | `src/lib/autoLabel.ts` | Tách mặt đường, gom cụm điểm, khớp hộp 3D |
| Theo dõi vật thể | `src/lib/tracks.ts` | Khung chính, nội suy giữa các khung, tính tốc độ |
| Kiểm tra xung đột | `src/utils/sceneValidity.ts` | Cảnh báo vật chèn đè nhau, lơ lửng hoặc lún đất |
| Xuất dữ liệu | `src/lib/exportFormats.ts`, `src/utils/cvatExport.ts` | OpenPCDet, KITTI, CVAT (KITTI Raw, Datumaro 3D, Sly Point Cloud) |
| Máy chủ API | `web_3d_mvp/worker/index.ts` | Đăng nhập, phiên làm việc, định tuyến `/api/*` |
| Kho vật thể | `worker/objectBank.ts`, `objectBankTracks.ts` | Lưu và tìm vật thể thật theo loại, khoảng cách, góc nhìn |
| Lưu cảnh | `worker/pointClouds.ts` | Lưu point cloud người dùng tải lên vào R2 |
| Lõi vật lý (Python) | `python_pipeline/physics_engine.py` | Cùng công thức với Studio, dùng để sinh dữ liệu huấn luyện số lượng lớn |
| Bộ mô phỏng huấn luyện | `python_pipeline/studio_sim.py` | Bản Python của mô phỏng trong Studio, dùng cho thí nghiệm E7 đến E9 |
| Mô hình | `python_pipeline/centerpoint_pillars.py` | CenterPoint-Pillars viết bằng PyTorch thuần |

## 4. Triển khai

- **Một lệnh duy nhất:** `npm run deploy` đóng gói web vào `dist/` rồi đưa lên Cloudflare.
- **Worker:** phục vụ cả file tĩnh lẫn `/api/*`. Cấu hình nằm trong `wrangler.jsonc`.
- **Cơ sở dữ liệu D1:** cấu trúc nằm trong `migrations/`. Cập nhật bằng `npm run db:migrate:remote`.
- **Bí mật:** khóa Google OAuth, khóa gửi email… không nằm trong mã nguồn. Ở máy cá nhân, đặt trong `.dev.vars`; khi triển khai, đặt bằng `wrangler secret`.
