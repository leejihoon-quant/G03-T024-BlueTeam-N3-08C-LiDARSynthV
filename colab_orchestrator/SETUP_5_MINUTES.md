# Setup 5 Phút: Điều Khiển 3 Google Colab Pro Như Kaggle API (Cách A — GitHub)

## Bước 1 — Tạo 1 GitHub Private Repo + 1 Token (2 phút)
1. Vào GitHub → tạo 1 **Private Repository** mới, đặt tên ví dụ: `vinfast-lidar-control` (tích chọn *Add a README file* để có sẵn nhánh `main`).
2. Vào **GitHub Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token**:
   - **Repository access:** Only select repositories → chọn đúng `vinfast-lidar-control`.
   - **Permissions → Repository permissions → Contents:** chọn **Read and write**.
   - Bấm Generate và copy Token (`github_pat_...`).

## Bước 2 — Clone repo đó về máy & đẩy sẵn `colab_worker.py` lên (1 phút)
Gửi cho mình (Antigravity) đường dẫn repo + token (hoặc bạn tự clone về máy bạn rồi bảo mình đường dẫn thư mục repo) để mình dùng `controller.py` điều khiển cả 3 acc.

## Bước 3 — Dán ĐÚNG 1 CELL này vào 3 tab Google Colab Pro (2 phút)
Mở 3 tab Google Colab Pro (Acc #1, Acc #2, Acc #3), bật **GPU (T4/L4/A100)**, dán cell này vào và **chỉ đổi `WORKER_ID`** thành `"colab1"`, `"colab2"`, `"colab3"`:

```python
import os
from google.colab import drive
drive.mount('/content/drive')

# === CHỈ SỬA 3 DÒNG NÀY ===
os.environ["WORKER_ID"] = "colab1"                        # Đổi thành colab2, colab3 trên 2 nick kia
os.environ["GITHUB_REPO"] = "TEN_GITHUB_CUA_BAN/vinfast-lidar-control"
os.environ["GITHUB_TOKEN"] = "github_pat_XXXXXXXXXXXX"    # Token vừa tạo ở Bước 1

# Tùy chọn tiết kiệm tài nguyên:
os.environ["POLL_IDLE_SEC"] = "30"        # Rảnh thì check lệnh mới mỗi 30 giây
os.environ["LOG_PUSH_SEC"] = "120"        # Đang chạy thì đẩy log mỗi 2 phút (lỗi/xong đẩy NGAY LẬP TỨC!)
os.environ["AUTO_SHUTDOWN_IDLE_MIN"] = "0" # Đặt 30 nếu muốn tự tắt GPU sau 30 phút rảnh

# Tải và chạy worker trực tiếp từ repo của bạn:
!rm -rf /tmp/boot && git clone --depth 1 https://x-access-token:$GITHUB_TOKEN@github.com/$GITHUB_REPO.git /tmp/boot
!python /tmp/boot/colab_worker.py
```

---

## Từ lúc đó trở đi bạn KHÔNG cần chạm vào trình duyệt Colab nữa!
- Nhắn mình: **"Kiểm tra 3 Colab đi"** (hoặc dùng `/schedule` để mình tự kiểm tra định kỳ mỗi 5 phút).
- Mình chạy `python controller.py status` → xem được **GPU, trạng thái `RUNNING/DONE/ERROR` và log/traceback** của cả 3 acc!
- Acc nào lỗi → mình tự sửa file `.py` → chạy `python controller.py dispatch colab2 script_fixed.py` → Colab #2 tự kéo code mới về chạy lại sau vài giây!
- Train xong → mình chạy `python controller.py shutdown colab2` → Colab #2 tự tắt GPU tiết kiệm Compute Units!
