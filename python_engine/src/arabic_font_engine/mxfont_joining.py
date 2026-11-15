from __future__ import annotations

import copy
import itertools
import json
import math
import random
import time
import unicodedata
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path
from typing import Any

import numpy as np
from fontTools.ttLib import TTFont, TTLibError

from .mxfont_adaptation import (
    _ARABIC_LETTERS_FOR_EPISODES,
    _IOU_SCORE_WEIGHT,
    _load_runtime,
    _render_font_char,
    _validation_score,
)
from .mxfont_integration import _ARABIC_ANCHOR, _MXFONT_ROOT


_TAG_TO_FORM = {
    "<isolated>": "isol",
    "<initial>": "init",
    "<medial>": "medi",
    "<final>": "fina",
}
_FORM_ORDER = ("isol", "init", "medi", "fina")
_MIN_FORM_REFERENCE_IMAGES = 2
_STYLE_REFERENCE_COUNT = 4


@dataclass(frozen=True)
class ContextualForm:
    base_codepoint: int
    form: str
    presentation_codepoint: int


@dataclass(frozen=True)
class LocalFont:
    path: Path
    family: str
    form_codepoints: frozenset[int]


def arabic_presentation_forms() -> tuple[ContextualForm, ...]:
    forms: list[ContextualForm] = []
    for codepoint in range(0xFE70, 0xFF00):
        decomposition = unicodedata.decomposition(chr(codepoint)).split()
        if len(decomposition) != 2 or decomposition[0] not in _TAG_TO_FORM:
            continue
        base_codepoint = int(decomposition[1], 16)
        if chr(base_codepoint) not in _ARABIC_LETTERS_FOR_EPISODES:
            continue
        forms.append(
            ContextualForm(
                base_codepoint=base_codepoint,
                form=_TAG_TO_FORM[decomposition[0]],
                presentation_codepoint=codepoint,
            )
        )
    return tuple(forms)


_CONTEXTUAL_FORMS = arabic_presentation_forms()
_FORMS_BY_CODEPOINT = {
    form.presentation_codepoint: form for form in _CONTEXTUAL_FORMS
}
_FORMS_BY_CATEGORY = {
    form_name: tuple(form for form in _CONTEXTUAL_FORMS if form.form == form_name)
    for form_name in _FORM_ORDER
}


def _read_local_font(path: Path) -> LocalFont:
    font = TTFont(path, lazy=True)
    try:
        cmap = {
            codepoint
            for table in font["cmap"].tables
            if table.isUnicode()
            for codepoint in table.cmap
        }
        family = path.stem
        for record in font["name"].names:
            if record.nameID == 1:
                candidate = record.toUnicode().strip()
                if candidate:
                    family = candidate
                    break
    finally:
        font.close()
    supported = frozenset(cmap.intersection(_FORMS_BY_CODEPOINT))
    return LocalFont(path, family, supported)


def _collect_local_fonts(fonts_dir: Path) -> tuple[list[LocalFont], list[str]]:
    if not fonts_dir.is_dir():
        raise ValueError(f"Font directory does not exist: {fonts_dir}")
    fonts: list[LocalFont] = []
    skipped: list[str] = []
    for path in sorted(
        (
            item
            for item in fonts_dir.iterdir()
            if item.is_file() and item.suffix.casefold() in {".ttf", ".otf"}
        ),
        key=lambda item: item.name.casefold(),
    ):
        try:
            font = _read_local_font(path)
        except (OSError, TTLibError):
            skipped.append(path.name)
            continue
        if len(font.form_codepoints) >= 20:
            fonts.append(font)
    if not fonts:
        raise ValueError(
            f"No fonts with Arabic contextual forms were found in {fonts_dir}."
        )
    return fonts, skipped


def _family_groups(fonts: list[LocalFont]) -> dict[str, list[LocalFont]]:
    result: dict[str, list[LocalFont]] = {}
    for font in fonts:
        result.setdefault(font.family.casefold(), []).append(font)
    return result


def _split_by_family(
    fonts: list[LocalFont],
) -> tuple[list[LocalFont], list[LocalFont], list[str]]:
    groups = _family_groups(fonts)
    if len(groups) < 3:
        raise ValueError(
            "Contextual-form training requires at least three distinct Arabic font "
            "families so validation families can stay separate."
        )
    validation_count = 1 if len(groups) < 5 else 2
    candidates = []
    for validation_keys in itertools.combinations(sorted(groups), validation_count):
        shared = set.intersection(
            *(
                set().union(*(font.form_codepoints for font in groups[key]))
                for key in validation_keys
            )
        )
        categories = {
            _FORMS_BY_CODEPOINT[codepoint].form for codepoint in shared
        }
        if len(categories) == len(_FORM_ORDER):
            candidates.append((len(shared), validation_keys))
    if not candidates:
        raise ValueError(
            "The installed fonts do not share enough presentation forms across "
            "families to validate all four Arabic joining positions."
        )
    _, validation_keys = max(candidates, key=lambda item: (item[0], item[1]))
    validation_key_set = set(validation_keys)
    training_fonts = [
        font for key, group in groups.items() if key not in validation_key_set
        for font in group
    ]
    validation_fonts = [
        font for key in validation_keys for font in groups[key]
    ]
    return training_fonts, validation_fonts, list(validation_keys)


