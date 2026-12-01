from __future__ import annotations

import hashlib
import json
from pathlib import Path

import pytest
from PIL import Image, ImageDraw

from arabic_font_engine.mxfont_contextual_adapter import (
    prepare_mxfont_contextual_episodes,
    _validate_rights,
)
from arabic_font_engine.mxfont_contextual_training import (
    ContextualEpisodeDataset,
    _ink_aware_pixel_loss,
    _per_sample_image_metrics,
    _soft_dice_loss,
    _validation_score as _contextual_validation_score,
    run_contextual_adaptation,
)


def _write_png(path: Path, size: tuple[int, int], seed: int) -> str:
    path.parent.mkdir(parents=True, exist_ok=True)
    image = Image.new("L", size, 255)
    ImageDraw.Draw(image).line((5, 5 + seed % 8, size[0] - 6, size[1] - 6), fill=0, width=3)
    image.save(path)
    return hashlib.sha256(path.read_bytes()).hexdigest()


def _write_jsonl(path: Path, rows: list[dict]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        "".join(json.dumps(row, ensure_ascii=True) + "\n" for row in rows),
        encoding="utf-8",
    )


def _episode(
    data_root: Path,
    *,
    family: str,
    font_hash: str,
    split: str,
    image_id: int,
) -> dict:
    target_path = f"images/{font_hash[:12]}/dual_joining_chain/cluster_{image_id:04}.png"
    target_hash = _write_png(
        data_root / "contextual_glyph_crops" / target_path,
        (160, 160),
        image_id,
    )
    target = {
        "image": target_path,
        "image_sha256": target_hash,
        "font_sha256": font_hash,
        "family": family,
        "split": split,
        "case_id": "dual_joining_chain",
        "source_text": "\u0628\u0628\u0628",
        "logical_start": 1,
        "logical_end": 2,
        "logical_text": "\u0628",
        "logical_codepoints": ["U+0628"],
        "nonrendering_source_codepoints": [],
        "glyph_ids": [100 + image_id],
        "glyph_count": 1,
        "direction": "rtl",
        "script": "Arab",
        "language": "ar",
        "features": ["rlig", "calt"],
        "renderer": "HarfBuzz",
        "cluster_is_multi_codepoint": False,
    }
    references = []
    for index, codepoint in enumerate(("U+0623", "U+0624", "U+0625", "U+0626")):
        relative = f"images/{family}/{font_hash[:12]}/{codepoint.replace('+', '')}.png"
        digest = _write_png(
            data_root / "glyph_crops" / relative,
            (128, 128),
            image_id + index + 10,
        )
        references.append(
            {
                "image": relative,
                "image_sha256": digest,
                "font_sha256": font_hash,
                "family": family,
                "split": split,
                "codepoint": codepoint,
            }
        )
    return {
        "schema_version": 1,
        "episode_id": f"episode-{family}-{image_id}",
        "font_sha256": font_hash,
        "family": family,
        "split": split,
        "target": target,
        "target_image_sha256": target_hash,
        "style_references": references,
    }


@pytest.fixture
def handoff(tmp_path: Path) -> tuple[Path, list[dict]]:
    root = tmp_path / "handoff"
    data_root = root / "data"
    families = [
        ("family-a", "a" * 64, "train", 1),
        ("family-a", "g" * 64, "train", 7),
        ("family-b", "b" * 64, "train", 2),
        ("family-c", "c" * 64, "train", 8),
        ("family-d", "d" * 64, "validation", 3),
        ("family-e", "e" * 64, "validation", 4),
        ("family-f", "f" * 64, "test", 5),
        ("family-g", "h" * 64, "test", 6),
    ]
    rows = [
        _episode(
            data_root,
            family=family,
            font_hash=font_hash,
            split=split,
            image_id=image_id,
        )
        for family, font_hash, split, image_id in families
    ]
    rights = {
        "policy": {
            "status": "CONDITIONAL_OFL_1_1_APPROVAL",
            "source_license": "SIL Open Font License 1.1",
        },
        "fonts": [
            {
                "sha256": font_hash,
                "family_id": family,
                "ml_training_allowed": True,
                "review_status": "approved",
            }
            for family, font_hash, _, _ in families
        ],
    }
    (data_root / "manifests").mkdir(parents=True)
    (data_root / "manifests" / "font_rights.json").write_text(
        json.dumps(rights),
        encoding="utf-8",
    )
    preflight = {
        "status": "PASS",
        "training_performed": False,
        "optimizer_created": False,
        "backward_pass_performed": False,
        "weights_updated": False,
        "checkpoint_created": False,
    }
    (data_root / "contextual_style_episodes").mkdir(parents=True)
    (data_root / "contextual_style_episodes" / "preflight.json").write_text(
        json.dumps(preflight),
        encoding="utf-8",
    )
    for split in ("train", "validation", "test"):
        _write_jsonl(
            data_root / "contextual_style_episodes" / f"{split}.jsonl",
            [row for row in rows if row["split"] == split],
        )
    return root, rows


