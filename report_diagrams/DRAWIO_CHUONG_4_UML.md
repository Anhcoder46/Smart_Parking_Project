# MÃ SƠ ĐỒ CHƯƠNG 4 CHO DRAW.IO (PLANTUML)

Tệp này tổng hợp mã **PlantUML** (`@startuml ... @enduml`) sạch lỗi cho các **sơ đồ kiến trúc / luồng xử lý / đấu nối phần cứng của Chương 4**, đồng bộ 100% với mã nguồn hiện hành (`dual_camera.py`, `config.py`, `arduino/barrier_controller.ino`, `arduino/esp32_s3_camera/`).

## Hướng dẫn đưa vào draw.io (app.diagrams.net) để chỉnh sửa
1. Mở [app.diagrams.net](https://app.diagrams.net/) (hoặc draw.io Desktop).
2. Chọn menu **`Arrange → Insert → Advanced → PlantUML...`** (hoặc **Sắp xếp → Chèn → Nâng cao → PlantUML...**).
3. Dán toàn bộ đoạn mã từ `@startuml` đến `@enduml` của từng hình → bấm **Xem trước** (Preview) → bấm **Chèn** (Insert).
4. Sau khi chỉnh xong, xuất ảnh bằng **`File → Export as → PNG...`** (chọn **Zoom: 200%–300%**, nền trắng, viền `10px`) rồi chèn vào `Bao_cao.docx`.

> **Phân loại các hình trong Chương 4:**
> - **Hình vẽ bằng draw.io (PlantUML trong tệp này):**
>   - **Hình 4.2:** Pipeline phân tích nhận diện kép biển số và khuôn mặt.
>   - **Hình 4.3 (Sơ đồ đấu nối):** Sơ đồ kết nối và cấp nguồn phần cứng biên (`ESP32-S3 CAM`, `Arduino Uno R3`, `Servo D9`, `Buzzer D8`, nguồn `5V` chung `GND`).
> - **Hình chụp thực tế / chụp màn hình (không vẽ bằng draw.io):**
>   - **Hình 4.1:** Minh họa dữ liệu ảnh biển số và nhãn bounding box trong tập huấn luyện (`datasets/license_plates`).
>   - **Hình 4.4:** Giao diện thực nghiệm luồng camera OpenCV (`1280×480`) ở trạng thái hợp lệ và cảnh báo sai khuôn mặt.
>   - **Hình 4.5:** Giao diện Web Dashboard (`OverviewPage` và `MemberManagement`).

---

## Hình 4.2: Pipeline phân tích nhận diện kép biển số và khuôn mặt

```plantuml
@startuml
top to bottom direction
skinparam shadowing false
skinparam backgroundColor white
skinparam defaultFontName Arial
skinparam roundcorner 8

rectangle "ĐẦU VÀO: ESP32-S3 CAM (HTTP MJPEG :81 | Đồng bộ sáng :80)\nChuẩn hóa khung hình 640x480 (LatestFrameCamera | BUFFER = 1)\nBù sáng thích ứng enhance_low_light_frame (Adaptive Gamma LUT + CLAHE kênh L)" as IN #EEF4FF

package "Nhánh A: Phát hiện & Đọc biển số" as A #F9FAFB {
  rectangle "1. YOLO26n (fine-tune best.pt)\nPhát hiện vùng biển số trên khung 640x480 (conf >= 0,20)" as A1
  rectangle "2. Tiền xử lý preprocess_for_ocr (OpenCV)\nPhóng to Bicubic (h < 48 hoặc w < 120)\n2 biến thể: RGB gốc & LAB-CLAHE" as A2
  rectangle "3. FastPlateOCR (ONNX | cct-s-v1-global-model)\nĐọc trực tiếp biển 1 dòng & 2 dòng trên CPU\nDừng sớm khi hợp lệ và độ tin cậy >= 0,70" as A3
  rectangle "4. Chuẩn hóa & Chốt biển số\nnormalize_plate | format_vn_plate | STRICT_PLATE_REGEX\nCơ chế Vote Lock (VOTE_LOCK_THRESHOLD = 1)" as A4
  A1 --> A2
  A2 --> A3
  A3 --> A4
}

package "Nhánh B: Phát hiện & Xác thực khuôn mặt" as B #F9FAFB {
  rectangle "1. OpenCV YuNet (models/yunet.onnx)\nPhát hiện khuôn mặt (score >= 0,60)\nKiểm tra duy nhất 1 mặt & căn chỉnh (alignCrop)" as B1
  rectangle "2. OpenCV SFace (models/sface.onnx)\nTrích xuất vector đặc trưng sinh trắc học 128 chiều\nTải & cache ảnh tham chiếu từ Supabase (TTL = 10 s)" as B2
  rectangle "3. Đối chiếu khoảng cách Cosine\nd_cos = 1 - cosine_similarity <= 0,637\nThành viên: so ảnh hồ sơ | Khách ra: so ảnh phiên vào" as B3
  B1 --> B2
  B2 --> B3
}

rectangle "HỢP NHẤT QUYẾT ĐỊNH (GateProcessor) & ĐỐI CHIẾU SUPABASE\nTra cứu registered_users (is_active) & parking_sessions\nGọi RPC parking_check_in / parking_check_out | Lưu Storage | Ghi system_logs" as DEC #FFF8E7

rectangle "XUẤT LỆNH UART 115200 BAUD -> ARDUINO UNO R3 (barrier_controller.ino)\nHợp lệ (ACCEPTED): OPEN_BARRIER / OPEN -> Servo D9 mở 90° (bíp 150 ms), tự đóng sau 3.000 ms\nVi phạm (FACE_MISMATCH / ACCOUNT_LOCKED): ALERT_BEEP / ALARM -> Giữ đóng & Buzzer D8 kêu 5.000 ms" as OUT #E6F4EA

IN --> A1
IN --> B1
A4 --> DEC
B3 --> DEC
DEC --> OUT
@enduml
```

---

## Hình 4.3: Sơ đồ đấu nối phần cứng biên (ESP32-S3 CAM, Arduino Uno R3, Servo và Buzzer)

```plantuml
@startuml
left to right direction
skinparam shadowing false
skinparam backgroundColor white
skinparam defaultFontName Arial
skinparam roundcorner 8

package "Cụm thu nhận hình ảnh (Wi-Fi 2,4 GHz)" as EDGE_CAM #F9FAFB {
  node "ESP32-S3 CAM #1 (Cổng VÀO)\nCAMERA_ROLE_ENTRY | OPI PSRAM\nHTTP :81/stream | :80/control" as CAM1
  node "ESP32-S3 CAM #2 (Cổng RA)\nCAMERA_ROLE_EXIT | OPI PSRAM\nHTTP :81/stream | :80/control" as CAM2
}

cloud "Router Wi-Fi LAN\n2,4 GHz" as WIFI #EEF4FF

node "Máy trạm xử lý AI (Windows / Python)\ndual_camera.py | YOLO26n | FastPlateOCR | YuNet/SFace" as PC #E6F4EA

package "Cụm điều khiển chấp hành (barrier_controller.ino)" as ACT #F9FAFB {
  node "Arduino Uno R3 (ATmega328P)\nUART 115200 baud | Định thời millis()" as UNO
  rectangle "Động cơ Servo (SG90 / MG90S)\nTín hiệu PWM -> Chân D9\nĐóng: 0° | Mở: 90° (tự đóng 3.000 ms)" as SRV
  rectangle "Còi Buzzer chủ động 5V\nChân (+) -> Chân D8 | Chân (-) -> GND\nBíp mở: 150 ms | Báo động: 5.000 ms" as BUZ
  rectangle "Nguồn 5V ngoài (>= 1A)\nCấp VCC riêng cho Servo\nBẮT BUỘC nối chung GND với Arduino" as PWR #FFF3CD

  UNO --> SRV : D9 (PWM)
  UNO --> BUZ : D8 (HIGH/LOW)
  PWR ..> SRV : 5V + Chung GND
  PWR ..> UNO : Chung GND
}

CAM1 --> WIFI : MJPEG Stream
CAM2 --> WIFI : MJPEG Stream
WIFI --> PC : HTTP LAN
PC <--> UNO : USB Type-B | UART 115200 baud\nOPEN / CLOSE / ALARM <-> OK / EVT
@enduml
```
