from __future__ import annotations

"""Deterministic Arabic image/vector to OpenType font engine.

The engine deliberately separates four concerns:

* raster/vector normalization and winding correction;
* contextual glyph construction;
* FontTools table assembly;
* HarfBuzz shaping inspection.

It is not an AI model. Missing glyphs are rejected by default so a partial
prototype cannot be mistaken for a complete Arabic font.
"""

from dataclasses import dataclass, replace
from io import BytesIO
from pathlib import Path
import re
from typing import Iterable, Mapping, Sequence

import cv2
import numpy as np
from fontTools.feaLib.builder import addOpenTypeFeaturesFromString
from fontTools.fontBuilder import FontBuilder
from fontTools.pens.ttGlyphPen import TTGlyphPen
from PIL import Image
from shapely import unary_union
from shapely.affinity import scale, translate
from shapely.geometry import GeometryCollection, LineString, MultiPolygon, Polygon
from shapely.geometry.base import BaseGeometry
from shapely.geometry.polygon import orient

from .preprocessing import detect_ink_mask

# The inventory includes the 28 basic letters, hamza, taa marbuta and alif
# maksura. Common hamza-on-carrier letters are composed from these glyphs.
ARABIC_LETTERS: tuple[int, ...] = (
    0x0621, 0x0627, 0x0628, 0x0629, 0x062A, 0x062B, 0x062C, 0x062D, 0x062E,
    0x062F, 0x0630, 0x0631, 0x0632, 0x0633, 0x0634, 0x0635, 0x0636,
    0x0637, 0x0638, 0x0639, 0x063A, 0x0641, 0x0642, 0x0643, 0x0644,
    0x0645, 0x0646, 0x0647, 0x0648, 0x0649, 0x064A,
)
# These letters do not connect to a following letter in Arabic joining logic.
RIGHT_JOINING = {
    0x0621, 0x0622, 0x0623, 0x0625, 0x0624, 0x0627, 0x0629,
    0x062F, 0x0630, 0x0631, 0x0632, 0x0648, 0x0649,
}
FORMS = ("isol", "init", "medi", "fina")
IMAGE_EXTENSIONS = {".png", ".jpg", ".jpeg", ".tif", ".tiff", ".bmp", ".webp", ".gif"}
COMPOSED_LETTERS = {
    0x0622: (0x0627, "madda"),
    0x0623: (0x0627, "hamza_above"),
    0x0625: (0x0627, "hamza_below"),
    0x0624: (0x0648, "hamza_above"),
    0x0626: (0x064A, "hamza_above"),
}
DOT_FAMILIES = (
    (0x0628, 1, "below", {}, {0x062A: 2, 0x062B: 3}),
    (0x062C, 1, "below", {0x062D}, {0x062E: 1}),
    (0x0630, 1, "above", {0x062F}, {}),
    (0x0632, 1, "above", {0x0631}, {}),
    (0x0634, 3, "above", {0x0633}, {}),
    (0x0636, 1, "above", {0x0635}, {}),
    (0x0638, 1, "above", {0x0637}, {}),
    (0x063A, 1, "above", {0x0639}, {}),
)
AUTO_DERIVED_LETTERS = frozenset(
    codepoint
    for _, _, _, stripped, dotted in DOT_FAMILIES
    for codepoint in (*stripped, *dotted)
)
REQUIRED_IMAGE_LETTERS = frozenset(set(ARABIC_LETTERS) - AUTO_DERIVED_LETTERS)

# Generated combining marks. Their geometry is intentionally small and
# deterministic; the user does not need to upload a separate image for each.
MARK_DEFINITIONS: dict[int, tuple[str, str]] = {
    0x064E: ("fatha", "top"),
    0x064F: ("damma", "top"),
    0x0650: ("kasra", "bottom"),
    0x0651: ("shadda", "top"),
    0x0652: ("sukun", "top"),
    0x064B: ("fathatan", "top"),
    0x064C: ("dammatan", "top"),
    0x064D: ("kasratan", "bottom"),
    0x0653: ("madda", "top"),
}
MARK_CLASSES = {"top": "TOP_MARKS", "bottom": "BOTTOM_MARKS"}
LIGATURE_CODEPOINTS = {
    "lamalef": 0xFEFB,
    "lamalefhamzaabove": 0xFEF7,
    "lamalefhamzabelow": 0xFEF9,
    "lamalefmadda": 0xFEF5,
}


def _is_mark_glyph(glyph: str) -> bool:
    """Return whether a glyph name refers to one of the generated marks."""
    if not glyph.startswith("uni"):
        return False
    try:
        return int(glyph[3:].split(".", 1)[0], 16) in MARK_DEFINITIONS
    except ValueError:
        return False

Geometry = Polygon | MultiPolygon | GeometryCollection
Point = tuple[float, float]
Contour = Sequence[Point]


@dataclass(frozen=True)
class BuildSettings:
    """Validated geometry and font metrics used for every glyph."""

    units_per_em: int = 1000
    ascent: int = 850
    descent: int = -250
    baseline_ratio: float = 0.78
    baseline_units: int = 200
    threshold: int = 160
    side_bearing: int = 70
    joining_side_bearing: int = 24
    join_height: int = 65
    connector_thickness: int = 58
    connector_angle: float = 0.0
    left_connector_angle: float | None = None
    right_connector_angle: float | None = None
    contour_tolerance: float = 1.25

    def __post_init__(self) -> None:
        if self.units_per_em < 256:
            raise ValueError("units_per_em must be at least 256")
        if self.ascent <= 0 or self.descent >= 0 or self.ascent - self.descent > 32767:
            raise ValueError("invalid font vertical metrics")
        if not 0 < self.baseline_ratio < 1:
            raise ValueError("baseline_ratio must be between 0 and 1")
        if not 0 < self.threshold < 256:
            raise ValueError("threshold must be between 1 and 255")
        if self.side_bearing < 0 or self.joining_side_bearing < 0 or self.connector_thickness <= 0:
            raise ValueError("side bearings must be non-negative and connector_thickness must be positive")
        if self.contour_tolerance < 0:
            raise ValueError("contour_tolerance must be non-negative")


def _glyph_name(codepoint: int) -> str:
    """Return a stable glyph name for a Unicode codepoint."""
    return f"uni{codepoint:04X}"


