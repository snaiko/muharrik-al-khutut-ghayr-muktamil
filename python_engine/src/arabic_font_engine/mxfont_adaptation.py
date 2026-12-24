from __future__ import annotations

import argparse
import copy
import json
import math
import random
import sys
import time
from pathlib import Path
from typing import Any

import numpy as np

from .mxfont_integration import _ARABIC_ANCHOR, _MXFONT_ROOT


_STYLE_REFERENCE_CHARS = ("\u0627", "\u0628", "\u0645", "\u0648")
_HELD_OUT_CHARS = (
    "\u062d",
    "\u0633",
    "\u0639",
    "\u0641",
    "\u0643",
    "\u0647",
    "\u064a",
    "\u062f",
)
_IOU_SCORE_WEIGHT = 0.25


def _validation_score(metrics: dict[str, Any]) -> float:
    return metrics["mean_l1"] - _IOU_SCORE_WEIGHT * metrics["mean_iou"]


def _render_font_char(font_path: Path, char: str) -> np.ndarray:
    from PIL import Image, ImageDraw, ImageFont

    font = ImageFont.truetype(str(font_path), size=150)
    left, top, right, bottom = font.getbbox(char)
    width = max(1, right - left)
    height = max(1, bottom - top)
    max_size = max(width, height)
    padding = 20
    if width < height:
        start_x = (height - width) // 2 + padding
        start_y = padding
    else:
        start_x = padding
        start_y = (width - height) // 2 + padding

    image = Image.new("L", (max_size + padding * 2, max_size + padding * 2), 255)
    ImageDraw.Draw(image).text(
        (start_x - left, start_y - top),
        char,
        font=font,
        fill=0,
    )
    rendered = image.resize((128, 128), Image.Resampling.BILINEAR)
    pixels = np.array(rendered, dtype=np.uint8, copy=True)
    if pixels.min() == 255:
        raise ValueError(f"{font_path.name} did not render U+{ord(char):04X}.")
    return pixels


def _load_runtime(checkpoint_path: Path, device_name: str) -> tuple[Any, Any, Any]:
    import torch
    from torchvision import transforms

    if not (_MXFONT_ROOT / "models" / "generator.py").is_file():
        raise RuntimeError(
            "MX-Font submodule is missing. Run "
            "`git submodule update --init python_engine/vendor/mxfont`."
        )
    if not checkpoint_path.is_file():
        raise FileNotFoundError(f"MX-Font checkpoint not found: {checkpoint_path}")

    vendor_path = str(_MXFONT_ROOT)
    if vendor_path not in sys.path:
        sys.path.insert(0, vendor_path)
    from sconf import Config
    from models import Generator

    device = torch.device(device_name)
    if device.type == "cuda" and not torch.cuda.is_available():
        raise RuntimeError("CUDA was requested but is not available.")

    config = Config(str(_MXFONT_ROOT / "cfgs" / "defaults.yaml"))
    config.g_args.dec.out = "tanh"
    model = Generator(1, config.C, 1, **config.g_args)
    checkpoint = torch.load(
        checkpoint_path,
        map_location="cpu",
        weights_only=True,
    )
    weights = checkpoint.get("generator_ema", checkpoint)
    model.load_state_dict(weights)
    model.to(device)
    return model, device, transforms.Compose(
        [
            transforms.ToTensor(),
            transforms.Normalize([0.5], [0.5]),
        ]
    )


def _episode_tensors(
    font_path: Path,
    source_path: Path,
    style_chars: tuple[str, ...],
    target_char: str,
    device: Any,
    transform: Any,
) -> tuple[Any, Any, Any]:
    import torch

    style_images = torch.stack(
        [
            transform(_render_font_char(font_path, char))
            for char in style_chars
        ]
    ).unsqueeze(0).to(device)
    content_image = (
        transform(_render_font_char(source_path, target_char))
        .unsqueeze(0)
        .unsqueeze(0)
        .to(device)
    )
    target_image = (
        transform(_render_font_char(font_path, target_char))
        .unsqueeze(0)
        .to(device)
    )
    return style_images, content_image, target_image


