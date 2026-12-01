from __future__ import annotations

import argparse
import copy
import hashlib
import json
import math
import os
import random
import tempfile
import time
from pathlib import Path
from typing import Any

from .mxfont_contextual_adapter import (
    _SPLITS,
    _atomic_write,
    _load_gray_tensor,
    _read_json,
    _read_jsonl,
    _resolve_asset,
    _validate_rights,
    _validate_png,
)


_PIXEL_EDGE_WEIGHT = 0.25
_FOREGROUND_PIXEL_WEIGHT = 3.0
_SOFT_DICE_LOSS_WEIGHT = 0.25
_IOU_SCORE_WEIGHT = 0.25
_MIN_VALIDATION_IMPROVEMENT = 0.001
_ALLOWED_ROOTS = {"contextual_glyph_crops", "glyph_crops"}


class ContextualEpisodeDataset:
    def __init__(
        self,
        prepared_dir: Path,
        data_root: Path,
        split: str,
        *,
        random_content: bool,
        approved_fonts: dict[str, str],
    ) -> None:
        if split not in _SPLITS:
            raise ValueError(f"Unknown dataset split: {split}")
        self.split = split
        self.data_root = data_root.resolve()
        self.random_content = random_content
        self.approved_fonts = approved_fonts
        self.rows = _read_jsonl(prepared_dir / f"{split}.jsonl")
        self.hash_cache: dict[Path, str] = {}
        if not self.rows:
            raise ValueError(f"The {split} contextual episode split is empty.")
        for row in self.rows:
            self._validate_row(row)

    def _asset_path(
        self,
        descriptor: dict[str, Any],
        *,
        allowed_roots: set[str],
        expected_size: tuple[int, int],
    ) -> Path:
        if not isinstance(descriptor, dict):
            raise ValueError("An image descriptor must be an object.")
        root_name = descriptor.get("root")
        if root_name not in allowed_roots or root_name not in _ALLOWED_ROOTS:
            raise ValueError(f"Unexpected image root: {root_name}")
        digest = descriptor.get("sha256")
        if (
            not isinstance(digest, str)
            or len(digest) != 64
            or any(char not in "0123456789abcdef" for char in digest.lower())
        ):
            raise ValueError("An image descriptor has a malformed SHA-256.")
        path = _resolve_asset(
            self.data_root / root_name,
            descriptor.get("path"),
        )
        _validate_png(path, digest, expected_size, self.hash_cache)
        return path

    def _validate_row(self, row: dict[str, Any]) -> None:
        if row.get("split") != self.split:
            raise ValueError("Prepared episode split does not match its file.")
        target = row.get("target_image")
        styles = row.get("style_images")
        contents = row.get("content_images")
        if not isinstance(target, dict):
            raise ValueError("Prepared episode is missing its target image.")
        if not isinstance(styles, list) or len(styles) != 4:
            raise ValueError("Each episode must have exactly four style images.")
        if not isinstance(contents, list) or not contents:
            raise ValueError("Each episode must have at least one content image.")

        target_family = row.get("target_family")
        target_hash = row.get("target_font_sha256")
        context = row.get("context")
        if not isinstance(target_family, str) or not target_family:
            raise ValueError("Prepared episode is missing its target family.")
        if not isinstance(target_hash, str) or len(target_hash) != 64:
            raise ValueError("Prepared episode is missing its target font hash.")
        if self.approved_fonts.get(target_hash) != target_family:
            raise ValueError("Target font is not approved by the current rights manifest.")
        if (
            not isinstance(context, dict)
            or not isinstance(context.get("logical_text"), str)
            or not context["logical_text"]
        ):
            raise ValueError("Prepared episode is missing its logical context.")
        if (
            target.get("family") != target_family
            or target.get("font_sha256") != target_hash
        ):
            raise ValueError("Target image provenance does not match the episode.")

        self._asset_path(
            target,
            allowed_roots={"contextual_glyph_crops"},
            expected_size=(160, 160),
        )
        for style in styles:
            if not isinstance(style, dict):
                raise ValueError("A style image descriptor must be an object.")
            if (
                style.get("family") != target_family
                or style.get("font_sha256") != target_hash
            ):
                raise ValueError("Style images must come from the target font.")
            if self.approved_fonts.get(style.get("font_sha256")) != style.get("family"):
                raise ValueError("Style font is not approved by the current rights manifest.")
            self._asset_path(
                style,
                allowed_roots={"glyph_crops"},
                expected_size=(128, 128),
            )
        for content in contents:
            if not isinstance(content, dict):
                raise ValueError("A content image descriptor must be an object.")
            if (
                content.get("family") == target_family
                or content.get("font_sha256") == target_hash
            ):
                raise ValueError("Content images must come from another font family.")
            if (
                self.approved_fonts.get(content.get("font_sha256"))
                != content.get("family")
            ):
                raise ValueError(
                    "Content font is not approved by the current rights manifest."
                )
            self._asset_path(
                content,
                allowed_roots={"contextual_glyph_crops"},
                expected_size=(160, 160),
            )

    def __len__(self) -> int:
        return len(self.rows)

    def __getitem__(self, index: int) -> dict[str, Any]:
        import torch

        row = self.rows[index]
        contents = row["content_images"]
        content = random.choice(contents) if self.random_content else contents[0]
        target_path = self._asset_path(
            row["target_image"],
            allowed_roots={"contextual_glyph_crops"},
            expected_size=(160, 160),
        )
        style_images = [
            _load_gray_tensor(
                self._asset_path(
                    item,
                    allowed_roots={"glyph_crops"},
                    expected_size=(128, 128),
                ),
                torch,
                torch.device("cpu"),
            )[0]
            for item in row["style_images"]
        ]
        content_image = _load_gray_tensor(
            self._asset_path(
                content,
                allowed_roots={"contextual_glyph_crops"},
                expected_size=(160, 160),
            ),
            torch,
            torch.device("cpu"),
        )[0]
        target_image = _load_gray_tensor(
            target_path, torch, torch.device("cpu")
        )[0]
        return {
            "style_images": torch.stack(style_images),
            "content_image": content_image,
            "target_image": target_image,
        }


