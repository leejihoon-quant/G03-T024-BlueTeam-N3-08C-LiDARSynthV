# Object Bank theo track — Hướng dẫn xây dựng trên PC

Mục tiêu: xây một Object Bank mà **đơn vị là track** (một vật thật qua nhiều frame liên tiếp), để
chèn vật thể có chuyển động liên tục vào chuỗi LiDAR mà mỗi frame vẫn đúng vật lý.

Khác với bank hiện tại (`docs/OBJECT_BANK.md`, 1.500 mẫu NB1):

| | Bank hiện tại | Bank track |
| :--- | :--- | :--- |
| Đơn vị | 1 mẫu = 1 box ở 1 frame | 1 track = chuỗi mẫu của cùng `instance_token` |
| Liên kết thời gian | Không có (`id` = 8 ký tự đầu annotation token) | `track_id`, `frame_idx`, `timestamp` |
| Pose so với cảm biến | Chỉ `view_angle`, `center_z` (migration 0005) | Đầy đủ `cx, cy, cz, yaw` mỗi frame |
| Giới hạn | 500 mẫu / lớp | Toàn bộ cảnh train |
| Tần số | 2 Hz keyframe | 2 Hz, tuỳ chọn 20 Hz (sweep, box nội suy) |

Máy tham chiếu: i7-11800H (16 luồng), 16 GB RAM, ổ D còn ~79 GB, ổ C gần đầy.

---

## 0. Đầu ra cần có

```
D:\nuscenes\                       dữ liệu gốc (chỉ metadata + keyframe LIDAR_TOP)
D:\object_bank_tracks\v1\
├── tracks.jsonl                   1 dòng / track
├── samples.jsonl                  1 dòng / frame của track
├── tracks\<track_id>.bin          point cloud các frame của track, nối liền
├── report.json                    thống kê theo lớp / khoảng cách / góc nhìn
└── _state\                        checkpoint để chạy tiếp khi bị ngắt
```

---

## 1. Chuẩn bị máy

**Mọi thứ đặt trên ổ D.** Ổ C chỉ còn ~14 GB, file tạm của Python/tar dễ làm đầy.

```powershell
New-Item -ItemType Directory -Force D:\nuscenes, D:\object_bank_tracks, D:\tmp
$env:TEMP = "D:\tmp"; $env:TMP = "D:\tmp"
```

Môi trường Python riêng (Python 3.12 đã có):

```powershell
cd D:\AI_VINUNI\Build\BuildFace\G03-T024-BlueTeam-N3-08C-LiDARSynthV
python -m venv D:\venvs\objbank
D:\venvs\objbank\Scripts\Activate.ps1
pip install numpy tqdm orjson
```

- Không cần `nuscenes-devkit`. Dùng `python_pipeline/fast_nuscenes.py` (đã có, thuần numpy).
- `orjson` để nạp `sample_annotation.json` của trainval nhanh và ít RAM hơn `json`.

---

## 2. Tải dữ liệu nuScenes trainval

**Giấy phép:** nuScenes là CC BY-NC-SA 4.0, chỉ dùng phi thương mại. Đăng ký tài khoản và đồng ý
điều khoản tại nuscenes.org trước khi tải, kể cả khi dùng link CloudFront công khai mà NB1 đang dùng.

### 2.1 Metadata (~0,5 GB)

```powershell
cd D:\nuscenes
curl.exe -C - -O https://d36yt3mvayqw5m.cloudfront.net/public/v1.0/v1.0-trainval_meta.tgz
tar -xzf v1.0-trainval_meta.tgz
```

Kết quả: `D:\nuscenes\v1.0-trainval\*.json`.

### 2.2 LiDAR, từng part một

Trainval có 10 part `v1.0-trainval01_blobs_lidar.tgz` … `v1.0-trainval10_blobs_lidar.tgz`,
mỗi part ~14 GB (gồm keyframe + sweep). **Không giải nén toàn bộ**: 10 part giải nén cần >150 GB.

Quy trình cho mỗi part:

1. Tải part (`curl.exe -C -` để tải tiếp khi rớt mạng).
2. Chạy script trích xuất **đọc thẳng từ file `.tgz`** (mục 3), không giải nén ra đĩa.
3. Script ghi xong checkpoint của part → xoá file `.tgz`.

Tại mỗi thời điểm chỉ có 1 part (~14 GB) trên đĩa.

```powershell
curl.exe -C - -O https://d36yt3mvayqw5m.cloudfront.net/public/v1.0/v1.0-trainval01_blobs_lidar.tgz
```

