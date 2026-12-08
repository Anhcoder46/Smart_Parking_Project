# Smart Parking — Hệ thống quản lý bãi đỗ xe thông minh tích hợp AI

Hệ thống kiểm soát ra/vào bãi đỗ xe tự động ứng dụng **Thị giác máy tính (AI)**, **IoT phần cứng nhúng (ESP32-S3 CAM & Arduino Uno R3)** và **Web Dashboard thời gian thực (React + Node.js + Supabase)**.

Hệ thống hoạt động theo mô hình **1 cổng — 2 camera chuyên biệt** (Camera 1 quét khuôn mặt người lái, Camera 2 quét biển số xe) và **xác thực theo phiên gửi xe** (*session-based*), giúp chống trộm xe hiệu quả mà không cần phát thẻ từ hay yêu cầu khách đăng ký tài khoản trước.

---

## Tính năng nổi bật

- **Nhận diện biển số Việt Nam tự động:** Kết hợp **Ultralytics YOLO26n** và **FastPlateOCR** (`cct-s-v1-global-model`) cùng cơ chế bỏ phiếu đa khung hình (*multi-frame voting*) giúp đọc ổn định cả biển số 1 dòng và 2 dòng.
- **Đối chiếu khuôn mặt chống trộm theo phiên (`FACE_MISMATCH`):** Sử dụng **OpenCV YuNet + SFace** (so khớp khoảng cách Cosine).
  - **Lúc vào:** Chụp và lưu khuôn mặt người lái gắn liền với biển số vào phiên gửi xe đang mở (`status = active`).
  - **Lúc ra:** Tự động nhận diện biển số đang gửi trong bãi, đối chiếu khuôn mặt lúc ra với ảnh lúc vào. Nếu khớp → tự động mở barie và đóng phiên; nếu lệch → **giữ barie đóng**, **kích hoạt còi báo động 5 giây**, ghi log cảnh báo và lưu ảnh người lạ để đối chiếu song song.
- **Bù sáng thích ứng (Adaptive Low-Light Enhancement):** Tự động tăng sáng (Gamma + CLAHE) khi môi trường thiếu sáng hoặc ngược sáng.
- **Tự động dò lại IP Camera ESP32-S3 (`camera_discovery.py`):** Khi router cấp lại IP DHCP, máy trạm tự khôi phục luồng qua mDNS (`parking-cam-entry.local`, `parking-cam-exit.local`) → ARP theo MAC → quét subnet `/24`.
- **Điều khiển phần cứng thời gian thực:** Arduino Uno R3 giao tiếp UART (`115200 baud`, lập trình non-blocking bằng `millis()`) điều khiển thanh chắn Servo (mở 90° tự đóng sau 5 giây) và còi Buzzer 5V. Hỗ trợ điều khiển thủ công từ xa ngay trên Web Dashboard (`Mở thử 5s`, `Đóng`, `Thử cảnh báo`).
- **Web Dashboard quản trị & đồng bộ Realtime:**
  - **Tổng quan bãi đỗ:** Theo dõi sức chứa, chỗ trống khả dụng, số xe trong bãi, lượt vào/ra trong ngày và danh sách sự kiện mới nhất.
  - **Trạm kiểm soát trực tiếp:** Xem luồng 2 camera trực tiếp từ xa qua **Python Bridge + Cloudflare Tunnel** (tự đồng bộ URL lên Supabase không cần redeploy), trạng thái barie, ảnh đối chiếu vào ↔ ra và dòng sự kiện trực tiếp.
  - **Nhật ký hoạt động:** Tra cứu theo biển số, khoảng thời gian, lọc nhanh (`Tất cả`, `Xe vào`, `Xe ra`, `Cảnh báo`), ngăn chi tiết đối chiếu 2 ảnh phóng to.
  - **Hỗ trợ đầy đủ Desktop & Mobile Responsive** (thanh điều hướng dưới đáy cho điện thoại).
  - **Bảo mật dữ liệu:** Xác thực quản trị viên qua Supabase Auth (`app_metadata.role = admin`), phân quyền RLS và lưu ảnh trong Storage bucket riêng tư (`parking-images`) chỉ cấp **Signed URL tạm thời**.

---

## Kiến trúc hệ thống

```text
[2x ESP32-S3 CAM (Wi-Fi MJPEG)] ──► [Python Edge AI (main.py / dual_camera.py)]
                                        │  • YOLO26n + FastPlateOCR (Biển số)
                                        │  • OpenCV YuNet + SFace (Khuôn mặt)
                                        │  • HTTP Bridge (:5055)
                                        ├──► UART (115200 baud) ──► [Arduino Uno R3 + Servo Barie + Buzzer]
                                        ├──► Cloudflare Tunnel ──► [Web Dashboard (React / Vercel)]
                                        └──► HTTPS Service Role ──► [Supabase (PostgreSQL + Storage + Realtime)]
                                                                         ▲
                                                                         │
                                                           [Node.js Express API (Render)]
```

