from __future__ import annotations

from dataclasses import asdict, dataclass
import json
from pathlib import Path
from statistics import median
from typing import Mapping

from shapely import unary_union
from shapely.affinity import scale, translate
from shapely.geometry import Point
from shapely.geometry.base import BaseGeometry

from .engine import (
    BuildSettings,
    Geometry,
    _calibrate_style,
)

DONOR_NAMES = ("alef", "haa", "meem", "dal")


@dataclass(frozen=True)
class ShapeRecipe:
    donor: str
    family: str
    aspect_ratio: float
    relative_height: float
    dot_count: int = 0
    dot_side: str = "above"


@dataclass(frozen=True)
class StyleReference:
    source_aspect_ratios: dict[str, float]
    median_source_height: float
    median_source_width: float
    estimated_connector_thickness: int
    estimated_join_height: int
    derived_dot_radius: float
    reference_shapes: int


RECIPES: dict[int, ShapeRecipe] = {
    0x0627: ShapeRecipe("alef", "vertical", 0.48, 1.0),
    0x0628: ShapeRecipe("meem", "bowl", 1.45, 0.72, 1, "below"),
    0x0629: ShapeRecipe("dal", "curve", 1.20, 0.70, 2, "above"),
    0x062A: ShapeRecipe("meem", "bowl", 1.45, 0.72, 2, "above"),
    0x062B: ShapeRecipe("meem", "bowl", 1.45, 0.72, 3, "above"),
    0x062C: ShapeRecipe("haa", "loop", 0.95, 0.78, 1, "below"),
    0x062D: ShapeRecipe("haa", "loop", 0.95, 0.78),
    0x062E: ShapeRecipe("haa", "loop", 0.95, 0.78, 1, "above"),
    0x062F: ShapeRecipe("dal", "curve", 1.20, 0.70),
    0x0630: ShapeRecipe("dal", "curve", 1.20, 0.70, 1, "above"),
    0x0631: ShapeRecipe("dal", "curve", 1.20, 0.70),
    0x0632: ShapeRecipe("dal", "curve", 1.20, 0.70, 1, "above"),
    0x0633: ShapeRecipe("meem", "teeth", 1.65, 0.66),
    0x0634: ShapeRecipe("meem", "teeth", 1.65, 0.66, 3, "above"),
    0x0635: ShapeRecipe("meem", "bowl", 1.45, 0.72),
    0x0636: ShapeRecipe("meem", "bowl", 1.45, 0.72, 1, "above"),
    0x0637: ShapeRecipe("alef", "vertical", 0.72, 0.88),
    0x0638: ShapeRecipe("alef", "vertical", 0.72, 0.88, 1, "above"),
    0x0639: ShapeRecipe("haa", "loop", 0.95, 0.78),
    0x063A: ShapeRecipe("haa", "loop", 0.95, 0.78, 1, "above"),
    0x0641: ShapeRecipe("meem", "bowl", 1.35, 0.72, 1, "above"),
    0x0642: ShapeRecipe("meem", "bowl", 1.35, 0.72, 2, "above"),
    0x0643: ShapeRecipe("alef", "vertical", 0.82, 0.92),
    0x0644: ShapeRecipe("alef", "vertical", 0.48, 1.0),
    0x0645: ShapeRecipe("meem", "bowl", 1.45, 0.72),
    0x0646: ShapeRecipe("meem", "bowl", 1.45, 0.72, 1, "above"),
    0x0647: ShapeRecipe("haa", "loop", 0.95, 0.78),
    0x0648: ShapeRecipe("dal", "curve", 0.95, 0.74),
    0x0649: ShapeRecipe("dal", "curve", 1.25, 0.68),
    0x064A: ShapeRecipe("meem", "bowl", 1.45, 0.72, 2, "below"),
}
BASE_DOTLESS: dict[int, ShapeRecipe] = {
    0x0621: ShapeRecipe("alef", "hamza", 0.70, 0.46),
    0x0622: ShapeRecipe("alef", "vertical", 0.55, 1.08),
    0x0623: ShapeRecipe("alef", "vertical", 0.55, 1.0),
    0x0625: ShapeRecipe("alef", "vertical", 0.55, 1.0),
}