def _edge_loss(prediction: Any, target: Any) -> Any:
    import torch.nn.functional as F

    pred_x = prediction[..., :, 1:] - prediction[..., :, :-1]
    target_x = target[..., :, 1:] - target[..., :, :-1]
    pred_y = prediction[..., 1:, :] - prediction[..., :-1, :]
    target_y = target[..., 1:, :] - target[..., :-1, :]
    return F.l1_loss(pred_x, target_x) + F.l1_loss(pred_y, target_y)


def _edge_loss_per_sample(prediction: Any, target: Any) -> Any:
    pred_x = prediction[..., :, 1:] - prediction[..., :, :-1]
    target_x = target[..., :, 1:] - target[..., :, :-1]
    pred_y = prediction[..., 1:, :] - prediction[..., :-1, :]
    target_y = target[..., 1:, :] - target[..., :-1, :]
    loss_x = (pred_x - target_x).abs().flatten(1).mean(1)
    loss_y = (pred_y - target_y).abs().flatten(1).mean(1)
    return loss_x + loss_y


def _ink_aware_pixel_loss(prediction: Any, target: Any) -> Any:
    target_ink = (1.0 - target) * 0.5
    pixel_weight = 1.0 + _FOREGROUND_PIXEL_WEIGHT * target_ink
    return ((prediction - target).abs() * pixel_weight).mean()


def _soft_dice_loss(prediction: Any, target: Any) -> Any:
    predicted_ink = ((1.0 - prediction) * 0.5).clamp(0.0, 1.0)
    target_ink = ((1.0 - target) * 0.5).clamp(0.0, 1.0)
    intersection = (predicted_ink * target_ink).sum(dim=(1, 2, 3))
    ink_mass = predicted_ink.sum(dim=(1, 2, 3)) + target_ink.sum(
        dim=(1, 2, 3)
    )
    return (1.0 - (2.0 * intersection + 1.0) / (ink_mass + 1.0)).mean()


