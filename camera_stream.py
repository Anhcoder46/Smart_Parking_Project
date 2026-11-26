"""Module đọc đồng thời 2 luồng camera ESP32-S3 theo mô hình Producer-Consumer.

Thiết kế:
- Mỗi camera chạy 1 luồng nền (Producer) liên tục đọc & xả buffer HTTP/MJPEG,
  chỉ giữ lại duy nhất 1 khung hình (frame) mới nhất.
- Luồng AI / UI (Consumer) gọi `read()` bất kỳ lúc nào để lấy ngay frame mới nhất
  mà không bị chặn (non-blocking) và không bị dồn trễ frame cũ.
- Khi 1 trong 2 ESP32-S3 rớt mạng hoặc mất nguồn, luồng đó tự động kết nối lại
  độc lập, không làm đứng hay crash luồng còn lại.
"""

from __future__ import annotations

from collections import deque
from dataclasses import dataclass
import threading
import time
from typing import Any

import cv2
import numpy as np

from config import CAMERA_1_URL, CAMERA_2_URL


def parse_camera_source(source: str | int) -> str | int:
    """Chuyển chuỗi số nguyên (vd '0', '1') thành index webcam, giữ nguyên URL HTTP/RTSP."""
    if isinstance(source, int):
        return source
    cleaned = str(source).strip()
    return int(cleaned) if cleaned.isdigit() else cleaned


@dataclass(frozen=True)
class CameraStats:
    """Trạng thái thời gian thực của một luồng camera."""

    name: str
    source: str
    connected: bool
    fps: float
    frame_id: int
    reconnect_count: int
    age_ms: float
    status: str


