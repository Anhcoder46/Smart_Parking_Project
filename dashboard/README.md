# PARKAI · Smart Parking Dashboard

Dashboard quản trị bãi xe dùng React, Vite, Express và Supabase. Tại một cổng, Camera 1 chỉ nhận diện khuôn mặt và Camera 2 chỉ quét biển số; hệ thống tự xác định vào/ra từ phiên gửi xe trong cơ sở dữ liệu. Sức chứa và thời lượng gửi xe được ghi nhận từ các phiên, không suy luận từ số xe trong khung hình. Hệ thống không tính phí hoặc tạo hóa đơn.

## 1. Cấu hình Supabase

1. Tạo một dự án Supabase.
2. Chạy các script trong `database/setup/` bằng Supabase SQL Editor theo thứ tự: `01_tables_setup.sql`, `02_views_setup.sql`, `05_supporting_objects.sql`, `03_storage_buckets.sql`. Tệp `05` giữ các thành phần bổ trợ cần cho dashboard như `parking_settings`, RPC vào/ra, RLS, trigger và publication Realtime; cần chạy trước tệp `03` để bảo đảm các cột ảnh cũ đã được nâng cấp. Tệp này cũng xóa bảng `parking_invoices` cũ và các cột lưu phí; dữ liệu hóa đơn/phí cũ sẽ bị xóa.
3. Khởi tạo tài khoản quản trị Supabase Auth và đặt `app_metadata.role = admin`.
4. Tạo file `dashboard/backend/.env` từ `dashboard/backend/.env.example`; chỉ máy chủ Express được chứa `SUPABASE_SERVICE_ROLE_KEY`.
5. Tạo file `dashboard/frontend/.env` từ `dashboard/frontend/.env.example`; chỉ dùng Supabase URL và anon key ở trình duyệt.
6. Cập nhật file `.env` ở thư mục gốc từ `.env.example` để cấu hình Python, camera, UART và weights YOLO26.

Không đưa khóa service-role vào frontend hoặc commit bất kỳ file `.env` thật nào.

## 2. Khởi chạy

Tại thư mục `dashboard/`:

```bash
npm install
npm run dev
```

- Frontend: http://localhost:5173
- Backend: http://localhost:5000
- Kiểm tra backend: http://localhost:5000/health

Nếu Dashboard báo mất kết nối hoặc Console hiện lỗi `500 /api/dashboard` hay `400` từ Supabase:

1. Mở `http://localhost:5000/health`; cần nhận `{"ok":true,"service":"park-ai-api"}`. Nếu không, khởi động lại backend bằng `npm run dev --workspace=backend` từ thư mục `dashboard/`.
2. Xem terminal backend để biết tên truy vấn Supabase lỗi cùng `code`, `details` và `hint`. API ghi các thông tin chẩn đoán này trong log `[API ERROR]`, nhưng không gửi chi tiết nội bộ về trình duyệt.
3. Với dự án đã có schema, chạy các script trong `database/setup/` theo thứ tự ở trên trên đúng dự án đang dùng; không cần xóa toàn bộ bảng. Luồng hiện tại không dùng danh sách thành viên; Dashboard cần các bảng `parking_settings`, `parking_sessions`, `parking_logs` và `system_logs`. Tệp `05_supporting_objects.sql` xóa dữ liệu hóa đơn/phí cũ không thể khôi phục; xuất bản sao lưu trước nếu cần giữ chúng. Lỗi PostgREST `PGRST204` thường là thiếu cột; `PGRST205` thường là thiếu bảng hoặc schema cache cũ. Tệp `05_supporting_objects.sql` yêu cầu PostgREST nạp lại schema sau khi chạy.
4. Đảm bảo `SUPABASE_URL` trong `backend/.env` và `VITE_SUPABASE_URL` trong `frontend/.env` trỏ đến cùng một dự án. Không chia sẻ hoặc đưa khóa service-role vào frontend.

Tại thư mục gốc, cài Python dependencies trong `requirements.txt`, nạp weights phù hợp rồi chạy:

```bash
python main.py
```

`python dual_camera.py` là lệnh tương đương. Cửa sổ xử lý trên máy tính hiển thị hai camera; nhấn `q` để dừng.

Cấu hình camera, cổng COM và ngưỡng nhận diện nằm trong `config.py` ở thư mục gốc; khóa Supabase đặt trong `.env` (xem `.env.example`).

## 3. Mô hình, camera và phần cứng

