"""Tự tìm lại ESP32-S3 CAM khi IP thay đổi (mDNS -> bảng ARP theo MAC -> quét subnet LAN).

Firmware mới trong `arduino/esp32_s3_camera/` quảng bá tên `parking-cam-entry.local` /
`parking-cam-exit.local` và trả về `role` + `mac` tại `http://<ip>/status`. Module này dùng
chính các thông tin đó để xác định đúng camera mà không cần sửa tay `.env`.

Thứ tự tìm kiếm cho mỗi camera:
    1. mDNS  : phân giải `CAMERA_x_MDNS` (getaddrinfo, rồi truy vấn multicast thuần UDP).
    2. ARP   : nếu khai báo `CAMERA_x_MAC`, đối chiếu bảng ARP của hệ điều hành.
    3. Quét  : ThreadPoolExecutor gọi cổng 80 `/status` trên subnet /24 hiện tại của máy trạm.
Mọi ứng viên đều được xác minh bằng `/status` (đối chiếu MAC hoặc role) trước khi chấp nhận.
"""

from __future__ import annotations

import ipaddress
import json
import re
import socket
import struct
import subprocess
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor, TimeoutError as FutureTimeout, as_completed
from dataclasses import dataclass
from http.client import HTTPConnection
from typing import Callable, Iterable
from urllib.parse import urlparse, urlunparse

MDNS_GROUP = "224.0.0.251"
MDNS_PORT = 5353


# ---------------------------------------------------------------------------
# Kiểu dữ liệu & tiện ích thuần
# ---------------------------------------------------------------------------
@dataclass(frozen=True)
class CameraTarget:
    """Mô tả một camera cần tìm."""

    name: str  # nhãn log: "face" / "plate"
    url: str  # URL stream đang cấu hình, ví dụ http://10.34.10.62:81/stream
    role: str = ""  # "entry" | "exit" (khớp trường role của firmware)
    mdns_host: str = ""  # ví dụ parking-cam-entry.local
    mac: str = ""  # tùy chọn, ví dụ AA:BB:CC:DD:EE:FF


@dataclass(frozen=True)
class CameraInfo:
    host: str
    role: str = ""
    mac: str = ""
    hostname: str = ""


def normalize_mac(mac: str) -> str:
    """Chuẩn hóa MAC về dạng aabbccddeeff (chữ thường, không dấu phân cách)."""
    return re.sub(r"[^0-9a-f]", "", str(mac or "").lower())


def stream_host(url: str) -> str:
    try:
        return urlparse(str(url).strip()).hostname or ""
    except ValueError:
        return ""


def rewrite_stream_url(url: str, new_host: str) -> str:
    """Giữ nguyên scheme/cổng/đường dẫn, chỉ thay host."""
    parsed = urlparse(str(url).strip())
    netloc = new_host if parsed.port is None else f"{new_host}:{parsed.port}"
    return urlunparse(parsed._replace(netloc=netloc))


def matches_target(info: CameraInfo, target: CameraTarget) -> bool:
    """Ưu tiên MAC (chắc chắn nhất), sau đó tới role. Không đủ thông tin -> không khớp."""
    wanted_mac = normalize_mac(target.mac)
    if wanted_mac and info.mac:
        return normalize_mac(info.mac) == wanted_mac
    if target.role and info.role:
        return info.role.strip().lower() == target.role.strip().lower()
    return False


_ARP_LINE = re.compile(r"(\d{1,3}(?:\.\d{1,3}){3}).*?([0-9a-fA-F]{2}(?:[-:][0-9a-fA-F]{2}){5})")


def parse_arp_table(text: str) -> dict[str, str]:
    """Trả về {mac_chuẩn_hóa: ip} từ đầu ra `arp -a` (Windows) hoặc `arp -an` (Linux/macOS)."""
    table: dict[str, str] = {}
    for line in str(text or "").splitlines():
        found = _ARP_LINE.search(line)
        if not found:
            continue
        ip, mac = found.group(1), normalize_mac(found.group(2))
        if mac in {"ffffffffffff", "000000000000"} or ip.startswith(("224.", "239.", "255.")):
            continue
        table[mac] = ip
    return table


