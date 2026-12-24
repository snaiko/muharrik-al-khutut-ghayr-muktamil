from __future__ import annotations

import argparse
import itertools
import json
import shutil
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from fontTools import unicodedata as font_unicode
from fontTools.pens.boundsPen import BoundsPen
from fontTools.ttLib import TTFont

from .font_corpus import family_key, font_family_name


_MXFONT_ROOT = Path(__file__).resolve().parents[2] / "vendor" / "mxfont"
_ARABIC_ANCHOR = (
    Path(__file__).resolve().parent / "data" / "NotoNaskhArabic-wght.ttf"
)
_ARABIC_LETTERS = tuple(
    chr(codepoint)
    for codepoint in range(0x0600, 0x0900)
    if font_unicode.script(chr(codepoint)) == "Arab"
    and font_unicode.category(chr(codepoint)) in {"Lo", "Lu", "Ll", "Lt"}
    and font_unicode.normalize("NFC", chr(codepoint)) == chr(codepoint)
)


@dataclass(frozen=True)
class FontInfo:
    path: Path
    family: str
    chars: frozenset[str]


def _font_info(path: Path) -> FontInfo:
    font = TTFont(path, lazy=True)
    try:
        cmap = font.getBestCmap() or {}
        glyphs = font.getGlyphSet()
        visible: set[str] = set()
        for char in _ARABIC_LETTERS:
            glyph_name = cmap.get(ord(char))
            if not glyph_name or glyph_name == ".notdef":
                continue
            try:
                pen = BoundsPen(glyphs)
                glyphs[glyph_name].draw(pen)
            except (KeyError, ValueError, NotImplementedError):
                continue
            if pen.bounds is not None:
                left, bottom, right, top = pen.bounds
                if right > left and top > bottom:
                    visible.add(char)
        family = font_family_name(font, path.stem)
    finally:
        font.close()

    return FontInfo(path, family, frozenset(visible))


def _font_groups(fonts: list[FontInfo]) -> dict[str, list[FontInfo]]:
    groups: dict[str, list[FontInfo]] = {}
    for font in fonts:
        key = family_key(font.family)
        groups.setdefault(key, []).append(font)
    return groups


