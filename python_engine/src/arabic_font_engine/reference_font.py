from __future__ import annotations

"""Bundled open-license Arabic reference font."""

from importlib.resources import files

REFERENCE_FONT_FILENAME = "NotoNaskhArabic-wght.ttf"
REFERENCE_LICENSE_FILENAME = "NotoNaskhArabic-OFL.txt"
REFERENCE_FONT_NAME = "Noto Naskh Arabic"


def read_reference_font() -> bytes:
    """Read the bundled Google Fonts Noto Naskh Arabic variable TTF."""
    return (
        files("arabic_font_engine")
        .joinpath("data", REFERENCE_FONT_FILENAME)
        .read_bytes()
    )


def read_reference_license() -> bytes:
    """Read the SIL Open Font License shipped with the reference font."""
    return (
        files("arabic_font_engine")
        .joinpath("data", REFERENCE_LICENSE_FILENAME)
        .read_bytes()
    )