def _validation_score(metrics: dict[str, Any]) -> float:
    return metrics["mean_foreground_l1"] - _IOU_SCORE_WEIGHT * metrics["mean_iou"]


def _per_sample_image_metrics(prediction: Any, target: Any) -> dict[str, Any]:
    import torch

    if prediction.shape != target.shape:
        raise ValueError(
            f"MX-Font output shape {tuple(prediction.shape)} does not "
            f"match target shape {tuple(target.shape)}."
        )
    if not bool(torch.isfinite(prediction).all()):
        raise FloatingPointError("MX-Font produced non-finite output.")

    absolute_error = (prediction - target).abs()[:, 0]
    target_ink = target[:, 0] < 0
    background = ~target_ink
    foreground_l1 = (
        (absolute_error * target_ink).flatten(1).sum(1)
        / target_ink.flatten(1).sum(1).clamp_min(1)
    )
    background_l1 = (
        (absolute_error * background).flatten(1).sum(1)
        / background.flatten(1).sum(1).clamp_min(1)
    )
    pred_mask = prediction[:, 0] < 0
    intersection = (pred_mask & target_ink).flatten(1).sum(1).float()
    union = (pred_mask | target_ink).flatten(1).sum(1).float()
    iou = torch.where(union > 0, intersection / union, torch.ones_like(union))
    dice_denominator = pred_mask.flatten(1).sum(1) + target_ink.flatten(1).sum(1)
    dice = torch.where(
        dice_denominator > 0,
        2.0 * intersection / dice_denominator,
        torch.ones_like(dice_denominator, dtype=torch.float32),
    )
    return {
        "l1": absolute_error.flatten(1).mean(1),
        "edge_l1": _edge_loss_per_sample(prediction, target),
        "iou": iou,
        "dice": dice,
        "foreground_l1": foreground_l1,
        "background_l1": background_l1,
    }


def _summarize_image_metrics(totals: dict[str, float], count: int) -> dict[str, Any]:
    if not count:
        raise ValueError("No image samples were evaluated.")
    return {
        f"mean_{key}": value / count
        for key, value in totals.items()
    } | {"episode_count": count}


def _evaluate(model: Any, loader: Any, device: Any) -> dict[str, Any]:
    import torch

    model.eval()
    metric_names = (
        "l1",
        "edge_l1",
        "iou",
        "dice",
        "foreground_l1",
        "background_l1",
    )
    totals = {name: 0.0 for name in metric_names}
    count = 0
    with torch.inference_mode():
        for batch in loader:
            style = batch["style_images"].to(device)
            content = batch["content_image"].unsqueeze(1).to(device)
            target = batch["target_image"].to(device)
            prediction = model.gen_from_style_char(style, content)
            metrics = _per_sample_image_metrics(prediction, target)
            batch_size = target.shape[0]
            for name in metric_names:
                totals[name] += metrics[name].sum().item()
            count += batch_size
    return _summarize_image_metrics(totals, count)


def _evaluate_content(loader: Any, device: Any) -> dict[str, Any]:
    import torch

    metric_names = (
        "l1",
        "edge_l1",
        "iou",
        "dice",
        "foreground_l1",
        "background_l1",
    )
    totals = {name: 0.0 for name in metric_names}
    count = 0
    with torch.inference_mode():
        for batch in loader:
            content = batch["content_image"].to(device)
            target = batch["target_image"].to(device)
            metrics = _per_sample_image_metrics(content, target)
            for name in metric_names:
                totals[name] += metrics[name].sum().item()
            count += target.shape[0]
    return _summarize_image_metrics(totals, count)


