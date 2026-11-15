from pathlib import Path

from fontTools.ttLib import TTFont
import numpy as np
import pytest
from fastapi.testclient import TestClient
from PIL import Image, ImageDraw
from shapely.geometry import MultiPolygon, Polygon

from arabic_font_engine.engine import ARABIC_LETTERS, AUTO_DERIVED_LETTERS, REQUIRED_IMAGE_LETTERS, BuildSettings, _derive_dot_family_shapes, _glyph_from_geometry, _image_geometry, build_font, build_font_from_form_images, build_font_from_vectors, required_arabic_form_keys, shaped_glyph_names, shaped_glyph_positions
from arabic_font_engine.api import app
from arabic_font_engine.evaluation import evaluate_glyph_image
from arabic_font_engine.preprocessing import normalize_glyph_images
from arabic_font_engine.reference_font import REFERENCE_FONT_FILENAME, REFERENCE_LICENSE_FILENAME, read_reference_font, read_reference_license


def _make_glyph(path: Path, *, offset: int = 0) -> None:
    image = Image.new("RGBA", (128, 128), (255, 255, 255, 255))
    draw = ImageDraw.Draw(image)
    draw.ellipse((28 + offset, 50, 86 + offset, 98), fill=(0, 0, 0, 255))
    image.save(path)


def _make_contextual_glyph(path: Path, *, variant: int) -> None:
    image = Image.new("RGBA", (128, 128), (255, 255, 255, 255))
    draw = ImageDraw.Draw(image)
    draw.ellipse((25, 45, 95, 95), fill=(0, 0, 0, 255))
    if variant:
        draw.rectangle((88, 55 + variant, 108, 65 + variant), fill=(0, 0, 0, 255))
    image.save(path)


def _make_ring(path: Path) -> None:
    image = Image.new("RGBA", (128, 128), (255, 255, 255, 255))
    draw = ImageDraw.Draw(image)
    draw.ellipse((20, 20, 108, 108), fill=(0, 0, 0, 255))
    draw.ellipse((48, 48, 80, 80), fill=(255, 255, 255, 255))
    image.save(path)


def _make_synthetic_curved_glyph(path: Path) -> None:
    """Create a deterministic curved stroke sample; this is not handwriting."""
    image = Image.new("L", (160, 160), 255)
    draw = ImageDraw.Draw(image)
    draw.line(
        [(28, 118), (45, 92), (49, 42), (82, 28), (115, 39), (127, 67), (112, 91), (88, 101), (63, 91)],
        fill=0,
        width=15,
        joint="curve",
    )
    draw.ellipse((98, 14, 112, 28), fill=0)
    image.save(path)


def test_builds_ttf_and_substitutes_contextual_forms(tmp_path: Path) -> None:
    glyph_dir = tmp_path / "glyphs"
    glyph_dir.mkdir()
    _make_glyph(glyph_dir / "0628.png")
    _make_glyph(glyph_dir / "0627.png", offset=4)
    output = tmp_path / "Arabic.ttf"

    built = build_font(glyph_dir, output, BuildSettings(), allow_incomplete=True)

    assert built == [0x0627, 0x0628]
    font = TTFont(output)
    assert font["cmap"].getcmap(3, 1).cmap[0x0628] == "uni0628"
    assert "GSUB" in font
    assert shaped_glyph_names(output, "بب") == ["uni0628.fina", "uni0628.init"]
    assert shaped_glyph_names(output, "با") == ["uni0627.fina", "uni0628.init"]
    assert shaped_glyph_names(output, "اب") == ["uni0628.isol", "uni0627.isol"]
    assert font["glyf"]["uni0628.init"].xMin <= 0
    assert font["glyf"]["uni0628.fina"].xMax >= font["hmtx"]["uni0628.fina"][0]
    assert "curs" not in {
        record.FeatureTag
        for record in font["GPOS"].table.FeatureList.FeatureRecord
    }

    connected = shaped_glyph_positions(output, "بب")
    disconnected = shaped_glyph_positions(output, "اب")
    assert [glyph.name for glyph in connected] == [
        "uni0628.fina",
        "uni0628.init",
    ]
    assert all(glyph.x_advance > 0 for glyph in connected)
    assert all(glyph.x_offset == 0 for glyph in connected + disconnected)

    tuned_output = tmp_path / "Arabic-tuned.ttf"
    build_font(glyph_dir, tuned_output, BuildSettings(), allow_incomplete=True, profiles={0x0628: {"left_connector_angle": -12}})
    tuned_font = TTFont(tuned_output)
    assert list(font["glyf"]["uni0628.init"].coordinates) != list(tuned_font["glyf"]["uni0628.init"].coordinates)


