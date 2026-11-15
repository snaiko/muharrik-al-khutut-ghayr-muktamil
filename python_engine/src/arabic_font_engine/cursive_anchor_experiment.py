from __future__ import annotations

import argparse
import json
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import numpy as np
import uharfbuzz as hb
from fontTools.pens.boundsPen import BoundsPen
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.ttLib import TTFont

from .engine import ARABIC_LETTERS, RIGHT_JOINING


_HIDDEN_SIZES = (64, 32)
_DUAL_JOINING = set(ARABIC_LETTERS) - RIGHT_JOINING - {0x0621}
_CHARACTER_INDEX = {codepoint: index for index, codepoint in enumerate(ARABIC_LETTERS)}


@dataclass(frozen=True)
class PairSample:
    font: str
    family: str
    first: int
    second: int
    upm: int
    features: np.ndarray
    correction: np.ndarray


@dataclass(frozen=True)
class LocalFont:
    path: Path
    family: str


def _joinable_pairs() -> tuple[tuple[int, int], ...]:
    """Return pairs in logical RTL order that can connect to each other."""
    return tuple(
        (first, second)
        for first in ARABIC_LETTERS
        if first in _DUAL_JOINING
        for second in ARABIC_LETTERS
        if second != 0x0621
    )


def _font_family(font: TTFont, path: Path) -> str:
    if "name" in font:
        for record in font["name"].names:
            if record.nameID == 1:
                try:
                    value = record.toUnicode().strip()
                except (UnicodeDecodeError, LookupError):
                    continue
                if value:
                    return value
    return path.stem


def _collect_fonts(directory: Path) -> list[LocalFont]:
    if not directory.is_dir():
        raise ValueError(f"Font directory does not exist: {directory}")
    fonts: list[LocalFont] = []
    for path in sorted(
        (item for item in directory.iterdir() if item.suffix.casefold() in {".ttf", ".otf"}),
        key=lambda item: item.name.casefold(),
    ):
        font = TTFont(path, lazy=True)
        try:
            fonts.append(LocalFont(path, _font_family(font, path)))
        finally:
            font.close()
    if not fonts:
        raise ValueError(f"No TTF or OTF fonts were found in {directory}.")
    return fonts


def _cursive_feature(font: TTFont) -> bool:
    if "GPOS" not in font:
        return False
    return any(
        record.FeatureTag == "curs"
        for record in font["GPOS"].table.FeatureList.FeatureRecord
    )


def _shape_pair(
    hb_font: hb.Font,
    text: str,
    glyph_order: list[str],
    *,
    cursive: bool,
) -> tuple[dict[int, tuple[str, float, float, int]], dict[int, tuple[float, float]]] | None:
    glyphs = _shape_glyphs(hb_font, text, glyph_order, cursive=cursive)
    if not glyphs:
        return None
    bases: dict[int, tuple[str, float, float, int]] = {}
    origins: dict[int, tuple[float, float]] = {}
    for name, cluster, x, y, x_advance in glyphs:
        origins.setdefault(cluster, (x, y))
        if x_advance > 0 and (
            cluster not in bases or x_advance > bases[cluster][3]
        ):
            bases[cluster] = (name, x, y, x_advance)
    if set(bases) != {0, 1}:
        return None
    return bases, origins


def _shape_glyphs(
    hb_font: hb.Font,
    text: str,
    glyph_order: list[str],
    *,
    cursive: bool,
) -> list[tuple[str, int, float, float, int]]:
    buffer = hb.Buffer()
    buffer.add_str(text)
    buffer.direction = "rtl"
    buffer.script = "arab"
    buffer.language = "ar"
    hb.shape(hb_font, buffer, {"curs": cursive})
    pen_x = 0
    pen_y = 0
    glyphs: list[tuple[str, int, float, float, int]] = []
    for info, position in zip(buffer.glyph_infos, buffer.glyph_positions):
        x = pen_x + position.x_offset
        y = pen_y + position.y_offset
        glyphs.append(
            (
                glyph_order[info.codepoint],
                info.cluster,
                float(x),
                float(y),
                position.x_advance,
            )
        )
        pen_x += position.x_advance
        pen_y += position.y_advance
    return glyphs


