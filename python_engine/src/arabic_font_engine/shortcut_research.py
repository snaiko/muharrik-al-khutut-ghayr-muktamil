from __future__ import annotations

import argparse
import json
import math
import statistics
from shapely.affinity import scale as scale_geometry
from shapely.affinity import translate
from shapely.geometry import LineString
from shapely.geometry import MultiPolygon, Point, Polygon
from shapely.geometry.base import BaseGeometry
from shapely.ops import unary_union

from .engine import (
    ARABIC_LETTERS,
    AUTO_DERIVED_LETTERS,
    REQUIRED_IMAGE_LETTERS,
    BuildSettings,
    _add_connector,
    _derive_dot_family_shapes,
    _line_segments,
    required_arabic_form_keys,
)


def _iou(first: BaseGeometry, second: BaseGeometry) -> float:
    union_area = first.union(second).area
    return first.intersection(second).area / union_area if union_area else 1.0


def _body_profiles() -> dict[str, Polygon]:
    return {
        "oval": Point(350, 425).buffer(170, quad_segs=24),
        "tapered": Polygon(
            [(120, 210), (250, 190), (410, 220), (570, 285), (545, 385), (455, 570), (300, 650), (155, 585)]
        ),
        "angular": Polygon(
            [(120, 190), (340, 190), (420, 250), (590, 250), (590, 340), (420, 340),
             (380, 520), (300, 650), (170, 590), (230, 420), (120, 360)]
        ),
    }


def _target_connector(
    body: BaseGeometry,
    side: str,
    advance: int,
    settings: BuildSettings,
    target_join_height: int,
    target_thickness: int,
) -> BaseGeometry:
    min_x, _, max_x, _ = body.bounds
    direction = -1 if side == "left" else 1
    target_x = min_x if side == "left" else max_x
    inset = max(2.0, (max_x - min_x) * 0.015)
    sample_x = target_x + inset if side == "left" else target_x - inset
    cross_section = body.intersection(LineString([(sample_x, body.bounds[1] - 1), (sample_x, body.bounds[3] + 1)]))
    segments = _line_segments(cross_section)
    if not segments:
        return body
    join_y = settings.baseline_units + target_join_height
    low, high = min(segments, key=lambda section: 0 if section[0] <= join_y <= section[1] else min(abs(join_y-section[0]), abs(join_y-section[1])))
    start_y = (low + high) / 2
    start_x = target_x - direction * max(3.0, settings.connector_thickness * 0.14)
    end_x = 0 if side == "left" else advance
    dx, dy = end_x - start_x, join_y - start_y
    length = math.hypot(dx, dy)
    if length == 0:
        return body
    normal_x, normal_y = -dy / length, dx / length
    start_width = min(
        max(settings.connector_thickness, high - low),
        settings.units_per_em * 0.18,
    )
    half_start, half_end = start_width / 2, target_thickness / 2
    ribbon = Polygon([
        (start_x + normal_x * half_start, start_y + normal_y * half_start),
        (end_x + normal_x * half_end, join_y + normal_y * half_end),
        (end_x - normal_x * half_end, join_y - normal_y * half_end),
        (start_x - normal_x * half_start, start_y - normal_y * half_start),
    ])
    return unary_union([body, ribbon])


def run_connector_experiment() -> dict[str, object]:
    """Compare generated joins with independent straight, tapered target joins."""
    settings = BuildSettings()
    cases: list[dict[str, float | int | str]] = []
    for profile, body in _body_profiles().items():
        for side in ("left", "right"):
            for join_height in (25, 65, 120):
                for thickness in (35, 58, 95):
                    advance = int(body.bounds[2] - body.bounds[0] + settings.joining_side_bearing * 2)
                    generated = _add_connector(body, side, advance, settings)
                    target = _target_connector(body, side, advance, settings, join_height, thickness)
                    generated_join = generated.difference(body)
                    target_join = target.difference(body)
                    cases.append({
                        "profile": profile,
                        "side": side,
                        "target_join_height": join_height,
                        "target_thickness": thickness,
                        "whole_glyph_iou": _iou(generated, target),
                        "join_feature_iou": _iou(generated_join, target_join),
                    })
    scores = [float(case["join_feature_iou"]) for case in cases]
    return {
        "question": "How closely does the current automatic connector match independent hand-specified join geometry?",
        "reference": "Synthetic polygon bodies with straight tapered joins, not human handwriting.",
        "case_count": len(cases),
        "mean_join_feature_iou": statistics.mean(scores),
        "median_join_feature_iou": statistics.median(scores),
        "worst_join_feature_iou": min(scores),
        "best_join_feature_iou": max(scores),
        "cases": cases,
    }


