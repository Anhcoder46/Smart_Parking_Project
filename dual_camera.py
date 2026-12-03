"""Concurrent ESP32-CAM license-plate access and parking-capacity monitor."""

from __future__ import annotations

import argparse
from collections import Counter, deque
from dataclasses import dataclass
import json
import os
import threading
import time
import unicodedata
import uuid
from pathlib import Path
from typing import Any
from urllib.error import HTTPError
from urllib.parse import urlencode, urlparse
from urllib.request import urlopen, urlretrieve

import cv2
import numpy as np
import serial
from serial.tools import list_ports
import warnings
from fast_plate_ocr import LicensePlateRecognizer
from supabase import Client, create_client
from ultralytics import YOLO

# Bỏ qua cảnh báo deprecation nội bộ của torch
warnings.filterwarnings("ignore", category=UserWarning, module="torch.*")

# Tự dò lại camera khi đổi IP (mDNS / ARP / quét LAN).
from camera_discovery import CameraTarget, get_shared_discovery

# Thông số cấu hình tập trung tại config.py (khóa bảo mật đọc từ .env).
from config import (
    BARRIER_BRIDGE_HOST,
    BARRIER_BRIDGE_PORT,
    CAMERA_1_MAC,
    CAMERA_1_MDNS,
    CAMERA_1_ROLE,
    CAMERA_1_URL,
    CAMERA_2_MAC,
    CAMERA_2_MDNS,
    CAMERA_2_ROLE,
    CAMERA_2_URL,
    CAMERA_AUTO_DISCOVERY,
    CAMERA_DISCOVERY_AFTER_FAILURES,
    CAMERA_DISCOVERY_COOLDOWN_SECONDS,
    CAMERA_DISCOVERY_PROBE_TIMEOUT,
    ENABLE_LOW_LIGHT_ENHANCE,
    ENABLE_CONTOUR_OCR_FALLBACK,
    ESP32_AUTO_SYNC_SETTINGS,
    FACE_DET_SCORE_THRESHOLD,
    FACE_MIN_SHARPNESS,
    FACE_MIN_SIZE,
    FACE_MATCH_TOLERANCE,
    FACE_VERIFICATION_REQUIRED_MATCHES,
    FACE_VERIFICATION_WINDOW_SIZE,
    FAST_PLATE_OCR_MODEL,
    HEADLESS_MODE,
    LOW_LIGHT_CLAHE_CLIP,
    LOW_LIGHT_GAMMA,
    LOW_LIGHT_LUMA_THRESHOLD,
    OCR_EARLY_EXIT_CONFIDENCE,
    OCR_FAST_LOCK_CONFIDENCE,
    OCR_MIN_CHAR_CONFIDENCE,
    OCR_MIN_CONFIDENCE,
    OCR_MIN_LAPLACIAN_VARIANCE,
    PLATE_CLASS_ID,
    PLATE_MIN_AREA,
    PLATE_MIN_HEIGHT,
    PLATE_MIN_WIDTH,
    PLATE_MODEL_PATH,
    SERIAL_BAUD_RATE,
    SERIAL_PORT,
    SFACE_MODEL_PATH,
    STREAM_JPEG_QUALITY,
    STREAM_MAX_FPS,
    VOTE_LOCK_THRESHOLD,
    VOTE_WINDOW_SIZE,
    YOLO_CONFIDENCE_THRESHOLD,
    YUNET_MODEL_PATH,
    require_supabase_credentials,
)
from barrier_bridge import (
    BarrierBridgeServer,
    parse_arduino_status_line,
    request_standalone_shutdown,
)
from recognition_logic import (
    FacePresenceWindow,
    FaceVerificationWindow,
    PlateVoteLock,
    format_vn_plate as logic_format_vn_plate,
    is_valid_plate_format as logic_is_valid_plate_format,
    normalize_plate as logic_normalize_plate,
    accept_ocr_plate,
    ocr_confidence_metrics,
)

SERIAL_ACK_TIMEOUT_SECONDS = 1.0
SERIAL_RETRY_INTERVAL_SECONDS = 5.0
AUTO_SESSION_LOOKUP_CACHE_SECONDS = 2.0
ARDUINO_PORT_HINTS = (
    "arduino", "ch340", "ch341", "ch910", "wch", "cp210", "ftdi", "vid:2341",
    "vid:2a03", "vid:1a86", "usb serial port", "usb serial device",
)
SESSION_FACE_CACHE_TTL_SECONDS = 300.0
NO_PLATE_RESET_SECONDS = 1.2
VEHICLE_COOLDOWN_SECONDS = 5.0
LOCKED_PLATE_WAIT_TIMEOUT_SECONDS = 8.0
RECONNECT_DELAY_SECONDS = 2.0
# Chạy YuNet/SFace trên mọi frame của camera khuôn mặt để xác thực nhanh hơn.
FACE_RECOGNITION_FRAME_INTERVAL = 1
PEER_FACE_MAX_AGE_SECONDS = 2.0
FACE_VERIFICATION_MISS_GRACE_SECONDS = 2.0
FACE_DIAGNOSTIC_LOG_INTERVAL_SECONDS = 1.5
FRAME_WIDTH = 640
FRAME_HEIGHT = 480
ROI_GUIDE_COLOR = (190, 190, 190)
MODEL_LOCK = threading.Lock()
OCR_LOCK = threading.Lock()
FACE_LOCK = threading.Lock()


def connect_arduino(
    preferred_port: str, baud_rate: int
) -> tuple[serial.Serial | None, str | None]:
    """Open the configured Arduino port or discover a USB-serial Arduino by STATUS handshake."""
    try:
        available_ports = list(list_ports.comports())
    except Exception as error:
        print(f"[SERIAL WARNING] Không liệt kê được cổng serial: {error}")
        available_ports = []

    configured_port = (preferred_port or "auto").strip()
    candidates: list[str] = []
    if configured_port.casefold() not in {"", "auto", "none"}:
        candidates.append(configured_port)

    for info in available_ports:
        metadata = " ".join(
            str(value or "")
            for value in (info.description, info.manufacturer, info.product, info.hwid)
        ).casefold()
        if any(hint in metadata for hint in ARDUINO_PORT_HINTS):
            if info.device not in candidates:
                candidates.append(info.device)

    if not candidates:
        found = ", ".join(
            f"{info.device} ({info.description or 'unknown device'})"
            for info in available_ports
        ) or "none"
        print(f"[SERIAL WARNING] Không tìm thấy cổng Arduino/USB-serial. Cổng đang có: {found}")
        return None, None

    for port_name in candidates:
        connection: serial.Serial | None = None
        verified = False
        try:
            connection = serial.Serial(
                port_name, baud_rate, timeout=0.15, write_timeout=1
            )
            # Opening USB serial may reset an Uno; wait for setup() before asking STATUS.
            time.sleep(2.0)
            connection.reset_input_buffer()
            connection.write(b"STATUS\n")
            connection.flush()
            deadline = time.monotonic() + 1.0
            while time.monotonic() < deadline:
                response = connection.readline().decode("ascii", errors="ignore").strip()
                if response.startswith("STATUS:BARRIER="):
                    verified = True
                    print(
                        f"[SERIAL] Arduino đã kết nối tại {port_name}, {baud_rate} baud; "
                        f"handshake={response}."
                    )
                    return connection, port_name
            print(f"[SERIAL INFO] {port_name} không trả lời STATUS của firmware barie.")
        except (serial.SerialException, OSError) as error:
            print(f"[SERIAL INFO] Không kết nối được {port_name}: {error}")
        finally:
            if connection is not None and connection.is_open and not verified:
                try:
                    connection.close()
                except serial.SerialException:
                    pass

    print(
        "[SERIAL WARNING] Không tìm thấy firmware barie đang hoạt động. "
        "Kiểm tra cáp USB, COM, firmware và baud 115200."
    )
    return None, None

VEHICLE_CLASS_IDS = {2, 3, 5, 7}  # car, motorcycle, bus, truck trong tập dữ liệu COCO
VEHICLE_CLASS_NAMES = {"car", "motorcycle", "bus", "truck", "vehicle", "automobile"}


YUNET_DOWNLOAD_URL = (
    "https://github.com/opencv/opencv_zoo/raw/main/models/"
    "face_detection_yunet/face_detection_yunet_2023mar.onnx"
)
SFACE_DOWNLOAD_URL = (
    "https://github.com/opencv/opencv_zoo/raw/main/models/"
    "face_recognition_sface/face_recognition_sface_2021dec.onnx"
)


def cosine_distance(a: np.ndarray, b: np.ndarray) -> float:
    """Khoảng cách Cosine = 1 - cosine_similarity (càng gần 0 càng giống nhau)."""
    na = float(np.linalg.norm(a))
    nb = float(np.linalg.norm(b))
    if na == 0.0 or nb == 0.0:
        return 1.0
    return float(1.0 - np.dot(a, b) / (na * nb))


def _fold_error_message(value: object) -> str:
    text = str(value).casefold().replace("đ", "d")
    return "".join(
        character
        for character in unicodedata.normalize("NFKD", text)
        if not unicodedata.combining(character)
    )


@dataclass(frozen=True)
class FaceObservation:
    box: tuple[int, int, int, int]
    score: float
    landmarks: tuple[tuple[float, float], ...]
    embedding: np.ndarray | None
    sharpness: float
    quality_ok: bool
    quality_reason: str


class YuNetSFaceEngine:
    """Bộ phát hiện & nhận diện khuôn mặt tốc độ cao bằng OpenCV YuNet + SFace (ONNX)."""

    def __init__(
        self,
        yunet_path: str,
        sface_path: str,
        score_threshold: float = FACE_DET_SCORE_THRESHOLD,
        min_face_size: int = FACE_MIN_SIZE,
        min_sharpness: float = FACE_MIN_SHARPNESS,
    ) -> None:
        yn = self._ensure_model(Path(yunet_path), YUNET_DOWNLOAD_URL, "YuNet")
        sf = self._ensure_model(Path(sface_path), SFACE_DOWNLOAD_URL, "SFace")
        self.detector = cv2.FaceDetectorYN.create(
            str(yn), "", (320, 320), score_threshold, 0.3, 5000
        )
        self.recognizer = cv2.FaceRecognizerSF.create(str(sf), "")
        self.min_face_size = max(1, int(min_face_size))
        self.min_sharpness = max(0.0, float(min_sharpness))

    @staticmethod
    def _ensure_model(path: Path, url: str, label: str) -> Path:
        if path.is_file() and path.stat().st_size > 1000:
            return path
        path.parent.mkdir(parents=True, exist_ok=True)
        print(f"[AI] Không thấy model {label} tại {path}, đang tự động tải từ OpenCV Zoo...")
        urlretrieve(url, str(path))
        return path

    @staticmethod
    def _measure_face_quality(
        frame: np.ndarray,
        box: tuple[int, int, int, int],
        landmarks: tuple[tuple[float, float], ...],
        min_face_size: int,
        min_sharpness: float,
    ) -> tuple[float, bool, str]:
        left, top, right, bottom = box
        width, height = right - left, bottom - top
        crop = frame[top:bottom, left:right]
        if crop.size == 0:
            return 0.0, False, "empty crop"
        gray = cv2.cvtColor(crop, cv2.COLOR_BGR2GRAY)
        sharpness = float(cv2.Laplacian(gray, cv2.CV_64F).var())
        reasons: list[str] = []
        if min(width, height) < min_face_size:
            reasons.append("face too small")
        if sharpness < min_sharpness:
            reasons.append("face too blurry")
        if len(landmarks) != 5:
            reasons.append("five landmarks unavailable")
        else:
            points = np.asarray(landmarks, dtype=np.float32)
            rel = points - np.array([left, top], dtype=np.float32)
            inside = (
                (rel[:, 0] >= -0.08 * width)
                & (rel[:, 0] <= 1.08 * width)
                & (rel[:, 1] >= -0.08 * height)
                & (rel[:, 1] <= 1.08 * height)
            )
            eyes_apart = float(np.linalg.norm(rel[0] - rel[1])) >= 0.15 * width
            eyes_above_nose = float(np.mean(rel[:2, 1])) < float(rel[2, 1]) + 0.15 * height
            nose_above_mouth = float(rel[2, 1]) < float(np.mean(rel[3:, 1])) + 0.15 * height
            if not bool(np.all(inside)) or not eyes_apart or not eyes_above_nose or not nose_above_mouth:
                reasons.append("landmarks abnormal or partially occluded")
            else:
                eye_visibility: list[tuple[float, float]] = []
                radius_x = max(3, int(round(width * 0.10)))
                radius_y = max(3, int(round(height * 0.07)))
                for eye_x, eye_y in rel[:2]:
                    ex, ey = int(round(eye_x)), int(round(eye_y))
                    patch = gray[
                        max(0, ey - radius_y):min(height, ey + radius_y + 1),
                        max(0, ex - radius_x):min(width, ex + radius_x + 1),
                    ]
                    if patch.size:
                        eye_visibility.append((float(np.mean(patch)), float(np.std(patch))))
                if any(mean_luma < 25.0 and contrast < 12.0 for mean_luma, contrast in eye_visibility):
                    reasons.append("eye region too dark or occluded")

                lower_face = gray[
                    int(height * 0.56):max(int(height * 0.57), int(height * 0.94)),
                    int(width * 0.20):max(int(width * 0.21), int(width * 0.80)),
                ]
                if lower_face.size and float(np.std(lower_face)) < 6.0:
                    reasons.append("lower face may be covered")
        return sharpness, not reasons, "; ".join(reasons)

    def detect_face_details(self, bgr_frame: np.ndarray, encode: bool = True) -> list[FaceObservation]:
        """Return each detection with its score, five landmarks, quality, and optional SFace feature."""
        if bgr_frame is None or bgr_frame.size == 0:
            return []
        height, width = bgr_frame.shape[:2]
        with FACE_LOCK:
            self.detector.setInputSize((width, height))
            _, raw_faces = self.detector.detect(bgr_frame)
            if raw_faces is None or len(raw_faces) == 0:
                return []
            observations: list[FaceObservation] = []
            for face in raw_faces:
                x, y, w, h = float(face[0]), float(face[1]), float(face[2]), float(face[3])
                left = max(0, int(round(x)))
                top = max(0, int(round(y)))
                right = min(width, int(round(x + w)))
                bottom = min(height, int(round(y + h)))
                if right <= left or bottom <= top:
                    continue
                box = (left, top, right, bottom)
                raw_landmarks = np.asarray(face[4:14], dtype=np.float32).reshape(-1, 2)
                landmarks = tuple((float(px), float(py)) for px, py in raw_landmarks[:5])
                sharpness, quality_ok, quality_reason = self._measure_face_quality(
                    bgr_frame, box, landmarks, self.min_face_size, self.min_sharpness
                )
                embedding: np.ndarray | None = None
                if encode:
                    try:
                        aligned = self.recognizer.alignCrop(bgr_frame, face)
                        embedding = self.recognizer.feature(aligned).flatten().astype(np.float32)
                    except cv2.error:
                        quality_ok = False
                        quality_reason = "; ".join(
                            filter(None, (quality_reason, "face alignment failed"))
                        )
                observations.append(
                    FaceObservation(
                        box=box,
                        score=float(face[-1]),
                        landmarks=landmarks,
                        embedding=embedding,
                        sharpness=sharpness,
                        quality_ok=quality_ok,
                        quality_reason=quality_reason,
                    )
                )
            return observations

    def detect_and_encode(
        self, bgr_frame: np.ndarray, encode: bool = True
    ) -> tuple[list[tuple[int, int, int, int]], list[np.ndarray]]:
        """Phát hiện khuôn mặt và (tùy chọn) trích xuất vector đặc trưng SFace 128D."""
        if bgr_frame is None or bgr_frame.size == 0:
            return [], []
        height, width = bgr_frame.shape[:2]
        with FACE_LOCK:
            self.detector.setInputSize((width, height))
            _, raw_faces = self.detector.detect(bgr_frame)
            if raw_faces is None or len(raw_faces) == 0:
                return [], []
            boxes: list[tuple[int, int, int, int]] = []
            embeddings: list[np.ndarray] = []
            for face in raw_faces:
                x, y, w, h = float(face[0]), float(face[1]), float(face[2]), float(face[3])
                left = max(0, int(round(x)))
                top = max(0, int(round(y)))
                right = min(width, int(round(x + w)))
                bottom = min(height, int(round(y + h)))
                if right <= left or bottom <= top:
                    continue
                boxes.append((left, top, right, bottom))
                if encode:
                    aligned = self.recognizer.alignCrop(bgr_frame, face)
                    feature = self.recognizer.feature(aligned).flatten().astype(np.float32)
                    embeddings.append(feature)
            return boxes, embeddings


