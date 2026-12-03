"""Unit tests for exit face capture and fail-safe alert logging in GateProcessor."""

from __future__ import annotations

import os
import sys
import threading
import unittest

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from dual_camera import FaceObservation, GateProcessor  # noqa: E402
from recognition_logic import FacePresenceWindow, FaceVerificationWindow, PlateVoteLock  # noqa: E402


class _FakeResponse:
    def __init__(self, data):
        self.data = data


class _FakeQuery:
    def __init__(self, handler):
        self._handler = handler

    def execute(self):
        return self._handler()


class _FakeStorageBucket:
    def __init__(self, events: list[tuple], *, upload_error: Exception | None = None) -> None:
        self.events = events
        self.upload_error = upload_error
        self.uploads: list[tuple[str, bytes, dict]] = []
        self.removals: list[list[str]] = []

    def upload(self, *, path: str, file: bytes, file_options: dict):
        self.events.append(("storage.upload", path))
        if self.upload_error is not None:
            raise self.upload_error
        self.uploads.append((path, file, file_options))
        return {"path": path}

    def remove(self, paths: list[str]):
        self.events.append(("storage.remove", list(paths)))
        self.removals.append(list(paths))
        return {"removed": paths}


class _FakeStorage:
    def __init__(self, bucket: _FakeStorageBucket) -> None:
        self._bucket = bucket

    def from_(self, bucket_name: str) -> _FakeStorageBucket:
        assert bucket_name == "parking-images"
        return self._bucket


class _FakeTable:
    def __init__(self, name: str, events: list[tuple], *, insert_error: Exception | None = None) -> None:
        self.name = name
        self.events = events
        self.insert_error = insert_error
        self.inserted: list[dict] = []

    def insert(self, payload: dict) -> _FakeQuery:
        def _exec():
            self.events.append((f"table.{self.name}.insert", dict(payload)))
            if self.insert_error is not None:
                raise self.insert_error
            self.inserted.append(dict(payload))
            return _FakeResponse([payload])

        return _FakeQuery(_exec)


class _FakeDatabase:
    def __init__(
        self,
        *,
        upload_error: Exception | None = None,
        rpc_error: Exception | None = None,
        parking_log_insert_error: Exception | None = None,
    ) -> None:
        self.events: list[tuple] = []
        self.bucket = _FakeStorageBucket(self.events, upload_error=upload_error)
        self.storage = _FakeStorage(self.bucket)
        self.tables: dict[str, _FakeTable] = {
            "system_logs": _FakeTable("system_logs", self.events),
            "parking_logs": _FakeTable(
                "parking_logs", self.events, insert_error=parking_log_insert_error
            ),
        }
        self.rpc_error = rpc_error
        self.rpc_calls: list[tuple[str, dict]] = []

    def table(self, name: str) -> _FakeTable:
        return self.tables[name]

    def rpc(self, name: str, params: dict) -> _FakeQuery:
        def _exec():
            self.events.append((f"rpc.{name}", dict(params)))
            self.rpc_calls.append((name, dict(params)))
            if self.rpc_error is not None:
                raise self.rpc_error
            return _FakeResponse({"session_id": "sess-1", "license_plate": params.get("p_license_plate")})

        return _FakeQuery(_exec)


class _FakeFaceEngine:
    def __init__(self, observations: list[FaceObservation], boxes: list[tuple[int, int, int, int]] | None = None) -> None:
        self._observations = observations
        self._boxes = boxes if boxes is not None else [obs.box for obs in observations]

    def detect_face_details(self, bgr_frame: np.ndarray, encode: bool = True) -> list[FaceObservation]:
        return list(self._observations)

    def detect_and_encode(self, bgr_frame: np.ndarray, encode: bool = True):
        return list(self._boxes), []


class _FakePeer:
    def __init__(self, frame: np.ndarray, observations: list[FaceObservation], sample_id: int = 1) -> None:
        self.direction = "face"
        import time

        self.latest_face_snapshot = (time.monotonic(), frame, observations, sample_id)


