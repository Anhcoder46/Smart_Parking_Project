# Hướng dẫn Deploy PARK-AI lên Render (Backend), Vercel (Frontend) & Cloudflare Tunnel (Edge PC)

## 1. Kiến trúc triển khai

```text
[Trình duyệt quản trị] ──HTTPS──▶ [Vercel: React/Vite Frontend]
         │                                     │
         ├── Realtime + Auth ─────────▶ [Supabase Cloud]
         │                                     ▲
         ├── REST API (/api/*) ───────▶ [Render: Node/Express Backend]
         │                                     │ (HTTPS + X-Bridge-Token)
         └── Live Camera MJPEG ───────▶ [Cloudflare Tunnel (HTTPS)]
                                               │
                                    [Máy trạm Edge PC: main.py + barrier_bridge.py]
                                      ├── ESP32-CAM 1 (Face) & CAM 2 (Plate)
                                      └── Arduino Barie/Còi (USB-Serial COM)
```

---

## 2. Deploy Backend lên Render

1. Đăng nhập [Render](https://dashboard.render.com) → **New + → Web Service** (hoặc **Blueprint** dùng `render.yaml` ở thư mục gốc).
2. Chọn repo GitHub `Anhcoder46/Smart_Parking_Project` với cấu hình:
   - **Root Directory:** `dashboard/backend`
   - **Runtime:** `Node`
   - **Build Command:** `npm install`
   - **Start Command:** `npm start`
   - **Health Check Path:** `/health`
   - **Plan:** `Free` (hoặc `Starter`)
3. Khai báo **Environment Variables** trên Render (không cần đặt `PORT`):
   - `NODE_ENV=production`
   - `SUPABASE_URL=<URL dự án Supabase>`
   - `SUPABASE_ANON_KEY=<Publishable / Anon key>`
   - `SUPABASE_SERVICE_ROLE_KEY=<Service role key — chỉ đặt trên Render>`
   - `FRONTEND_ORIGINS=http://localhost:5173` *(cập nhật thêm URL Vercel ngay ở Bước 4)*
   - `BARRIER_BRIDGE_URL=<URL HTTPS Cloudflare Tunnel từ Bước 5>`
   - `BARRIER_BRIDGE_TOKEN=<giá trị BARRIER_BRIDGE_TOKEN trong file .env máy trạm>`
4. Sau khi deploy xong, kiểm tra `https://<render-app>.onrender.com/health` trả về `{"ok":true,"service":"park-ai-api",...}`.

---

## 3. Deploy Frontend lên Vercel

1. Đăng nhập [Vercel](https://vercel.com/new) → **Import** repo `Anhcoder46/Smart_Parking_Project`.
2. Thiết lập Project Settings:
   - **Root Directory:** `dashboard/frontend`
   - **Framework Preset:** `Vite`
   - **Build Command:** `npm run build`
   - **Output Directory:** `dist`
3. Khai báo **Environment Variables** trên Vercel (tuyệt đối KHÔNG đưa `SUPABASE_SERVICE_ROLE_KEY` lên Vercel):
   - `VITE_API_URL=https://<render-app>.onrender.com` *(không có `/` ở cuối)*
   - `VITE_SUPABASE_URL=<URL dự án Supabase>`
   - `VITE_SUPABASE_ANON_KEY=<Publishable / Anon key>`
   - `VITE_AI_STREAM_URL=<URL HTTPS Cloudflare Tunnel từ Bước 5>`
4. Bấm **Deploy** để nhận domain: `https://<ten-du-an>.vercel.app`.

---

## 4. Đồng bộ CORS (Render) & Auth URL (Supabase)

1. Vào **Render → Environment Variables**, cập nhật:
   - `FRONTEND_ORIGINS=https://<ten-du-an>.vercel.app,http://localhost:5173` *(không có `/` ở cuối)*
   - Lưu để Render tự redeploy.
2. Vào **Supabase Dashboard → Authentication → URL Configuration**:
   - **Site URL:** `https://<ten-du-an>.vercel.app`
   - **Redirect URLs:** thêm `https://<ten-du-an>.vercel.app/**`.

---

## 5. Kết nối Camera Live & Barie từ Máy Trạm (Cloudflare Tunnel — Tự động đồng bộ)

1. Mở terminal tại thư mục gốc dự án trên máy trạm và chạy AI + cầu nối phần cứng:
   ```powershell
   .\.venv\Scripts\python.exe main.py --headless
   ```
2. Mở một terminal khác tại thư mục gốc và chạy script Tunnel:
   ```powershell
   .\start_edge_tunnel.ps1
   ```
   - **Quick Tunnel (mặc định, 0 đồng):** Script tự bắt URL `https://<random>.trycloudflare.com` mới và **tự động đồng bộ lên Supabase** (`action_type = EDGE_TUNNEL_SYNC` trong `system_logs`).
   - **Render Backend & Vercel Frontend** tự động lấy URL mới nhất qua API & Realtime trong vài giây — **không cần sửa biến môi trường hay Redeploy Vercel/Render** mỗi khi tắt/bật lại máy trạm.
   - **Named Tunnel (tùy chọn):** Nếu đã tạo Named Tunnel trên Cloudflare Zero Trust, đặt `CLOUDFLARE_TUNNEL_TOKEN=<token>` và `EDGE_TUNNEL_PUBLIC_URL=https://<domain>` vào `.env` ở thư mục gốc rồi chạy lại `.\start_edge_tunnel.ps1`.

---

## 6. Danh sách kiểm tra sau triển khai

- [ ] Mở `https://<ten-du-an>.vercel.app` và đăng nhập bằng tài khoản admin (`app_metadata.role = admin`).
- [ ] Trang **Tổng quan** & **Nhật ký hoạt động** tải được dữ liệu từ Render, Console không báo lỗi CORS (`403`) hay `401`.
- [ ] Trạng thái **Realtime & API trực tuyến** màu xanh; quét xe qua `python main.py` thấy dashboard tự cập nhật.
- [ ] Trang **Trạm kiểm soát** hiển thị 2 luồng camera (`/stream/face`, `/stream/plate`) qua HTTPS không bị chặn Mixed Content.
- [ ] Thử bấm **Mở / Đóng / Cảnh báo** barie từ Vercel → Arduino nhận lệnh thật qua Tunnel + `X-Bridge-Token` và trả ACK.