def test_builds_contextual_forms_from_separate_user_drawn_images(tmp_path: Path) -> None:
    glyph_dir = tmp_path / "contextual-glyphs"
    glyph_dir.mkdir()
    form_keys = {
        (0x0628, "isol"),
        (0x0628, "init"),
        (0x0628, "medi"),
        (0x0628, "fina"),
        (0x0627, "isol"),
        (0x0627, "fina"),
    }
    for index, (codepoint, form) in enumerate(sorted(form_keys)):
        _make_contextual_glyph(
            glyph_dir / f"{codepoint:04X}.{form}.png",
            variant=index,
        )

    output = tmp_path / "Arabic-contextual.ttf"
    built = build_font_from_form_images(
        glyph_dir,
        output,
        BuildSettings(),
        allow_incomplete=True,
    )

    assert built == [0x0627, 0x0628]
    assert shaped_glyph_names(output, "بب") == ["uni0628.fina", "uni0628.init"]
    font = TTFont(output)
    assert list(font["glyf"]["uni0628.init"].coordinates) != list(font["glyf"]["uni0628.isol"].coordinates)
    assert list(font["glyf"]["uni0628.medi"].coordinates) != list(font["glyf"]["uni0628.fina"].coordinates)
    assert "curs" not in {
        record.FeatureTag
        for record in font["GPOS"].table.FeatureList.FeatureRecord
    }
    assert font["glyf"]["uni0628.init"].xMin == 0
    assert font["glyf"]["uni0628.medi"].xMin == 0
    assert font["glyf"]["uni0628.medi"].xMax == font["hmtx"]["uni0628.medi"][0]
    assert font["glyf"]["uni0628.fina"].xMax == font["hmtx"]["uni0628.fina"][0]
    assert all(
        glyph.x_offset == 0
        for glyph in shaped_glyph_positions(output, "بب")
    )


def test_contextual_form_builder_rejects_missing_drawn_forms(tmp_path: Path) -> None:
    glyph_dir = tmp_path / "incomplete-contextual-glyphs"
    glyph_dir.mkdir()
    _make_contextual_glyph(glyph_dir / "0628.isol.png", variant=0)

    with pytest.raises(ValueError, match="Missing .* contextual glyph images"):
        build_font_from_form_images(glyph_dir, tmp_path / "incomplete.ttf")


def test_contextual_form_inventory_is_explicit_and_deduplicates_nonjoining_hamza() -> None:
    forms = required_arabic_form_keys()

    assert (0x0628, "isol") in forms
    assert {(0x0628, form) for form in ("init", "medi", "fina")}.issubset(forms)
    assert {(0x0627, form) for form in ("isol", "fina")}.issubset(forms)
    assert (0x0627, "init") not in forms
    assert {key for key in forms if key[0] == 0x0621} == {(0x0621, "isol")}


def test_connected_forms_use_compact_advances_without_changing_arabic_shaping(tmp_path: Path) -> None:
    vectors = {
        codepoint: [[(100, 100), (500, 100), (500, 600), (100, 600)]]
        for codepoint in ARABIC_LETTERS
    }
    compact_path = tmp_path / "compact-joins.ttf"
    legacy_path = tmp_path / "wide-joins.ttf"
    build_font_from_vectors(vectors, compact_path, BuildSettings(joining_side_bearing=24))
    build_font_from_vectors(vectors, legacy_path, BuildSettings(joining_side_bearing=70))

    compact_font = TTFont(compact_path)
    legacy_font = TTFont(legacy_path)
    assert compact_font["hmtx"]["uni0645.isol"][0] == legacy_font["hmtx"]["uni0645.isol"][0]
    assert compact_font["hmtx"]["uni0645.medi"][0] < legacy_font["hmtx"]["uni0645.medi"][0]
    assert compact_font["glyf"]["uni0645.medi"].xMax < legacy_font["glyf"]["uni0645.medi"].xMax
    assert shaped_glyph_names(compact_path, "أحمد") == [
        "uni062F.fina",
        "uni0645.medi",
        "uni062D.init",
        "uni0623.isol",
    ]


