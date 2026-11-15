from __future__ import annotations

import argparse
import json
import math
import statistics
import time
from collections.abc import Sequence

Point = tuple[float, float]
QUADRATIC_KNOTS = (0.0, 0.0, 0.0, 1.0, 1.0, 1.0)


def _validate_curve(control_points: Sequence[Point], t: float) -> None:
    if len(control_points) != 3:
        raise ValueError("A quadratic curve requires exactly three control points")
    if not math.isfinite(t) or not 0.0 <= t <= 1.0:
        raise ValueError("Curve parameter t must be finite and between 0 and 1")
    if any(not math.isfinite(value) for point in control_points for value in point):
        raise ValueError("Control point coordinates must be finite")


def evaluate_quadratic_bezier(control_points: Sequence[Point], t: float) -> Point:
    """Evaluate the TrueType-equivalent quadratic Bezier reference curve."""
    _validate_curve(control_points, t)
    inverse = 1.0 - t
    a, b, c = control_points
    return (
        inverse * inverse * a[0] + 2.0 * inverse * t * b[0] + t * t * c[0],
        inverse * inverse * a[1] + 2.0 * inverse * t * b[1] + t * t * c[1],
    )


def evaluate_quadratic_nurbs(control_points: Sequence[Point], t: float) -> Point:
    """Evaluate the same quadratic curve as a unit-weight, clamped NURBS."""
    _validate_curve(control_points, t)
    # With all weights equal to one, a quadratic NURBS with clamped knots is
    # exactly the same curve as a quadratic Bezier.
    work = [list(point) for point in control_points]
    degree = 2
    span = 2

    for level in range(1, degree + 1):
        for index in range(degree, level - 1, -1):
            knot_index = span - degree + index
            denominator = (
                QUADRATIC_KNOTS[knot_index + degree - level + 1]
                - QUADRATIC_KNOTS[knot_index]
            )
            alpha = (t - QUADRATIC_KNOTS[knot_index]) / denominator if denominator else 0.0
            work[index] = [
                (1.0 - alpha) * work[index - 1][axis] + alpha * work[index][axis]
                for axis in range(2)
            ]

    return work[degree][0], work[degree][1]


def run_probe(samples: int = 100_000, repeats: int = 5) -> dict[str, object]:
    if samples < 2:
        raise ValueError("At least two samples are required")
    if repeats < 1:
        raise ValueError("At least one timing repeat is required")

    control_points = ((0.0, 0.0), (0.5, 1.0), (1.0, 0.0))
    parameters = [index / (samples - 1) for index in range(samples)]
    bezier_points = [evaluate_quadratic_bezier(control_points, t) for t in parameters]
    nurbs_points = [evaluate_quadratic_nurbs(control_points, t) for t in parameters]
    max_error = max(
        math.hypot(bezier[0] - nurbs[0], bezier[1] - nurbs[1])
        for bezier, nurbs in zip(bezier_points, nurbs_points, strict=True)
    )

    timings: dict[str, list[float]] = {"quadratic_bezier": [], "unit_weight_nurbs": []}
    for _ in range(repeats):
        start = time.perf_counter()
        for t in parameters:
            evaluate_quadratic_bezier(control_points, t)
        timings["quadratic_bezier"].append(time.perf_counter() - start)

        start = time.perf_counter()
        for t in parameters:
            evaluate_quadratic_nurbs(control_points, t)
        timings["unit_weight_nurbs"].append(time.perf_counter() - start)

    bezier_seconds = statistics.median(timings["quadratic_bezier"])
    nurbs_seconds = statistics.median(timings["unit_weight_nurbs"])
    return {
        "scope": "same quadratic curve; Python CPU evaluator only",
        "samples": samples,
        "timing_repeats": repeats,
        "max_position_error": max_error,
        "median_seconds": {
            "quadratic_bezier": bezier_seconds,
            "unit_weight_nurbs": nurbs_seconds,
        },
        "nurbs_to_bezier_time_ratio": nurbs_seconds / bezier_seconds,
        "not_measured": [
            "complete OpenType parsing or shaping",
            "GPU rendering or MSDF generation",
            "file loading, memory mapping, and memory use",
            "Arabic shaping correctness",
        ],
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Run the bounded DPVT curve experiment")
    parser.add_argument("--samples", type=int, default=100_000)
    parser.add_argument("--repeats", type=int, default=5)
    args = parser.parse_args()
    print(json.dumps(run_probe(args.samples, args.repeats), indent=2))


if __name__ == "__main__":
    main()