def _dot_target(body: BaseGeometry, template: BaseGeometry, count: int, scale: float, shift: float) -> BaseGeometry:
    min_x, _, max_x, max_y = body.bounds
    template = scale_geometry(template, xfact=scale, yfact=scale, origin="center")
    dot_min_x, dot_min_y, dot_max_x, dot_max_y = template.bounds
    dot_width = dot_max_x - dot_min_x
    dot_height = dot_max_y - dot_min_y
    spacing = dot_width * 1.35
    offsets = [0.0] if count == 1 else [-spacing / 2, spacing / 2]
    gap = max(dot_height * 0.45, 12.0)
    baseline = max_y + gap + dot_height / 2
    if count == 3:
        offsets = [-spacing, 0.0, spacing]
    dots = []
    for index, offset in enumerate(offsets):
        y_offset = dot_height * 0.65 if count == 3 and index == 1 else 0.0
        dots.append(translate(
            template,
            xoff=(min_x + max_x) / 2 + offset + shift - (dot_min_x + dot_max_x) / 2,
            yoff=baseline + y_offset - (dot_min_y + dot_max_y) / 2,
        ))
    return unary_union([body, *dots])


def run_dot_experiment() -> dict[str, object]:
    """Measure dot-family synthesis against independently placed target dots."""
    settings = BuildSettings()
    body = Polygon([(120, 200), (580, 200), (580, 650), (120, 650)])
    seed_dot = Point(350, 145).buffer(18, quad_segs=12)
    seed = MultiPolygon([body, seed_dot])
    derived = _derive_dot_family_shapes({0x0628: (seed, 600)}, settings)
    template = Point(0, 0).buffer(18, quad_segs=12)
    cases: list[dict[str, float | int]] = []
    for scale in (0.7, 1.0, 1.3):
        for shift in (0, 20):
            for codepoint, count in ((0x062A, 2), (0x062B, 3)):
                target = _dot_target(body, template, count, scale, shift)
                result, _ = derived[codepoint]
                result_dots = result.difference(body)
                target_dots = target.difference(body)
                cases.append({
                    "codepoint": codepoint,
                    "dot_count": count,
                    "target_dot_scale": scale,
                    "horizontal_shift": shift,
                    "whole_glyph_iou": _iou(result, target),
                    "dot_feature_iou": _iou(result_dots, target_dots),
                })
    scores = [float(case["dot_feature_iou"]) for case in cases]
    return {
        "question": "How sensitive is dot-family reuse to target dot size and placement?",
        "reference": "Synthetic rectangular body and circular dots; not calligraphic samples.",
        "case_count": len(cases),
        "mean_dot_feature_iou": statistics.mean(scores),
        "median_dot_feature_iou": statistics.median(scores),
        "worst_dot_feature_iou": min(scores),
        "best_dot_feature_iou": max(scores),
        "cases": cases,
    }


def run_workload_experiment() -> dict[str, object]:
    """Report the input-work reduction without claiming a quality improvement."""
    manual = len(required_arabic_form_keys())
    short_sources = len(REQUIRED_IMAGE_LETTERS)
    return {
        "question": "How much input work does the current short path remove?",
        "arabic_base_inventory": len(ARABIC_LETTERS),
        "short_path_source_images": short_sources,
        "auto_derived_base_glyphs": len(AUTO_DERIVED_LETTERS),
        "manual_contextual_form_images": manual,
        "image_count_reduction_percent": round((1 - short_sources / manual) * 100, 2),
        "limitation": "Counts estimate drawing/upload effort only; they say nothing about font quality.",
    }


def run_shortcut_experiments() -> dict[str, object]:
    return {
        "title": "Arabic shortcut-path synthetic experiments",
        "status": "exploratory; no human handwriting data",
        "experiments": {
            "input_work": run_workload_experiment(),
            "connector_fidelity": run_connector_experiment(),
            "dot_fidelity": run_dot_experiment(),
        },
        "interpretation_guardrail": (
            "Synthetic geometry can reveal sensitivity and implementation behavior, "
            "but cannot predict fidelity to an individual writer. Collect consented "
            "human samples and compare to their separately drawn contextual forms."
        ),
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Run deterministic Arabic shortcut experiments")
    parser.add_argument("--experiment", choices=("all", "workload", "connector", "dots"), default="all")
    args = parser.parse_args()
    runners = {
        "workload": run_workload_experiment,
        "connector": run_connector_experiment,
        "dots": run_dot_experiment,
    }
    result = run_shortcut_experiments() if args.experiment == "all" else runners[args.experiment]()
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()
