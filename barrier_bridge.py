"""Local HTTP-to-UART bridge for manual barrier & buzzer control from the dashboard.

Supports two operating modes without COM-port conflicts:
1. Embedded inside `dual_camera.py` (`mode="dual_camera"`), reusing its open serial connection.
2. Standalone process (`python barrier_bridge.py --standalone`), spawned on demand by the
   Node backend when `dual_camera.py` is not running, with an automatic idle timeout so the
   COM port is freed shortly after manual testing finishes.
"""

from __future__ import annotations

import argparse
import hmac
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import socket
import sys
import threading
import time
from typing import Any
from urllib.parse import urlparse
from urllib.request import Request, urlopen

import serial
from serial.tools import list_ports

from config import (
    BARRIER_BRIDGE_HOST,
    BARRIER_BRIDGE_PORT,
    BARRIER_BRIDGE_TOKEN,
    SERIAL_BAUD_RATE,
    SERIAL_PORT,
)

SERIAL_ACK_TIMEOUT_SECONDS = 1.2
ARDUINO_PORT_HINTS = (
    "arduino",
    "ch340",
    "ch341",
    "ch910",
    "wch",
    "cp210",
    "ftdi",
    "vid:2341",
    "vid:2a03",
    "vid:1a86",
    "usb serial port",
    "usb serial device",
)

EXPECTED_ACK_RESPONSES = {
    "OPEN": {"BARRIER_OPEN", "BARRIER_ALREADY_OPEN", "OK:OPEN_BARRIER"},
    "CLOSE": {"BARRIER_CLOSED", "BARRIER_ALREADY_CLOSED", "OK:CLOSE_BARRIER"},
    "ALARM": {"ALARM_STARTED", "OK:ALERT_BEEP"},
    "ALARM_ON": {"ALARM_STARTED", "OK:ALERT_BEEP"},
    "STOP_BEEP": {"OK:STOP_BEEP", "ALARM_STOPPED"},
}


def parse_arduino_status_line(line: str) -> tuple[str, str]:
    """Parse `STATUS:BARRIER=OPEN|CLOSED,BEEP=ON|OFF` into (barrier, beep)."""
    barrier = "UNKNOWN"
    beep = "UNKNOWN"
    text = str(line or "").strip()
    if not text.startswith("STATUS:"):
        return barrier, beep
    payload = text[len("STATUS:") :]
    for part in payload.split(","):
        key, _, value = part.partition("=")
        clean_key = key.strip().upper()
        clean_value = value.strip().upper()
        if clean_key == "BARRIER" and clean_value:
            barrier = clean_value
        elif clean_key == "BEEP" and clean_value:
            beep = clean_value
    return barrier, beep


def discover_arduino_candidates(preferred_port: str) -> tuple[list[str], list[Any]]:
    """Return ordered candidate COM ports and raw list_ports entries."""
    try:
        available_ports = list(list_ports.comports())
    except Exception:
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

    return candidates, available_ports