Tuỳ chọn: giữ lại keyframe `samples/LIDAR_TOP/*.pcd.bin` (~2–3 GB / part) nếu muốn xem lại trên web
hoặc CVAT. Không giữ sweep.

---

## 3. Script trích xuất: `python_pipeline/extract_object_bank_tracks.py`

Viết mới, dùng lại `FastNuScenes`, `quat_to_rot_matrix`, `rot_matrix_to_yaw` và quy ước của
`python_pipeline/extract_object_bank.py` (intensity /255, size nuScenes `[w, l, h]` → `l` = trục X).

### 3.1 Tham số dòng lệnh

```
--dataroot D:\nuscenes            có v1.0-trainval\
--version v1.0-trainval
--archive  D:\nuscenes\v1.0-trainval01_blobs_lidar.tgz
--out      D:\object_bank_tracks\v1
--split    train                  chỉ cảnh thuộc split train (tránh lọt sang test)
--classes  vehicle.motorcycle,vehicle.bicycle,human.pedestrian.adult,vehicle.car,...
--hz       2                      2 = chỉ keyframe; 20 = thêm sweep với box nội suy
--min-points 15  --min-visibility 2  --max-range 50  --min-range 3
--crop-margin 0.10  --ground-cut 0.15
```

### 3.2 Chuẩn bị (một lần, trước khi đọc archive)

1. Nạp metadata. Chọn cảnh theo split `train` (dùng bảng split chính thức của nuScenes, không tự chia).
2. Với mỗi `instance_token` thuộc lớp cần lấy: đi theo `first_annotation_token` → `next` để có
   chuỗi annotation theo thời gian. Đây là track.
3. Lập bảng tra `filename → [(track_id, frame_idx, box_lidar)]`:
   - keyframe: file LIDAR_TOP của `sample` chứa annotation;
   - `--hz 20`: mỗi sweep LIDAR_TOP nằm giữa hai keyframe liên tiếp của track, box nội suy tuyến
     tính theo timestamp (tâm, kích thước; yaw nội suy theo góc ngắn nhất). Đánh dấu `interpolated`.
4. Chuyển mọi box sang hệ `LIDAR_TOP` của **chính file đó**
   (global → ego bằng `ego_pose` của sample_data → sensor bằng `calibrated_sensor`). Sweep có
   `ego_pose` riêng, không dùng chung với keyframe.

### 3.3 Đọc archive dạng stream

```python
with tarfile.open(archive, "r|gz") as tar:          # "r|gz" = stream, không cần seek
    for member in tar:
        jobs = lookup.get(member.name)               # bỏ qua file không có track nào
        if not jobs:
            continue
        raw = tar.extractfile(member).read()
        pts = np.frombuffer(raw, np.float32).reshape(-1, 5)
        for track_id, frame_idx, box in jobs:
            write_sample(crop(pts, box), track_id, frame_idx, box)
```

- Archive chỉ đọc tuần tự được một lần → phải có `lookup` đầy đủ trước khi mở.
- Giải nén gzip là nút cổ chai (1 lõi). Chạy song song tối đa 2–3 part nếu đủ đĩa; trong một part
  thì đưa phần crop sang `ThreadPool`/`ProcessPool` nếu CPU chưa đầy.

### 3.4 Crop một mẫu

1. Điểm trong box định hướng, nới `crop-margin` mỗi chiều.
2. **Bỏ mặt đất:** loại điểm có `z_local < -h/2 + ground-cut`. Với `pedestrian`, dùng
   `ground-cut` nhỏ hơn (0,05–0,08 m) để giữ bàn chân.
3. Đổi sang hệ vật thể `object_local_z_up`: tâm box ở gốc, yaw về 0, X = dài, Y = rộng, Z = cao.
4. Giữ 5 cột `x, y, z, intensity(0..1), ring`. `ring` cần cho mô phỏng theo tia laser.
5. Mẫu < `min-points` hoặc `visibility` < `min-visibility` vẫn **ghi dòng metadata** với
   `usable=false` và 0 điểm, để track không bị đứt.

### 3.5 Ghi đầu ra và checkpoint

- Ghi `samples.jsonl` theo kiểu append, flush định kỳ.
- Point cloud: ghi tạm `_state\parts\<part>\<track_id>\<frame_idx>.bin`; gộp thành
  `tracks\<track_id>.bin` ở bước hoàn tất (mục 4), vì một track có thể nằm trải trên 2 part.
- Khi đọc hết một part: ghi `_state\<part>.done`. Chạy lại script sẽ bỏ qua part đã `done`.

---

## 4. Định dạng dữ liệu

