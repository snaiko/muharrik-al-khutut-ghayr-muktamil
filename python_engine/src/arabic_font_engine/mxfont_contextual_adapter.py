from __future__ import annotations

import argparse
import hashlib
import json
from collections import defaultdict
from pathlib import Path, PurePosixPath
from typing import Any


_SPLITS = ("train", "validation", "test")
_SCHEMA = "glyphforge-mxfont-contextual-episode"
_VERSION = 1
_MAX_CONTENT_REFERENCES = 3


def _read_json(path: Path) -> dict[str, Any]:
    try:
        value = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as error:
        raise ValueError(f"Unable to read JSON file {path}: {error}") from error
    if not isinstance(value, dict):
        raise ValueError(f"Expected a JSON object in {path}.")
    return value


def _read_jsonl(path: Path) -> list[dict[str, Any]]:
    try:
        lines = path.read_text(encoding="utf-8").splitlines()
    except OSError as error:
        raise ValueError(f"Unable to read episode file {path}: {error}") from error
    rows: list[dict[str, Any]] = []
    for line_number, line in enumerate(lines, start=1):
        if not line.strip():
            continue
        try:
            row = json.loads(line)
        except json.JSONDecodeError as error:
            raise ValueError(f"{path}:{line_number}: invalid JSON: {error}") from error
        if not isinstance(row, dict):
            raise ValueError(f"{path}:{line_number}: expected a JSON object.")
        rows.append(row)
    return rows


