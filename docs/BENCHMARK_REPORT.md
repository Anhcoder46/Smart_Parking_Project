# BÁO CÁO ĐÁNH GIÁ & SO SÁNH CÁC CÔNG CỤ AI CHO HỆ THỐNG BÃI ĐỖ XE THÔNG MINH THỜI GIAN THỰC

**Dự án:** Hệ thống Bãi đỗ xe Thông minh ứng dụng AI (`Smart_Parking_Project`)  
**Ngày đo kiểm:** 22/11/2026  
**Mã nguồn đo kiểm:** [`benchmark/benchmark_tools.py`](../benchmark/benchmark_tools.py)  
**Dữ liệu đo thô:** [`docs/benchmark_results/summary.md`](./benchmark_results/summary.md)

---

## 1. Mục tiêu và Phương pháp Đo kiểm

Báo cáo này thực hiện đánh giá định lượng (đo kiểm thực tế trên phần cứng của dự án) kết hợp phân tích kiến trúc đối với **3 nhóm mô-đun AI cốt lõi** trong bài toán kiểm soát phương tiện ra/vào thời gian thực:
1. **Nhận diện khuôn mặt (Face Detection & Recognition)** — xác thực người điều khiển phương tiện.
2. **Khoanh vùng biển số xe (License Plate Detection)** — phát hiện vùng biển số trên khung hình camera.
3. **Đọc ký tự biển số (Optical Character Recognition – OCR)** — bóc tách chuỗi biển số Việt Nam (1 dòng và 2 dòng).

### 1.1. Môi trường phần cứng & phần mềm thực nghiệm
- **CPU:** Intel Core i7-12700H (12th Gen, 20 luồng logic).
- **GPU phần cứng:** NVIDIA GeForce RTX 3050 Laptop GPU (4 GB VRAM). *Lưu ý:* môi trường Python hiện tại của dự án cài `torch 2.14.1+cpu` (`CUDA = False`), nên **toàn bộ phép đo được thực hiện thống nhất trên CPU** để phản ánh đúng điều kiện vận hành hiện tại của hệ thống.
- **Hệ điều hành / Runtime:** Windows, Python `3.13.0`, OpenCV `5.x`, ONNX Runtime `1.31–1.32`, Ultralytics `8.4.202`.
- **Cách đo tốc độ & tài nguyên:** Mỗi công cụ được khởi động trước 1 lượt (warm-up, không tính vào thời gian đo), sau đó chạy lặp lại `5` vòng trên tập ảnh mẫu (`20–40` lượt gọi suy luận/công cụ). Báo cáo ghi nhận độ trễ trung vị (`ms_median`), phân vị 95 (`ms_p95`), tốc độ quy đổi (`FPS = 1000 / ms_median`), số nhân CPU hiệu dụng trung bình và RAM đỉnh (`RSS Peak`).

### 1.2. Tập dữ liệu đo kiểm và giới hạn thực nghiệm
- **Ảnh mẫu dự án (`datasets/license_plates`):** Gồm `8` ảnh (`4` ảnh `train` và `4` ảnh `val`) tương ứng `4` danh tính khác nhau (`30E-253.86`, `43B-830.86`, `38A-718.42`, `59H-249.53`), mỗi ảnh gồm chân dung chính diện và biển số 1 dòng.
- **Kịch bản suy giảm và biển số 2 dòng (OCR):** Do tập ảnh gốc chỉ có biển 1 dòng rõ nét, script đo kiểm tạo thêm các biến thể từ chính ảnh mẫu: **thiếu sáng (`dark`: giảm sáng 4× + nhiễu Gaussian)**, **mờ (`blur`: Gaussian σ=2.5)**, **nghiêng (`tilt`: phối cảnh + xoay 10°)** và **biển 2 dòng tổng hợp (`clean/dark/tilt`)** — tổng cộng `44` trường hợp kiểm thử cho mỗi bộ OCR.
- **Giới hạn cần lưu ý:** Quy mô mẫu thực tế trong dự án còn nhỏ (`4` người / `4` ảnh val). Do đó, các chỉ số độ chính xác phản ánh hành vi trực tiếp trên dữ liệu hiện có của đồ án, đồng thời được đối chiếu với đặc tính kỹ thuật thực tế của từng kiến trúc khi triển khai ngoài hiện trường.