### 4.1 `samples.jsonl` (1 dòng / frame)

| Trường | Kiểu | Ghi chú |
| :--- | :--- | :--- |
| `track_id` | str | = `instance_token` đầy đủ |
| `frame_idx` | int | 0, 1, 2… theo thời gian, liên tục kể cả frame `usable=false` |
| `timestamp_us` | int | timestamp của sample_data LIDAR_TOP |
| `scene_token`, `sample_data_token` | str | đầy đủ, không cắt |
| `annotation_token` | str \| null | null với mẫu nội suy |
| `interpolated` | bool | true = sweep, box nội suy |
| `cx, cy, cz, yaw` | float | box trong hệ LIDAR_TOP nguồn (m, rad) |
| `l, w, h` | float | m |
| `range_xy` | float | `hypot(cx, cy)` |
| `view_angle` | float | `wrap(yaw - atan2(cy, cx))`, (-π, π] |
| `elevation` | float | `atan2(cz, range_xy)` |
| `vx, vy` | float | vận tốc trong hệ LIDAR_TOP (m/s), tính từ chênh lệch tâm giữa 2 frame |
| `num_points`, `visibility` | int | `visibility` = token 1–4 của nuScenes |
| `usable` | bool | đạt ngưỡng chất lượng |
| `offset`, `count` | int | vị trí điểm của frame trong `tracks\<track_id>.bin` |

### 4.2 `tracks.jsonl` (1 dòng / track)

`track_id`, `category`, `vn_class`, `scene_token`, `num_frames`, `num_usable`,
`longest_usable_run`, `l_mean, w_mean, h_mean`, `path_length_m`, `speed_mean_mps`,
`range_min, range_max`, `hz`, `bank_version`.

`l/w/h` của nuScenes cố định theo instance. Kiểm tra lại: chênh lệch giữa các frame phải ≈ 0.

### 4.3 `tracks\<track_id>.bin`

float32 little-endian, 5 cột `x,y,z,intensity,ring`, hệ vật thể, các frame nối liền theo
`frame_idx`. Đọc một frame: `offset`, `count` (đơn vị điểm) trong `samples.jsonl`.

---

## 5. Hoàn tất và lọc

Chạy sau khi xong cả 10 part (`--finalize`):

1. Gộp file tạm thành `tracks\<track_id>.bin`, tính `offset/count`.
2. Tính các trường cấp track (mục 4.2).
3. Quy tắc giữ track:
   - `longest_usable_run` ≥ 4 frame (2 s ở 2 Hz);
   - `l/w/h` hợp lệ với lớp (vd. motorbike dài 1,2–2,6 m);
   - tỉ lệ điểm nằm sát biên box < ngưỡng (box lệch).
4. Ghi `report.json`: số track / mẫu theo lớp × dải khoảng cách (0–10, 10–20, 20–35, 35–50 m)
   × góc nhìn (8 nhóm 45°). Ô trống = góc nhìn bank đang thiếu.

---

## 6. Kiểm tra trước khi dùng

1. **Liên tục:** với mỗi track, `frame_idx` đủ từ 0 đến `num_frames-1`; `timestamp_us` tăng dần;
   chênh lệch timestamp ~0,5 s (2 Hz) hoặc ~0,05 s (20 Hz).
2. **Đúng hệ toạ độ:** lấy ngẫu nhiên 20 mẫu, dựng lại điểm trong hệ LIDAR_TOP từ
   `cx, cy, cz, yaw` và so với point cloud gốc: các điểm phải trùng nhau.