@lru_cache(maxsize=8192)
def _render_cached(font_path: str, presentation_codepoint: int) -> np.ndarray:
    return _render_font_char(Path(font_path), chr(presentation_codepoint))


def _make_episode(
    font_path: Path,
    source_path: Path,
    style_forms: tuple[ContextualForm, ...],
    target_form: ContextualForm,
    device: Any,
    transform: Any,
) -> tuple[Any, Any, Any]:
    import torch

    style_images = torch.stack(
        [
            transform(
                _render_cached(str(font_path), form.presentation_codepoint)
            )
            for form in style_forms
        ]
    ).unsqueeze(0).to(device)
    content = (
        transform(
            _render_cached(str(source_path), target_form.presentation_codepoint)
        )
        .unsqueeze(0)
        .unsqueeze(0)
        .to(device)
    )
    target = (
        transform(
            _render_cached(str(font_path), target_form.presentation_codepoint)
        )
        .unsqueeze(0)
        .to(device)
    )
    return style_images, content, target


def _style_forms_for(
    font: LocalFont, form_name: str, target_codepoint: int | None = None
) -> tuple[ContextualForm, ...]:
    available = [
        form
        for form in _FORMS_BY_CATEGORY[form_name]
        if form.presentation_codepoint in font.form_codepoints
        and form.presentation_codepoint != target_codepoint
    ]
    if len(available) < _MIN_FORM_REFERENCE_IMAGES:
        return ()
    return tuple(available[:_STYLE_REFERENCE_COUNT])


def _select_validation_forms(
    fonts: list[LocalFont],
    anchor_codepoints: set[int],
    per_form: int,
) -> tuple[ContextualForm, ...]:
    available = set.intersection(*(set(font.form_codepoints) for font in fonts))
    available.intersection_update(anchor_codepoints)
    selected: list[ContextualForm] = []
    for form_name in _FORM_ORDER:
        category = [
            form
            for form in _FORMS_BY_CATEGORY[form_name]
            if form.presentation_codepoint in available
        ]
        if not category:
            raise ValueError(
                f"No shared {form_name} forms are available for held-out validation."
            )
        selected.extend(category[:per_form])
    return tuple(selected)


def _evaluate_joining(
    model: Any,
    fonts: list[LocalFont],
    forms: tuple[ContextualForm, ...],
    anchor_path: Path,
    device: Any,
    transform: Any,
) -> dict[str, Any]:
    import torch

    records: list[dict[str, Any]] = []
    model.eval()
    with torch.inference_mode():
        for font in fonts:
            for target_form in forms:
                codepoint = target_form.presentation_codepoint
                if codepoint not in font.form_codepoints:
                    continue
                style_forms = _style_forms_for(font, target_form.form, codepoint)
                if len(style_forms) < _MIN_FORM_REFERENCE_IMAGES:
                    continue
                style, content, target = _make_episode(
                    font.path,
                    anchor_path,
                    style_forms,
                    target_form,
                    device,
                    transform,
                )
                prediction = model.gen_from_style_char(style, content)
                l1 = torch.nn.functional.l1_loss(prediction, target).item()
                predicted_mask = prediction[0, 0].cpu().numpy() < 0
                target_mask = target[0, 0].cpu().numpy() < 0
                union = np.logical_or(predicted_mask, target_mask).sum()
                intersection = np.logical_and(predicted_mask, target_mask).sum()
                records.append(
                    {
                        "font": font.path.name,
                        "family": font.family,
                        "base_character": f"U+{target_form.base_codepoint:04X}",
                        "context_form": target_form.form,
                        "presentation_character": (
                            f"U+{target_form.presentation_codepoint:04X}"
                        ),
                        "l1": l1,
                        "iou": float(intersection / union) if union else 1.0,
                    }
                )
    if not records:
        raise ValueError("No contextual forms could be evaluated.")
    return {
        "mean_l1": float(np.mean([record["l1"] for record in records])),
        "mean_iou": float(np.mean([record["iou"] for record in records])),
        "form_count": len(records),
        "per_form": records,
    }