# ---------------------------------------------------------------------------
# Lớp I/O (có thể thay thế khi test)
# ---------------------------------------------------------------------------
def local_ipv4_addresses() -> list[str]:
    """IPv4 của máy trạm; địa chỉ đi ra mạng chính được xếp đầu tiên."""
    addrs: list[str] = []
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
            sock.connect(("8.8.8.8", 80))  # không gửi gói tin, chỉ chọn interface
            addrs.append(sock.getsockname()[0])
    except OSError:
        pass
    try:
        for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            addrs.append(info[4][0])
    except OSError:
        pass
    unique: list[str] = []
    for addr in addrs:
        if addr.startswith(("127.", "169.254.", "0.")) or addr in unique:
            continue
        unique.append(addr)
    return unique


def local_subnets(max_subnets: int = 3) -> list[ipaddress.IPv4Network]:
    nets: list[ipaddress.IPv4Network] = []
    for addr in local_ipv4_addresses():
        net = ipaddress.ip_network(f"{addr}/24", strict=False)
        if net not in nets:
            nets.append(net)
    return nets[:max_subnets]


def probe_status(host: str, connect_timeout: float = 0.4, read_timeout: float = 1.2) -> CameraInfo | None:
    """Gọi http://host/status (cổng 80). Trả về CameraInfo nếu đúng là ESP32-CAM, ngược lại None."""
    conn = HTTPConnection(host, 80, timeout=connect_timeout)
    try:
        conn.connect()
        if conn.sock is not None:
            conn.sock.settimeout(read_timeout)
        conn.request("GET", "/status", headers={"Connection": "close"})
        resp = conn.getresponse()
        if resp.status != 200:
            return None
        data = json.loads(resp.read(16384).decode("utf-8", errors="ignore"))
    except (OSError, ValueError):
        return None
    finally:
        try:
            conn.close()
        except Exception:  # noqa: BLE001
            pass

    if not isinstance(data, dict):
        return None
    signature = {"framesize", "quality", "role", "0x3400", "0xd3"}
    if not signature.intersection(data):
        return None
    return CameraInfo(
        host=host,
        role=str(data.get("role", "") or ""),
        mac=str(data.get("mac", "") or ""),
        hostname=str(data.get("hostname", "") or ""),
    )


def _skip_dns_name(data: bytes, offset: int) -> int:
    while offset < len(data):
        length = data[offset]
        if length == 0:
            return offset + 1
        if length & 0xC0 == 0xC0:
            return offset + 2
        offset += 1 + length
    return offset


def _parse_mdns_answers(data: bytes) -> list[str]:
    """Trích các bản ghi A (IPv4) trong gói trả lời mDNS."""
    ips: list[str] = []
    if len(data) < 12:
        return ips
    _, _, qd, an, ns, ar = struct.unpack(">HHHHHH", data[:12])
    offset = 12
    for _ in range(qd):
        offset = _skip_dns_name(data, offset) + 4
    for _ in range(an + ns + ar):
        offset = _skip_dns_name(data, offset)
        if offset + 10 > len(data):
            break
        rtype, _, _, rdlen = struct.unpack(">HHIH", data[offset : offset + 10])
        offset += 10
        if rtype == 1 and rdlen == 4 and offset + 4 <= len(data):
            ips.append(socket.inet_ntoa(data[offset : offset + 4]))
        offset += rdlen
    return ips


def build_mdns_query(hostname: str) -> bytes:
    labels = [part for part in hostname.rstrip(".").split(".") if part]
    qname = b"".join(bytes([len(label)]) + label.encode("ascii", errors="ignore") for label in labels) + b"\x00"
    # QU bit (0x8000) -> yêu cầu trả lời unicast, hoạt động cả khi cổng 5353 bị chiếm.
    return struct.pack(">HHHHHH", 0, 0, 1, 0, 0, 0) + qname + struct.pack(">HH", 1, 0x8001)


