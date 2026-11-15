import math

import pytest

from arabic_font_engine.dpvt_experiment import (
    evaluate_quadratic_bezier,
    evaluate_quadratic_nurbs,
    run_probe,
)


CONTROL_POINTS = ((0.0, 0.0), (0.5, 1.0), (1.0, 0.0))


@pytest.mark.parametrize("t", [0.0, 0.1, 0.5, 0.9, 1.0])
def test_unit_weight_nurbs_matches_quadratic_bezier(t: float) -> None:
    bezier = evaluate_quadratic_bezier(CONTROL_POINTS, t)
    nurbs = evaluate_quadratic_nurbs(CONTROL_POINTS, t)

    assert math.dist(bezier, nurbs) < 1e-12


def test_curve_evaluators_reject_invalid_parameters() -> None:
    with pytest.raises(ValueError):
        evaluate_quadratic_bezier(CONTROL_POINTS, float("nan"))
    with pytest.raises(ValueError):
        evaluate_quadratic_nurbs(CONTROL_POINTS, 1.1)


def test_probe_reports_curve_error_and_measurement_scope() -> None:
    result = run_probe(samples=10, repeats=1)

    assert result["max_position_error"] < 1e-12
    assert result["samples"] == 10
    assert result["nurbs_to_bezier_time_ratio"] > 0
    assert "GPU rendering or MSDF generation" in result["not_measured"]
