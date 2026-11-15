import numpy as np

from arabic_font_engine.cursive_anchor_experiment import (
    PairSample,
    _fit_model,
    _joinable_pairs,
    _predict,
    _score,
)


def test_joinable_pairs_follow_rtl_connection_capabilities() -> None:
    pairs = set(_joinable_pairs())

    assert (0x0628, 0x0644) in pairs
    assert (0x0628, 0x0627) in pairs
    assert (0x0627, 0x0628) not in pairs
    assert all(first != 0x0621 and second != 0x0621 for first, second in pairs)


def test_small_position_model_trains_and_scores_pair_samples() -> None:
    samples = [
        PairSample(
            font="sample.ttf",
            family="Sample",
            first=0x0628,
            second=0x0628,
            upm=1000,
            features=np.full(82, index / 10, dtype=np.float64),
            correction=np.asarray([index / 100, -index / 200]),
        )
        for index in range(1, 9)
    ]

    parameters, scaler, output_scale = _fit_model(samples, epochs=3, seed=7)
    prediction = _predict(samples, parameters, scaler, output_scale)
    score = _score(samples, prediction)

    assert prediction.shape == (len(samples), 2)
    assert np.isfinite(prediction).all()
    assert score["sample_count"] == len(samples)
    assert score["nonzero_target_count"] == len(samples)
    assert score["mae_xy_em"] >= 0
    assert score["relative_improvement_over_zero"] is not None
