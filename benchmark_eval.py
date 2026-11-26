from __future__ import annotations

import argparse
import json
import re
import sys
import time
from pathlib import Path
from typing import Any


IMAGE_EXTENSIONS = {".jpg", ".jpeg", ".png", ".bmp", ".webp", ".tif", ".tiff"}
PLATE_CHARACTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"


def normalize_text(value: str) -> str:
    return re.sub(r"[^A-Z0-9]", "", value.upper())


def edit_distance(reference: str, hypothesis: str) -> int:
    """Return Levenshtein distance using O(min(n, m)) memory."""
    if len(reference) < len(hypothesis):
        reference, hypothesis = hypothesis, reference
    previous = list(range(len(hypothesis) + 1))
    for row, ref_char in enumerate(reference, start=1):
        current = [row]
        for column, hyp_char in enumerate(hypothesis, start=1):
            current.append(
                min(
                    current[column - 1] + 1,
                    previous[column] + 1,
                    previous[column - 1] + (ref_char != hyp_char),
                )
            )
        previous = current
    return previous[-1]


def load_ground_truth(image_dir: Path, ground_truth_path: Path) -> list[tuple[Path, str]]:
    if not image_dir.is_dir():
        raise FileNotFoundError(f"Image directory does not exist: {image_dir}")
    if not ground_truth_path.is_file():
        raise FileNotFoundError(f"Ground-truth file does not exist: {ground_truth_path}")

    images = sorted(
        path for path in image_dir.iterdir()
        if path.is_file() and path.suffix.lower() in IMAGE_EXTENSIONS
    )
    if not images:
        raise ValueError(f"No supported images found in {image_dir}")

    lines = [
        line.strip()
        for line in ground_truth_path.read_text(encoding="utf-8-sig").splitlines()
        if line.strip() and not line.lstrip().startswith("#")
    ]
    if not lines:
        raise ValueError(f"No ground-truth labels found in {ground_truth_path}")

    has_filename = any("\t" in line or "," in line for line in lines)
    if has_filename:
        records: list[tuple[Path, str]] = []
        for line_number, line in enumerate(lines, start=1):
            if "\t" in line:
                filename, label = line.split("\t", maxsplit=1)
            elif "," in line:
                filename, label = line.split(",", maxsplit=1)
            else:
                raise ValueError(
                    f"{ground_truth_path}:{line_number}: expected filename<TAB>label."
                )
            image_path = image_dir / filename.strip()
            if not image_path.is_file():
                raise FileNotFoundError(
                    f"{ground_truth_path}:{line_number}: image not found: {image_path}"
                )
            if not normalize_text(label):
                raise ValueError(f"{ground_truth_path}:{line_number}: empty plate label.")
            records.append((image_path, label.strip()))
        return records

    if len(lines) != len(images):
        raise ValueError(
            "Label-only ground_truth.txt must have exactly one non-empty label per "
            f"sorted image ({len(lines)} labels for {len(images)} images). "
            "Alternatively use filename<TAB>label rows."
        )
    return list(zip(images, lines))


def preprocess_image(image_path: Path):
    import cv2

    image = cv2.imread(str(image_path))
    if image is None:
        raise ValueError(f"OpenCV could not read image: {image_path}")
    gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
    height, width = gray.shape[:2]
    if height < 80 or width < 200:
        scale = max(2.0, 160.0 / max(height, 1))
        gray = cv2.resize(
            gray, None, fx=scale, fy=scale, interpolation=cv2.INTER_CUBIC
        )
    return cv2.createCLAHE(clipLimit=3.0, tileGridSize=(8, 8)).apply(gray)


