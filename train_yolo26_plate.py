"""Fine-tune YOLO26 Nano to detect Vietnamese vehicle license plates."""

import hashlib
from pathlib import Path

from ultralytics import YOLO


PROJECT_ROOT = Path(__file__).resolve().parent
DATASET_CONFIG = PROJECT_ROOT / "plate_dataset.yaml"
DATASET_ROOT = PROJECT_ROOT / "datasets" / "license_plates"
IMAGE_EXTENSIONS = (".jpg", ".jpeg", ".png", ".bmp", ".webp")


def validate_dataset() -> None:
    errors: list[str] = []
    split_images: dict[str, list[Path]] = {}
    split_hashes: dict[str, set[str]] = {}
    for split in ("train", "val"):
        image_directory = DATASET_ROOT / "images" / split
        label_directory = DATASET_ROOT / "labels" / split
        if not image_directory.is_dir():
            errors.append(f"Missing image directory: {image_directory}")
            continue
        if not label_directory.is_dir():
            errors.append(f"Missing label directory: {label_directory}")
            continue

        images = sorted(
            path for path in image_directory.iterdir()
            if path.is_file() and path.suffix.lower() in IMAGE_EXTENSIONS
        )
        split_images[split] = images
        if not images:
            errors.append(f"No images found in {image_directory}")
            continue

        label_stems = {path.stem for path in label_directory.glob("*.txt")}
        image_stems = {path.stem for path in images}
        for missing_stem in sorted(image_stems - label_stems):
            errors.append(f"Missing label file for {split} image: {missing_stem}.txt")
        for extra_stem in sorted(label_stems - image_stems):
            errors.append(f"Label has no matching {split} image: {extra_stem}.txt")

        hashes: set[str] = set()
        for image_path in images:
            image_hash = hashlib.sha256(image_path.read_bytes()).hexdigest()
            hashes.add(image_hash)
            label_path = label_directory / f"{image_path.stem}.txt"
            if not label_path.is_file():
                continue

            lines = label_path.read_text(encoding="utf-8").splitlines()
            if not any(line.strip() for line in lines):
                errors.append(f"Empty label file (add a YOLO box for each plate): {label_path}")
                continue

            for line_number, line in enumerate(lines, start=1):
                if not line.strip():
                    continue
                fields = line.split()
                if len(fields) != 5:
                    errors.append(
                        f"{label_path.name}:{line_number} must contain "
                        "'class x_center y_center width height'."
                    )
                    continue
                try:
                    class_id = int(fields[0])
                    x_center, y_center, width, height = map(float, fields[1:])
                except ValueError:
                    errors.append(f"{label_path.name}:{line_number} contains non-numeric values.")
                    continue

                if class_id != 0:
                    errors.append(f"{label_path.name}:{line_number} must use class id 0.")
                if not (
                    0 <= x_center <= 1
                    and 0 <= y_center <= 1
                    and 0 < width <= 1
                    and 0 < height <= 1
                    and x_center - width / 2 >= 0
                    and x_center + width / 2 <= 1
                    and y_center - height / 2 >= 0
                    and y_center + height / 2 <= 1
                ):
                    errors.append(
                        f"{label_path.name}:{line_number} has invalid normalized box coordinates."
                    )
        split_hashes[split] = hashes

    if "train" in split_hashes and "val" in split_hashes:
        duplicate_count = len(split_hashes["train"] & split_hashes["val"])
        if duplicate_count:
            errors.append(
                f"{duplicate_count} image(s) are duplicated between train and val; "
                "use distinct images for a meaningful validation score."
            )

    if errors:
        details = "\n".join(f"  - {error}" for error in errors)
        raise ValueError(f"Dataset validation failed:\n{details}")


def main() -> None:
    validate_dataset()
    model = YOLO("yolo26n.pt")
    model.train(
        data=str(DATASET_CONFIG),
        epochs=100,
        patience=15,
        imgsz=640,
        batch=16,
        optimizer="auto",
        project="runs/train",
        name="yolo26_plate_recognition",
    )
    model.val(data=str(DATASET_CONFIG), imgsz=640)
    model.export(format="onnx")


if __name__ == "__main__":
    main()