def _glyph_metrics(
    font: TTFont,
    glyph_set: Any,
    glyph_name: str,
    upm: int,
) -> np.ndarray:
    pen = BoundsPen(glyph_set)
    glyph_set[glyph_name].draw(pen)
    if pen.bounds is None:
        x_min = y_min = x_max = y_max = 0.0
    else:
        x_min, y_min, x_max, y_max = pen.bounds
    advance, left_side_bearing = font["hmtx"].metrics[glyph_name]
    width = max(0.0, x_max - x_min)
    height = max(0.0, y_max - y_min)
    right_side_bearing = advance - left_side_bearing - width
    return np.asarray(
        [
            advance,
            left_side_bearing,
            right_side_bearing,
            x_min,
            x_max,
            y_min,
            y_max,
            width,
            height,
        ],
        dtype=np.float64,
    ) / upm


def _pair_features(
    first: int,
    second: int,
    first_metrics: np.ndarray,
    second_metrics: np.ndarray,
    baseline: np.ndarray,
) -> np.ndarray:
    first_codepoint = np.zeros(len(ARABIC_LETTERS), dtype=np.float64)
    second_codepoint = np.zeros(len(ARABIC_LETTERS), dtype=np.float64)
    first_codepoint[_CHARACTER_INDEX[first]] = 1.0
    second_codepoint[_CHARACTER_INDEX[second]] = 1.0
    return np.concatenate(
        (first_codepoint, second_codepoint, first_metrics, second_metrics, baseline)
    )


def _extract_font_samples(local_font: LocalFont) -> tuple[list[PairSample], bool]:
    font = TTFont(local_font.path)
    try:
        upm = font["head"].unitsPerEm
        glyph_order = font.getGlyphOrder()
        cmap = font.getBestCmap()
        supported = set(cmap or {})
        hb_font = hb.Font(hb.Face(local_font.path.read_bytes()))
        hb_font.scale = (upm, upm)
        glyph_set = font.getGlyphSet()
        has_cursive = _cursive_feature(font)
        samples: list[PairSample] = []
        for first, second in _joinable_pairs():
            if first not in supported or second not in supported:
                continue
            text = chr(first) + chr(second)
            unpositioned = _shape_pair(
                hb_font, text, glyph_order, cursive=False
            )
            positioned = _shape_pair(hb_font, text, glyph_order, cursive=True)
            if unpositioned is None or positioned is None:
                continue
            unpositioned_bases, _ = unpositioned
            positioned_bases, _ = positioned
            unpositioned_offset = np.asarray(
                [
                    unpositioned_bases[0][1] - unpositioned_bases[1][1],
                    unpositioned_bases[0][2] - unpositioned_bases[1][2],
                ],
                dtype=np.float64,
            ) / upm
            positioned_offset = np.asarray(
                [
                    positioned_bases[0][1] - positioned_bases[1][1],
                    positioned_bases[0][2] - positioned_bases[1][2],
                ],
                dtype=np.float64,
            ) / upm
            features = _pair_features(
                first,
                second,
                _glyph_metrics(font, glyph_set, unpositioned_bases[0][0], upm),
                _glyph_metrics(font, glyph_set, unpositioned_bases[1][0], upm),
                unpositioned_offset,
            )
            samples.append(
                PairSample(
                    font=local_font.path.name,
                    family=local_font.family,
                    first=first,
                    second=second,
                    upm=upm,
                    features=features,
                    correction=positioned_offset - unpositioned_offset,
                )
            )
        return samples, has_cursive
    finally:
        font.close()


def _extract_dataset(fonts: list[LocalFont]) -> tuple[list[PairSample], dict[str, bool]]:
    samples: list[PairSample] = []
    cursive_fonts: dict[str, bool] = {}
    for local_font in fonts:
        font_samples, has_cursive = _extract_font_samples(local_font)
        if not font_samples:
            raise ValueError(
                f"{local_font.path.name} has no supported Arabic joining pairs."
            )
        samples.extend(font_samples)
        cursive_fonts[local_font.path.name] = has_cursive
    return samples, cursive_fonts