class StandaloneArduinoController:
    """Thread-safe serial controller used by standalone barrier bridge mode."""

    def __init__(
        self,
        preferred_port: str = SERIAL_PORT,
        baud_rate: int = SERIAL_BAUD_RATE,
    ) -> None:
        self.preferred_port = preferred_port
        self.baud_rate = baud_rate
        self.serial_lock = threading.Lock()
        self.arduino: serial.Serial | None = None
        self.arduino_port: str | None = None
        self.last_error: str = ""

    def _connect_locked(self) -> bool:
        if self.arduino is not None and self.arduino.is_open:
            return True

        candidates, available_ports = discover_arduino_candidates(self.preferred_port)
        if not candidates:
            found = ", ".join(
                f"{info.device} ({info.description or 'unknown'})"
                for info in available_ports
            ) or "none"
            self.last_error = f"Không tìm thấy cổng Arduino/USB-serial (đang có: {found})."
            return False

        last_detail = ""
        for port_name in candidates:
            connection: serial.Serial | None = None
            verified = False
            try:
                connection = serial.Serial(
                    port_name, self.baud_rate, timeout=0.15, write_timeout=1
                )
                # Opening USB serial resets Arduino Uno; wait for setup() before STATUS handshake.
                time.sleep(2.0)
                connection.reset_input_buffer()
                connection.write(b"STATUS\n")
                connection.flush()
                deadline = time.monotonic() + 1.0
                while time.monotonic() < deadline:
                    response = connection.readline().decode("ascii", errors="ignore").strip()
                    if response.startswith("STATUS:BARRIER="):
                        verified = True
                        self.arduino = connection
                        self.arduino_port = port_name
                        self.last_error = ""
                        return True
                last_detail = f"{port_name} không phản hồi STATUS của firmware barie."
            except (serial.SerialException, OSError) as error:
                last_detail = f"Không mở được {port_name}: {error}"
            finally:
                if connection is not None and connection.is_open and not verified:
                    try:
                        connection.close()
                    except (serial.SerialException, OSError):
                        pass

        self.arduino = None
        self.arduino_port = None
        self.last_error = last_detail or "Không tìm thấy firmware barie đang hoạt động."
        return False

    def _drop_connection_locked(self) -> None:
        if self.arduino is not None:
            try:
                if self.arduino.is_open:
                    self.arduino.close()
            except (serial.SerialException, OSError):
                pass
        self.arduino = None
        self.arduino_port = None

    def _read_status_locked(self) -> tuple[str, str] | None:
        if self.arduino is None or not self.arduino.is_open:
            return None
        if self.arduino.in_waiting > 0:
            self.arduino.reset_input_buffer()
        self.arduino.write(b"STATUS\n")
        self.arduino.flush()
        deadline = time.monotonic() + 0.9
        while time.monotonic() < deadline:
            response = self.arduino.readline().decode("ascii", errors="ignore").strip()
            if response.startswith("STATUS:BARRIER="):
                return parse_arduino_status_line(response)
        return None

    def _send_command_locked(self, command: str) -> bool:
        clean_command = command.strip().upper()
        expected = EXPECTED_ACK_RESPONSES.get(clean_command)
        if expected is None:
            self.last_error = f"Lệnh không được hỗ trợ: {clean_command}"
            return False

        if not self._connect_locked():
            return False

        try:
            assert self.arduino is not None
            if self.arduino.in_waiting > 0:
                self.arduino.reset_input_buffer()
            payload = f"{clean_command}\n".encode("ascii")
            written = self.arduino.write(payload)
            if written != len(payload):
                self.last_error = f"Gửi thiếu dữ liệu cho {clean_command}."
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
                        if response in expected:
                            self.last_error = ""
                            return True
                time.sleep(0.01)

            self.last_error = (
                f"Arduino tại {self.arduino_port} không xác nhận lệnh {clean_command}."
            )
            return False
        except (serial.SerialException, OSError) as error:
            self.last_error = f"Lỗi giao tiếp serial: {error}"
            self._drop_connection_locked()
            return False

    def send_command(self, command: str) -> bool:
        """Send a raw UART command and wait for firmware ACK."""
        with self.serial_lock:
            return self._send_command_locked(command)

    def query_hardware_status(self, probe: bool = False) -> dict[str, Any]:
        """Return live Arduino connection and barrier/buzzer status."""
        with self.serial_lock:
            connected = self.arduino is not None and self.arduino.is_open
            if not connected and probe:
                connected = self._connect_locked()

            barrier = "UNKNOWN"
            beep = "UNKNOWN"
            if connected and probe:
                try:
                    parsed = self._read_status_locked()
                    if parsed is not None:
                        barrier, beep = parsed
                    else:
                        connected = False
                        self.last_error = "Arduino không phản hồi lệnh STATUS."
                        self._drop_connection_locked()
                except (serial.SerialException, OSError) as error:
                    connected = False
                    self.last_error = f"Mất kết nối serial: {error}"
                    self._drop_connection_locked()

            detail = (
                f"Arduino sẵn sàng tại {self.arduino_port}."
                if connected
                else (self.last_error or "Chưa kết nối được Arduino.")
            )
            return {
                "connected": connected,
                "port": self.arduino_port if connected else None,
                "barrier": barrier,
                "beep": beep,
                "detail": detail,
            }

    def execute_manual_action(self, action: str) -> dict[str, Any]:
        """Execute `open`, `close`, or `alert` against the Arduino firmware."""
        clean_action = str(action or "").strip().lower()
        with self.serial_lock:
            if clean_action == "open":
                commands = ["OPEN"]
                ok = self._send_command_locked("OPEN")
                barrier, beep = ("OPEN", "OFF") if ok else ("UNKNOWN", "UNKNOWN")
            elif clean_action == "close":
                commands = ["CLOSE", "STOP_BEEP"]
                ok = self._send_command_locked("CLOSE")
                if ok:
                    self._send_command_locked("STOP_BEEP")
                barrier, beep = ("CLOSED", "OFF") if ok else ("UNKNOWN", "UNKNOWN")
            elif clean_action == "alert":
                commands = ["ALARM"]
                ok = self._send_command_locked("ALARM")
                barrier, beep = ("CLOSED", "ON") if ok else ("UNKNOWN", "UNKNOWN")
            else:
                return {
                    "ok": False,
                    "action": clean_action,
                    "commands": [],
                    "connected": bool(self.arduino and self.arduino.is_open),
                    "port": self.arduino_port,
                    "barrier": "UNKNOWN",
                    "beep": "UNKNOWN",
                    "detail": f"Hành động không hợp lệ: {clean_action}",
                }

            connected = bool(self.arduino and self.arduino.is_open)
            detail = (
                f"Đã gửi lệnh {', '.join(commands)} tới Arduino ({self.arduino_port})."
                if ok
                else (self.last_error or f"Không thể thực thi lệnh {clean_action} trên Arduino.")
            )
            return {
                "ok": ok,
                "action": clean_action,
                "commands": commands,
                "connected": connected,
                "port": self.arduino_port if connected else None,
                "barrier": barrier,
                "beep": beep,
                "detail": detail,
            }

    def close(self) -> None:
        """Close the serial port cleanly."""
        with self.serial_lock:
            self._drop_connection_locked()


