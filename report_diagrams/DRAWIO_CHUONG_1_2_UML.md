# MÃ SƠ ĐỒ CHƯƠNG 1 & CHƯƠNG 2 CHO DRAW.IO (PLANTUML)

Tệp này chứa toàn bộ mã **PlantUML** (`@startuml ... @enduml`) sạch lỗi cho các **hình dạng sơ đồ khối / lưu đồ / kiến trúc** của **Chương 1** và **Chương 2**, đồng bộ 100% với mã nguồn hiện hành (`dual_camera.py`, `config.py`, `barrier_controller.ino`).

## Hướng dẫn đưa vào draw.io (app.diagrams.net)
1. Mở [app.diagrams.net](https://app.diagrams.net/) hoặc draw.io Desktop.
2. Chọn **`Arrange → Insert → Advanced → PlantUML...`** (hoặc **Sắp xếp → Chèn → Nâng cao → PlantUML...**).
3. Dán toàn bộ đoạn mã từ `@startuml` đến `@enduml` của từng hình → bấm **Xem trước** (Preview) để kiểm tra → bấm **Chèn** (Insert).
4. Xuất ảnh bằng **`File → Export as → PNG...`** (Zoom `200%–300%`, nền trắng) để chèn vào `Bao_cao.docx`.

> **Lưu ý các hình KHÔNG phải sơ đồ code (chèn ảnh thực tế / biểu đồ thực nghiệm):**
> - **Hình 1.1:** Minh họa hình học Bounding Box & chỉ số IoU.
> - **Hình 2.2:** Ảnh dữ liệu biển số và hộp giới hạn gán nhãn chuẩn YOLO trong tập train.
> - **Hình 2.3:** Biểu đồ cột so sánh tốc độ suy luận thực đo trên CPU.
> - **Hình 2.4:** Biểu đồ hàm mất mát huấn luyện và kiểm định YOLO26n theo 36 epoch.
> - **Hình 2.5:** Biểu đồ Precision, Recall, mAP@0.5 và mAP@0.5:0.95 theo 36 epoch.

---

# CHƯƠNG 1: CƠ SỞ LÝ THUYẾT

## Hình 1.2: Sơ đồ luồng đối chiếu kép biển số (YOLO26n + FastPlateOCR) và khuôn mặt (YuNet + SFace)

```plantuml
@startuml
left to right direction
skinparam shadowing false
skinparam backgroundColor white
skinparam defaultFontName Arial
skinparam roundcorner 8

rectangle "Khung hình đầu vào\nESP32-S3 CAM (640x480)\n+ Bù sáng thích ứng" as IN #EEF4FF

package "Nhánh 1: Nhận diện biển số (ALPR)" as P1 #F9FAFB {
  rectangle "YOLO26n (fine-tune)\nĐịnh vị vùng biển số\n(conf >= 0,20)" as Y
  rectangle "Tiền xử lý ROI biển số\nRGB gốc + CLAHE (LAB)" as PRE
  rectangle "FastPlateOCR (ONNX)\ncct-s-v1-global-model\nĐọc biển 1 dòng & 2 dòng" as OCR
  rectangle "Chuẩn hóa + STRICT_PLATE_REGEX\n+ Chốt Vote Lock" as REG
  Y --> PRE
  PRE --> OCR
  OCR --> REG
}

package "Nhánh 2: Sinh trắc học khuôn mặt (Face ID)" as P2 #F9FAFB {
  rectangle "OpenCV YuNet (ONNX)\nPhát hiện khuôn mặt & 5 điểm mốc\n(score >= 0,60)" as YN
  rectangle "Căn chỉnh khuôn mặt\nalignCrop" as AL
  rectangle "OpenCV SFace (ONNX)\nTrích xuất vector đặc trưng 128D" as SF
  rectangle "Tính khoảng cách Cosine\nd_cos = 1 - cosine_similarity\n(ngưỡng <= 0,637)" as COS
  YN --> AL
  AL --> SF
  SF --> COS
}

database "Supabase PostgreSQL\n& Storage riêng tư\n(Hồ sơ / Phiên đang mở)" as DB #FFF8E7

hexagon "Hợp nhất điều kiện AND\nBiển số hợp lệ\nAND Khuôn mặt khớp?" as DEC #FFF3CD

rectangle "Cấp quyền (ACCEPTED)\nGhi/Đóng phiên RPC\nGửi OPEN -> Arduino" as OK #E6F4EA
rectangle "Từ chối / Cảnh báo\nGiữ barie ĐÓNG\nGửi ALARM (nếu vi phạm)" as NO #FCE8E6

IN --> Y
IN --> YN
REG --> DB
DB --> COS
REG --> DEC
COS --> DEC
DEC --> OK : Đạt
DEC --> NO : Không đạt
@enduml
```

---

## Hình 1.3: Quy trình tiền xử lý ảnh cắt từ ROI biển số

```plantuml
@startuml
left to right direction
skinparam shadowing false
skinparam backgroundColor white
skinparam defaultFontName Arial
skinparam roundcorner 8

rectangle "1. Vùng cắt ROI biển số\n(Ảnh BGR từ hộp YOLO26n)" as A #EEF4FF
hexagon "Kích thước nhỏ?\n(h < 48 hoặc w < 120)" as B #FFF3CD
rectangle "2. Phóng to nội suy\ncv2.INTER_CUBIC\nscale = max(2,0; 96/h)" as C
rectangle "3. Giữ nguyên kích thước" as D

rectangle "Biến thể 1 (Ưu tiên)\nChuyển BGR -> RGB gốc" as V1 #E6F4EA
rectangle "Biến thể 2 (Tối / Lóa)\nBGR -> LAB -> CLAHE kênh L\n(clipLimit=3,0; grid=8x8)\n-> LAB -> BGR -> RGB" as V2 #E6F4EA

rectangle "Đầu vào FastPlateOCR\n(Dừng sớm khi conf >= 0,70)" as OCR #EEF4FF

A --> B
B --> C : Có
B --> D : Không
C --> V1
C --> V2
D --> V1
D --> V2
V1 --> OCR
V2 --> OCR
@enduml
```

---

## Hình 1.4: Mô hình kết nối phần cứng IoT (ESP32-S3 CAM, máy trạm AI và Arduino Uno R3)

```plantuml
@startuml
left to right direction
skinparam shadowing false
skinparam backgroundColor white
skinparam defaultFontName Arial
skinparam roundcorner 8

package "Khối thu nhận hình ảnh (Wi-Fi LAN)" as CAM #F9FAFB {
  node "ESP32-S3 CAM #1\nCổng VÀO\nHTTP :81/stream | :80/control" as C1
  node "ESP32-S3 CAM #2\nCổng RA\nHTTP :81/stream | :80/control" as C2
}

cloud "Router Wi-Fi\nMạng nội bộ LAN" as ROUTER #EEF4FF

node "Máy trạm xử lý AI (PC / Laptop)\nPython (dual_camera.py)\nYOLO26n | FastPlateOCR | YuNet/SFace" as PC #E6F4EA

database "Supabase Cloud\nPostgreSQL | Storage | Realtime\n+ Web Dashboard" as CLOUD #FFF8E7

package "Khối chấp hành phần cứng (USB / UART)" as ACT #F9FAFB {
  node "Arduino Uno R3\nUART 115200 baud\nFirmware non-blocking millis()" as ARD
  rectangle "Động cơ Servo (SG90 / MG90S)\nChân tín hiệu D9 | Nguồn 5V | GND\nMở 90° (3s) / Đóng 0°" as SRV
  rectangle "Còi Buzzer chủ động 5V\nChân tín hiệu D8 | GND\nBíp 150ms / Báo động 5s" as BUZ
  ARD --> SRV : PWM D9
  ARD --> BUZ : Digital D8
}

C1 --> ROUTER : Wi-Fi HTTP MJPEG
C2 --> ROUTER : Wi-Fi HTTP MJPEG
ROUTER --> PC : Luồng video 2 cổng
PC <--> CLOUD : HTTPS / REST / RPC
PC <--> ARD : USB Serial 115200 baud\nOPEN | CLOSE | ALARM / ACK
@enduml
```

---

## Hình 1.5: Kiến trúc đọc luồng camera đa luồng Producer–Consumer triệt tiêu độ trễ bộ đệm

```plantuml
@startuml
left to right direction
skinparam shadowing false
skinparam backgroundColor white
skinparam defaultFontName Arial
skinparam roundcorner 8

package "Luồng Producer (LatestFrameCamera)" as PROD #F9FAFB {
  node "ESP32-S3 CAM\nHTTP MJPEG Stream" as S
  rectangle "OpenCV VideoCapture (CAP_FFMPEG)\nCAP_PROP_BUFFERSIZE = 1\nOpen/Read Timeout = 5000 ms" as CAP
  rectangle "Tự động kết nối lại\nsau 2,0s nếu mất frame" as REC
  S --> CAP
  CAP ..> REC : Lỗi / Timeout
  REC ..> CAP
}

storage "Ô nhớ khung hình mới nhất\n(self.frame + self.sequence)\nBảo vệ bởi threading.Lock\nGhi đè liên tục, KHÔNG xếp hàng đợi" as BUF #FFF8E7

package "Luồng Consumer (camera_worker)" as CONS #F9FAFB {
  rectangle "snapshot(last_sequence)\nChỉ lấy khi có frame mới" as SNAP
  rectangle "GateProcessor.process(frame)\nYOLO26n -> FastPlateOCR -> YuNet/SFace" as AI
  rectangle "SharedFrames.put(name, processed)\nĐẩy sang Luồng hiển thị HUD" as SH
  SNAP --> AI
  AI --> SH
}

CAP --> BUF : Ghi đè frame mới nhất
BUF --> SNAP : Đọc bản sao an toàn
@enduml
```

---

## Hình 1.6: Quan hệ AI – ML – DL và kiến trúc cơ bản của mạng nơ-ron tích chập (CNN)

```plantuml
@startuml
left to right direction
skinparam shadowing false
skinparam backgroundColor white
skinparam defaultFontName Arial
skinparam roundcorner 8

package "Trí tuệ nhân tạo (AI)" as AI #EEF4FF {
  package "Học máy (Machine Learning)" as ML #DCE8FF {
    rectangle "Học sâu (Deep Learning)\nCNN | YOLO26n | SFace | FastPlateOCR" as DL #C5D9FF
  }
}

package "Kiến trúc cơ bản của mạng nơ-ron tích chập (CNN)" as CNN #F9FAFB {
  rectangle "Ảnh đầu vào\n(H x W x 3)" as I
  rectangle "Tích chập (Conv2D)\n+ Hàm kích hoạt ReLU" as C1
  rectangle "Gộp đặc trưng\n(Max / Avg Pooling)" as P1
  rectangle "Các khối Conv + Pool\nTrích xuất đặc trưng sâu" as C2
  rectangle "Làm phẳng (Flatten)\n+ Fully Connected" as FL
  rectangle "Đầu ra dự đoán\n(Phân lớp / Hộp giới hạn)" as OUT
  I --> C1
  C1 --> P1
  P1 --> C2
  C2 --> FL
  FL --> OUT
}

DL ..> I : Ứng dụng cốt lõi\ntrong thị giác máy tính
@enduml
```

---

## Hình 1.7: Cơ chế phát hiện vùng biển số một giai đoạn của mô hình YOLO26n

```plantuml
@startuml
left to right direction
skinparam shadowing false
skinparam backgroundColor white
skinparam defaultFontName Arial
skinparam roundcorner 8

rectangle "Ảnh đầu vào\n(640 x 640 x 3)" as IN #EEF4FF
rectangle "Backbone\nTrích xuất đặc trưng đa tỷ lệ\n(Cạnh, góc, kết cấu biển số)" as BB
rectangle "Neck (FPN / PAN)\nHợp nhất đặc trưng\nở nhiều mức độ phân giải" as NK
rectangle "Detection Head (Một giai đoạn)\nDự đoán đồng thời:\n- Tọa độ (x1, y1, x2, y2)\n- Độ tin cậy (conf >= 0,20)\n- Lớp: license_plate (class 0)" as HD #FFF8E7
rectangle "Hộp giới hạn biển số\n& Vùng cắt ROI cho OCR" as OUT #E6F4EA

IN --> BB
BB --> NK
NK --> HD
HD --> OUT
@enduml
```

---

## Hình 1.8: Quy trình phát hiện 5 điểm mốc khuôn mặt bằng YuNet và trích xuất đặc trưng 128D bằng SFace

```plantuml
@startuml
left to right direction
skinparam shadowing false
skinparam backgroundColor white
skinparam defaultFontName Arial
skinparam roundcorner 8

rectangle "Khung hình BGR\n(640 x 480)" as A #EEF4FF
rectangle "OpenCV YuNet (ONNX)\nPhát hiện hộp khuôn mặt\n(score >= 0,60; NMS = 0,3)\n+ 5 điểm mốc: 2 mắt, mũi, 2 khóe miệng" as B
rectangle "Chuẩn hóa hình học\nrecognizer.alignCrop(frame, face)\nXoay thẳng & cắt chuẩn khuôn mặt" as C
rectangle "OpenCV SFace (ONNX)\nrecognizer.feature(aligned)\nSinh vector đặc trưng 128 chiều (float32)" as D
rectangle "So khớp khoảng cách Cosine\nd_cos = 1 - (a . b) / (||a|| . ||b||)\nd_cos <= 0,637 => MATCH\nd_cos > 0,637 => FACE_MISMATCH" as E #E6F4EA

A --> B
B --> C
C --> D
D --> E
@enduml
```

---

# CHƯƠNG 2: PHƯƠNG PHÁP ĐỀ XUẤT

## Hình 2.1: Lưu đồ thuật toán xử lý tổng quát của hệ thống kiểm soát phương tiện

```plantuml
@startuml
top to bottom direction
skinparam shadowing false
skinparam backgroundColor white
skinparam defaultFontName Arial
skinparam roundcorner 8

rectangle "Khởi tạo hệ thống (config.py, .env)\nNạp YOLO26n, FastPlateOCR, YuNet/SFace, Supabase, UART 115200" as A #EEF4FF
rectangle "Luồng Producer (2 ESP32-S3 CAM)\nĐọc HTTP MJPEG, BUFFERSIZE = 1, giữ frame mới nhất (640x480)" as B
rectangle "Kiểm tra Cooldown 10s / Reset vắng xe 2s\n& Bù sáng thích ứng (Adaptive Gamma + CLAHE khi luma < 95)" as C
rectangle "YOLO26n phát hiện vùng biển số (conf >= 0,20)\n+ Tiền xử lý RGB/CLAHE + FastPlateOCR (ONNX)" as D
hexagon "Biển số khớp STRICT_PLATE_REGEX\n& chốt Vote Lock?" as E #FFF3CD
rectangle "OpenCV YuNet + SFace\nPhát hiện khuôn mặt & trích xuất vector 128D" as F
rectangle "Truy vấn Supabase\n(registered_users tại cổng vào / parking_sessions tại cổng ra)" as G
hexagon "Điều kiện xác thực kép đạt?\n(Hồ sơ/Phiên hợp lệ AND d_cos <= 0,637)" as H #FFF3CD
rectangle "Ghi / Đóng phiên qua RPC (check_in / check_out)\nGửi lệnh UART OPEN -> Servo mở 90° (3s), bíp 150ms" as I #E6F4EA
rectangle "Ghi cảnh báo system_logs (FACE_MISMATCH)\nGửi lệnh UART ALARM -> Giữ barie đóng, còi kêu 5s" as J #FCE8E6
rectangle "Kích hoạt Cooldown 10s & chờ xe rời khung hình 2s" as K #F3F4F6

A --> B
B --> C
C --> D
D --> E
E --> B : Không
E --> F : Có
F --> G
G --> H
H --> I : Đạt
H --> J : Sai mặt / Tài khoản khóa /\nKhông có phiên
I --> K
J --> K
K --> B
@enduml
```

---

## Hình 2.6: Sơ đồ phân luồng xác thực thành viên và khách vãng lai tại cổng vào và cổng ra

```plantuml
@startuml
top to bottom direction
skinparam shadowing false
skinparam backgroundColor white
skinparam defaultFontName Arial
skinparam roundcorner 8

rectangle "Biển số hợp lệ (Regex VN + Vote Lock)\n& Khung hình đã quét khuôn mặt (YuNet + SFace)" as S #EEF4FF
hexagon "Hướng cổng?" as G #FFF3CD

rectangle "Truy vấn bảng registered_users" as Q
hexagon "Kết quả tra cứu?" as R #FFF3CD
rectangle "ACCOUNT_LOCKED\nTừ chối vào | Gửi ALARM (còi 5s)" as B #FCE8E6
rectangle "Tải ảnh mẫu (face-id-images)\nSFace tính Cosine Distance" as M
hexagon "d_cos <= 0,637?" as MC #FFF3CD
rectangle "Chụp ảnh mặt -> parking-images\nRPC parking_check_in\nGửi OPEN (mở barie 3s)" as OK1 #E6F4EA
rectangle "FACE_MISMATCH\nGhi system_logs\nGửi ALARM (giữ đóng, còi 5s)" as AL1 #FCE8E6
rectangle "Kiểm tra có đúng 1 khuôn mặt\nChụp ảnh mặt -> parking-images\nRPC parking_check_in & Gửi OPEN" as GU #E6F4EA

rectangle "Tìm phiên active trong parking_sessions" as EX
hexagon "Có phiên đang mở?" as EXF #FFF3CD
rectangle "NO_ACTIVE_SESSION\nGiữ barie đóng | Gửi ALARM (còi 5s)" as NO #FCE8E6
rectangle "Tải ảnh mặt lúc vào (session.face_image_path)\nSFace tính Cosine Distance" as EC
hexagon "d_cos <= 0,637?" as ECC #FFF3CD
rectangle "Gọi RPC parking_check_out\nĐóng phiên (completed) & tính thời lượng\nGửi OPEN (mở barie 3s)" as OK2 #E6F4EA
rectangle "FACE_MISMATCH (Nghi vấn trộm xe)\nGhi system_logs\nGửi ALARM (giữ đóng, còi 5s)" as AL2 #FCE8E6

S --> G
G --> Q : CỔNG VÀO (entry)
G --> EX : CỔNG RA (exit)

Q --> R
R --> B : Có & is_active = false\n(Tài khoản bị khóa)
R --> M : Có & is_active = true\n(THÀNH VIÊN)
R --> GU : Không có trong DB\n(KHÁCH VÃNG LAI)

M --> MC
MC --> OK1 : Khớp (MATCH)
MC --> AL1 : Sai mặt

EX --> EXF
EXF --> NO : Không
EXF --> EC : Có
EC --> ECC
ECC --> OK2 : Khớp (MATCH)
ECC --> AL2 : Sai mặt
@enduml
```