def _iter_polygons(geometry: BaseGeometry) -> list[Polygon]:
    """Flatten Shapely output into non-empty polygons."""
    if geometry.is_empty:
        return []
    if isinstance(geometry, Polygon):
        return [geometry]
    if isinstance(geometry, (MultiPolygon, GeometryCollection)):
        polygons: list[Polygon] = []
        for child in geometry.geoms:
            polygons.extend(_iter_polygons(child))
        return polygons
    return []


def normalize_geometry(geometry: BaseGeometry, *, translate_to_bearing: int | None = None) -> Geometry:
    """Repair, union and orient outline geometry for a TrueType glyph.

    Shapely's ``buffer(0)`` repairs common self-intersections. A union removes
    overlapping ink. Every outer ring is emitted clockwise and every hole is
    counter-clockwise in font coordinates, which prevents inverted/fill-hole
    glyphs in FontTools rasterizers.
    """
    if geometry.is_empty:
        raise ValueError("outline geometry is empty")
    repaired = geometry.buffer(0) if not geometry.is_valid else geometry
    repaired = unary_union(repaired)
    if repaired.is_empty:
        raise ValueError("outline geometry collapsed during normalization")
    if translate_to_bearing is not None:
        min_x = repaired.bounds[0]
        repaired = translate(repaired, xoff=translate_to_bearing - min_x, yoff=0)
    polygons = [orient(poly, sign=-1.0) for poly in _iter_polygons(repaired) if poly.area > 0.01]
    if not polygons:
        raise ValueError("outline contains no usable polygon")
    result: BaseGeometry = unary_union(polygons)
    return result  # type: ignore[return-value]


def _image_geometry(
    image_path: Path,
    settings: BuildSettings,
    cell_size: tuple[int, int],
    *,
    side_bearings: tuple[int, int] | None = None,
) -> tuple[Geometry, int]:
    """Trace one raster image into repaired, baseline-aligned geometry."""
    with Image.open(image_path) as source:
        rgba = source.convert("RGBA")
    if rgba.size != cell_size:
        raise ValueError(f"{image_path.name}: expected {cell_size[0]}x{cell_size[1]}, got {rgba.width}x{rgba.height}")

    white = Image.new("RGBA", rgba.size, (255, 255, 255, 255))
    gray = np.asarray(Image.alpha_composite(white, rgba).convert("L"))
    mask = (detect_ink_mask(gray, image_path.name, settings.threshold) * 255).astype(np.uint8)
    contours, hierarchy = cv2.findContours(mask, cv2.RETR_TREE, cv2.CHAIN_APPROX_SIMPLE)
    if hierarchy is None or not contours:
        raise ValueError(f"{image_path.name}: no dark glyph pixels found")

    hierarchy = hierarchy[0]
    scale = settings.units_per_em / cell_size[1]
    baseline_px = settings.baseline_ratio * cell_size[1]
    old_to_new: dict[int, int] = {}
    rings: list[list[Point]] = []
    old_parents: list[int] = []
    for index, contour in enumerate(contours):
        if cv2.contourArea(contour) < 2:
            continue
        simplified = cv2.approxPolyDP(contour, max(0.5, settings.contour_tolerance / scale), True).reshape(-1, 2)
        if len(simplified) < 3:
            continue
        old_to_new[index] = len(rings)
        rings.append([(float(x) * scale, settings.baseline_units + (baseline_px - float(y)) * scale) for x, y in simplified])
        old_parents.append(int(hierarchy[index][3]))
    if not rings:
        raise ValueError(f"{image_path.name}: contours collapsed during simplification")

    ring_parents = [old_to_new.get(parent, -1) for parent in old_parents]
    depths: list[int] = []
    for index, parent in enumerate(ring_parents):
        depth = 0
        seen = {index}
        while parent >= 0 and parent not in seen:
            depth += 1
            seen.add(parent)
            parent = ring_parents[parent]
        depths.append(depth)

    polygons: list[Polygon] = []
    for index, ring in enumerate(rings):
        if depths[index] % 2:
            continue
        holes = [rings[child] for child, parent in enumerate(ring_parents) if parent == index and depths[child] % 2]
        polygon = Polygon(ring, holes)
        if not polygon.is_valid:
            polygon = polygon.buffer(0)
        polygons.extend(_iter_polygons(polygon))
    geometry = normalize_geometry(unary_union(polygons))
    min_x, _, max_x, _ = geometry.bounds
    left_bearing, right_bearing = side_bearings or (
        settings.side_bearing,
        settings.side_bearing,
    )
    if left_bearing < 0 or right_bearing < 0:
        raise ValueError("glyph side bearings must be non-negative")
    geometry = normalize_geometry(geometry, translate_to_bearing=left_bearing)
    advance = int(round(max_x - min_x + left_bearing + right_bearing))
    return geometry, max(advance, settings.side_bearing * 2)


def geometry_from_contours(contours: Sequence[Contour], settings: BuildSettings) -> tuple[Geometry, int]:
    """Convert vector contours into normalized geometry and an advance width.

    Contours are accepted as point sequences in font units. The first contour
    is treated as an outer contour and subsequent contours are unioned; callers
    that need counters should pass valid Shapely polygons through the vector
    API's ``holes`` field or use raster input.
    """
    polygons = [Polygon([(float(x), float(y)) for x, y in contour]) for contour in contours if len(contour) >= 3]
    if not polygons:
        raise ValueError("vector glyph has no contour with at least three points")
    geometry = normalize_geometry(unary_union(polygons), translate_to_bearing=settings.side_bearing)
    min_x, _, max_x, _ = geometry.bounds
    return geometry, max(int(round(max_x - min_x + 2 * settings.side_bearing)), settings.side_bearing * 2)


def _line_segments(geometry: BaseGeometry) -> list[tuple[float, float]]:
    if geometry.is_empty:
        return []
    if geometry.geom_type == "LineString":
        coords = list(geometry.coords)
        return [(min(point[1] for point in coords), max(point[1] for point in coords))]
    segments: list[tuple[float, float]] = []
    for child in getattr(geometry, "geoms", ()):
        segments.extend(_line_segments(child))
    return segments


def _cross_section(geometry: BaseGeometry, x: float, target_y: float) -> tuple[float, float] | None:
    _, min_y, _, max_y = geometry.bounds
    segments = _line_segments(geometry.intersection(LineString([(x, min_y - 1), (x, max_y + 1)])))
    if not segments:
        return None
    return min(segments, key=lambda s: 0 if s[0] <= target_y <= s[1] else min(abs(target_y - s[0]), abs(target_y - s[1])))