def test_extended_inventory_has_31_letters_and_includes_core_arabic_letters() -> None:
    assert len(ARABIC_LETTERS) == 31
    assert 0x0621 in ARABIC_LETTERS
    assert 0x0629 in ARABIC_LETTERS
    assert 0x0649 in ARABIC_LETTERS
    assert 0x064A in ARABIC_LETTERS


def test_dot_family_derivation_reuses_body_and_dot_geometry() -> None:
    body = Polygon([(100, 100), (500, 100), (500, 500), (100, 500)])
    dot = Polygon([(280, 40), (320, 40), (320, 80), (280, 80)])
    result = _derive_dot_family_shapes({0x0628: (MultiPolygon([body, dot]), 600)}, BuildSettings())

    assert len(REQUIRED_IMAGE_LETTERS) == 21
    assert len(AUTO_DERIVED_LETTERS) == 10
    assert REQUIRED_IMAGE_LETTERS | AUTO_DERIVED_LETTERS == set(ARABIC_LETTERS)
    assert {0x062A, 0x062B}.issubset(result)
    assert result[0x0628] == (MultiPolygon([body, dot]), 600)
    assert result[0x062A][0].bounds[3] > body.bounds[3]
    assert result[0x062B][0].bounds[3] > result[0x062A][0].bounds[3]


def test_dot_family_derivation_rejects_attached_or_missing_dots() -> None:
    body = Polygon([(100, 100), (500, 100), (500, 500), (100, 500)])
    try:
        _derive_dot_family_shapes({0x0628: (body, 600)}, BuildSettings())
    except ValueError as error:
        assert "نقاط الحرف منفصلة" in str(error)
    else:
        raise AssertionError("ambiguous glyphs must not silently produce derived letters")


def test_vectorization_preserves_counters(tmp_path: Path) -> None:
    image_path = tmp_path / "ring.png"
    _make_ring(image_path)
    geometry, _ = _image_geometry(image_path, BuildSettings(), (128, 128))
    polygons = [geometry] if isinstance(geometry, Polygon) else list(geometry.geoms)
    assert isinstance(geometry, (Polygon, MultiPolygon))
    assert sum(len(polygon.interiors) for polygon in polygons) == 1


def test_true_type_outlines_curve_smooth_spans_and_keep_sharp_corners() -> None:
    outline = Polygon([
        (0, 0), (100, 0), (100, 20), (98, 35), (92, 50), (82, 62),
        (68, 70), (50, 73), (32, 70), (18, 62), (8, 50), (2, 35), (0, 20),
    ])

    glyph = _glyph_from_geometry(outline)
    coordinates, _, flags = glyph.getCoordinates(None)
    on_curve = {
        tuple(coordinates[index])
        for index, flag in enumerate(flags)
        if flag & 1
    }
    off_curve_count = sum(not (flag & 1) for flag in flags)

    assert off_curve_count > 0
    assert {(0, 0), (100, 0)}.issubset(on_curve)


def test_solid_black_images_are_rejected_before_normalization_or_tracing(tmp_path: Path) -> None:
    image_path = tmp_path / "0628.png"
    Image.new("RGB", (128, 128), "black").save(image_path)

    for operation in (
        lambda: normalize_glyph_images([(image_path.name, image_path.read_bytes())], BuildSettings().threshold),
        lambda: _image_geometry(image_path, BuildSettings(), (128, 128)),
    ):
        try:
            operation()
        except ValueError as error:
            assert "داكنة بالكامل" in str(error)
        else:
            raise AssertionError("solid-black images must not be accepted as glyph outlines")