def _save_visual_comparison(
    model: Any,
    source_state: dict[str, Any],
    selected_state: dict[str, Any],
    dataset: ContextualEpisodeDataset,
    device: Any,
    output_path: Path,
    torch: Any,
) -> None:
    from PIL import Image, ImageDraw

    sample_count = min(8, len(dataset))
    family_indices: dict[str, list[int]] = {}
    for index, row in enumerate(dataset.rows):
        family_indices.setdefault(row["target_family"], []).append(index)
    for indices in family_indices.values():
        indices.sort(
            key=lambda index: (
                not dataset.rows[index]["context"].get(
                    "cluster_is_multi_codepoint", False
                ),
                dataset.rows[index]["episode_id"],
            )
        )
    selected_indices = []
    while len(selected_indices) < sample_count:
        added = False
        for family in sorted(family_indices):
            if family_indices[family]:
                selected_indices.append(family_indices[family].pop(0))
                added = True
                if len(selected_indices) == sample_count:
                    break
        if not added:
            break

    predictions: dict[str, list[Any]] = {"source": [], "selected": []}
    targets = []
    labels = []
    for index in selected_indices:
        sample = dataset[index]
        style = sample["style_images"].unsqueeze(0).to(device)
        content = sample["content_image"].unsqueeze(0).unsqueeze(1).to(device)
        target = sample["target_image"]
        targets.append(target[0].cpu().numpy())
        labels.append(
            f"{dataset.rows[index]['target_family'].encode('ascii', 'backslashreplace').decode('ascii')} "
            + " ".join(
                f"U+{ord(character):04X}"
                for character in dataset.rows[index]["context"]["logical_text"]
            )
        )
        for name, state in (
            ("source", source_state),
            ("selected", selected_state),
        ):
            model.load_state_dict(state)
            model.eval()
            with torch.inference_mode():
                prediction = model.gen_from_style_char(style, content)
            predictions[name].append(prediction[0, 0].cpu().numpy())

    tile = 128
    header = 36
    row_height = header + tile
    image = Image.new("RGB", (tile * 3, row_height * sample_count), "white")
    draw = ImageDraw.Draw(image)
    for column, title in enumerate(("Target", "Source MX-Font", "Selected")):
        draw.text((column * tile + 4, 4), title, fill="black")
    for index, label in enumerate(labels):
        y = index * row_height
        draw.text((4, y + 18), label, fill="black")
        for column, pixels in enumerate(
            (
                targets[index],
                predictions["source"][index],
                predictions["selected"][index],
            )
        ):
            rendered = ((pixels + 1.0) * 127.5).clip(0, 255).astype("uint8")
            image.paste(
                Image.fromarray(rendered).convert("RGB"),
                (column * tile, y + header),
            )
    image.save(output_path)


