# Object Bank — Thư viện vật thể LiDAR

Đặc tả gốc: `object_bank_d1.json` và `object_bank_r2.json` (schema_version 1).

## Kiến trúc

| Thành phần | Vị trí | Vai trò |
| :--- | :--- | :--- |
| Bảng D1 `object_bank` | `web_3d_mvp/migrations/0004_object_bank.sql` | Chỉ lưu metadata. DB có sẵn `lidarsynthv-db`, binding `DB`. |
| R2 bucket `lidarsynthv-storage` | binding `R2_BUCKET` trong `web_3d_mvp/wrangler.jsonc` | File BIN/WEBP. Private, không có public access. |
| API | `web_3d_mvp/worker/objectBank.ts` | Phân quyền, crop cuboid, ghi D1 + R2. |
| Nút "Lưu vào Object Bank" | Studio → Annotate → Thuộc tính | Lưu cuboid đang chọn thành User Object. |
| Trích xuất nuScenes | `python_pipeline/extract_object_bank.py` | Tạo crop + manifest cho System Object. |
| Import | `web_3d_mvp/scripts/import-object-bank.mjs` | Gửi crop lên API admin bằng service token. |
| Smoke test | `web_3d_mvp/scripts/smoke-object-bank.mjs` | Kiểm thử end-to-end trên local. |

Key R2:

```
object-bank/system/{class_name}/{object_id}.bin   # vật thể dataset, user_id NULL
object-bank/users/{user_id}/{object_id}.bin       # vật thể người dùng
(.webp cùng tên cho thumbnail tùy chọn)
```

Định dạng BIN: float32 little-endian, xen kẽ `x,y,z,intensity`, 16 byte/điểm, không header.
Hệ tọa độ `object_local_z_up`: tâm cuboid ở gốc, yaw đưa về 0, X = dài, Y = rộng, Z = cao, mét.

**Intensity:** lưu chuẩn hóa `[0, 1]` (quy ước của Studio). nuScenes thô `0..255` được chia 255 khi trích xuất.
API từ chối intensity ngoài `[0, 1]`.

## Luồng ghi (D1 và R2 không có transaction chung)

1. Server tự crop điểm trong hộp định hướng và chuyển sang hệ vật thể. Không tin hình học do client tính.
2. Ghi dòng D1 `status = 'processing'`.
3. Upload BIN lên R2 kèm SHA-256, rồi `head()` kiểm tra kích thước.
4. Chuyển `ready`. Lỗi: chuyển `failed` rồi xóa file.
5. Dòng kẹt ở `processing` quá 15 phút: `POST /api/admin/object-bank/reconcile` chuyển `failed` và dọn file.

## Phân quyền

- Mọi route cần đăng nhập. `user_id` luôn lấy từ session; `user_id` trong body bị bỏ qua.
- User Object mặc định `private`. Chủ sở hữu có thể đặt `public`: chỉ chia sẻ trong ứng dụng, R2 vẫn private.
- File chỉ tải qua Worker sau khi kiểm tra quyền. API không bao giờ trả `r2_key`.
- System Object chỉ tạo bằng tài khoản admin hoặc `OBJECT_BANK_SERVICE_TOKEN`, và luôn tạo `private`.
- Chia sẻ System Object cần admin gửi `license_acknowledged: true`. nuScenes là CC BY-NC-SA 4.0 (phi thương mại).
- Hình học bất biến. Muốn đổi hình học thì tạo object mới.
- Không xóa cứng. Dùng `status: 'disabled'`.

## API

| Method | Path | Ai dùng |
| :--- | :--- | :--- |
| GET | `/api/object-bank?scope=all\|mine\|public\|system&class_name=&source_type=&limit=&offset=` | user |
| POST | `/api/object-bank` | user (User Object) |
| GET | `/api/object-bank/:id` | user có quyền xem |
| PATCH | `/api/object-bank/:id` (`name`, `visibility`, `status`, `license_acknowledged`) | chủ sở hữu / admin |
| GET | `/api/object-bank/:id/points` · `/thumbnail` | user có quyền xem |
| POST | `/api/admin/object-bank` | admin / service token (System Object) |
| POST | `/api/admin/object-bank/reconcile` | admin / service token |

Body khi tạo: `class_name`, `box {cx,cy,cz,dx,dy,dz,yaw}` (hệ LiDAR nguồn), `points_b64` (float32 LE, cùng hệ với box),
`input_dimension` 4 hoặc 5 (5 = nuScenes, bỏ cột ring), tùy chọn `name`, `margin`, `source_annotation_id`,
`source_point_cloud_id`, `source_dataset`, `thumbnail_webp_b64`.

## Chạy migration

Local (luôn chạy trước):

```bash
cd web_3d_mvp
npm run db:migrate:local
```

Remote (chỉ khi đã kiểm thử local và được duyệt):

```bash
npx wrangler d1 migrations list lidarsynthv-db --remote
npm run db:migrate:remote
npx wrangler r2 bucket create lidarsynthv-storage    # nếu bucket chưa có
npx wrangler secret put OBJECT_BANK_SERVICE_TOKEN    # nếu cần import System Object
```

`wrangler deploy` sẽ lỗi nếu bucket `lidarsynthv-storage` chưa tồn tại.

## Kiểm thử local

```bash
cd web_3d_mvp
npm run db:migrate:local
# File env riêng cho test: không dùng RESEND_API_KEY thật, để email xác minh không bị gửi đi.
printf "OBJECT_BANK_SERVICE_TOKEN=<32+ ký tự>\nRESEND_API_KEY=\n" > ../smoke.env
npx wrangler dev --port 8790 --env-file ../smoke.env
# terminal khác:
API=http://127.0.0.1:8790 OBJECT_BANK_SERVICE_TOKEN=<cùng giá trị> npm run object-bank:smoke
```

Smoke test tạo user `smoke-*@example.test` và object trong DB local. Xóa chúng sau khi test nếu cần.

## Import System Object từ nuScenes

```bash
python python_pipeline/extract_object_bank.py --dataroot /data/nuscenes --version v1.0-mini --out object_bank_export
cd web_3d_mvp
npm run object-bank:import -- --manifest ../object_bank_export/manifest.jsonl --api http://127.0.0.1:8787
```

Importer chỉ nhận API localhost, trừ khi có `--allow-remote`. Chạy lại an toàn: annotation đã có được báo `already stored`.