---

## Công nghệ sử dụng

| Lớp hệ thống | Công nghệ |
| :--- | :--- |
| **AI & Edge Processing** | Python 3.11+, Ultralytics YOLO26n, FastPlateOCR, OpenCV (YuNet, SFace, CLAHE), ONNX Runtime, PySerial |
| **Phần cứng IoT** | 2× ESP32-S3 CAM (MJPEG + mDNS), Arduino Uno R3, Động cơ Servo (SG90/MG90S), Còi Buzzer 5V |
| **Backend API** | Node.js (>= 20), Express 4, `@supabase/supabase-js` (triển khai trên Render) |
| **Frontend Dashboard** | React 18, Vite 5, Tailwind CSS, Lucide Icons (triển khai trên Vercel) |
| **Database & Cloud** | Supabase (PostgreSQL, Auth, RLS, Private Storage + Signed URL, Realtime), Cloudflare Tunnel |

---

## Cấu trúc thư mục

```text
Smart_Parking_Project/
├── main.py                        # Điểm khởi chạy chính hệ thống AI 1 cổng - 2 camera
├── dual_camera.py                 # Pipeline xử lý song song khuôn mặt + biển số, Supabase & Arduino
├── recognition_logic.py           # Logic nhận diện biển số (YOLO/OCR/voting) & xác thực khuôn mặt
├── camera_stream.py               # Đọc luồng MJPEG đa luồng, tự kết nối lại khi rớt mạng
├── camera_discovery.py            # Tự động dò IP ESP32-S3 CAM qua mDNS / ARP / quét LAN
├── barrier_bridge.py              # HTTP Bridge (:5055) cấp luồng /stream, /snapshot và lệnh barie
├── config.py                      # Cấu hình tập trung đọc từ .env
├── start_edge_tunnel.ps1          # Chạy Cloudflare Tunnel & tự đồng bộ URL lên Supabase
├── train_yolo26_plate.py          # Script huấn luyện model YOLO26 phát hiện biển số
├── benchmark_eval.py              # Đánh giá tốc độ và độ chính xác các mô hình AI
├── arduino/
│   ├── barrier_controller/        # Firmware Arduino Uno R3 điều khiển Servo & Buzzer qua UART
│   └── esp32_s3_camera/           # Firmware ESP32-S3 CAM phát luồng MJPEG & quảng bá mDNS
├── models/
│   ├── yunet.onnx                 # Model phát hiện khuôn mặt YuNet
│   └── sface.onnx                 # Model trích xuất & so khớp khuôn mặt SFace
├── dashboard/
│   ├── frontend/                  # Ứng dụng React + Vite + Tailwind CSS (Vercel)
│   ├── backend/                   # Máy chủ API Express + JWT Admin Auth (Render)
│   └── database/
│       ├── setup/                 # Các script SQL khởi tạo bảng, view, RPC, RLS, Storage
│       └── maintenance/           # Script kiểm tra & dọn dẹp dữ liệu
├── docs/
│   ├── DEPLOY_VERCEL_RENDER.md    # Hướng dẫn triển khai Frontend (Vercel) & Backend (Render)
│   └── BENCHMARK_REPORT.md        # Báo cáo đo đạc hiệu năng mô hình AI
└── tests/                         # Unit tests cho nhận diện, camera discovery & ảnh lối ra
```

---

## Kết nối phần cứng (Arduino Uno R3)

Firmware nằm tại `arduino/barrier_controller/barrier_controller.ino` (`115200 baud`, kết thúc lệnh bằng `\n`):

| Linh kiện | Chân kết nối trên Arduino Uno R3 | Ghi chú |
| :--- | :--- | :--- |
| **Servo Barie (SG90/MG90S)** | Tín hiệu → `D9`, Nguồn → `5V`, GND → `GND` | Khuyến nghị cấp nguồn 5V ngoài (≥ 1A) và nối chung GND |
| **Còi Buzzer chủ động 5V** | Chân `(+)` → `D8`, Chân `(-)` → `GND` | Kêu liên tục 5 giây khi có lệnh `ALERT_BEEP` / `ALARM` |
| **Giao tiếp máy trạm** | Cổng USB UART (`115200 baud`) | Nhận `OPEN_BARRIER`, `CLOSE_BARRIER`, `ALERT_BEEP`, `STOP_BEEP`, `STATUS` |

