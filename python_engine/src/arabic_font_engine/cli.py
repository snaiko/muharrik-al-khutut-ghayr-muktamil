from __future__ import annotations

"""Command-line interface for the Arabic image/vector font engine."""

import argparse
import json
from pathlib import Path
from typing import Any

from .engine import IMAGE_EXTENSIONS, BuildSettings, build_font, shaped_glyph_names, ttf_to_woff2
from .evaluation import evaluate_glyph_image
from .reference_font import REFERENCE_FONT_FILENAME, REFERENCE_LICENSE_FILENAME, read_reference_font, read_reference_license


def _profile_map(path: Path | None) -> dict[int, dict[str, float]] | None:
    """Load connector profiles keyed by hexadecimal Unicode codepoint."""
    if path is None:
        return None
    raw: dict[str, dict[str, float]] = json.loads(path.read_text(encoding="utf-8"))
    result: dict[int, dict[str, float]] = {}
    for key, values in raw.items():
        normalized = key.removeprefix("U+").removeprefix("u")
        result[int(normalized, 16)] = values
    return result


def main() -> None:
    """Parse arguments and execute a build or shaping inspection."""
    parser = argparse.ArgumentParser(prog="arabic-font", description="Build and inspect Arabic OpenType fonts.")
    subparsers = parser.add_subparsers(dest="command", required=True)

    build = subparsers.add_parser("build", help="Build a TTF/WOFF2 from Unicode-labelled glyph images")
    build.add_argument("input_dir", type=Path)
    build.add_argument("output", type=Path)
    build.add_argument("--allow-incomplete", action="store_true", help="Allow a partial development font")
    build.add_argument("--threshold", type=int, default=160)
    build.add_argument("--baseline-ratio", type=float, default=0.78)
    build.add_argument("--profiles", type=Path, help="JSON per-codepoint connector overrides")
    build.add_argument("--font-name", default="Arabic Image Font")

    shape = subparsers.add_parser("shape", help="Print HarfBuzz-selected glyph names")
    shape.add_argument("font", type=Path)
    shape.add_argument("text")

    evaluate = subparsers.add_parser("evaluate", help="Measure contour simplification against a source glyph image")
    evaluate.add_argument("image", type=Path)
    evaluate.add_argument("--tolerances", type=float, nargs="+", required=True)
    evaluate.add_argument("--threshold", type=int, default=160)
    evaluate.add_argument("--baseline-ratio", type=float, default=0.78)
    evaluate.add_argument(
        "--context-dir",
        type=Path,
        help="Directory containing the full image batch used for shared production normalization",
    )

    reference = subparsers.add_parser(
        "reference-font",
        help="Copy the bundled Noto Naskh Arabic font as a standard Arabic baseline",
    )
    reference.add_argument("output", type=Path, nargs="?", default=Path(REFERENCE_FONT_FILENAME))

    args = parser.parse_args()
    if args.command == "reference-font":
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_bytes(read_reference_font())
        license_path = args.output.with_name(REFERENCE_LICENSE_FILENAME)
        license_path.write_bytes(read_reference_license())
        print("Copied Noto Naskh Arabic reference font.")
        return
    if args.command == "shape":
        print("\n".join(shaped_glyph_names(args.font, args.text)))
        return
    if args.command == "evaluate":
        settings = BuildSettings(threshold=args.threshold, baseline_ratio=args.baseline_ratio)
        context = (
            sorted(
                path
                for path in args.context_dir.iterdir()
                if path.is_file() and path.suffix.lower() in IMAGE_EXTENSIONS
            )
            if args.context_dir
            else None
        )
        print(json.dumps(
            evaluate_glyph_image(args.image, args.tolerances, settings, context),
            indent=2,
        ))
        return

    settings = BuildSettings(threshold=args.threshold, baseline_ratio=args.baseline_ratio)
    temp_ttf = args.output if args.output.suffix.lower() == ".ttf" else args.output.with_suffix(".ttf")
    codepoints = build_font(args.input_dir, temp_ttf, settings, args.allow_incomplete, _profile_map(args.profiles), args.font_name)
    if args.output != temp_ttf:
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_bytes(ttf_to_woff2(temp_ttf.read_bytes()))
        if temp_ttf != args.output:
            temp_ttf.unlink(missing_ok=True)
    print(f"Built {args.output} with {len(codepoints)} Arabic base glyphs.")
    if args.allow_incomplete and len(codepoints) < 30:
        print("Warning: this is a partial prototype font, not a complete Arabic inventory.")


if __name__ == "__main__":
    main()