def initialize_ocr_engines(device: str, tesseract_cmd: str | None) -> dict[str, Any]:
    try:
        import easyocr
        import pytesseract
        import torch
        from PIL import Image
        from vietocr.tool.config import Cfg
        from vietocr.tool.predictor import Predictor
    except ImportError as error:
        raise RuntimeError(
            "OCR dependencies are missing. Install easyocr, pytesseract, "
            "vietocr, and Pillow; install the Tesseract executable separately."
        ) from error

    if device == "cuda" and not torch.cuda.is_available():
        raise RuntimeError("--device cuda was requested, but CUDA is unavailable.")
    if tesseract_cmd:
        pytesseract.pytesseract.tesseract_cmd = tesseract_cmd
    try:
        pytesseract.get_tesseract_version()
    except pytesseract.TesseractNotFoundError as error:
        raise RuntimeError(
            "Tesseract executable was not found. Install it or pass "
            "--tesseract-cmd with its executable path."
        ) from error

    vietocr_config = Cfg.load_config_from_name("vgg_transformer")
    vietocr_config["device"] = device
    vietocr = Predictor(vietocr_config)
    easyocr_reader = easyocr.Reader(["en"], gpu=(device == "cuda"))

    def run_tesseract(image):
        return pytesseract.image_to_string(
            image,
            config=(
                "--psm 7 --oem 3 "
                f"-c tessedit_char_whitelist={PLATE_CHARACTERS}"
            ),
        )

    def run_vietocr(image):
        return vietocr.predict(Image.fromarray(image).convert("RGB"))

    def run_easyocr(image):
        detections = easyocr_reader.readtext(image, detail=0, paragraph=False)
        return "".join(str(text) for text in detections)

    return {
        "Tesseract OCR": run_tesseract,
        "VietOCR (vgg_transformer)": run_vietocr,
        "EasyOCR": run_easyocr,
    }


def evaluate_ocr(
    records: list[tuple[Path, str]], engines: dict[str, Any]
) -> dict[str, Any]:
    report: dict[str, Any] = {}
    warmup_image = preprocess_image(records[0][0])
    for engine_name, recognize in engines.items():
        recognize(warmup_image)
        exact_matches = 0
        total_char_errors = 0
        total_reference_chars = 0
        elapsed_seconds = 0.0
        for image_path, raw_reference in records:
            started = time.perf_counter()
            processed = preprocess_image(image_path)
            prediction = recognize(processed)
            elapsed_seconds += time.perf_counter() - started

            reference = normalize_text(raw_reference)
            hypothesis = normalize_text(str(prediction or ""))
            distance = edit_distance(reference, hypothesis)
            exact_matches += reference == hypothesis
            total_char_errors += distance
            total_reference_chars += len(reference)

        sample_count = len(records)
        cer = total_char_errors / total_reference_chars if total_reference_chars else 0.0
        report[engine_name] = {
            "images": sample_count,
            "exact_match_accuracy_percent": 100.0 * exact_matches / sample_count,
            "character_accuracy_percent": 100.0 * (
                1.0 - total_char_errors / total_reference_chars
            ) if total_reference_chars else 0.0,
            "cer_percent": 100.0 * cer,
            "average_latency_ms_per_image": 1000.0 * elapsed_seconds / sample_count,
        }
    return report


def load_dataset_config(dataset_path: Path) -> dict[str, Any]:
    try:
        import yaml
    except ImportError as error:
        raise RuntimeError("PyYAML is required to inspect the dataset YAML.") from error
    if not dataset_path.is_file():
        raise FileNotFoundError(f"Dataset YAML does not exist: {dataset_path}")
    dataset_config = yaml.safe_load(dataset_path.read_text(encoding="utf-8"))
    if not isinstance(dataset_config, dict):
        raise ValueError(f"Invalid dataset YAML: {dataset_path}")
    return dataset_config


def resolve_yolo_split(
    dataset_config: dict[str, Any], requested_split: str
) -> str:
    if requested_split == "auto":
        selected = "test" if dataset_config.get("test") else "val"
        if selected == "val":
            print(
                "WARNING: dataset YAML has no 'test' split; evaluating on 'val'. "
                "This is validation, not an independent test result.",
                file=sys.stderr,
            )
        return selected
    if not dataset_config.get(requested_split):
        raise ValueError(
            f"Dataset YAML does not define the requested '{requested_split}' split."
        )
    return requested_split