def prepare_dataset(
    font_dir: Path,
    workspace: Path,
    family_split_manifest: Path | None = None,
) -> dict[str, Any]:
    font_dir = font_dir.expanduser().resolve()
    workspace = workspace.expanduser().resolve()
    if not font_dir.is_dir():
        raise ValueError(f"Font directory does not exist: {font_dir}")

    paths = sorted(
        (
            path
            for path in font_dir.iterdir()
            if path.is_file() and path.suffix.casefold() in {".ttf", ".otf"}
        ),
        key=lambda path: path.name.casefold(),
    )
    if len(paths) < 3:
        raise ValueError("MX-Font needs at least three font files to form train and validation sets.")

    fonts = [_font_info(path) for path in paths]
    usable = [font for font in fonts if font.chars]
    groups = _font_groups(usable)
    if len(groups) < 3:
        raise ValueError(
            "At least three distinct font families with Arabic letters are required "
            "for a family-separated train/validation split."
        )

    if family_split_manifest is None:
        candidates = []
        for validation_keys in itertools.combinations(sorted(groups), 2):
            validation_fonts = [
                font for key in validation_keys for font in groups[key]
            ]
            shared = set.intersection(*(set(font.chars) for font in validation_fonts))
            candidates.append((len(shared), validation_keys, shared))
        _, validation_keys, validation_shared = max(
            candidates, key=lambda item: (item[0], item[1])
        )
    else:
        split_manifest_path = family_split_manifest.expanduser().resolve()
        if not split_manifest_path.is_file():
            raise ValueError(f"Family split manifest does not exist: {split_manifest_path}")
        split_manifest = json.loads(split_manifest_path.read_text(encoding="utf-8"))
        if not isinstance(split_manifest, dict):
            raise ValueError("Family split manifest must be a JSON object mapping family to split.")
        split_by_family = {
            family_key(str(family)): str(split).casefold()
            for family, split in split_manifest.items()
        }
        grouped_families = {
            key: group[0].family for key, group in groups.items()
        }
        missing_families = [
            family for family in grouped_families.values()
            if family_key(family) not in split_by_family
        ]
        if missing_families:
            raise ValueError(
                "Family split manifest is missing Arabic font families: "
                + ", ".join(sorted(set(missing_families)))
            )
        invalid_splits = sorted(
            {
                split_by_family[family_key(family)]
                for family in grouped_families.values()
                if split_by_family[family_key(family)] not in {"train", "validation"}
            }
        )
        if invalid_splits:
            raise ValueError(
                "Family split values must be 'train' or 'validation'; found: "
                + ", ".join(invalid_splits)
            )
        validation_keys = tuple(
            key for key, family in grouped_families.items()
            if split_by_family[family_key(family)] == "validation"
        )
        training_keys = tuple(key for key in groups if key not in validation_keys)
        if not validation_keys or len(training_keys) < 2:
            raise ValueError(
                "The family split manifest must assign at least one family to validation "
                "and at least two families to training."
            )
        validation_fonts_for_split = [
            font for key in validation_keys for font in groups[key]
        ]
        validation_shared = set.intersection(
            *(set(font.chars) for font in validation_fonts_for_split)
        )
    training_fonts = [
        font for key, group in groups.items() if key not in validation_keys for font in group
    ]
    if len(training_fonts) < 2:
        raise ValueError("At least two training fonts must remain after the validation split.")

    if not _ARABIC_ANCHOR.is_file():
        raise FileNotFoundError(
            f"The bundled Arabic content anchor is missing: {_ARABIC_ANCHOR}"
        )
    anchor_info = _font_info(_ARABIC_ANCHOR)
    training_counts = {
        char: sum(char in font.chars for font in training_fonts)
        if char in anchor_info.chars
        else 0
        for char in _ARABIC_LETTERS
    }
    training_chars = sorted(
        char for char, count in training_counts.items() if count >= 2
    )
    validation_chars = sorted(validation_shared.intersection(training_chars))
    if len(training_chars) < 2 or len(validation_chars) < 2:
        raise ValueError(
            "The selected fonts do not share enough Arabic letters for MX-Font "
            "training and validation."
        )

    if workspace.exists() and any(workspace.iterdir()):
        raise ValueError(
            f"Workspace is not empty: {workspace}. Choose an empty directory "
            "or move its contents before preparing data."
        )
    train_dir = workspace / "data" / "train"
    val_dir = workspace / "data" / "val"
    train_dir.mkdir(parents=True)
    val_dir.mkdir(parents=True)

    def stage(font: FontInfo, destination: Path) -> None:
        target = destination / font.path.name
        shutil.copy2(font.path, target)
        chars = sorted(font.chars.intersection(training_chars))
        target.with_suffix(".txt").write_text("".join(chars), encoding="utf-8")

    for font in training_fonts:
        stage(font, train_dir)
    validation_fonts = [
        font for key in validation_keys for font in groups[key]
    ]
    for font in validation_fonts:
        stage(font, val_dir)
    anchor_font = train_dir / _ARABIC_ANCHOR.name
    shutil.copy2(_ARABIC_ANCHOR, anchor_font)
    anchor_font.with_suffix(".txt").write_text(
        "".join(sorted(anchor_info.chars.intersection(training_chars))),
        encoding="utf-8",
    )

    decomposition_path = workspace / "arabic_decomposition.json"
    primals_path = workspace / "arabic_primals.json"
    decomposition = {char: [char] for char in training_chars}
    decomposition_path.write_text(
        json.dumps(decomposition, ensure_ascii=True, indent=2) + "\n",
        encoding="utf-8",
    )
    primals_path.write_text(
        json.dumps(training_chars, ensure_ascii=True, indent=2) + "\n",
        encoding="utf-8",
    )

    n_ref = min(4, max(1, len(validation_chars) // 3))
    n_gen = min(20, len(validation_chars) - n_ref)
    config = {
        "language": "ara",
        "decomposition": str(decomposition_path),
        "primals": str(primals_path),
        "work_dir": str(workspace / "runs" / "arabic-mxfont"),
        "max_iter": 50000,
        "batch_size": 8,
        "n_workers": 0,
        "dset": {
            "train": {
                "data_dir": str(train_dir),
                "n_in_s": 3,
                "n_in_c": 3,
            },
            "val": {
                "data_dir": str(val_dir),
                "source_font": str(anchor_font),
                "n_ref": n_ref,
                "n_gen": n_gen,
            },
        },
    }
    config_path = workspace / "train_config.json"
    config_path.write_text(
        json.dumps(config, ensure_ascii=True, indent=2) + "\n",
        encoding="utf-8",
    )

    summary = {
        "training_fonts": [font.path.name for font in training_fonts],
        "training_anchor": anchor_font.name,
        "validation_fonts": [font.path.name for font in validation_fonts],
        "content_anchor": anchor_font.name,
        "content_anchor_license": "SIL Open Font License 1.1",
        "content_anchor_source": "Google Fonts / Noto Naskh Arabic",
        "unicode_database_version": font_unicode.unidata_version,
        "arabic_script_letters_supported": len(_ARABIC_LETTERS),
        "unsupported_fonts": [
            font.path.name for font in fonts if not font.chars
        ],
        "training_characters": "".join(training_chars),
        "validation_characters": "".join(validation_chars),
        "family_split_manifest": (
            str(family_split_manifest.expanduser().resolve())
            if family_split_manifest is not None
            else None
        ),
        "training_families": sorted(
            {font.family for font in training_fonts}, key=str.casefold
        ),
        "validation_families": sorted(
            {font.family for font in validation_fonts}, key=str.casefold
        ),
        "config": str(config_path),
    }
    summary_path = workspace / "dataset_summary.json"
    summary_path.write_text(
        json.dumps(summary, ensure_ascii=True, indent=2) + "\n",
        encoding="utf-8",
    )
    return summary


def _mxfont_load_data_list(
    data_dir: str | Path, char_filter: list[str] | None = None
) -> tuple[dict[str, Any], dict[str, list[str]]]:
    from datasets.ttf_utils import read_font

    key_font_dict: dict[str, Any] = {}
    key_char_dict: dict[str, list[str]] = {}
    font_paths = sorted(
        (
            path
            for path in Path(data_dir).iterdir()
            if path.is_file() and path.suffix.casefold() in {".ttf", ".otf"}
        ),
        key=lambda path: path.name.casefold(),
    )
    for font_path in font_paths:
        key = font_path.stem
        key_font_dict[key] = read_font(font_path)
        chars_path = font_path.with_suffix(".txt")
        chars = chars_path.read_text(encoding="utf-8")
        if char_filter is not None:
            chars = "".join(sorted(set(chars).intersection(char_filter)))
        key_char_dict[key] = list(chars)
    return key_font_dict, key_char_dict


def train(config_path: Path) -> None:
    config_path = config_path.expanduser().resolve()
    if not config_path.is_file():
        raise ValueError(f"Training config does not exist: {config_path}")
    if not (_MXFONT_ROOT / "train.py").is_file():
        raise RuntimeError(
            "MX-Font submodule is missing. Run "
            "`git submodule update --init python_engine/vendor/mxfont`."
        )

    vendor_path = str(_MXFONT_ROOT)
    if vendor_path not in sys.path:
        sys.path.insert(0, vendor_path)

    try:
        import torch
    except ModuleNotFoundError as error:
        if error.name != "torch":
            raise
        raise RuntimeError(
            "PyTorch is required to train MX-Font. Install its upstream dependencies "
            "in a separate compatible environment; no training was started."
        ) from error
    from PIL import ImageFont

    if not torch.cuda.is_available():
        raise RuntimeError(
            "MX-Font's upstream trainer requires CUDA. Use a Linux/CUDA environment "
            "with the MX-Font dependencies; no training was started."
        )

    set_cuda_device = torch.cuda.set_device

    def set_default_cuda_device(device: Any) -> None:
        set_cuda_device(0 if device == -1 else device)

    torch.cuda.set_device = set_default_cuda_device

    if not hasattr(ImageFont.FreeTypeFont, "getsize"):
        def getsize(font: ImageFont.FreeTypeFont, text: str, *args: Any, **kwargs: Any) -> tuple[int, int]:
            left, top, right, bottom = font.getbbox(text, *args, **kwargs)
            return right - left, bottom - top

        ImageFont.FreeTypeFont.getsize = getsize

    import datasets
    import datasets.ttf_dataset as ttf_dataset
    from torch.utils.data import DataLoader

    ttf_dataset.load_data_list = _mxfont_load_data_list

    def get_arabic_val_loader(cfg: Any, transform: Any, **kwargs: Any) -> tuple[Any, Any]:
        from datasets import TTFValDataset

        with Path(cfg.decomposition).open(encoding="utf-8") as file:
            char_filter = json.load(file)
        dataset = TTFValDataset(
            char_filter=list(char_filter),
            transform=transform,
            **cfg.dset.val,
        )
        loader = DataLoader(
            dataset,
            collate_fn=dataset.collate_fn,
            **kwargs,
        )
        return dataset, loader

    datasets.get_val_loader = get_arabic_val_loader

    import os
    import runpy

    previous_cwd = Path.cwd()
    previous_argv = sys.argv
    try:
        os.chdir(_MXFONT_ROOT)
        sys.argv = [str(_MXFONT_ROOT / "train.py"), str(config_path)]
        runpy.run_path(str(_MXFONT_ROOT / "train.py"), run_name="__main__")
    finally:
        sys.argv = previous_argv
        os.chdir(previous_cwd)


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(prog="arabic-mxfont")
    subparsers = parser.add_subparsers(dest="command", required=True)

    prepare_parser = subparsers.add_parser(
        "prepare", help="prepare a local Arabic-font train/validation dataset"
    )
    prepare_parser.add_argument("--fonts-dir", type=Path, required=True)
    prepare_parser.add_argument(
        "--family-split-manifest",
        type=Path,
        help="Reuse family assignments created by arabic-font-corpus prepare.",
    )
    prepare_parser.add_argument(
        "--workspace",
        type=Path,
        default=Path(".mxfont-data") / "arabic-unicode",
    )

    train_parser = subparsers.add_parser(
        "train", help="train the prepared Arabic MX-Font model"
    )
    train_parser.add_argument(
        "--config",
        type=Path,
        default=Path(".mxfont-data") / "arabic" / "train_config.json",
    )

    improve_parser = subparsers.add_parser(
        "improve",
        help="adapt the published checkpoint with held-out validation and rollback",
    )
    improve_parser.add_argument(
        "--workspace",
        type=Path,
        default=Path(".mxfont-data") / "arabic-unicode",
    )
    improve_parser.add_argument("--steps", type=int, default=20)
    improve_parser.add_argument("--eval-every", type=int, default=5)
    improve_parser.add_argument("--patience", type=int, default=3)
    improve_parser.add_argument("--learning-rate", type=float, default=1e-5)
    improve_parser.add_argument("--device", choices=("cpu", "cuda"))
    improve_parser.add_argument("--checkpoint", type=Path)
    improve_parser.add_argument("--seed", type=int, default=2026)

    joining_parser = subparsers.add_parser(
        "improve-joining",
        help="adapt MX-Font to Arabic isolated and connected letter forms",
    )
    joining_parser.add_argument(
        "--fonts-dir",
        type=Path,
        default=Path(r"C:\Windows\Fonts"),
    )
    joining_parser.add_argument(
        "--workspace",
        type=Path,
        default=Path(".mxfont-data") / "arabic-unicode",
    )
    joining_parser.add_argument("--steps", type=int, default=20)
    joining_parser.add_argument("--eval-every", type=int, default=5)
    joining_parser.add_argument("--patience", type=int, default=3)
    joining_parser.add_argument("--learning-rate", type=float, default=1e-5)
    joining_parser.add_argument("--eval-per-form", type=int, default=4)
    joining_parser.add_argument("--device", choices=("cpu", "cuda"))
    joining_parser.add_argument("--checkpoint", type=Path)
    joining_parser.add_argument("--seed", type=int, default=2026)

    args = parser.parse_args(argv)
    if args.command == "prepare":
        print(
            json.dumps(
                prepare_dataset(
                    args.fonts_dir,
                    args.workspace,
                    args.family_split_manifest,
                ),
                indent=2,
            )
        )
    elif args.command == "train":
        train(args.config)
    elif args.command == "improve":
        from .mxfont_adaptation import run_adaptation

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
    else:
        from .mxfont_joining import run_joining_adaptation

        report = run_joining_adaptation(
            args.fonts_dir,
            args.workspace,
            steps=args.steps,
            eval_every=args.eval_every,
            patience=args.patience,
            learning_rate=args.learning_rate,
            eval_per_form=args.eval_per_form,
            device_name=args.device,
            checkpoint_path=args.checkpoint,
            seed=args.seed,
        )
        print(json.dumps(report, ensure_ascii=True, indent=2))


if __name__ == "__main__":
    main()
