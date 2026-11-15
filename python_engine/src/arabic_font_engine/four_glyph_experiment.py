from __future__ import annotations

import argparse
from dataclasses import replace
from pathlib import Path
import tempfile
from typing import Mapping

from PIL import Image, ImageDraw
from shapely.geometry.base import BaseGeometry

from .engine import (
    BuildSettings,
    Geometry,
    _build_from_shapes,
    _image_geometry,
)
from .geometric_references import (
    DONOR_NAMES,
    derive_glyph_references,
    write_reference_report,
)
from .preprocessing import normalize_glyph_images

def _paint_geometry(
    draw: ImageDraw.ImageDraw,
    geometry: BaseGeometry,
    offset: tuple[float, float],
    factor: float,
) -> None:
    if geometry.is_empty:
        return
    if geometry.geom_type == "Polygon":
        polygon = geometry
        exterior = [
            (offset[0] + x * factor, offset[1] - y * factor)
            for x, y in polygon.exterior.coords
        ]
        draw.polygon(exterior, fill="black")
        for ring in polygon.interiors:
            hole = [
                (offset[0] + x * factor, offset[1] - y * factor)
                for x, y in ring.coords
            ]
            draw.polygon(hole, fill="white")
        return
    for child in getattr(geometry, "geoms", ()):
        _paint_geometry(draw, child, offset, factor)


def write_glyph_atlas(
    glyph_shapes: Mapping[int, tuple[Geometry, int]],
    output_path: Path,
) -> None:
    cell_width, cell_height, columns = 190, 210, 6
    rows = (len(glyph_shapes) + columns - 1) // columns
    image = Image.new("RGB", (columns * cell_width, rows * cell_height), "white")
    draw = ImageDraw.Draw(image)
    for index, (codepoint, (geometry, _)) in enumerate(sorted(glyph_shapes.items())):
        column, row = index % columns, index // columns
        x0, y0 = column * cell_width, row * cell_height
        min_x, min_y, max_x, max_y = geometry.bounds
        width, height = max_x - min_x, max_y - min_y
        factor = min(130 / max(width, 1), 135 / max(height, 1))
        x_offset = x0 + (cell_width - width * factor) / 2 - min_x * factor
        y_offset = y0 + 165 + min_y * factor
        _paint_geometry(draw, geometry, (x_offset, y_offset), factor)
        draw.text((x0 + 8, y0 + 8), f"U+{codepoint:04X}", fill="black")
    output_path.parent.mkdir(parents=True, exist_ok=True)
    image.save(output_path)


def build_four_glyph_prototype(
    image_paths: Mapping[str, Path],
    output_path: Path,
    settings: BuildSettings = BuildSettings(),
    atlas_path: Path | None = None,
    reference_report_path: Path | None = None,
) -> list[int]:
    if set(image_paths) != set(DONOR_NAMES):
        raise ValueError(f"Provide exactly these four images: {', '.join(DONOR_NAMES)}")

    uploads = [(f"{name}.png", path.read_bytes()) for name, path in image_paths.items()]
    normalized = normalize_glyph_images(uploads, settings.threshold)
    with tempfile.TemporaryDirectory(prefix="arabic-four-glyph-") as directory:
        temp_dir = Path(directory)
        source_shapes = {}
        for name in DONOR_NAMES:
            normalized_path = temp_dir / f"{name}.png"
            normalized[name + ".png"].save(normalized_path)
            source_shapes[name] = _image_geometry(normalized_path, settings, (512, 512))

        glyph_shapes, style_reference = derive_glyph_references(source_shapes, settings)
        reference_settings = replace(
            settings,
            connector_thickness=style_reference.estimated_connector_thickness,
            join_height=style_reference.estimated_join_height,
        )
        built = _build_from_shapes(
            glyph_shapes,
            output_path,
            reference_settings,
            allow_incomplete=True,
            profiles=None,
            font_name="Four Glyph Synthetic Prototype",
            kerning=None,
            calibrate_style=False,
        )
        if atlas_path is not None:
            write_glyph_atlas(glyph_shapes, atlas_path)
        if reference_report_path is not None:
            write_reference_report(style_reference, reference_report_path)
        return built


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Build an explicitly synthetic Arabic font from four uploaded glyphs."
    )
    parser.add_argument("--alef", type=Path, required=True)
    parser.add_argument("--haa", type=Path, required=True)
    parser.add_argument("--meem", type=Path, required=True)
    parser.add_argument("--dal", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--atlas", type=Path)
    parser.add_argument("--reference-report", type=Path)
    args = parser.parse_args()
    paths = {
        "alef": args.alef,
        "haa": args.haa,
        "meem": args.meem,
        "dal": args.dal,
    }
    built = build_four_glyph_prototype(
        paths,
        args.output,
        atlas_path=args.atlas,
        reference_report_path=args.reference_report,
    )
    print(f"Built {len(built)} glyph prototypes from four source shapes.")
    print(f"Font: {args.output}")
    if args.atlas:
        print(f"Atlas: {args.atlas}")
    if args.reference_report:
        print(f"Reference report: {args.reference_report}")


if __name__ == "__main__":
    main()