def test_prepare_pairs_same_context_from_a_different_family_and_split(
    handoff: tuple[Path, list[dict]],
    tmp_path: Path,
) -> None:
    root, _ = handoff
    output = tmp_path / "adapted"

    report = prepare_mxfont_contextual_episodes(root, output)

    assert report["episode_counts"] == {"train": 4, "validation": 2, "test": 2}
    assert report["training_performed"] is False
    assert report["native_mxfont_trainer_ready"] is False
    for split in ("train", "validation", "test"):
        records = [
            json.loads(line)
            for line in (output / f"{split}.jsonl").read_text(encoding="utf-8").splitlines()
        ]
        assert len(records) == (4 if split == "train" else 2)
        for record in records:
            assert len(record["style_images"]) == 4
            assert len(record["content_images"]) == (
                2 if split == "train" else 1
            )
            content_families = [
                content["family"] for content in record["content_images"]
            ]
            assert len(content_families) == len(set(content_families))
            content = record["content_images"][0]
            assert content["family"] != record["target_family"]
            assert content["font_sha256"] != record["target_font_sha256"]
            assert record["context"]["source_text"] == "\u0628\u0628\u0628"


def test_prepare_quarantines_episodes_without_cross_family_content(
    handoff: tuple[Path, list[dict]],
    tmp_path: Path,
) -> None:
    root, rows = handoff
    data_root = root / "data"
    train_rows = [rows[0]]
    _write_jsonl(
        data_root / "contextual_style_episodes" / "train.jsonl",
        train_rows,
    )
    output = tmp_path / "adapted"

    report = prepare_mxfont_contextual_episodes(root, output)

    assert report["episode_counts"]["train"] == 0
    assert report["splits"]["train"]["missing_cross_family_content"] == 1
    skipped = (output / "skipped.jsonl").read_text(encoding="utf-8")
    assert "no same-context content image from another family" in skipped


def test_prepare_fails_closed_on_modified_target_image(
    handoff: tuple[Path, list[dict]],
    tmp_path: Path,
) -> None:
    root, rows = handoff
    first = rows[0]
    target_path = (
        root
        / "data"
        / "contextual_glyph_crops"
        / first["target"]["image"]
    )
    Image.new("L", (160, 160), 255).save(target_path)

    with pytest.raises(ValueError, match="SHA-256 mismatch"):
        prepare_mxfont_contextual_episodes(root, tmp_path / "adapted")


def test_prepare_refuses_to_write_inside_source_data(
    handoff: tuple[Path, list[dict]],
) -> None:
    root, _ = handoff

    with pytest.raises(ValueError, match="must not be inside the source data"):
        prepare_mxfont_contextual_episodes(root, root / "data" / "converted")


def test_contextual_dataset_produces_mxfont_generator_inputs(
    handoff: tuple[Path, list[dict]],
    tmp_path: Path,
) -> None:
    pytest.importorskip("torch")
    root, _ = handoff
    data_root = root / "data"
    prepared = tmp_path / "prepared"
    prepare_mxfont_contextual_episodes(root, prepared)
    dataset = ContextualEpisodeDataset(
        prepared,
        data_root,
        "train",
        random_content=False,
        approved_fonts=_validate_rights(data_root),
    )

    sample = dataset[0]

    assert tuple(sample["style_images"].shape) == (4, 1, 128, 128)
    assert tuple(sample["content_image"].shape) == (1, 128, 128)
    assert tuple(sample["target_image"].shape) == (1, 128, 128)
    assert sample["style_images"].min() >= -1
    assert sample["style_images"].max() <= 1


