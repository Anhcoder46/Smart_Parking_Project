"""Cấu hình tập trung cho hệ thống bãi đỗ xe thông minh.

- Thông số vận hành (IP camera, cổng COM, baudrate, đường dẫn model, ngưỡng nhận diện) nằm ở đây.
  Mỗi giá trị có thể ghi đè bằng biến môi trường cùng tên trong file `.env`.
- Khóa bảo mật (SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY) CHỈ đọc từ `.env`,
  không có giá trị mặc định trong mã nguồn.
"""

from __future__ import annotations

import os
from pathlib import Path

from dotenv import load_dotenv

PROJECT_ROOT = Path(__file__).resolve().parent

# Nạp .env ở thư mục dự án, kể cả khi chạy script từ thư mục khác.
load_dotenv(PROJECT_ROOT / ".env")


def _env_float(name: str, default: float) -> float:
    return float(os.getenv(name, str(default)))


def _env_int(name: str, default: int) -> int:
    return int(os.getenv(name, str(default)))


def _env_bool(name: str, default: bool) -> bool:
    raw = os.getenv(name)
    if raw is None:
        return default
    return raw.strip().lower() in {"1", "true", "yes", "on"}


def _project_path(value: str) -> str:
    """Resolve configured model paths from the project root, not the shell CWD."""
    path = Path(value).expanduser()
    if not path.is_absolute():
        path = PROJECT_ROOT / path
    return str(path.resolve())


# --- Camera -----------------------------------------------------------------
# Mặc định dùng tên mDNS cố định do firmware ESP32-S3 CAM quảng bá (không phụ thuộc IP DHCP).
# Có thể ghi đè bằng IP cụ thể trong .env; nếu IP đó đổi, cơ chế tự dò (camera_discovery.py) sẽ nối lại.
CAMERA_1_URL = os.getenv("CAMERA_1_URL", "http://parking-cam-entry.local:81/stream")  # Camera khuôn mặt
CAMERA_2_URL = os.getenv("CAMERA_2_URL", "http://parking-cam-exit.local:81/stream")  # Camera biển số / cổng

# --- Tự dò lại camera khi đổi IP (mDNS -> ARP theo MAC -> quét subnet) ---------
CAMERA_AUTO_DISCOVERY = _env_bool("CAMERA_AUTO_DISCOVERY", True)
CAMERA_1_MDNS = os.getenv("CAMERA_1_MDNS", "parking-cam-entry.local").strip()
CAMERA_2_MDNS = os.getenv("CAMERA_2_MDNS", "parking-cam-exit.local").strip()
# Vai trò khai báo trong firmware (CAMERA_ROLE_ENTRY -> "entry", CAMERA_ROLE_EXIT -> "exit").
CAMERA_1_ROLE = os.getenv("CAMERA_1_ROLE", "entry").strip().lower()
CAMERA_2_ROLE = os.getenv("CAMERA_2_ROLE", "exit").strip().lower()
# MAC tùy chọn (AA:BB:CC:DD:EE:FF) để định danh chắc chắn hơn role. Xem MAC ở Serial Monitor hoặc /status.
CAMERA_1_MAC = os.getenv("CAMERA_1_MAC", "").strip()
CAMERA_2_MAC = os.getenv("CAMERA_2_MAC", "").strip()
CAMERA_DISCOVERY_AFTER_FAILURES = max(1, _env_int("CAMERA_DISCOVERY_AFTER_FAILURES", 3))
CAMERA_DISCOVERY_COOLDOWN_SECONDS = max(5.0, _env_float("CAMERA_DISCOVERY_COOLDOWN_SECONDS", 20.0))
CAMERA_DISCOVERY_PROBE_TIMEOUT = max(0.1, _env_float("CAMERA_DISCOVERY_PROBE_TIMEOUT", 0.4))

# --- Arduino (barie / còi) ----------------------------------------------------
SERIAL_PORT = os.getenv("ARDUINO_COM_PORT", "auto")
SERIAL_BAUD_RATE = _env_int("ARDUINO_BAUD_RATE", 115200)  # phải khớp Serial.begin() trong .ino
BARRIER_BRIDGE_HOST = os.getenv("BARRIER_BRIDGE_HOST", "127.0.0.1")
BARRIER_BRIDGE_PORT = _env_int("BARRIER_BRIDGE_PORT", 5055)
BARRIER_BRIDGE_TOKEN = os.getenv("BARRIER_BRIDGE_TOKEN", "").strip()
STREAM_JPEG_QUALITY = max(30, min(95, _env_int("STREAM_JPEG_QUALITY", 85)))
STREAM_MAX_FPS = max(1.0, min(30.0, _env_float("STREAM_MAX_FPS", 12.0)))
HEADLESS_MODE = _env_bool("HEADLESS_MODE", False)