def test_transparent_canvas_is_composited_to_white_without_losing_ink() -> None:
    from io import BytesIO

    image = Image.new("RGBA", (100, 100), (0, 0, 0, 0))
    ImageDraw.Draw(image).line((20, 70, 50, 20, 80, 70), fill=(0, 0, 0, 255), width=8)
    payload = BytesIO()
    image.save(payload, format="PNG")

    normalized = normalize_glyph_images([("0628.png", payload.getvalue())], BuildSettings().threshold)["0628.png"]
    pixels = np.asarray(normalized.convert("L"))

    assert pixels[0, 0] == 255
    assert np.count_nonzero(pixels < BuildSettings().threshold) > 0


def test_evaluation_reports_accuracy_and_outline_complexity(tmp_path: Path) -> None:
    image_path = tmp_path / "0628.png"
    _make_ring(image_path)
    results = evaluate_glyph_image(image_path, [4.0, 32.0])

    assert len(results) == 2
    assert all(0 <= result["iou"] <= 1 for result in results)
    assert results[0]["iou"] > 0.95
    assert all(result["xor_pixels"] >= 0 for result in results)
    assert all(result["mean_symmetric_chamfer_px"] >= 0 for result in results)
    assert results[0]["outline_points"] > results[1]["outline_points"]


def test_curved_glyph_simplification_regression_is_stable(tmp_path: Path) -> None:
    image_path = tmp_path / "synthetic-curved-glyph.png"
    _make_synthetic_curved_glyph(image_path)
    tolerances = [0.75, 1.25, 2.0, 4.0, 8.0]

    results = evaluate_glyph_image(image_path, tolerances)
    repeated_results = evaluate_glyph_image(image_path, tolerances)

    assert results == repeated_results
    assert [result["tolerance"] for result in results] == tolerances
    assert results[0]["iou"] >= 0.99
    assert results[2]["iou"] >= 0.98
    assert 0.93 <= results[3]["iou"] <= 0.96
    assert results[3]["mean_symmetric_chamfer_px"] < 1.0
    assert all(
        results[index]["iou"] > results[index + 1]["iou"]
        for index in range(len(results) - 1)
    )
    assert all(
        results[index]["outline_points"] > results[index + 1]["outline_points"]
        for index in range(len(results) - 1)
    )


def test_evaluation_uses_same_batch_normalization_as_build(tmp_path: Path) -> None:
    target = tmp_path / "0628.png"
    context = tmp_path / "0627.png"
    _make_glyph(target)
    _make_glyph(context, offset=12)
    uploads = [(path.name, path.read_bytes()) for path in (target, context)]
    expected = normalize_glyph_images(uploads, BuildSettings().threshold)[target.name]
    expected_pixels = np.asarray(expected.convert("L"))

    result = evaluate_glyph_image(
        target,
        [4.0],
        normalization_context=[target, context],
    )

    assert len(result) == 1
    assert expected_pixels.shape == (512, 512)
    assert np.where(expected_pixels < BuildSettings().threshold)[0].max() == 399


def test_complete_inventory_is_required_by_default(tmp_path: Path) -> None:
    _make_glyph(tmp_path / "0628.png")
    try:
        build_font(tmp_path, tmp_path / "Arabic.ttf")
    except ValueError as error:
        assert "Missing" in str(error)
    else:
        raise AssertionError("a partial alphabet must not be reported as a complete font")


