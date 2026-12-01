"""Unit test cho camera_discovery: mDNS -> ARP -> quét subnet, và các hàm tiện ích."""

from __future__ import annotations

import ipaddress
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from camera_discovery import (  # noqa: E402
    CameraDiscovery,
    CameraInfo,
    CameraTarget,
    _parse_mdns_answers,
    build_mdns_query,
    matches_target,
    normalize_mac,
    parse_arp_table,
    rewrite_stream_url,
)

ENTRY = CameraTarget("face", "http://10.34.10.62:81/stream", "entry", "parking-cam-entry.local", "")
EXIT = CameraTarget("plate", "http://10.34.10.79:81/stream", "exit", "parking-cam-exit.local", "")


def make_discovery(*, probe_map=None, mdns=None, arp=None, nets=("10.34.10.0/24",), cooldown=0.0):
    probe_map = probe_map or {}
    mdns = mdns or {}
    arp = arp or {}
    logs: list[str] = []
    disc = CameraDiscovery(
        probe=lambda host: probe_map.get(host),
        mdns_resolver=lambda name: list(mdns.get(name, [])),
        arp=lambda mac: arp.get(normalize_mac(mac)),
        subnets=lambda: [ipaddress.ip_network(n) for n in nets],
        cooldown=cooldown,
        workers=16,
        log=logs.append,
    )
    return disc, logs


class UtilityTests(unittest.TestCase):
    def test_rewrite_keeps_port_and_path(self):
        self.assertEqual(
            rewrite_stream_url("http://10.34.10.62:81/stream", "10.34.10.201"),
            "http://10.34.10.201:81/stream",
        )
        self.assertEqual(
            rewrite_stream_url("http://parking-cam-entry.local/stream", "1.2.3.4"),
            "http://1.2.3.4/stream",
        )

    def test_normalize_mac(self):
        self.assertEqual(normalize_mac("AA-bb:CC:dd:EE:ff"), "aabbccddeeff")

    def test_matches_prefers_mac_then_role(self):
        by_mac = CameraTarget("x", "http://h", role="entry", mac="AA:BB:CC:DD:EE:01")
        self.assertTrue(matches_target(CameraInfo("1.1.1.1", role="exit", mac="aa-bb-cc-dd-ee-01"), by_mac))
        self.assertFalse(matches_target(CameraInfo("1.1.1.1", role="entry", mac="aa-bb-cc-dd-ee-02"), by_mac))
        self.assertTrue(matches_target(CameraInfo("1.1.1.1", role="ENTRY"), ENTRY))
        self.assertFalse(matches_target(CameraInfo("1.1.1.1", role="exit"), ENTRY))
        self.assertFalse(matches_target(CameraInfo("1.1.1.1"), ENTRY))  # firmware cũ: không đủ thông tin

    def test_parse_arp_windows_and_linux(self):
        text = (
            "Interface: 10.34.10.146 --- 0x13\n"
            "  10.34.10.201          aa-bb-cc-dd-ee-01     dynamic\n"
            "  224.0.0.22            01-00-5e-00-00-16     static\n"
            "  10.34.10.255          ff-ff-ff-ff-ff-ff     static\n"
            "? (10.34.10.202) at aa:bb:cc:dd:ee:02 [ether] on wlan0\n"
        )
        table = parse_arp_table(text)
        self.assertEqual(table["aabbccddee01"], "10.34.10.201")
        self.assertEqual(table["aabbccddee02"], "10.34.10.202")
        self.assertNotIn("ffffffffffff", table)
        self.assertNotIn("01005e000016", table)

    def test_mdns_query_and_answer_roundtrip(self):
        query = build_mdns_query("parking-cam-entry.local")
        self.assertGreater(len(query), 12)
        # Gói trả lời giả: header + 1 answer A (tên nén trỏ về offset 12) -> 10.34.10.201
        header = b"\x00\x00\x84\x00\x00\x00\x00\x01\x00\x00\x00\x00"
        answer = b"\xc0\x0c" + b"\x00\x01\x80\x01\x00\x00\x00\x78\x00\x04" + bytes([10, 34, 10, 201])
        self.assertEqual(_parse_mdns_answers(header + answer), ["10.34.10.201"])


class DiscoveryTests(unittest.TestCase):
    def test_mdns_hit(self):
        disc, _ = make_discovery(
            probe_map={"10.34.10.201": CameraInfo("10.34.10.201", role="entry", mac="aa:bb:cc:dd:ee:01")},
            mdns={"parking-cam-entry.local": ["10.34.10.201"]},
        )
        self.assertEqual(disc.find(ENTRY), "http://10.34.10.201:81/stream")

    def test_mdns_wrong_role_is_rejected_then_scan_finds_right_one(self):
        disc, _ = make_discovery(
            probe_map={
                "10.34.10.50": CameraInfo("10.34.10.50", role="exit"),  # mDNS cũ trỏ nhầm
                "10.34.10.88": CameraInfo("10.34.10.88", role="entry"),
            },
            mdns={"parking-cam-entry.local": ["10.34.10.50"]},
        )
        self.assertEqual(disc.find(ENTRY), "http://10.34.10.88:81/stream")

    def test_scan_when_mdns_blocked_finds_each_camera_by_role(self):
        probes = {
            "10.34.10.120": CameraInfo("10.34.10.120", role="entry"),
            "10.34.10.121": CameraInfo("10.34.10.121", role="exit"),
        }
        disc, _ = make_discovery(probe_map=probes)
        self.assertEqual(disc.find(ENTRY), "http://10.34.10.120:81/stream")
        self.assertEqual(disc.find(EXIT), "http://10.34.10.121:81/stream")  # dùng lại cache quét

    def test_arp_by_mac(self):
        mac = "AA:BB:CC:DD:EE:02"
        target = CameraTarget("plate", EXIT.url, "exit", "", mac)
        disc, _ = make_discovery(
            probe_map={"10.34.10.77": CameraInfo("10.34.10.77", role="exit", mac="aa:bb:cc:dd:ee:02")},
            arp={normalize_mac(mac): "10.34.10.77"},
            nets=("192.168.99.0/30",),  # subnet quét không có gì -> chứng minh dùng ARP
        )
        self.assertEqual(disc.find(target), "http://10.34.10.77:81/stream")

    def test_same_host_returns_none(self):
        disc, _ = make_discovery(
            probe_map={"10.34.10.62": CameraInfo("10.34.10.62", role="entry")},
            mdns={"parking-cam-entry.local": ["10.34.10.62"]},
        )
        self.assertIsNone(disc.find(ENTRY))

    def test_not_found_returns_none_and_cooldown_applies(self):
        disc, _ = make_discovery(cooldown=60.0)
        self.assertIsNone(disc.find(ENTRY))
        # Trong thời gian cooldown, lần gọi sau trả về None ngay dù camera đã xuất hiện.
        disc._probe = lambda host: CameraInfo(host, role="entry") if host == "10.34.10.9" else None
        self.assertIsNone(disc.find(ENTRY))
        self.assertEqual(disc.find(ENTRY, force=True), "http://10.34.10.9:81/stream")

    def test_non_camera_hosts_are_ignored(self):
        disc, _ = make_discovery(probe_map={"10.34.10.5": None})
        self.assertIsNone(disc.find(ENTRY))


if __name__ == "__main__":
    unittest.main()
