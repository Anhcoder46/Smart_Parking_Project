"""Đo kiểm thực tế 3 nhóm công cụ AI cho bãi đỗ xe thông minh.

Nhóm 1 (face)  : face_recognition (dlib) | InsightFace (ArcFace) | OpenCV YuNet+SFace | DeepFace
Nhóm 2 (plate) : YOLO26 | YOLOv8 | YOLOv10 | YOLO11  (cùng quy trình huấn luyện nhanh + đo trên ảnh mẫu)
Nhóm 3 (ocr)   : EasyOCR | PaddleOCR | Tesseract | FastPlateOCR

Dữ liệu: ảnh mẫu trong datasets/license_plates (4 người x 2 ảnh, biển số 1 dòng).
Biển số 2 dòng, thiếu sáng, mờ, nghiêng được TỔNG HỢP từ chính ảnh mẫu (đã ghi rõ trong báo cáo).
Script KHÔNG sửa mã nguồn chạy chính; kết quả ghi ở docs/benchmark_results/.

Cách dùng:
    python benchmark/benchmark_tools.py all                 # chạy mọi công cụ khả dụng trong môi trường hiện tại
    python benchmark/benchmark_tools.py run face insightface
    python benchmark/benchmark_tools.py report              # tạo docs/benchmark_results/summary.md
"""

from __future__ import annotations

import argparse
import json
import os
import platform
import re
import statistics
import subprocess
import sys
import time
import traceback
import urllib.request
from pathlib import Path

import cv2
import numpy as np

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "datasets" / "license_plates"
OUT = ROOT / "docs" / "benchmark_results"
MODELS = ROOT / "benchmark" / "_models"
TESSERACT_CMD = os.getenv("TESSERACT_CMD", r"C:\Program Files\Tesseract-OCR\tesseract.exe")

PLATES = {1: "30E-253.86", 2: "43B-830.86", 3: "38A-718.42", 4: "59H-249.53"}
YOLO_EPOCHS = int(os.getenv("BENCH_YOLO_EPOCHS", "30"))
REPEATS = int(os.getenv("BENCH_REPEATS", "5"))

TOOLS = {
    "face": ["face_recognition", "yunet_sface", "insightface", "deepface"],
    "plate": ["yolo26", "yolov8", "yolov10", "yolo11", "yolo26_project_best"],
    "ocr": ["easyocr", "paddleocr", "tesseract", "fastplateocr"],
}


# --------------------------------------------------------------------------- tiện ích
def norm(text: str) -> str:
    return re.sub(r"[^A-Z0-9]", "", str(text).upper())


def edit_distance(a: str, b: str) -> int:
    prev = list(range(len(b) + 1))
    for i, ca in enumerate(a, 1):
        cur = [i]
        for j, cb in enumerate(b, 1):
            cur.append(min(cur[j - 1] + 1, prev[j] + 1, prev[j - 1] + (ca != cb)))
        prev = cur
    return prev[-1]


def load_samples() -> list[dict]:
    samples = []
    for split in ("train", "val"):
        for path in sorted((DATA / "images" / split).glob("xe_*.png")):
            num = int(path.stem.split("_")[1])
            ident = ((num - 1) % 100) + 1
            lbl = (DATA / "labels" / split / f"{path.stem}.txt").read_text().split()
            cx, cy, w, h = (float(v) for v in lbl[1:5])
            samples.append(dict(path=path, split=split, ident=ident,
                                plate=PLATES[ident], bbox=(cx, cy, w, h)))
    if not samples:
        raise RuntimeError(f"Không tìm thấy ảnh mẫu trong {DATA}")
    return samples


def read_img(path: Path) -> np.ndarray:
    img = cv2.imread(str(path))
    if img is None:
        raise ValueError(f"Không đọc được ảnh {path}")
    return img