---

## Hướng dẫn cài đặt & khởi chạy

### 1. Khởi tạo cơ sở dữ liệu Supabase
1. Tạo dự án mới trên [Supabase](https://supabase.com/).
2. Mở **SQL Editor** và chạy lần lượt các file trong `dashboard/database/setup/`:
   - `01_tables_setup.sql`
   - `02_views_setup.sql`
   - `04_supporting_objects.sql`
   - `03_storage_buckets.sql`
   - `05_exit_face_evidence.sql`
3. Trong **Authentication → Users**, tạo tài khoản quản trị viên và đặt `app_metadata` là `{"role": "admin"}`.

### 2. Cấu hình biến môi trường (`.env`)
Sao chép các file mẫu và điền thông tin tương ứng (không commit file `.env` thật):

- **Thư mục gốc (`.env` từ `.env.example`):**
  - `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`
  - `CAMERA_1_URL`, `CAMERA_2_URL`, `ARDUINO_COM_PORT=auto`
  - `BARRIER_BRIDGE_PORT=5055`, `BARRIER_BRIDGE_TOKEN`
- **Backend (`dashboard/backend/.env` từ `dashboard/backend/.env.example`):**
  - `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`
  - `PORT=5000`, `FRONTEND_ORIGINS`, `BARRIER_BRIDGE_URL`, `BARRIER_BRIDGE_TOKEN`
- **Frontend (`dashboard/frontend/.env` từ `dashboard/frontend/.env.example`):**
  - `VITE_API_URL`, `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, `VITE_AI_STREAM_URL`

### 3. Chạy trạm AI Python & Cloudflare Tunnel (Máy trạm)
Cài đặt thư viện Python (khuyến nghị dùng môi trường ảo `.venv`):

```powershell
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
```

Mở **2 cửa sổ terminal song song** tại thư mục gốc:

```powershell
# Cửa sổ 1: Chạy hệ thống AI + cầu nối camera/barie (:5055)
python main.py --headless
# (Hoặc bỏ --headless nếu muốn mở cửa sổ OpenCV xem trực tiếp trên máy trạm)
```

```powershell
# Cửa sổ 2: Mở Cloudflare Tunnel & tự đồng bộ URL HTTPS lên Supabase cho Web Dashboard
.\start_edge_tunnel.ps1
```

### 4. Chạy Web Dashboard ở môi trường Local
Tại thư mục `dashboard/`:

```bash
npm install
npm run dev
```

- **Frontend:** `http://localhost:5173`
- **Backend API:** `http://localhost:5000` (kiểm tra tại `http://localhost:5000/health`)

---

## API chính

### Backend REST API (`/api` — yêu cầu JWT Admin)
| Phương thức | Endpoint | Mô tả |
| :--- | :--- | :--- |
| `GET` | `/health` | Kiểm tra trạng thái hoạt động của máy chủ API |
| `GET` | `/api/dashboard` | Thống kê sức chứa, lượt xe trong ngày và nhật ký gần đây |
| `GET` | `/api/gate/live-state` | Trạng thái trạm kiểm soát trực tiếp, ảnh quét mới nhất & URL stream |
| `GET` | `/api/gate/barrier-status` | Trạng thái kết nối cầu nối phần cứng Arduino |
| `POST` | `/api/gate/barrier-command` | Gửi lệnh điều khiển barie (`open`, `close`, `alert`) |
| `GET` | `/api/activity-logs` | Tra cứu, lọc và phân trang nhật ký hoạt động kèm Signed URL ảnh |

### Python Bridge Endpoints (cổng `5055`)
- `GET /health/cameras` — Trạng thái trực tuyến của 2 camera ESP32-S3 CAM
- `GET /stream/face`, `GET /stream/plate` — Luồng MJPEG trực tiếp
- `GET /snapshot/face`, `GET /snapshot/plate` — Ảnh chụp khung hình mới nhất (fallback cho trình duyệt di động)
- `GET /status`, `POST /command` — Truy vấn & điều khiển Arduino (xác thực qua header `X-Bridge-Token`)

---

## Tài liệu tham khảo thêm

- Hướng dẫn triển khai Production lên **Vercel & Render**: [`docs/DEPLOY_VERCEL_RENDER.md`](docs/DEPLOY_VERCEL_RENDER.md)
- Báo cáo đo đạc và so sánh các mô hình AI: [`docs/BENCHMARK_REPORT.md`](docs/BENCHMARK_REPORT.md)
- Hướng dẫn chi tiết cấu hình Dashboard: [`dashboard/README.md`](dashboard/README.md)