class _ReusableThreadingHTTPServer(ThreadingHTTPServer):
    allow_reuse_address = sys.platform != "win32"
    daemon_threads = True


class BarrierBridgeServer:
    """Lightweight HTTP bridge exposing `/status`, `/command`, `/shutdown`, `/snapshot/*`, and `/stream/*`."""

    def __init__(
        self,
        controller: Any,
        host: str = BARRIER_BRIDGE_HOST,
        port: int = BARRIER_BRIDGE_PORT,
        mode: str = "dual_camera",
        frame_provider: Any | None = None,
        camera_status_provider: Any | None = None,
        stream_max_fps: float = 12.0,
        auth_token: str = BARRIER_BRIDGE_TOKEN,
    ) -> None:
        self.controller = controller
        self.host = host
        self.port = int(port)
        self.mode = mode
        self.frame_provider = frame_provider
        self.camera_status_provider = camera_status_provider
        self.stream_max_fps = max(1.0, float(stream_max_fps))
        self.auth_token = str(auth_token or "").strip()
        self.last_activity_at = time.monotonic()
        self.active_until = self.last_activity_at
        self._stop_requested = threading.Event()
        self._server: _ReusableThreadingHTTPServer | None = None
        self._thread: threading.Thread | None = None

    def _touch_activity(self, hold_seconds: float = 0.0) -> None:
        now = time.monotonic()
        self.last_activity_at = now
        if hold_seconds > 0:
            self.active_until = max(self.active_until, now + hold_seconds)
        else:
            self.active_until = now

    def start(self) -> None:
        bridge = self

        class BridgeHandler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
                return

            def _is_authorized(self) -> bool:
                expected = bridge.auth_token
                if not expected:
                    return True
                provided = (self.headers.get("X-Bridge-Token") or "").strip()
                if not provided:
                    auth_header = (self.headers.get("Authorization") or "").strip()
                    if auth_header.lower().startswith("bearer "):
                        provided = auth_header[7:].strip()
                return bool(provided) and hmac.compare_digest(provided, expected)

            def _send_json(self, status_code: int, payload: dict[str, Any]) -> None:
                body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
                self.send_response(status_code)
                self.send_header("Content-Type", "application/json; charset=utf-8")
                self.send_header("Content-Length", str(len(body)))
                self.send_header("Access-Control-Allow-Origin", "*")
                self.send_header("Cross-Origin-Resource-Policy", "cross-origin")
                self.end_headers()
                self.wfile.write(body)

            def do_OPTIONS(self) -> None:  # noqa: N802
                self.send_response(204)
                self.send_header("Content-Length", "0")
                self.send_header("Access-Control-Allow-Origin", "*")
                self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
                self.send_header("Access-Control-Allow-Headers", "Content-Type, Authorization, X-Bridge-Token")
                self.end_headers()

            def _send_jpeg_snapshot(self, role: str) -> None:
                if bridge.frame_provider is None:
                    self._send_json(
                        503,
                        {
                            "ok": False,
                            "detail": "Luồng camera AI chỉ khả dụng khi đang chạy python main.py.",
                        },
                    )
                    return
                jpeg = bridge.frame_provider(role)
                if not jpeg:
                    self._send_json(
                        503,
                        {
                            "ok": False,
                            "detail": f"Chưa có khung hình từ camera {role}.",
                        },
                    )
                    return
                self.send_response(200)
                self.send_header("Content-Type", "image/jpeg")
                self.send_header("Content-Length", str(len(jpeg)))
                self.send_header("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0")
                self.send_header("Access-Control-Allow-Origin", "*")
                self.send_header("Cross-Origin-Resource-Policy", "cross-origin")
                self.end_headers()
                self.wfile.write(jpeg)

            def _stream_mjpeg(self, role: str) -> None:
                if bridge.frame_provider is None:
                    self._send_json(
                        503,
                        {
                            "ok": False,
                            "detail": "Luồng camera AI chỉ khả dụng khi đang chạy python main.py.",
                        },
                    )
                    return

                try:
                    self.request.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
                except OSError:
                    pass
                self.close_connection = True

                frame_interval = 1.0 / bridge.stream_max_fps
                self.send_response(200)
                self.send_header("Content-Type", "multipart/x-mixed-replace; boundary=frame")
                self.send_header("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0")
                self.send_header("Pragma", "no-cache")
                self.send_header("X-Accel-Buffering", "no")
                self.send_header("Connection", "close")
                self.send_header("Access-Control-Allow-Origin", "*")
                self.send_header("Cross-Origin-Resource-Policy", "cross-origin")
                self.end_headers()

                try:
                    while not bridge._stop_requested.is_set():
                        started = time.monotonic()
                        jpeg = bridge.frame_provider(role)
                        if jpeg:
                            header = (
                                b"--frame\r\n"
                                b"Content-Type: image/jpeg\r\n"
                                + f"Content-Length: {len(jpeg)}\r\n\r\n".encode("ascii")
                            )
                            self.wfile.write(header)
                            self.wfile.write(jpeg)
                            self.wfile.write(b"\r\n")
                            self.wfile.flush()
                        elapsed = time.monotonic() - started
                        wait_time = max(0.005, frame_interval - elapsed)
                        if bridge._stop_requested.wait(wait_time):
                            break
                except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, OSError):
                    return

            def do_GET(self) -> None:  # noqa: N802
                parsed = urlparse(self.path)
                if parsed.path == "/status":
                    if not self._is_authorized():
                        self._send_json(401, {"ok": False, "detail": "Thiếu hoặc sai X-Bridge-Token."})
                        return
                    bridge._touch_activity()
                    probe = "probe=1" in parsed.query or "probe=true" in parsed.query.lower()
                    status = bridge.controller.query_hardware_status(probe=probe)
                    self._send_json(
                        200,
                        {
                            "ok": True,
                            "mode": bridge.mode,
                            **status,
                        },
                    )
                    return

                if parsed.path == "/health/cameras":
                    # Không cần token và không lộ IP: chỉ cho Dashboard phân biệt
                    # "Bridge/Tunnel sống nhưng ESP32-S3 CAM mất kết nối" với "Bridge chết".
                    if bridge.camera_status_provider is None:
                        self._send_json(503, {"ok": False, "detail": "Chỉ khả dụng khi chạy python main.py."})
                        return
                    try:
                        cameras = bridge.camera_status_provider()
                    except Exception as error:  # noqa: BLE001
                        self._send_json(500, {"ok": False, "detail": str(error)})
                        return
                    self._send_json(200, {"ok": True, "cameras": cameras})
                    return

                if parsed.path in {"/snapshot/face", "/snapshot/plate"}:
                    role = parsed.path.rsplit("/", 1)[-1]
                    self._send_jpeg_snapshot(role)
                    return

                if parsed.path in {"/stream/face", "/stream/plate"}:
                    role = parsed.path.rsplit("/", 1)[-1]
                    self._stream_mjpeg(role)
                    return

                self._send_json(404, {"ok": False, "detail": "Not found"})

            def do_POST(self) -> None:  # noqa: N802
                parsed = urlparse(self.path)
                if parsed.path in {"/shutdown", "/command"} and not self._is_authorized():
                    self._send_json(401, {"ok": False, "detail": "Thiếu hoặc sai X-Bridge-Token."})
                    return

                if parsed.path == "/shutdown":
                    if bridge.mode != "standalone":
                        self._send_json(
                            403,
                            {
                                "ok": False,
                                "mode": bridge.mode,
                                "detail": "Không thể tắt cầu nối khi dual_camera.py đang chạy.",
                            },
                        )
                        return
                    bridge._stop_requested.set()
                    self._send_json(200, {"ok": True, "mode": bridge.mode})
                    threading.Thread(target=bridge.stop, daemon=True).start()
                    return

                if parsed.path != "/command":
                    self._send_json(404, {"ok": False, "detail": "Not found"})
                    return

                try:
                    content_length = int(self.headers.get("Content-Length", "0"))
                except ValueError:
                    content_length = 0
                raw_body = self.rfile.read(max(0, content_length))
                try:
                    data = json.loads(raw_body.decode("utf-8") or "{}")
                except (UnicodeDecodeError, json.JSONDecodeError):
                    self._send_json(400, {"ok": False, "detail": "JSON không hợp lệ."})
                    return

                action = str(data.get("action", "")).strip().lower()
                if action not in {"open", "close", "alert"}:
                    self._send_json(
                        400,
                        {
                            "ok": False,
                            "mode": bridge.mode,
                            "detail": "action phải là 'open', 'close' hoặc 'alert'.",
                        },
                    )
                    return

                hold = 5.5 if action in {"open", "alert"} else 0.0
                bridge._touch_activity(hold_seconds=hold)
                result = bridge.controller.execute_manual_action(action)
                status_code = 200 if result.get("ok") else 503
                self._send_json(status_code, {"mode": bridge.mode, **result})

        self._server = _ReusableThreadingHTTPServer((self.host, self.port), BridgeHandler)
        self._thread = threading.Thread(
            target=self._server.serve_forever,
            name=f"barrier-bridge-{self.mode}",
            daemon=True,
        )
        self._thread.start()

    def stop(self) -> None:
        self._stop_requested.set()
        server = self._server
        self._server = None
        if server is not None:
            try:
                server.shutdown()
            except Exception:
                pass
            try:
                server.server_close()
            except Exception:
                pass
        if self._thread is not None and self._thread is not threading.current_thread():
            self._thread.join(timeout=2.0)
        self._thread = None