def env_info() -> dict:
    import psutil
    info = dict(python=platform.python_version(), os=platform.platform(),
                cpu=platform.processor(), cpu_logical=psutil.cpu_count(),
                ram_gb=round(psutil.virtual_memory().total / 2**30, 1))
    try:
        import torch
        info["torch"] = torch.__version__
        info["torch_cuda"] = bool(torch.cuda.is_available())
    except Exception:
        info["torch"] = None
    return info


def download(url: str, dest: Path) -> Path:
    if dest.exists() and dest.stat().st_size > 1000:
        return dest
    dest.parent.mkdir(parents=True, exist_ok=True)
    print(f"[download] {url}")
    urllib.request.urlretrieve(url, dest)
    return dest


class Meter:
    """Đo thời gian, mức dùng CPU (nhân hiệu dụng) và RAM của tiến trình."""

    def __init__(self):
        import psutil
        self.proc = psutil.Process()

    def rss(self) -> float:
        return self.proc.memory_info().rss / 2**20

    def time_calls(self, fn, inputs, repeats=REPEATS) -> dict:
        fn(inputs[0])  # khởi động (không tính)
        times = []
        cpu0 = sum(self.proc.cpu_times()[:2])
        wall0 = time.perf_counter()
        peak = self.rss()
        for _ in range(repeats):
            for item in inputs:
                t = time.perf_counter()
                fn(item)
                times.append((time.perf_counter() - t) * 1000)
            peak = max(peak, self.rss())
        wall = time.perf_counter() - wall0
        cpu = sum(self.proc.cpu_times()[:2]) - cpu0
        med = statistics.median(times)
        return dict(ms_median=round(med, 1),
                    ms_p95=round(float(np.percentile(times, 95)), 1),
                    fps=round(1000 / med, 2) if med else None,
                    cpu_cores_used=round(cpu / wall, 2) if wall else None,
                    rss_peak_mb=round(peak, 0), n_calls=len(times))


# --------------------------------------------------------------------------- NHÓM 1: KHUÔN MẶT
class FaceAdapter:
    metric = "euclid"      # euclid | cosine
    threshold = 0.6        # ngưỡng KHỚP theo khoảng cách
    note = ""

    def embed(self, img):  # -> np.ndarray | None
        raise NotImplementedError


def face_recognition_adapter():
    import face_recognition

    class A(FaceAdapter):
        threshold = 0.65  # ngưỡng đang dùng trong dự án (mặc định thư viện: 0.6)
        note = "HOG, upsample=2, ngưỡng dự án 0.65"

        def embed(self, img):
            rgb = cv2.cvtColor(img, cv2.COLOR_BGR2RGB)
            locs = face_recognition.face_locations(rgb, number_of_times_to_upsample=2, model="hog")
            if not locs:
                return None
            loc = max(locs, key=lambda b: (b[2] - b[0]) * (b[1] - b[3]))
            return face_recognition.face_encodings(rgb, [loc])[0]
    return A()


def yunet_sface_adapter():
    base = "https://github.com/opencv/opencv_zoo/raw/main/models"
    yn = download(f"{base}/face_detection_yunet/face_detection_yunet_2023mar.onnx", MODELS / "yunet.onnx")
    sf = download(f"{base}/face_recognition_sface/face_recognition_sface_2021dec.onnx", MODELS / "sface.onnx")
    det = cv2.FaceDetectorYN.create(str(yn), "", (320, 320), 0.9, 0.3, 5000)
    rec = cv2.FaceRecognizerSF.create(str(sf), "")

    class A(FaceAdapter):
        metric = "cosine"
        threshold = 1 - 0.363  # SFace: cosine similarity >= 0.363 là cùng người (tài liệu OpenCV)
        note = "YuNet + SFace, ngưỡng cosine 0.363"

        def embed(self, img):
            h, w = img.shape[:2]
            det.setInputSize((w, h))
            _, faces = det.detect(img)
            if faces is None or len(faces) == 0:
                return None
            face = max(faces, key=lambda f: f[2] * f[3])
            return rec.feature(rec.alignCrop(img, face)).flatten()
    return A()