# --- Mô hình & ngưỡng nhận diện biển số (YOLO26 + FastPlateOCR) ---------------
# Never auto-select a locally trained checkpoint based only on file existence:
# an under-trained plate model can suppress the COCO vehicle fallback. Choose a
# dedicated plate model explicitly with PLATE_MODEL_PATH after validating it.
PLATE_MODEL_PATH = _project_path(os.getenv("PLATE_MODEL_PATH", "yolo26n.pt"))
_PLATE_CLASS_ID = os.getenv("PLATE_CLASS_ID", "").strip()
PLATE_CLASS_ID = _PLATE_CLASS_ID or None  # Đặt class ID khi dùng model biển số đã huấn luyện
YOLO_CONFIDENCE_THRESHOLD = _env_float("YOLO_CONFIDENCE_THRESHOLD", 0.15)
FAST_PLATE_OCR_MODEL = os.getenv("FAST_PLATE_OCR_MODEL", "cct-s-v1-global-model")
OCR_EARLY_EXIT_CONFIDENCE = _env_float("OCR_EARLY_EXIT_CONFIDENCE", 0.72)
OCR_FAST_LOCK_CONFIDENCE = _env_float("OCR_FAST_LOCK_CONFIDENCE", 0.85)
OCR_MIN_CONFIDENCE = _env_float("OCR_MIN_CONFIDENCE", 0.55)
OCR_MIN_CHAR_CONFIDENCE = _env_float("OCR_MIN_CHAR_CONFIDENCE", 0.35)
OCR_MIN_LAPLACIAN_VARIANCE = _env_float("OCR_MIN_LAPLACIAN_VARIANCE", 5.0)
PLATE_MIN_WIDTH = _env_int("PLATE_MIN_WIDTH", 60)
PLATE_MIN_HEIGHT = _env_int("PLATE_MIN_HEIGHT", 18)
PLATE_MIN_AREA = _env_int("PLATE_MIN_AREA", 900)
ENABLE_CONTOUR_OCR_FALLBACK = _env_bool("ENABLE_CONTOUR_OCR_FALLBACK", True)
VOTE_LOCK_THRESHOLD = max(1, _env_int("VOTE_LOCK_THRESHOLD", 2))
VOTE_WINDOW_SIZE = max(VOTE_LOCK_THRESHOLD, _env_int("VOTE_WINDOW_SIZE", 5))

# --- Mô hình & ngưỡng nhận diện khuôn mặt (OpenCV YuNet + SFace) --------------
YUNET_MODEL_PATH = _project_path(os.getenv("YUNET_MODEL_PATH", str(PROJECT_ROOT / "models" / "yunet.onnx")))
SFACE_MODEL_PATH = _project_path(os.getenv("SFACE_MODEL_PATH", str(PROJECT_ROOT / "models" / "sface.onnx")))
FACE_DET_SCORE_THRESHOLD = _env_float("FACE_DET_SCORE_THRESHOLD", 0.60)
# SFace dùng Cosine Distance = 1 - cosine_similarity.
# Chuẩn OpenCV SFace: cosine_similarity >= 0.363 <=> cosine_distance <= 0.637 là cùng người.
FACE_MATCH_TOLERANCE = _env_float("FACE_MATCH_TOLERANCE", 0.637)
FACE_VERIFICATION_WINDOW_SIZE = max(1, _env_int("FACE_VERIFICATION_WINDOW_SIZE", 2))
FACE_VERIFICATION_REQUIRED_MATCHES = min(
    FACE_VERIFICATION_WINDOW_SIZE,
    max(1, _env_int("FACE_VERIFICATION_REQUIRED_MATCHES", 1)),
)
FACE_MIN_SIZE = _env_int("FACE_MIN_SIZE", 48)
FACE_MIN_SHARPNESS = _env_float("FACE_MIN_SHARPNESS", 8.0)

# --- Bù sáng thích ứng khi thiếu sáng / ngược sáng (Adaptive Low-Light) -------
ENABLE_LOW_LIGHT_ENHANCE = _env_bool("ENABLE_LOW_LIGHT_ENHANCE", True)
LOW_LIGHT_LUMA_THRESHOLD = _env_float("LOW_LIGHT_LUMA_THRESHOLD", 95.0)
LOW_LIGHT_GAMMA = _env_float("LOW_LIGHT_GAMMA", 1.8)
LOW_LIGHT_CLAHE_CLIP = _env_float("LOW_LIGHT_CLAHE_CLIP", 2.0)
ESP32_AUTO_SYNC_SETTINGS = _env_bool("ESP32_AUTO_SYNC_SETTINGS", True)

# --- Khóa bảo mật (chỉ từ .env) -----------------------------------------------
SUPABASE_URL = os.getenv("SUPABASE_URL", "")
SUPABASE_SERVICE_ROLE_KEY = os.getenv("SUPABASE_SERVICE_ROLE_KEY", "")


def require_supabase_credentials() -> tuple[str, str]:
    """Trả về (url, key) hoặc báo lỗi rõ ràng nếu thiếu trong .env."""
    if not SUPABASE_URL or not SUPABASE_SERVICE_ROLE_KEY:
        raise RuntimeError(
            "Thiếu SUPABASE_URL hoặc SUPABASE_SERVICE_ROLE_KEY. "
            "Hãy sao chép .env.example thành .env và điền giá trị thật."
        )
    return SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY
