"""Small, dependency-light decision helpers for ALPR and face verification."""

from __future__ import annotations

from collections import Counter, deque
from dataclasses import dataclass
import math
import re
from typing import Iterable


_PLATE_CLEAN_RE = re.compile(r"[^A-Z0-9]")
_DIGIT_CONFUSABLES = str.maketrans(
    {"O": "0", "D": "0", "Q": "0", "I": "1", "L": "1", "Z": "2", "S": "5", "G": "6", "B": "8"}
)
_LETTER_CONFUSABLES = str.maketrans({"0": "D", "1": "I", "2": "Z", "5": "S", "8": "B"})
_UNISSUED_PROVINCE_CODES = {13, 42, 44, 45, 46, 87, 91, 96}
_PLATE_RE = re.compile(
    r"^(?P<province>\d{2})[A-Z]{1,2}\d?\s?-\s?(?:\d{3}\.\d{2,3}|\d{4,6})$"
)


def normalize_plate(value: str) -> str:
    """Keep only uppercase ASCII letters and digits from an OCR result."""
    if not isinstance(value, str):
        return ""
    return _PLATE_CLEAN_RE.sub("", value.upper())


def correct_plate_confusables(value: str) -> str:
    """Correct OCR lookalikes only where the Vietnamese plate position expects a type."""
    chars = list(normalize_plate(value))
    if len(chars) < 3:
        return "".join(chars)

    # The first two characters are the numeric province code.
    for index in (0, 1):
        chars[index] = chars[index].translate(_DIGIT_CONFUSABLES)

    # The third character is the first letter of the series.
    chars[2] = chars[2].translate(_LETTER_CONFUSABLES)

    # A nine-character two-line plate can have a fourth series character
    # (for example 29B1-123.45 or 51LD-123.45). Preserve a letter there;
    # otherwise the remaining suffix is numeric and can be corrected safely.
    has_two_character_series = (
        len(chars) == 9
        and chars[2].isalpha()
        and chars[3].isalpha()
        and all(char.isdigit() for char in chars[4:])
    )
    suffix_start = 4 if has_two_character_series else 3
    for index in range(suffix_start, len(chars)):
        chars[index] = chars[index].translate(_DIGIT_CONFUSABLES)

    return "".join(chars)


def format_vn_plate(value: str) -> str:
    """Normalize supported Vietnamese plate shapes to a display form."""
    clean = correct_plate_confusables(value)
    if len(clean) == 7:  # old 4-digit suffix: 29A - 1234
        return f"{clean[:3]} - {clean[3:]}"
    if len(clean) == 8:  # 5-digit suffix: 89C - 220.46
        return f"{clean[:3]} - {clean[3:6]}.{clean[6:]}"
    if len(clean) == 9:
        # Current two-line motorcycle / special series: 29B1 - 123.45,
        # or 51LD - 123.45.
        if clean[2].isalpha() and (clean[3].isdigit() or clean[3].isalpha()):
            return f"{clean[:4]} - {clean[4:7]}.{clean[7:]}"
    return clean


def is_valid_plate_format(plate_text: str) -> bool:
    """Validate both province allocation and the supported plate layout."""
    if not isinstance(plate_text, str) or not plate_text.strip():
        return False
    formatted = plate_text.strip().upper()
    if "-" not in formatted:
        formatted = format_vn_plate(formatted)
    match = _PLATE_RE.fullmatch(formatted)
    if match is None:
        return False
    province_code = int(match.group("province"))
    return province_code >= 11 and province_code not in _UNISSUED_PROVINCE_CODES


def ocr_confidence_metrics(raw_text: str, char_probs: Iterable[float] | None) -> tuple[float, float] | None:
    """Return mean/min probability for text characters, rejecting missing or misaligned scores."""
    if char_probs is None:
        return None
    try:
        probabilities = [float(value) for value in char_probs]
    except (TypeError, ValueError):
        return None
    character_count = sum(character.isalnum() for character in raw_text)
    if not character_count or len(probabilities) < character_count:
        return None
    # FastPlateOCR returns a fixed-width confidence row while trimming trailing
    # pad characters from `plate`; the excess probabilities are pad slots.
    probabilities = probabilities[:character_count]
    if any(not math.isfinite(value) or value < 0.0 or value > 1.0 for value in probabilities):
        return None
    return sum(probabilities) / len(probabilities), min(probabilities)


def accept_ocr_plate(
    raw_text: str,
    char_probs: Iterable[float] | None,
    min_confidence: float,
    min_char_confidence: float,
) -> tuple[str, float] | None:
    """Return a formatted plate only when its shape and all requested OCR scores pass."""
    metrics = ocr_confidence_metrics(raw_text, char_probs)
    if metrics is None:
        return None
    confidence, weakest_character = metrics
    formatted = format_vn_plate(raw_text)
    if (
        confidence < min_confidence
        or weakest_character < min_char_confidence
        or not is_valid_plate_format(formatted)
    ):
        return None
    return formatted, confidence


@dataclass(frozen=True)
class PlateVote:
    text: str
    confidence: float


