"""Prepare a licensed Arabic font corpus for vector and MX-Font stages.

The vector rows follow the Alpaca-style SFT shape used by VecGlypher's
reference-image pipeline. Each target is one HarfBuzz-shaped Arabic glyph
form; joining and word layout remain the responsibility of the font engine.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import random
import re
import shutil
from collections import Counter
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path
from typing import Any

import uharfbuzz as hb
from fontTools import unicodedata as font_unicode
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen
from fontTools.ttLib import TTFont
from PIL import Image, ImageDraw, ImageFont, features


_SYSTEM_PROMPT = """You are a specialized vector glyph designer creating SVG path elements.

CRITICAL REQUIREMENTS:
- Each glyph must be a complete, self-contained <path> element.
- Terminate each <path> element with a newline character.
- Output ONLY valid SVG <path> elements.
"""
_BEH = "\u0628"
_FORMS: dict[str, tuple[tuple[str, ...], int]] = {
    "isolated": (("target",), 0),
    "initial": (("target", _BEH), 0),
    "medial": ((_BEH, "target", _BEH), 1),
    "final": ((_BEH, "target"), 1),
}
_JOINING_DATA_VERSION = "14.0.0"
_JOINING_DATA_PATH = (
    Path(__file__).parent / "data" / f"ArabicShaping-{_JOINING_DATA_VERSION}.txt"
)
_JOINING_TYPES = frozenset({"R", "L", "D", "C", "U", "T"})
_FORMS_BY_JOINING_TYPE = {
    "R": ("isolated", "final"),
    "L": ("isolated", "initial"),
    "D": ("isolated", "initial", "medial", "final"),
    "C": ("isolated", "initial", "medial", "final"),
    "U": ("isolated",),
    "T": (),
}
_REFERENCE_CHARS = tuple("ابجدحرسصعفكلمنوي")
_ARABIC_CATEGORIES = {"Lo", "Lu", "Ll", "Lt"}
_NUMBER = re.compile(r"(?<![A-Za-z])[-+]?(?:\d*\.\d+|\d+\.?)(?:[eE][-+]?\d+)?")
_LICENSE_MARKERS = (
    "sil open font license",
    "open font license",
    "ofl 1.1",
    "scripts.sil.org/ofl",
)


@dataclass(frozen=True)
class FontRecord:
    path: Path
    family: str
    style: str
    sha256: str
    chars: tuple[str, ...]
    license_evidence: tuple[str, ...]
    font_id: str


def _name_value(font: TTFont, name_ids: tuple[int, ...], fallback: str) -> str:
    if "name" not in font:
        return fallback
    for name_id in name_ids:
        for record in font["name"].names:
            if record.nameID != name_id:
                continue
            try:
                value = record.toUnicode().strip()
            except Exception:
                continue
            if value:
                return value
    return fallback


def font_family_name(font: TTFont, fallback: str) -> str:
    """Group style variants using the typographic family when available."""
    family = _name_value(font, (16, 1), fallback)
    suffix = re.compile(
        r"(?i)[\s-]+(?:extra[\s-]?(?:light|bold|condensed|expanded)|"
        r"semi[\s-]?(?:bold|condensed|expanded)|"
        r"ultra[\s-]?(?:light|bold|condensed|expanded)|"
        r"thin|light|medium|bold|black|heavy|regular|italic|oblique|"
        r"condensed|expanded|narrow|wide)$"
    )
    while True:
        shortened = suffix.sub("", family).strip()
        if shortened == family:
            break
        family = shortened
    if len(family) > 7 and family.casefold().endswith("regular"):
        family = family[:-7].strip()
    return family or fallback


def family_key(family: str) -> str:
    return "".join(char for char in family.casefold() if char.isalnum())


def _arabic_letters(font: TTFont) -> tuple[str, ...]:
    joining_types = _load_joining_types()
    codepoints: set[int] = set()
    for table in font["cmap"].tables:
        if table.isUnicode():
            codepoints.update(table.cmap)
    return tuple(
        chr(codepoint)
        for codepoint in sorted(codepoints)
        if codepoint <= 0x10FFFF
        and codepoint in joining_types
        and font_unicode.script(chr(codepoint)) == "Arab"
        and font_unicode.category(chr(codepoint)) in _ARABIC_CATEGORIES
        and font_unicode.normalize("NFKC", chr(codepoint)) == chr(codepoint)
    )


def _license_evidence(font: TTFont, font_path: Path, root: Path) -> tuple[str, ...]:
    evidence: list[str] = []
    metadata = " ".join(
        record.toUnicode()
        for record in font["name"].names
        if record.nameID in {13, 14}
    )
    if any(marker in metadata.casefold() for marker in _LICENSE_MARKERS):
        evidence.append("font name table (license name/URL)")

    current = font_path.parent
    root = root.resolve()
    while current == root or root in current.parents:
        try:
            siblings = current.iterdir()
        except OSError:
            siblings = ()
        for candidate in siblings:
            lowered = candidate.name.casefold()
            if (
                not candidate.is_file()
                or candidate.suffix.casefold() not in {".txt", ".md"}
                or not any(tag in lowered for tag in ("license", "licence", "ofl"))
            ):
                continue
            try:
                content = candidate.read_text(encoding="utf-8", errors="replace")[:200_000]
            except OSError:
                continue
            if any(marker in content.casefold() for marker in _LICENSE_MARKERS):
                evidence.append(str(candidate.relative_to(root)))
        if current == root:
            break
        current = current.parent
    return tuple(sorted(set(evidence)))


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as source:
        for block in iter(lambda: source.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def scan_fonts(font_dir: Path) -> tuple[list[FontRecord], Counter[str]]:
    font_dir = font_dir.expanduser().resolve()
    if not font_dir.is_dir():
        raise ValueError(f"Font directory does not exist: {font_dir}")

    counts: Counter[str] = Counter()
    records: list[FontRecord] = []
    seen_hashes: set[str] = set()
    paths = sorted(
        (
            path
            for path in font_dir.rglob("*")
            if path.is_file()
            and path.suffix.casefold() in {".ttf", ".otf"}
            and not path.name.startswith("._")
            and "__macosx" not in {part.casefold() for part in path.parts}
        ),
        key=lambda path: path.as_posix().casefold(),
    )
    counts["font_files_seen"] = len(paths)

    for path in paths:
        try:
            font = TTFont(path, lazy=True)
            chars = _arabic_letters(font)
            if not chars:
                counts["no_arabic_letters"] += 1
                font.close()
                continue
            evidence = _license_evidence(font, path, font_dir)
            if not evidence:
                counts["excluded_without_verified_ofl"] += 1
                font.close()
                continue
            family = font_family_name(font, path.parent.name or path.stem)
            style = _name_value(font, (17, 2), "Regular")
            font.close()
            digest = _sha256(path)
        except Exception:
            counts["font_read_errors"] += 1
            continue

        if digest in seen_hashes:
            counts["duplicate_font_files"] += 1
            continue
        seen_hashes.add(digest)
        font_id = f"{digest[:16]}"
        records.append(
            FontRecord(
                path=path,
                family=family,
                style=style,
                sha256=digest,
                chars=chars,
                license_evidence=evidence,
                font_id=font_id,
            )
        )

    counts["accepted_ofl_font_files"] = len(records)
    counts["accepted_families"] = len({family_key(record.family) for record in records})
    return records, counts


def _family_splits(
    records: list[FontRecord], validation_fraction: float, seed: int
) -> dict[str, str]:
    family_names = {family_key(record.family) for record in records}
    families = sorted(family_names)
    if len(families) < 3:
        raise ValueError("At least three distinct OFL Arabic font families are required.")
    if not 0.05 <= validation_fraction <= 0.4:
        raise ValueError("validation_fraction must be between 0.05 and 0.4.")
    random.Random(seed).shuffle(families)
    validation_count = max(1, round(len(families) * validation_fraction))
    validation = set(families[:validation_count])
    return {
        family: ("validation" if family_key(family) in validation else "train")
        for family in sorted(set(record.family for record in records), key=str.casefold)
    }


def _shape_target_glyph(
    hb_font: hb.Font, codepoints: list[int], target_cluster: int
) -> int | None:
    buffer = hb.Buffer()
    buffer.add_codepoints(codepoints)
    buffer.direction = "rtl"
    buffer.script = "arab"
    buffer.language = "ar"
    hb.shape(hb_font, buffer)
    glyph_ids = [
        info.codepoint
        for info in buffer.glyph_infos
        if info.cluster == target_cluster
    ]
    if len(glyph_ids) != 1 or glyph_ids[0] == 0:
        return None
    return glyph_ids[0]


@lru_cache(maxsize=1)
def _load_joining_types() -> dict[int, str]:
    try:
        lines = _JOINING_DATA_PATH.read_text(encoding="utf-8").splitlines()
    except OSError as error:
        raise RuntimeError(
            f"Could not read Unicode ArabicShaping data: {_JOINING_DATA_PATH}"
        ) from error
    if not lines or not lines[0].startswith(
        f"# ArabicShaping-{_JOINING_DATA_VERSION}.txt"
    ):
        raise RuntimeError(
            f"Unexpected Unicode ArabicShaping data version: {_JOINING_DATA_PATH}"
        )

    joining_types: dict[int, str] = {}
    for line_number, line in enumerate(lines, start=1):
        record = line.split("#", 1)[0].strip()
        if not record:
            continue
        fields = [field.strip() for field in record.split(";")]
        if len(fields) != 4:
            raise RuntimeError(
                f"Malformed ArabicShaping record at line {line_number}."
            )
        try:
            codepoint = int(fields[0], 16)
        except ValueError as error:
            raise RuntimeError(
                f"Invalid code point in ArabicShaping line {line_number}."
            ) from error
        joining_type = fields[2]
        if joining_type not in _JOINING_TYPES:
            raise RuntimeError(
                f"Invalid joining type in ArabicShaping line {line_number}."
            )
        if codepoint in joining_types:
            raise RuntimeError(
                f"Duplicate code point in ArabicShaping line {line_number}."
            )
        joining_types[codepoint] = joining_type
    return joining_types


def _joining_type(char: str) -> str:
    if len(char) != 1:
        raise ValueError("Joining type lookup requires exactly one character.")
    joining_type = _load_joining_types().get(ord(char))
    if joining_type is not None:
        return joining_type
    if font_unicode.category(char) in {"Mn", "Me", "Cf"}:
        return "T"
    return "U"


def _forms_for_joining_type(joining_type: str) -> tuple[str, ...]:
    try:
        return _FORMS_BY_JOINING_TYPE[joining_type]
    except KeyError as error:
        raise ValueError(f"Unknown Arabic joining type: {joining_type!r}") from error


def _supported_contextual_forms(char: str) -> tuple[str, ...]:
    joining_type = _joining_type(char)
    forms = _forms_for_joining_type(joining_type)
    if not forms:
        raise ValueError(
            f"U+{ord(char):04X} has transparent joining type and is not a glyph target."
        )
    return forms


def _context(target: str, form: str) -> tuple[list[int], int]:
    if len(target) != 1:
        raise ValueError("Contextual glyph target must be exactly one character.")
    if form not in _FORMS:
        raise ValueError(f"Unknown Arabic contextual form: {form!r}")
    if form not in _supported_contextual_forms(target):
        raise ValueError(
            f"U+{ord(target):04X} with joining type {_joining_type(target)} "
            f"cannot take the {form} form."
        )
    template, target_index = _FORMS[form]
    chars = [target if item == "target" else item for item in template]
    return [ord(char) for char in chars], target_index


def _round_path_numbers(path_data: str) -> str:
    def format_number(match: re.Match[str]) -> str:
        value = round(float(match.group(0)), 1)
        if value == 0:
            return "0"
        return f"{value:.1f}".rstrip("0").rstrip(".")

    return _NUMBER.sub(format_number, path_data)


def _glyph_path(font: TTFont, glyph_name: str) -> str | None:
    upm = int(font["head"].unitsPerEm)
    if upm <= 0:
        return None
    glyph_set = font.getGlyphSet()
    pen = SVGPathPen(glyph_set)
    scale = 1000.0 / upm
    glyph_set[glyph_name].draw(
        TransformPen(pen, (scale, 0, 0, -scale, 0, 1000))
    )
    path_data = _round_path_numbers(pen.getCommands())
    if not path_data:
        return None
    return f'<path d="{path_data}" />\n'


def _render_reference(
    font: ImageFont.FreeTypeFont, char: str, destination: Path, size: int
) -> bool:
    probe = Image.new("L", (1, 1), 255)
    drawer = ImageDraw.Draw(probe)
    shaping_args = (
        {"direction": "rtl", "language": "ar"}
        if features.check_feature("raqm")
        else {}
    )
    try:
        left, top, right, bottom = drawer.textbbox(
            (0, 0), char, font=font, **shaping_args
        )
        width = max(1, right - left) + size // 4
        height = max(1, bottom - top) + size // 4
        image = Image.new("L", (width, height), 255)
        ImageDraw.Draw(image).text(
            (size // 8 - left, size // 8 - top),
            char,
            font=font,
            fill=0,
            **shaping_args,
        )
        if image.getbbox() is None or image.getextrema() == (255, 255):
            return False
        destination.parent.mkdir(parents=True, exist_ok=True)
        image.save(destination, format="PNG")
        return True
    except (OSError, ValueError, KeyError):
        return False


def _reference_paths(
    chars: tuple[str, ...],
    target: str,
    font_id: str,
    image_map: dict[str, str],
    count: int,
    seed: int,
) -> list[str]:
    candidates = [char for char in chars if char != target and char in image_map]
    candidates.sort(
        key=lambda char: hashlib.sha256(
            f"{seed}:{font_id}:{ord(target)}:{ord(char)}".encode("utf-8")
        ).digest()
    )
    return [image_map[char] for char in candidates[:count]]


def prepare_corpus(
    font_dir: Path,
    output_dir: Path,
    *,
    validation_fraction: float = 0.1,
    num_references: int = 4,
    reference_size: int = 128,
    seed: int = 2026,
) -> dict[str, Any]:
    """Create VecGlypher-style image-reference SFT rows and MX-Font inputs."""
    if not 1 <= num_references <= 8:
        raise ValueError("num_references must be between 1 and 8.")
    output_dir = output_dir.expanduser().resolve()
    if output_dir.exists() and any(output_dir.iterdir()):
        raise ValueError(f"Output directory is not empty: {output_dir}")

    records, counts = scan_fonts(font_dir)
    if len(records) < 3:
        raise ValueError("Fewer than three Arabic fonts with verified SIL OFL evidence were found.")
    family_splits = _family_splits(records, validation_fraction, seed)
    output_dir.mkdir(parents=True, exist_ok=True)
    fonts_dir = output_dir / "mxfont_fonts"
    images_dir = output_dir / "references"
    vectors_dir = output_dir / "vectors"
    fonts_dir.mkdir()
    images_dir.mkdir()
    vectors_dir.mkdir()

    manifest_path = output_dir / "font_manifest.jsonl"
    staged_records: list[tuple[FontRecord, Path]] = []
    with manifest_path.open("w", encoding="utf-8") as manifest:
        for record in records:
            suffix = record.path.suffix.lower()
            staged_path = fonts_dir / f"{record.font_id}{suffix}"
            shutil.copy2(record.path, staged_path)
            split = family_splits[record.family]
            manifest.write(
                json.dumps(
                    {
                        "font_id": record.font_id,
                        "family": record.family,
                        "style": record.style,
                        "source_path": str(record.path),
                        "staged_path": str(staged_path.relative_to(output_dir)),
                        "sha256": record.sha256,
                        "license": "SIL Open Font License 1.1",
                        "license_evidence": list(record.license_evidence),
                        "arabic_characters": "".join(record.chars),
                        "family_split": split,
                    },
                    ensure_ascii=False,
                )
                + "\n"
            )
            staged_records.append((record, staged_path))

    (output_dir / "family_splits.json").write_text(
        json.dumps(family_splits, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )

    rows_by_split: dict[str, Path] = {
        "train": vectors_dir / "train.jsonl",
        "validation": vectors_dir / "validation.jsonl",
    }
    row_counts: Counter[str] = Counter()
    font_errors: list[dict[str, str]] = []
    with (
        rows_by_split["train"].open("w", encoding="utf-8") as train_file,
        rows_by_split["validation"].open("w", encoding="utf-8") as validation_file,
    ):
        output_files = {"train": train_file, "validation": validation_file}
        for record, staged_path in staged_records:
            try:
                font = TTFont(staged_path, lazy=False)
                blob = hb.Blob.from_file_path(str(staged_path))
                face = hb.Face(blob)
                hb_font = hb.Font(face)
                hb.ot_font_set_funcs(hb_font)
                upm = int(font["head"].unitsPerEm)
                hb_font.scale = (upm, upm)
                image_font = ImageFont.truetype(
                    str(staged_path),
                    reference_size,
                    layout_engine=(
                        ImageFont.Layout.RAQM
                        if features.check_feature("raqm")
                        else ImageFont.Layout.BASIC
                    ),
                )
            except Exception as error:
                font_errors.append(
                    {"font_id": record.font_id, "error": type(error).__name__}
                )
                continue

            image_map: dict[str, str] = {}
            reference_chars = [
                char for char in _REFERENCE_CHARS if char in record.chars
            ]
            if len(reference_chars) < num_references + 1:
                for char in record.chars:
                    if char not in reference_chars:
                        reference_chars.append(char)
                    if len(reference_chars) >= num_references + 1:
                        break
            for char in reference_chars:
                relative = Path("references") / record.font_id / f"U{ord(char):04X}.png"
                destination = output_dir / relative
                if _render_reference(image_font, char, destination, reference_size):
                    image_map[char] = relative.as_posix()

            glyph_order = font.getGlyphOrder()
            split = family_splits[record.family]
            destination_file = output_files[split]
            for target in record.chars:
                joining_type = _joining_type(target)
                for form in _forms_for_joining_type(joining_type):
                    codepoints, target_cluster = _context(target, form)
                    glyph_id = _shape_target_glyph(hb_font, codepoints, target_cluster)
                    if glyph_id is None or glyph_id >= len(glyph_order):
                        continue
                    glyph_name = glyph_order[glyph_id]
                    path_element = _glyph_path(font, glyph_name)
                    if path_element is None:
                        continue
                    refs = _reference_paths(
                        record.chars,
                        target,
                        record.font_id,
                        image_map,
                        num_references,
                        seed,
                    )
                    if not refs:
                        continue
                    instruction = (
                        "Font design requirements: faithfully match the provided "
                        "reference images for style and metrics.\n"
                        f"Text content: U+{ord(target):04X} ({target})\n"
                        f"Arabic contextual form: {form}\n"
                        + "<image>" * len(refs)
                    )
                    metadata = {
                        "font_id": record.font_id,
                        "family": record.family,
                        "style": record.style,
                        "target_codepoint": f"U+{ord(target):04X}",
                        "target_character": target,
                        "contextual_form": form,
                        "joining_type": joining_type,
                        "context_codepoints": [f"U+{codepoint:04X}" for codepoint in codepoints],
                        "glyph_id": glyph_id,
                        "glyph_name": glyph_name,
                        "units_per_em": upm,
                        "license": "SIL Open Font License 1.1",
                    }
                    row = {
                        "instruction": instruction,
                        "system": _SYSTEM_PROMPT,
                        "output": path_element,
                        "images": refs,
                        "metadata": json.dumps(metadata, ensure_ascii=False),
                    }
                    destination_file.write(json.dumps(row, ensure_ascii=False) + "\n")
                    row_counts[split] += 1
            font.close()

    summary = {
        **dict(counts),
        "font_read_or_render_errors": font_errors,
        "font_files_in_vector_dataset": len(staged_records) - len(font_errors),
        "family_splits": {
            split: len({
                family_key(family)
                for family, value in family_splits.items()
                if value == split
            })
            for split in ("train", "validation")
        },
        "sft_rows": dict(row_counts),
        "reference_images": sum(1 for _ in images_dir.rglob("*.png")),
        "reference_count_per_example": num_references,
        "reference_glyphs_per_font_max": len(_REFERENCE_CHARS),
        "joining_type_data_version": _JOINING_DATA_VERSION,
        "contextual_form_policy": {
            joining_type: list(forms)
            for joining_type, forms in _FORMS_BY_JOINING_TYPE.items()
        },
        "vector_dataset": {
            "train": str(rows_by_split["train"].relative_to(output_dir)),
            "validation": str(rows_by_split["validation"].relative_to(output_dir)),
        },
        "mxfont_font_dir": str(fonts_dir),
        "mxfont_family_split_manifest": str(output_dir / "family_splits.json"),
        "seed": seed,
    }
    (output_dir / "dataset_summary.json").write_text(
        json.dumps(summary, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    dataset_info = {
        split: {
            "file_name": path.relative_to(output_dir).as_posix(),
            "formatting": "alpaca",
            "columns": {
                "system": "system",
                "prompt": "instruction",
                "response": "output",
                "images": "images",
            },
        }
        for split, path in rows_by_split.items()
    }
    (output_dir / "dataset_info.json").write_text(
        json.dumps(dataset_info, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    return summary


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(
        prog="arabic-font-corpus",
        description="Prepare licensed Arabic TTF/OTF fonts for VecGlypher and MX-Font stages.",
    )
    subparsers = parser.add_subparsers(dest="command", required=True)
    prepare = subparsers.add_parser(
        "prepare", help="filter explicit SIL OFL fonts and build both model inputs"
    )
    prepare.add_argument("--fonts-dir", type=Path, required=True)
    prepare.add_argument("--output-dir", type=Path, required=True)
    prepare.add_argument("--validation-fraction", type=float, default=0.1)
    prepare.add_argument("--num-references", type=int, default=4)
    prepare.add_argument("--reference-size", type=int, default=128)
    prepare.add_argument("--seed", type=int, default=2026)
    args = parser.parse_args(argv)

    summary = prepare_corpus(
        args.fonts_dir,
        args.output_dir,
        validation_fraction=args.validation_fraction,
        num_references=args.num_references,
        reference_size=args.reference_size,
        seed=args.seed,
    )
    print(json.dumps(summary, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