def evaluate_yolo(
    model_names: list[str], dataset_path: Path, split: str, imgsz: int, device: str
) -> dict[str, Any]:
    try:
        from ultralytics import YOLO
    except ImportError as error:
        raise RuntimeError("Install ultralytics to benchmark YOLO models.") from error

    dataset_config = load_dataset_config(dataset_path)
    selected_split = resolve_yolo_split(dataset_config, split)
    dataset_names = dataset_config.get("names")
    dataset_class_count = (
        len(dataset_names)
        if isinstance(dataset_names, (list, dict))
        else int(dataset_config["nc"]) if "nc" in dataset_config else None
    )
    report: dict[str, Any] = {}
    for model_name in model_names:
        print(f"Evaluating {model_name} on split '{selected_split}'...")
        model = YOLO(model_name)
        model_class_count = len(model.names)
        if (
            dataset_class_count is not None
            and model_class_count != dataset_class_count
        ):
            raise ValueError(
                f"{model_name} has {model_class_count} classes, but "
                f"{dataset_path} defines {dataset_class_count}. Use a checkpoint "
                "fine-tuned for this dataset; evaluating generic COCO weights "
                "against plate labels would not be a valid benchmark."
            )
        metrics = model.val(
            data=str(dataset_path),
            split=selected_split,
            imgsz=imgsz,
            device=device,
            plots=False,
        )
        box_metrics = metrics.box
        report[model_name] = {
            "split": selected_split,
            "precision_percent": 100.0 * float(box_metrics.mp),
            "recall_percent": 100.0 * float(box_metrics.mr),
            "map50_percent": 100.0 * float(box_metrics.map50),
            "map50_95_percent": 100.0 * float(box_metrics.map),
        }
    return report


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Evaluate OCR engines and YOLO models on local plate data."
    )
    parser.add_argument("--mode", choices=("both", "ocr", "yolo"), default="both")
    parser.add_argument("--images-dir", type=Path, default=Path("cropped_plates"))
    parser.add_argument("--ground-truth", type=Path, default=Path("ground_truth.txt"))
    parser.add_argument("--dataset", type=Path, default=Path("plate_dataset.yaml"))
    parser.add_argument("--yolo-split", choices=("auto", "test", "val"), default="auto")
    parser.add_argument(
        "--yolo-models",
        nargs="+",
        default=["yolov8n.pt", "yolo11n.pt", "yolo26n.pt"],
        help="Weight files or Ultralytics model names, in evaluation order.",
    )
    parser.add_argument("--device", choices=("cpu", "cuda"), default="cpu")
    parser.add_argument("--imgsz", type=int, default=640)
    parser.add_argument("--tesseract-cmd", help="Path to tesseract.exe when not on PATH.")
    parser.add_argument("--output", type=Path, default=Path("benchmark_results.json"))
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    if args.imgsz <= 0:
        raise ValueError("--imgsz must be a positive integer.")

    report: dict[str, Any] = {
        "notice": (
            "OCR model initialization is excluded from latency. Per-image latency "
            "includes image loading, OpenCV preprocessing, and inference; one "
            "warm-up pass per OCR engine is excluded."
        )
    }
    if args.mode in ("both", "ocr"):
        records = load_ground_truth(args.images_dir, args.ground_truth)
        engines = initialize_ocr_engines(args.device, args.tesseract_cmd)
        report["ocr"] = evaluate_ocr(records, engines)
    if args.mode in ("both", "yolo"):
        report["yolo"] = evaluate_yolo(
            args.yolo_models, args.dataset, args.yolo_split, args.imgsz, args.device
        )

    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(
        json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    print(json.dumps(report, ensure_ascii=False, indent=2))
    print(f"Results saved to: {args.output.resolve()}")
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except (FileNotFoundError, ImportError, RuntimeError, ValueError) as error:
        print(f"Benchmark failed: {error}", file=sys.stderr)
        raise SystemExit(2) from error