def test_local_api_builds_ttf_from_labeled_arabic_images() -> None:
    import io

    files = []
    family_dots = {
        0x0628: ("below", 1), 0x062C: ("below", 1), 0x0630: ("above", 1),
        0x0632: ("above", 1), 0x0634: ("above", 3), 0x0636: ("above", 1),
        0x0638: ("above", 1), 0x063A: ("above", 1),
    }
    for index, codepoint in enumerate(sorted(REQUIRED_IMAGE_LETTERS)):
        size = 128 + index
        image = Image.new("RGBA", (size, size), (255, 255, 255, 255))
        draw = ImageDraw.Draw(image)
        draw.ellipse((size // 4, size * 2 // 5, size * 3 // 4, size * 4 // 5), fill=(0, 0, 0, 255))
        dot_side, dot_count = family_dots.get(codepoint, ("above", 0))
        for dot_index in range(dot_count):
            center_x = size // 2 + (dot_index - (dot_count - 1) / 2) * (size // 9)
            center_y = size // 4 if dot_side == "above" else size * 9 // 10
            draw.ellipse((center_x - 4, center_y - 4, center_x + 4, center_y + 4), fill=(0, 0, 0, 255))
        payload = io.BytesIO()
        image.save(payload, format="PNG")
        files.append(("glyphs", (f"{codepoint:04X}.png", payload.getvalue(), "image/png")))

    response = TestClient(app).post("/api/build-font", files=files, data={"font_name": "Test Arabic", "threshold": "160"})
    assert response.status_code == 200
    assert response.content[:4] == b"\x00\x01\x00\x00"
    font = TTFont(io.BytesIO(response.content))
    assert font["name"].getDebugName(1) == "Test Arabic"
    assert "GSUB" in font
    cmap = font["cmap"].getcmap(3, 1).cmap
    assert set(ARABIC_LETTERS).issubset(cmap)

    black = io.BytesIO()
    Image.new("RGB", (128, 128), "black").save(black, format="PNG")
    invalid_files = list(files)
    filename = invalid_files[0][1][0]
    invalid_files[0] = ("glyphs", (filename, black.getvalue(), "image/png"))
    invalid_response = TestClient(app).post(
        "/api/build-font",
        files=invalid_files,
        data={"font_name": "Invalid Arabic", "threshold": "160"},
    )
    assert invalid_response.status_code == 422
    assert "داكنة بالكامل" in invalid_response.json()["detail"]


def test_stage_two_adds_marks_gpos_and_lam_alef_ligature(tmp_path: Path) -> None:
    vectors = {codepoint: [[(100, 100), (500, 100), (500, 600), (100, 600)]] for codepoint in ARABIC_LETTERS}
    output = tmp_path / "stage2.ttf"
    build_font_from_vectors(vectors, output)
    font = TTFont(output)
    names = font.getGlyphOrder()
    assert "uni064E" in names
    assert "lamalef" in names
    assert "GPOS" in font and "GSUB" in font
    gpos_tags = {record.FeatureTag for record in font["GPOS"].table.FeatureList.FeatureRecord}
    gsub_tags = {record.FeatureTag for record in font["GSUB"].table.FeatureList.FeatureRecord}
    assert "mark" in gpos_tags and "mkmk" in gpos_tags
    assert "liga" in gsub_tags and "rlig" in gsub_tags
    assert shaped_glyph_names(output, "لا") == ["lamalef"]
    assert shaped_glyph_names(output, "سلام") == [
        "uni0645.isol",
        "lamalef",
        "uni0633.init",
    ]
    assert font["glyf"]["lamalef"].xMax >= font["hmtx"]["lamalef"][0]
    assert all(
        glyph.x_offset == 0
        for glyph in shaped_glyph_positions(output, "سلام")
    )
    assert shaped_glyph_names(output, "لأ") == ["lamalefhamzaabove"]
    assert shaped_glyph_names(output, "لإ") == ["lamalefhamzabelow"]
    assert shaped_glyph_names(output, "لآ") == ["lamalefmadda"]
    assert shaped_glyph_names(output, "بَ") == ["uni064E", "uni0628.isol"]


def test_common_hamza_carriers_are_composed_and_contextually_shaped(tmp_path: Path) -> None:
    vectors = {codepoint: [[(100, 100), (500, 100), (500, 600), (100, 600)]] for codepoint in ARABIC_LETTERS}
    output = tmp_path / "Arabic-compositions.ttf"
    build_font_from_vectors(vectors, output)

    font = TTFont(output)
    cmap = font["cmap"].getcmap(3, 1).cmap
    assert {0x0622, 0x0623, 0x0624, 0x0625, 0x0626}.issubset(cmap)
    assert font["glyf"]["uni0623"].yMax > font["glyf"]["uni0627"].yMax
    assert font["glyf"]["uni0625"].yMin < font["glyf"]["uni0627"].yMin
    assert font["glyf"]["uni0624"].yMax > font["glyf"]["uni0648"].yMax
    assert font["glyf"]["uni0626"].yMax > font["glyf"]["uni064A"].yMax
    assert font["hhea"].ascent >= font["glyf"]["uni0623"].yMax
    assert font["OS/2"].usWinAscent >= font["glyf"]["uni0623"].yMax
    assert shaped_glyph_names(output, "لأ") == ["lamalefhamzaabove"]
    assert shaped_glyph_names(output, "بئ") == ["uni0626.fina", "uni0628.init"]
    assert shaped_glyph_names(output, "بيى") == ["uni0649.fina", "uni064A.medi", "uni0628.init"]


def test_health_reports_hamza_composition_capability() -> None:
    response = TestClient(app).get("/api/health")
    assert response.status_code == 200
    assert {"arabic-31", "arabic-manual-contextual-forms", "arabic-hamza-composition", "arabic-dot-families", "noto-naskh-arabic-reference"}.issubset(response.json()["capabilities"])


def test_contextual_image_endpoint_accepts_form_filename_and_reports_missing_forms() -> None:
    import io

    image = Image.new("RGB", (128, 128), "white")
    ImageDraw.Draw(image).ellipse((20, 20, 90, 90), fill="black")
    payload = io.BytesIO()
    image.save(payload, format="PNG")
    response = TestClient(app).post(
        "/api/build-font-contextual",
        files=[("glyphs", ("0628.isol.png", payload.getvalue(), "image/png"))],
    )

    assert response.status_code == 422
    assert "Missing" in response.json()["detail"]


def test_contextual_image_endpoint_builds_complete_manual_form_font() -> None:
    import io

    uploads = []
    for index, (codepoint, form) in enumerate(sorted(required_arabic_form_keys())):
        image = Image.new("RGB", (128, 128), "white")
        draw = ImageDraw.Draw(image)
        draw.ellipse((25, 45, 95, 95), fill="black")
        if index % 3:
            draw.rectangle((88, 55 + index % 8, 108, 65 + index % 8), fill="black")
        payload = io.BytesIO()
        image.save(payload, format="PNG")
        uploads.append(
            ("glyphs", (f"{codepoint:04X}.{form}.png", payload.getvalue(), "image/png"))
        )

    response = TestClient(app).post(
        "/api/build-font-contextual",
        files=uploads,
        data={"font_name": "Manual Arabic Forms"},
    )

    assert response.status_code == 200
    font = TTFont(io.BytesIO(response.content))
    assert font["name"].getDebugName(1) == "Manual Arabic Forms"
    assert "GSUB" in font


def test_bundled_noto_reference_font_is_licensed_and_shapes_arabic(tmp_path: Path) -> None:
    payload = read_reference_font()
    output = tmp_path / REFERENCE_FONT_FILENAME
    output.write_bytes(payload)

    font = TTFont(output)
    cmap = font["cmap"].getcmap(3, 1).cmap
    shaped = shaped_glyph_names(output, "أحمد")

    assert font["name"].getDebugName(1) == "Noto Naskh Arabic"
    assert all(codepoint in cmap for codepoint in (0x0627, 0x062D, 0x0645, 0x062F, 0x0654))
    assert shaped == ["uni062F.fina", "uni0645.medi", "uni062D.init", "uni0654", "uni0627"]
    assert b"SIL OPEN FONT LICENSE Version 1.1" in read_reference_license()


def test_reference_font_endpoint_serves_the_bundled_ttf() -> None:
    response = TestClient(app).get("/api/reference-font")

    assert response.status_code == 200
    assert response.headers["content-type"] == "font/ttf"
    assert REFERENCE_FONT_FILENAME in response.headers["content-disposition"]
    assert response.content == read_reference_font()


def test_reference_font_license_endpoint_serves_matching_license() -> None:
    response = TestClient(app).get("/api/reference-font/license")

    assert response.status_code == 200
    assert REFERENCE_LICENSE_FILENAME in response.headers["content-disposition"]
    assert response.content == read_reference_license()