3. **Xem bằng mắt trên CVAT:** dựng lại 20–50 track trong chuỗi gốc và xuất `Datumaro 3D`
   kèm thuộc tính `track_id` (cùng cách đã làm với task #22). Box phải bám vật qua các frame.
4. **Mật độ:** vẽ `num_points` theo `range_xy` cho từng lớp; đường cong phải giảm đều theo
   khoảng cách. Điểm bất thường = crop sai hoặc chưa bỏ mặt đất.

---

## 7. Cách dùng khi chèn (để thiết kế đúng dữ liệu ngay từ đầu)

- Chọn một track và một góc θ. Ở mỗi frame `k`: xoay pose gốc `(cx, cy, cz, yaw)` quanh trục Z
  của cảm biến một góc θ → giữ nguyên `range_xy`, `elevation`, `view_angle` → đúng vật lý.
- Đặt lên mặt đất của frame đích (sửa `cz` theo độ cao mặt đất tại `(cx', cy')`).
- Kiểm tra va chạm BEV ở từng frame; va chạm → cắt track hoặc thử θ khác.
- Z-buffer theo range image cho từng frame, rồi mới mô phỏng mưa.
- Nhãn xuất ra mang `track_id` và `keyframe` (đã có trong `LiDARSynthV-cuboid-v1`).
- Ego của chuỗi đích đứng yên/đi chậm còn ego gốc đi nhanh (hoặc ngược lại) vẫn hợp lệ vì LiDAR chỉ
  thấy chuyển động tương đối; chỉ cần khớp tần số frame (2 Hz với 2 Hz).

---

## 8. Đưa lên web (D1 + R2)

Đề xuất migration mới (chỉ thêm, không sửa bảng `object_bank` hiện có):

```sql
-- 0006_object_bank_tracks.sql
CREATE TABLE object_bank_tracks (
  id TEXT PRIMARY KEY,                 -- instance_token
  bank_version TEXT NOT NULL,
  category TEXT NOT NULL,
  vn_class TEXT,
  num_frames INTEGER NOT NULL,
  num_usable INTEGER NOT NULL,
  hz INTEGER NOT NULL,
  l REAL NOT NULL, w REAL NOT NULL, h REAL NOT NULL,
  speed_mean_mps REAL,
  r2_key TEXT NOT NULL UNIQUE,         -- object-bank/tracks/{bank_version}/{id}.bin
  file_size INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'processing' CHECK (status IN ('processing','ready','failed','disabled')),
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE object_bank_track_samples (
  track_id TEXT NOT NULL REFERENCES object_bank_tracks(id) ON DELETE CASCADE,
  frame_idx INTEGER NOT NULL,
  timestamp_us INTEGER NOT NULL,
  interpolated INTEGER NOT NULL DEFAULT 0,
  cx REAL NOT NULL, cy REAL NOT NULL, cz REAL NOT NULL, yaw REAL NOT NULL,
  range_xy REAL NOT NULL, view_angle REAL NOT NULL,
  num_points INTEGER NOT NULL, usable INTEGER NOT NULL,
  point_offset INTEGER NOT NULL, point_count INTEGER NOT NULL,
  PRIMARY KEY (track_id, frame_idx)
);
CREATE INDEX idx_obt_class ON object_bank_tracks (vn_class, status);
```

- R2: `object-bank/tracks/{bank_version}/{track_id}.bin`, private như bank hiện tại.
- Import: viết `scripts/import-object-bank-tracks.mjs` theo mẫu `scripts/import-object-bank.mjs`
  (service token, mặc định chỉ localhost, chạy lại an toàn). D1 giới hạn kích thước mỗi câu lệnh →
  insert `samples` theo lô (~100 dòng / batch).
- Chạy local trước (`npm run db:migrate:local`, `npm run dev`), rồi mới remote.
- Giấy phép: track từ nuScenes import ở chế độ `private`, giống System Object hiện tại.

---

## 9. Ước tính

Các con số dưới đây là ước tính, đối chiếu lại với `report.json` sau khi chạy.

| Hạng mục | 2 Hz | 20 Hz |
| :--- | :--- | :--- |
| Dung lượng đầu ra | ~2–5 GB | ~20–40 GB |
| Ổ D cần thêm lúc chạy | ~14 GB (1 part) + đầu ra | như bên trái |
| Thời gian xử lý / part (không tính tải) | ~10–20 phút | ~30–60 phút |
| RAM | metadata trainval ~3–5 GB; đủ với 16 GB | như bên trái |
| Track motorbike (bản mini: 35 vật / 10 cảnh) | vài trăm trên ~700 cảnh train | như bên trái |

Nên chạy 2 Hz cho cả 10 part trước, kiểm tra xong mới bật `--hz 20`.

---

## 10. Checklist

- [ ] Đăng ký nuScenes, đọc điều khoản CC BY-NC-SA 4.0
- [ ] Ổ D ≥ 30 GB trống, `TEMP` trỏ sang `D:\tmp`
- [ ] venv + `numpy tqdm orjson`
- [ ] Tải và giải nén `v1.0-trainval_meta.tgz`
- [ ] Viết `extract_object_bank_tracks.py`, chạy thử trên `v1.0-mini` (đã có ở
      `D:\AI_VINUNI\Build\BuildFace\v1.0-mini`) và so số track với thống kê mini
- [ ] Lặp 10 part: tải → trích xuất → `.done` → xoá `.tgz`
- [ ] `--finalize`, đọc `report.json`
- [ ] Kiểm tra mục 6 (liên tục, hệ toạ độ, CVAT, mật độ)
- [ ] Migration `0006`, script import, chạy local → remote