_GAMMA_LUT_CACHE: dict[float, np.ndarray] = {}
_GAMMA_LUT_LOCK = threading.Lock()
_THREAD_LOCAL_CLAHE = threading.local()


def _get_gamma_lut(gamma: float) -> np.ndarray:
    """Trả về bảng tra cứu cv2.LUT đã tính sẵn cho hệ số gamma (tốc độ gần như tức thì trên CPU)."""
    quantized = round(max(0.2, min(4.0, gamma)), 2)
    with _GAMMA_LUT_LOCK:
        lut = _GAMMA_LUT_CACHE.get(quantized)
        if lut is None:
            inv_gamma = 1.0 / quantized
            lut = np.array(
                [min(255, int(round(((i / 255.0) ** inv_gamma) * 255.0))) for i in range(256)],
                dtype=np.uint8,
            )
            _GAMMA_LUT_CACHE[quantized] = lut
        return lut


def _get_low_light_clahe() -> cv2.CLAHE:
    """Tạo/tái sử dụng đối tượng CLAHE theo từng luồng xử lý camera để tránh tranh chấp thread."""
    clahe = getattr(_THREAD_LOCAL_CLAHE, "clahe", None)
    if clahe is None:
        clip = max(0.5, float(LOW_LIGHT_CLAHE_CLIP))
        clahe = cv2.createCLAHE(clipLimit=clip, tileGridSize=(8, 8))
        _THREAD_LOCAL_CLAHE.clahe = clahe
    return clahe


def gray_world_white_balance(frame: np.ndarray, cast_ratio_threshold: float = 1.25) -> np.ndarray:
    """Correct strong channel casts from ESP32 camera auto-white-balance drift."""
    if frame is None or frame.size == 0 or len(frame.shape) != 3 or frame.shape[2] != 3:
        return frame
    means = np.asarray(cv2.mean(frame)[:3], dtype=np.float32)
    if np.any(means <= 1.0):
        return frame
    if float(np.max(means) / np.min(means)) < cast_ratio_threshold:
        return frame
    target = float(np.mean(means))
    gains = np.clip(target / means, 0.70, 1.40)
    return np.clip(frame.astype(np.float32) * gains.reshape(1, 1, 3), 0, 255).astype(np.uint8)


def enhance_low_light_frame(frame: np.ndarray) -> np.ndarray:
    """
    Tự động bù sáng thích ứng (Adaptive Gamma LUT + CLAHE nhẹ trên kênh L của LAB)
    khi khung hình hoặc vùng ROI khuôn mặt bị tối / ngược sáng.
    Không can thiệp khi khung hình đã đủ sáng (mean_luma >= LOW_LIGHT_LUMA_THRESHOLD).
    """
    if frame is None or frame.size == 0:
        return frame
    if not ENABLE_LOW_LIGHT_ENHANCE:
        return gray_world_white_balance(frame)

    # Đo nhanh độ sáng trung bình trên ảnh lấy mẫu 1/4 (giảm 16x chi phí CPU) ở kênh V (HSV)
    sampled = frame[::4, ::4]
    v_sampled = cv2.cvtColor(sampled, cv2.COLOR_BGR2HSV)[:, :, 2]
    full_luma = float(np.mean(v_sampled))
    upper_half_end = max(1, v_sampled.shape[0] // 2)
    face_luma = float(np.mean(v_sampled[:upper_half_end, :]))
    effective_luma = min(full_luma, face_luma)

    if effective_luma >= LOW_LIGHT_LUMA_THRESHOLD:
        return gray_world_white_balance(frame)

    # Tính hệ số gamma thích ứng theo mức độ tối thực tế, sau đó áp dụng qua cv2.LUT
    target_gamma = max(1.0, float(LOW_LIGHT_GAMMA))
    if target_gamma > 1.0:
        darkness_ratio = min(
            1.0,
            max(0.0, (LOW_LIGHT_LUMA_THRESHOLD - effective_luma) / max(LOW_LIGHT_LUMA_THRESHOLD, 1.0)),
        )
        adaptive_gamma = 1.0 + (target_gamma - 1.0) * min(1.0, darkness_ratio * 1.4)
        frame = cv2.LUT(frame, _get_gamma_lut(adaptive_gamma))

    # Áp dụng CLAHE nhẹ trên kênh L (không gian LAB) để kéo sáng khuôn mặt mà giữ nguyên màu sắc
    lab = cv2.cvtColor(frame, cv2.COLOR_BGR2LAB)
    l_ch, a_ch, b_ch = cv2.split(lab)
    l_enhanced = _get_low_light_clahe().apply(l_ch)
    enhanced = cv2.cvtColor(cv2.merge((l_enhanced, a_ch, b_ch)), cv2.COLOR_LAB2BGR)
    return gray_world_white_balance(enhanced)


def sync_esp32_camera_settings(camera_url: str, label: str = "") -> None:
    """
    Đồng bộ nhanh cấu hình chống tối (gainceiling, contrast, brightness, ae_level, AEC/AGC/AWB)
    qua HTTP /control của ESP32-S3 CAM khi khởi động hoặc kết nối lại.
    An toàn với webcam USB hoặc camera offline (timeout 2s, không làm crash chương trình).
    """
    if not ESP32_AUTO_SYNC_SETTINGS or not isinstance(camera_url, str):
        return
    parsed = urlparse(camera_url.strip())
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        return

    # ESP32-CAM chạy /stream ở cổng 81, còn /status và /control chạy ở cổng 80
    control_port = 80 if parsed.port in (None, 80, 81) else parsed.port
    base_url = f"{parsed.scheme}://{parsed.hostname}"
    if control_port != 80:
        base_url = f"{base_url}:{control_port}"

    tag = f"[{label}]" if label else "[ESP32]"
    is_ov3660_or_ov5640 = True  # Mặc định ưu tiên cấu hình OV3660/OV5640 cho mạch ESP32-S3 CAM
    try:
        with urlopen(f"{base_url}/status", timeout=2.0) as resp:
            status_data = json.loads(resp.read().decode("utf-8", errors="ignore"))
            if isinstance(status_data, dict):
                if "0xd3" in status_data and "0x3400" not in status_data:
                    is_ov3660_or_ov5640 = False
                elif "0x3400" in status_data:
                    is_ov3660_or_ov5640 = True
    except Exception:
        # Không truy cập được /status (không phải ESP32-CAM hoặc đang mất mạng) -> bỏ qua an toàn
        return

    if is_ov3660_or_ov5640:
        params = [
            ("aec", 1),
            ("aec2", 1),
            ("agc", 1),
            ("awb", 1),
            ("awb_gain", 1),
            ("wb_mode", 0),
            ("bpc", 1),
            ("wpc", 1),
            ("raw_gma", 1),
            ("lenc", 1),
            ("quality", 8),
            ("gainceiling", 320),  # ~20X trên dải 0..511 của OV3660/OV5640
            ("contrast", 1),
            ("brightness", 1),
            ("saturation", 0),
            ("ae_level", 4),
            ("sharpness", 2),
            ("denoise", 2),
        ]
    else:
        params = [
            ("aec", 1),
            ("aec2", 1),
            ("agc", 1),
            ("awb", 1),
            ("awb_gain", 1),
            ("wb_mode", 0),
            ("bpc", 1),
            ("wpc", 1),
            ("raw_gma", 1),
            ("lenc", 1),
            ("quality", 8),
            ("gainceiling", 4),    # GAINCEILING_32X trên OV2640
            ("contrast", 1),
            ("brightness", 1),
            ("saturation", 0),
            ("ae_level", 2),
            ("sharpness", 2),
        ]

    applied = 0
    for var, val in params:
        query = urlencode({"var": var, "val": val})
        try:
            with urlopen(f"{base_url}/control?{query}", timeout=2.0):
                applied += 1
        except HTTPError:
            # Firmware cũ trên ESP32 có thể chưa hỗ trợ biến mới (ví dụ sharpness/denoise)
            continue
        except Exception:
            break
    if applied > 0:
        sensor_label = "OV3660/OV5640" if is_ov3660_or_ov5640 else "OV2640"
        print(f"{tag} Đã đồng bộ {applied}/{len(params)} thông số sáng ESP32-S3 CAM ({sensor_label}) qua {base_url}.")


def preprocess_for_ocr(crop: np.ndarray) -> list[np.ndarray]:
    """Build RGB OCR variants with conditional gray-world balance and light sharpening."""
    if crop is None or crop.size == 0:
        return []

    bgr = cv2.cvtColor(crop, cv2.COLOR_GRAY2BGR) if len(crop.shape) == 2 else crop.copy()
    height, width = bgr.shape[:2]
    if height < 48 or width < 120:
        scale = max(2.0, 96.0 / max(height, 1))
        bgr = cv2.resize(bgr, (0, 0), fx=scale, fy=scale, interpolation=cv2.INTER_CUBIC)

    bgr = gray_world_white_balance(bgr)

    blurred = cv2.GaussianBlur(bgr, (0, 0), 1.0)
    sharpened = cv2.addWeighted(bgr, 1.20, blurred, -0.20, 0)
    lab = cv2.cvtColor(bgr, cv2.COLOR_BGR2LAB)
    l_channel, a_channel, b_channel = cv2.split(lab)
    clahe = cv2.createCLAHE(clipLimit=2.5, tileGridSize=(8, 8))
    enhanced = cv2.cvtColor(
        cv2.merge((clahe.apply(l_channel), a_channel, b_channel)), cv2.COLOR_LAB2BGR
    )
    return [
        cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB),
        cv2.cvtColor(sharpened, cv2.COLOR_BGR2RGB),
        cv2.cvtColor(enhanced, cv2.COLOR_BGR2RGB),
    ]


def normalize_plate(value: str) -> str:
    return logic_normalize_plate(value)


def format_vn_plate(value: str) -> str:
    return logic_format_vn_plate(value)


def is_valid_plate_format(plate_text: str) -> bool:
    return logic_is_valid_plate_format(plate_text)

class SharedFrames:
    def __init__(self) -> None:
        self.lock = threading.Lock()
        self.frames: dict[str, np.ndarray | None] = {"face": None, "plate": None}
        self._seqs: dict[str, int] = {"face": 0, "plate": 0}
        self._jpeg_cache: dict[str, tuple[int, int, bytes]] = {}

    def put(self, camera: str, frame: np.ndarray) -> None:
        with self.lock:
            self.frames[camera] = frame
            self._seqs[camera] = self._seqs.get(camera, 0) + 1

    def snapshot(self) -> dict[str, np.ndarray | None]:
        with self.lock:
            return {
                name: frame.copy() if frame is not None else None
                for name, frame in self.frames.items()
            }

    def get_jpeg(self, camera: str, quality: int = STREAM_JPEG_QUALITY) -> bytes | None:
        with self.lock:
            frame = self.frames.get(camera)
            seq = self._seqs.get(camera, 0)
            if frame is None:
                return None
            cached = self._jpeg_cache.get(camera)
            if cached is not None and cached[0] == seq and cached[1] == quality:
                return cached[2]
            frame_copy = frame.copy()

        ok, encoded = cv2.imencode(
            ".jpg",
            frame_copy,
            [int(cv2.IMWRITE_JPEG_QUALITY), int(quality)],
        )
        if not ok:
            return None
        jpeg_bytes = encoded.tobytes()
        with self.lock:
            if self._seqs.get(camera, 0) == seq:
                self._jpeg_cache[camera] = (seq, quality, jpeg_bytes)
        return jpeg_bytes