def _bezier_ribbon(start: Point, end: Point, direction: int, start_width: float, end_width: float, angle_degrees: float) -> Polygon:
    """Create a smooth cubic connector ribbon between a glyph and its join."""
    x0, y0 = start
    x3, y3 = end
    length = abs(x3 - x0)
    control = max(1.0, length * 0.38)
    slope = float(np.tan(np.deg2rad(np.clip(angle_degrees, -35, 35))))
    p0, p3 = np.array([x0, y0]), np.array([x3, y3])
    p1 = np.array([x0 + direction * control, y0 + direction * control * slope])
    p2 = np.array([x3 - direction * control, y3 - direction * control * slope])
    centerline: list[np.ndarray] = []
    count = 24
    for step in range(count + 1):
        t, u = step / count, 1 - step / count
        centerline.append(u**3 * p0 + 3 * u**2 * t * p1 + 3 * u * t**2 * p2 + t**3 * p3)
    left: list[np.ndarray] = []
    right: list[np.ndarray] = []
    for index, point in enumerate(centerline):
        tangent = centerline[min(count, index + 1)] - centerline[max(0, index - 1)]
        normal = np.array([-tangent[1], tangent[0]]) / (float(np.linalg.norm(tangent)) or 1.0)
        ratio = index / count
        width = (start_width * (1 - ratio) + end_width * ratio) / 2
        left.append(point + normal * width)
        right.append(point - normal * width)
    return Polygon([tuple(point) for point in left + right[::-1]])


def _add_connector(geometry: Geometry, side: str, advance: int, settings: BuildSettings) -> Geometry:
    """Add a repaired curved connector on the left or right side."""
    min_x, _, max_x, _ = geometry.bounds
    join_y = settings.baseline_units + settings.join_height
    target_x = min_x if side == "left" else max_x
    direction = -1 if side == "left" else 1
    inset = max(2.0, (max_x - min_x) * 0.015)
    sample_x = target_x + inset if side == "left" else target_x - inset
    section = _cross_section(geometry, sample_x, join_y)
    if section is None:
        return geometry
    center_y = (section[0] + section[1]) / 2
    local_thickness = min(max(settings.connector_thickness, section[1] - section[0]), settings.units_per_em * 0.18)
    overlap = max(3.0, settings.connector_thickness * 0.14)
    start_x = target_x - direction * overlap
    end_x = 0 if side == "left" else advance
    angle = settings.left_connector_angle if side == "left" else settings.right_connector_angle
    ribbon = _bezier_ribbon((start_x, center_y), (end_x, join_y), direction, local_thickness, settings.connector_thickness, settings.connector_angle if angle is None else angle)
    # Repair the ribbon before union: a narrow cubic ribbon can self-cross at
    # steep angles, which otherwise raises a GEOS TopologyException.
    repaired_ribbon = ribbon.buffer(0) if not ribbon.is_valid else ribbon
    try:
        return normalize_geometry(unary_union([normalize_geometry(geometry), repaired_ribbon]))
    except Exception:
        # A connector is an enhancement, never a reason to discard a valid
        # source glyph. The base outline remains usable and keeps the build
        # deterministic for difficult handwritten contours.
        return normalize_geometry(geometry)


def _mark_shapes(settings: BuildSettings) -> dict[int, tuple[Geometry, str]]:
    """Create compact combining-mark outlines and their attachment classes."""
    s = max(18.0, settings.units_per_em / 22)
    shapes: dict[int, tuple[Geometry, str]] = {}

    def diamond(y: float, width: float = 1.0) -> Polygon:
        return Polygon([(-s * width, y), (0, y + s * 0.45), (s * width, y), (0, y - s * 0.45)])

    for codepoint, (name, side) in MARK_DEFINITIONS.items():
        if name == "fatha":
            geometry = diamond(s * 0.55, 1.0)
        elif name == "damma":
            geometry = Polygon([(-s, s * 0.65), (0, s * 1.2), (s, s * 0.65), (s * 0.45, s * 0.2), (-s * 0.45, s * 0.2)])
        elif name == "kasra":
            geometry = diamond(-s * 0.55, 1.0)
        elif name == "shadda":
            geometry = Polygon([(-s, s * 0.75), (-s * 0.25, s * 1.35), (0, s * 0.8), (s * 0.25, s * 1.35), (s, s * 0.75), (s * 0.35, s * 0.25), (-s * 0.35, s * 0.25)])
        elif name in {"fathatan", "dammatan"}:
            geometry = unary_union([diamond(s * 0.55, 0.7), translate(diamond(s * 0.55, 0.7), xoff=s * 1.35)])
        elif name == "kasratan":
            geometry = unary_union([diamond(-s * 0.55, 0.7), translate(diamond(-s * 0.55, 0.7), xoff=s * 1.35)])
        elif name == "madda":
            geometry = Polygon([(-s * 1.4, s * 0.55), (-s * 0.8, s * 0.95), (s * 0.8, s * 0.95), (s * 1.4, s * 0.55), (s * 0.8, s * 0.2), (-s * 0.8, s * 0.2)])
        else:  # sukun
            geometry = Polygon([(-s, 0), (-s * 0.45, s * 0.65), (s * 0.45, s * 0.65), (s, 0), (s * 0.45, -s * 0.65), (-s * 0.45, -s * 0.65)])
        shapes[codepoint] = (normalize_geometry(geometry), side)
    return shapes


def _base_anchors(geometry: BaseGeometry) -> dict[str, tuple[int, int]]:
    """Derive mark anchors from the normalized glyph bounds."""
    min_x, min_y, max_x, max_y = geometry.bounds
    center_x = int(round((min_x + max_x) / 2))
    return {
        "top": (center_x, int(round(max_y + 24))),
        "bottom": (center_x, int(round(min_y - 24))),
        "right": (int(round(max_x)), int(round((min_y + max_y) / 2))),
    }