def _mdns_multicast_query(hostname: str, timeout: float = 0.8) -> list[str]:
    found: list[str] = []
    packet = build_mdns_query(hostname)
    interfaces = local_ipv4_addresses() or ["0.0.0.0"]
    for iface in interfaces:
        sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        try:
            sock.settimeout(timeout)
            sock.setsockopt(socket.IPPROTO_IP, socket.IP_MULTICAST_TTL, 255)
            sock.setsockopt(socket.IPPROTO_IP, socket.IP_MULTICAST_IF, socket.inet_aton(iface))
            sock.bind((iface, 0))
            sock.sendto(packet, (MDNS_GROUP, MDNS_PORT))
            deadline = time.monotonic() + timeout
            while time.monotonic() < deadline:
                try:
                    data, _ = sock.recvfrom(2048)
                except socket.timeout:
                    break
                for ip in _parse_mdns_answers(data):
                    if ip not in found:
                        found.append(ip)
                if found:
                    return found
        except OSError:
            continue
        finally:
            sock.close()
    return found


def resolve_mdns(hostname: str, timeout: float = 2.0) -> list[str]:
    """Phân giải tên .local -> danh sách IPv4. Thử resolver hệ thống trước, rồi truy vấn mDNS thuần."""
    if not hostname:
        return []

    def _system_lookup() -> list[str]:
        try:
            return sorted({info[4][0] for info in socket.getaddrinfo(hostname, None, socket.AF_INET)})
        except OSError:
            return []

    pool = ThreadPoolExecutor(max_workers=1)
    try:
        ips = pool.submit(_system_lookup).result(timeout=timeout)
    except FutureTimeout:
        ips = []
    finally:
        pool.shutdown(wait=False)
    if ips:
        return ips
    return _mdns_multicast_query(hostname)


def arp_lookup(mac: str) -> str | None:
    """Tìm IP theo MAC trong bảng ARP của hệ điều hành (chỉ có host đã từng giao tiếp)."""
    wanted = normalize_mac(mac)
    if not wanted:
        return None
    try:
        kwargs: dict = {}
        if sys.platform == "win32":
            kwargs["creationflags"] = getattr(subprocess, "CREATE_NO_WINDOW", 0)
        out = subprocess.run(
            ["arp", "-a"], capture_output=True, text=True, timeout=4, check=False, **kwargs
        ).stdout
    except (OSError, subprocess.SubprocessError):
        return None
    return parse_arp_table(out).get(wanted)