def run_joining_adaptation(
    fonts_dir: Path,
    workspace: Path,
    *,
    steps: int = 20,
    eval_every: int = 5,
    patience: int = 3,
    learning_rate: float = 1e-5,
    eval_per_form: int = 4,
    device_name: str | None = None,
    checkpoint_path: Path | None = None,
    seed: int = 2026,
) -> dict[str, Any]:
    import torch

    if steps < 1 or eval_every < 1 or patience < 1 or eval_per_form < 1:
        raise ValueError("steps, eval-every, patience, and eval-per-form must be positive.")
    if not math.isfinite(learning_rate) or learning_rate <= 0:
        raise ValueError("learning_rate must be a finite positive number.")
    fonts_dir = fonts_dir.expanduser().resolve()
    workspace = workspace.expanduser().resolve()
    fonts, skipped_fonts = _collect_local_fonts(fonts_dir)
    training_fonts, validation_fonts, validation_families = _split_by_family(fonts)
    if not _ARABIC_ANCHOR.is_file():
        raise FileNotFoundError(f"Arabic anchor font not found: {_ARABIC_ANCHOR}")
    if device_name is None:
        device_name = "cuda" if torch.cuda.is_available() else "cpu"
    if device_name == "cuda" and not torch.cuda.is_available():
        raise RuntimeError("CUDA was requested but is not available.")

    random.seed(seed)
    np.random.seed(seed)
    torch.manual_seed(seed)
    if device_name == "cuda":
        torch.cuda.manual_seed_all(seed)

    if checkpoint_path is None:
        prior_adaptation = (
            workspace
            / "runs"
            / "fewshot-adaptation"
            / "best_generator.pth"
        )
        checkpoint_path = (
            prior_adaptation
            if prior_adaptation.is_file()
            else _MXFONT_ROOT / "generator.pth"
        )
    checkpoint_path = checkpoint_path.expanduser().resolve()
    model, device, transform = _load_runtime(checkpoint_path, device_name)

    anchor = _read_local_font(_ARABIC_ANCHOR)
    validation_forms = _select_validation_forms(
        validation_fonts,
        set(anchor.form_codepoints),
        eval_per_form,
    )
    baseline = _evaluate_joining(
        model, validation_fonts, validation_forms, _ARABIC_ANCHOR, device, transform
    )
    best_score = _validation_score(baseline)
    best_state = {
        name: tensor.detach().cpu().clone()
        for name, tensor in model.state_dict().items()
    }
    run_dir = workspace / "runs" / "arabic-joining"
    run_dir.mkdir(parents=True, exist_ok=True)
    model_path = run_dir / "best_generator.pth"
    torch.save(best_state, model_path)

    eligible_training = [
        (font, form_name)
        for font in training_fonts
        for form_name in _FORM_ORDER
        if len(
            [
                form
                for form in _FORMS_BY_CATEGORY[form_name]
                if form.presentation_codepoint in font.form_codepoints
                and form.presentation_codepoint in anchor.form_codepoints
            ]
        )
        >= _MIN_FORM_REFERENCE_IMAGES + 1
    ]
    if not eligible_training:
        raise ValueError(
            "No training font provides enough Arabic forms for style references."
        )

    optimizer = torch.optim.Adam(model.parameters(), lr=learning_rate)
    best_optimizer_state = copy.deepcopy(optimizer.state_dict())
    history = [
        {
            "step": 0,
            "train_loss": None,
            "val_l1": baseline["mean_l1"],
            "val_iou": baseline["mean_iou"],
            "val_score": best_score,
            "reward": 0.0,
            "accepted": True,
        }
    ]
    no_improvement = 0
    started = time.monotonic()
    train_loss = float("nan")

    for step in range(1, steps + 1):
        font, form_name = random.choice(eligible_training)
        candidates = [
            form
            for form in _FORMS_BY_CATEGORY[form_name]
            if form.presentation_codepoint in font.form_codepoints
            and form.presentation_codepoint in anchor.form_codepoints
        ]
        target_form = random.choice(candidates)
        style_forms = tuple(
            random.sample(
                [
                    form
                    for form in candidates
                    if form.presentation_codepoint
                    != target_form.presentation_codepoint
                ],
                k=min(
                    _STYLE_REFERENCE_COUNT,
                    len(candidates) - 1,
                ),
            )
        )
        style, content, target = _make_episode(
            font.path,
            _ARABIC_ANCHOR,
            style_forms,
            target_form,
            device,
            transform,
        )
        model.train()
        optimizer.zero_grad(set_to_none=True)
        prediction = model.gen_from_style_char(style, content)
        pixel_loss = torch.nn.functional.l1_loss(prediction, target)
        horizontal_loss = torch.nn.functional.l1_loss(
            prediction[:, :, :, 1:] - prediction[:, :, :, :-1],
            target[:, :, :, 1:] - target[:, :, :, :-1],
        )
        vertical_loss = torch.nn.functional.l1_loss(
            prediction[:, :, 1:, :] - prediction[:, :, :-1, :],
            target[:, :, 1:, :] - target[:, :, :-1, :],
        )
        predicted_ink = ((1.0 - prediction) * 0.5).clamp(0.0, 1.0)
        target_ink = ((1.0 - target) * 0.5).clamp(0.0, 1.0)
        intersection = (predicted_ink * target_ink).sum(dim=(1, 2, 3))
        ink_mass = predicted_ink.sum(dim=(1, 2, 3)) + target_ink.sum(
            dim=(1, 2, 3)
        )
        soft_dice_loss = (
            1.0 - (2.0 * intersection + 1.0) / (ink_mass + 1.0)
        ).mean()
        loss = (
            pixel_loss
            + 0.25 * (horizontal_loss + vertical_loss)
            + 0.25 * soft_dice_loss
        )
        loss.backward()
        torch.nn.utils.clip_grad_norm_(model.parameters(), max_norm=1.0)
        optimizer.step()
        train_loss = float(loss.detach().item())

        if step % eval_every != 0 and step != steps:
            continue
        candidate = _evaluate_joining(
            model,
            validation_fonts,
            validation_forms,
            _ARABIC_ANCHOR,
            device,
            transform,
        )
        candidate_score = _validation_score(candidate)
        reward = best_score - candidate_score
        accepted = reward > 1e-5
        history.append(
            {
                "step": step,
                "train_loss": train_loss,
                "val_l1": candidate["mean_l1"],
                "val_iou": candidate["mean_iou"],
                "val_score": candidate_score,
                "reward": reward,
                "accepted": accepted,
            }
        )
        if accepted:
            best_score = candidate_score
            best_state = {
                name: tensor.detach().cpu().clone()
                for name, tensor in model.state_dict().items()
            }
            best_optimizer_state = copy.deepcopy(optimizer.state_dict())
            torch.save(best_state, model_path)
            no_improvement = 0
        else:
            no_improvement += 1
            model.load_state_dict(best_state)
            optimizer.load_state_dict(best_optimizer_state)
            for group in optimizer.param_groups:
                group["lr"] *= 0.5
            if no_improvement >= patience:
                break

    model.load_state_dict(best_state)
    final = _evaluate_joining(
        model,
        validation_fonts,
        validation_forms,
        _ARABIC_ANCHOR,
        device,
        transform,
    )
    report = {
        "model": "MX-Font Arabic contextual-form adaptation",
        "pretrained_checkpoint": str(checkpoint_path),
        "adapted_checkpoint": str(model_path),
        "device": str(device),
        "seed": seed,
        "requested_steps": steps,
        "completed_steps": history[-1]["step"],
        "learning_rate": learning_rate,
        "loss": (
            "L1 pixel + 0.25 * horizontal edge L1 + 0.25 * vertical edge L1 "
            "+ 0.25 * soft Dice"
        ),
        "reward": f"improvement in mean_l1 - {_IOU_SCORE_WEIGHT} * mean_iou",
        "training_fonts": [font.path.name for font in training_fonts],
        "validation_fonts": [font.path.name for font in validation_fonts],
        "validation_families": validation_families,
        "skipped_unreadable_fonts": skipped_fonts,
        "arabic_presentation_form_inventory": len(_CONTEXTUAL_FORMS),
        "training_form_categories": list(_FORM_ORDER),
        "validation_forms_per_category": eval_per_form,
        "baseline": baseline,
        "baseline_score": _validation_score(baseline),
        "best_validation": final,
        "best_validation_score": _validation_score(final),
        "improved_over_baseline": (
            _validation_score(final) < _validation_score(baseline) - 1e-5
        ),
        "history": history,
        "elapsed_seconds": round(time.monotonic() - started, 2),
        "method_note": (
            "Each training target is a Unicode Arabic presentation-form glyph "
            "(isolated, initial, medial, or final). Style references have the same "
            "joining position. Validation holds out whole font families. This "
            "learns contextual glyph appearance, not pair-specific cursive "
            "positioning and does not create an OpenType font or replace GSUB/GPOS."
        ),
    }
    (run_dir / "joining_adaptation_report.json").write_text(
        json.dumps(report, ensure_ascii=True, indent=2) + "\n",
        encoding="utf-8",
    )
    return report