def insightface_adapter():
    from insightface.app import FaceAnalysis
    app = FaceAnalysis(name="buffalo_l", providers=["CPUExecutionProvider"])
    app.prepare(ctx_id=-1, det_size=(640, 640))

    class A(FaceAdapter):
        metric = "cosine"
        threshold = 1 - 0.35  # ngưỡng cosine thường dùng cho ArcFace (heuristic)
        note = "buffalo_l (SCRFD + ArcFace R50), CPU, ngưỡng cosine 0.35"

        def embed(self, img):
            faces = app.get(img)
            if not faces:
                return None
            f = max(faces, key=lambda x: (x.bbox[2] - x.bbox[0]) * (x.bbox[3] - x.bbox[1]))
            return np.asarray(f.normed_embedding)
    return A()


def deepface_adapter():
    from deepface import DeepFace
    try:
        from deepface.modules.verification import find_threshold
        thr = float(find_threshold("ArcFace", "cosine"))
    except Exception:
        thr = 0.68

    class A(FaceAdapter):
        metric = "cosine"
        threshold = thr
        note = f"DeepFace ArcFace + detector opencv(Haar), ngưỡng cosine {thr}"

        def embed(self, img):
            try:
                reps = DeepFace.represent(img_path=img, model_name="ArcFace",
                                          detector_backend="opencv", enforce_detection=True, align=True)
            except ValueError:
                return None
            rep = max(reps, key=lambda r: r["facial_area"]["w"] * r["facial_area"]["h"])
            return np.asarray(rep["embedding"], dtype=np.float32)
    return A()


FACE_BUILDERS = dict(face_recognition=face_recognition_adapter, yunet_sface=yunet_sface_adapter,
                     insightface=insightface_adapter, deepface=deepface_adapter)


def face_dist(a, b, metric):
    if metric == "euclid":
        return float(np.linalg.norm(a - b))
    return float(1 - np.dot(a, b) / (np.linalg.norm(a) * np.linalg.norm(b)))


def run_face(tool: str) -> dict:
    samples = load_samples()
    meter = Meter()
    imgs = [read_img(s["path"]) for s in samples]
    rss0 = meter.rss()
    t0 = time.perf_counter()
    adapter = FACE_BUILDERS[tool]()
    init_s = time.perf_counter() - t0
    ram_load = meter.rss() - rss0
    embs = [adapter.embed(im) for im in imgs]
    timing = meter.time_calls(adapter.embed, imgs)
    detected = sum(e is not None for e in embs)
    train = [i for i, s in enumerate(samples) if s["split"] == "train"]
    val = [i for i, s in enumerate(samples) if s["split"] == "val"]
    genuine, impostor, tp = [], [], 0
    fn = fp = tn = 0
    for i in train:
        for j in val:
            same = samples[i]["ident"] == samples[j]["ident"]
            if embs[i] is None or embs[j] is None:
                d = None
            else:
                d = face_dist(embs[i], embs[j], adapter.metric)
            match = d is not None and d <= adapter.threshold
            if same:
                genuine.append(d)
                tp += match
                fn += (not match)
            else:
                impostor.append(d)
                fp += match
                tn += (not match)
    rank1 = 0
    for j in val:
        if embs[j] is None:
            continue
        best = min((face_dist(embs[i], embs[j], adapter.metric), samples[i]["ident"])
                   for i in train if embs[i] is not None)
        rank1 += best[1] == samples[j]["ident"]
    g = [d for d in genuine if d is not None]
    im = [d for d in impostor if d is not None]
    total = tp + fn + fp + tn
    return dict(
        detected=f"{detected}/{len(samples)}", metric=adapter.metric, threshold=round(adapter.threshold, 3),
        note=adapter.note, genuine_pairs=len(genuine), impostor_pairs=len(impostor),
        accuracy_at_threshold=round((tp + tn) / total, 3), false_accept=int(fp), false_reject=int(fn),
        rank1_identification=f"{rank1}/{len(val)}",
        genuine_dist_max=round(max(g), 3) if g else None,
        impostor_dist_min=round(min(im), 3) if im else None,
        separable=bool(g and im and max(g) < min(im)),
        init_s=round(init_s, 2), ram_load_mb=round(ram_load, 0), **timing)