---

## 2. Nhóm 1: Nhận diện Khuôn mặt (Face Recognition)

Tất cả 4 công cụ được đo trên `8` ảnh (`4` cặp cùng người – *genuine*, `12` cặp khác người – *impostor*).

### 2.1. Bảng so sánh chi tiết

| Tên công cụ | Độ chính xác | Tốc độ xử lý (FPS / ms) | Mức tiêu thụ tài nguyên (CPU / RAM / GPU) | Khả năng xử lý thực tế (thiếu sáng, góc nghiêng, biển số VN 1 & 2 dòng*) | Độ phức tạp khi triển khai |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **`face_recognition` (dlib HOG + ResNet-34 128D)** *(Đang dùng)* | Phát hiện `8/8`, Rank-1 `4/4` (100%). **Tại ngưỡng `0.65` của dự án:** Độ chính xác chỉ đạt **`37.5%`** (nhận nhầm **`10/12` cặp người lạ**; `genuine_max = 0.000`, `impostor_min = 0.459`, biên phân tách `0.459`). | **1.54 FPS** (`647.6 ms` trung vị; P95: `872.3 ms`). | CPU: **0.98 nhân** (đơn luồng kém tối ưu đa nhân).<br>RAM đỉnh: **277 MB** (`+118 MB` nạp model).<br>GPU: Không tận dụng tốt với HOG trên Windows. | **Yếu:** HOG dễ mất mặt khi thiếu sáng, đội mũ/khẩu trang hoặc nghiêng đầu >15°; vector 128D dlib có biên độ phân tách hẹp trên khuôn mặt người châu Á, dễ nhận nhầm nếu nới ngưỡng. *(Không áp dụng tiêu chí biển số).* | **Trung bình – Khó trên Windows:** Cần trình biên dịch C++/CMake hoặc wheel dựng sẵn cho `dlib`; cảnh báo `pkg_resources` lỗi thời. |
| **`OpenCV YuNet + SFace` (ONNX)** | Phát hiện `8/8`, Rank-1 `4/4` (100%). Tại ngưỡng cosine chuẩn OpenCV (`0.363`, dist `0.637`): **Độ chính xác `100.0%`** (**0 nhận nhầm, 0 từ chối sai**; `genuine_max = 0.022`, `impostor_min = 0.729`, biên phân tách `0.707`). | **77.07 FPS** (`13.0 ms` trung vị; P95: `14.8 ms`) — **nhanh gấp ~50 lần** `face_recognition`. | CPU: **13.89 nhân** (tận dụng đa luồng cực tốt).<br>RAM đỉnh: **172 MB** (`+49 MB` nạp model) — **nhẹ nhất nhóm**.<br>GPU: Không bắt buộc (chạy siêu mượt trên CPU). | **Tốt:** YuNet phát hiện tốt mặt nhỏ, nghiêng nhẹ và thiếu sáng hơn HOG nhiều lần; SFace phân tách khuôn mặt châu Á ổn định. Kém hơn ArcFace R50 ở góc nghiêng cực gắt (>45°). *(Không áp dụng tiêu chí biển số).* | **Rất thấp (Dễ nhất):** Tích hợp sẵn trong `cv2.FaceDetectorYN` và `cv2.FaceRecognizerSF`; chỉ cần tải 2 file `.onnx` (~40 MB), **không cài thêm thư viện ngoài**. |
| **`InsightFace / ArcFace` (`buffalo_l`: SCRFD + ResNet-50 512D)** | Phát hiện `8/8`, Rank-1 `4/4` (100%). Tại ngưỡng cosine `0.35` (dist `0.65`): **Độ chính xác `100.0%`** (**0 nhận nhầm, 0 từ chối sai**; `genuine_max = 0.001`, `impostor_min = 0.932`, **biên phân tách rộng nhất: `0.931`**). | **0.58 FPS** (`1717.1 ms` trung vị; P95: `2117.3 ms`) với gói đầy đủ `buffalo_l` trên CPU. *(Chuyển sang `buffalo_sc` hoặc GPU sẽ đạt >25 FPS).* | CPU: **18.77 nhân**.<br>RAM đỉnh: **568 MB** (`+323 MB` nạp model).<br>GPU: **Khuyến nghị dùng GPU** (ONNX Runtime CUDA) cho gói `buffalo_l`. | **Xuất sắc (Chuẩn công nghiệp):** SCRFD bắt mặt tốt trong điều kiện thiếu sáng, ngược sáng, góc nghiêng lớn; ArcFace 512D chống nhận nhầm người lạ xuất sắc nhất trên khuôn mặt châu Á. *(Không áp dụng tiêu chí biển số).* | **Trung bình:** Cài `insightface` + `onnxruntime`; gói `buffalo_l` tự tải ~280 MB; trên Windows đôi khi cần C++ Build Tools nếu thiếu wheel cho `cython`. |
| **`DeepFace` (ArcFace + OpenCV Haar backend)** | Phát hiện `8/8`, Rank-1 `4/4` (100%). Tại ngưỡng cosine mặc định `0.68`: **Độ chính xác `75.0%`** (**4/12 nhận nhầm người lạ**; `genuine_max = 0.013`, `impostor_min = 0.529`, biên phân tách `0.516`). | **6.24 FPS** (`160.4 ms` trung vị; P95: `173.7 ms`). | CPU: **4.75 nhân**.<br>RAM đỉnh: **722 MB** (`+244 MB` nạp model) — **nặng RAM nhất nhóm**.<br>GPU: Hỗ trợ TensorFlow CUDA. | **Khá (phụ thuộc detector):** Detector mặc định `opencv` (Haar) rất yếu khi thiếu sáng/nghiêng mặt; đổi sang `retinaface` tăng độ chính xác nhưng giảm tốc độ mạnh trên CPU. *(Không áp dụng tiêu chí biển số).* | **Trung bình – Nặng phụ thuộc:** API gọi rất gọn (1 dòng code), nhưng kéo theo toàn bộ hệ sinh thái `tensorflow` + `tf-keras` (>1 GB dung lượng đĩa). |