def _dot_addition(
    body: BaseGeometry,
    recipe: ShapeRecipe,
    radius: float,
) -> BaseGeometry:
    min_x, min_y, max_x, max_y = body.bounds
    center_x = (min_x + max_x) / 2
    spacing = radius * 2.8
    offsets = (
        [0.0]
        if recipe.dot_count == 1
        else [-spacing / 2, spacing / 2]
        if recipe.dot_count == 2
        else [-spacing, 0.0, spacing]
    )
    center_y = max_y + radius * 1.65 if recipe.dot_side == "above" else min_y - radius * 1.65
    dots = [
        Point(center_x + offset, center_y + (radius * 1.5 if recipe.dot_count == 3 and index == 1 else 0))
        .buffer(radius, quad_segs=12)
        for index, offset in enumerate(offsets)
    ]
    return unary_union([body, *dots])


def derive_style_reference(
    source_shapes: Mapping[str, tuple[Geometry, int]],
    settings: BuildSettings,
) -> StyleReference:
    if set(source_shapes) != set(DONOR_NAMES):
        raise ValueError(f"Expected reference shapes: {', '.join(DONOR_NAMES)}")
    bounds = {name: shape.bounds for name, (shape, _) in source_shapes.items()}
    widths = {name: max(box[2] - box[0], 1.0) for name, box in bounds.items()}
    heights = {name: max(box[3] - box[1], 1.0) for name, box in bounds.items()}
    calibrated = _calibrate_style(
        {index: shape for index, shape in enumerate(source_shapes.values())},
        settings,
    )
    return StyleReference(
        source_aspect_ratios={
            name: round(widths[name] / heights[name], 4) for name in DONOR_NAMES
        },
        median_source_height=round(median(heights.values()), 2),
        median_source_width=round(median(widths.values()), 2),
        estimated_connector_thickness=calibrated.connector_thickness,
        estimated_join_height=calibrated.join_height,
        derived_dot_radius=round(
            min(max(calibrated.connector_thickness * 0.62, 14), 55),
            2,
        ),
        reference_shapes=len(source_shapes),
    )


def derive_glyph_references(
    source_shapes: Mapping[str, tuple[Geometry, int]],
    settings: BuildSettings,
) -> tuple[dict[int, tuple[Geometry, int]], StyleReference]:
    reference = derive_style_reference(source_shapes, settings)
    result: dict[int, tuple[Geometry, int]] = {}
    side_bearing = settings.side_bearing

    for codepoint, recipe in RECIPES.items():
        donor, _advance = source_shapes[recipe.donor]
        min_x, min_y, max_x, max_y = donor.bounds
        source_width, source_height = max_x - min_x, max_y - min_y
        target_height = reference.median_source_height * recipe.relative_height
        target_width = target_height * recipe.aspect_ratio
        transformed = scale(
            donor,
            xfact=target_width / max(source_width, 1),
            yfact=target_height / max(source_height, 1),
            origin=((min_x + max_x) / 2, min_y),
        )
        transformed = translate(
            transformed,
            xoff=side_bearing - transformed.bounds[0],
        )
        if recipe.dot_count:
            transformed = _dot_addition(transformed, recipe, reference.derived_dot_radius)
        advance = int(round(transformed.bounds[2] - transformed.bounds[0] + 2 * side_bearing))
        result[codepoint] = transformed, max(advance, side_bearing * 2)

    for codepoint, recipe in BASE_DOTLESS.items():
        donor, _advance = source_shapes[recipe.donor]
        min_x, min_y, max_x, max_y = donor.bounds
        target_height = reference.median_source_height * recipe.relative_height
        target_width = target_height * recipe.aspect_ratio
        transformed = scale(
            donor,
            xfact=target_width / max(max_x - min_x, 1),
            yfact=target_height / max(max_y - min_y, 1),
            origin=((min_x + max_x) / 2, min_y),
        )
        transformed = translate(transformed, xoff=side_bearing - transformed.bounds[0])
        advance = int(round(transformed.bounds[2] - transformed.bounds[0] + 2 * side_bearing))
        result[codepoint] = transformed, max(advance, side_bearing * 2)

    return result, reference


def write_reference_report(reference: StyleReference, path: Path) -> None:
    report = {
        "status": "experimental geometric references; not inferred letter truth",
        "style_measurements_from_images": asdict(reference),
        "shape_recipes": {
            f"U+{codepoint:04X}": asdict(recipe)
            for codepoint, recipe in sorted({**BASE_DOTLESS, **RECIPES}.items())
        },
        "limitations": [
            "The four source glyphs do not contain evidence for every Arabic letter skeleton.",
            "Letter families, target proportions, and dot counts are explicit design recipes.",
            "Generated forms must be visually reviewed and replaced with user-drawn forms when inaccurate.",
        ],
    }
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