def _initialize_parameters(input_size: int, seed: int) -> dict[str, np.ndarray]:
    rng = np.random.default_rng(seed)
    first, second = _HIDDEN_SIZES
    return {
        "w1": rng.normal(0.0, np.sqrt(2.0 / input_size), (input_size, first)),
        "b1": np.zeros(first),
        "w2": rng.normal(0.0, np.sqrt(2.0 / first), (first, second)),
        "b2": np.zeros(second),
        "w3": rng.normal(0.0, np.sqrt(1.0 / second), (second, 2)),
        "b3": np.zeros(2),
    }


def _forward(
    features: np.ndarray, parameters: dict[str, np.ndarray]
) -> tuple[np.ndarray, tuple[np.ndarray, np.ndarray, np.ndarray]]:
    hidden1 = np.maximum(0.0, features @ parameters["w1"] + parameters["b1"])
    hidden2 = np.maximum(0.0, hidden1 @ parameters["w2"] + parameters["b2"])
    prediction = hidden2 @ parameters["w3"] + parameters["b3"]
    return prediction, (features, hidden1, hidden2)


def _fit_model(
    train_samples: list[PairSample],
    *,
    epochs: int,
    seed: int,
) -> tuple[dict[str, np.ndarray], dict[str, np.ndarray], float]:
    if not train_samples:
        raise ValueError("The training split contains no Arabic joining examples.")
    features = np.stack([sample.features for sample in train_samples])
    targets = np.stack([sample.correction for sample in train_samples])
    feature_mean = features.mean(axis=0)
    feature_std = features.std(axis=0)
    feature_std[feature_std < 1e-6] = 1.0
    normalized_features = (features - feature_mean) / feature_std
    output_scale = max(float(np.sqrt(np.mean(targets**2))), 0.01)
    normalized_targets = targets / output_scale
    parameters = _initialize_parameters(features.shape[1], seed)
    moments = {
        f"{name}_{kind}": np.zeros_like(value)
        for name, value in parameters.items()
        for kind in ("m", "v")
    }
    rng = np.random.default_rng(seed)
    batch_size = min(256, len(train_samples))
    learning_rate = 0.002
    step = 0
    beta1, beta2 = 0.9, 0.999
    epsilon = 1e-8

    for _epoch in range(epochs):
        order = rng.permutation(len(train_samples))
        for start in range(0, len(order), batch_size):
            batch = order[start : start + batch_size]
            x = normalized_features[batch]
            y = normalized_targets[batch]
            prediction, (input_layer, hidden1, hidden2) = _forward(x, parameters)
            gradient = (2.0 / len(batch)) * (prediction - y)
            gradients = {
                "w3": hidden2.T @ gradient,
                "b3": gradient.sum(axis=0),
            }
            hidden2_gradient = gradient @ parameters["w3"].T
            hidden2_gradient[hidden2 <= 0.0] = 0.0
            gradients["w2"] = hidden1.T @ hidden2_gradient
            gradients["b2"] = hidden2_gradient.sum(axis=0)
            hidden1_gradient = hidden2_gradient @ parameters["w2"].T
            hidden1_gradient[hidden1 <= 0.0] = 0.0
            gradients["w1"] = input_layer.T @ hidden1_gradient
            gradients["b1"] = hidden1_gradient.sum(axis=0)

            step += 1
            for name in parameters:
                grad = gradients[name]
                moments[f"{name}_m"] = (
                    beta1 * moments[f"{name}_m"] + (1.0 - beta1) * grad
                )
                moments[f"{name}_v"] = (
                    beta2 * moments[f"{name}_v"] + (1.0 - beta2) * grad**2
                )
                first_moment = moments[f"{name}_m"] / (1.0 - beta1**step)
                second_moment = moments[f"{name}_v"] / (1.0 - beta2**step)
                parameters[name] -= learning_rate * first_moment / (
                    np.sqrt(second_moment) + epsilon
                )

    scaler = {"mean": feature_mean, "std": feature_std}
    return parameters, scaler, output_scale