*\*Ghi chú: Nhóm 1 chỉ xử lý nhận diện khuôn mặt người lái, không xử lý biển số 1 dòng/2 dòng.*

### 2.2. Đánh giá & Đề xuất (Nhóm 1)
- **Kết luận về công cụ hiện tại:** `face_recognition` (dlib) **KHÔNG phải là lựa chọn tối ưu nhất** cho hệ thống bãi đỗ xe thời gian thực. Số liệu thực đo chỉ ra hai điểm yếu nghiêm trọng:
  1. **Nghẽn cổ chai tốc độ:** Chạy mất `647.6 ms/ảnh` (`1.54 FPS`) trên CPU do chỉ dùng 1 nhân (`upsample=2` càng làm chậm), gây trễ luồng camera cổng vào/ra.
  2. **Rủi ro an ninh tại ngưỡng `0.65`:** Thực đo ghi nhận `impostor_dist_min = 0.459`, dẫn tới **10/12 cặp người khác nhau bị nhận nhầm là cùng người** ở ngưỡng `0.65` đang cấu hình trong dự án (nếu giữ dlib bắt buộc phải siết ngưỡng về `0.40–0.45`).
- **Công cụ đề xuất thay thế tốt nhất:**
  - **Lựa chọn số 1 (Ưu tiên triển khai thực tế trên CPU):** **`OpenCV YuNet + SFace`**. Đạt **77.07 FPS (`13.0 ms`)** — nhanh gấp ~50 lần dlib, tốn ít RAM nhất (**172 MB**), đạt **100% độ chính xác (0 nhận nhầm)** với biên phân tách rộng (`0.707`), và tận dụng trực tiếp `opencv-python` đã có sẵn trong dự án.
  - **Lựa chọn số 2 (Khi ưu tiên bảo mật sinh trắc học tối đa & có bật GPU RTX 3050 hoặc dùng gói nhẹ `buffalo_sc`):** **`InsightFace (ArcFace)`**, vì có biên độ phân tách lớn nhất (`0.931`) và khả năng chống thiếu sáng/góc nghiêng tốt nhất.

---

## 3. Nhóm 2: Khoanh vùng Biển số (License Plate Detection)

Bốn phiên bản nano (`yolo26n`, `yolov8n`, `yolov10n`, `yolo11n`) được đo công bằng trong cùng một kịch bản (huấn luyện nhanh `15` epochs, `imgsz=640`, `batch=4`, CPU) và đối chiếu thêm với bản `yolo26n` (`best.pt`) đã huấn luyện sẵn trong dự án.