class LatestFrameCamera:
    """Read each camera independently and retain only its newest frame."""

    def __init__(
        self,
        name: str,
        url: str,
        stop_event: threading.Event,
        discovery_target: CameraTarget | None = None,
    ) -> None:
        self.name = name
        self.url = url
        self.initial_url = url
        self.discovery_target = discovery_target
        self.stop_event = stop_event
        self.lock = threading.Lock()
        self.frame: np.ndarray | None = None
        self.sequence = 0
        self.connected = False
        self.reconnect_count = 0
        self._timestamps: deque[float] = deque(maxlen=60)
        self.thread = threading.Thread(
            target=self._capture_loop,
            name=f"{name}-frame-reader",
            daemon=True,
        )

    def start(self) -> None:
        self.thread.start()

    def snapshot(
        self, last_sequence: int | None = None
    ) -> tuple[np.ndarray | None, int, bool]:
        with self.lock:
            is_new_frame = last_sequence is None or self.sequence != last_sequence
            frame = (
                self.frame.copy()
                if is_new_frame and self.frame is not None
                else None
            )
            return frame, self.sequence, self.connected

    def is_connected(self) -> bool:
        with self.lock:
            return self.connected

    def stats(self) -> tuple[bool, float, int]:
        """Trả về (connected, stream_fps, reconnect_count) để hiển thị HUD."""
        now = time.monotonic()
        with self.lock:
            while self._timestamps and now - self._timestamps[0] > 2.0:
                self._timestamps.popleft()
            if len(self._timestamps) >= 2:
                elapsed = self._timestamps[-1] - self._timestamps[0]
                fps = (len(self._timestamps) - 1) / elapsed if elapsed > 0 else 0.0
            else:
                fps = 0.0
            return self.connected, fps if self.connected else 0.0, self.reconnect_count

    def join(self, timeout: float | None = None) -> None:
        self.thread.join(timeout)

    def describe(self) -> dict[str, object]:
        """Trạng thái không nhạy cảm (không chứa IP) cho endpoint /health/cameras của bridge."""
        with self.lock:
            return {
                "connected": self.connected,
                "reconnects": self.reconnect_count,
                "auto_discovery": bool(CAMERA_AUTO_DISCOVERY and self.discovery_target),
                "ip_changed": self.url != self.initial_url,
            }

    def _try_rediscover(self) -> bool:
        """Tìm lại camera khi mất tín hiệu liên tiếp; trả về True nếu đã đổi sang URL mới."""
        target = self.discovery_target
        if target is None:
            return False
        try:
            new_url = get_shared_discovery(
                probe_timeout=CAMERA_DISCOVERY_PROBE_TIMEOUT,
                cooldown=CAMERA_DISCOVERY_COOLDOWN_SECONDS,
            ).find(CameraTarget(target.name, self.url, target.role, target.mdns_host, target.mac))
        except Exception as error:  # noqa: BLE001
            print(f"[{self.name} DISCOVERY ERROR] {error}")
            return False
        if new_url and new_url != self.url:
            print(f"[{self.name}] Camera đổi IP: {self.url} -> {new_url}. Đang nối lại luồng...")
            self.url = new_url
            return True
        return False

    def _capture_loop(self) -> None:
        failures = 0  # số lần mất tín hiệu liên tiếp (reset khi nhận được khung hình)
        while not self.stop_event.is_set():
            source = int(self.url) if self.url.strip().isdigit() else self.url
            capture: cv2.VideoCapture | None = None
            try:
                if isinstance(source, str):
                    sync_esp32_camera_settings(source, self.name)
                    capture = cv2.VideoCapture(
                        source,
                        cv2.CAP_FFMPEG,
                        [
                            cv2.CAP_PROP_OPEN_TIMEOUT_MSEC,
                            5000,
                            cv2.CAP_PROP_READ_TIMEOUT_MSEC,
                            5000,
                        ],
                    )
                else:
                    capture = cv2.VideoCapture(source)
                capture.set(cv2.CAP_PROP_BUFFERSIZE, 1)
                capture.set(cv2.CAP_PROP_FRAME_WIDTH, FRAME_WIDTH)
                capture.set(cv2.CAP_PROP_FRAME_HEIGHT, FRAME_HEIGHT)
                if not capture.isOpened():
                    failures += 1
                    with self.lock:
                        self.reconnect_count += 1
                    print(
                        f"[{self.name}] Không kết nối được {self.url}; "
                        f"thử lại sau {RECONNECT_DELAY_SECONDS}s."
                    )
                else:
                    print(f"[{self.name}] Đã kết nối camera.")
                    with self.lock:
                        self.frame = None
                        self.connected = True

                    while not self.stop_event.is_set():
                        success, frame = capture.read()
                        if not success or frame is None:
                            failures += 1
                            with self.lock:
                                self.reconnect_count += 1
                            print(f"[{self.name}] Mất frame; đang kết nối lại.")
                            break
                        if frame.shape[1] != FRAME_WIDTH or frame.shape[0] != FRAME_HEIGHT:
                            interp = (
                                cv2.INTER_AREA
                                if frame.shape[1] > FRAME_WIDTH or frame.shape[0] > FRAME_HEIGHT
                                else cv2.INTER_LINEAR
                            )
                            frame = cv2.resize(frame, (FRAME_WIDTH, FRAME_HEIGHT), interpolation=interp)
                        failures = 0
                        now = time.monotonic()
                        with self.lock:
                            self.frame = frame
                            self.sequence += 1
                            self._timestamps.append(now)
            except Exception as error:
                failures += 1
                with self.lock:
                    self.reconnect_count += 1
                print(f"[{self.name} CAMERA ERROR] {error}")
            finally:
                with self.lock:
                    self.connected = False
                    self.frame = None
                    self._timestamps.clear()
                if capture is not None:
                    capture.release()

            if (
                CAMERA_AUTO_DISCOVERY
                and isinstance(source, str)
                and failures >= CAMERA_DISCOVERY_AFTER_FAILURES
                and not self.stop_event.is_set()
            ):
                if self._try_rediscover():
                    failures = 0
                    continue

            if not self.stop_event.is_set():
                self.stop_event.wait(RECONNECT_DELAY_SECONDS)


class FaceCameraProcessor:
    """Read and publish face samples from the dedicated face camera only."""

    def __init__(self, face_engine: YuNetSFaceEngine) -> None:
        self.face_engine = face_engine
        self.direction = "face"
        self.hud_role = "FACE ONLY"
        self.processed_frame_count = 0
        self.cached_face_observations: list[FaceObservation] = []
        self.cached_face_frame: np.ndarray | None = None
        self.cached_face_sample_at = 0.0
        self.face_sample_sequence = 0
        self.latest_face_snapshot: tuple[
            float, np.ndarray, list[FaceObservation], int
        ] | None = None
        self.latest_plate = "FACE SENSOR"
        self.latest_face_status = "Ready"
        self.latest_status = "Waiting for a face."
        self.last_verdict = "IDLE"

    def process(self, frame: np.ndarray) -> np.ndarray:
        if frame.shape[1] != FRAME_WIDTH or frame.shape[0] != FRAME_HEIGHT:
            frame = cv2.resize(frame, (FRAME_WIDTH, FRAME_HEIGHT))
        frame = enhance_low_light_frame(frame)
        self.processed_frame_count += 1
        if self.processed_frame_count % FACE_RECOGNITION_FRAME_INTERVAL == 0:
            self.cached_face_observations = self.face_engine.detect_face_details(
                frame, encode=True
            )
            self.cached_face_frame = frame.copy()
            self.cached_face_sample_at = time.monotonic()
            self.face_sample_sequence += 1

        if self.cached_face_frame is None:
            self.cached_face_frame = frame.copy()
        self.latest_face_snapshot = (
            self.cached_face_sample_at,
            self.cached_face_frame,
            list(self.cached_face_observations),
            self.face_sample_sequence,
        )
        output = frame.copy()
        if not self.cached_face_observations:
            self.latest_face_status = "Ready"
            self.latest_status = "Waiting for one clear face."
        elif len(self.cached_face_observations) > 1:
            self.latest_face_status = "MULTIPLE FACES"
            self.latest_status = "Leave one person in the face camera view."
        else:
            observation = self.cached_face_observations[0]
            self.latest_face_status = "DETECTED" if observation.quality_ok else "LOW QUALITY"
            self.latest_status = (
                "Face is clear."
                if observation.quality_ok
                else f"Face quality is low: {observation.quality_reason or 'check lighting and focus'}."
            )

        for observation in self.cached_face_observations:
            x1, y1, x2, y2 = observation.box
            color = (40, 220, 90) if observation.quality_ok else (80, 220, 255)
            cv2.rectangle(output, (x1, y1), (x2, y2), color, 2)
            cv2.putText(
                output,
                "FACE" if observation.quality_ok else "FACE LOW QUALITY",
                (x1, max(24, y1 - 8)),
                cv2.FONT_HERSHEY_SIMPLEX,
                0.55,
                color,
                2,
            )
        return output