def _calibrate_style(source_shapes: Mapping[int, tuple[Geometry, int]], settings: BuildSettings) -> BuildSettings:
    """Infer connector height and stroke width from the uploaded glyphs.

    A fixed connector is visibly wrong when a user supplies a monoline,
    brush, or broad-nib style. This robust calibration samples vertical ink
    sections around the lower third of each glyph, rejects outliers, and only
    changes the connector parameters. The original outlines remain untouched.
    """
    widths: list[float] = []
    join_heights: list[float] = []
    for geometry, _advance in source_shapes.values():
        min_x, min_y, max_x, max_y = geometry.bounds
        height = max_y - min_y
        if height <= 1:
            continue
        for fraction in (0.25, 0.50, 0.75):
            x = min_x + (max_x - min_x) * fraction
            section = _cross_section(geometry, x, min_y + height * 0.30)
            if section is not None:
                thickness = section[1] - section[0]
                if 8 <= thickness <= settings.units_per_em * 0.30:
                    widths.append(thickness)
        join_heights.append(height * 0.30)
    if not widths:
        return settings
    stroke = float(np.median(widths)) * 0.18
    connector = int(np.clip(stroke, 24, settings.units_per_em * 0.14))
    join = int(np.clip(float(np.median(join_heights)) * 0.12, 35, 110))
    return replace(settings, connector_thickness=connector, join_height=join)


def _lam_alef_shapes(source_shapes: Mapping[int, tuple[Geometry, int]], settings: BuildSettings) -> dict[str, tuple[Geometry, int]]:
    """Create conservative lam-alef ligature outlines when lam and alef exist."""
    if 0x0644 not in source_shapes or 0x0627 not in source_shapes:
        return {}
    lam, lam_advance = source_shapes[0x0644]
    carriers = {
        "lamalef": 0x0627,
        "lamalefhamzaabove": 0x0623,
        "lamalefhamzabelow": 0x0625,
        "lamalefmadda": 0x0622,
    }
    result: dict[str, tuple[Geometry, int]] = {}
    for name, codepoint in carriers.items():
        if codepoint not in source_shapes:
            continue
        alef, alef_advance = source_shapes[codepoint]
        placed_alef = translate(alef, xoff=max(0, lam_advance - settings.side_bearing * 2))
        geometry = normalize_geometry(unary_union([lam, placed_alef]), translate_to_bearing=settings.side_bearing)
        advance = max(
            lam_advance + alef_advance - settings.side_bearing,
            int(round(geometry.bounds[2] - geometry.bounds[0] + 2 * settings.side_bearing)),
        )
        geometry = _add_connector(geometry, "right", advance, settings)
        result[name] = (geometry, advance)
    return result


def _compose_carrier_letters(
    source_shapes: Mapping[int, tuple[Geometry, int]],
    settings: BuildSettings,
) -> dict[int, tuple[Geometry, int]]:
    """Compose common hamza-on-carrier letters from uploaded base glyphs."""
    result = dict(source_shapes)
    if 0x0621 not in source_shapes:
        return result

    hamza = source_shapes[0x0621][0]
    marks = _mark_shapes(settings)

    for codepoint, (carrier_codepoint, component) in COMPOSED_LETTERS.items():
        carrier = source_shapes.get(carrier_codepoint)
        if carrier is None:
            continue
        base, advance = carrier
        if component == "hamza_above":
            mark = hamza
        elif component == "hamza_below":
            mark = hamza
        else:
            mark = marks[0x0653][0]

        min_x, min_y, max_x, max_y = base.bounds
        mark_min_x, mark_min_y, mark_max_x, mark_max_y = mark.bounds
        base_width = max_x - min_x
        base_height = max_y - min_y
        mark_width = max(mark_max_x - mark_min_x, 1.0)
        mark_height = max(mark_max_y - mark_min_y, 1.0)
        target_width = min(max(base_width * 0.70, settings.units_per_em * 0.08), settings.units_per_em * 0.24)
        target_height_ratio = 0.14 if component == "madda" else 0.28
        target_height = min(
            max(base_height * target_height_ratio, settings.units_per_em * 0.04),
            settings.units_per_em * (0.10 if component == "madda" else 0.18),
        )
        scale_factor = min(target_width / mark_width, target_height / mark_height)
        component_shape = scale(mark, xfact=scale_factor, yfact=scale_factor, origin="center")
        component_min_x, component_min_y, component_max_x, component_max_y = component_shape.bounds
        x_offset = (min_x + max_x - component_min_x - component_max_x) / 2
        gap = max(8.0, settings.units_per_em * 0.012)
        if component == "hamza_below":
            y_offset = min_y - gap - component_max_y
        else:
            y_offset = max_y + gap - component_min_y
        placed_component = translate(component_shape, xoff=x_offset, yoff=y_offset)
        geometry = normalize_geometry(unary_union([base, placed_component]))
        result[codepoint] = (geometry, advance)
    return result


def _split_body_and_dots(
    geometry: BaseGeometry,
    expected_dots: int,
    dot_side: str,
    codepoint: int,
) -> tuple[Geometry, list[Geometry]]:
    """Separate clearly detached dot contours; reject ambiguous artwork."""
    components = _iter_polygons(geometry)
    if len(components) <= expected_dots:
        raise ValueError(
            f"تعذر اشتقاق U+{codepoint:04X}: يجب أن تكون نقاط الحرف منفصلة بوضوح عن جسمه"
        )
    smallest = sorted(components, key=lambda component: component.area)[:expected_dots]
    dot_ids = {id(component) for component in smallest}
    body_parts = [component for component in components if id(component) not in dot_ids]
    body = normalize_geometry(unary_union(body_parts))
    if any(dot.area >= body.area * 0.22 for dot in smallest):
        raise ValueError(
            f"تعذر اشتقاق U+{codepoint:04X}: مكونات النقاط غير واضحة بما يكفي"
        )

    _, body_min_y, _, body_max_y = body.bounds
    centers = [((dot.bounds[0] + dot.bounds[2]) / 2, (dot.bounds[1] + dot.bounds[3]) / 2) for dot in smallest]
    if dot_side == "below" and any(y >= body_min_y for _, y in centers):
        raise ValueError(f"تعذر اشتقاق U+{codepoint:04X}: موضع نقاط الحرف لا يطابق القاعدة")
    if dot_side == "above" and any(y <= body_max_y for _, y in centers):
        raise ValueError(f"تعذر اشتقاق U+{codepoint:04X}: موضع نقاط الحرف لا يطابق القاعدة")
    areas = [dot.area for dot in smallest]
    if min(areas) / max(areas) < 0.35:
        raise ValueError(f"تعذر اشتقاق U+{codepoint:04X}: أحجام النقاط غير متناسقة")
    return body, sorted(smallest, key=lambda dot: dot.bounds[0])