def _predict(
    samples: list[PairSample],
    parameters: dict[str, np.ndarray],
    scaler: dict[str, np.ndarray],
    output_scale: float,
) -> np.ndarray:
    if not samples:
        return np.empty((0, 2), dtype=np.float64)
    features = np.stack([sample.features for sample in samples])
    normalized = (features - scaler["mean"]) / scaler["std"]
    prediction, _ = _forward(normalized, parameters)
    return prediction * output_scale


def _score(
    samples: list[PairSample],
    prediction: np.ndarray,
) -> dict[str, float | int | None]:
    if not samples:
        raise ValueError("Cannot score an empty joining sample set.")
    target = np.stack([sample.correction for sample in samples])
    error = prediction - target
    baseline_error = target
    zero_baseline_mae = float(np.mean(np.abs(baseline_error)))
    model_mae = float(np.mean(np.abs(error)))
    return {
        "sample_count": len(samples),
        "mae_x_em": float(np.mean(np.abs(error[:, 0]))),
        "mae_y_em": float(np.mean(np.abs(error[:, 1]))),
        "mae_xy_em": model_mae,
        "baseline_zero_mae_xy_em": zero_baseline_mae,
        "relative_improvement_over_zero": (
            1.0 - model_mae / zero_baseline_mae
            if zero_baseline_mae > 0.0
            else None
        ),
        "nonzero_target_count": int(np.count_nonzero(np.any(np.abs(target) > 1e-6, axis=1))),
        "predicted_nonzero_count": int(
            np.count_nonzero(np.any(np.abs(prediction) > 1e-4, axis=1))
        ),
    }


def _jsonable_sample(sample: PairSample, prediction: np.ndarray) -> dict[str, Any]:
    return {
        "font": sample.font,
        "pair": f"U+{sample.first:04X} U+{sample.second:04X}",
        "target_correction_em": [float(value) for value in sample.correction],
        "predicted_correction_em": [float(value) for value in prediction],
    }


def _svg_pair_panels(
    glyphs: list[tuple[str, int, float, float, int]],
    glyph_set: Any,
    prediction: np.ndarray,
) -> tuple[str, str]:
    variants = (None, prediction)
    positioned_variants: list[
        list[tuple[str, float, float, str, tuple[float, float, float, float]]]
    ] = []
    for variant_prediction in variants:
        positioned: list[
            tuple[str, float, float, str, tuple[float, float, float, float]]
        ] = []
        for glyph_name, cluster, x, y, _advance in glyphs:
            if variant_prediction is not None and cluster == 0:
                x += float(variant_prediction[0])
                y += float(variant_prediction[1])
            bounds_pen = BoundsPen(glyph_set)
            glyph_set[glyph_name].draw(bounds_pen)
            if bounds_pen.bounds is None:
                continue
            x_min, y_min, x_max, y_max = bounds_pen.bounds
            path_pen = SVGPathPen(glyph_set)
            glyph_set[glyph_name].draw(path_pen)
            positioned.append(
                (glyph_name, x, y, path_pen.getCommands(), (x_min, y_min, x_max, y_max))
            )
        positioned_variants.append(positioned)
    all_positioned = [
        glyph for variant in positioned_variants for glyph in variant
    ]
    if not all_positioned:
        empty = '<text x="12" y="76">No outline</text>'
        return empty, empty

    left = min(x + bounds[0] for _, x, _, _, bounds in all_positioned)
    right = max(x + bounds[2] for _, x, _, _, bounds in all_positioned)
    bottom = min(y + bounds[1] for _, _, y, _, bounds in all_positioned)
    top = max(y + bounds[3] for _, _, y, _, bounds in all_positioned)
    scale = min(0.20, 118.0 / max(1.0, right - left), 92.0 / max(1.0, top - bottom))
    translate_x = 145.0 - (left + right) * scale / 2.0
    translate_y = 116.0 + (top + bottom) * scale / 2.0
    panels: list[str] = []
    for positioned in positioned_variants:
        paths = []
        for _name, x, y, commands, _bounds in positioned:
            paths.append(
                f'<path d="{commands}" transform="translate('
                f'{translate_x + x * scale:.3f} {translate_y - y * scale:.3f}) '
                f'scale({scale:.6f} -{scale:.6f})"/>'
            )
        panels.append("".join(paths))
    return panels[0], panels[1]