# --------------------------------------------------------------------------- NHÓM 2: KHOANH VÙNG BIỂN SỐ
YOLO_WEIGHTS = dict(yolo26="yolo26n.pt", yolov8="yolov8n.pt", yolov10="yolov10n.pt", yolo11="yolo11n.pt")


def write_yolo_yaml() -> Path:
    OUT.mkdir(parents=True, exist_ok=True)
    yaml = OUT / "plate_dataset_abs.yaml"
    yaml.write_text(f"path: {DATA.as_posix()}\ntrain: images/train\nval: images/val\n"
                    "nc: 1\nnames: ['license_plate']\n", encoding="utf-8")
    return yaml


def iou(a, b):
    ix = max(0, min(a[2], b[2]) - max(a[0], b[0]))
    iy = max(0, min(a[3], b[3]) - max(a[1], b[1]))
    inter = ix * iy
    union = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter
    return inter / union if union else 0.0


def run_plate(tool: str) -> dict:
    from ultralytics import YOLO
    samples = [s for s in load_samples() if s["split"] == "val"]
    imgs = [read_img(s["path"]) for s in samples]
    meter = Meter()
    yaml = write_yolo_yaml()
    MODELS.mkdir(parents=True, exist_ok=True)
    os.chdir(MODELS)
    rss0 = meter.rss()
    train_s = None
    if tool == "yolo26_project_best":
        weights = ROOT / "runs/detect/runs/train/yolo26_plate_recognition/weights/best.pt"
        model = YOLO(str(weights))
        arch = "yolo26n (đã train sẵn của dự án)"
    else:
        wpath = ROOT / "yolo26n.pt" if tool == "yolo26" else Path(YOLO_WEIGHTS[tool])
        model = YOLO(str(wpath))
        arch = YOLO_WEIGHTS[tool]
        info = model.info(verbose=False)
        t = time.perf_counter()
        model.train(data=str(yaml), epochs=YOLO_EPOCHS, imgsz=640, batch=4, device="cpu", workers=0,
                    project=str(OUT / "yolo_runs"), name=tool, exist_ok=True, plots=False,
                    amp=False, seed=0, deterministic=True, verbose=False, patience=YOLO_EPOCHS)
        train_s = time.perf_counter() - t
        model = YOLO(str(OUT / "yolo_runs" / tool / "weights" / "best.pt"))
    info = model.info(verbose=False)
    params, gflops = (info[1], info[3]) if info else (None, None)
    ram_load = meter.rss() - rss0
    metrics = model.val(data=str(yaml), split="val", imgsz=640, device="cpu", conf=0.001,
                        verbose=False, plots=False, workers=0)
    ious = []
    for s, im in zip(samples, imgs):
        h, w = im.shape[:2]
        cx, cy, bw, bh = s["bbox"]
        gt = ((cx - bw / 2) * w, (cy - bh / 2) * h, (cx + bw / 2) * w, (cy + bh / 2) * h)
        r = model.predict(im, conf=0.25, imgsz=640, device="cpu", verbose=False)[0]
        if len(r.boxes):
            best = max(r.boxes, key=lambda b: float(b.conf[0]))
            ious.append(iou(gt, [float(v) for v in best.xyxy[0]]))
        else:
            ious.append(0.0)
    timing = meter.time_calls(
        lambda im: model.predict(im, conf=0.25, imgsz=640, device="cpu", verbose=False), imgs)
    return dict(
        arch=arch, epochs=0 if tool == "yolo26_project_best" else YOLO_EPOCHS,
        params_m=round(params / 1e6, 2) if params else None,
        gflops=round(gflops, 1) if gflops else None,
        train_s=round(train_s, 1) if train_s else None,
        map50=round(float(metrics.box.map50), 3), map50_95=round(float(metrics.box.map), 3),
        precision=round(float(metrics.box.mp), 3), recall=round(float(metrics.box.mr), 3),
        mean_iou=round(float(np.mean(ious)), 3), hit_iou50=f"{sum(i >= 0.5 for i in ious)}/{len(ious)}",
        ram_load_mb=round(ram_load, 0), **timing)