### 3.1. Bảng so sánh chi tiết

| Tên công cụ | Độ chính xác | Tốc độ xử lý (FPS / ms) | Mức tiêu thụ tài nguyên (CPU / RAM / GPU) | Khả năng xử lý thực tế (thiếu sáng, góc nghiêng, biển số VN 1 & 2 dòng) | Độ phức tạp khi triển khai |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **`YOLO26n`** *(Đang dùng)* | - Bản `best.pt` đã train sẵn của dự án: **`mAP@50 = 0.783`**, **`mAP@50-95 = 0.437`**, `P = 0.876`, `R = 0.750`.<br>- Bản train nhanh 15 epochs (4 ảnh): `mAP@50 = 0.007` (chưa đủ epoch hội tụ trên dữ liệu cực ít). | **31.32 FPS** (`31.9 ms` trung vị; P95: `37.1 ms`) với `best.pt`; **29.13 FPS** (`34.3 ms`) bản 15 epochs — **nhanh nhất nhóm**. | CPU: **7.64–7.96 nhân**.<br>RAM đỉnh: **418–526 MB**.<br>GPU: Hỗ trợ tốt CUDA / ONNX / TensorRT. | **Tốt:** Kiến trúc *end-to-end NMS-free* (không cần hậu xử lý NMS) giúp bắt ổn định cả biển 1 dòng và 2 dòng khi được fine-tune đủ dữ liệu; giảm hộp chồng lấn khi xe đỗ sát nhau. *Lưu ý:* `config.py` hiện đang nạp `yolo26n.pt` (COCO, chưa có class biển số). | **Thấp (Dễ):** Dùng chung 1 dòng API `ultralytics.YOLO`; đã tích hợp sẵn trong dự án. |
| **`YOLOv8n`** | Bản train nhanh 15 epochs (4 ảnh): `mAP@50 = 0.014`, `mAP@50-95 = 0.006`, `R = 1.0`. *(Chuẩn phổ biến trên tập biển số lớn: mAP@50 thường đạt >0.95).* | **26.14 FPS** (`38.3 ms` trung vị; P95: `48.0 ms`). | CPU: **7.90 nhân**.<br>RAM đỉnh: **685 MB** (`+396 MB` nạp) — **nặng RAM nhất nhóm**.<br>GPU: Hỗ trợ đầy đủ. | **Tốt:** Kiến trúc Anchor-Free ổn định, cộng đồng chia sẻ nhiều trọng số biển số VN dựng sẵn (1 dòng & 2 dòng); vẫn cần bước NMS hậu xử lý. | **Thấp (Dễ):** Dùng chung API `ultralytics`; hệ sinh thái tài liệu và trọng số pre-trained biển số phong phú nhất. |
| **`YOLOv10n`** | Bản train nhanh 15 epochs (4 ảnh): `mAP@50 = 0.113`, `mAP@50-95 = 0.031`, `P = 0.102`, `R = 0.250`. | **28.20 FPS** (`35.5 ms` trung vị; P95: `48.4 ms`) — **nhanh thứ 2 nhóm**. | CPU: **7.96 nhân**.<br>RAM đỉnh: **538 MB** (`+228 MB` nạp).<br>GPU: Hỗ trợ đầy đủ. | **Tốt:** Thiết kế NMS-free (dual label assignment) cho độ trễ thấp, xử lý tốt biển 1 dòng & 2 dòng; nhạy cảm hơn với siêu tham số khi fine-tune trên tập dữ liệu rất nhỏ. | **Thấp (Dễ):** Dùng chung API `ultralytics`. |
| **`YOLO11n`** | Bản train nhanh 15 epochs (4 ảnh): **`mAP@50 = 0.158`**, **`mAP@50-95 = 0.098`**, `P = 0.161`, `R = 0.500` — **hội tụ nhanh nhất khi dữ liệu rất ít**. | **24.07 FPS** (`41.6 ms` trung vị; P95: `48.8 ms`) — chậm nhất nhóm trên CPU. | CPU: **7.97 nhân**.<br>RAM đỉnh: **520 MB** (`+251 MB` nạp).<br>GPU: Hỗ trợ đầy đủ. | **Rất tốt:** Khối C3k2 + C2PSA (attention) giúp tăng khả năng giữ đặc trưng biển số nhỏ, thiếu sáng hoặc bị nghiêng tốt hơn YOLOv8 trên cả biển 1 dòng & 2 dòng. | **Thấp (Dễ):** Dùng chung API `ultralytics`. |

