from pathlib import Path

from fontTools.ttLib import TTFont
from PIL import Image, ImageDraw

from arabic_font_engine.engine import ARABIC_LETTERS, shaped_glyph_names
from arabic_font_engine.four_glyph_experiment import build_four_glyph_prototype


def _make_source(path: Path, shape: str) -> None:
    image = Image.new("RGBA", (128, 128), (0, 0, 0, 0))
    draw = ImageDraw.Draw(image)
    if shape == "alef":
        draw.polygon([(53, 105), (67, 105), (72, 20), (58, 18)], fill="black")
    elif shape == "haa":
        draw.arc((20, 32, 108, 108), 0, 320, fill="black", width=18)
    elif shape == "meem":
        draw.ellipse((25, 30, 103, 105), fill="black")
        draw.ellipse((47, 49, 83, 87), fill=(0, 0, 0, 0))
    else:
        draw.arc((26, 22, 105, 105), 15, 260, fill="black", width=18)
    image.save(path)


def test_four_glyph_experiment_builds_a_shapable_but_synthetic_full_inventory(
    tmp_path: Path,
) -> None:
    sources = {}
    for name in ("alef", "haa", "meem", "dal"):
        source = tmp_path / f"{name}.png"
        _make_source(source, name)
        sources[name] = source

    font_path = tmp_path / "synthetic.ttf"
    atlas_path = tmp_path / "atlas.png"
    report_path = tmp_path / "references.json"
    built = build_four_glyph_prototype(
        sources,
        font_path,
        atlas_path=atlas_path,
        reference_report_path=report_path,
    )

    font = TTFont(font_path)
    cmap = font["cmap"].getcmap(3, 1).cmap
    assert set(ARABIC_LETTERS).issubset(cmap)
    assert 0x0623 in cmap
    assert "GSUB" in font
    assert set(ARABIC_LETTERS).issubset(built)
    assert ".notdef" not in shaped_glyph_names(font_path, "\u0623\u062d\u0645\u062f")
    assert atlas_path.is_file()
    assert report_path.is_file()