def _evaluate(
    model: Any,
    fonts: list[tuple[Path, tuple[str, ...]]],
    anchor_path: Path,
    test_chars: tuple[str, ...],
    reference_chars: tuple[str, ...],
    device: Any,
    transform: Any,
    *,
    save_dir: Path | None = None,
) -> dict[str, Any]:
    import torch

    if save_dir is not None:
        from PIL import Image

        save_dir.mkdir(parents=True, exist_ok=True)

    records: list[dict[str, Any]] = []
    model.eval()
    with torch.inference_mode():
        for font_path, supported_chars in fonts:
            supported = set(supported_chars)
            refs = tuple(char for char in reference_chars if char in supported)
            if len(refs) < 2:
                continue
            for char in test_chars:
                if char not in supported or char in refs:
                    continue
                try:
                    style, content, target = _episode_tensors(
                        font_path, anchor_path, refs, char, device, transform
                    )
                except (OSError, ValueError):
                    continue
                prediction = model.gen_from_style_char(style, content)
                l1 = torch.nn.functional.l1_loss(prediction, target).item()
                generated_mask = prediction[0, 0].cpu().numpy() < 0.0
                target_mask = target[0, 0].cpu().numpy() < 0.0
                union = np.logical_or(generated_mask, target_mask).sum()
                intersection = np.logical_and(generated_mask, target_mask).sum()
                records.append(
                    {
                        "font": font_path.name,
                        "character": f"U+{ord(char):04X}",
                        "l1": l1,
                        "iou": float(intersection / union) if union else 1.0,
                    }
                )
                if save_dir is not None:
                    pixels = (
                        (prediction[0, 0].cpu().numpy() + 1.0) * 127.5
                    ).clip(0, 255).astype(np.uint8)
                    filename = f"{font_path.stem}-U+{ord(char):04X}.png"
                    Image.fromarray(pixels).save(save_dir / filename)

    if not records:
        raise ValueError("No held-out glyphs were available for validation.")
    return {
        "mean_l1": float(np.mean([item["l1"] for item in records])),
        "mean_iou": float(np.mean([item["iou"] for item in records])),
        "glyph_count": len(records),
        "per_glyph": records,
    }