class PlateVoteLock:
    """Lock a plate only after a strict majority in a sliding frame window."""

    def __init__(
        self,
        threshold: int = 2,
        window_size: int = 5,
        fast_lock_confidence: float | None = 0.85,
    ) -> None:
        self.threshold = max(1, int(threshold))
        self.window_size = max(self.threshold, int(window_size))
        self.fast_lock_confidence = (
            float(fast_lock_confidence) if fast_lock_confidence is not None else None
        )
        self.votes: deque[PlateVote | None] = deque(maxlen=self.window_size)
        self.locked_plate = ""
        self.locked_confidence = 0.0
        self.vote_count = 0

    def observe(self, plate_text: str, confidence: float, valid: bool) -> str:
        if self.locked_plate:
            return self.locked_plate
        normalized = normalize_plate(plate_text)
        is_good = bool(valid and normalized and is_valid_plate_format(plate_text))
        self.votes.append(
            PlateVote(plate_text, float(confidence))
            if is_good
            else None
        )
        if (
            is_good
            and self.fast_lock_confidence is not None
            and float(confidence) >= self.fast_lock_confidence
        ):
            self.locked_plate = plate_text
            self.locked_confidence = float(confidence)
            self.vote_count = max(
                1,
                sum(
                    1
                    for vote in self.votes
                    if vote is not None and normalize_plate(vote.text) == normalized
                ),
            )
            return self.locked_plate

        present = [vote for vote in self.votes if vote is not None]
        if not present:
            self.vote_count = 0
            return ""

        counts = Counter(normalize_plate(vote.text) for vote in present)
        winner, count = counts.most_common(1)[0]
        self.vote_count = count
        if count < self.threshold or count <= len(present) / 2:
            return ""

        matching = [vote for vote in present if normalize_plate(vote.text) == winner]
        best_vote = max(matching, key=lambda vote: vote.confidence)
        self.locked_plate = best_vote.text
        self.locked_confidence = best_vote.confidence
        return self.locked_plate

    def clear(self) -> None:
        self.votes.clear()
        self.locked_plate = ""
        self.locked_confidence = 0.0
        self.vote_count = 0


@dataclass(frozen=True)
class FaceSample:
    sample_key: str
    matched: bool
    distance: float
    detector_score: float


class FaceVerificationWindow:
    """Aggregate unique, quality-approved face samples before deciding access."""

    def __init__(self, window_size: int = 2, required_matches: int = 1) -> None:
        self.window_size = max(1, int(window_size))
        self.required_matches = min(self.window_size, max(1, int(required_matches)))
        self.samples: deque[FaceSample] = deque(maxlen=self.window_size)
        self.identity = ""

    def observe(
        self,
        identity: str,
        sample_key: str,
        verdict: str,
        distance: float | None,
        detector_score: float,
    ) -> tuple[str, float | None, float | None]:
        if identity != self.identity:
            self.reset(identity)
        if verdict not in {"MATCH", "FACE_MISMATCH"} or distance is None:
            return "FACE_VERIFICATION_PENDING", None, None
        if any(sample.sample_key == sample_key for sample in self.samples):
            return self.current_result()
        self.samples.append(
            FaceSample(sample_key, verdict == "MATCH", float(distance), float(detector_score))
        )
        return self.current_result()

    def has_sample(self, identity: str, sample_key: str) -> bool:
        return self.identity == identity and any(
            sample.sample_key == sample_key for sample in self.samples
        )

    def current_result(self) -> tuple[str, float | None, float | None]:
        matches = [sample for sample in self.samples if sample.matched]
        mismatches = [sample for sample in self.samples if not sample.matched]
        if len(matches) >= self.required_matches:
            selected = matches
            result = "MATCH"
        elif len(mismatches) >= self.required_matches:
            selected = mismatches
            result = "FACE_MISMATCH"
        else:
            return "FACE_VERIFICATION_PENDING", None, None
        mean_distance = sum(sample.distance for sample in selected) / len(selected)
        mean_score = sum(sample.detector_score for sample in selected) / len(selected)
        return result, mean_distance, mean_score

    def reset(self, identity: str = "") -> None:
        self.identity = identity
        self.samples.clear()


class FacePresenceWindow:
    """Require multiple distinct high-quality face frames for entry check-in."""

    def __init__(self, window_size: int = 2, required_samples: int = 1) -> None:
        self.window_size = max(1, int(window_size))
        self.required_samples = min(self.window_size, max(1, int(required_samples)))
        self.samples: deque[tuple[str, float]] = deque(maxlen=self.window_size)
        self.identity = ""

    def observe(self, identity: str, sample_key: str, detector_score: float) -> tuple[bool, float]:
        if identity != self.identity:
            self.reset(identity)
        if not any(key == sample_key for key, _ in self.samples):
            self.samples.append((sample_key, float(detector_score)))
        scores = [score for _, score in self.samples]
        return len(scores) >= self.required_samples, sum(scores) / len(scores)

    def reset(self, identity: str = "") -> None:
        self.identity = identity
        self.samples.clear()