# --------------------------------------------------------------------------- NHÓM 3: OCR
def group_rows(items):
    """items: (cx, cy, h, text). Gộp theo dòng (trên->dưới), trong dòng sắp trái->phải."""
    if not items:
        return ""
    items = sorted(items, key=lambda t: t[1])
    rows, cur = [], [items[0]]
    for it in items[1:]:
        mean_h = np.mean([c[2] for c in cur])
        if abs(it[1] - np.mean([c[1] for c in cur])) < 0.6 * mean_h:
            cur.append(it)
        else:
            rows.append(cur)
            cur = [it]
    rows.append(cur)
    return "".join(t[3] for row in rows for t in sorted(row, key=lambda t: t[0]))


def poly_item(poly, text):
    pts = np.asarray(poly, dtype=float).reshape(-1, 2)
    return (pts[:, 0].mean(), pts[:, 1].mean(), max(1.0, pts[:, 1].max() - pts[:, 1].min()), text)


def easyocr_engine():
    import easyocr
    reader = easyocr.Reader(["en"], gpu=False, verbose=False)

    def read(img):
        res = reader.readtext(img, allowlist="ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789.-")
        return group_rows([poly_item(b, t) for b, t, _ in res])
    return read


def paddleocr_engine():
    os.environ["FLAGS_use_mkldnn"] = "0"
    from paddleocr import PaddleOCR
    try:
        ocr = PaddleOCR(lang="en", use_doc_orientation_classify=False, use_doc_unwarping=False,
                        use_textline_orientation=False, enable_mkldnn=False)
    except TypeError:
        ocr = PaddleOCR(lang="en", use_angle_cls=False, show_log=False, enable_mkldnn=False)

    def read(img):
        if hasattr(ocr, "predict"):
            items = []
            for r in ocr.predict(img):
                polys = r.get("rec_polys") if r.get("rec_polys") is not None else r.get("dt_polys")
                for poly, text in zip(polys, r["rec_texts"]):
                    items.append(poly_item(poly, text))
            return group_rows(items)
        res = ocr.ocr(img, cls=False)
        items = [poly_item(line[0], line[1][0]) for line in (res[0] or [])]
        return group_rows(items)
    return read


def tesseract_engine():
    import pytesseract
    pytesseract.pytesseract.tesseract_cmd = TESSERACT_CMD
    pytesseract.get_tesseract_version()

    def read(img):
        gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
        gray = cv2.copyMakeBorder(gray, 12, 12, 12, 12, cv2.BORDER_CONSTANT, value=255)
        cfg = "--oem 3 --psm 6 -c tessedit_char_whitelist=ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"
        return pytesseract.image_to_string(gray, config=cfg).replace("\n", "")
    return read


def fastplateocr_engine():
    try:
        from fast_plate_ocr import LicensePlateRecognizer as Recognizer
    except ImportError:
        from fast_plate_ocr import ONNXPlateRecognizer as Recognizer
    last = None
    model = None
    for name in ("cct-s-v1-global-model", "global-plates-mobile-vit-v2-model", "cct-xs-v1-global-model"):
        try:
            model = Recognizer(name)
            break
        except Exception as error:  # tên model khác nhau giữa các phiên bản
            last = error
    if model is None:
        raise RuntimeError(f"Không nạp được model FastPlateOCR: {last}")

    def read(img):
        rgb = cv2.cvtColor(img, cv2.COLOR_BGR2RGB)
        out = model.run(rgb)
        out = out[0] if isinstance(out, (list, tuple)) else out
        if hasattr(out, "plate"):
            out = out.plate
        return str(out).replace("_", "")
    return read