def request_standalone_shutdown(
    host: str = BARRIER_BRIDGE_HOST,
    port: int = BARRIER_BRIDGE_PORT,
    timeout: float = 0.6,
    auth_token: str = BARRIER_BRIDGE_TOKEN,
) -> bool:
    """Ask any running standalone bridge to release its COM port before dual_camera connects."""
    url = f"http://{host}:{int(port)}/shutdown"
    request = Request(url, data=b"{}", method="POST")
    request.add_header("Content-Type", "application/json")
    clean_token = str(auth_token or "").strip()
    if clean_token:
        request.add_header("X-Bridge-Token", clean_token)
    try:
        with urlopen(request, timeout=timeout) as response:
            if response.status == 200:
                time.sleep(0.35)
                return True
    except Exception:
        return False
    return False


def _run_standalone_cli() -> None:
    parser = argparse.ArgumentParser(description="Standalone Arduino barrier bridge.")
    parser.add_argument("--standalone", action="store_true", help="Run standalone bridge mode.")
    parser.add_argument("--host", default=BARRIER_BRIDGE_HOST)
    parser.add_argument("--port", type=int, default=BARRIER_BRIDGE_PORT)
    parser.add_argument("--idle-timeout", type=float, default=20.0)
    parser.add_argument("--token", default=BARRIER_BRIDGE_TOKEN)
    args = parser.parse_args()

    controller = StandaloneArduinoController(SERIAL_PORT, SERIAL_BAUD_RATE)
    controller.query_hardware_status(probe=True)

    server = BarrierBridgeServer(
        controller,
        host=args.host,
        port=args.port,
        mode="standalone",
        auth_token=args.token,
    )
    server.start()
    print(f"[BARRIER BRIDGE] Standalone bridge running at http://{args.host}:{args.port}")

    try:
        while not server._stop_requested.is_set():
            now = time.monotonic()
            idle_anchor = max(server.last_activity_at, server.active_until)
            if args.idle_timeout > 0 and now >= idle_anchor + args.idle_timeout:
                break
            server._stop_requested.wait(0.25)
    except KeyboardInterrupt:
        pass
    finally:
        server.stop()
        controller.close()


if __name__ == "__main__":
    _run_standalone_cli()