def _make_gate_processor(
    *,
    database: _FakeDatabase,
    peer: _FakePeer | None = None,
    barrier_ready: bool = True,
) -> tuple[GateProcessor, list[tuple]]:
    gp = GateProcessor.__new__(GateProcessor)
    gp.plate_model = None
    gp.plate_ocr = None
    gp.face_engine = _FakeFaceEngine([])
    gp.database = database
    gp.arduino = None
    gp.arduino_port = None
    gp.serial_lock = threading.Lock()
    gp.direction = "auto"
    gp.hud_role = "PLATE / GATE"
    gp.serial_port_setting = "auto"
    gp.serial_baud_rate = 115200
    gp.next_serial_retry_at = 0.0
    gp.barrier_status_checked_at = 0.0
    gp.barrier_ready_cache = barrier_ready
    gp.last_barrier_block_log_at = 0.0
    gp.latest_barrier_status = "READY" if barrier_ready else "OFFLINE"
    gp.session_face_encodings = {}
    gp.auto_session_lookup_cache = {}
    gp.last_plate = ""
    gp.last_verdict = "IDLE"
    gp.latest_plate = "Ready"
    gp.latest_face_status = "Ready"
    gp.latest_status = "Waiting..."
    gp.last_seen_plate_at = 0.0
    gp.last_open_plate = ""
    gp.last_alarm_plate = ""
    gp.processed_frame_count = 0
    gp.is_processing_vehicle = False
    gp.cooldown_until = 0.0
    gp.cooldown_absent_since = None
    gp.last_output = None
    gp.last_face_boxes = []
    gp.last_log_time = 0.0
    gp.vote_threshold = 2
    gp.plate_vote_lock = PlateVoteLock(2, 5, 0.85)
    gp.candidate_plate = ""
    gp.candidate_count = 0
    gp.locked_plate = "29A - 123.45"
    gp.locked_plate_conf = 0.95
    import time

    gp.locked_plate_at = time.monotonic()
    gp.locked_plate_box = (10, 10, 100, 40)
    gp.cached_face_boxes = []
    gp.cached_face_observations = []
    gp.cached_face_frame = None
    gp.cached_face_sample_at = 0.0
    gp.face_sample_sequence = 0
    gp.face_verification = FaceVerificationWindow(window_size=2, required_matches=1)
    gp.entry_face_presence = FacePresenceWindow(window_size=2, required_samples=1)
    gp.exit_face_last_valid_at = 0.0
    gp.entry_face_last_valid_at = 0.0
    gp.last_face_diag_log_at = 0.0
    gp.peer_processor = peer
    gp.latest_face_snapshot = None
    gp.uses_vehicle_fallback = False

    # Lightweight stubs for hardware & session lookup
    gp.ensure_barrier_ready = lambda: barrier_ready  # type: ignore[method-assign]

    def _open_once(plate: str) -> bool:
        database.events.append(("barrier.open", plate))
        return True

    def _alarm_once(plate: str) -> bool:
        database.events.append(("barrier.alarm", plate))
        return True

    gp._open_barrier_once = _open_once  # type: ignore[method-assign]
    gp._raise_alarm_once = _alarm_once  # type: ignore[method-assign]
    return gp, database.events


def _sample_frame() -> np.ndarray:
    frame = np.zeros((480, 640, 3), dtype=np.uint8)
    frame[100:260, 200:360] = (80, 160, 220)
    return frame


def _sample_observation(embedding_val: float = 1.0) -> FaceObservation:
    emb = np.zeros(128, dtype=np.float32)
    emb[0] = embedding_val
    return FaceObservation(
        box=(220, 120, 340, 240),
        score=0.95,
        landmarks=((250.0, 160.0), (310.0, 160.0), (280.0, 185.0), (260.0, 215.0), (300.0, 215.0)),
        embedding=emb,
        sharpness=45.0,
        quality_ok=True,
        quality_reason="",
    )


