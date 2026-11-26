# MÃ SƠ ĐỒ CHƯƠNG 3 CHO DRAW.IO (PLANTUML)

Tệp này tổng hợp mã **PlantUML** (`@startuml ... @enduml`) sạch lỗi cho **toàn bộ 8 sơ đồ của Chương 3** (`Hình 3.1` → `Hình 3.8`), khớp 100% với mã nguồn hiện hành (`dual_camera.py`, `config.py`, `barrier_controller.ino`, `dashboard/` và các tệp SQL Supabase).

## Hướng dẫn đưa vào draw.io (app.diagrams.net)
1. Mở [app.diagrams.net](https://app.diagrams.net/) (hoặc draw.io Desktop).
2. Chọn menu **Arrange → Insert → Advanced → PlantUML...** (hoặc **Sắp xếp → Chèn → Nâng cao → PlantUML...**).
3. Dán toàn bộ đoạn mã từ `@startuml` đến `@enduml` của từng hình → bấm **Xem trước** (Preview) → bấm **Chèn** (Insert).
4. Xuất ảnh bằng **File → Export as → PNG...** (chọn **Zoom: 200%–300%**, nền trắng, viền `10px`) để chèn vào `Bao_cao.docx`.

---

## Hình 3.1: Kiến trúc tổng thể bốn lớp của hệ thống bãi đỗ xe hai camera

```plantuml
@startuml
left to right direction
skinparam shadowing false
skinparam backgroundColor white
skinparam defaultFontName Arial
skinparam roundcorner 8

package "Lớp 1: Thiết bị biên (IoT)" as L1 #F9FAFB {
  node "ESP32-S3 CAM (Cổng vào)\nHTTP MJPEG :81/stream\nCấu hình sáng :80/control" as C1
  node "ESP32-S3 CAM (Cổng ra)\nHTTP MJPEG :81/stream\nCấu hình sáng :80/control" as C2
  node "Arduino Uno R3\nUART 115200 baud (millis)\n1 Servo (D9) + 1 Buzzer (D8)\nLệnh: OPEN | CLOSE | ALARM" as MCU
}

package "Lớp 2: Xử lý AI tại máy trạm (Python)" as L2 #EEF4FF {
  rectangle "Thu nhận đa luồng\nLatestFrameCamera (entry/exit)\nBUFFER = 1 | Timeout 5000 ms\nSharedFrames (threading.Lock)" as CAP
  rectangle "Đường ống Thị giác AI\nBù sáng Adaptive Gamma + CLAHE\nYOLO26n (fine-tune biển số)\nFastPlateOCR + Regex + Vote Lock\nYuNet + SFace ONNX (Cos <= 0,637)" as AI
  rectangle "GateProcessor & Điều phối\nThành viên / Khách vãng lai\nChống lặp Cooldown 10s\nKhóa serial_lock | Fail-Safe" as GATE
  CAP --> AI
  AI --> GATE
}

package "Lớp 3: Dữ liệu đám mây (Supabase)" as L3 #FFF8E7 {
  database "PostgreSQL + RLS\n5 bảng | 1 View | 2 RPC ACID" as DB
  database "Supabase Storage (Riêng tư)\nface-id-images | parking-images\nSigned URL 3600s" as ST
  rectangle "Supabase Auth & Realtime\nJWT role='admin'\nWebSocket WAL" as RT
}

package "Lớp 4: Ứng dụng quản trị" as L4 #E6F4EA {
  rectangle "Backend Node.js + Express\nMiddleware requireAdmin (JWT)\nGiữ khóa service_role\nGET /api/dashboard, /api/history\nPATCH /api/settings (501)" as API
  rectangle "Web Dashboard (React 18 + Vite)\nSức chứa suy ra từ phiên\nQuản lý thành viên & Face ID\nLịch sử & Cảnh báo Realtime" as UI
  UI <--> API : REST + Bearer JWT
}

C1 --> CAP : HTTP Stream
C2 --> CAP : HTTP Stream
GATE --> MCU : UART 115200\nOPEN / ALARM
GATE <--> DB : REST / RPC\ncheck_in / check_out
GATE <--> ST : Upload / Read ảnh
API <--> DB : SQL / Query
API <--> ST : Signed URL 3600s
RT --> UI : WebSocket Push
@enduml
```

---

## Hình 3.2: Sơ đồ Use Case tổng quát của hệ thống

```plantuml
@startuml
left to right direction
skinparam shadowing false
skinparam backgroundColor white
skinparam packageStyle rectangle
skinparam actorStyle stick
skinparam defaultFontName Arial

actor "Quản trị viên\n(Admin)" as Admin
actor "Hệ thống Camera 1\n(Cổng vào)" as Cam1
actor "Hệ thống Camera 2\n(Cổng ra)" as Cam2
actor "Supabase\n(DB / Auth / Storage)" as DB
actor "Arduino Uno R3\n(Servo / Buzzer)" as MCU

rectangle "Hệ thống Bãi đỗ xe Thông minh (Smart Parking AI)" {
  usecase "Đăng nhập hệ thống\n(Supabase Auth JWT)" as UC_Login
  usecase "Quản lý thành viên\n& ảnh Face ID" as UC_Members
  usecase "Giám sát bãi đỗ,\nnhật ký & cảnh báo" as UC_Monitor

  usecase "Kiểm soát xe VÀO\n(Thành viên / Khách)" as UC_Entry
  usecase "Kiểm soát xe RA\n& Chống trộm" as UC_Exit

  usecase "Phát hiện & đọc biển số\n(YOLO26n + FastPlateOCR)" as UC_Plate
  usecase "Xác thực / chụp khuôn mặt\n(YuNet + SFace ONNX)" as UC_Face
  usecase "Ghi / đóng phiên gửi xe\n(RPC check_in / check_out)" as UC_Session
  usecase "Điều khiển mở barie\n(OPEN qua UART)" as UC_Open
  usecase "Bật còi & ghi cảnh báo\n(ALARM / FACE_MISMATCH)" as UC_Alarm
}

Admin -- UC_Login
Admin -- UC_Members
Admin -- UC_Monitor

Cam1 -- UC_Entry
Cam2 -- UC_Exit

UC_Entry ..> UC_Plate : <<include>>
UC_Entry ..> UC_Face : <<include>>
UC_Entry ..> UC_Session : <<include>>
UC_Entry ..> UC_Open : <<include>>
UC_Alarm ..> UC_Entry : <<extend>>

UC_Exit ..> UC_Plate : <<include>>
UC_Exit ..> UC_Face : <<include>>
UC_Exit ..> UC_Session : <<include>>
UC_Exit ..> UC_Open : <<include>>
UC_Alarm ..> UC_Exit : <<extend>>

UC_Session -- DB
UC_Login -- DB
UC_Open -- MCU
UC_Alarm -- MCU

note bottom of UC_Open
  Phạm vi hiện hành: Chưa bao gồm Use Case
  thu phí/hóa đơn hoặc mở cổng thủ công,
  tắt còi từ Web Dashboard.
end note
@enduml
```

---

## Hình 3.3: Biểu đồ tuần tự xử lý phương tiện tại cổng vào

```plantuml
@startuml
autonumber
skinparam shadowing false
skinparam backgroundColor white
skinparam defaultFontName Arial

participant "ESP32-S3 CAM\n(Cổng vào)" as Cam1
participant "Python AI\n(GateProcessor entry)" as AI
database "Supabase\n(DB / Storage / RPC)" as DB
participant "Arduino Uno R3\n(Servo D9 / Buzzer D8)" as MCU

Cam1 -> AI : Luồng HTTP MJPEG (640x480)
AI -> AI : Bù sáng thích ứng -> YOLO26n -> FastPlateOCR -> Vote Lock
AI -> DB : _check_registered_user(license_plate)
DB --> AI : Hồ sơ (is_active) hoặc Không tồn tại (Khách)

alt Tài khoản thành viên bị khóa (is_active = false)
  AI -> MCU : Gửi lệnh ALARM (115200 baud)
  MCU --> AI : ACK (OK:ALERT_BEEP) - Giữ đóng & còi 5s
else Thành viên hợp lệ (is_active = true) & có đúng 1 khuôn mặt
  AI -> DB : Tải ảnh mẫu Face ID (bucket face-id-images)
  DB --> AI : Ảnh khuôn mặt mẫu
  AI -> AI : YuNet + SFace tính Cosine Distance (ngưỡng <= 0,637)
  alt Khớp khuôn mặt (MATCH)
    AI -> DB : Upload ảnh mặt (parking-images) + RPC parking_check_in
    DB --> AI : Trả về session_id, time_in
    AI -> MCU : Gửi lệnh OPEN (115200 baud)
    MCU --> AI : ACK (OK:OPEN_BARRIER) - Servo 90° (3s) & bíp 150ms
  else Sai khuôn mặt (FACE_MISMATCH)
    AI -> DB : Insert system_logs (action_type = 'FACE_MISMATCH')
    AI -> MCU : Gửi lệnh ALARM (115200 baud)
    MCU --> AI : ACK (OK:ALERT_BEEP) - Giữ đóng & còi 5s
  end
else Khách vãng lai (chưa có hồ sơ) & có đúng 1 khuôn mặt
  AI -> AI : _capture_entry_face (cắt ảnh mặt + JPEG 90%)
  AI -> DB : Upload ảnh mặt (parking-images) + RPC parking_check_in
  DB --> AI : Trả về session_id, time_in
  AI -> MCU : Gửi lệnh OPEN (115200 baud)
  MCU --> AI : ACK (OK:OPEN_BARRIER) - Servo 90° (3s) & bíp 150ms
else Chưa thấy mặt / Đầy bãi / Trùng phiên / Lỗi DB
  AI -> AI : Fail-Safe: giữ barie ĐÓNG, không gửi lệnh OPEN
end
@enduml
```

---

## Hình 3.4: Biểu đồ tuần tự xác thực khuôn mặt và cảnh báo tại cổng ra

```plantuml
@startuml
autonumber
skinparam shadowing false
skinparam backgroundColor white
skinparam defaultFontName Arial

participant "ESP32-S3 CAM\n(Cổng ra)" as Cam2
participant "Python AI\n(GateProcessor exit)" as AI
database "Supabase\n(DB / Storage / RPC)" as DB
participant "Arduino Uno R3\n(Servo D9 / Buzzer D8)" as MCU

Cam2 -> AI : Luồng HTTP MJPEG (640x480)
AI -> AI : Bù sáng thích ứng -> YOLO26n -> FastPlateOCR -> Vote Lock
AI -> DB : _find_active_session(license_plate)
DB --> AI : Trả phiên active (face_image_path) hoặc null

alt Không tìm thấy phiên đang mở (NO_ACTIVE_SESSION)
  AI -> MCU : Gửi lệnh ALARM (115200 baud)
  MCU --> AI : ACK (OK:ALERT_BEEP) - Giữ đóng & còi 5s
else Có phiên active nhưng thiếu/nhiều khuôn mặt (NO_FACE / MULTIPLE_FACES)
  AI -> AI : Trạng thái WAITING_FACE, giữ barie ĐÓNG
else Có phiên active và phát hiện đúng 1 khuôn mặt
  AI -> DB : Tải ảnh khuôn mặt lúc vào (parking-images)
  DB --> AI : Ảnh khuôn mặt tham chiếu phiên
  AI -> AI : YuNet + SFace tính Cosine Distance
  alt Khớp khuôn mặt (Cosine Distance <= 0,637)
    AI -> DB : Gọi RPC parking_check_out(license_plate)
    DB --> AI : Đóng phiên (status = 'completed', duration_seconds)
    AI -> MCU : Gửi lệnh OPEN (115200 baud)
    MCU --> AI : ACK (OK:OPEN_BARRIER) - Servo 90° (tự đóng sau 3s)
  else Sai khuôn mặt (FACE_MISMATCH - Nghi ngờ trộm xe)
    AI -> DB : Insert system_logs (action_type = 'FACE_MISMATCH')
    AI -> MCU : Gửi lệnh ALARM (115200 baud)
    MCU --> AI : ACK (OK:ALERT_BEEP) - Giữ đóng & còi 5s
  end
end
@enduml
```

---

## Hình 3.5: Luồng xử lý song song đa luồng hai camera trong `dual_camera.py`

```plantuml
@startuml
top to bottom direction
skinparam shadowing false
skinparam backgroundColor white
skinparam defaultFontName Arial
skinparam roundcorner 8

package "Cổng vào (direction = 'entry')" as Entry #F9FAFB {
  rectangle "Luồng đọc Camera 1\nLatestFrameCamera (entry-frame-reader)\nCAP_PROP_BUFFERSIZE = 1\nTimeout 5000 ms | Reconnect 2s" as E1
  rectangle "Luồng xử lý AI Cổng vào\ncamera-entry (GateProcessor)\nBù sáng -> YOLO26n -> FastPlateOCR\n-> YuNet + SFace -> Supabase -> UART" as E2
  E1 --> E2 : snapshot(last_seq)
}

package "Tài nguyên dùng chung có khóa đồng bộ" as Shared #FFF8E7 {
  rectangle "Khóa mô hình AI (Thread-Safe)\nMODEL_LOCK (YOLO26n)\nOCR_LOCK (FastPlateOCR)\nFACE_LOCK (YuNet + SFace)" as LOCKS
  database "Supabase Cloud Client\nPostgreSQL | Storage | RPC" as SB
  rectangle "Cổng Serial Arduino (serial_lock)\nUART 115200 baud | ACK timeout 1s" as SER
}

package "Cổng ra (direction = 'exit')" as Exit #F9FAFB {
  rectangle "Luồng đọc Camera 2\nLatestFrameCamera (exit-frame-reader)\nCAP_PROP_BUFFERSIZE = 1\nTimeout 5000 ms | Reconnect 2s" as X1
  rectangle "Luồng xử lý AI Cổng ra\ncamera-exit (GateProcessor)\nBù sáng -> YOLO26n -> FastPlateOCR\n-> Tìm phiên active -> SFace -> UART" as X2
  X1 --> X2 : snapshot(last_seq)
}

storage "SharedFrames (threading.Lock)\nLưu frames['entry'] & frames['exit'] mới nhất" as SF #EEF4FF
rectangle "Luồng chính (Main UI Thread)\nsnapshot() -> Ghép 2 khung 640x480 (np.hstack)\nVẽ HUD (Stream FPS, UI FPS, Verdict) -> cv2.imshow" as UI #E6F4EA

E2 <--> LOCKS
X2 <--> LOCKS
E2 <--> SB
X2 <--> SB
E2 --> SER
X2 --> SER

E2 --> SF : put('entry', frame)
X2 --> SF : put('exit', frame)
SF --> UI : snapshot()
@enduml
```

---

## Hình 3.6: Lưu đồ thuật toán kiểm soát cổng ra và rẽ nhánh cảnh báo an ninh

```plantuml
@startuml
top to bottom direction
skinparam shadowing false
skinparam backgroundColor white
skinparam defaultFontName Arial
skinparam roundcorner 8

rectangle "Bắt đầu: Nhận frame Camera 2 (Cổng ra, 640x480)" as S #EEF4FF
hexagon "Đang trong Cooldown 10s\nhoặc xe chưa rời khung?" as CD #FFF3CD
rectangle "Giữ khung hình kết quả gần nhất\n(Chống xử lý lặp lượt xe)" as KEEP #F3F4F6
rectangle "Bù sáng thích ứng\nenhance_low_light_frame" as LL
rectangle "YOLO26n (conf >= 0,20) + FastPlateOCR\nChuẩn hóa | STRICT_PLATE_REGEX | Vote Lock" as AI
hexagon "Biển số hợp lệ?" as PV #FFF3CD
rectangle "Trạng thái IDLE\nChờ phương tiện mới" as IDLE #F3F4F6
rectangle "Tra cứu phiên đang mở\n_find_active_session (Supabase)" as SESS
hexagon "Tồn tại phiên active\ntrong parking_sessions?" as HAS #FFF3CD
rectangle "NO_ACTIVE_SESSION\nGửi ALARM tới Arduino Uno R3\nGiữ barie đóng | Còi 5s | Cooldown 10s" as NOACT #FCE8E6
hexagon "YuNet phát hiện đúng\n1 khuôn mặt?" as FACE #FFF3CD
rectangle "WAITING_FACE\nGiữ barie đóng | Chờ người lái nhìn camera" as WAIT #FFF8E7
rectangle "Tải ảnh lúc vào (parking-images)\nSFace tính Cosine Distance" as SFACE
hexagon "Cosine Distance <= 0,637?" as MATCH #FFF3CD
rectangle "XÁC THỰC HỢP LỆ (ACCEPTED)\n1. Gọi RPC parking_check_out\n2. Gửi OPEN tới Arduino Uno R3 (Servo 90° trong 3s)\n3. Kích hoạt Cooldown 10s" as OK #E6F4EA
rectangle "CẢNH BÁO XÂM NHẬP (FACE_MISMATCH)\n1. Ghi system_logs (action_type = 'FACE_MISMATCH')\n2. Gửi ALARM tới Arduino Uno R3 (Giữ đóng, còi 5s)\n3. Kích hoạt Cooldown 10s & đẩy Realtime Dashboard" as ALERT #FCE8E6

S --> CD
CD --> KEEP : Có
CD --> LL : Không
LL --> AI
AI --> PV
PV --> IDLE : Không
PV --> SESS : Có
SESS --> HAS
HAS --> NOACT : Không
HAS --> FACE : Có
FACE --> WAIT : Không\n(NO_FACE / MULTIPLE)
FACE --> SFACE : Có
SFACE --> MATCH
MATCH --> OK : Có (MATCH)
MATCH --> ALERT : Không (MISMATCH)
@enduml
```

---

## Hình 3.7: Sơ đồ thực thể liên kết (ERD) cơ sở dữ liệu Supabase

```plantuml
@startuml
skinparam shadowing false
skinparam backgroundColor white
skinparam defaultFontName Arial
skinparam linetype ortho
hide circle

entity "registered_users" as registered_users {
  * id : uuid <<PK>>
  --
  full_name : text
  email : text
  phone : text
  license_plate : text <<UK>>
  face_image_url : text
  face_image_path : text
  face_image_bucket : text
  is_active : boolean
  created_at : timestamptz
  updated_at : timestamptz
}

entity "parking_sessions" as parking_sessions {
  * id : uuid <<PK>>
  --
  license_plate : text
  recognized_name : text
  face_image_path : text
  time_in : timestamptz
  time_out : timestamptz
  status : text
  plate_confidence : numeric
  entry_face_confidence : numeric
  exit_face_confidence : numeric
  duration_seconds : bigint
  created_at : timestamptz
}

entity "parking_logs" as parking_logs {
  * id : bigint <<PK>>
  --
  session_id : uuid <<FK>>
  face_match_user_id : uuid <<FK>>
  direction : text
  license_plate : text
  recognized_name : text
  face_match : boolean
  plate_confidence : numeric
  face_confidence : numeric
  is_authorized : boolean
  image_path : text
  created_at : timestamptz
}

entity "system_logs" as system_logs {
  * id : bigint <<PK>>
  --
  action_type : text
  description : text
  created_at : timestamptz
}

entity "parking_settings" as parking_settings {
  * id : boolean <<PK>>
  --
  max_capacity : integer
  updated_at : timestamptz
}

entity "current_parked_vehicles_VIEW" as current_parked_vehicles_VIEW {
  license_plate : text
  direction : text
  created_at : timestamptz
}

registered_users ||--o{ parking_logs : "face_match_user_id (FK)"
parking_sessions ||--o{ parking_logs : "session_id (FK)"
registered_users |o..o{ parking_sessions : "license_plate (logic)"
parking_logs ||..|| current_parked_vehicles_VIEW : "suy ra từ log hợp lệ"
@enduml
```

---

## Hình 3.8: Luồng đồng bộ dữ liệu thời gian thực (Realtime) với Web Dashboard

```plantuml
@startuml
left to right direction
skinparam shadowing false
skinparam backgroundColor white
skinparam defaultFontName Arial
skinparam roundcorner 8

rectangle "1. Python AI Engine\ndual_camera.py (service_role)\n- Upload ảnh mặt -> parking-images\n- RPC parking_check_in / check_out\n- Insert system_logs (FACE_MISMATCH)" as AI #EEF4FF

database "2. Supabase PostgreSQL\nCập nhật ACID:\nparking_sessions\nparking_logs\nsystem_logs\nPublication: supabase_realtime" as DB #FFF8E7

rectangle "3. Supabase Realtime\nWebSocket WAL Push:\n- Kênh parking-live-dashboard\n  (sessions *, logs INSERT)\n- Kênh system-notifications\n  (system_logs INSERT)" as RT #F3E8FF

rectangle "4. Express Backend\nMiddleware requireAdmin (JWT)\n- 6 truy vấn song song\n- Tạo Signed URL (3600s)\n  từ bucket parking-images" as API #E6F4EA

rectangle "5. Web Dashboard (React 18 + Vite)\n- Debounce 250 ms\n- Cập nhật số xe đang gửi & chỗ trống\n- Làm mới bảng lịch sử & ảnh Signed URL\n- Hiện cảnh báo FACE_MISMATCH\n- Polling dự phòng 15s (backoff)" as UI #E6F4EA

AI --> DB : RPC / Insert
DB --> RT : WAL Events
RT --> UI : WebSocket Push
UI --> API : GET /api/dashboard\n+ Bearer JWT
API <--> DB : SQL + Storage Signed URL
API --> UI : JSON + Signed URL
@enduml
```