# ---------------------------------------------------------------------------
# Bộ điều phối tìm camera
# ---------------------------------------------------------------------------
class CameraDiscovery:
    """Tìm lại IP camera. An toàn đa luồng; có cooldown để không quét liên tục."""

    def __init__(
        self,
        *,
        probe: Callable[[str], CameraInfo | None] | None = None,
        mdns_resolver: Callable[[str], list[str]] | None = None,
        arp: Callable[[str], str | None] | None = None,
        subnets: Callable[[], Iterable[ipaddress.IPv4Network]] | None = None,
        probe_timeout: float = 0.4,
        cooldown: float = 20.0,
        workers: int = 64,
        scan_cache_ttl: float = 10.0,
        log: Callable[[str], None] = print,
    ) -> None:
        self._probe = probe or (lambda host: probe_status(host, connect_timeout=probe_timeout))
        self._resolve = mdns_resolver or resolve_mdns
        self._arp = arp or arp_lookup
        self._subnets = subnets or local_subnets
        self.cooldown = cooldown
        self.workers = max(1, workers)
        self.scan_cache_ttl = scan_cache_ttl
        self._log = log
        self._lock = threading.Lock()
        self._last_attempt: dict[str, float] = {}
        self._scan_cache: tuple[float, list[CameraInfo]] | None = None

    # -- bước 1: mDNS --------------------------------------------------------
    def _via_mdns(self, target: CameraTarget) -> str | None:
        if not target.mdns_host:
            return None
        for ip in self._resolve(target.mdns_host):
            info = self._probe(ip)
            if info is None:
                continue
            # Tên mDNS đã gắn với vai trò; chỉ loại khi firmware khai báo role/mac KHÁC.
            if (info.role or info.mac) and not matches_target(info, target):
                continue
            return ip
        return None

    # -- bước 2: ARP theo MAC ----------------------------------------------
    def _via_arp(self, target: CameraTarget) -> str | None:
        if not target.mac:
            return None
        ip = self._arp(target.mac)
        if not ip:
            return None
        info = self._probe(ip)
        return ip if info is not None and matches_target(info, target) else None

    # -- bước 3: quét subnet ------------------------------------------------
    def _scan(self) -> list[CameraInfo]:
        now = time.monotonic()
        if self._scan_cache and now - self._scan_cache[0] < self.scan_cache_ttl:
            return self._scan_cache[1]

        own = set(local_ipv4_addresses()) if self._subnets is local_subnets else set()
        found: list[CameraInfo] = []
        for network in self._subnets():
            hosts = [str(h) for h in network.hosts() if str(h) not in own]
            with ThreadPoolExecutor(max_workers=self.workers) as pool:
                futures = [pool.submit(self._probe, host) for host in hosts]
                for future in as_completed(futures):
                    try:
                        info = future.result()
                    except Exception:  # noqa: BLE001
                        continue
                    if info is not None:
                        found.append(info)
            if found:  # đã thấy camera trên subnet chính -> không cần quét subnet ảo khác
                break
        # Chỉ cache kết quả có camera; quét rỗng thì lần sau (hết cooldown) phải quét lại thật.
        self._scan_cache = (time.monotonic(), found) if found else None
        return found

    def _via_scan(self, target: CameraTarget) -> str | None:
        for info in self._scan():
            if matches_target(info, target):
                return info.host
        return None

    # -- API chính ------------------------------------------------------------
    def find(self, target: CameraTarget, *, force: bool = False) -> str | None:
        """Trả về URL stream mới nếu tìm thấy camera ở IP khác URL hiện tại, ngược lại None."""
        with self._lock:
            now = time.monotonic()
            if not force and now - self._last_attempt.get(target.name, -1e9) < self.cooldown:
                return None
            self._last_attempt[target.name] = now

            current_host = stream_host(target.url)
            self._log(f"[{target.name} DISCOVERY] Mất tín hiệu tại {current_host}; đang dò lại camera...")
            for label, step in (("mDNS", self._via_mdns), ("ARP/MAC", self._via_arp), ("quét LAN", self._via_scan)):
                try:
                    host = step(target)
                except Exception as error:  # noqa: BLE001
                    self._log(f"[{target.name} DISCOVERY] Lỗi bước {label}: {error}")
                    continue
                if host:
                    if host == current_host:
                        self._log(f"[{target.name} DISCOVERY] ({label}) camera vẫn ở {host}; chờ luồng ổn định.")
                        return None
                    new_url = rewrite_stream_url(target.url, host)
                    self._log(f"[{target.name} DISCOVERY] ({label}) IP mới {host} -> {new_url}")
                    return new_url
            self._log(f"[{target.name} DISCOVERY] Chưa tìm thấy camera; sẽ thử lại sau {self.cooldown:.0f}s.")
            return None


_shared: CameraDiscovery | None = None
_shared_lock = threading.Lock()


def get_shared_discovery(*, probe_timeout: float = 0.4, cooldown: float = 20.0) -> CameraDiscovery:
    """Một bộ dò dùng chung cho cả hai camera (chia sẻ kết quả quét)."""
    global _shared
    with _shared_lock:
        if _shared is None:
            _shared = CameraDiscovery(probe_timeout=probe_timeout, cooldown=cooldown)
        return _shared