class CameraStream:
    """Luồng đọc 1 camera độc lập theo mô hình Producer-Consumer (1-slot latest frame)."""

    def __init__(
        self,
        name: str,
        source: str | int,
        *,
        reconnect_delay: float = 2.0,
        stale_timeout: float = 5.0,
        open_timeout_ms: int = 5000,
        read_timeout_ms: int = 5000,
        stop_event: threading.Event | None = None,
    ) -> None:
        self.name = name
        self.raw_source = str(source).strip()
        self.source = parse_camera_source(source)
        self.reconnect_delay = max(0.5, float(reconnect_delay))
        self.stale_timeout = max(1.0, float(stale_timeout))
        self.open_timeout_ms = int(open_timeout_ms)
        self.read_timeout_ms = int(read_timeout_ms)
        self._stop_event = stop_event if stop_event is not None else threading.Event()
        self._owns_stop_event = stop_event is None

        self._lock = threading.Lock()
        self._latest_frame: np.ndarray | None = None
        self._frame_id = 0
        self._last_frame_at = 0.0
        self._connected = False
        self._reconnect_count = 0
        self._status = "Đang khởi tạo..."
        self._timestamps: deque[float] = deque(maxlen=60)

        self._thread: threading.Thread | None = None

    def start(self) -> CameraStream:
        """Khởi chạy luồng nền đọc camera."""
        if self._thread is not None and self._thread.is_alive():
            return self
        if self._owns_stop_event:
            self._stop_event.clear()
        self._thread = threading.Thread(
            target=self._producer_loop,
            name=f"cam-producer-{self.name}",
            daemon=True,
        )
        self._thread.start()
        return self

    def stop(self, join_timeout: float = 2.0) -> None:
        """Dừng luồng nền an toàn."""
        self._stop_event.set()
        if self._thread is not None and self._thread.is_alive():
            self._thread.join(timeout=join_timeout)

    def __enter__(self) -> CameraStream:
        return self.start()

    def __exit__(self, *_: Any) -> None:
        self.stop()

    def _open_capture(self) -> cv2.VideoCapture:
        if isinstance(self.source, int):
            cap = cv2.VideoCapture(self.source, cv2.CAP_DSHOW)
        else:
            cap = cv2.VideoCapture(self.source, cv2.CAP_FFMPEG)
        cap.set(cv2.CAP_PROP_BUFFERSIZE, 1)
        if hasattr(cv2, "CAP_PROP_OPEN_TIMEOUT_MSEC"):
            cap.set(cv2.CAP_PROP_OPEN_TIMEOUT_MSEC, self.open_timeout_ms)
        if hasattr(cv2, "CAP_PROP_READ_TIMEOUT_MSEC"):
            cap.set(cv2.CAP_PROP_READ_TIMEOUT_MSEC, self.read_timeout_ms)
        return cap

    def _compute_fps_unlocked(self, now: float) -> float:
        while self._timestamps and now - self._timestamps[0] > 2.0:
            self._timestamps.popleft()
        if len(self._timestamps) < 2:
            return 0.0
        elapsed = self._timestamps[-1] - self._timestamps[0]
        return (len(self._timestamps) - 1) / elapsed if elapsed > 0 else 0.0

    def _set_disconnected(self, status: str) -> None:
        with self._lock:
            self._connected = False
            self._latest_frame = None
            self._timestamps.clear()
            self._status = status

    def _producer_loop(self) -> None:
        """Luồng Producer: liên tục đọc & xả buffer, chỉ giữ 1 frame mới nhất."""
        while not self._stop_event.is_set():
            cap: cv2.VideoCapture | None = None
            try:
                with self._lock:
                    self._status = f"Đang kết nối {self.raw_source}..."
                cap = self._open_capture()
                if not cap.isOpened():
                    with self._lock:
                        self._reconnect_count += 1
                        count = self._reconnect_count
                    self._set_disconnected(f"Mất kết nối (thử lại lần #{count})")
                    print(
                        f"[{self.name}] Không mở được luồng {self.raw_source}; "
                        f"thử lại sau {self.reconnect_delay:.1f}s."
                    )
                    self._stop_event.wait(self.reconnect_delay)
                    continue

                with self._lock:
                    self._connected = True
                    self._status = "ONLINE"
                print(f"[{self.name}] Đã kết nối camera ({self.raw_source}).")

                while not self._stop_event.is_set():
                    ok, frame = cap.read()
                    if not ok or frame is None or frame.size == 0:
                        with self._lock:
                            self._reconnect_count += 1
                            count = self._reconnect_count
                        self._set_disconnected(f"Mất tín hiệu (reconnect #{count})")
                        print(f"[{self.name}] Mất khung hình; đang tự kết nối lại...")
                        break

                    now = time.monotonic()
                    # Ghi đè trực tiếp slot duy nhất -> xả sạch frame cũ chưa kịp xử lý
                    with self._lock:
                        self._latest_frame = frame
                        self._frame_id += 1
                        self._last_frame_at = now
                        self._connected = True
                        self._status = "ONLINE"
                        self._timestamps.append(now)

            except Exception as error:  # noqa: BLE001 - không để 1 camera làm crash tiến trình chính
                with self._lock:
                    self._reconnect_count += 1
                self._set_disconnected(f"Lỗi luồng: {error}")
                print(f"[{self.name}] Lỗi đọc camera: {error}; tự kết nối lại sau {self.reconnect_delay:.1f}s.")
            finally:
                if cap is not None:
                    try:
                        cap.release()
                    except Exception:
                        pass

            if not self._stop_event.is_set():
                self._stop_event.wait(self.reconnect_delay)

    def read(self, *, copy: bool = True) -> tuple[bool, np.ndarray | None, int]:
        """Lấy khung hình mới nhất (non-blocking).

        Trả về: (ok, frame, frame_id)
        - ok = True nếu đang kết nối và frame chưa bị quá hạn (`stale_timeout`).
        - frame_id tăng đơn điệu mỗi frame mới (giúp Consumer tránh xử lý trùng).
        """
        now = time.monotonic()
        with self._lock:
            if (
                not self._connected
                or self._latest_frame is None
                or (now - self._last_frame_at) > self.stale_timeout
            ):
                return False, None, self._frame_id
            frame = self._latest_frame.copy() if copy else self._latest_frame
            return True, frame, self._frame_id

    def stats(self) -> CameraStats:
        """Lấy thông số FPS thực tế và trạng thái kết nối hiện tại."""
        now = time.monotonic()
        with self._lock:
            age_ms = (now - self._last_frame_at) * 1000.0 if self._last_frame_at > 0 else -1.0
            is_fresh = self._connected and self._latest_frame is not None and age_ms <= self.stale_timeout * 1000.0
            fps = self._compute_fps_unlocked(now) if is_fresh else 0.0
            return CameraStats(
                name=self.name,
                source=self.raw_source,
                connected=is_fresh,
                fps=fps,
                frame_id=self._frame_id,
                reconnect_count=self._reconnect_count,
                age_ms=age_ms,
                status=self._status if is_fresh else (self._status if not self._connected else "Đứng hình / Quá hạn"),
            )


class DualCameraManager:
    """Quản lý đồng thời Camera 1 (Lối vào) và Camera 2 (Lối ra)."""

    def __init__(
        self,
        entry_source: str | int = CAMERA_1_URL,
        exit_source: str | int = CAMERA_2_URL,
        *,
        reconnect_delay: float = 2.0,
        stale_timeout: float = 5.0,
    ) -> None:
        self.stop_event = threading.Event()
        self.entry = CameraStream(
            "Camera 1 - Loi vao",
            entry_source,
            reconnect_delay=reconnect_delay,
            stale_timeout=stale_timeout,
            stop_event=self.stop_event,
        )
        self.exit = CameraStream(
            "Camera 2 - Loi ra",
            exit_source,
            reconnect_delay=reconnect_delay,
            stale_timeout=stale_timeout,
            stop_event=self.stop_event,
        )

    def start(self) -> DualCameraManager:
        self.stop_event.clear()
        self.entry.start()
        self.exit.start()
        return self

    def stop(self, join_timeout: float = 2.0) -> None:
        self.stop_event.set()
        self.entry.stop(join_timeout=join_timeout)
        self.exit.stop(join_timeout=join_timeout)

    def __enter__(self) -> DualCameraManager:
        return self.start()

    def __exit__(self, *_: Any) -> None:
        self.stop()


def make_offline_frame(
    title: str,
    status: str,
    width: int = 640,
    height: int = 480,
) -> np.ndarray:
    """Tạo khung hình thông báo khi 1 camera đang mất tín hiệu/reconnect."""
    canvas = np.full((height, width, 3), 28, dtype=np.uint8)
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