class ExitFaceCaptureTests(unittest.TestCase):
    def test_capture_face_crop_counts(self):
        db = _FakeDatabase()
        gp, _ = _make_gate_processor(database=db)
        frame = _sample_frame()

        status_none, _, img_none = gp._capture_face_crop(frame, [])
        self.assertEqual(status_none, "FACE_NOT_DETECTED")
        self.assertIsNone(img_none)

        status_multi, _, img_multi = gp._capture_face_crop(
            frame, [(10, 10, 80, 80), (120, 10, 200, 80)]
        )
        self.assertEqual(status_multi, "MULTIPLE_FACES")
        self.assertIsNone(img_multi)

        status_ok, boxes_ok, img_ok = gp._capture_face_crop(frame, [(220, 120, 340, 240)])
        self.assertEqual(status_ok, "FACE_CAPTURED")
        self.assertEqual(len(boxes_ok), 1)
        self.assertIsNotNone(img_ok)
        self.assertTrue(img_ok.startswith(b"\xff\xd8"))  # Valid JPEG header

    def test_exit_match_uploads_exit_face_and_calls_checkout_rpc(self):
        db = _FakeDatabase()
        obs = _sample_observation(1.0)
        face_frame = _sample_frame()
        peer = _FakePeer(face_frame, [obs], sample_id=7)
        gp, _ = _make_gate_processor(database=db, peer=peer, barrier_ready=True)

        session = {
            "id": "sess-1",
            "license_plate": "29A - 123.45",
            "face_image_path": "entry-faces/owner.jpg",
        }
        gp._find_active_session_cached = lambda plate: session  # type: ignore[method-assign]
        gp._scan_faces = lambda *args, **kwargs: ("MATCH", [obs.box], 0.12)  # type: ignore[method-assign]

        gp.process(_sample_frame())

        self.assertEqual(gp.last_verdict, "ACCEPTED")
        self.assertEqual(len(db.bucket.uploads), 1)
        uploaded_path = db.bucket.uploads[0][0]
        self.assertTrue(uploaded_path.startswith("exit-faces/"))
        self.assertNotEqual(uploaded_path, session["face_image_path"])

        self.assertEqual(len(db.rpc_calls), 1)
        rpc_name, rpc_params = db.rpc_calls[0]
        self.assertEqual(rpc_name, "parking_check_out")
        self.assertEqual(rpc_params["p_exit_face_image_path"], uploaded_path)
        self.assertAlmostEqual(rpc_params["p_plate_confidence"], 95.0, places=2)
        self.assertIn(("barrier.open", "29A - 123.45"), db.events)

    def test_exit_match_rpc_failure_cleans_up_orphan_exit_face(self):
        db = _FakeDatabase(rpc_error=RuntimeError("RPC timeout"))
        obs = _sample_observation(1.0)
        peer = _FakePeer(_sample_frame(), [obs], sample_id=8)
        gp, _ = _make_gate_processor(database=db, peer=peer, barrier_ready=True)

        session = {
            "id": "sess-1",
            "license_plate": "29A - 123.45",
            "face_image_path": "entry-faces/owner.jpg",
        }
        gp._find_active_session_cached = lambda plate: session  # type: ignore[method-assign]
        gp._scan_faces = lambda *args, **kwargs: ("MATCH", [obs.box], 0.15)  # type: ignore[method-assign]

        gp.process(_sample_frame())

        self.assertEqual(gp.last_verdict, "DATABASE_ERROR")
        self.assertEqual(len(db.bucket.uploads), 1)
        uploaded_path = db.bucket.uploads[0][0]
        self.assertEqual(db.bucket.removals, [[uploaded_path]])
        self.assertNotIn(("barrier.open", "29A - 123.45"), db.events)

    def test_exit_face_mismatch_alarms_first_and_uploads_alert_face(self):
        db = _FakeDatabase()
        obs = _sample_observation(-1.0)
        peer = _FakePeer(_sample_frame(), [obs], sample_id=9)
        gp, _ = _make_gate_processor(database=db, peer=peer, barrier_ready=True)

        session = {
            "id": "sess-1",
            "license_plate": "29A - 123.45",
            "face_image_path": "entry-faces/owner.jpg",
        }
        gp._find_active_session_cached = lambda plate: session  # type: ignore[method-assign]
        gp._scan_faces = lambda *args, **kwargs: ("FACE_MISMATCH", [obs.box], 0.85)  # type: ignore[method-assign]

        gp.process(_sample_frame())

        self.assertEqual(gp.last_verdict, "FACE_MISMATCH")
        event_names = [evt[0] for evt in db.events]
        self.assertIn("barrier.alarm", event_names)
        self.assertIn("storage.upload", event_names)
        self.assertLess(
            event_names.index("barrier.alarm"),
            event_names.index("storage.upload"),
        )

        self.assertEqual(len(db.bucket.uploads), 1)
        alert_path = db.bucket.uploads[0][0]
        self.assertTrue(alert_path.startswith("alert-faces/"))
        self.assertNotEqual(alert_path, session["face_image_path"])

        self.assertEqual(len(db.tables["system_logs"].inserted), 1)
        self.assertEqual(db.tables["system_logs"].inserted[0]["action_type"], "FACE_MISMATCH")

        self.assertEqual(len(db.tables["parking_logs"].inserted), 1)
        denied_log = db.tables["parking_logs"].inserted[0]
        self.assertEqual(denied_log["direction"], "exit")
        self.assertFalse(denied_log["face_match"])
        self.assertFalse(denied_log["is_authorized"])
        self.assertEqual(denied_log["image_path"], alert_path)
        self.assertNotEqual(denied_log["image_path"], session["face_image_path"])

    def test_exit_face_mismatch_upload_failure_never_falls_back_to_entry_image(self):
        db = _FakeDatabase(upload_error=RuntimeError("Storage unavailable"))
        obs = _sample_observation(-1.0)
        peer = _FakePeer(_sample_frame(), [obs], sample_id=10)
        gp, _ = _make_gate_processor(database=db, peer=peer, barrier_ready=True)

        session = {
            "id": "sess-1",
            "license_plate": "29A - 123.45",
            "face_image_path": "entry-faces/owner.jpg",
        }
        gp._find_active_session_cached = lambda plate: session  # type: ignore[method-assign]
        gp._scan_faces = lambda *args, **kwargs: ("FACE_MISMATCH", [obs.box], 0.88)  # type: ignore[method-assign]

        gp.process(_sample_frame())

        self.assertEqual(gp.last_verdict, "FACE_MISMATCH")
        self.assertIn(("barrier.alarm", "29A - 123.45"), db.events)
        self.assertEqual(len(db.tables["system_logs"].inserted), 1)
        self.assertEqual(len(db.tables["parking_logs"].inserted), 1)
        self.assertIsNone(db.tables["parking_logs"].inserted[0]["image_path"])

    def test_exit_face_mismatch_log_insert_failure_cleans_up_alert_face(self):
        db = _FakeDatabase(parking_log_insert_error=RuntimeError("DB insert failed"))
        obs = _sample_observation(-1.0)
        peer = _FakePeer(_sample_frame(), [obs], sample_id=11)
        gp, _ = _make_gate_processor(database=db, peer=peer, barrier_ready=True)

        session = {
            "id": "sess-1",
            "license_plate": "29A - 123.45",
            "face_image_path": "entry-faces/owner.jpg",
        }
        gp._find_active_session_cached = lambda plate: session  # type: ignore[method-assign]
        gp._scan_faces = lambda *args, **kwargs: ("FACE_MISMATCH", [obs.box], 0.91)  # type: ignore[method-assign]

        gp.process(_sample_frame())

        self.assertEqual(len(db.bucket.uploads), 1)
        alert_path = db.bucket.uploads[0][0]
        self.assertEqual(db.bucket.removals, [[alert_path]])