def run_adaptation(
    workspace: Path,
    *,
    steps: int = 20,
    eval_every: int = 5,
    patience: int = 3,
    learning_rate: float = 1e-5,
    device_name: str | None = None,
    checkpoint_path: Path | None = None,
    seed: int = 2026,
) -> dict[str, Any]:
    import torch

    workspace = workspace.expanduser().resolve()
    summary_path = workspace / "dataset_summary.json"
    if not summary_path.is_file():
        raise FileNotFoundError(
            f"Prepared dataset summary not found: {summary_path}. "
            "Run `arabic-mxfont prepare` first."
        )
    summary = json.loads(summary_path.read_text(encoding="utf-8"))
    if not _ARABIC_ANCHOR.is_file():
        raise FileNotFoundError(f"Arabic anchor font not found: {_ARABIC_ANCHOR}")
    if steps < 1 or eval_every < 1 or patience < 1:
        raise ValueError("steps, eval_every, and patience must all be positive.")
    if not math.isfinite(learning_rate) or learning_rate <= 0:
        raise ValueError("learning_rate must be a finite positive number.")
    if device_name is None:
        device_name = "cuda" if torch.cuda.is_available() else "cpu"

    random.seed(seed)
    np.random.seed(seed)
    torch.manual_seed(seed)
    if device_name == "cuda":
        torch.cuda.manual_seed_all(seed)

    checkpoint_path = checkpoint_path or (_MXFONT_ROOT / "generator.pth")
    checkpoint_path = checkpoint_path.expanduser().resolve()
    model, device, transform = _load_runtime(checkpoint_path, device_name)

    train_dir = workspace / "data" / "train"
    val_dir = workspace / "data" / "val"

    def collect(font_dir: Path, names: list[str]) -> list[tuple[Path, tuple[str, ...]]]:
        fonts = []
        for name in names:
            path = font_dir / name
            char_file = path.with_suffix(".txt")
            if not path.is_file() or not char_file.is_file():
                raise FileNotFoundError(f"Prepared font data is incomplete: {path}")
            chars = tuple(char_file.read_text(encoding="utf-8"))
            fonts.append((path, chars))
        return fonts

    training_chars = set(summary["training_characters"])
    training_fonts = collect(train_dir, summary["training_fonts"])
    training_fonts = [
        (path, chars)
        for path, chars in training_fonts
        if len(set(chars).intersection(training_chars)) >= 3
    ]
    validation_fonts = collect(val_dir, summary["validation_fonts"])
    if not training_fonts:
        raise ValueError("No training font contains at least three eligible Arabic letters.")
    reference_chars = tuple(
        char for char in _STYLE_REFERENCE_CHARS if char in training_chars
    )
    if len(reference_chars) < 2:
        raise ValueError("The training split lacks enough standard Arabic style references.")
    test_chars = tuple(
        char
        for char in _HELD_OUT_CHARS
        if char in summary["validation_characters"]
    )
    if len(test_chars) < 2:
        raise ValueError("The validation split lacks enough held-out Arabic letters.")

    baseline = _evaluate(
        model,
        validation_fonts,
        _ARABIC_ANCHOR,
        test_chars,
        reference_chars,
        device,
        transform,
    )
    best_score = _validation_score(baseline)
    best_loss = baseline["mean_l1"]
    best_iou = baseline["mean_iou"]
    best_state = copy.deepcopy(model.state_dict())
    run_dir = workspace / "runs" / "fewshot-adaptation"
    model_path = run_dir / "best_generator.pth"
    run_dir.mkdir(parents=True, exist_ok=True)
    torch.save(best_state, model_path)

    optimizer = torch.optim.Adam(model.parameters(), lr=learning_rate)
    history = [
        {
            "step": 0,
            "train_loss": None,
            "val_l1": best_loss,
            "val_iou": best_iou,
            "val_score": best_score,
            "reward": 0.0,
            "accepted": True,
        }
    ]
    no_improvement = 0
    started = time.monotonic()
    train_loss = float("nan")

    skipped_episodes = 0
    for step in range(1, steps + 1):
        for _ in range(32):
            font_path, supported_chars = random.choice(training_fonts)
            available = tuple(
                char
                for char in supported_chars
                if char in training_chars and char in _ARABIC_LETTERS_FOR_EPISODES
            )
            if len(available) < 3:
                skipped_episodes += 1
                continue
            target_char = random.choice(available)
            style_pool = tuple(char for char in available if char != target_char)
            style_chars = tuple(random.sample(style_pool, k=min(4, len(style_pool))))
            try:
                style, content, target = _episode_tensors(
                    font_path, _ARABIC_ANCHOR, style_chars, target_char, device, transform
                )
                break
            except (OSError, ValueError):
                skipped_episodes += 1
        else:
            raise RuntimeError("Could not render a usable training episode after 32 attempts.")
        model.train()
        optimizer.zero_grad(set_to_none=True)
        prediction = model.gen_from_style_char(style, content)
        pixel_loss = torch.nn.functional.l1_loss(prediction, target)
        pred_edges = (
            prediction[:, :, :, 1:] - prediction[:, :, :, :-1]
        )
        target_edges = target[:, :, :, 1:] - target[:, :, :, :-1]
        pred_vertical_edges = prediction[:, :, 1:, :] - prediction[:, :, :-1, :]
        target_vertical_edges = target[:, :, 1:, :] - target[:, :, :-1, :]
        edge_loss = (
            torch.nn.functional.l1_loss(pred_edges, target_edges)
            + torch.nn.functional.l1_loss(
                pred_vertical_edges, target_vertical_edges
            )
        )
        train_loss_tensor = pixel_loss + 0.25 * edge_loss
        train_loss_tensor.backward()
        torch.nn.utils.clip_grad_norm_(model.parameters(), max_norm=1.0)
        optimizer.step()
        train_loss = float(train_loss_tensor.detach().item())

        if step % eval_every != 0 and step != steps:
            continue
        candidate = _evaluate(
            model,
            validation_fonts,
            _ARABIC_ANCHOR,
            test_chars,
            reference_chars,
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
            best_loss = candidate["mean_l1"]
            best_iou = candidate["mean_iou"]
            best_state = copy.deepcopy(model.state_dict())
            torch.save(best_state, model_path)
            no_improvement = 0
        else:
            no_improvement += 1
            model.load_state_dict(best_state)
            for group in optimizer.param_groups:
                group["lr"] *= 0.5
            if no_improvement >= patience:
                break

    model.load_state_dict(best_state)
    final = _evaluate(
        model,
        validation_fonts,
        _ARABIC_ANCHOR,
        test_chars,
        reference_chars,
        device,
        transform,
        save_dir=run_dir / "generated",
    )
    report = {
        "model": "MX-Font few-shot supervised adaptation",
        "pretrained_checkpoint": str(checkpoint_path),
        "adapted_checkpoint": str(model_path),
        "device": str(device),
        "seed": seed,
        "requested_steps": steps,
        "completed_steps": history[-1]["step"],
        "skipped_unrenderable_episodes": skipped_episodes,
        "learning_rate": learning_rate,
        "reference_characters": [f"U+{ord(char):04X}" for char in reference_chars],
        "validation_target_characters": [
            f"U+{ord(char):04X}" for char in test_chars
        ],
        "validation_fonts": [path.name for path, _ in validation_fonts],
        "baseline": baseline,
        "baseline_score": _validation_score(baseline),
        "best_validation": final,
        "best_validation_score": _validation_score(final),
        "history": history,
        "elapsed_seconds": round(time.monotonic() - started, 2),
        "method_note": (
            "Supervised L1 pixel + edge loss trains on a random known glyph; "
            "reward is improvement in mean_l1 - 0.25 * mean_iou on held-out "
            "font families; "
            "target characters are excluded from the style reference set but "
            "are present in training fonts. Regressions are reverted and reduce the learning rate. "
            "This is not reinforcement learning and does not test contextual joining."
        ),
    }
    report_path = run_dir / "adaptation_report.json"
    report_path.write_text(
        json.dumps(report, ensure_ascii=True, indent=2) + "\n",
        encoding="utf-8",
    )
    return report


_ARABIC_LETTERS_FOR_EPISODES = frozenset(
    chr(codepoint) for codepoint in range(0x0600, 0x0900)
)


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(prog="arabic-mxfont-improve")
    parser.add_argument(
        "--workspace",
        type=Path,
        default=Path(".mxfont-data") / "arabic-unicode",
    )
    parser.add_argument("--steps", type=int, default=20)
    parser.add_argument("--eval-every", type=int, default=5)
    parser.add_argument("--patience", type=int, default=3)
    parser.add_argument("--learning-rate", type=float, default=1e-5)
    parser.add_argument("--device", choices=("cpu", "cuda"))
    parser.add_argument("--checkpoint", type=Path)
    parser.add_argument("--seed", type=int, default=2026)
    args = parser.parse_args(argv)
    report = run_adaptation(
        args.workspace,
        steps=args.steps,
        eval_every=args.eval_every,
        patience=args.patience,
        learning_rate=args.learning_rate,
        device_name=args.device,
        checkpoint_path=args.checkpoint,
        seed=args.seed,
    )
    print(json.dumps(report, ensure_ascii=True, indent=2))


if __name__ == "__main__":
    main()