def _place_dot_row(
    body: BaseGeometry,
    dot_templates: Sequence[BaseGeometry],
    count: int,
    side: str,
    units_per_em: int,
) -> list[Geometry]:
    """Reuse the uploaded dot contour and place a deterministic Arabic dot group."""
    min_x, min_y, max_x, max_y = body.bounds
    template = dot_templates[0]
    dot_min_x, dot_min_y, dot_max_x, dot_max_y = template.bounds
    dot_width = max(dot_max_x - dot_min_x, 1.0)
    dot_height = max(dot_max_y - dot_min_y, 1.0)
    spacing = dot_width * 1.35
    gap = max(dot_height * 0.45, units_per_em * 0.012)
    if side == "above":
        baseline = max_y + gap + dot_height / 2
    else:
        baseline = min_y - gap - dot_height / 2
    offsets = [0.0] if count == 1 else (
        [-spacing / 2, spacing / 2] if count == 2 else [-spacing, 0.0, spacing]
    )
    placed: list[Geometry] = []
    for index, x_offset in enumerate(offsets):
        y_offset = dot_height * 0.65 if count == 3 and index == 1 and side == "above" else 0.0
        center_x = (min_x + max_x) / 2 + x_offset
        center_y = baseline + y_offset
        placed.append(
            translate(
                template,
                xoff=center_x - (dot_min_x + dot_max_x) / 2,
                yoff=center_y - (dot_min_y + dot_max_y) / 2,
            )
        )
    return placed


def _derive_dot_family_shapes(
    source_shapes: Mapping[int, tuple[Geometry, int]],
    settings: BuildSettings,
) -> dict[int, tuple[Geometry, int]]:
    """Infer only well-defined dotted variants from a matching uploaded glyph."""
    result = dict(source_shapes)
    for seed, dot_count, side, stripped, dotted in DOT_FAMILIES:
        if seed not in source_shapes:
            continue
        if all(codepoint in result for codepoint in (*stripped, *dotted)):
            continue
        seed_geometry, advance = source_shapes[seed]
        body, dot_templates = _split_body_and_dots(seed_geometry, dot_count, side, seed)
        for codepoint in stripped:
            if codepoint not in result:
                result[codepoint] = (body, advance)
        for codepoint, target_dot_count in dotted.items():
            if codepoint in result:
                continue
            dots = _place_dot_row(body, dot_templates, target_dot_count, "above", settings.units_per_em)
            geometry = normalize_geometry(unary_union([body, *dots]))
            result[codepoint] = (geometry, advance)
    return result


def _fit_vertical_metrics(
    settings: BuildSettings,
    geometries: Iterable[BaseGeometry],
) -> BuildSettings:
    """Keep generated marks and composed letters inside declared font metrics."""
    bounds = [geometry.bounds for geometry in geometries if not geometry.is_empty]
    if not bounds:
        return settings
    ascent = max(settings.ascent, int(np.ceil(max(box[3] for box in bounds))))
    descent = min(settings.descent, int(np.floor(min(box[1] for box in bounds))))
    if ascent - descent > 32767:
        raise ValueError("generated glyphs exceed the supported vertical font metrics")
    return replace(settings, ascent=ascent, descent=descent)


def _feature_text(codepoints: Iterable[int], kerning: Mapping[tuple[int, int], int] | None = None, anchors: Mapping[str, Mapping[str, tuple[int, int]]] | None = None, ligature_names: Mapping[str, str] | None = None) -> str:
    """Build GSUB positional, GPOS mark and optional kerning feature source."""
    lines = ["languagesystem DFLT dflt;", "languagesystem arab dflt;"]
    if anchors:
        for glyph, glyph_anchors in anchors.items():
            for side, (x, y) in glyph_anchors.items():
                is_mark = _is_mark_glyph(glyph)
                if is_mark and side in MARK_CLASSES:
                    lines.append(f"markClass {glyph} <anchor {x} {y}> @{MARK_CLASSES[side]};")
    if anchors:
        lines.append("feature mark {")
        for glyph, glyph_anchors in anchors.items():
            for side, (x, y) in glyph_anchors.items():
                is_mark = _is_mark_glyph(glyph)
                if not is_mark and side in MARK_CLASSES:
                    lines.append(f"  pos base {glyph} <anchor {x} {y}> mark @{MARK_CLASSES[side]};")
        lines.append("} mark;")
        lines.append("feature mkmk {")
        lines.append("  pos mark @TOP_MARKS <anchor 0 0> mark @TOP_MARKS;")
        lines.append("  pos mark @BOTTOM_MARKS <anchor 0 0> mark @BOTTOM_MARKS;")
        lines.append("} mkmk;")
        lines.append("feature curs {")
        for glyph, glyph_anchors in anchors.items():
            if _is_mark_glyph(glyph) or "entry" not in glyph_anchors or "exit" not in glyph_anchors:
                continue
            entry_x, entry_y = glyph_anchors["entry"]
            exit_x, exit_y = glyph_anchors["exit"]
            lines.append(f"  pos cursive {glyph} <anchor {entry_x} {entry_y}> <anchor {exit_x} {exit_y}>;")
        lines.append("} curs;")
    for feature in FORMS:
        lines.append(f"feature {feature} {{")
        for codepoint in codepoints:
            if feature in {"init", "medi"} and codepoint in RIGHT_JOINING:
                continue
            base = _glyph_name(codepoint)
            lines.append(f"  sub {base} by {base}.{feature};")
        lines.append(f"}} {feature};")
    if ligature_names:
        ligature_sequences = (
            ("uni0644", "uni0627"),
            ("uni0644", "uni0623"),
            ("uni0644", "uni0625"),
            ("uni0644", "uni0622"),
            ("uni0644.init", "uni0623"),
            ("uni0644.init", "uni0625"),
            ("uni0644.init", "uni0622"),
            ("uni0644.medi", "uni0623"),
            ("uni0644.medi", "uni0625"),
            ("uni0644.medi", "uni0622"),
            ("uni0644.init", "uni0627.fina"),
            ("uni0644.medi", "uni0627.fina"),
            ("uni0644", "uni0627.fina"),
            ("uni0644.init", "uni0622.fina"),
            ("uni0644.medi", "uni0622.fina"),
            ("uni0644", "uni0622.fina"),
            ("uni0644.init", "uni0623.fina"),
            ("uni0644.medi", "uni0623.fina"),
            ("uni0644", "uni0623.fina"),
            ("uni0644.init", "uni0625.fina"),
            ("uni0644.medi", "uni0625.fina"),
            ("uni0644", "uni0625.fina"),
        )
        ligature_targets = {
            "uni0622": "lamalefmadda",
            "uni0623": "lamalefhamzaabove",
            "uni0625": "lamalefhamzabelow",
        }

        def target_for(right: str) -> str | None:
            target_name = ligature_targets.get(right.split(".", 1)[0], "lamalef")
            return ligature_names.get(target_name)

        lines.append("feature rlig {")
        for left, right in ligature_sequences:
            target = target_for(right)
            if target is None:
                continue
            lines.append(f"  sub {left} {right} by {target};")
        lines.append("} rlig;")
        lines.append("feature liga {")
        for left, right in ligature_sequences:
            target = target_for(right)
            if target is None:
                continue
            lines.append(f"  sub {left} {right} by {target};")
        lines.append("} liga;")
    if kerning:
        lines.append("feature kern {")
        for (left, right), value in kerning.items():
            lines.append(f"  pos {_glyph_name(left)} {_glyph_name(right)} {int(value)};")
        lines.append("} kern;")
    return "\n".join(lines)


