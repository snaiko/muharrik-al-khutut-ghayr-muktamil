import json
import unicodedata
from pathlib import Path

import pytest
from fontTools import unicodedata as font_unicode
from fontTools.fontBuilder import FontBuilder
from fontTools.pens.ttGlyphPen import TTGlyphPen

from arabic_font_engine.mxfont_integration import (
    _ARABIC_LETTERS,
    prepare_dataset,
)
from arabic_font_engine.mxfont_adaptation import _validation_score
from arabic_font_engine.mxfont_joining import (
    _FORMS_BY_CATEGORY,
    _FORMS_BY_CODEPOINT,
    _split_by_family,
    _style_forms_for,
    arabic_presentation_forms,
    LocalFont,
)


def _build_test_font(path: Path, family: str) -> None:
    glyph_order = [".notdef"] + [f"glyph{index}" for index in range(len(_ARABIC_LETTERS))]
    builder = FontBuilder(1000, isTTF=True)
    builder.setupGlyphOrder(glyph_order)
    glyphs = {
        glyph_name: TTGlyphPen(None).glyph()
        for glyph_name in glyph_order
    }
    builder.setupGlyf(glyphs)
    builder.setupHorizontalMetrics(
        {glyph_name: (600, 0) for glyph_name in glyph_order}
    )
    builder.setupHorizontalHeader(ascent=800, descent=-200)
    builder.setupCharacterMap(
        {
            ord(char): glyph_order[index + 1]
            for index, char in enumerate(_ARABIC_LETTERS)
        }
    )
    builder.setupNameTable({"familyName": family, "styleName": "Regular"})
    builder.setupOS2()
    builder.setupPost()
    builder.setupMaxp()
    builder.save(path)


def test_arabic_font_data_is_split_by_family_and_configured(tmp_path: Path) -> None:
    fonts = tmp_path / "fonts"
    fonts.mkdir()
    for family in ("Alpha", "Beta", "Gamma", "Delta"):
        _build_test_font(fonts / f"{family}.ttf", family)

    workspace = tmp_path / "workspace"
    summary = prepare_dataset(fonts, workspace)

    assert len(summary["training_fonts"]) == 2
    assert len(summary["validation_fonts"]) == 2
    assert set(summary["training_fonts"]).isdisjoint(summary["validation_fonts"])
    assert len(summary["training_characters"]) == len(_ARABIC_LETTERS)

    config = json.loads(Path(summary["config"]).read_text(encoding="utf-8"))
    assert config["language"] == "ara"
    assert Path(config["dset"]["train"]["data_dir"]).name == "train"
    assert Path(config["dset"]["val"]["data_dir"]).name == "val"
    anchor = Path(config["dset"]["val"]["source_font"])
    assert anchor.name == "NotoNaskhArabic-wght.ttf"
    assert anchor.is_file()
    assert anchor.parent.name == "train"
    assert summary["training_anchor"] == anchor.name
    assert anchor.with_suffix(".txt").is_file()
    assert config["dset"]["val"]["n_ref"] + config["dset"]["val"]["n_gen"] <= len(
        summary["validation_characters"]
    )
    assert summary["content_anchor_license"] == "SIL Open Font License 1.1"

    decomposition = json.loads(
        (workspace / "arabic_decomposition.json").read_text(encoding="utf-8")
    )
    assert all(value == [char] for char, value in decomposition.items())


def test_arabic_character_inventory_excludes_marks_and_tatweel() -> None:
    assert all(unicodedata.category(char).startswith("L") for char in _ARABIC_LETTERS)
    assert all(font_unicode.script(char) == "Arab" for char in _ARABIC_LETTERS)
    assert all(
        font_unicode.normalize("NFC", char) == char for char in _ARABIC_LETTERS
    )
    assert "\u067e" in _ARABIC_LETTERS
    assert "\u06cc" in _ARABIC_LETTERS
    assert "\u0870" in _ARABIC_LETTERS
    assert "\u0640" not in _ARABIC_LETTERS
    assert "\u064e" not in _ARABIC_LETTERS
    assert "\ufb8f" not in _ARABIC_LETTERS


def test_preparation_does_not_overwrite_existing_workspace(tmp_path: Path) -> None:
    fonts = tmp_path / "fonts"
    fonts.mkdir()
    for family in ("Alpha", "Beta", "Gamma", "Delta"):
        _build_test_font(fonts / f"{family}.ttf", family)

    workspace = tmp_path / "workspace"
    workspace.mkdir()
    sentinel = workspace / "keep.txt"
    sentinel.write_text("keep", encoding="utf-8")

    with pytest.raises(ValueError, match="Workspace is not empty"):
        prepare_dataset(fonts, workspace)

    assert sentinel.read_text(encoding="utf-8") == "keep"


def test_validation_score_rewards_lower_error_and_higher_iou() -> None:
    baseline = {"mean_l1": 0.2, "mean_iou": 0.4}
    lower_error = {"mean_l1": 0.19, "mean_iou": 0.4}
    higher_iou = {"mean_l1": 0.2, "mean_iou": 0.44}

    assert _validation_score(lower_error) < _validation_score(baseline)
    assert _validation_score(higher_iou) < _validation_score(baseline)


def test_contextual_form_inventory_has_all_four_arabic_positions() -> None:
    forms = arabic_presentation_forms()

    assert set(_FORMS_BY_CATEGORY) == {"isol", "init", "medi", "fina"}
    assert len(forms) >= 100
    assert _FORMS_BY_CODEPOINT[0xFE91].base_codepoint == 0x0628
    assert _FORMS_BY_CODEPOINT[0xFE91].form == "init"
    assert _FORMS_BY_CODEPOINT[0xFE92].form == "medi"
    assert _FORMS_BY_CODEPOINT[0xFE90].form == "fina"


def test_context_style_references_exclude_target_form() -> None:
    initial_forms = _FORMS_BY_CATEGORY["init"]
    target = initial_forms[0]
    font = LocalFont(
        path=Path("test.ttf"),
        family="Test",
        form_codepoints=frozenset(
            form.presentation_codepoint for form in initial_forms
        ),
    )

    style_forms = _style_forms_for(font, "init", target.presentation_codepoint)

    assert len(style_forms) == 4
    assert target not in style_forms
    assert all(form.form == target.form for form in style_forms)


def test_contextual_train_validation_split_keeps_font_families_separate() -> None:
    codes = frozenset(_FORMS_BY_CODEPOINT)
    fonts = [
        LocalFont(Path(f"{family}.ttf"), family, codes)
        for family in ("Alpha", "Beta", "Gamma", "Delta")
    ]

    training_fonts, validation_fonts, validation_families = _split_by_family(fonts)

    assert len(training_fonts) == 3
    assert len(validation_fonts) == 1
    assert set(validation_families).isdisjoint(
        font.family.casefold() for font in training_fonts
    )