def _write_visual_comparison(
    path: Path,
    samples: list[PairSample],
    predictions: np.ndarray,
    font_by_name: dict[str, LocalFont],
) -> None:
    selected = sorted(
        zip(samples, predictions),
        key=lambda item: float(np.linalg.norm(item[1])),
        reverse=True,
    )
    selected = selected[:8]
    rows: list[str] = []
    for row_index, (sample, prediction) in enumerate(selected):
        local_font = font_by_name[sample.font]
        font = TTFont(local_font.path)
        try:
            upm = font["head"].unitsPerEm
            order = font.getGlyphOrder()
            hb_font = hb.Font(hb.Face(local_font.path.read_bytes()))
            hb_font.scale = (upm, upm)
            text = chr(sample.first) + chr(sample.second)
            unpositioned = _shape_glyphs(hb_font, text, order, cursive=False)
            reference = _shape_glyphs(hb_font, text, order, cursive=True)
            glyph_set = font.getGlyphSet()
            model_prediction = prediction * upm
            panels = _svg_pair_panels(
                unpositioned, glyph_set, model_prediction
            )
            reference_panel = _svg_pair_panels(
                reference, glyph_set, np.zeros(2, dtype=np.float64)
            )[0]
            label = "".join((chr(sample.first), chr(sample.second)))
            y = row_index * 155
            rows.append(
                f'<g transform="translate(0 {y})">'
                f'<text class="pair" x="18" y="82">{label}</text>'
                f'<text class="small" x="72" y="28">{sample.font}</text>'
                f'<g transform="translate(0 28)">{panels[0]}</g>'
                f'<g transform="translate(320 28)">{panels[1]}</g>'
                f'<g transform="translate(640 28)">{reference_panel}</g>'
                '<path class="divider" d="M0 154H960"/></g>'
            )
        finally:
            font.close()
    svg = (
        '<svg xmlns="http://www.w3.org/2000/svg" width="960" '
        f'height="{max(155, len(rows) * 155)}" viewBox="0 0 960 {max(155, len(rows) * 155)}">'
        '<style>text{font-family:Segoe UI,sans-serif;fill:#172033}.pair{font-size:30px}'
        '.small{font-size:12px}.divider{stroke:#cbd2df;stroke-width:1}'
        'path:not(.divider){fill:#111}</style>'
        '<text x="145" y="20" text-anchor="middle" font-size="15">HarfBuzz curs off</text>'
        '<text x="465" y="20" text-anchor="middle" font-size="15">Model correction</text>'
        '<text x="785" y="20" text-anchor="middle" font-size="15">Reference font</text>'
        + "".join(rows)
        + "</svg>"
    )
    path.write_text(svg, encoding="utf-8")