def _glyph_from_geometry(geometry: BaseGeometry) -> object:
    """Convert outlines to TrueType contours, fitting smooth spans as quadratics."""
    pen = TTGlyphPen(None)
    for polygon in _iter_polygons(normalize_geometry(geometry)):
        polygon = orient(polygon, sign=-1.0)
        for ring in (polygon.exterior, *polygon.interiors):
            coords = list(ring.coords)[:-1]
            if len(coords) < 3:
                continue
            rounded = [(round(x), round(y)) for x, y in coords]
            points = [point for index, point in enumerate(rounded) if index == 0 or point != rounded[index - 1]]
            if len(points) < 3:
                continue

            corners: list[int] = []
            for index, current in enumerate(coords):
                previous = np.asarray(coords[index - 1], dtype=float)
                vertex = np.asarray(current, dtype=float)
                following = np.asarray(coords[(index + 1) % len(coords)], dtype=float)
                incoming = vertex - previous
                outgoing = following - vertex
                denominator = float(np.linalg.norm(incoming) * np.linalg.norm(outgoing))
                if denominator == 0:
                    continue
                cosine = float(np.clip(np.dot(incoming, outgoing) / denominator, -1.0, 1.0))
                if np.degrees(np.arccos(cosine)) >= 45:
                    corners.append(index)

            if not corners:
                start = (
                    round((points[-1][0] + points[0][0]) / 2),
                    round((points[-1][1] + points[0][1]) / 2),
                )
                pen.moveTo(start)
                pen.qCurveTo(*points, start)
                pen.closePath()
                continue

            pen.moveTo(rounded[corners[0]])
            for corner_position, start_index in enumerate(corners):
                end_index = corners[(corner_position + 1) % len(corners)]
                controls: list[tuple[int, int]] = []
                index = (start_index + 1) % len(coords)
                while index != end_index:
                    point = rounded[index]
                    if not controls or point != controls[-1]:
                        controls.append(point)
                    index = (index + 1) % len(coords)
                endpoint = rounded[end_index]
                if controls:
                    pen.qCurveTo(*controls, endpoint)
                elif endpoint != rounded[start_index]:
                    pen.lineTo(endpoint)
            pen.closePath()
    return pen.glyph()


def _read_labeled_images(input_dir: Path, allow_incomplete: bool) -> dict[int, Path]:
    """Read safe Unicode-labelled raster files and enforce the inventory."""
    by_codepoint: dict[int, Path] = {}
    for path in sorted(input_dir.iterdir()):
        if not path.is_file() or path.suffix.lower() not in IMAGE_EXTENSIONS:
            continue
        match = re.fullmatch(r"(?:uni|u)?([0-9a-fA-F]{4,6})", path.stem)
        if not match:
            raise ValueError(f"Name each image by Unicode codepoint, e.g. 0628.png: {path.name}")
        codepoint = int(match.group(1), 16)
        if codepoint not in ARABIC_LETTERS:
            raise ValueError(f"U+{codepoint:04X} is not in the supported Arabic inventory")
        if codepoint in by_codepoint:
            raise ValueError(f"Duplicate image for U+{codepoint:04X}")
        by_codepoint[codepoint] = path
    if not by_codepoint:
        raise ValueError(f"No labeled glyph images found in {input_dir}")
    missing = sorted(REQUIRED_IMAGE_LETTERS - set(by_codepoint))
    if missing and not allow_incomplete:
        labels = ", ".join(f"U+{codepoint:04X}" for codepoint in missing)
        raise ValueError(f"Missing {len(missing)} required Arabic source glyphs: {labels}.")
    return by_codepoint


def required_arabic_form_keys() -> frozenset[tuple[int, str]]:
    """Return each Arabic base glyph's distinct contextual forms to draw."""
    required: set[tuple[int, str]] = set()
    for codepoint in ARABIC_LETTERS:
        forms = ("isol",) if codepoint == 0x0621 else (
            ("isol", "fina") if codepoint in RIGHT_JOINING else FORMS
        )
        required.update((codepoint, form) for form in forms)
    return frozenset(required)


def _read_labeled_form_images(input_dir: Path, allow_incomplete: bool) -> dict[tuple[int, str], Path]:
    """Read Unicode-and-form-labelled images and enforce valid form coverage."""
    by_form: dict[tuple[int, str], Path] = {}
    required_forms = required_arabic_form_keys()
    for path in sorted(input_dir.iterdir()):
        if not path.is_file() or path.suffix.lower() not in IMAGE_EXTENSIONS:
            continue
        match = re.fullmatch(r"(?:uni|u)?([0-9a-fA-F]{4,6})\.(isol|init|medi|fina)", path.stem, re.IGNORECASE)
        if not match:
            raise ValueError(f"Name each image as CODEPOINT.FORM.png, e.g. 0628.init.png: {path.name}")
        codepoint, form = int(match.group(1), 16), match.group(2).lower()
        key = (codepoint, form)
        if key not in required_forms:
            raise ValueError(f"U+{codepoint:04X} does not have a supported {form} form")
        if key in by_form:
            raise ValueError(f"Duplicate image for U+{codepoint:04X} {form} form")
        by_form[key] = path
    if not by_form:
        raise ValueError(f"No contextual glyph images found in {input_dir}")
    missing = required_forms - set(by_form)
    if missing and not allow_incomplete:
        labels = ", ".join(f"U+{codepoint:04X}.{form}" for codepoint, form in sorted(missing))
        raise ValueError(f"Missing {len(missing)} required Arabic contextual glyph images: {labels}.")
    return by_form