OCR_BUILDERS = dict(easyocr=easyocr_engine, paddleocr=paddleocr_engine,
                    tesseract=tesseract_engine, fastplateocr=fastplateocr_engine)


def plate_crop(sample) -> np.ndarray:
    img = read_img(sample["path"])
    h, w = img.shape[:2]
    cx, cy, bw, bh = sample["bbox"]
    x1, x2 = int(max(0, (cx - bw / 2) * w)), int(min(w, (cx + bw / 2) * w))
    y1, y2 = int(max(0, (cy - bh / 2) * h)), int(min(h, (cy + bh / 2) * h))
    return img[y1:y2, x1:x2].copy()


def two_line_plate(plate: str) -> np.ndarray:
    """Biển 2 dòng TỔNG HỢP (dòng trên '30E', dòng dưới '253.86'), nền trắng, khung đen."""
    from PIL import Image, ImageDraw, ImageFont
    top, bottom = plate.split("-")[0], plate.split("-")[1]
    font_path = next((p for p in (r"C:\Windows\Fonts\arialbd.ttf", r"C:\Windows\Fonts\arial.ttf")
                      if Path(p).exists()), None)
    big = ImageFont.truetype(font_path, 92) if font_path else ImageFont.load_default()
    im = Image.new("RGB", (420, 300), "white")
    d = ImageDraw.Draw(im)
    d.rectangle([6, 6, 413, 293], outline="black", width=6)
    for text, y in ((top, 28), (bottom, 150)):
        wtxt = d.textlength(text, font=big)
        d.text(((420 - wtxt) / 2, y), text, fill="black", font=big)
    return cv2.cvtColor(np.array(im), cv2.COLOR_RGB2BGR)


def degrade(img: np.ndarray, kind: str) -> np.ndarray:
    rng = np.random.default_rng(0)
    if kind == "clean":
        return img
    if kind == "dark":  # thiếu sáng: giảm sáng 4 lần + nhiễu
        out = cv2.convertScaleAbs(img, alpha=0.25, beta=0).astype(np.int16)
        out += rng.normal(0, 6, img.shape).astype(np.int16)
        return np.clip(out, 0, 255).astype(np.uint8)
    if kind == "blur":  # mờ chuyển động/lấy nét kém
        return cv2.GaussianBlur(img, (0, 0), 2.5)
    if kind == "tilt":  # góc nghiêng: xoay 10 độ + biến dạng phối cảnh nhẹ
        h, w = img.shape[:2]
        src = np.float32([[0, 0], [w, 0], [w, h], [0, h]])
        dst = np.float32([[0.06 * w, 0.10 * h], [w, 0], [w, h], [0.06 * w, 0.90 * h]])
        out = cv2.warpPerspective(img, cv2.getPerspectiveTransform(src, dst), (w, h),
                                  borderValue=(255, 255, 255))
        m = cv2.getRotationMatrix2D((w / 2, h / 2), 10, 1.0)
        return cv2.warpAffine(out, m, (w, h), borderValue=(255, 255, 255))
    raise ValueError(kind)


def build_ocr_sets() -> dict[str, list[tuple[np.ndarray, str]]]:
    samples = load_samples()
    sets = {}
    for kind in ("clean", "dark", "blur", "tilt"):
        sets[f"1 dòng/{kind}"] = [(degrade(plate_crop(s), kind), norm(s["plate"])) for s in samples]
    for kind in ("clean", "dark", "tilt"):
        sets[f"2 dòng (tổng hợp)/{kind}"] = [
            (degrade(two_line_plate(p), kind), norm(p)) for p in PLATES.values()]
    return sets