def run_experiment(
    fonts_dir: Path,
    validation_dir: Path,
    workspace: Path,
    *,
    epochs: int = 100,
    seed: int = 2026,
) -> dict[str, Any]:
    if epochs < 1:
        raise ValueError("epochs must be positive.")
    training_fonts = _collect_fonts(fonts_dir.expanduser().resolve())
    validation_fonts = _collect_fonts(validation_dir.expanduser().resolve())
    training_samples, training_cursive = _extract_dataset(training_fonts)
    validation_samples, validation_cursive = _extract_dataset(validation_fonts)
    if {font.family.casefold() for font in training_fonts} & {
        font.family.casefold() for font in validation_fonts
    }:
        raise ValueError("Training and validation font families must be disjoint.")

    parameters, scaler, output_scale = _fit_model(
        training_samples, epochs=epochs, seed=seed
    )
    validation_prediction = _predict(
        validation_samples, parameters, scaler, output_scale
    )
    validation_score = _score(validation_samples, validation_prediction)

    cursive_training_fonts = [
        sample_font
        for sample_font, has_cursive in training_cursive.items()
        if has_cursive
    ]
    transfer_scores: dict[str, Any] = {}
    for fold_index, held_out_font in enumerate(cursive_training_fonts):
        fold_train = [
            sample for sample in training_samples if sample.font != held_out_font
        ]
        fold_test = [
            sample for sample in training_samples if sample.font == held_out_font
        ]
        if not fold_train or not fold_test:
            continue
        fold_parameters, fold_scaler, fold_output_scale = _fit_model(
            fold_train, epochs=epochs, seed=seed + fold_index + 1
        )
        fold_prediction = _predict(
            fold_test, fold_parameters, fold_scaler, fold_output_scale
        )
        transfer_scores[held_out_font] = _score(fold_test, fold_prediction)

    workspace = workspace.expanduser().resolve()
    workspace.mkdir(parents=True, exist_ok=True)
    model_path = workspace / "candidate_model.npz"
    np.savez(
        model_path,
        **parameters,
        feature_mean=scaler["mean"],
        feature_std=scaler["std"],
        output_scale=np.asarray(output_scale),
    )
    font_by_name = {
        font.path.name: font for font in (*training_fonts, *validation_fonts)
    }
    visual_path = workspace / "visual_comparison.svg"
    _write_visual_comparison(
        visual_path, validation_samples, validation_prediction, font_by_name
    )
    report: dict[str, Any] = {
        "experiment": "small Arabic cursive-position predictor",
        "target": "HarfBuzz cursive-feature position delta (enabled minus disabled), in em units",
        "architecture": {
            "type": "fully connected ReLU regressor",
            "input_features": int(training_samples[0].features.size),
            "hidden_layers": list(_HIDDEN_SIZES),
            "output_features": 2,
            "parameter_count": int(sum(value.size for value in parameters.values())),
        },
        "training": {
            "font_count": len(training_fonts),
            "pair_count": len(training_samples),
            "epochs": epochs,
            "fonts_with_cursive_gpos": [
                name for name, enabled in training_cursive.items() if enabled
            ],
            "pair_count_with_nonzero_cursive_delta": sum(
                bool(np.any(np.abs(sample.correction) > 1e-6))
                for sample in training_samples
            ),
        },
        "validation": {
            "font_count": len(validation_fonts),
            "pair_count": len(validation_samples),
            "fonts_with_cursive_gpos": [
                name for name, enabled in validation_cursive.items() if enabled
            ],
            "model": validation_score,
            "zero_correction_baseline": {
                "sample_count": validation_score["sample_count"],
                "mae_xy_em": validation_score["baseline_zero_mae_xy_em"],
            },
            "improved_over_zero_baseline": (
                validation_score["mae_xy_em"]
                < validation_score["baseline_zero_mae_xy_em"] - 1e-8
            ),
        },
        "leave_one_cursive_font_out": transfer_scores,
        "candidate_model": str(model_path),
        "visual_comparison": str(visual_path),
        "production_integration": "not enabled; requires a positive held-out result and visual review",
        "sample_predictions": [
            _jsonable_sample(sample, prediction)
            for sample, prediction in zip(validation_samples[:20], validation_prediction[:20])
        ],
    }
    report_path = workspace / "experiment_report.json"
    report_path.write_text(
        json.dumps(report, ensure_ascii=True, indent=2),
        encoding="utf-8",
    )
    return report


def main(argv: list[str] | None = None) -> None:
    default_data = Path(".mxfont-data") / "arabic-unicode" / "data"
    parser = argparse.ArgumentParser(
        prog="arabic-cursive-anchor-experiment",
        description="Train and evaluate a tiny Arabic cursive-position predictor.",
    )
    parser.add_argument("--fonts-dir", type=Path, default=default_data / "train")
    parser.add_argument("--validation-dir", type=Path, default=default_data / "val")
    parser.add_argument(
        "--workspace",
        type=Path,
        default=Path(".mxfont-data")
        / "arabic-unicode"
        / "runs"
        / "cursive-anchor-model",
    )
    parser.add_argument("--epochs", type=int, default=100)
    parser.add_argument("--seed", type=int, default=2026)
    args = parser.parse_args(argv)
    report = run_experiment(
        args.fonts_dir,
        args.validation_dir,
        args.workspace,
        epochs=args.epochs,
        seed=args.seed,
    )
    print(json.dumps(report, ensure_ascii=True, indent=2))


if __name__ == "__main__":
    main()