### 3.2. Đánh giá & Đề xuất (Nhóm 2)
- **Kết luận về công cụ hiện tại:** **`YOLO26n` ĐÃ LÀ lựa chọn rất tối ưu về mặt kiến trúc và tốc độ** cho bài toán thời gian thực trên CPU (`31.32 FPS`, `31.9 ms/ảnh`, RAM đỉnh thấp nhất nhóm `418 MB`, kiến trúc NMS-free hiện đại).
- **Vấn đề thực sự cần khắc phục không nằm ở việc đổi phiên bản YOLO, mà nằm ở trọng số và dữ liệu huấn luyện:**
  1. `config.py` hiện đang đặt mặc định `PLATE_MODEL_PATH = "yolo26n.pt"` (trọng số COCO không có class biển số), buộc hệ thống phải cắt cả chiếc xe để đưa cho OCR thay vì cắt đúng khung biển số.
  2. Tập dữ liệu hiện tại chỉ có `4` ảnh train / `4` ảnh val, chưa đủ để mô hình tổng quát hóa ngoài thực tế (thiếu sáng, góc nghiêng, biển 2 dòng).
- **Đề xuất:**
  - **Giữ nguyên `YOLO26n`** làm bộ phát hiện chính, nhưng cần huấn luyện fine-tune trên tập biển số Việt Nam thực tế (tối thiểu `500–1500` ảnh đa dạng góc chụp, ánh sáng và cả biển 1 dòng/2 dòng) rồi trỏ `PLATE_MODEL_PATH` sang `best.pt` (hoặc xuất `best.onnx` để tăng thêm tốc độ trên CPU).
  - **Phương án thay thế dự phòng:** Nếu muốn tận dụng bộ trọng số biển số Việt Nam sẵn có từ cộng đồng hoặc cần độ hội tụ nhanh trên dữ liệu nhỏ, **`YOLO11n`** là lựa chọn thay thế tốt nhất (`mAP@50` hội tụ cao nhất trong thí nghiệm 15 epochs, giữ độ chính xác tốt ở biển nhỏ/nghiêng).

---

## 4. Nhóm 3: Đọc Ký tự Biển số (OCR)

Cả 4 bộ OCR được đánh giá trên cùng **44 mẫu kiểm thử** gồm 7 kịch bản: `1 dòng` (`clean`, `dark`, `blur`, `tilt` — 8 ảnh/kịch bản) và `2 dòng tổng hợp` (`clean`, `dark`, `tilt` — 4 ảnh/kịch bản). Chỉ số chính là **Tỷ lệ khớp tuyệt đối toàn biển số (Exact Match)** và **Tỷ lệ lỗi ký tự (CER)**.

### 4.1. Bảng so sánh chi tiết

