import argparse
import hashlib
import io
import json
from collections import Counter, defaultdict
from pathlib import Path, PurePosixPath
from zipfile import ZipFile

from fontTools.ttLib import TTFont

from arabic_font_engine.font_corpus import _LICENSE_MARKERS, _arabic_letters


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--archive", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    output = args.output.resolve()
    if output.exists() and any(output.iterdir()):
        raise ValueError(f"Output directory is not empty: {output}")
    output.mkdir(parents=True, exist_ok=True)
    counts = Counter()
    seen = set()

    with ZipFile(args.archive) as archive:
        files = {}
        sidecars = defaultdict(list)
        for info in archive.infolist():
            path = PurePosixPath(info.filename.replace("\\", "/"))
            if info.is_dir() or "__MACOSX" in path.parts or path.name.startswith("._"):
                continue
            if path.is_absolute() or ".." in path.parts:
                continue
            files[path] = info
            if path.suffix.casefold() in {".txt", ".md"} and any(
                word in path.name.casefold() for word in ("license", "licence", "ofl")
            ):
                sidecars[path.parent].append(info)

        with (output / "source_manifest.jsonl").open("w", encoding="utf-8") as manifest:
            for path, info in sorted(files.items(), key=lambda item: str(item[0]).casefold()):
                if path.suffix.casefold() not in {".ttf", ".otf"}:
                    continue
                counts["font_entries"] += 1
                try:
                    data = archive.read(info)
                    with TTFont(io.BytesIO(data), lazy=True) as font:
                        if not _arabic_letters(font):
                            counts["no_arabic"] += 1
                            continue
                        metadata = " ".join(
                            record.toUnicode()
                            for record in font["name"].names
                            if record.nameID in {13, 14}
                        )
                    evidence = []
                    licenses = []
                    if any(marker in metadata.casefold() for marker in _LICENSE_MARKERS):
                        evidence.append("font name table")
                    parent = path.parent
                    while len(parent.parts) > 1:
                        for license_info in sidecars.get(parent, []):
                            content = archive.read(license_info)
                            text = content.decode("utf-8", errors="replace").casefold()
                            if any(marker in text for marker in _LICENSE_MARKERS):
                                evidence.append(license_info.filename)
                                licenses.append(content)
                        parent = parent.parent
                    if not evidence:
                        counts["no_ofl_evidence"] += 1
                        continue
                    digest = hashlib.sha256(data).hexdigest()
                    if digest in seen:
                        counts["duplicate"] += 1
                        continue
                    seen.add(digest)
                    destination = output / digest
                    destination.mkdir()
                    (destination / ("font" + path.suffix.casefold())).write_bytes(data)
                    for index, license_data in enumerate(licenses):
                        (destination / f"license_{index}.txt").write_bytes(license_data)
                    manifest.write(
                        json.dumps(
                            {"archive_path": str(path), "sha256": digest, "evidence": evidence},
                            ensure_ascii=False,
                        ) + "\n"
                    )
                    counts["accepted"] += 1
                except Exception:
                    counts["read_errors"] += 1

    (output / "import_summary.json").write_text(
        json.dumps(dict(counts), indent=2) + "\n", encoding="utf-8"
    )
    print(json.dumps(dict(counts), indent=2))


if __name__ == "__main__":
    main()