class GateProcessor:
    def __init__(
        self,
        plate_model: YOLO,
        plate_ocr: LicensePlateRecognizer,
        face_engine: YuNetSFaceEngine,
        database: Client,
        arduino: serial.Serial | None,
        serial_lock: threading.Lock,
        direction: str,
    ) -> None:
        if direction not in ("entry", "exit", "auto"):
            raise ValueError(f"Hướng cổng không hợp lệ: {direction}")
        self.plate_model = plate_model
        self.plate_ocr = plate_ocr
        self.face_engine = face_engine
        self.database = database
        self.arduino = arduino
        self.arduino_port: str | None = None
        self.serial_lock = serial_lock
        self.direction = direction
        self.hud_role = "PLATE / GATE"
        self.serial_port_setting = SERIAL_PORT
        self.serial_baud_rate = SERIAL_BAUD_RATE
        self.next_serial_retry_at = 0.0
        self.barrier_status_checked_at = 0.0
        self.barrier_ready_cache = False
        self.last_barrier_block_log_at = 0.0
        self.latest_barrier_status = (
            "READY" if arduino is not None and arduino.is_open else "OFFLINE"
        )
        self.session_face_encodings: dict[str, tuple[float, list[np.ndarray]]] = {}
        self.auto_session_lookup_cache: dict[str, tuple[float, dict[str, Any] | None]] = {}
        self.last_plate = ""
        self.last_verdict = "IDLE"
        self.latest_plate = "Ready"
        self.latest_face_status = "Ready"
        self.latest_status = "Waiting..."
        self.last_seen_plate_at = 0.0
        self.last_open_plate = ""
        self.last_alarm_plate = ""
        self.processed_frame_count = 0
        self.is_processing_vehicle = False
        self.cooldown_until = 0.0
        self.cooldown_absent_since: float | None = None
        self.last_output: np.ndarray | None = None
        self.last_face_boxes: list[tuple[int, int, int, int]] = []
        self.last_log_time = 0.0
        # Vote Lock cho nhận diện biển số (khóa nhanh nếu 1 frame OCR đạt >= OCR_FAST_LOCK_CONFIDENCE)
        self.vote_threshold = VOTE_LOCK_THRESHOLD
        self.plate_vote_lock = PlateVoteLock(
            VOTE_LOCK_THRESHOLD, VOTE_WINDOW_SIZE, OCR_FAST_LOCK_CONFIDENCE
        )
        self.candidate_plate = ""
        self.candidate_count = 0
        self.locked_plate = ""
        self.locked_plate_conf = 0.0
        self.locked_plate_at = 0.0
        self.locked_plate_box: tuple[int, int, int, int] | None = None
        self.cached_face_boxes: list[tuple[int, int, int, int]] = []
        self.cached_face_observations: list[FaceObservation] = []
        self.cached_face_frame: np.ndarray | None = None
        self.cached_face_sample_at = 0.0
        self.face_sample_sequence = 0
        self.face_verification = FaceVerificationWindow(
            FACE_VERIFICATION_WINDOW_SIZE, FACE_VERIFICATION_REQUIRED_MATCHES
        )
        self.entry_face_presence = FacePresenceWindow(
            FACE_VERIFICATION_WINDOW_SIZE, FACE_VERIFICATION_REQUIRED_MATCHES
        )
        self.exit_face_last_valid_at = 0.0
        self.entry_face_last_valid_at = 0.0
        self.last_face_diag_log_at = 0.0
        # A paired camera publishes its most recent face frame for cross-camera
        # fusion. The timestamp prevents an old face being paired with a new car.
        self.peer_processor: Any | None = None
        self.latest_face_snapshot: tuple[
            float, np.ndarray, list[FaceObservation], int
        ] | None = None
        model_names = self.plate_model.names
        model_labels = model_names.values() if isinstance(model_names, dict) else model_names
        self.uses_vehicle_fallback = not any(
            any(token in str(label).casefold() for token in ("plate", "license", "number"))
            for label in model_labels
        )

    def _ensure_arduino_connected(self) -> bool:
        if self.arduino is not None and self.arduino.is_open:
            return True
        now = time.monotonic()
        if now < self.next_serial_retry_at:
            return False
        self.arduino, self.arduino_port = connect_arduino(
            self.serial_port_setting, self.serial_baud_rate
        )
        self.next_serial_retry_at = time.monotonic() + SERIAL_RETRY_INTERVAL_SECONDS
        if self.arduino is None or not self.arduino.is_open:
            self.arduino_port = None
            self.latest_barrier_status = "OFFLINE"
            return False
        self.latest_barrier_status = "READY"
        return True

    def ensure_barrier_ready(self) -> bool:
        """Require a recent STATUS response before changing a parking session."""
        now = time.monotonic()
        if now - self.barrier_status_checked_at < 0.75:
            return self.barrier_ready_cache
        self.barrier_status_checked_at = now
        self.barrier_ready_cache = False
        if not self._ensure_arduino_connected():
            self.latest_barrier_status = "OFFLINE"
            return False
        connection = self.arduino
        if connection is None or not connection.is_open:
            self.arduino_port = None
            self.latest_barrier_status = "OFFLINE"
            return False

        try:
            with self.serial_lock:
                if connection.in_waiting > 0:
                    connection.reset_input_buffer()
                connection.write(b"STATUS\n")
                connection.flush()
                deadline = time.monotonic() + 0.9
                while time.monotonic() < deadline:
                    response = connection.readline().decode(
                        "ascii", errors="ignore"
                    ).strip()
                    if response.startswith("STATUS:BARRIER="):
                        self.latest_barrier_status = "READY"
                        self.barrier_ready_cache = True
                        return True
            self.latest_barrier_status = "NO ACK"
            self.next_serial_retry_at = time.monotonic() + SERIAL_RETRY_INTERVAL_SECONDS
            return False
        except (serial.SerialException, OSError) as error:
            self.latest_barrier_status = "OFFLINE"
            self.barrier_ready_cache = False
            self.barrier_status_checked_at = time.monotonic()
            try:
                if connection.is_open:
                    connection.close()
            except (serial.SerialException, OSError):
                pass
            self.arduino = None
            self.arduino_port = None
            self.next_serial_retry_at = time.monotonic() + SERIAL_RETRY_INTERVAL_SECONDS
            print(f"[SERIAL ERROR] Không truy vấn được trạng thái barie: {error}")
            return False

    def log_barrier_blocked(self, action: str, plate: str) -> None:
        now = time.monotonic()
        if now - self.last_barrier_block_log_at >= 3.0:
            print(
                f"[BARRIER BLOCKED] {action} cho {plate}: Arduino OFFLINE/NO ACK; "
                "chưa ghi hoặc đóng phiên gửi xe."
            )
            self.last_barrier_block_log_at = now

    def send_command(self, command: str) -> bool:
        clean_command = command.strip().upper()
        if not self._ensure_arduino_connected():
            self.latest_barrier_status = "OFFLINE"
            print(f"[SERIAL WARNING] Không thể gửi {clean_command}: Arduino chưa kết nối.")
            return False
        expected_responses = {
            # Current firmware replies OK:<command>; accept legacy firmware
            # replies too so either controller revision works.
            "OPEN": {"BARRIER_OPEN", "BARRIER_ALREADY_OPEN", "OK:OPEN_BARRIER"},
            "CLOSE": {"BARRIER_CLOSED", "BARRIER_ALREADY_CLOSED", "OK:CLOSE_BARRIER"},
            "ALARM": {"ALARM_STARTED", "OK:ALERT_BEEP"},
            "ALARM_ON": {"ALARM_STARTED", "OK:ALERT_BEEP"},
            "STOP_BEEP": {"OK:STOP_BEEP", "ALARM_STOPPED"},
        }
        expected = expected_responses.get(clean_command)
        if expected is None:
            print(f"[SERIAL WARNING] Lệnh không được hỗ trợ: {clean_command}")
            return False

        try:
            with self.serial_lock:
                if self.arduino.in_waiting > 0:
                    self.arduino.reset_input_buffer()
                payload = f"{clean_command}\n".encode("ascii")
                written = self.arduino.write(payload)
                if written != len(payload):
                    self.latest_barrier_status = "NO ACK"
                    print(
                        f"[SERIAL ERROR] Gửi thiếu dữ liệu cho {clean_command}: "
                        f"{written}/{len(payload)} bytes."
                    )
                    return False
                self.arduino.flush()
                deadline = time.monotonic() + SERIAL_ACK_TIMEOUT_SECONDS
                response_buffer = ""
                while time.monotonic() < deadline:
                    waiting = self.arduino.in_waiting
                    if waiting:
                        response_buffer += self.arduino.read(waiting).decode(
                            "ascii", errors="ignore"
                        )
                        lines = response_buffer.replace("\r", "\n").split("\n")
                        response_buffer = lines.pop()
                        for response in lines:
                            response = response.strip()
                            if not response:
                                continue
                            print(f"[SERIAL RESPONSE] Arduino phản hồi: {response}")
                            if response in expected:
                                self.latest_barrier_status = {
                                    "OPEN": "OPEN ACK",
                                    "CLOSE": "CLOSE ACK",
                                    "ALARM": "ALARM ACK",
                                    "ALARM_ON": "ALARM ACK",
                                    "STOP_BEEP": "BEEP OFF",
                                }[clean_command]
                                print(f"[SERIAL] Arduino xác nhận lệnh {clean_command}.")
                                return True
                    time.sleep(0.01)
            self.latest_barrier_status = "NO ACK"
            print(
                f"[SERIAL ERROR] Không nhận được phản hồi xác nhận cho "
                f"{clean_command} sau {SERIAL_ACK_TIMEOUT_SECONDS:.2f}s."
            )
            return False
        except (serial.SerialException, OSError) as error:
            self.latest_barrier_status = "OFFLINE"
            self.barrier_ready_cache = False
            self.barrier_status_checked_at = time.monotonic()
            try:
                if self.arduino.is_open:
                    self.arduino.close()
            except (serial.SerialException, OSError):
                pass
            self.arduino = None
            self.arduino_port = None
            self.next_serial_retry_at = time.monotonic() + SERIAL_RETRY_INTERVAL_SECONDS
            print(f"[SERIAL ERROR] Không gửi được lệnh {clean_command}: {error}")
            return False

    def _open_barrier_once(self, plate: str) -> bool:
        if self.last_open_plate == plate and self.last_alarm_plate != plate:
            print(f"[BARRIER] OPEN skipped: already opened for {plate} in this scan.")
            self.latest_status = f"BARRIER OPEN SKIPPED: ALREADY OPEN ({plate})"
            return False
        if not self.send_command("OPEN\n"):
            self.latest_status = "BARRIER OPEN FAILED: Arduino chưa xác nhận lệnh"
            return False

        self.last_open_plate = plate
        self.last_alarm_plate = ""
        print(f"[BARRIER] OPEN command acknowledged for {plate}.")
        return True

    def _raise_alarm_once(self, plate: str) -> bool:
        if self.last_alarm_plate == plate:
            print(f"[BARRIER] ALARM skipped: already active for {plate}.")
            return True
        if not self.send_command("ALARM\n"):
            return False
        self.last_alarm_plate = plate
        return True

    def query_hardware_status(self, probe: bool = False) -> dict[str, Any]:
        """Return live Arduino connection and barrier/buzzer status for the bridge."""
        connected = bool(self.arduino is not None and self.arduino.is_open)
        barrier = "UNKNOWN"
        beep = "UNKNOWN"
        if probe:
            if not connected:
                connected = self._ensure_arduino_connected()
            connection = self.arduino
            if connected and connection is not None and connection.is_open:
                try:
                    with self.serial_lock:
                        if connection.in_waiting > 0:
                            connection.reset_input_buffer()
                        connection.write(b"STATUS\n")
                        connection.flush()
                        deadline = time.monotonic() + 0.9
                        responded = False
                        while time.monotonic() < deadline:
                            response = connection.readline().decode(
                                "ascii", errors="ignore"
                            ).strip()
                            if response.startswith("STATUS:BARRIER="):
                                barrier, beep = parse_arduino_status_line(response)
                                self.latest_barrier_status = "READY"
                                self.barrier_ready_cache = True
                                responded = True
                                break
                        if not responded:
                            connected = False
                            self.latest_barrier_status = "NO ACK"
                except (serial.SerialException, OSError):
                    connected = False
                    self.latest_barrier_status = "OFFLINE"
                    self.barrier_ready_cache = False
                    try:
                        if connection.is_open:
                            connection.close()
                    except (serial.SerialException, OSError):
                        pass
                    self.arduino = None
                    self.arduino_port = None

        port = self.arduino_port if connected else None
        detail = (
            f"Arduino đang kết nối cùng dual_camera tại {port or 'COM'}."
            if connected
            else "Chưa kết nối được Arduino qua cổng COM."
        )
        return {
            "connected": connected,
            "port": port,
            "barrier": barrier,
            "beep": beep,
            "detail": detail,
        }

    def execute_manual_action(self, action: str) -> dict[str, Any]:
        """Execute manual dashboard `open`, `close`, or `alert` command via UART."""
        clean_action = str(action or "").strip().lower()
        if clean_action == "open":
            commands = ["OPEN"]
            ok = self.send_command("OPEN")
            if ok:
                self.last_open_plate = ""
                self.last_alarm_plate = ""
                self.latest_status = "MANUAL OPEN (DASHBOARD)"
            barrier, beep = ("OPEN", "OFF") if ok else ("UNKNOWN", "UNKNOWN")
        elif clean_action == "close":
            commands = ["CLOSE", "STOP_BEEP"]
            ok = self.send_command("CLOSE")
            if ok:
                self.send_command("STOP_BEEP")
                self.last_open_plate = ""
                self.last_alarm_plate = ""
                self.latest_status = "MANUAL CLOSE (DASHBOARD)"
            barrier, beep = ("CLOSED", "OFF") if ok else ("UNKNOWN", "UNKNOWN")
        elif clean_action == "alert":
            commands = ["ALARM"]
            ok = self.send_command("ALARM")
            if ok:
                self.latest_status = "MANUAL ALERT (DASHBOARD)"
            barrier, beep = ("CLOSED", "ON") if ok else ("UNKNOWN", "UNKNOWN")
        else:
            return {
                "ok": False,
                "action": clean_action,
                "commands": [],
                "connected": bool(self.arduino is not None and self.arduino.is_open),
                "port": self.arduino_port,
                "barrier": "UNKNOWN",
                "beep": "UNKNOWN",
                "detail": f"Hành động không hợp lệ: {clean_action}",
            }

        connected = bool(self.arduino is not None and self.arduino.is_open)
        port = self.arduino_port if connected else None
        detail = (
            f"Đã gửi lệnh {', '.join(commands)} tới Arduino ({port or 'COM'})."
            if ok
            else "Không thể gửi lệnh tới Arduino (kiểm tra kết nối USB/COM)."
        )
        return {
            "ok": ok,
            "action": clean_action,
            "commands": commands,
            "connected": connected,
            "port": port,
            "barrier": barrier,
            "beep": beep,
            "detail": detail,
        }

    def _plate_boxes(
        self, frame: np.ndarray
    ) -> tuple[list[tuple[int, int, int, int]], list[tuple[str, float, tuple[int, int, int, int]]]]:
        """Detect explicit plate boxes first; use a vehicle plate-zone only as a fallback."""
        with MODEL_LOCK:
            results = self.plate_model.predict(
                frame, conf=YOLO_CONFIDENCE_THRESHOLD, verbose=False
            )
        height, width = frame.shape[:2]
        plate_boxes: list[tuple[int, int, int, int]] = []
        vehicle_boxes: list[tuple[int, int, int, int]] = []
        all_detections: list[tuple[str, float, tuple[int, int, int, int]]] = []

        for result in results:
            names = result.names
            for box in result.boxes:
                class_id = int(box.cls[0].item())
                confidence = float(box.conf[0].item())
                label = class_name(names, class_id)
                x1, y1, x2, y2 = map(int, box.xyxy[0].tolist())
                coords = (
                    max(0, min(width, x1)),
                    max(0, min(height, y1)),
                    max(0, min(width, x2)),
                    max(0, min(height, y2)),
                )
                all_detections.append((label, confidence, coords))
                left, top, right, bottom = coords
                box_width, box_height = right - left, bottom - top
                if box_width <= 0 or box_height <= 0:
                    continue

                label_key = label.casefold()
                is_plate = (
                    class_id == int(PLATE_CLASS_ID)
                    if PLATE_CLASS_ID is not None
                    else any(token in label_key for token in ("plate", "license", "number"))
                )
                is_vehicle = (
                    class_id in VEHICLE_CLASS_IDS
                    or any(token in label_key for token in VEHICLE_CLASS_NAMES)
                )
                if is_plate:
                    if (
                        box_width < PLATE_MIN_WIDTH
                        or box_height < PLATE_MIN_HEIGHT
                        or box_width * box_height < PLATE_MIN_AREA
                    ):
                        continue
                    crop = frame[top:bottom, left:right]
                    if cv2.Laplacian(cv2.cvtColor(crop, cv2.COLOR_BGR2GRAY), cv2.CV_64F).var() < OCR_MIN_LAPLACIAN_VARIANCE:
                        continue
                    plate_boxes.append(coords)
                elif is_vehicle and self.uses_vehicle_fallback:
                    if box_width < 100 or box_height < 70:
                        continue
                    if self.uses_vehicle_fallback:
                        # Crop the lower-center plate area of a generic vehicle detection.
                        inset_x = int(round(box_width * 0.18))
                        zone = (
                            left + inset_x,
                            top + int(round(box_height * 0.52)),
                            right - inset_x,
                            bottom - max(2, int(round(box_height * 0.04))),
                        )
                        zx1, zy1, zx2, zy2 = zone
                        zone_width, zone_height = zx2 - zx1, zy2 - zy1
                        if (
                            zone_width < PLATE_MIN_WIDTH
                            or zone_height < PLATE_MIN_HEIGHT
                            or zone_width * zone_height < PLATE_MIN_AREA
                        ):
                            continue
                        crop = frame[zy1:zy2, zx1:zx2]
                        if cv2.Laplacian(cv2.cvtColor(crop, cv2.COLOR_BGR2GRAY), cv2.CV_64F).var() < OCR_MIN_LAPLACIAN_VARIANCE:
                            continue
                        vehicle_boxes.append(zone)
                    else:
                        vehicle_boxes.append(coords)

        # Never send arbitrary objects to OCR. A true plate detection has priority.
        return (plate_boxes or vehicle_boxes), all_detections

    @staticmethod
    def _contour_plate_boxes(frame: np.ndarray) -> list[tuple[int, int, int, int]]:
        """Find plate-shaped rectangular regions for OCR when YOLO misses."""
        if frame is None or frame.size == 0:
            return []
        height, width = frame.shape[:2]
        gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
        gray = cv2.GaussianBlur(gray, (5, 5), 0)
        edges = cv2.Canny(gray, 45, 140)
        horizontal_kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (17, 3))
        joined = cv2.morphologyEx(edges, cv2.MORPH_CLOSE, horizontal_kernel, iterations=2)
        contours, _ = cv2.findContours(joined, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)

        candidates: list[tuple[float, tuple[int, int, int, int]]] = []
        frame_area = float(width * height)
        for contour in contours:
            x, y, box_width, box_height = cv2.boundingRect(contour)
            area = box_width * box_height
            if box_width < PLATE_MIN_WIDTH or box_height < PLATE_MIN_HEIGHT or area < PLATE_MIN_AREA:
                continue
            aspect = box_width / max(box_height, 1)
            if not 1.35 <= aspect <= 7.0 or area > frame_area * 0.65:
                continue
            perimeter = cv2.arcLength(contour, True)
            if perimeter <= 0:
                continue
            polygon = cv2.approxPolyDP(contour, 0.04 * perimeter, True)
            rectangularity = cv2.contourArea(contour) / max(float(area), 1.0)
            if not 4 <= len(polygon) <= 8 or rectangularity < 0.35:
                continue

            # Favor wide regions near a common plate shape, while still allowing
            # two-line motorcycle plates and perspective distortion.
            shape_penalty = abs(float(np.log(aspect / 3.2)))
            candidates.append((shape_penalty, (x, y, x + box_width, y + box_height)))

        candidates.sort(key=lambda item: (item[0], -(item[1][2] - item[1][0]) * (item[1][3] - item[1][1])))
        selected: list[tuple[int, int, int, int]] = []
        for _, box in candidates:
            x1, y1, x2, y2 = box
            overlaps = False
            for sx1, sy1, sx2, sy2 in selected:
                ix1, iy1 = max(x1, sx1), max(y1, sy1)
                ix2, iy2 = min(x2, sx2), min(y2, sy2)
                intersection = max(0, ix2 - ix1) * max(0, iy2 - iy1)
                union = (x2 - x1) * (y2 - y1) + (sx2 - sx1) * (sy2 - sy1) - intersection
                if union and intersection / union >= 0.65:
                    overlaps = True
                    break
            if not overlaps:
                selected.append(box)
            if len(selected) == 3:
                break
        return selected

    def _read_plate(
        self, frame: np.ndarray, box: tuple[int, int, int, int]
    ) -> tuple[str, float, str, float]:
        """Read only a sufficiently large, sharp crop and require mean and per-character confidence."""
        height, width = frame.shape[:2]
        x1, y1, x2, y2 = box
        box_width, box_height = x2 - x1, y2 - y1
        pad_x = max(3, int(round(box_width * 0.08)))
        pad_y = max(2, int(round(box_height * 0.10)))
        x1, y1 = max(0, x1 - pad_x), max(0, y1 - pad_y)
        x2, y2 = min(width, x2 + pad_x), min(height, y2 + pad_y)
        crop = frame[y1:y2, x1:x2]
        if (
            crop.size == 0
            or crop.shape[1] < PLATE_MIN_WIDTH
            or crop.shape[0] < PLATE_MIN_HEIGHT
            or crop.shape[0] * crop.shape[1] < PLATE_MIN_AREA
        ):
            return "", 0.0, "", 0.0
        sharpness = float(cv2.Laplacian(cv2.cvtColor(crop, cv2.COLOR_BGR2GRAY), cv2.CV_64F).var())
        if sharpness < OCR_MIN_LAPLACIAN_VARIANCE:
            return "", 0.0, "", 0.0

        best_formatted = ""
        best_confidence = 0.0
        best_observation = ""
        best_observation_confidence = 0.0
        accepted_candidates: list[tuple[str, str, float]] = []

        crop_aspect = crop.shape[1] / max(crop.shape[0], 1)

        def run_ocr(image: np.ndarray) -> tuple[str, Any] | None:
            with OCR_LOCK:
                try:
                    predictions = self.plate_ocr.run(image, return_confidence=True)
                except Exception:
                    return None
            if not predictions:
                return None
            prediction = predictions[0] if isinstance(predictions, (list, tuple)) else predictions
            raw_text = str(getattr(prediction, "plate", str(prediction)) or "").replace("_", "").strip()
            if not raw_text:
                return None
            return raw_text, getattr(prediction, "char_probs", None)

        def aligned_probabilities(raw_text: str, probabilities: Any) -> list[float] | None:
            if probabilities is None:
                return None
            try:
                values = [float(value) for value in probabilities]
            except (TypeError, ValueError):
                return None
            character_count = sum(character.isalnum() for character in raw_text)
            if len(values) < character_count:
                return None
            return values[:character_count]

        for variant in preprocess_for_ocr(crop):
            readings: list[tuple[str, Any]] = []
            full_reading = run_ocr(variant)
            if full_reading is not None:
                readings.append(full_reading)

            # Rear plates with two stacked rows are much squarer than a one-line
            # plate. Read each row separately, then validate the combined plate.
            if crop_aspect <= 2.5:
                variant_height = variant.shape[0]
                upper_end = max(1, int(round(variant_height * 0.57)))
                lower_start = min(variant_height - 1, int(round(variant_height * 0.43)))
                upper = run_ocr(variant[:upper_end, :])
                lower = run_ocr(variant[lower_start:, :])
                if upper is not None and lower is not None:
                    upper_probs = aligned_probabilities(*upper)
                    lower_probs = aligned_probabilities(*lower)
                    combined_probs = (
                        upper_probs + lower_probs
                        if upper_probs is not None and lower_probs is not None
                        else None
                    )
                    readings.append((upper[0] + lower[0], combined_probs))

            for raw_text, char_probs in readings:
                metrics = ocr_confidence_metrics(raw_text, char_probs)
                confidence = metrics[0] if metrics is not None else 0.0

                if confidence > best_observation_confidence:
                    best_observation = raw_text
                    best_observation_confidence = confidence

                accepted_plate = accept_ocr_plate(
                    raw_text,
                    char_probs,
                    OCR_MIN_CONFIDENCE,
                    OCR_MIN_CHAR_CONFIDENCE,
                )
                if accepted_plate is not None:
                    accepted_candidates.append(
                        (normalize_plate(accepted_plate[0]), accepted_plate[0], accepted_plate[1])
                    )
            # Thoát sớm ngay khi 1 biến thể đạt độ tin cậy cao hoặc 2 biến thể khớp nhau.
            if accepted_candidates:
                if max(candidate[2] for candidate in accepted_candidates) >= OCR_EARLY_EXIT_CONFIDENCE:
                    break
                counts = Counter(candidate[0] for candidate in accepted_candidates)
                if max(counts.values(), default=0) >= 2:
                    break

        if accepted_candidates:
            grouped: dict[str, list[tuple[str, str, float]]] = {}
            for candidate in accepted_candidates:
                grouped.setdefault(candidate[0], []).append(candidate)
            winner = max(
                grouped.values(),
                key=lambda group: (
                    len(group),
                    sum(candidate[2] for candidate in group),
                    max(candidate[2] for candidate in group),
                ),
            )
            strongest = max(winner, key=lambda candidate: candidate[2])
            best_formatted = strongest[1]
            best_confidence = sum(candidate[2] for candidate in winner) / len(winner)

        return (
            best_formatted,
            best_confidence,
            best_observation,
            best_observation_confidence,
        )
    def _evict_session_face_cache(self, session_id: str, face_image_path: str = "") -> None:
        """Xóa cache đặc trưng khuôn mặt của phiên sau khi xe đã ra."""
        if session_id:
            self.session_face_encodings.pop(session_id, None)
        if face_image_path:
            self.session_face_encodings.pop(face_image_path, None)

    def _session_face_encodings(
        self, session_id: str, face_image_path: str
    ) -> list[np.ndarray]:
        """Tải ảnh khuôn mặt lúc vào từ bucket parking-images và cache đặc trưng SFace theo session_id."""
        cache_key = session_id or face_image_path
        if not cache_key or not face_image_path:
            return []

        now = time.monotonic()
        cached = self.session_face_encodings.get(cache_key)
        if cached is not None and now - cached[0] < SESSION_FACE_CACHE_TTL_SECONDS:
            return cached[1]

        try:
            image_bytes = self.database.storage.from_("parking-images").download(face_image_path)
            if not image_bytes:
                raise RuntimeError("Không tải được ảnh khuôn mặt phiên gửi xe từ bucket parking-images.")
            buffer = np.frombuffer(image_bytes, dtype=np.uint8)
            image_bgr = cv2.imdecode(buffer, cv2.IMREAD_COLOR)
            if image_bgr is None:
                raise RuntimeError("OpenCV không giải mã được ảnh khuôn mặt phiên gửi xe từ Supabase.")
            image_bgr = enhance_low_light_frame(image_bgr)
            observations = self.face_engine.detect_face_details(image_bgr, encode=True)
            if len(observations) != 1 or not observations[0].quality_ok:
                encodings: list[np.ndarray] = []
            else:
                encodings = [observations[0].embedding] if observations[0].embedding is not None else []
        except Exception as error:
            print(f"[FACE ERROR] Không tải/đọc được ảnh phiên gửi xe từ parking-images: {error}")
            self.session_face_encodings[cache_key] = (now, [])
            return []

        self.session_face_encodings[cache_key] = (now, encodings)
        if not encodings:
            print("[FACE WARNING] Ảnh khuôn mặt lúc vào trong parking-images không đọc được đặc trưng.")
        return encodings

    def _scan_faces(
        self,
        frame: np.ndarray,
        session_id: str,
        face_image_path: str,
        face_encodings: list[np.ndarray] | None = None,
        detected_boxes: list[tuple[int, int, int, int]] | None = None,
    ) -> tuple[str, list[tuple[int, int, int, int]], float | None]:
        """Quét và so khớp khuôn mặt cổng ra với ảnh khuôn mặt lúc vào (OpenCV YuNet + SFace)."""
        if face_encodings is None:
            display_boxes, encodings = self.face_engine.detect_and_encode(frame, encode=True)
        else:
            display_boxes = detected_boxes if detected_boxes is not None else self.cached_face_boxes
            encodings = face_encodings

        if not display_boxes:
            return "FACE_NOT_DETECTED", display_boxes, None
        if len(display_boxes) != 1:
            return "MULTIPLE_FACES", display_boxes, None
        if not encodings:
            return "FACE_NOT_DETECTED", display_boxes, None
        if len(encodings) != 1:
            return "MULTIPLE_FACES", display_boxes, None
        if not face_image_path:
            return "FACE_REFERENCE_UNAVAILABLE", display_boxes, None

        reference_encodings = self._session_face_encodings(session_id, face_image_path)
        if not reference_encodings:
            return "FACE_REFERENCE_UNAVAILABLE", display_boxes, None

        min_dist = min(cosine_distance(ref_emb, encodings[0]) for ref_emb in reference_encodings)
        is_match = min_dist <= FACE_MATCH_TOLERANCE
        print(
            f"[{self.direction.upper()} FACE] SFace Cosine Distance = {min_dist:.3f} "
            f"(Ngưỡng Tolerance = {FACE_MATCH_TOLERANCE}) -> {'KHỚP (MATCH)' if is_match else 'KHÔNG KHỚP (MISMATCH)'}"
        )
        if is_match:
            return "MATCH", display_boxes, min_dist
        return "FACE_MISMATCH", display_boxes, min_dist

    def _capture_face_crop(
        self,
        frame: np.ndarray,
        detected_boxes: list[tuple[int, int, int, int]] | None = None,
    ) -> tuple[str, list[tuple[int, int, int, int]], bytes | None]:
        """Bắt và cắt khuôn mặt thực tế tại cổng bằng OpenCV YuNet."""
        boxes = (
            detected_boxes
            if detected_boxes is not None
            else self.face_engine.detect_and_encode(frame, encode=False)[0]
        )
        if not boxes:
            return "FACE_NOT_DETECTED", boxes, None
        if len(boxes) != 1:
            return "MULTIPLE_FACES", boxes, None

        left, top, right, bottom = boxes[0]
        height, width = frame.shape[:2]
        padding_x = (right - left) // 4
        padding_y = (bottom - top) // 4
        crop = frame[
            max(0, top - padding_y):min(height, bottom + padding_y),
            max(0, left - padding_x):min(width, right + padding_x),
        ]
        if crop.size == 0:
            return "FACE_NOT_DETECTED", boxes, None
        success, encoded = cv2.imencode(".jpg", crop, [cv2.IMWRITE_JPEG_QUALITY, 90])
        if not success:
            raise RuntimeError("Không mã hóa được ảnh khuôn mặt.")
        return "FACE_CAPTURED", boxes, encoded.tobytes()

    def _capture_entry_face(
        self,
        frame: np.ndarray,
        detected_boxes: list[tuple[int, int, int, int]] | None = None,
    ) -> tuple[str, list[tuple[int, int, int, int]], bytes | None]:
        """Giữ tương thích ngược: cắt khuôn mặt xe vào qua _capture_face_crop."""
        return self._capture_face_crop(frame, detected_boxes)

    def _upload_face_image(self, folder: str, face_image: bytes) -> str:
        """Tải ảnh khuôn mặt lên bucket private parking-images theo thư mục nghiệp vụ."""
        clean_folder = folder.strip("/")
        face_path = f"{clean_folder}/{uuid.uuid4().hex}.jpg"
        self.database.storage.from_("parking-images").upload(
            path=face_path,
            file=face_image,
            file_options={"content-type": "image/jpeg", "upsert": "false"},
        )
        return face_path

    def _remove_face_image_safe(self, face_path: str | None) -> None:
        """Xóa an toàn ảnh mồ côi trên Storage khi bước ghi DB phía sau thất bại."""
        if not face_path:
            return
        try:
            self.database.storage.from_("parking-images").remove([face_path])
        except Exception as cleanup_error:
            print(f"[STORAGE WARNING] Không xóa được ảnh mồ côi {face_path}: {cleanup_error}")

    def _find_active_session(self, formatted_plate: str) -> dict[str, Any] | None:
        print("Đang tìm phiên gửi xe trong DB: ", formatted_plate)
        norm_search = normalize_plate(formatted_plate)
        matched: dict[str, Any] | None = None
        lookup_succeeded = False
        try:
            response = (
                self.database.table("parking_sessions")
                .select("id, license_plate, face_image_path, time_in")
                .eq("status", "active")
                .eq("license_plate", formatted_plate)
                .execute()
            )
            rows = response.data or []
            lookup_succeeded = True
            if rows:
                matched = rows[0]
        except Exception as error:
            print(f"[SUPABASE ERROR] Truy vấn active session exact thất bại: {error}")

        if matched is None:
            lookup_succeeded = False
            try:
                response = (
                    self.database.table("parking_sessions")
                    .select("id, license_plate, face_image_path, time_in")
                    .eq("status", "active")
                    .execute()
                )
                sessions = response.data or []
                lookup_succeeded = True
                matched = next(
                    (
                        session for session in sessions
                        if normalize_plate(str(session.get("license_plate", ""))) == norm_search
                    ),
                    None,
                )
            except Exception as error:
                print(f"[SUPABASE ERROR] Truy vấn active sessions fallback thất bại: {error}")

        if not lookup_succeeded:
            raise RuntimeError(
                f"Không thể xác minh phiên đang gửi xe cho biển số {formatted_plate}."
            )

        if matched is None:
            print(f"[DB] No active session for {formatted_plate}.")
        else:
            print(f"[DB MATCH] Tìm thấy phiên gửi xe ID: {matched.get('id')} cho biển số {formatted_plate}")
        return matched

    def _find_active_session_cached(self, formatted_plate: str) -> dict[str, Any] | None:
        cache_key = normalize_plate(formatted_plate)
        cached = self.auto_session_lookup_cache.get(cache_key)
        if (
            cached is not None
            and time.monotonic() - cached[0] < AUTO_SESSION_LOOKUP_CACHE_SECONDS
        ):
            return cached[1]
        session = self._find_active_session(formatted_plate)
        self.auto_session_lookup_cache[cache_key] = (time.monotonic(), session)
        return session

    def _create_entry_session(
        self,
        plate: str,
        plate_confidence: float,
        face_image: bytes,
        face_confidence: float,
    ) -> dict[str, Any]:
        face_path = self._upload_face_image("entry-faces", face_image)
        try:
            response = self.database.rpc(
                "parking_check_in",
                {
                    "p_license_plate": plate,
                    "p_recognized_name": None,
                    "p_face_image_path": face_path,
                    "p_plate_confidence": round(plate_confidence * 100, 2),
                    "p_face_confidence": round(face_confidence, 2),
                },
            ).execute()
        except Exception:
            self._remove_face_image_safe(face_path)
            raise
        if not response.data:
            self._remove_face_image_safe(face_path)
            raise RuntimeError("Supabase không trả về kết quả tạo phiên gửi xe.")
        return response.data

    def _complete_exit_session(
        self,
        plate: str,
        plate_confidence: float,
        face_image: bytes,
        face_confidence: float,
    ) -> dict[str, Any]:
        exit_face_path = self._upload_face_image("exit-faces", face_image)
        try:
            response = self.database.rpc(
                "parking_check_out",
                {
                    "p_license_plate": plate,
                    "p_face_confidence": round(face_confidence, 2),
                    "p_exit_face_image_path": exit_face_path,
                    "p_plate_confidence": round(plate_confidence * 100, 2),
                },
            ).execute()
        except Exception:
            self._remove_face_image_safe(exit_face_path)
            raise
        if not response.data:
            self._remove_face_image_safe(exit_face_path)
            raise RuntimeError("Supabase không trả về kết quả đóng phiên gửi xe.")
        return response.data

    def _record_denied_exit_log(
        self,
        session: dict[str, Any],
        plate_text: str,
        plate_confidence: float,
        face_confidence: float | None,
        exit_image_path: str | None = None,
    ) -> bool:
        try:
            self.database.table("parking_logs").insert({
                "session_id": session.get("id"),
                "direction": "exit",
                "license_plate": session.get("license_plate") or plate_text,
                "face_match": False,
                "plate_confidence": round(plate_confidence * 100, 2),
                "face_confidence": round(face_confidence, 2) if face_confidence is not None else None,
                "is_authorized": False,
                "image_path": exit_image_path,
            }).execute()
            return True
        except Exception as error:
            print(f"[SUPABASE ERROR] Không ghi được log từ chối cổng ra: {error}")
            return False

    def _record_face_mismatch(self, plate_text: str) -> None:
        description = (
            f"CẢNH BÁO: Phát hiện người lạ điều khiển phương tiện {plate_text}"
        )
        try:
            self.database.table("system_logs").insert({
                "action_type": "FACE_MISMATCH",
                "description": description,
            }).execute()
            print(f"[SUPABASE] Đã ghi log xâm nhập: {description}")
        except Exception as error:
            print(f"[SUPABASE ERROR] Không ghi được cảnh báo xâm nhập: {error}")

    def _log_face_diagnostic(self, now: float, message: str) -> None:
        if now - self.last_face_diag_log_at >= FACE_DIAGNOSTIC_LOG_INTERVAL_SECONDS:
            print(f"[{self.direction.upper()} FACE] {message}")
            self.last_face_diag_log_at = now

    def _reset_face_windows(
        self,
        *,
        reset_entry: bool = True,
        reset_exit: bool = True,
        identity: str = "",
        reason: str = "",
    ) -> None:
        if reset_exit:
            if reason and self.face_verification.samples:
                print(
                    f"[{self.direction.upper()} FACE] Đặt lại bộ đếm xác nhận khuôn mặt ({reason})."
                )
            self.face_verification.reset(identity)
            self.exit_face_last_valid_at = 0.0
        if reset_entry:
            if reason and self.entry_face_presence.samples:
                print(
                    f"[{self.direction.upper()} FACE] Đặt lại bộ đếm khuôn mặt vào ({reason})."
                )
            self.entry_face_presence.reset(identity)
            self.entry_face_last_valid_at = 0.0

    def _maybe_reset_face_window_on_miss(
        self,
        *,
        window: Any,
        last_valid_at: float,
        now: float,
        identity: str,
        reason: str,
        multiple_faces: bool,
        reset_entry: bool,
        reset_exit: bool,
    ) -> None:
        if multiple_faces:
            self._reset_face_windows(
                reset_entry=reset_entry,
                reset_exit=reset_exit,
                identity=identity,
                reason=reason,
            )
        elif window.identity != identity:
            self._reset_face_windows(
                reset_entry=reset_entry,
                reset_exit=reset_exit,
                identity=identity,
            )
        elif window.samples and (
            last_valid_at <= 0.0
            or now - last_valid_at >= FACE_VERIFICATION_MISS_GRACE_SECONDS
        ):
            self._reset_face_windows(
                reset_entry=reset_entry,
                reset_exit=reset_exit,
                identity=identity,
                reason=f"{reason} quá {FACE_VERIFICATION_MISS_GRACE_SECONDS:.1f}s",
            )

    def _maybe_reset_exit_face_on_miss(
        self, now: float, identity: str, reason: str, multiple_faces: bool = False
    ) -> None:
        self._maybe_reset_face_window_on_miss(
            window=self.face_verification,
            last_valid_at=self.exit_face_last_valid_at,
            now=now,
            identity=identity,
            reason=reason,
            multiple_faces=multiple_faces,
            reset_entry=False,
            reset_exit=True,
        )

    def _maybe_reset_entry_face_on_miss(
        self, now: float, identity: str, reason: str, multiple_faces: bool = False
    ) -> None:
        self._maybe_reset_face_window_on_miss(
            window=self.entry_face_presence,
            last_valid_at=self.entry_face_last_valid_at,
            now=now,
            identity=identity,
            reason=reason,
            multiple_faces=multiple_faces,
            reset_entry=True,
            reset_exit=False,
        )

    def process(self, frame: np.ndarray) -> np.ndarray:
        if frame.shape[1] != FRAME_WIDTH or frame.shape[0] != FRAME_HEIGHT:
            frame = cv2.resize(frame, (FRAME_WIDTH, FRAME_HEIGHT))
        frame = enhance_low_light_frame(frame)
        now = time.monotonic()
        if self.is_processing_vehicle:
            if now < self.cooldown_until:
                return (
                    self.last_output.copy()
                    if self.last_output is not None
                    else frame.copy()
                )
            else:
                present_boxes, _ = self._plate_boxes(frame)
                if not present_boxes and ENABLE_CONTOUR_OCR_FALLBACK:
                    present_boxes = self._contour_plate_boxes(frame)
                if present_boxes:
                    self.cooldown_absent_since = None
                    return (
                        self.last_output.copy()
                        if self.last_output is not None
                        else frame.copy()
                    )
                else:
                    if self.cooldown_absent_since is None:
                        self.cooldown_absent_since = now
                    if now - self.cooldown_absent_since < NO_PLATE_RESET_SECONDS:
                        return (
                            self.last_output.copy()
                            if self.last_output is not None
                            else frame.copy()
                        )

                    self.is_processing_vehicle = False
                    self.cooldown_until = 0.0
                    self.cooldown_absent_since = None
                    self.last_open_plate = ""
                    self.last_alarm_plate = ""
                    self.last_seen_plate_at = 0.0
                    self.candidate_plate = ""
                    self.candidate_count = 0
                    self.plate_vote_lock.clear()
                    self.locked_plate = ""
                    self.locked_plate_conf = 0.0
                    self.locked_plate_at = 0.0
                    self.locked_plate_box = None
                    self._reset_face_windows()

        self.processed_frame_count += 1
        output = frame.copy()
        height, width = frame.shape[:2]
        face_roi = frame
        plate_roi = frame

        if (
            self.locked_plate
            and self.locked_plate_at > 0.0
            and now - self.locked_plate_at >= LOCKED_PLATE_WAIT_TIMEOUT_SECONDS
        ):
            self.plate_vote_lock.clear()
            self.locked_plate = ""
            self.locked_plate_conf = 0.0
            self.locked_plate_at = 0.0
            self.locked_plate_box = None
            self.candidate_plate = ""
            self.candidate_count = 0
            self.last_open_plate = ""
            self.last_alarm_plate = ""
            self._reset_face_windows(
                reason="hết thời gian chờ khuôn mặt cho biển số đã khóa"
            )

        # ==========================================================
        # 1. Quét YOLO và OCR trên toàn khung hình (bỏ qua nếu đã khóa biển số)
        # ==========================================================
        candidate_boxes: list[tuple[int, int, int, int]] = []
        all_detections: list[tuple[str, float, tuple[int, int, int, int]]] = []
        fallback_boxes: list[tuple[int, int, int, int]] = []
        plate_text = ""
        plate_confidence = 0.0
        ocr_observation = ""
        ocr_observation_confidence = 0.0
        selected_box: tuple[int, int, int, int] | None = None

        if self.locked_plate:
            plate_text = self.locked_plate
            plate_confidence = self.locked_plate_conf
            ocr_observation = self.locked_plate
            ocr_observation_confidence = self.locked_plate_conf
            selected_box = self.locked_plate_box
            plate_valid = True
            self.latest_plate = self.locked_plate
        else:
            candidate_boxes, all_detections = self._plate_boxes(plate_roi)

            # Emit periodic diagnostics even when YOLO sees nothing, so a missing
            # plate can be distinguished from OCR rejection in the console.
            if now - self.last_log_time > 1.5:
                if all_detections:
                    det_summary = ", ".join(f"{lbl}:{c:.2f}@{box}" for lbl, c, box in all_detections)
                    print(f"[{self.direction.upper()} YOLO] Detections: {det_summary}")
                else:
                    print(f"[{self.direction.upper()} YOLO] No objects detected in the frame.")
                self.last_log_time = now

            # Vẽ bounding box tất cả các vật thể YOLO phát hiện được (màu cam nhạt)
            for label, conf, (bx1, by1, bx2, by2) in all_detections:
                cv2.rectangle(output, (bx1, by1), (bx2, by2), (255, 140, 0), 1)
                cv2.putText(
                    output,
                    f"{label} {conf:.2f}",
                    (bx1, max(16, by1 - 4)),
                    cv2.FONT_HERSHEY_SIMPLEX,
                    0.45,
                    (255, 140, 0),
                    1,
                )

            # Run OCR only on detector crops or plate-shaped contour crops.
            for box in candidate_boxes:
                text, conf, observation, observation_conf = self._read_plate(frame, box)
                if observation_conf > ocr_observation_confidence:
                    ocr_observation = observation
                    ocr_observation_confidence = observation_conf
                if conf > plate_confidence:
                    plate_text, plate_confidence, selected_box = text, conf, box
                if plate_text and plate_confidence >= OCR_EARLY_EXIT_CONFIDENCE:
                    break

            # A detector box may still be too loose for OCR. Search for plate-shaped
            # contour crops when YOLO misses the plate or its proposed crops fail OCR.
            if ENABLE_CONTOUR_OCR_FALLBACK and not plate_text:
                fallback_boxes = self._contour_plate_boxes(frame)
                for fallback_box in fallback_boxes:
                    if fallback_box in candidate_boxes:
                        continue
                    fb_text, fb_conf, fb_observation, fb_observation_conf = self._read_plate(
                        frame, fallback_box
                    )
                    if fb_observation_conf > ocr_observation_confidence:
                        ocr_observation = fb_observation
                        ocr_observation_confidence = fb_observation_conf
                    if fb_conf > plate_confidence:
                        plate_text, plate_confidence, selected_box = fb_text, fb_conf, fallback_box
                    if plate_text and plate_confidence >= OCR_EARLY_EXIT_CONFIDENCE:
                        break

            plate_valid = bool(
                plate_text
                and is_valid_plate_format(plate_text)
                and plate_confidence >= OCR_MIN_CONFIDENCE
            )
            if (candidate_boxes or fallback_boxes) and self.processed_frame_count % 30 == 0:
                print(
                    f"[{self.direction.upper()} OCR] source={'detector+contour fallback' if fallback_boxes else 'detector'} "
                    f"crops={len(candidate_boxes) + len(fallback_boxes)} "
                    f"raw={ocr_observation or 'none'} raw_conf={ocr_observation_confidence:.2f} "
                    f"accepted={plate_text or 'none'} conf={plate_confidence:.2f} "
                    f"valid={plate_valid}"
                )
            if plate_valid:
                if (
                    self.last_seen_plate_at
                    and now - self.last_seen_plate_at >= NO_PLATE_RESET_SECONDS
                ):
                    self.last_open_plate = ""
                    self.last_alarm_plate = ""
                self.last_seen_plate_at = now
            else:
                plate_text = ""
                plate_confidence = 0.0

            self.locked_plate = self.plate_vote_lock.observe(
                plate_text, plate_confidence, plate_valid
            )
            self.locked_plate_conf = self.plate_vote_lock.locked_confidence
            self.candidate_plate = self.locked_plate or plate_text
            self.candidate_count = self.plate_vote_lock.vote_count
            if self.locked_plate:
                self.locked_plate_at = now
                self.locked_plate_box = selected_box
                self.latest_plate = self.locked_plate
            elif plate_valid:
                self.latest_status = (
                    f"Confirming plate {plate_text}: {self.candidate_count}/"
                    f"{self.vote_threshold} matching votes"
                )
            elif now - self.last_seen_plate_at >= NO_PLATE_RESET_SECONDS:
                self.latest_plate = "Not detected"
                self.candidate_plate = ""
                self.candidate_count = 0
                self.plate_vote_lock.clear()
                self.locked_plate = ""
                self.locked_plate_conf = 0.0
                self.locked_plate_at = 0.0
                self.locked_plate_box = None
                self.last_open_plate = ""
                self.last_alarm_plate = ""
                self._reset_face_windows()

        # Access control is driven only by a completed majority vote lock.
        target_plate = self.locked_plate
        has_usable_plate = bool(target_plate and is_valid_plate_format(target_plate))
        effective_direction = self.direction
        active_session_for_plate: dict[str, Any] | None = None
        session_lookup_error: Exception | None = None
        if self.direction == "auto" and has_usable_plate:
            try:
                active_session_for_plate = self._find_active_session_cached(target_plate)
                effective_direction = "exit" if active_session_for_plate else "entry"
            except Exception as error:
                session_lookup_error = error

        # ==========================================================
        # 2. LUỒNG QUÉT KHUÔN MẶT (OpenCV YuNet + SFace, độc lập biển số)
        # ==========================================================
        if self.direction != "auto":
            if self.processed_frame_count % FACE_RECOGNITION_FRAME_INTERVAL == 0:
                self.cached_face_observations = self.face_engine.detect_face_details(
                    face_roi, encode=True
                )
                self.cached_face_boxes = [item.box for item in self.cached_face_observations]
                self.cached_face_frame = face_roi.copy()
                self.cached_face_sample_at = now
                self.face_sample_sequence += 1

            face_observations = list(self.cached_face_observations)
            face_boxes = [item.box for item in face_observations]
            face_encodings = [
                item.embedding for item in face_observations if item.embedding is not None
            ]
            local_face_frame = self.cached_face_frame if self.cached_face_frame is not None else face_roi
            self.latest_face_snapshot = (
                self.cached_face_sample_at,
                local_face_frame,
                face_observations,
                self.face_sample_sequence,
            )
        else:
            # In the one-gate setup the second feed is plate-only. Read face
            # embeddings only from the dedicated face camera to avoid wasting CPU.
            face_observations = []
            face_boxes = []
            face_encodings = []
            local_face_frame = face_roi

        decision_face_frame = local_face_frame
        decision_face_observations = face_observations
        decision_face_boxes = face_boxes
        decision_face_encodings = face_encodings
        decision_face_source = "local"
        decision_face_sample_key = f"{self.direction}:{self.face_sample_sequence}"
        peer = self.peer_processor
        peer_snapshot = peer.latest_face_snapshot if peer is not None else None
        if peer_snapshot is not None and 0.0 <= now - peer_snapshot[0] <= PEER_FACE_MAX_AGE_SECONDS:
            _, peer_frame, peer_observations, peer_sample_id = peer_snapshot
            local_face_valid = (
                len(face_observations) == 1
                and face_observations[0].embedding is not None
                and face_observations[0].quality_ok
            )
            peer_face_valid = (
                len(peer_observations) == 1
                and peer_observations[0].embedding is not None
                and peer_observations[0].quality_ok
            )

            # Cars may show the driver and plate to the same camera; a paired
            # camera can provide a clearer face sample for motorcycles.
            labels = {label.casefold() for label, _, _ in all_detections}
            is_car = any(label in {"car", "automobile"} for label in labels)
            use_peer = (
                (peer_face_valid and (not is_car or not local_face_valid))
                or (not face_observations and bool(peer_observations))
            )
            if use_peer:
                decision_face_frame = peer_frame
                decision_face_observations = list(peer_observations)
                decision_face_boxes = [item.box for item in peer_observations]
                decision_face_encodings = [
                    item.embedding
                    for item in peer_observations
                    if item.embedding is not None
                ]
                decision_face_source = f"{peer.direction} camera"
                decision_face_sample_key = f"{peer.direction}:{peer_sample_id}"

        face_single_found = (
            len(decision_face_observations) == 1
            and len(decision_face_encodings) == 1
        )
        face_detected = face_single_found
        selected_face = decision_face_observations[0] if face_single_found else None
        face_quality_ok = bool(selected_face and selected_face.quality_ok)
        face_detector_score = selected_face.score if selected_face else 0.0
        face_quality_reason = selected_face.quality_reason if selected_face else ""
        if decision_face_observations:
            if self.processed_frame_count % 20 == 0:
                face_quality_details = "; ".join(
                    (
                        f"box={item.box} size={item.box[2] - item.box[0]}x{item.box[3] - item.box[1]} "
                        f"score={item.score:.2f} sharpness={item.sharpness:.1f} "
                        f"quality={'OK' if item.quality_ok else 'LOW'}"
                        + (f" reason={item.quality_reason}" if item.quality_reason else "")
                    )
                    for item in decision_face_observations
                )
                print(
                    f"[{self.direction.upper()} KHUÔN MẶT] Phát hiện "
                    f"{len(decision_face_observations)} khuôn mặt từ {decision_face_source}: "
                    f"{face_quality_details}"
                )
            self.latest_face_status = f"Phát hiện {len(decision_face_observations)} khuôn mặt"
        else:
            self.latest_face_status = "Chưa thấy khuôn mặt"

        # ==========================================================
        # 3. HỢP NHẤT QUYẾT ĐỊNH & ĐIỀU KHIỂN CỔNG (THEO PHIÊN GỬI XE)
        # ==========================================================
        verdict = "IDLE"
        face_distance: float | None = None
        face_confidence: float | None = None
        face_matched: bool | None = None
        face_display_name = ""
        face_verified: bool | None = None
        access_granted = False

        if session_lookup_error is not None:
            verdict = "DATABASE_ERROR"
            self.latest_status = f"Session lookup failed: {session_lookup_error}"
        elif effective_direction == "entry":
            if has_usable_plate:
                self._reset_face_windows(reset_entry=False, reset_exit=True)
                entry_identity = f"entry:{normalize_plate(target_plate)}"
                if not face_detected:
                    multiple_faces = len(decision_face_observations) > 1
                    self._maybe_reset_entry_face_on_miss(
                        now,
                        entry_identity,
                        "MULTIPLE_FACES" if multiple_faces else "NO_FACE",
                        multiple_faces=multiple_faces,
                    )
                    verdict = "NO_FACE"
                    if multiple_faces:
                        self._log_face_diagnostic(
                            now, "Phát hiện nhiều khuôn mặt ở cổng vào -> đặt lại bộ đếm."
                        )
                        self.latest_status = "Multiple faces detected. Please leave one person in the camera view."
                    else:
                        self.latest_status = "NO_FACE: Face not detected. Please look toward the camera."
                elif not face_quality_ok:
                    self._maybe_reset_entry_face_on_miss(
                        now,
                        entry_identity,
                        f"FACE_QUALITY_LOW ({face_quality_reason or 'low quality'})",
                        multiple_faces=False,
                    )
                    self._log_face_diagnostic(
                        now,
                        f"Bỏ qua frame khuôn mặt vào (chất lượng thấp: {face_quality_reason or 'không rõ'}).",
                    )
                    verdict = "FACE_QUALITY_LOW"
                    detail = f" ({face_quality_reason})" if face_quality_reason else ""
                    self.latest_status = (
                        "Face image is unclear or partly covered. Please remove the obstruction "
                        f"and look straight at the camera{detail}."
                    )
                else:
                    self.entry_face_last_valid_at = now
                    face_ready, mean_detector_score = self.entry_face_presence.observe(
                        entry_identity,
                        decision_face_sample_key,
                        face_detector_score,
                    )
                    if not face_ready:
                        verdict = "WAITING_FACE"
                        self.latest_status = (
                            f"Checking face quality across frames "
                            f"({len(self.entry_face_presence.samples)}/"
                            f"{self.entry_face_presence.required_samples}). Hold still."
                        )
                    else:
                        _, _, face_image = self._capture_entry_face(
                            decision_face_frame, decision_face_boxes
                        )
                        if face_image is not None and not self.ensure_barrier_ready():
                            verdict = "BARRIER_OFFLINE"
                            self.log_barrier_blocked("CHECK-IN", target_plate)
                            self.latest_status = (
                                "Barrier controller is offline or did not answer STATUS. "
                                "Check USB, COM port and upload the barrier firmware."
                            )
                        elif face_image is not None:
                            face_confidence = max(0.0, min(100.0, mean_detector_score * 100.0))
                            try:
                                self._create_entry_session(
                                    target_plate,
                                    max(plate_confidence, self.locked_plate_conf),
                                    face_image,
                                    face_confidence,
                                )
                                self.auto_session_lookup_cache.pop(normalize_plate(target_plate), None)
                                verdict = "ACCEPTED"
                                face_matched = True
                                face_verified = True
                                face_display_name = "CAPTURED"
                                if self._open_barrier_once(target_plate):
                                    access_granted = True
                                    self.latest_status = f"Session created: {target_plate} - OPENING"
                                    print(f"[ENTRY SUCCESS] {target_plate} face captured & session opened.")
                            except Exception as error:
                                error_text = _fold_error_message(error)
                                if "capacity" in error_text or "suc chua toi da" in error_text:
                                    verdict = "CAPACITY_FULL"
                                    self.latest_status = "Parking capacity is full."
                                elif "already has an active" in error_text or ("phien gui xe" in error_text and "dang mo" in error_text):
                                    verdict = "ALREADY_PARKED"
                                    self.latest_status = f"Vehicle {target_plate} already has an active session."
                                else:
                                    verdict = "DATABASE_ERROR"
                                    self.latest_status = f"Check-in failed: {error}"
                                    print(f"[SUPABASE ERROR] Check-in thất bại cho {target_plate}: {error}")
                        else:
                            verdict = "NO_FACE"
                            self.latest_status = "Face crop failed. Please look at the camera."
            else:
                verdict = "PLATE_VOTE_PENDING" if plate_valid else "IDLE"
                self.latest_status = (
                    f"Confirming plate: {self.candidate_count}/{self.vote_threshold} matching votes"
                    if plate_valid
                    else "Waiting for a vehicle and face."
                )

        else:  # direction == "exit"
            if has_usable_plate:
                try:
                    session = (
                        active_session_for_plate
                        if self.direction == "auto"
                        else self._find_active_session(target_plate)
                    )
                except Exception as error:
                    session = None
                    verdict = "DATABASE_ERROR"
                    self.latest_status = f"Session lookup failed: {error}"
                if verdict == "DATABASE_ERROR":
                    self._reset_face_windows(reset_entry=False, reset_exit=True)
                elif session is None:
                    self._reset_face_windows(reset_entry=False, reset_exit=True)
                    verdict = "NO_ACTIVE_SESSION"
                    self._raise_alarm_once(target_plate)
                    self.latest_status = f"No active parking session for {target_plate}."
                else:
                    session_id = str(session.get("id") or "")
                    session_face_path = str(session.get("face_image_path") or "")
                    face_identity = f"exit:{normalize_plate(target_plate)}:{session_id or session_face_path}"
                    if not face_detected:
                        multiple_faces = len(decision_face_observations) > 1
                        self._maybe_reset_exit_face_on_miss(
                            now,
                            face_identity,
                            "MULTIPLE_FACES" if multiple_faces else "NO_FACE",
                            multiple_faces=multiple_faces,
                        )
                        verdict = "NO_FACE"
                        if multiple_faces:
                            self._log_face_diagnostic(
                                now, "Phát hiện nhiều khuôn mặt ở cổng ra -> đặt lại xác nhận."
                            )
                            self.latest_status = "Multiple faces detected. Please leave one person in the camera view."
                        else:
                            self.latest_status = "NO_FACE: Face not detected. Please look toward the camera to exit."
                    elif not face_quality_ok:
                        self._maybe_reset_exit_face_on_miss(
                            now,
                            face_identity,
                            f"FACE_QUALITY_LOW ({face_quality_reason or 'low quality'})",
                            multiple_faces=False,
                        )
                        self._log_face_diagnostic(
                            now,
                            f"Bỏ qua frame khuôn mặt ra (chất lượng thấp: {face_quality_reason or 'không rõ'}).",
                        )
                        verdict = "FACE_QUALITY_LOW"
                        self.latest_status = "Face image is unclear or partly covered. Remove the obstruction and look straight at the camera."
                    else:
                        self.exit_face_last_valid_at = now
                        if self.face_verification.has_sample(face_identity, decision_face_sample_key):
                            scan_verdict, aggregate_dist, _ = self.face_verification.current_result()
                            min_dist = aggregate_dist
                        else:
                            raw_scan_verdict, _, min_dist = self._scan_faces(
                                decision_face_frame,
                                session_id,
                                session_face_path,
                                decision_face_encodings,
                                decision_face_boxes,
                            )
                            if raw_scan_verdict in {"MATCH", "FACE_MISMATCH"}:
                                scan_verdict, aggregate_dist, _ = self.face_verification.observe(
                                    face_identity,
                                    decision_face_sample_key,
                                    raw_scan_verdict,
                                    min_dist,
                                    face_detector_score,
                                )
                                matched_count = sum(
                                    1 for sample in self.face_verification.samples if sample.matched
                                )
                                mismatched_count = len(self.face_verification.samples) - matched_count
                                print(
                                    f"[{self.direction.upper()} FACE] Tiến độ xác nhận ({decision_face_sample_key}): "
                                    f"match={matched_count}/{self.face_verification.required_matches}, "
                                    f"mismatch={mismatched_count}/{self.face_verification.required_matches} -> {scan_verdict}"
                                )
                            else:
                                self._reset_face_windows(
                                    reset_entry=False,
                                    reset_exit=True,
                                    identity=face_identity,
                                    reason=raw_scan_verdict,
                                )
                                scan_verdict, aggregate_dist = raw_scan_verdict, None

                        face_distance = aggregate_dist if aggregate_dist is not None else min_dist
                        if face_distance is not None:
                            face_confidence = max(0.0, min(100.0, (1.0 - face_distance) * 100.0))
                        dist_str = f"{face_distance:.3f}" if face_distance is not None else "N/A"

                        if scan_verdict == "MATCH" and not self.ensure_barrier_ready():
                            face_matched = True
                            face_verified = True
                            face_display_name = "MATCH"
                            verdict = "BARRIER_OFFLINE"
                            self.log_barrier_blocked("CHECK-OUT", target_plate)
                            self.latest_status = (
                                "Face verified, but the barrier controller is offline. "
                                "The parking session remains active."
                            )
                        elif scan_verdict == "MATCH":
                            _, _, exit_face_image = self._capture_face_crop(
                                decision_face_frame, decision_face_boxes
                            )
                            if exit_face_image is None:
                                verdict = "NO_FACE"
                                self.latest_status = "Exit face crop failed. Please look at the camera."
                            else:
                                face_matched = True
                                face_verified = True
                                face_display_name = "MATCH"
                                verdict = "ACCEPTED"
                                try:
                                    db_session_plate = session.get("license_plate") or target_plate
                                    self._complete_exit_session(
                                        db_session_plate,
                                        max(plate_confidence, self.locked_plate_conf),
                                        exit_face_image,
                                        face_confidence or 0.0,
                                    )
                                    self.auto_session_lookup_cache.pop(normalize_plate(target_plate), None)
                                    self._evict_session_face_cache(session_id, session_face_path)
                                    if self._open_barrier_once(target_plate):
                                        access_granted = True
                                        self.latest_status = f"Face verified for exit: {target_plate} - OPENING"
                                        print(
                                            f"[EXIT SUCCESS] {target_plate} matched across face frames "
                                            f"(mean distance: {dist_str})."
                                        )
                                except Exception as error:
                                    verdict = "DATABASE_ERROR"
                                    self.latest_status = f"Check-out failed: {error}"
                                    print(f"[SUPABASE ERROR] Check-out thất bại cho {target_plate}: {error}")
                        elif scan_verdict == "FACE_MISMATCH":
                            face_matched = False
                            face_verified = False
                            face_display_name = "Wrong Person"
                            verdict = "FACE_MISMATCH"
                            self._raise_alarm_once(target_plate)
                            self.latest_status = f"ALERT: Exit face did not match the saved face for {target_plate}."
                            alert_face_path: str | None = None
                            try:
                                _, _, alert_face_image = self._capture_face_crop(
                                    decision_face_frame, decision_face_boxes
                                )
                                if alert_face_image is not None:
                                    alert_face_path = self._upload_face_image("alert-faces", alert_face_image)
                            except Exception as upload_error:
                                print(
                                    f"[STORAGE WARNING] Không tải được ảnh cảnh báo người lạ cho {target_plate}: "
                                    f"{upload_error}"
                                )
                                alert_face_path = None
                            self._record_face_mismatch(target_plate)
                            logged = self._record_denied_exit_log(
                                session,
                                target_plate,
                                max(plate_confidence, self.locked_plate_conf),
                                face_confidence,
                                exit_image_path=alert_face_path,
                            )
                            if not logged and alert_face_path:
                                self._remove_face_image_safe(alert_face_path)
                            print(
                                f"[THEFT ALERT] Exit face mismatch confirmed across samples for "
                                f"{target_plate} (mean distance: {dist_str})."
                            )
                        elif scan_verdict == "FACE_VERIFICATION_PENDING":
                            verdict = "WAITING_FACE"
                            self.latest_status = (
                                f"Checking exit face across frames ({len(self.face_verification.samples)}/"
                                f"{self.face_verification.required_matches}). Keep still."
                            )
                        else:
                            verdict = "WAITING_FACE"
                            if scan_verdict == "FACE_REFERENCE_UNAVAILABLE":
                                self.latest_status = "Saved face reference unavailable. Check the parking session image."
                            elif scan_verdict == "MULTIPLE_FACES":
                                self.latest_status = "Multiple faces detected. Please leave one person in view."
                            else:
                                self.latest_status = "Face sample unavailable. Please try again."
            else:
                verdict = "PLATE_VOTE_PENDING" if plate_valid else "IDLE"
                self.latest_status = (
                    f"Confirming plate: {self.candidate_count}/{self.vote_threshold} matching votes"
                    if plate_valid
                    else "Waiting for a vehicle and face."
                )
        self.last_verdict = verdict
        self.last_face_boxes = face_boxes
        if has_usable_plate and verdict in {
            "ACCEPTED",
            "FACE_MISMATCH",
            "NO_ACTIVE_SESSION",
            "ALREADY_PARKED",
            "CAPACITY_FULL",
        }:
            self.is_processing_vehicle = True
            self.cooldown_until = time.monotonic() + VEHICLE_COOLDOWN_SECONDS
            self.cooldown_absent_since = None

        # ==========================================================
        # 4. VẼ BOUNDING BOX NHẬN DIỆN (GỌN GÀNG, KHÔNG CHE MẶT NGƯỜI)
        # ==========================================================
        plate_color = (40, 220, 90) if plate_valid else (255, 180, 60)
        if selected_box:
            sx1, sy1, sx2, sy2 = selected_box
            cv2.rectangle(output, (sx1, sy1), (sx2, sy2), plate_color, 2)
            label_plate = (
                f"BIEN SO: {target_plate} ({max(plate_confidence, self.locked_plate_conf):.2f})"
                if target_plate
                else (f"OCR: {ocr_observation}" if ocr_observation else "BIEN SO")
            )
            cv2.putText(
                output,
                label_plate,
                (sx1, max(24, sy1 - 8)),
                cv2.FONT_HERSHEY_SIMPLEX,
                0.55,
                plate_color,
                2,
            )

        for bx1, by1, bx2, by2 in fallback_boxes:
            if (bx1, by1, bx2, by2) == selected_box:
                continue
            cv2.rectangle(output, (bx1, by1), (bx2, by2), (210, 90, 210), 1)
            cv2.putText(
                output,
                "PLATE ROI",
                (bx1, max(18, by1 - 5)),
                cv2.FONT_HERSHEY_SIMPLEX,
                0.4,
                (210, 90, 210),
                1,
            )

        face_color = (
            (40, 220, 90) if face_verified is True
            else (50, 70, 235) if (face_verified is False and verdict == "FACE_MISMATCH")
            else (80, 220, 255)
        )
        for fx1, fy1, fx2, fy2 in face_boxes:
            cv2.rectangle(output, (fx1, fy1), (fx2, fy2), face_color, 2)
            face_tag = face_display_name if face_display_name and face_display_name != "Unknown" else "KHUON MAT"
            cv2.putText(
                output,
                face_tag,
                (fx1, max(24, fy1 - 8)),
                cv2.FONT_HERSHEY_SIMPLEX,
                0.55,
                face_color,
                2,
            )

        # Lưu thông tin ngắn gọn (ASCII sạch cho OpenCV HUD)
        self.latest_plate = (
            target_plate
            if has_usable_plate
            else (f"OCR? {ocr_observation}" if ocr_observation else "Not detected")
        )
        if face_display_name:
            self.latest_face_status = face_display_name
        elif len(decision_face_observations) > 1:
            self.latest_face_status = "MULTIPLE FACES"
        elif decision_face_observations and not face_detected:
            self.latest_face_status = "FACE UNREADABLE"
        elif face_detected and not has_usable_plate:
            self.latest_face_status = "WAIT PLATE"
        elif face_detected and not face_quality_ok:
            self.latest_face_status = "LOW QUALITY"
        elif face_detected and verdict == "FACE_VERIFICATION_PENDING":
            self.latest_face_status = "VERIFYING"
        elif face_detected and verdict == "FACE_MISMATCH":
            self.latest_face_status = "MISMATCH"
        elif face_detected and verdict == "WAITING_FACE" and "reference unavailable" in self.latest_status.casefold():
            self.latest_face_status = "NO FACE ID"
        elif face_detected:
            self.latest_face_status = "DETECTED"
        else:
            self.latest_face_status = "Ready"

        self.last_output = output.copy()
        return output