| Tên công cụ | Độ chính xác (Exact Match / CER) | Tốc độ xử lý (FPS / ms) | Mức tiêu thụ tài nguyên (CPU / RAM / GPU) | Khả năng xử lý thực tế (thiếu sáng, góc nghiêng, biển số VN 1 & 2 dòng) | Độ phức tạp khi triển khai |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **`EasyOCR` (CRAFT + CRNN)** *(Đang dùng)* | Tổng: **`81.8%` (`36/44`)**.<br>- 1 dòng: Clean `100%`, Dark `100%`, **Blur `25%` (CER `9.4%`)**, Tilt `75%` (CER `3.1%`).<br>- 2 dòng: Clean/Dark/Tilt đều `100%` (nhờ hàm gom dòng theo trục Y). | **7.31 FPS** (`136.7 ms` trung vị; P95: `488.3 ms`). | CPU: **13.66 nhân**.<br>RAM đỉnh: **589 MB** (`+273 MB` nạp) — **nặng RAM nhất nhóm**.<br>GPU: Hỗ trợ PyTorch CUDA. | **Trung bình – Khá:** Đọc tốt khi ảnh rõ hoặc tối nhẹ, nhưng **yếu hẳn khi ảnh mờ** (`25%`) và dễ nhầm cặp ký tự giống hình (`B`↔`8`, `5`↔`E`, `6`↔`E` — khớp với log lỗi thực tế từng gặp); cần tự viết logic sắp xếp tọa độ Y cho biển 2 dòng. | **Thấp (Dễ):** `pip install easyocr`, tích hợp sẵn; thời gian nạp model khá lâu (`10.73 s`). |
| **`FastPlateOCR` (`cct-s-v1-global-model`, ONNX)** | Tổng: **`97.7%` (`43/44`)**.<br>- 1 dòng: Clean `100%`, Dark `100%`, **Blur `100%`**, Tilt `87.5%` (CER `1.6%`, chỉ rớt 1 ký tự).<br>- 2 dòng: Clean/Dark/Tilt đều **`100%`**. | **53.64 FPS** (`18.6 ms` trung vị; P95: `28.6 ms`) — **nhanh gấp 7.3× EasyOCR và 33.7× PaddleOCR**. | CPU: **13.65 nhân**.<br>RAM đỉnh: **120 MB** (`+45 MB` nạp).<br>GPU: Không bắt buộc (chạy siêu tốc trên CPU qua ONNX Runtime). | **Rất tốt:** Được huấn luyện chuyên biệt cho biển số xe (nhận thẳng khung biển 1 dòng & 2 dòng mà không cần bộ detect chữ trung gian); chống mờ và thiếu sáng rất tốt. *Yêu cầu:* Ảnh đầu vào phải được YOLO cắt **khít vùng biển số** (không đưa cả khung xe). | **Rất thấp (Dễ nhất):** `pip install fast-plate-ocr` (~62 KB + ONNX ~10 MB), khởi động chỉ **`0.38 s`**, không cần cài PyTorch/Paddle. |
| **`PaddleOCR` (`PP-OCRv6_medium`, tắt oneDNN)** | Tổng: **`100.0%` (`44/44`)**, **CER = `0.0%` trên toàn bộ 7 kịch bản** (Clean, Dark, Blur, Tilt, 1 dòng & 2 dòng) — **chính xác nhất nhóm**. | **1.59 FPS** (`627.0 ms` trung vị; P95: `2100.1 ms`) trên CPU do bản `medium` nặng và phải tắt oneDNN. *(Dùng bản `mobile`/RapidOCR ONNX sẽ nhanh hơn 5–10×).* | CPU: **9.98 nhân**.<br>RAM đỉnh: **270 MB** (`+405 MB` nạp).<br>GPU: Khuyến nghị GPU hoặc xuất ONNX (RapidOCR) để chạy thời gian thực. | **Xuất sắc:** Chịu thiếu sáng, mờ nặng và góc nghiêng 10° vượt trội nhất; đọc tốt cả khi vùng crop còn dư nền (do có mô-đun phát hiện chữ DBNet đi kèm); hỗ trợ tốt biển 1 & 2 dòng khi sắp xếp theo dòng. | **Cao (Khó trên Windows):** Hệ sinh thái phụ thuộc lớn (`paddlepaddle` + `paddlex`), xung đột phiên bản `numpy`; gặp lỗi `oneDNN / PIR` trên Paddle 3.3.1 Windows buộc phải đặt `enable_mkldnn=False`. |
| **`Tesseract OCR` (v5 LSTM, `--psm 6`)** | Tổng: **`59.1%` (`26/44`)** — **thấp nhất nhóm**.<br>- 1 dòng: Clean `100%`, Blur `100%`, **Dark `50%`**, **Tilt `25%` (CER `29.7%`)**.<br>- 2 dòng: Clean `75%`, **Dark `0%`**, **Tilt `25%`**. | **10.21 FPS** (`97.9 ms` trung vị; P95: `121.6 ms`). | CPU: **0.08 nhân** (chạy tiến trình con ngoài Python).<br>RAM đỉnh: **96 MB** — **nhẹ nhất nhóm**.<br>GPU: Không hỗ trợ. | **Kém cho bài toán bãi xe:** Thiết kế cho văn bản scan phẳng nên **sụp đổ mạnh khi ảnh thiếu sáng, nghiêng góc hoặc biển 2 dòng** (thường trả về chuỗi rỗng `∅` nếu không tiền xử lý nhị phân hóa thật chuẩn). | **Trung bình:** Phải cài thêm bộ cài hệ thống `Tesseract-OCR` riêng ngoài Python và cấu hình đường dẫn `.exe`. |

