from arabic_font_engine.shortcut_research import (
    run_connector_experiment,
    run_dot_experiment,
    run_workload_experiment,
)


def test_workload_experiment_quantifies_only_input_effort() -> None:
    result = run_workload_experiment()

    assert result["short_path_source_images"] == 21
    assert result["manual_contextual_form_images"] == 105
    assert result["image_count_reduction_percent"] == 80.0
    assert "nothing about font quality" in result["limitation"]


def test_connector_experiment_sweeps_both_sides_and_varied_targets() -> None:
    result = run_connector_experiment()

    assert result["case_count"] == 54
    assert 0.0 <= result["worst_join_feature_iou"] <= result["best_join_feature_iou"] <= 1.0
    assert result["worst_join_feature_iou"] < 0.05
    assert result["best_join_feature_iou"] > 0.95
    assert all("whole_glyph_iou" in case for case in result["cases"])


def test_dot_experiment_measures_dot_features_separately_from_body() -> None:
    result = run_dot_experiment()

    assert result["case_count"] == 12
    assert 0.0 <= result["worst_dot_feature_iou"] <= result["best_dot_feature_iou"] <= 1.0
    assert result["worst_dot_feature_iou"] < 0.2
    assert result["best_dot_feature_iou"] > 0.99
    assert all("whole_glyph_iou" in case for case in result["cases"])