def _build_from_shapes(
    source_shapes: Mapping[int, tuple[Geometry, int]],
    output_path: Path,
    settings: BuildSettings,
    allow_incomplete: bool,
    profiles: Mapping[int, Mapping[str, float]] | None,
    font_name: str,
    kerning: Mapping[tuple[int, int], int] | None,
    form_shapes: Mapping[tuple[int, str], tuple[Geometry, int]] | None = None,
    calibrate_style: bool = True,
) -> list[int]:
    """Assemble OpenType tables from already normalized glyph shapes."""
    if calibrate_style:
        settings = _calibrate_style(source_shapes, settings)
    missing = sorted(set(ARABIC_LETTERS) - set(source_shapes))
    if missing and not allow_incomplete:
        raise ValueError(f"Missing {len(missing)} Arabic glyphs: {', '.join(f'U+{cp:04X}' for cp in missing)}")
    render_shapes = _compose_carrier_letters(source_shapes, settings)
    mark_shapes = _mark_shapes(settings)
    ligature_shapes = _lam_alef_shapes(render_shapes, settings)
    settings = _fit_vertical_metrics(
        settings,
        [geometry for geometry, _ in render_shapes.values()]
        + [geometry for geometry, _ in ligature_shapes.values()]
        + [geometry for geometry, _ in mark_shapes.values()],
    )
    glyph_order = [".notdef", "space"]
    glyphs: dict[str, object] = {
        ".notdef": _glyph_from_geometry(Polygon([(100, 0), (500, 0), (500, 700), (100, 700)], holes=[[(150, 50), (150, 650), (450, 650), (450, 50)]])),
        "space": TTGlyphPen(None).glyph(),
    }
    metrics: dict[str, tuple[int, int]] = {".notdef": (600, 0), "space": (300, 0)}
    cmap: dict[int, str] = {32: "space"}
    anchors: dict[str, dict[str, tuple[int, int]]] = {}
    for codepoint, (body, advance) in sorted(render_shapes.items()):
        profile = (profiles or {}).get(codepoint, {})
        allowed = {"join_height", "connector_thickness", "connector_angle", "left_connector_angle", "right_connector_angle"}
        unknown = set(profile) - allowed
        if unknown:
            raise ValueError(f"Unknown profile settings for U+{codepoint:04X}: {', '.join(sorted(unknown))}")
        if any(not isinstance(value, (int, float)) or not np.isfinite(value) for value in profile.values()):
            raise ValueError(f"Profile values for U+{codepoint:04X} must be finite numbers")
        glyph_settings = replace(settings, **profile)
        base = _glyph_name(codepoint)
        variants: dict[str, Geometry] = {"isol": body}
        body_min_x, _, body_max_x, _ = body.bounds
        body_width = body_max_x - body_min_x
        joining_advance = max(
            int(round(body_width + 2 * settings.joining_side_bearing)),
            2 * settings.joining_side_bearing,
        )
        joining_body = normalize_geometry(
            translate(body, xoff=settings.joining_side_bearing - body_min_x, yoff=0)
        )
        supported_forms = ("isol", "fina") if codepoint in RIGHT_JOINING else FORMS
        has_manual_forms = form_shapes is not None and (codepoint, "isol") in form_shapes
        if has_manual_forms:
            variants = {
                form: form_shapes.get((codepoint, form), (body, advance))[0]
                for form in supported_forms
            }
        else:
            if codepoint not in RIGHT_JOINING:
                variants["init"] = _add_connector(joining_body, "left", joining_advance, glyph_settings)
                variants["medi"] = _add_connector(variants["init"], "right", joining_advance, glyph_settings)
            variants["fina"] = _add_connector(joining_body, "right", joining_advance, glyph_settings)
        for form in supported_forms:
            name = f"{base}.{form}"
            glyph_order.append(name)
            glyphs[name] = _glyph_from_geometry(variants[form])
            form_advance = (
                form_shapes[(codepoint, form)][1]
                if has_manual_forms and form_shapes is not None and (codepoint, form) in form_shapes
                else advance if form == "isol" else joining_advance
            )
            metrics[name] = (form_advance, 0)
            anchors[name] = _base_anchors(variants[form])
        glyph_order.append(base)
        glyphs[base] = _glyph_from_geometry(body)
        metrics[base] = (advance, 0)
        anchors[base] = _base_anchors(body)
        cmap[codepoint] = base

    # Add generated combining marks with zero advance and an attachment
    # anchor at their origin. They are real glyphs and therefore also have a
    # Unicode cmap entry, but are never sent through Arabic joining GSUB.
    for codepoint, (geometry, side) in mark_shapes.items():
        name = _glyph_name(codepoint)
        glyph_order.append(name)
        glyphs[name] = _glyph_from_geometry(geometry)
        metrics[name] = (0, 0)
        anchors[name] = {side: (0, 0)}
        cmap[codepoint] = name

    for ligature_name, (geometry, advance) in ligature_shapes.items():
        glyph_order.append(ligature_name)
        glyphs[ligature_name] = _glyph_from_geometry(geometry)
        metrics[ligature_name] = (advance, 0)
        anchors[ligature_name] = _base_anchors(geometry)
        cmap[LIGATURE_CODEPOINTS[ligature_name]] = ligature_name

    builder = FontBuilder(settings.units_per_em, isTTF=True)
    builder.setupGlyphOrder(glyph_order)
    builder.setupCharacterMap(cmap)
    builder.setupGlyf(glyphs, calcGlyphBounds=True)
    builder.setupHorizontalMetrics(metrics)
    builder.setupHorizontalHeader(ascent=settings.ascent, descent=settings.descent)
    clean_name = font_name.strip()[:64] or "Arabic Image Font"
    postscript_name = re.sub(r"[^A-Za-z0-9-]", "", clean_name.replace(" ", "-"))[:63] or "ArabicImageFont"
    builder.setupNameTable({
        "familyName": clean_name,
        "styleName": "Regular",
        "uniqueFontIdentifier": f"{postscript_name}-0.2.0",
        "fullName": f"{clean_name} Regular",
        "psName": f"{postscript_name}-Regular",
        "version": "Version 0.2.0",
    })
    builder.setupOS2(sTypoAscender=settings.ascent, sTypoDescender=settings.descent, usWinAscent=settings.ascent, usWinDescent=abs(settings.descent), usWeightClass=400)
    builder.setupPost()
    builder.setupMaxp()
    addOpenTypeFeaturesFromString(builder.font, _feature_text(render_shapes.keys(), kerning, anchors, {name: name for name in ligature_shapes}))
    output_path.parent.mkdir(parents=True, exist_ok=True)
    builder.save(output_path)
    return sorted(source_shapes)