def _save_state_atomic(path: Path, state: dict[str, Any], torch: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    descriptor, temporary_name = tempfile.mkstemp(
        prefix=path.name + ".", suffix=".tmp", dir=path.parent
    )
    os.close(descriptor)
    try:
        torch.save(state, temporary_name)
        os.replace(temporary_name, path)
    finally:
        if os.path.exists(temporary_name):
            os.unlink(temporary_name)


def run_contextual_adaptation(
    handoff_dir: Path,
    prepared_dir: Path,
    output_dir: Path,
    *,
    checkpoint_path: Path,
    steps: int,
    batch_size: int = 1,
    eval_batch_size: int = 4,
    eval_every: int = 5,
    patience: int = 3,
    learning_rate: float = 1e-5,
    min_improvement: float = _MIN_VALIDATION_IMPROVEMENT,
    device_name: str = "auto",
    seed: int = 20261201,
) -> dict[str, Any]:
    import torch
    from torch.utils.data import DataLoader

    if (
        steps < 1
        or batch_size < 1
        or eval_batch_size < 1
        or eval_every < 1
        or patience < 1
    ):
        raise ValueError(
            "steps, batch_size, eval_batch_size, eval_every, and patience must be positive."
        )
    if not math.isfinite(learning_rate) or learning_rate <= 0:
        raise ValueError("learning_rate must be a finite positive number.")
    if not math.isfinite(min_improvement) or min_improvement < 0:
        raise ValueError("min_improvement must be finite and non-negative.")
    if device_name not in {"auto", "cpu", "cuda"}:
        raise ValueError("device_name must be auto, cpu, or cuda.")

    handoff_dir = handoff_dir.expanduser().resolve()
    prepared_dir = prepared_dir.expanduser().resolve()
    output_dir = output_dir.expanduser().resolve()
    data_root = handoff_dir / "data"
    if not data_root.is_dir():
        raise ValueError(f"Handoff data directory does not exist: {data_root}")
    try:
        output_dir.relative_to(data_root)
    except ValueError:
        pass
    else:
        raise ValueError("Training output must not be inside the source data directory.")
    if output_dir.exists() and any(output_dir.iterdir()):
        raise ValueError(f"Training output directory is not empty: {output_dir}")

    adapter_report = _read_json(prepared_dir / "adapter_report.json")
    if adapter_report.get("status") != "READY_FOR_GENERATOR_FORWARD_SMOKE":
        raise ValueError("The prepared MX-Font episode report is not ready.")
    if adapter_report.get("training_performed") is not False:
        raise ValueError("The prepared episode report has an unexpected training status.")

    checkpoint_path = checkpoint_path.expanduser().resolve()
    if not checkpoint_path.is_file():
        raise FileNotFoundError(f"MX-Font checkpoint not found: {checkpoint_path}")
    if output_dir / "adapted_generator.pth" == checkpoint_path:
        raise ValueError("Training output must not overwrite the source checkpoint.")

    preflight = _read_json(data_root / "contextual_style_episodes" / "preflight.json")
    if preflight.get("status") != "PASS":
        raise ValueError("The source dataset preflight did not pass.")
    for key in (
        "training_performed",
        "optimizer_created",
        "backward_pass_performed",
        "weights_updated",
        "checkpoint_created",
    ):
        if preflight.get(key) is not False:
            raise ValueError(f"Dataset preflight has an unexpected {key} value.")
    approved_fonts = _validate_rights(data_root)
    random.seed(seed)
    torch.manual_seed(seed)
    if device_name == "auto":
        device_name = "cuda" if torch.cuda.is_available() else "cpu"
    if device_name == "cuda" and not torch.cuda.is_available():
        raise RuntimeError("CUDA was requested but is not available.")

    datasets = {
        "train": ContextualEpisodeDataset(
            prepared_dir,
            data_root,
            "train",
            random_content=True,
            approved_fonts=approved_fonts,
        ),
        "validation": ContextualEpisodeDataset(
            prepared_dir,
            data_root,
            "validation",
            random_content=False,
            approved_fonts=approved_fonts,
        ),
        "test": ContextualEpisodeDataset(
            prepared_dir,
            data_root,
            "test",
            random_content=False,
            approved_fonts=approved_fonts,
        ),
    }
    generator = torch.Generator().manual_seed(seed)
    train_loader = DataLoader(
        datasets["train"],
        batch_size=batch_size,
        shuffle=True,
        num_workers=0,
        generator=generator,
    )
    validation_loader = DataLoader(
        datasets["validation"],
        batch_size=eval_batch_size,
        shuffle=False,
        num_workers=0,
    )
    test_loader = DataLoader(
        datasets["test"],
        batch_size=eval_batch_size,
        shuffle=False,
        num_workers=0,
    )

    from .mxfont_adaptation import _load_runtime

    model, device, _ = _load_runtime(checkpoint_path, device_name)
    model.to(device)
    baseline = _evaluate(model, validation_loader, device)
    baseline_content = _evaluate_content(validation_loader, device)
    best_score = _validation_score(baseline)
    best_validation = baseline
    source_state = copy.deepcopy(model.state_dict())
    best_state = copy.deepcopy(source_state)
    optimizer = torch.optim.Adam(model.parameters(), lr=learning_rate)
    history: list[dict[str, Any]] = []
    no_improvement = 0
    accepted_steps: list[int] = []
    completed_steps = 0
    early_stopped = False
    started = time.monotonic()
    output_dir.mkdir(parents=True, exist_ok=True)
    checkpoint_output = output_dir / "adapted_generator.pth"

    while completed_steps < steps:
        for batch in train_loader:
            if completed_steps >= steps:
                break
            model.train()
            style = batch["style_images"].to(device)
            content = batch["content_image"].unsqueeze(1).to(device)
            target = batch["target_image"].to(device)
            optimizer.zero_grad(set_to_none=True)
            prediction = model.gen_from_style_char(style, content)
            if prediction.shape != target.shape:
                raise ValueError(
                    f"MX-Font output shape {tuple(prediction.shape)} does not "
                    f"match target shape {tuple(target.shape)}."
                )
            pixel = _ink_aware_pixel_loss(prediction, target)
            edge = _edge_loss(prediction, target)
            soft_dice = _soft_dice_loss(prediction, target)
            loss = (
                pixel
                + _PIXEL_EDGE_WEIGHT * edge
                + _SOFT_DICE_LOSS_WEIGHT * soft_dice
            )
            if not bool(torch.isfinite(loss)):
                raise FloatingPointError(
                    f"Non-finite contextual training loss at step {completed_steps + 1}."
                )
            loss.backward()
            torch.nn.utils.clip_grad_norm_(model.parameters(), max_norm=1.0)
            optimizer.step()
            completed_steps += 1

            if completed_steps % eval_every != 0 and completed_steps != steps:
                continue
            candidate = _evaluate(model, validation_loader, device)
            candidate_score = _validation_score(candidate)
            reward = best_score - candidate_score
            accepted = reward > min_improvement
            history.append(
                {
                    "step": completed_steps,
                    "train_loss": float(loss.detach().item()),
                    "train_ink_aware_pixel_loss": float(pixel.detach().item()),
                    "train_edge_loss": float(edge.detach().item()),
                    "train_soft_dice_loss": float(soft_dice.detach().item()),
                    "validation": candidate,
                    "validation_score": candidate_score,
                    "improvement": reward,
                    "accepted": accepted,
                }
            )
            if accepted:
                best_score = candidate_score
                best_validation = candidate
                best_state = copy.deepcopy(model.state_dict())
                accepted_steps.append(completed_steps)
                _save_state_atomic(checkpoint_output, best_state, torch)
                no_improvement = 0
            else:
                model.load_state_dict(best_state)
                for group in optimizer.param_groups:
                    group["lr"] *= 0.5
                no_improvement += 1
                if no_improvement >= patience:
                    early_stopped = True
                    break
        if early_stopped:
            break

    model.load_state_dict(best_state)
    model.load_state_dict(source_state)
    source_test = _evaluate(model, test_loader, device)
    content_test = _evaluate_content(test_loader, device)
    model.load_state_dict(best_state)
    selected_test = _evaluate(model, test_loader, device)
    comparison_path = output_dir / "validation_visual_comparison.png"
    _save_visual_comparison(
        model,
        source_state,
        best_state,
        datasets["validation"],
        device,
        comparison_path,
        torch,
    )
    test_comparison_path = output_dir / "test_visual_comparison.png"
    _save_visual_comparison(
        model,
        source_state,
        best_state,
        datasets["test"],
        device,
        test_comparison_path,
        torch,
    )
    improved = bool(accepted_steps)
    checkpoint_digest = hashlib.sha256()
    with checkpoint_path.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            checkpoint_digest.update(block)
    report = {
        "status": "VALIDATION_GAIN" if improved else "NO_VALIDATION_GAIN",
        "method": "MX-Font generator-only supervised contextual fine-tuning",
        "source_checkpoint": str(checkpoint_path),
        "source_checkpoint_sha256": checkpoint_digest.hexdigest(),
        "adapted_checkpoint": str(checkpoint_output) if improved else None,
        "checkpoint_saved": improved,
        "device": str(device),
        "seed": seed,
        "requested_steps": steps,
        "completed_steps": completed_steps,
        "early_stopped": early_stopped,
        "batch_size": batch_size,
        "eval_batch_size": eval_batch_size,
        "learning_rate": learning_rate,
        "pixel_edge_weight": _PIXEL_EDGE_WEIGHT,
        "validation_iou_score_weight": _IOU_SCORE_WEIGHT,
        "minimum_validation_improvement": min_improvement,
        "episode_counts": {name: len(dataset) for name, dataset in datasets.items()},
        "baseline_validation": baseline,
        "content_baseline_validation": baseline_content,
        "baseline_validation_score": _validation_score(baseline),
        "best_validation": best_validation,
        "best_validation_score": best_score,
        "validation_improvement_steps": accepted_steps,
        "test_used_for_selection": False,
        "source_test": source_test,
        "content_baseline_test": content_test,
        "selected_test": selected_test,
        "test_score_improvement": (
            _validation_score(source_test) - _validation_score(selected_test)
        ),
        "validation_visual_comparison": str(comparison_path),
        "test_visual_comparison": str(test_comparison_path),
        "history": history,
        "elapsed_seconds": round(time.monotonic() - started, 2),
        "training_performed": True,
        "optimizer_created": True,
        "optimizer_steps_performed": completed_steps,
        "accepted_weights_updated": improved,
        "native_mxfont_facttrainer_used": False,
        "arabic_context_explicitly_encoded": False,
        "validation_selection_metric": (
            "mean_foreground_l1 - 0.25 * mean_iou; ink mask threshold is "
            "normalized target intensity < 0"
        ),
        "training_loss": {
            "ink_aware_pixel_weight": _FOREGROUND_PIXEL_WEIGHT,
            "edge_weight": _PIXEL_EDGE_WEIGHT,
            "soft_dice_weight": _SOFT_DICE_LOSS_WEIGHT,
        },
        "limitations": [
            "This trains the MX-Font generator with supervised raster losses, not the full upstream FactTrainer.",
            "Context is supplied through matched HarfBuzz-shaped content images, not a new Arabic metadata branch.",
            "A generator checkpoint is not a TTF/OTF font; shaping, cursive positioning, vectorization, and font QA remain separate.",
            "Validation families select the checkpoint; source and selected weights are compared on test only after selection.",
        ],
    }
    _atomic_write(
        output_dir / "training_report.json",
        json.dumps(report, ensure_ascii=True, indent=2) + "\n",
    )
    return report


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(
        prog="arabic-mxfont-contextual-train",
        description="Fine-tune MX-Font on verified contextual Arabic episodes.",
    )
    parser.add_argument("--handoff-dir", type=Path, required=True)
    parser.add_argument("--prepared-dir", type=Path, required=True)
    parser.add_argument("--output-dir", type=Path, required=True)
    parser.add_argument("--checkpoint", type=Path, required=True)
    parser.add_argument("--steps", type=int, required=True)
    parser.add_argument("--batch-size", type=int, default=1)
    parser.add_argument("--eval-batch-size", type=int, default=4)
    parser.add_argument("--eval-every", type=int, default=5)
    parser.add_argument("--patience", type=int, default=3)
    parser.add_argument("--learning-rate", type=float, default=1e-5)
    parser.add_argument(
        "--min-improvement",
        type=float,
        default=_MIN_VALIDATION_IMPROVEMENT,
    )
    parser.add_argument("--device", choices=("auto", "cpu", "cuda"), default="auto")
    parser.add_argument("--seed", type=int, default=20261201)
    args = parser.parse_args(argv)
    report = run_contextual_adaptation(
        args.handoff_dir,
        args.prepared_dir,
        args.output_dir,
        checkpoint_path=args.checkpoint,
        steps=args.steps,
        batch_size=args.batch_size,
        eval_batch_size=args.eval_batch_size,
        eval_every=args.eval_every,
        patience=args.patience,
        learning_rate=args.learning_rate,
        min_improvement=args.min_improvement,
        device_name=args.device,
        seed=args.seed,
    )
    print(json.dumps(report, ensure_ascii=True, indent=2))


if __name__ == "__main__":
    main()
