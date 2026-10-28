from __future__ import annotations

"""Canonical raster normalization shared by production and evaluation."""

from io import BytesIO
from statistics import median
from typing import Sequence

import numpy as np
from PIL import Image

CANVAS_SIZE = (512, 512)
BASELINE_Y = 400
TARGET_MEDIAN_HEIGHT = 280


def detect_ink_mask(gray: np.ndarray, filename: str, threshold: int) -> np.ndarray:
    """Threshold dark ink and reject blank or solid-dark images."""
    mask = gray < threshold
    if not mask.any():
        raise ValueError(f"لا يوجد حبر داكن في الصورة {filename}")
    if np.count_nonzero(mask) / mask.size >= 0.98:
        raise ValueError(f"الصورة {filename} داكنة بالكامل تقريبًا؛ تأكد من ظهور الحبر على خلفية فاتحة")
    return mask


def normalize_glyph_images(
    uploads: Sequence[tuple[str, bytes]],
    threshold: int,
) -> dict[str, Image.Image]:
    """Normalize a batch using the same shared scale and baseline for all glyphs."""
    if not uploads:
        raise ValueError("At least one glyph image is required")
    if not 1 <= threshold <= 255:
        raise ValueError("Threshold must be between 1 and 255")
    names = [name for name, _ in uploads]
    if len(set(names)) != len(names):
        raise ValueError("Glyph image filenames must be unique")

    cropped: list[tuple[str, Image.Image]] = []
    heights: list[int] = []
    max_width = 0
    for filename, content in uploads:
        try:
            with Image.open(BytesIO(content)) as source:
                rgba = source.convert("RGBA")
        except Exception as error:
            raise ValueError(f"الصورة {filename} تالفة أو غير مدعومة") from error
        white = Image.new("RGBA", rgba.size, (255, 255, 255, 255))
        flattened = Image.alpha_composite(white, rgba)
        gray = np.asarray(flattened.convert("L"))
        ys, xs = np.where(detect_ink_mask(gray, filename, threshold))
        crop = flattened.convert("RGB").crop(
            (int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1)
        )
        cropped.append((filename, crop))
        heights.append(crop.height)
        max_width = max(max_width, crop.width)

    common_scale = min(TARGET_MEDIAN_HEIGHT / float(median(heights)), 420 / max_width)
    normalized: dict[str, Image.Image] = {}
    for filename, crop in cropped:
        width = max(1, round(crop.width * common_scale))
        height = max(1, round(crop.height * common_scale))
        resized = crop.resize((width, height), Image.Resampling.LANCZOS)
        cell = Image.new("RGB", CANVAS_SIZE, "white")
        cell.paste(resized, ((CANVAS_SIZE[0] - width) // 2, BASELINE_Y - height))
        normalized[filename] = cell
    return normalized