def _make_offline_tile(title: str, reconnect_count: int, width: int = FRAME_WIDTH, height: int = FRAME_HEIGHT) -> np.ndarray:
    """Tạo khung hình nền tối gọn gàng khi 1 camera đang kết nối lại."""
    canvas = np.full((height, width, 3), 28, dtype=np.uint8)
    status = f"RECONNECT (#{reconnect_count})" if reconnect_count > 0 else "CONNECTING..."
    cv2.putText(canvas, title, (24, height // 2 - 20), cv2.FONT_HERSHEY_SIMPLEX, 0.8, (240, 240, 240), 2)
    cv2.putText(canvas, status, (24, height // 2 + 20), cv2.FONT_HERSHEY_SIMPLEX, 0.6, (80, 180, 255), 1)
    cv2.putText(
        canvas,
        "Auto-reconnecting in background...",
        (24, height // 2 + 52),
        cv2.FONT_HERSHEY_SIMPLEX,
        0.52,
        (160, 160, 160),
        1,
    )
    return canvas


def _draw_camera_hud(
    frame: np.ndarray,
    title: str,
    connected: bool,
    stream_fps: float,
    ui_fps: float,
    reconnect_count: int,
    processor: Any,
) -> np.ndarray:
    """Vẽ HUD bán trong suốt hiển thị trạng thái camera kèm thông tin AI."""
    out = frame.copy()
    h, w = out.shape[:2]
    badge_color = (40, 190, 90) if connected else (50, 70, 230)
    status_label = "ONLINE" if connected else f"RECONNECT (#{reconnect_count})"

    overlay = out.copy()
    cv2.rectangle(overlay, (10, 10), (min(w - 10, 395), 124), (15, 15, 20), -1)
    cv2.addWeighted(overlay, 0.65, out, 0.35, 0, out)

    cv2.putText(out, title, (20, 34), cv2.FONT_HERSHEY_SIMPLEX, 0.62, (255, 255, 255), 2)
    cv2.putText(
        out,
        f"Stream FPS: {stream_fps:5.1f}  |  UI FPS: {ui_fps:4.1f}",
        (20, 60),
        cv2.FONT_HERSHEY_SIMPLEX,
        0.52,
        (90, 240, 180),
        2,
    )
    cv2.putText(
        out,
        f"Status: {status_label}",
        (20, 84),
        cv2.FONT_HERSHEY_SIMPLEX,
        0.50,
        badge_color,
        1,
    )
    plate_str = str(getattr(processor, "latest_plate", "Ready") or "Ready")
    face_str = str(getattr(processor, "latest_face_status", "Ready") or "Ready")
    # Chỉ giữ ký tự ASCII an toàn cho cv2.putText
    plate_ascii = plate_str.encode("ascii", errors="ignore").decode("ascii").strip() or "Ready"
    face_ascii = face_str.encode("ascii", errors="ignore").decode("ascii").strip() or "Ready"
    hud_role = str(getattr(processor, "hud_role", "PLATE / GATE"))
    status_line = (
        f"Pipeline: FACE ONLY  |  Face: {face_ascii[:16]}"
        if hud_role == "FACE ONLY"
        else f"Plate: {plate_ascii[:16]}  |  Face: {face_ascii[:16]}"
    )
    cv2.putText(out, status_line, (20, 110), cv2.FONT_HERSHEY_SIMPLEX, 0.48, (235, 235, 235), 1)

    verdict = getattr(processor, "last_verdict", "IDLE")
    if verdict and verdict != "IDLE":
        bar_color = (
            (35, 150, 60) if verdict == "ACCEPTED"
            else (40, 140, 210) if verdict in {"WAITING_FACE", "NO_FACE", "FACE_QUALITY_LOW", "PLATE_VOTE_PENDING"}
            else (40, 45, 200)
        )
        gate_label = f"GATE: {verdict}"
        if verdict == "ACCEPTED":
            barrier_status = str(getattr(processor, "latest_barrier_status", "UNKNOWN"))
            gate_label += f" | BARRIER: {barrier_status}"
            if barrier_status != "OPEN ACK":
                bar_color = (40, 140, 210)
        bottom_overlay = out.copy()
        cv2.rectangle(bottom_overlay, (0, h - 34), (w, h), bar_color, -1)
        cv2.addWeighted(bottom_overlay, 0.75, out, 0.25, 0, out)
        cv2.putText(
            out,
            gate_label,
            (16, h - 11),
            cv2.FONT_HERSHEY_SIMPLEX,
            0.55,
            (255, 255, 255),
            2,
        )

    return out


def class_name(names: Any, class_id: int) -> str:
    if isinstance(names, dict):
        return str(names.get(class_id, "")).lower()
    if isinstance(names, list) and 0 <= class_id < len(names):
        return str(names[class_id]).lower()
    return ""


def camera_worker(
    name: str,
    camera: LatestFrameCamera,
    stop_event: threading.Event,
    frames: SharedFrames,
    processor: Any,
) -> None:
    last_sequence = -1
    while not stop_event.is_set():
        frame, sequence, connected = camera.snapshot(last_sequence)
        if not connected or frame is None or sequence == last_sequence:
            stop_event.wait(0.005)
            continue

        last_sequence = sequence
        try:
            processed = processor.process(frame)
            frames.put(name, processed)
        except Exception as error:
            print(f"[{name} ERROR] Bỏ qua frame lỗi: {error}")


def main() -> None:
    parser = argparse.ArgumentParser(description="Smart Parking AI dual-camera gate controller.")
    parser.add_argument(
        "--headless",
        action="store_true",
        default=HEADLESS_MODE,
        help="Chạy AI và phát luồng lên Web mà không mở cửa sổ OpenCV.",
    )
    args = parser.parse_args()
    headless = bool(args.headless)

    configured_plate_class_id: int | None = None
    if PLATE_CLASS_ID is not None:
        try:
            configured_plate_class_id = int(PLATE_CLASS_ID)
        except ValueError as error:
            raise ValueError("PLATE_CLASS_ID phải là số nguyên.") from error

    print(f"[AI] Đang nạp model biển số: {PLATE_MODEL_PATH}")
    plate_model = YOLO(PLATE_MODEL_PATH)
    model_names = plate_model.names
    if configured_plate_class_id is not None:
        configured_label = class_name(model_names, configured_plate_class_id)
        if not configured_label:
            raise ValueError(
                f"PLATE_CLASS_ID={configured_plate_class_id} không tồn tại trong model "
                f"{PLATE_MODEL_PATH}; các class hiện có: {model_names}"
            )
        print(
            f"[AI] Plate class: id={configured_plate_class_id}, label={configured_label}; "
            f"YOLO confidence={YOLO_CONFIDENCE_THRESHOLD:.2f}; "
            f"contour OCR fallback={ENABLE_CONTOUR_OCR_FALLBACK}"
        )
    else:
        print(
            f"[AI] Plate class auto-detection; YOLO confidence={YOLO_CONFIDENCE_THRESHOLD:.2f}; "
            f"contour OCR fallback={ENABLE_CONTOUR_OCR_FALLBACK}"
        )
    model_labels = model_names.values() if isinstance(model_names, dict) else model_names
    has_plate_class = any(
        any(token in str(label).casefold() for token in ("plate", "license", "number"))
        for label in model_labels
    )
    if PLATE_CLASS_ID is None and not has_plate_class:
        print(
            "[AI INFO] Model không có class biển số; sẽ dùng class car/motorcycle "
            "làm vùng crop cho FastPlateOCR. Để nhận diện chính xác hơn, hãy thay "
            "PLATE_MODEL_PATH bằng trọng số đã fine-tune biển số (best.pt)."
        )
    print(f"[AI] Đang khởi tạo FastPlateOCR ({FAST_PLATE_OCR_MODEL})...")
    plate_ocr = LicensePlateRecognizer(FAST_PLATE_OCR_MODEL)
    print("[AI] Đang khởi tạo OpenCV YuNet + SFace (nhận diện khuôn mặt)...")
    face_engine = YuNetSFaceEngine(
        YUNET_MODEL_PATH, SFACE_MODEL_PATH, FACE_DET_SCORE_THRESHOLD
    )
    supabase_url, supabase_key = require_supabase_credentials()
    database = create_client(supabase_url, supabase_key)

    request_standalone_shutdown(BARRIER_BRIDGE_HOST, BARRIER_BRIDGE_PORT)
    arduino, arduino_port = connect_arduino(SERIAL_PORT, SERIAL_BAUD_RATE)
    if arduino is None:
        print(
            "[SERIAL WARNING] Nhận diện vẫn chạy nhưng barie đang OFFLINE. "
            "App sẽ thử dò lại khi cần gửi lệnh."
        )
    else:
        print(f"[SERIAL] Bộ điều khiển barie sẵn sàng trên {arduino_port}.")

    serial_lock = threading.Lock()
    face_processor = FaceCameraProcessor(face_engine)
    gate_processor = GateProcessor(
        plate_model, plate_ocr, face_engine, database, arduino, serial_lock, direction="auto"
    )
    gate_processor.arduino_port = arduino_port
    # This installation uses one face camera and one plate camera at one gate.
    # The active parking session determines whether a plate scan is check-in or check-out.
    gate_processor.peer_processor = face_processor

    stop_event = threading.Event()
    frames = SharedFrames()
    cameras = [
        LatestFrameCamera(
            "face",
            CAMERA_1_URL,
            stop_event,
            CameraTarget("face", CAMERA_1_URL, CAMERA_1_ROLE, CAMERA_1_MDNS, CAMERA_1_MAC),
        ),
        LatestFrameCamera(
            "plate",
            CAMERA_2_URL,
            stop_event,
            CameraTarget("plate", CAMERA_2_URL, CAMERA_2_ROLE, CAMERA_2_MDNS, CAMERA_2_MAC),
        ),
    ]
    workers = [
        threading.Thread(
            target=camera_worker,
            name="camera-face",
            args=("face", cameras[0], stop_event, frames, face_processor),
            daemon=True,
        ),
        threading.Thread(
            target=camera_worker,
            name="camera-plate-gate",
            args=("plate", cameras[1], stop_event, frames, gate_processor),
            daemon=True,
        ),
    ]

    offline_cache_lock = threading.Lock()
    offline_jpeg_cache: dict[str, tuple[float, int, bytes]] = {}

    def provide_stream_jpeg(role: str) -> bytes | None:
        if role == "face":
            camera = cameras[0]
            title = "Camera 1 - FACE"
        elif role == "plate":
            camera = cameras[1]
            title = "Camera 2 - PLATE / GATE"
        else:
            return None

        connected, _, reconnect_count = camera.stats()
        if connected:
            live_jpeg = frames.get_jpeg(role, STREAM_JPEG_QUALITY)
            if live_jpeg is not None:
                return live_jpeg

        now = time.monotonic()
        with offline_cache_lock:
            cached = offline_jpeg_cache.get(role)
            if cached is not None and (now - cached[0]) < 0.8 and cached[1] == reconnect_count:
                return cached[2]

        tile = _make_offline_tile(title, reconnect_count, FRAME_WIDTH, FRAME_HEIGHT)
        ok, encoded = cv2.imencode(
            ".jpg",
            tile,
            [int(cv2.IMWRITE_JPEG_QUALITY), STREAM_JPEG_QUALITY],
        )
        if not ok:
            return None
        jpeg_bytes = encoded.tobytes()
        with offline_cache_lock:
            offline_jpeg_cache[role] = (now, reconnect_count, jpeg_bytes)
        return jpeg_bytes

    bridge_server: BarrierBridgeServer | None = None
    try:
        bridge_server = BarrierBridgeServer(
            gate_processor,
            host=BARRIER_BRIDGE_HOST,
            port=BARRIER_BRIDGE_PORT,
            mode="dual_camera",
            frame_provider=provide_stream_jpeg,
            camera_status_provider=lambda: {
                "face": cameras[0].describe(),
                "plate": cameras[1].describe(),
            },
            stream_max_fps=STREAM_MAX_FPS,
        )
        bridge_server.start()
        print(
            f"[BARRIER BRIDGE] Đang lắng nghe tại "
            f"http://{BARRIER_BRIDGE_HOST}:{BARRIER_BRIDGE_PORT}"
        )
        print(
            f"[STREAM BRIDGE] Face: http://{BARRIER_BRIDGE_HOST}:{BARRIER_BRIDGE_PORT}/stream/face | "
            f"Plate: http://{BARRIER_BRIDGE_HOST}:{BARRIER_BRIDGE_PORT}/stream/plate"
        )
    except OSError as bridge_error:
        bridge_server = None
        print(
            f"[BARRIER BRIDGE WARNING] Không khởi động được HTTP bridge "
            f"trên cổng {BARRIER_BRIDGE_PORT}: {bridge_error}"
        )

    for camera in cameras:
        camera.start()
    for worker in workers:
        worker.start()

    window_name = "Smart Parking AI - ONE GATE (CAM1 FACE, CAM2 PLATE)"
    print("[APP MODE] ONE GATE | CAMERA_1=FACE ONLY | CAMERA_2=PLATE/GATE | DIRECTION=AUTO")
    if headless:
        print("[APP MODE] HEADLESS (không mở cửa sổ OpenCV; xem camera trên Web Dashboard). Nhấn Ctrl+C để thoát.")
    else:
        print("Đang ghép camera khuôn mặt + camera biển số tại một cổng. Nhấn 'q' hoặc ESC để thoát.")

    ui_fps = 0.0
    last_ui_tick = time.monotonic()

    try:
        if headless:
            while not stop_event.is_set():
                stop_event.wait(0.2)
        else:
            while not stop_event.is_set():
                now = time.monotonic()
                dt = now - last_ui_tick
                if dt > 0:
                    ui_fps = 0.9 * ui_fps + 0.1 * (1.0 / dt) if ui_fps > 0 else (1.0 / dt)
                last_ui_tick = now

                current_frames = frames.snapshot()
                tiles: list[np.ndarray] = []
                for camera, title, direction, processor in zip(
                    cameras,
                    ("Camera 1 - FACE", "Camera 2 - PLATE / GATE"),
                    ("face", "plate"),
                    (face_processor, gate_processor),
                ):
                    connected, stream_fps, reconnect_count = camera.stats()
                    current = current_frames[direction]
                    if not connected or current is None:
                        tile = _make_offline_tile(title, reconnect_count, FRAME_WIDTH, FRAME_HEIGHT)
                    else:
                        tile = (
                            cv2.resize(current, (FRAME_WIDTH, FRAME_HEIGHT), interpolation=cv2.INTER_LINEAR)
                            if current.shape[1] != FRAME_WIDTH or current.shape[0] != FRAME_HEIGHT
                            else current
                        )
                    tiles.append(
                        _draw_camera_hud(tile, title, connected, stream_fps, ui_fps, reconnect_count, processor)
                    )

                combined = np.hstack(tiles)
                cv2.imshow(window_name, combined)
                key = cv2.waitKey(1) & 0xFF
                if key in (ord("q"), 27):
                    break
                time.sleep(0.005)
    except KeyboardInterrupt:
        print("\nĐã nhận Ctrl+C, đang đóng camera...")
    finally:
        stop_event.set()
        if bridge_server is not None:
            bridge_server.stop()
        for worker in workers:
            worker.join(timeout=5)
        for camera in cameras:
            camera.join(timeout=5)
        if not headless:
            cv2.destroyAllWindows()
        active_arduino = gate_processor.arduino or arduino
        if active_arduino is not None and active_arduino.is_open:
            try:
                active_arduino.close()
            except serial.SerialException as error:
                print(f"[SERIAL WARNING] Không đóng được cổng {SERIAL_PORT}: {error}")


if __name__ == "__main__":
    main()