def test_ink_aware_pixel_loss_weights_foreground_errors_more_than_background() -> None:
    torch = pytest.importorskip("torch")
    target = torch.tensor([[[[-1.0, 1.0], [1.0, 1.0]]]])
    foreground_error = target.clone()
    foreground_error[0, 0, 0, 0] = 0.5
    background_error = target.clone()
    background_error[0, 0, 0, 1] = -0.5

    assert _ink_aware_pixel_loss(foreground_error, target).item() == pytest.approx(
        4 * _ink_aware_pixel_loss(background_error, target).item()
    )


def test_soft_dice_and_foreground_metrics_detect_missing_ink() -> None:
    torch = pytest.importorskip("torch")
    target = torch.tensor([[[[-1.0, 1.0], [1.0, 1.0]]]])

    assert _soft_dice_loss(target, target).item() == pytest.approx(0.0)
    missing_ink = torch.ones_like(target)
    assert _soft_dice_loss(missing_ink, target).item() > 0.0
    metrics = _per_sample_image_metrics(missing_ink, target)
    assert metrics["iou"].item() == 0.0
    assert metrics["dice"].item() == 0.0
    assert metrics["foreground_l1"].item() == pytest.approx(2.0)
    assert metrics["background_l1"].item() == pytest.approx(0.0)


def test_contextual_validation_score_uses_foreground_l1_and_iou() -> None:
    baseline = {"mean_foreground_l1": 0.2, "mean_iou": 0.4}
    lower_foreground_error = {"mean_foreground_l1": 0.19, "mean_iou": 0.4}
    higher_iou = {"mean_foreground_l1": 0.2, "mean_iou": 0.44}

    assert _contextual_validation_score(lower_foreground_error) < (
        _contextual_validation_score(baseline)
    )
    assert _contextual_validation_score(higher_iou) < (
        _contextual_validation_score(baseline)
    )


def test_contextual_training_does_not_promote_a_no_gain_checkpoint(
    handoff: tuple[Path, list[dict]],
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    torch = pytest.importorskip("torch")
    import arabic_font_engine.mxfont_adaptation as adaptation

    root, _ = handoff
    prepared = tmp_path / "prepared"
    prepare_mxfont_contextual_episodes(root, prepared)
    checkpoint = tmp_path / "source.pth"
    checkpoint.write_bytes(b"test checkpoint")

    class NoOpGenerator(torch.nn.Module):
        def __init__(self) -> None:
            super().__init__()
            self.parameter = torch.nn.Parameter(torch.tensor(0.0))

        def gen_from_style_char(self, style_images, content_images):
            return content_images[:, 0] + self.parameter * 0

    model = NoOpGenerator()
    monkeypatch.setattr(
        adaptation,
        "_load_runtime",
        lambda checkpoint_path, device_name: (
            model,
            torch.device("cpu"),
            None,
        ),
    )

    output = tmp_path / "training"
    report = run_contextual_adaptation(
        root,
        prepared,
        output,
        checkpoint_path=checkpoint,
        steps=1,
        eval_every=1,
        patience=1,
        device_name="cpu",
    )

    assert report["training_performed"] is True
    assert report["completed_steps"] == 1
    assert report["status"] == "NO_VALIDATION_GAIN"
    assert report["checkpoint_saved"] is False
    assert not (output / "adapted_generator.pth").exists()
    assert report["test_used_for_selection"] is False
    assert report["source_test"] == report["selected_test"]
    assert (
        report["baseline_validation"]["mean_foreground_l1"]
        == report["content_baseline_validation"]["mean_foreground_l1"]
    )
    assert report["source_test"] == report["content_baseline_test"]
    assert (output / "validation_visual_comparison.png").is_file()
    assert (output / "test_visual_comparison.png").is_file()