def _atomic_write(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(path.name + ".tmp")
    try:
        temporary.write_text(text, encoding="utf-8", newline="\n")
        temporary.replace(path)
    finally:
        temporary.unlink(missing_ok=True)


def _sha256(path: Path, cache: dict[Path, str]) -> str:
    resolved = path.resolve()
    if resolved not in cache:
        digest = hashlib.sha256()
        with resolved.open("rb") as stream:
            for block in iter(lambda: stream.read(1024 * 1024), b""):
                digest.update(block)
        cache[resolved] = digest.hexdigest()
    return cache[resolved]


def _resolve_asset(root: Path, relative_path: str) -> Path:
    if not isinstance(relative_path, str) or not relative_path:
        raise ValueError("An asset path is missing.")
    posix_path = PurePosixPath(relative_path)
    if posix_path.is_absolute() or "\\" in relative_path or ".." in posix_path.parts:
        raise ValueError(f"Unsafe asset path: {relative_path}")
    path = (root / Path(*posix_path.parts)).resolve()
    try:
        path.relative_to(root.resolve())
    except ValueError as error:
        raise ValueError(f"Asset path escapes its root: {relative_path}") from error
    if not path.is_file():
        raise FileNotFoundError(f"Dataset asset does not exist: {path}")
    return path


def _validate_png(
    path: Path,
    expected_hash: str,
    expected_size: tuple[int, int],
    hash_cache: dict[Path, str],
) -> None:
    if _sha256(path, hash_cache) != expected_hash:
        raise ValueError(f"SHA-256 mismatch for dataset image: {path}")
    try:
        from PIL import Image

        with Image.open(path) as image:
            if image.format != "PNG":
                raise ValueError(f"Dataset image is not PNG: {path}")
            if image.size != expected_size:
                raise ValueError(
                    f"Unexpected image size for {path}: {image.size}, "
                    f"expected {expected_size}."
                )
            image.verify()
        with Image.open(path) as image:
            extrema = image.convert("L").getextrema()
            if extrema is None or extrema[0] == 255:
                raise ValueError(f"Dataset image contains no visible ink: {path}")
    except (OSError, SyntaxError, RuntimeError) as error:
        raise ValueError(f"Unable to decode dataset PNG {path}: {error}") from error


def _context_key(row: dict[str, Any]) -> tuple[Any, ...]:
    target = row.get("target")
    if not isinstance(target, dict):
        raise ValueError("Episode is missing its target metadata.")
    required = (
        "case_id",
        "source_text",
        "logical_start",
        "logical_end",
        "logical_text",
        "logical_codepoints",
        "glyph_count",
        "direction",
        "script",
        "language",
        "features",
    )
    missing = [key for key in required if key not in target]
    if missing:
        raise ValueError(f"Target metadata is missing fields: {', '.join(missing)}")
    return tuple(
        json.dumps(target[key], ensure_ascii=True, sort_keys=True)
        for key in required
    )


def _validate_preflight(data_root: Path) -> dict[str, Any]:
    preflight_path = data_root / "contextual_style_episodes" / "preflight.json"
    preflight = _read_json(preflight_path)
    if preflight.get("status") != "PASS":
        raise ValueError("The published dataset preflight did not pass.")
    for key in (
        "training_performed",
        "optimizer_created",
        "backward_pass_performed",
        "weights_updated",
        "checkpoint_created",
    ):
        if preflight.get(key) is not False:
            raise ValueError(f"Dataset preflight has an unexpected {key} value.")
    return preflight


def _validate_rights(data_root: Path) -> dict[str, str]:
    manifest = _read_json(data_root / "manifests" / "font_rights.json")
    policy = manifest.get("policy", {})
    if (
        policy.get("status") != "CONDITIONAL_OFL_1_1_APPROVAL"
        or policy.get("source_license") != "SIL Open Font License 1.1"
    ):
        raise ValueError("The font rights manifest does not match the approved OFL policy.")
    fonts = manifest.get("fonts")
    if not isinstance(fonts, list) or not fonts:
        raise ValueError("The font rights manifest has no font records.")
    approved: dict[str, str] = {}
    for font in fonts:
        if not isinstance(font, dict):
            raise ValueError("The font rights manifest contains an invalid record.")
        digest = font.get("sha256")
        family = font.get("family_id")
        if (
            not isinstance(digest, str)
            or len(digest) != 64
            or not isinstance(family, str)
            or not family
            or font.get("ml_training_allowed") is not True
            or font.get("review_status") != "approved"
        ):
            raise ValueError("The font rights manifest contains an unapproved font.")
        if digest in approved and approved[digest] != family:
            raise ValueError("One font hash is assigned to conflicting families.")
        approved[digest] = family
    return approved


def _validate_episode(
    row: dict[str, Any],
    split: str,
    approved_fonts: dict[str, str],
    data_root: Path,
    hash_cache: dict[Path, str],
) -> None:
    if row.get("split") != split:
        raise ValueError(f"Episode split does not match {split}.")
    font_hash = row.get("font_sha256")
    family = row.get("family")
    if approved_fonts.get(font_hash) != family:
        raise ValueError("Episode font hash/family does not match the rights manifest.")

    target = row.get("target")
    if not isinstance(target, dict):
        raise ValueError("Episode is missing target metadata.")
    if (
        target.get("font_sha256") != font_hash
        or target.get("family") != family
        or target.get("split") != split
    ):
        raise ValueError("Target provenance does not match its episode.")
    logical_text = target.get("logical_text")
    logical_codepoints = target.get("logical_codepoints")
    if not isinstance(logical_text, str) or not logical_text:
        raise ValueError("Target logical_text must be a non-empty string.")
    expected_codepoints = [f"U+{ord(character):04X}" for character in logical_text]
    if logical_codepoints != expected_codepoints:
        raise ValueError("Target logical codepoints do not match logical_text.")
    glyph_ids = target.get("glyph_ids")
    if (
        not isinstance(glyph_ids, list)
        or not glyph_ids
        or target.get("glyph_count") != len(glyph_ids)
    ):
        raise ValueError("Target glyph IDs/count are missing or inconsistent.")

    target_path = _resolve_asset(
        data_root / "contextual_glyph_crops",
        target.get("image"),
    )
    target_hash = row.get("target_image_sha256")
    if target_hash != target.get("image_sha256"):
        raise ValueError("Target image hashes disagree within the episode.")
    _validate_png(target_path, target_hash, (160, 160), hash_cache)

    references = row.get("style_references")
    if not isinstance(references, list) or len(references) != 4:
        raise ValueError("MX-Font adaptation requires exactly four style references.")
    reference_codepoints: list[str] = []
    for reference in references:
        if (
            not isinstance(reference, dict)
            or reference.get("font_sha256") != font_hash
            or reference.get("family") != family
            or reference.get("split") != split
        ):
            raise ValueError("A style reference does not match target provenance.")
        codepoint = reference.get("codepoint")
        if not isinstance(codepoint, str):
            raise ValueError("A style reference is missing its Unicode codepoint.")
        reference_codepoints.append(codepoint)
        reference_path = _resolve_asset(
            data_root / "glyph_crops",
            reference.get("image"),
        )
        _validate_png(
            reference_path,
            reference.get("image_sha256"),
            (128, 128),
            hash_cache,
        )
    if len(set(reference_codepoints)) != 4:
        raise ValueError("Style references contain duplicate codepoints.")
    if set(reference_codepoints).intersection(logical_codepoints):
        raise ValueError("A target codepoint leaked into the style references.")


def _image_descriptor(
    root_name: str,
    relative_path: str,
    sha256: str,
    font_hash: str,
    family: str,
) -> dict[str, str]:
    return {
        "root": root_name,
        "path": relative_path,
        "sha256": sha256,
        "font_sha256": font_hash,
        "family": family,
    }


def prepare_mxfont_contextual_episodes(
    handoff_dir: Path,
    output_dir: Path,
    *,
    max_content_references: int = _MAX_CONTENT_REFERENCES,
) -> dict[str, Any]:
    """Build generator-level MX-Font episodes from the verified Arabic handoff.

    This adapter supplies target, same-font style references, and matching
    same-context content images from other families in the same split. It does
    not create MX-Font decomposition labels or make the native trainer ready.
    """
    if not 1 <= max_content_references <= _MAX_CONTENT_REFERENCES:
        raise ValueError("max_content_references must be between 1 and 3.")
    handoff_dir = handoff_dir.expanduser().resolve()
    output_dir = output_dir.expanduser().resolve()
    data_root = handoff_dir / "data"
    if not data_root.is_dir():
        raise ValueError(f"Handoff data directory does not exist: {data_root}")
    try:
        output_dir.relative_to(data_root)
    except ValueError:
        pass
    else:
        raise ValueError("Output directory must not be inside the source data directory.")

    preflight = _validate_preflight(data_root)
    approved_fonts = _validate_rights(data_root)
    split_rows = {
        split: _read_jsonl(
            data_root / "contextual_style_episodes" / f"{split}.jsonl"
        )
        for split in _SPLITS
    }
    if any(not rows for rows in split_rows.values()):
        raise ValueError("Train, validation, and test episode files must all be non-empty.")

    family_splits: dict[str, str] = {}
    hash_cache: dict[Path, str] = {}
    context_index: dict[tuple[str, tuple[Any, ...]], dict[str, dict[str, Any]]] = (
        defaultdict(dict)
    )
    for split, rows in split_rows.items():
        for row in rows:
            _validate_episode(row, split, approved_fonts, data_root, hash_cache)
            family = row["family"]
            previous_split = family_splits.setdefault(family, split)
            if previous_split != split:
                raise ValueError(f"Family split leakage detected for {family}.")
            key = (split, _context_key(row))
            context_index[key].setdefault(row["font_sha256"], row)

    output_dir.mkdir(parents=True, exist_ok=True)
    reports: dict[str, Any] = {}
    skipped_rows: list[dict[str, str]] = []
    total_by_split: dict[str, int] = {}

    for split, rows in split_rows.items():
        converted: list[dict[str, Any]] = []
        missing_content = 0
        for row in rows:
            target = row["target"]
            target_path = _resolve_asset(
                data_root / "contextual_glyph_crops",
                target["image"],
            )
            key = (split, _context_key(row))
            candidates_by_hash = context_index[key]
            candidates = [
                candidate
                for candidate in candidates_by_hash.values()
                if candidate["font_sha256"] != row["font_sha256"]
                and candidate["family"] != row["family"]
            ]
            candidates.sort(
                key=lambda candidate: (
                    candidate["family"].casefold(),
                    candidate["font_sha256"],
                    candidate["episode_id"],
                )
            )
            unique_family_candidates: list[dict[str, Any]] = []
            seen_families: set[str] = set()
            for candidate in candidates:
                family_key = candidate["family"].casefold()
                if family_key not in seen_families:
                    unique_family_candidates.append(candidate)
                    seen_families.add(family_key)
            candidates = unique_family_candidates
            if not candidates:
                missing_content += 1
                skipped_rows.append(
                    {
                        "split": split,
                        "episode_id": row["episode_id"],
                        "reason": "no same-context content image from another family in this split",
                    }
                )
                continue

            offset = int(
                hashlib.sha256(row["episode_id"].encode("utf-8")).hexdigest()[:8],
                16,
            ) % len(candidates)
            candidates = candidates[offset:] + candidates[:offset]
            selected = candidates[:max_content_references]
            content_images = []
            for candidate in selected:
                source_target = candidate["target"]
                content_images.append(
                    _image_descriptor(
                        "contextual_glyph_crops",
                        source_target["image"],
                        candidate["target_image_sha256"],
                        candidate["font_sha256"],
                        candidate["family"],
                    )
                )

            style_images = [
                _image_descriptor(
                    "glyph_crops",
                    reference["image"],
                    reference["image_sha256"],
                    reference["font_sha256"],
                    reference["family"],
                )
                for reference in row["style_references"]
            ]
            context = {
                key: target[key]
                for key in (
                    "case_id",
                    "source_text",
                    "logical_start",
                    "logical_end",
                    "logical_text",
                    "logical_codepoints",
                    "nonrendering_source_codepoints",
                    "glyph_ids",
                    "glyph_count",
                    "direction",
                    "script",
                    "language",
                    "features",
                    "renderer",
                    "cluster_is_multi_codepoint",
                )
                if key in target
            }
            converted.append(
                {
                    "schema": _SCHEMA,
                    "version": _VERSION,
                    "episode_id": row["episode_id"],
                    "split": split,
                    "case_id": target["case_id"],
                    "target_family": row["family"],
                    "target_font_sha256": row["font_sha256"],
                    "target_image": _image_descriptor(
                        "contextual_glyph_crops",
                        target["image"],
                        row["target_image_sha256"],
                        row["font_sha256"],
                        row["family"],
                    ),
                    "style_images": style_images,
                    "content_images": content_images,
                    "context": context,
                }
            )

        path = output_dir / f"{split}.jsonl"
        _atomic_write(
            path,
            "".join(
                json.dumps(row, ensure_ascii=True, sort_keys=True) + "\n"
                for row in converted
            ),
        )
        total_by_split[split] = len(converted)
        reports[split] = {
            "input_episodes": len(rows),
            "converted_episodes": len(converted),
            "missing_cross_family_content": missing_content,
            "families": len({row["family"] for row in rows}),
            "distinct_contexts": len(
                {_context_key(row) for row in rows}
            ),
            "content_reference_count_min": min(
                (len(row["content_images"]) for row in converted), default=0
            ),
            "content_reference_count_max": max(
                (len(row["content_images"]) for row in converted), default=0
            ),
        }

    _atomic_write(
        output_dir / "skipped.jsonl",
        "".join(
            json.dumps(row, ensure_ascii=True, sort_keys=True) + "\n"
            for row in skipped_rows
        ),
    )
    summary = {
        "schema": "glyphforge-mxfont-contextual-adapter-report",
        "version": _VERSION,
        "status": "READY_FOR_GENERATOR_FORWARD_SMOKE",
        "handoff_dir": str(handoff_dir),
        "output_dir": str(output_dir),
        "rights_policy": "CONDITIONAL_OFL_1_1_APPROVAL",
        "approved_font_hashes": len(approved_fonts),
        "upstream_preflight": {
            "status": preflight["status"],
            "training_performed": preflight["training_performed"],
            "checkpoint_created": preflight["checkpoint_created"],
        },
        "episode_counts": total_by_split,
        "splits": reports,
        "training_performed": False,
        "optimizer_created": False,
        "backward_pass_performed": False,
        "weights_updated": False,
        "native_mxfont_trainer_ready": False,
        "native_trainer_blocker": (
            "The adapter provides image inputs to MX-Font's generator only. "
            "The upstream trainer also requires audited character decomposition "
            "labels, font/class IDs, and its own complete training contract."
        ),
        "source_font_license_note": (
            "The source corpus is conditionally approved under SIL OFL 1.1. "
            "Font software derived from these sources must follow the repository's "
            "OFL policy; this does not establish a model-weight license."
        ),
    }
    _atomic_write(
        output_dir / "adapter_report.json",
        json.dumps(summary, ensure_ascii=True, indent=2) + "\n",
    )
    return summary


def _load_gray_tensor(path: Path, torch: Any, device: Any) -> Any:
    from PIL import Image

    with Image.open(path) as image:
        resized = image.convert("L").resize((128, 128), Image.Resampling.LANCZOS)
        pixels = torch.frombuffer(
            bytearray(resized.tobytes()), dtype=torch.uint8
        ).reshape(1, 1, 128, 128)
    return pixels.to(device=device, dtype=torch.float32).div_(127.5).sub_(1.0)


def run_generator_forward_smoke(
    handoff_dir: Path,
    prepared_dir: Path,
    output_dir: Path,
    *,
    checkpoint_path: Path,
    device_name: str = "cpu",
    examples_per_split: int = 1,
) -> dict[str, Any]:
    """Run inference only; no optimizer, gradient, or checkpoint writes."""
    if examples_per_split < 1:
        raise ValueError("examples_per_split must be positive.")
    try:
        import torch
    except ModuleNotFoundError as error:
        if error.name == "torch":
            raise RuntimeError(
                "PyTorch is not installed in the active Python environment; "
                "the generator smoke test cannot run."
            ) from error
        raise

    checkpoint_path = checkpoint_path.expanduser().resolve()
    if not checkpoint_path.is_file():
        raise FileNotFoundError(f"MX-Font checkpoint not found: {checkpoint_path}")

    handoff_dir = handoff_dir.expanduser().resolve()
    data_root = handoff_dir / "data"
    output_dir = output_dir.expanduser().resolve()
    from .mxfont_adaptation import _load_runtime

    model, device, _ = _load_runtime(checkpoint_path, device_name)
    model.eval()
    from PIL import Image, ImageDraw

    rows_by_split = {
        split: _read_jsonl(prepared_dir.expanduser().resolve() / f"{split}.jsonl")
        for split in _SPLITS
    }
    records: list[dict[str, Any]] = []
    preview_tiles: list[tuple[str, Any, Any]] = []
    with torch.inference_mode():
        for split, rows in rows_by_split.items():
            for row in rows[:examples_per_split]:
                target_descriptor = row["target_image"]
                target_path = _resolve_asset(
                    data_root / target_descriptor["root"],
                    target_descriptor["path"],
                )
                target = _load_gray_tensor(target_path, torch, device)
                style_paths = [
                    _resolve_asset(
                        data_root / item["root"],
                        item["path"],
                    )
                    for item in row["style_images"]
                ]
                content_paths = [
                    _resolve_asset(
                        data_root / item["root"],
                        item["path"],
                    )
                    for item in row["content_images"]
                ]
                style = torch.cat(
                    [_load_gray_tensor(path, torch, device) for path in style_paths],
                    dim=0,
                ).unsqueeze(0)
                content = torch.cat(
                    [_load_gray_tensor(path, torch, device) for path in content_paths],
                    dim=0,
                ).unsqueeze(0)
                prediction = model.gen_from_style_char(style, content)
                if tuple(prediction.shape) != (1, 1, 128, 128):
                    raise ValueError(
                        f"Unexpected MX-Font output shape: {tuple(prediction.shape)}"
                    )
                if not bool(torch.isfinite(prediction).all()):
                    raise FloatingPointError("MX-Font produced non-finite output.")
                target_l1 = torch.nn.functional.l1_loss(prediction, target).item()
                predicted_mask = prediction[0, 0].cpu().numpy() < 0
                target_mask = target[0, 0].cpu().numpy() < 0
                union = int((predicted_mask | target_mask).sum())
                intersection = int((predicted_mask & target_mask).sum())
                records.append(
                    {
                        "split": split,
                        "episode_id": row["episode_id"],
                        "target_family": row["target_family"],
                        "content_families": [
                            item["family"] for item in row["content_images"]
                        ],
                        "l1_normalized": target_l1,
                        "iou_threshold_0": intersection / union if union else 1.0,
                        "output_shape": list(prediction.shape),
                    }
                )
                target_image = Image.fromarray(
                    ((target[0, 0].cpu().numpy() + 1.0) * 127.5)
                    .clip(0, 255)
                    .astype("uint8")
                )
                prediction_image = Image.fromarray(
                    ((prediction[0, 0].cpu().numpy() + 1.0) * 127.5)
                    .clip(0, 255)
                    .astype("uint8")
                )
                preview_tiles.append((split, target_image, prediction_image))

    output_dir.mkdir(parents=True, exist_ok=True)
    tile_width, tile_height = 256, 150
    sheet = Image.new("RGB", (tile_width * len(preview_tiles), tile_height), "white")
    draw = ImageDraw.Draw(sheet)
    for index, (split, target_image, prediction_image) in enumerate(preview_tiles):
        x = index * tile_width
        draw.text((x + 4, 4), f"{split}: target / MX-Font", fill="black")
        sheet.paste(target_image.convert("RGB").resize((128, 128)), (x, 22))
        sheet.paste(prediction_image.convert("RGB").resize((128, 128)), (x + 128, 22))
    sheet.save(output_dir / "mxfont-forward-smoke.png")
    report = {
        "status": "FORWARD_SMOKE_PASSED",
        "checkpoint": str(checkpoint_path),
        "device": str(device),
        "examples_per_split_requested": examples_per_split,
        "records": records,
        "training_performed": False,
        "optimizer_created": False,
        "backward_pass_performed": False,
        "weights_updated": False,
        "checkpoint_created": False,
        "quality_claim": False,
        "note": (
            "This is a forward-compatibility smoke test on a few episodes, not "
            "training or a quality evaluation. MX-Font receives images only; "
            "Arabic context metadata is retained in the adapted episode files "
            "but is not yet encoded by a new conditioning branch."
        ),
    }
    _atomic_write(
        output_dir / "forward_smoke_report.json",
        json.dumps(report, ensure_ascii=True, indent=2) + "\n",
    )
    return report


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(
        prog="arabic-mxfont-contextual",
        description="Prepare contextual Arabic episodes for MX-Font generator smoke tests.",
    )
    subparsers = parser.add_subparsers(dest="command", required=True)
    prepare_parser = subparsers.add_parser(
        "prepare", help="validate and adapt the verified contextual episode handoff"
    )
    prepare_parser.add_argument("--handoff-dir", type=Path, required=True)
    prepare_parser.add_argument("--output-dir", type=Path, required=True)
    prepare_parser.add_argument(
        "--max-content-references",
        type=int,
        default=_MAX_CONTENT_REFERENCES,
    )
    smoke_parser = subparsers.add_parser(
        "smoke", help="run MX-Font inference without training"
    )
    smoke_parser.add_argument("--handoff-dir", type=Path, required=True)
    smoke_parser.add_argument("--prepared-dir", type=Path, required=True)
    smoke_parser.add_argument("--output-dir", type=Path, required=True)
    smoke_parser.add_argument("--checkpoint", type=Path, required=True)
    smoke_parser.add_argument("--device", choices=("cpu", "cuda"), default="cpu")
    smoke_parser.add_argument("--examples-per-split", type=int, default=1)
    args = parser.parse_args(argv)

    if args.command == "prepare":
        report = prepare_mxfont_contextual_episodes(
            args.handoff_dir,
            args.output_dir,
            max_content_references=args.max_content_references,
        )
    else:
        report = run_generator_forward_smoke(
            args.handoff_dir,
            args.prepared_dir,
            args.output_dir,
            checkpoint_path=args.checkpoint,
            device_name=args.device,
            examples_per_split=args.examples_per_split,
        )
    print(json.dumps(report, ensure_ascii=True, indent=2))


if __name__ == "__main__":
    main()