def build_font(input_dir: Path, output_path: Path, settings: BuildSettings = BuildSettings(), allow_incomplete: bool = False, profiles: Mapping[int, Mapping[str, float]] | None = None, font_name: str = "Arabic Image Font Prototype", kerning: Mapping[tuple[int, int], int] | None = None) -> list[int]:
    """Trace a labelled image directory and write a validated TTF font."""
    by_codepoint = _read_labeled_images(input_dir, allow_incomplete)
    dimensions = {Image.open(path).size for path in by_codepoint.values()}
    if len(dimensions) != 1:
        raise ValueError("All glyph images must use the same canvas dimensions and shared baseline")
    cell_size = next(iter(dimensions))
    source_shapes = {codepoint: _image_geometry(path, settings, cell_size) for codepoint, path in by_codepoint.items()}
    if not allow_incomplete:
        source_shapes = _derive_dot_family_shapes(source_shapes, settings)
    return _build_from_shapes(source_shapes, output_path, settings, allow_incomplete, profiles, font_name, kerning)


def build_font_from_form_images(
    input_dir: Path,
    output_path: Path,
    settings: BuildSettings = BuildSettings(),
    allow_incomplete: bool = False,
    font_name: str = "Arabic Handwritten Forms",
) -> list[int]:
    """Build a font from separately drawn, Unicode-labelled Arabic forms."""
    by_form = _read_labeled_form_images(input_dir, allow_incomplete)
    dimensions: set[tuple[int, int]] = set()
    for path in by_form.values():
        with Image.open(path) as image:
            dimensions.add(image.size)
    if len(dimensions) != 1:
        raise ValueError("All contextual glyph images must use the same canvas dimensions and shared baseline")
    cell_size = next(iter(dimensions))
    form_side_bearings = {
        "isol": (settings.side_bearing, settings.side_bearing),
        "init": (0, settings.joining_side_bearing),
        "medi": (0, 0),
        "fina": (settings.joining_side_bearing, 0),
    }
    form_shapes = {
        key: _image_geometry(
            path,
            settings,
            cell_size,
            side_bearings=form_side_bearings[key[1]],
        )
        for key, path in by_form.items()
    }
    source_shapes = {
        codepoint: form_shapes[(codepoint, "isol")]
        for codepoint in ARABIC_LETTERS
        if (codepoint, "isol") in form_shapes
    }
    return _build_from_shapes(
        source_shapes,
        output_path,
        settings,
        allow_incomplete,
        None,
        font_name,
        None,
        form_shapes,
    )


def build_font_from_vectors(vectors: Mapping[int, Sequence[Contour]], output_path: Path, settings: BuildSettings = BuildSettings(), allow_incomplete: bool = False, font_name: str = "Arabic Vector Font", kerning: Mapping[tuple[int, int], int] | None = None) -> list[int]:
    """Build a TTF from Unicode codepoints mapped to vector contours."""
    source_shapes = {int(codepoint): geometry_from_contours(contours, settings) for codepoint, contours in vectors.items()}
    invalid = set(source_shapes) - set(ARABIC_LETTERS)
    if invalid:
        raise ValueError(f"Unsupported vector codepoints: {', '.join(f'U+{cp:04X}' for cp in sorted(invalid))}")
    return _build_from_shapes(source_shapes, output_path, settings, allow_incomplete, None, font_name, kerning)


def ttf_to_woff2(ttf_bytes: bytes) -> bytes:
    """Convert TTF bytes to WOFF2 using FontTools' optional Brotli backend."""
    from fontTools.ttLib.woff2 import compress

    source, target = BytesIO(ttf_bytes), BytesIO()
    compress(source, target)
    return target.getvalue()


@dataclass(frozen=True)
class ShapedGlyph:
    """A glyph and its HarfBuzz advances/offsets in font units."""

    name: str
    cluster: int
    x_advance: int
    y_advance: int
    x_offset: int
    y_offset: int


def shaped_glyph_positions(
    font_path: Path,
    text: str,
    *,
    cursive: bool = True,
) -> list[ShapedGlyph]:
    """Return shaped RTL Arabic glyphs with positioning enabled or disabled."""
    import uharfbuzz as hb
    from fontTools.ttLib import TTFont

    font = TTFont(font_path)
    order = font.getGlyphOrder()
    face = hb.Face(font_path.read_bytes())
    hb_font = hb.Font(face)
    upm = font["head"].unitsPerEm
    hb_font.scale = (upm, upm)
    buffer = hb.Buffer()
    buffer.add_str(text)
    buffer.direction = "rtl"
    buffer.script = "arab"
    buffer.language = "ar"
    hb.shape(hb_font, buffer, {"curs": cursive})
    return [
        ShapedGlyph(
            name=order[info.codepoint],
            cluster=info.cluster,
            x_advance=position.x_advance,
            y_advance=position.y_advance,
            x_offset=position.x_offset,
            y_offset=position.y_offset,
        )
        for info, position in zip(buffer.glyph_infos, buffer.glyph_positions)
    ]


def shaped_glyph_names(font_path: Path, text: str) -> list[str]:
    """Return HarfBuzz-selected glyph names for RTL Arabic text."""
    return [glyph.name for glyph in shaped_glyph_positions(font_path, text)]