- Mã Python sử dụng Ultralytics YOLO26 Nano; weights mặc định là `yolo26n.pt`.
- Mặc định dùng `yolo26n.pt` (COCO) để phát hiện xe; model này không có class biển số. Không tự động nạp `best.pt` cũ vì checkpoint hiện có trong workspace chỉ đạt mAP50 khoảng 0.16 trên validation. Có thể fine-tune bằng `python train_yolo26_plate.py` sau khi chuẩn bị đủ ảnh/nhãn YOLO trong `datasets/license_plates/images/{train,val}` và `datasets/license_plates/labels/{train,val}`. Chỉ đặt weights vào `PLATE_MODEL_PATH` sau khi kiểm chứng trên ảnh camera thực tế; nếu cần, đặt `PLATE_CLASS_ID` đúng class ID. Không coi class COCO `car` là bộ phát hiện biển số.
- Mỗi luồng được chuẩn hóa về 640×480. OpenCV YuNet + SFace chỉ quét khuôn mặt từ Camera 1; YOLO/crop biển số + FastPlateOCR chỉ quét Camera 2. Khi YOLO không tìm được class biển số phù hợp, bộ lọc contour chỉ gửi các vùng hình chữ nhật giống biển số vào OCR, không OCR toàn khung hình.
- Cấu hình `CAMERA_1_URL`, `CAMERA_2_URL`, `ARDUINO_COM_PORT` và các biến Supabase trong file `.env` gốc. Camera 1 là **KHUÔN MẶT**, Camera 2 là **BIỂN SỐ/CỔNG**. Tại một cổng, phiên active quyết định lượt quét là ra; chưa có phiên thì tạo lượt vào.
- Firmware `arduino/barrier_controller/barrier_controller.ino` nhận `OPEN`, `CLOSE` và `ALARM_ON` (tương thích `ALARM`) ở 115200 baud, đồng thời trả ACK. Python ưu tiên dò Arduino qua cổng USB-serial và kiểm tra bằng lệnh `STATUS`; có thể đặt `ARDUINO_COM_PORT=COMx` trong `.env` nếu tự dò không nhận ra board. Đóng Serial Monitor của Arduino IDE trước khi chạy app vì mỗi cổng COM chỉ được một ứng dụng sử dụng. Lượt gửi xe chỉ thay đổi khi bộ điều khiển trả lời `STATUS`; ACK xác nhận Arduino đã nhận lệnh, không phải cảm biến xác nhận servo đã di chuyển. Lệnh `OPEN` mở barie 5 giây, tắt còi cảnh báo cũ và phát một tiếng bíp ngắn; `ALARM` giữ barie đóng và kêu 5 giây. Cần nạp sketch trong đường dẫn trên lên Arduino sau khi cập nhật firmware.
- Trình duyệt hiển thị luồng camera ESP32 trực tiếp; cấu hình `VITE_ENTRY_CAMERA_URL` và `VITE_EXIT_CAMERA_URL` trong `frontend/.env` nếu địa chỉ camera khác. Bounding Box AI hiện được hiển thị trong ứng dụng Python xử lý tại máy tính, không được vẽ chồng lên luồng video trình duyệt.

## 4. Sức chứa và luồng kiểm soát xe theo phiên gửi xe

Hệ thống bãi đỗ xe là phiên bản thử nghiệm đồ án (Miễn phí 100%, không thu phí, không hóa đơn). `parking_settings` khởi tạo sức chứa 50 xe để giám sát số chỗ trống thời gian thực.

Camera 1 chuyên phát hiện khuôn mặt; Camera 2 chuyên quét biển số. Hai luồng được ghép tại một cổng. Sau khi sửa mã, hãy đóng hẳn cửa sổ Python đang chạy rồi khởi động lại bằng `python main.py` từ thư mục gốc; cửa sổ mới có tiêu đề `Smart Parking AI - ONE GATE (CAM1 FACE, CAM2 PLATE)` và terminal in `[APP MODE] ONE GATE`. Nếu vẫn thấy nhãn `Camera 1 - Lối vào`, `Camera 2 - Lối ra` hoặc log `source=full-frame fallback`, đó là tiến trình/phiên bản cũ.
- YOLO/OCR đọc và xác nhận biển số Việt Nam (`is_valid_plate_format`) trên luồng Camera 2.
- YuNet/SFace phát hiện mặt trên Camera 1. Khi biển số chưa có phiên active, hệ thống lưu ảnh mặt cùng biển số vào `parking_sessions` rồi mới mở barie; không cần đăng ký thành viên.
- Khi biển số đã có phiên active, hệ thống so khuôn mặt hiện tại với ảnh lúc vào. Chỉ khi khớp mới gọi `parking_check_out` và mở barie.
- Nếu mặt không khớp, hệ thống giữ barie đóng và ghi cảnh báo `FACE_MISMATCH`.

## 5. Vận hành và giới hạn

- Dashboard chỉ hiển thị số liệu từ Supabase; lỗi tải sẽ được báo thay vì thay bằng dữ liệu giả. Sự kiện phiên/lượt xe kích hoạt làm mới Realtime, đồng thời Dashboard tải lại dự phòng định kỳ.
- Ảnh khuôn mặt của lượt xe vào được lưu trữ an toàn trong bucket `parking-images` để phục vụ đối chiếu tự động tại cổng ra.
- Hãy kết nối và kiểm tra servo/còi trên phần cứng thật trước khi cho xe chạy. Firmware hiện điều khiển một servo tại chân 9; dùng nguồn servo 5–6 V riêng đủ dòng và nối chung GND giữa nguồn servo với Arduino. Không cấp servo công suất lớn trực tiếp từ chân 5 V Arduino. Nếu cổng vào và cổng ra có hai barie vật lý độc lập, cần bộ điều khiển riêng cho barie thứ hai trước khi triển khai thực tế.
- Định lượng FPS, độ chính xác OCR/nhận diện khuôn mặt, hiệu năng YOLO26 và thời gian phản hồi Supabase trên đúng máy tính/camera triển khai; không lấy benchmark nhà phát hành làm cam kết.