### 4.2. Đánh giá & Đề xuất (Nhóm 3)
- **Kết luận về công cụ hiện tại:** `EasyOCR` **KHÔNG phải lựa chọn tối ưu nhất** cho hệ thống thời gian thực trên CPU. So với các ứng viên mới, EasyOCR tốn RAM nhất (`589 MB`), độ trễ cao (`136.7 ms`, P95 gần `0.5 s`), và suy giảm mạnh khi biển bị mờ (`25%` Exact Match).
- **Công cụ đề xuất thay thế tốt nhất:**
  - **Lựa chọn số 1 (Khi đã có YOLO cắt khít biển số):** **`FastPlateOCR`**. Đạt **97.7% Exact Match**, xử lý tốt cả biển 1 dòng & 2 dòng, ảnh mờ và thiếu sáng, với tốc độ **53.64 FPS (`18.6 ms`)** và chỉ tốn **120 MB RAM**, khởi động `0.38 s`. Đây là cặp bài trùng tối ưu nhất để đi cùng `YOLO26n`.
  - **Lựa chọn số 2 (Nếu chưa cắt khít biển số hoặc ưu tiên độ chính xác tuyệt đối 100%):** **`PaddleOCR`** (nên triển khai qua `RapidOCR-ONNXRuntime` với trọng số PP-OCRv4/v5 mobile để tránh lỗi `oneDNN` trên Windows và nâng tốc độ lên mức thời gian thực).

---

## 5. Tổng kết Kiến trúc Đề xuất (End-to-End Pipeline)

Dựa trên số liệu thực đo đồng nhất trên CPU Intel Core i7-12700H, bảng dưới đây so sánh độ trễ ước tính cho 1 chu kỳ xử lý hoàn chỉnh (Khoanh vùng biển số + Đọc OCR + Nhận diện khuôn mặt):

| Thành phần | Kiến trúc hiện tại | Độ trễ đo được | Kiến trúc tối ưu đề xuất (CPU) | Độ trễ đo được |
| :--- | :--- | :---: | :--- | :---: |
| **1. Khoanh vùng biển số** | `YOLO26n` (hiện đang chạy COCO) | `31.9 ms` | **`YOLO26n` (fine-tune biển số VN)** | `31.9 ms` |
| **2. Đọc ký tự biển số** | `EasyOCR` | `136.7 ms` | **`FastPlateOCR` (ONNX)** | `18.6 ms` |
| **3. Nhận diện khuôn mặt** | `face_recognition` (dlib HOG) | `647.6 ms` | **`OpenCV YuNet + SFace` (ONNX)** | `13.0 ms` |
| **Tổng độ trễ 1 khung hình** | — | **`~816.2 ms` (~1.2 FPS)** | — | **`~63.5 ms` (~15.7 FPS)** |

### Kết luận khuyến nghị
1. **Hiệu năng tổng thể:** Chuyển đổi mô-đun khuôn mặt sang **`OpenCV YuNet + SFace`** và mô-đun OCR sang **`FastPlateOCR`** (kết hợp `YOLO26n` đã fine-tune cắt đúng vùng biển số) giúp **giảm độ trễ xử lý ~12.8 lần** (từ `~816 ms` xuống `~63.5 ms`), đồng thời **giảm mạnh mức tiêu thụ RAM** và **tăng độ chính xác trên cả hai tác vụ** (Khuôn mặt: từ `37.5%` tại ngưỡng `0.65` lên `100%`; OCR: từ `81.8%` lên `97.7%`).
2. **Tận dụng GPU có sẵn:** Máy triển khai hiện có **NVIDIA RTX 3050 (4 GB)** nhưng đang chạy PyTorch bản CPU. Nếu cài đặt `torch` hỗ trợ CUDA và `onnxruntime-gpu`, ngay cả phương án nặng như `InsightFace (ArcFace)` hay `PaddleOCR` cũng có thể đạt tốc độ thời gian thực cho cả 2 luồng camera song song.
3. **Trạng thái mã nguồn:** Theo đúng yêu cầu, báo cáo này chỉ đo kiểm độc lập và **chưa thay đổi bất kỳ thư viện nào trong mã nguồn chạy chính** (`dual_camera.py`, `config.py`, `requirements.txt`).