def run_ocr(tool: str) -> dict:
    meter = Meter()
    rss0 = meter.rss()
    t0 = time.perf_counter()
    read = OCR_BUILDERS[tool]()
    init_s = time.perf_counter() - t0
    ram_load = meter.rss() - rss0
    sets = build_ocr_sets()
    per_set = {}
    all_inputs = []
    for name, items in sets.items():
        exact = errs = chars = 0
        examples = []
        for img, ref in items:
            hyp = norm(read(img))
            exact += hyp == ref
            errs += edit_distance(ref, hyp)
            chars += len(ref)
            if hyp != ref and len(examples) < 2:
                examples.append(f"{ref}->{hyp or '∅'}")
            all_inputs.append(img)
        per_set[name] = dict(exact=f"{exact}/{len(items)}", exact_rate=round(exact / len(items), 3),
                             cer=round(errs / chars, 3), errors=examples)
    sample_inputs = [items[0][0] for items in sets.values()] + [sets["1 dòng/clean"][1][0]]
    timing = meter.time_calls(read, sample_inputs)
    n_exact = sum(int(v["exact"].split("/")[0]) for v in per_set.values())
    n_all = sum(int(v["exact"].split("/")[1]) for v in per_set.values())
    return dict(per_set=per_set, overall_exact_rate=round(n_exact / n_all, 3),
                init_s=round(init_s, 2), ram_load_mb=round(ram_load, 0), **timing)


# --------------------------------------------------------------------------- điều phối & báo cáo
RUNNERS = dict(face=run_face, plate=run_plate, ocr=run_ocr)


def result_path(group, tool) -> Path:
    return OUT / f"{group}__{tool}.json"


def cmd_run(group: str, tool: str) -> int:
    OUT.mkdir(parents=True, exist_ok=True)
    payload = dict(group=group, tool=tool, env=env_info())
    try:
        payload["metrics"] = RUNNERS[group](tool)
        payload["status"] = "ok"
    except BaseException as error:  # noqa: BLE001 - ghi lại lý do thay vì làm hỏng cả đợt đo
        payload["status"] = "failed"
        payload["reason"] = f"{type(error).__name__}: {str(error)[:300]}"
        payload["trace"] = traceback.format_exc()[-1500:]
    path = result_path(group, tool)
    if payload["status"] != "ok" and path.exists() and json.loads(path.read_text("utf-8")).get("status") == "ok":
        print(f"[giữ kết quả cũ] {group}/{tool}: {payload.get('reason')}")
        return 1
    path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"[{payload['status']}] {group}/{tool}", payload.get("reason", ""))
    return 0 if payload["status"] == "ok" else 1


def cmd_all(groups) -> None:
    for group in groups:
        for tool in TOOLS[group]:
            subprocess.run([sys.executable, __file__, "run", group, tool], check=False)


def cmd_report() -> None:
    lines = ["# Kết quả đo thô (tự sinh bởi benchmark/benchmark_tools.py)\n"]
    for group in TOOLS:
        lines.append(f"\n## {group}\n")
        for tool in TOOLS[group]:
            p = result_path(group, tool)
            if not p.exists():
                lines.append(f"- **{tool}**: chưa chạy")
                continue
            r = json.loads(p.read_text("utf-8"))
            if r["status"] != "ok":
                lines.append(f"- **{tool}**: KHÔNG ĐO ĐƯỢC — {r.get('reason')}")
                continue
            lines.append(f"- **{tool}**: `{json.dumps(r['metrics'], ensure_ascii=False)}`")
    (OUT / "summary.md").write_text("\n".join(lines), encoding="utf-8")
    print(f"Đã ghi {OUT / 'summary.md'}")


def main() -> int:
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)
    r = sub.add_parser("run")
    r.add_argument("group", choices=TOOLS)
    r.add_argument("tool")
    a = sub.add_parser("all")
    a.add_argument("--groups", nargs="*", default=list(TOOLS), choices=list(TOOLS))
    sub.add_parser("report")
    args = ap.parse_args()
    if args.cmd == "run":
        return cmd_run(args.group, args.tool)
    if args.cmd == "all":
        cmd_all(args.groups)
    else:
        cmd_report()
    return 0


if __name__ == "__main__":
    sys.exit(main())
