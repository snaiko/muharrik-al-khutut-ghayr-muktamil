from __future__ import annotations

"""Image-space evaluation for raster-to-outline contour simplification."""

from pathlib import Path
from tempfile import TemporaryDirectory
from typing import Iterable

import cv2
import numpy as np
from PIL import Image
from shapely.geometry.base import BaseGeometry
from fontTools.pens.basePen import BasePen

from .engine import BuildSettings, _glyph_from_geometry, _image_geometry, _iter_polygons
from .preprocessing import normalize_glyph_images


def _source_mask(image_path: Path, threshold: int) -> np.ndarray:
    with Image.open(image_path) as source:
        rgba = source.convert("RGBA")
    white = Image.new("RGBA", rgba.size, (255, 255, 255, 255))
    gray = np.asarray(Image.alpha_composite(white, rgba).convert("L"))
    return (gray < threshold).astype(np.uint8)


def _render_geometry_mask(
    geometry: BaseGeometry,
    image_size: tuple[int, int],
    settings: BuildSettings,
    source_x_offset: int = 0,
) -> np.ndarray:
    width, height = image_size
    scale = settings.units_per_em / height
    baseline_px = settings.baseline_ratio * height
    rendered = np.zeros((height, width), dtype=np.uint8)

    class FlattenQuadraticPen(BasePen):
        def __init__(self) -> None:
            super().__init__(None)
            self.contours: list[list[tuple[float, float]]] = []
            self.current: list[tuple[float, float]] = []

        def _moveTo(self, point: tuple[float, float]) -> None:
            self.current = [point]

        def _lineTo(self, point: tuple[float, float]) -> None:
            self.current.append(point)

        def _qCurveToOne(
            self,
            control: tuple[float, float],
            end: tuple[float, float],
        ) -> None:
            start = self.current[-1]
            for step in range(1, 13):
                t = step / 12
                inverse = 1 - t
                self.current.append(
                    (
                        inverse * inverse * start[0] + 2 * inverse * t * control[0] + t * t * end[0],
                        inverse * inverse * start[1] + 2 * inverse * t * control[1] + t * t * end[1],
                    )
                )

        def _closePath(self) -> None:
            if len(self.current) >= 3:
                self.contours.append(self.current)
            self.current = []

        def _endPath(self) -> None:
            if len(self.current) >= 3:
                self.contours.append(self.current)
            self.current = []

    pen = FlattenQuadraticPen()
    _glyph_from_geometry(geometry).draw(pen, None)
    pixel_contours: list[np.ndarray] = []
    for contour in pen.contours:
        pixels = np.asarray(
            [
                (
                    round(source_x_offset + (x - settings.side_bearing) / scale),
                    round(baseline_px - (y - settings.baseline_units) / scale),
                )
                for x, y in contour
            ],
            dtype=np.int32,
        )
        pixel_contours.append(pixels)
    if pixel_contours:
        cv2.fillPoly(rendered, pixel_contours, 1)
    return rendered


def _boundary(mask: np.ndarray) -> np.ndarray:
    binary = (mask > 0).astype(np.uint8)
    eroded = cv2.erode(binary, np.ones((3, 3), dtype=np.uint8))
    return (binary != eroded).astype(np.uint8)


def _mean_symmetric_chamfer(source: np.ndarray, rendered: np.ndarray) -> float:
    source_boundary = _boundary(source)
    rendered_boundary = _boundary(rendered)
    if not source_boundary.any() or not rendered_boundary.any():
        return float("inf")
    to_source = cv2.distanceTransform(1 - source_boundary, cv2.DIST_L2, 3)
    to_rendered = cv2.distanceTransform(1 - rendered_boundary, cv2.DIST_L2, 3)
    return float(
        (to_source[rendered_boundary > 0].mean() + to_rendered[source_boundary > 0].mean()) / 2
    )


def evaluate_glyph_image(
    image_path: Path,
    tolerances: Iterable[float],
    settings: BuildSettings = BuildSettings(),
    normalization_context: Iterable[Path] | None = None,
) -> list[dict[str, float | int]]:
    """Compare outlines against normalized input using the production batch scale."""
    tolerance_values = list(tolerances)
    if not tolerance_values or any(not np.isfinite(value) or value <= 0 for value in tolerance_values):
        raise ValueError("Provide one or more finite positive simplification tolerances")

    target_path = image_path.resolve()
    context_paths = [path.resolve() for path in (normalization_context or [target_path])]
    if target_path not in context_paths:
        context_paths.append(target_path)
    names = [path.name for path in context_paths]
    if len(set(names)) != len(names):
        raise ValueError("Normalization context must contain unique filenames")
    uploads = [(path.name, path.read_bytes()) for path in context_paths]
    normalized = normalize_glyph_images(uploads, settings.threshold)
    normalized_target = normalized.get(target_path.name)
    if normalized_target is None:
        raise ValueError("Target image was not included in the normalization context")

    with TemporaryDirectory(prefix="arabic-glyph-evaluation-") as temp_dir:
        normalized_path = Path(temp_dir) / target_path.name
        normalized_target.save(normalized_path, format="PNG")
        source = _source_mask(normalized_path, settings.threshold)
        source_x_offset = int(np.where(source)[1].min())
        results: list[dict[str, float | int]] = []
        for tolerance in tolerance_values:
            candidate_settings = BuildSettings(
                units_per_em=settings.units_per_em,
                ascent=settings.ascent,
                descent=settings.descent,
                baseline_ratio=settings.baseline_ratio,
                baseline_units=settings.baseline_units,
                threshold=settings.threshold,
                side_bearing=settings.side_bearing,
                joining_side_bearing=settings.joining_side_bearing,
                join_height=settings.join_height,
                connector_thickness=settings.connector_thickness,
                connector_angle=settings.connector_angle,
                left_connector_angle=settings.left_connector_angle,
                right_connector_angle=settings.right_connector_angle,
                contour_tolerance=tolerance,
            )
            geometry, _ = _image_geometry(
                normalized_path,
                candidate_settings,
                (source.shape[1], source.shape[0]),
            )
            rendered = _render_geometry_mask(
                geometry,
                (source.shape[1], source.shape[0]),
                candidate_settings,
                source_x_offset,
            )
            intersection = int(np.logical_and(source, rendered).sum())
            union = int(np.logical_or(source, rendered).sum())
            xor_pixels = int(np.logical_xor(source, rendered).sum())
            point_count = sum(
                len(ring.coords) - 1
                for polygon in _iter_polygons(geometry)
                for ring in (polygon.exterior, *polygon.interiors)
            )
            results.append(
                {
                    "tolerance": float(tolerance),
                    "iou": intersection / union if union else 1.0,
                    "xor_pixels": xor_pixels,
                    "xor_ratio": xor_pixels / source.size,
                    "mean_symmetric_chamfer_px": _mean_symmetric_chamfer(source, rendered),
                    "outline_points": point_count,
                }
            )
        return results
