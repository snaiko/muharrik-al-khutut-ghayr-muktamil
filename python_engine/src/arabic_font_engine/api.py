from __future__ import annotations

"""Async HTTP API for the Arabic image/vector font engine."""

import os
from pathlib import Path
import re
import shutil
import tempfile
from typing import Annotated

from fastapi import BackgroundTasks, FastAPI, File, Form, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field
from starlette.concurrency import run_in_threadpool
from starlette.responses import Response
import uvicorn

from .engine import ARABIC_LETTERS, REQUIRED_IMAGE_LETTERS, BuildSettings, build_font, build_font_from_form_images, build_font_from_vectors, required_arabic_form_keys, ttf_to_woff2
from .preprocessing import normalize_glyph_images
from .reference_font import REFERENCE_FONT_FILENAME, REFERENCE_LICENSE_FILENAME, read_reference_font, read_reference_license

MAX_GLYPH_BYTES = 8 * 1024 * 1024
MAX_CONTEXTUAL_UPLOAD_BYTES = 64 * 1024 * 1024
MAX_FONT_BYTES = 16 * 1024 * 1024
IMAGE_NAME = re.compile(r"(?:uni|u)?([0-9a-fA-F]{4,6})\.(png|jpe?g|tiff?|bmp|webp|gif)\Z", re.IGNORECASE)
FORM_IMAGE_NAME = re.compile(r"(?:uni|u)?([0-9a-fA-F]{4,6})\.(isol|init|medi|fina)\.(png|jpe?g|tiff?|bmp|webp|gif)\Z", re.IGNORECASE)
SUPPORTED_FORMATS = {"ttf", "woff2"}

app = FastAPI(title="Arabic Image Font Engine", version="0.2.0")
allowed_origins = [origin.strip() for origin in os.getenv("ARABIC_FONT_ALLOWED_ORIGINS", "").split(",") if origin.strip()]
app.add_middleware(
    CORSMiddleware,
    allow_origins=allowed_origins,
    allow_origin_regex=r"^https?://(localhost|127\.0\.0\.1)(:\d+)?$" if not allowed_origins else None,
    allow_methods=["GET", "POST"],
    allow_headers=["*"],
)


class VectorGlyph(BaseModel):
    """A Unicode glyph represented by one or more closed point contours."""

    codepoint: int = Field(..., ge=0, le=0x10FFFF)
    contours: list[list[list[float]]] = Field(..., min_length=1)


class VectorBuildRequest(BaseModel):
    """JSON request for vector-only builds."""

    glyphs: list[VectorGlyph] = Field(..., min_length=1)
    font_name: str = Field(default="Arabic Vector Font", max_length=64)
    threshold: int = Field(default=160, ge=1, le=255)
    output_format: str = Field(default="ttf")
    allow_incomplete: bool = False


def _cleanup(path: str) -> None:
    """Remove a temporary build directory without masking response errors."""
    shutil.rmtree(path, ignore_errors=True)


def _format_name(value: str) -> str:
    """Validate and normalize a requested binary output format."""
    result = value.strip().lower()
    if result not in SUPPORTED_FORMATS:
        raise HTTPException(status_code=422, detail="صيغة الإخراج يجب أن تكون ttf أو woff2")
    return result


def _response_for_ttf(ttf_bytes: bytes, output_format: str) -> Response:
    """Return TTF or WOFF2 bytes with the correct download metadata."""
    if output_format == "woff2":
        try:
            payload = ttf_to_woff2(ttf_bytes)
        except ImportError as error:
            raise HTTPException(status_code=501, detail="دعم WOFF2 يحتاج إلى تثبيت Brotli") from error
        return Response(payload, media_type="font/woff2", headers={"Content-Disposition": 'attachment; filename="arabic-font.woff2"'})
    return Response(ttf_bytes, media_type="font/ttf", headers={"Content-Disposition": 'attachment; filename="arabic-font.ttf"'})


def _validate_complete_codepoints(codepoints: set[int], allow_incomplete: bool) -> None:
    """Reject unknown or incomplete production inventories."""
    unknown = codepoints - set(ARABIC_LETTERS)
    if unknown:
        raise HTTPException(status_code=422, detail=f"حروف Unicode غير مدعومة: {', '.join(f'U+{cp:04X}' for cp in sorted(unknown))}")
    missing = set(ARABIC_LETTERS) - codepoints
    if missing and not allow_incomplete:
        raise HTTPException(status_code=422, detail=f"توجد {len(missing)} صور ناقصة من مجموعة الحروف العربية الـ31")


def _validate_image_sources(codepoints: set[int]) -> None:
    """Require only the uploaded glyphs needed for safe dot-family derivation."""
    unknown = codepoints - set(ARABIC_LETTERS)
    if unknown:
        raise HTTPException(status_code=422, detail=f"حروف Unicode غير مدعومة: {', '.join(f'U+{cp:04X}' for cp in sorted(unknown))}")
    missing = REQUIRED_IMAGE_LETTERS - codepoints
    if missing:
        raise HTTPException(status_code=422, detail=f"توجد {len(missing)} صور مصدر لازمة: {', '.join(f'U+{cp:04X}' for cp in sorted(missing))}")


@app.get("/api/health")
def health() -> dict[str, object]:
    """Return a small machine-readable capability document."""
    return {"status": "ready", "engine": "python-fonttools", "protocol": 2, "capabilities": ["arabic-31", "arabic-manual-contextual-forms", "arabic-hamza-composition", "arabic-dot-families", "ttf", "woff2", "opentype-gsub", "opentype-gpos-kern", "opentype-mark-to-base", "opentype-mark-to-mark", "lam-alef-ligature", "harfbuzz-shape", "vector-input", "noto-naskh-arabic-reference"]}


@app.get("/api/reference-font")
def reference_font_endpoint() -> Response:
    """Download the bundled Noto Naskh Arabic font as a readable baseline."""
    return Response(
        read_reference_font(),
        media_type="font/ttf",
        headers={"Content-Disposition": f'attachment; filename="{REFERENCE_FONT_FILENAME}"'},
    )


@app.get("/api/reference-font/license")
def reference_font_license_endpoint() -> Response:
    """Expose the SIL Open Font License for the bundled reference font."""
    return Response(
        read_reference_license(),
        media_type="text/plain; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="{REFERENCE_LICENSE_FILENAME}"'},
    )


@app.post("/api/shape")
async def shape_endpoint(font: UploadFile = File(...), text: str = Form(...)) -> dict[str, object]:
    """Shape RTL Arabic text with HarfBuzz and expose glyph metrics."""
    if not text.strip() or len(text) > 2048:
        raise HTTPException(status_code=422, detail="النص مطلوب وأقصى طوله 2048 حرفًا")
    font_bytes = await font.read(MAX_FONT_BYTES + 1)
    if len(font_bytes) > MAX_FONT_BYTES:
        raise HTTPException(status_code=413, detail="حجم ملف الخط يتجاوز 16 ميغابايت")
    try:
        import uharfbuzz as hb
        from fontTools.ttLib import TTFont
        with tempfile.TemporaryDirectory(prefix="arabic-shape-") as temp_dir:
            font_path = Path(temp_dir) / "font.ttf"
            font_path.write_bytes(font_bytes)
            ttfont = TTFont(font_path)
            order = ttfont.getGlyphOrder()
            face = hb.Face(font_bytes)
            hb_font = hb.Font(face)
            upm = ttfont["head"].unitsPerEm
            hb_font.scale = (upm, upm)
            buffer = hb.Buffer()
            buffer.add_str(text)
            buffer.direction = "rtl"
            buffer.script = "arab"
            buffer.language = "ar"
            hb.shape(hb_font, buffer)
            glyphs = [{"name": order[info.codepoint], "glyphId": info.codepoint, "cluster": info.cluster, "advance": pos.x_advance, "offset": {"x": pos.x_offset, "y": pos.y_offset}} for info, pos in zip(buffer.glyph_infos, buffer.glyph_positions)]
            return {"protocol": 2, "direction": "rtl", "script": "arab", "text": text, "glyphs": glyphs}
    except Exception as error:
        raise HTTPException(status_code=422, detail=f"تعذر تشكيل النص العربي: {error}") from error


@app.post("/api/build-font")
async def build_font_endpoint(
    background_tasks: BackgroundTasks,
    glyphs: Annotated[list[UploadFile], File(...)],
    font_name: Annotated[str, Form()] = "Arabic Image Font",
    threshold: Annotated[int, Form()] = 160,
    output_format: Annotated[str, Form()] = "ttf",
) -> Response:
    """Build a font off the event loop from uploaded labelled images."""
    output_format = _format_name(output_format)
    if not 1 <= threshold <= 255:
        raise HTTPException(status_code=422, detail="عتبة التحويل يجب أن تكون بين 1 و255")
    if not font_name.strip() or len(font_name) > 64:
        raise HTTPException(status_code=422, detail="اسم الخط مطلوب ويجب ألا يتجاوز 64 حرفًا")
    if len(glyphs) > len(ARABIC_LETTERS):
        raise HTTPException(status_code=422, detail="عدد الصور يتجاوز مجموعة الحروف العربية المدعومة")

    temp_dir = Path(tempfile.mkdtemp(prefix="arabic-font-"))
    input_dir, output_path = temp_dir / "glyphs", temp_dir / "arabic-font.ttf"
    input_dir.mkdir()
    try:
        uploaded: list[tuple[str, bytes]] = []
        seen: set[int] = set()
        for upload in glyphs:
            filename = Path(upload.filename or "").name
            match = IMAGE_NAME.fullmatch(filename)
            if not match:
                raise HTTPException(status_code=422, detail="سمّ كل صورة برمز Unicode، مثل 0628.png")
            codepoint = int(match.group(1), 16)
            if codepoint in seen:
                raise HTTPException(status_code=422, detail=f"تم رفع صورة مكررة للحرف U+{codepoint:04X}")
            seen.add(codepoint)
            content = await upload.read(MAX_GLYPH_BYTES + 1)
            if len(content) > MAX_GLYPH_BYTES:
                raise HTTPException(status_code=413, detail=f"حجم الصورة {filename} يتجاوز 8 ميغابايت")
            uploaded.append((filename, content))
        _validate_image_sources(seen)
        normalized = await run_in_threadpool(normalize_glyph_images, uploaded, threshold)
        for filename, image in normalized.items():
            match = IMAGE_NAME.fullmatch(filename)
            if match is None:
                raise HTTPException(status_code=422, detail="سمّ كل صورة برمز Unicode، مثل 0628.png")
            image.save(input_dir / f"{int(match.group(1), 16):04X}.png")
        await run_in_threadpool(build_font, input_dir, output_path, BuildSettings(threshold=threshold), False, None, font_name, None)
        payload = output_path.read_bytes()
        background_tasks.add_task(_cleanup, str(temp_dir))
        return _response_for_ttf(payload, output_format)
    except HTTPException:
        _cleanup(str(temp_dir))
        raise
    except ValueError as error:
        _cleanup(str(temp_dir))
        raise HTTPException(status_code=422, detail=str(error)) from error
    except Exception as error:
        _cleanup(str(temp_dir))
        raise HTTPException(status_code=422, detail=f"تعذر بناء الخط: {error}") from error


@app.post("/api/build-font-contextual")
async def build_contextual_font_endpoint(
    background_tasks: BackgroundTasks,
    glyphs: Annotated[list[UploadFile], File(...)],
    font_name: Annotated[str, Form()] = "Arabic Handwritten Forms",
    threshold: Annotated[int, Form()] = 160,
    output_format: Annotated[str, Form()] = "ttf",
) -> Response:
    """Build a font from user-drawn Arabic isolated, initial, medial and final forms."""
    output_format = _format_name(output_format)
    if not 1 <= threshold <= 255:
        raise HTTPException(status_code=422, detail="عتبة التحويل يجب أن تكون بين 1 و255")
    if not font_name.strip() or len(font_name) > 64:
        raise HTTPException(status_code=422, detail="اسم الخط مطلوب ويجب ألا يتجاوز 64 حرفًا")
    if len(glyphs) > len(required_arabic_form_keys()):
        raise HTTPException(status_code=422, detail="عدد الصور يتجاوز مجموعة الأشكال السياقية العربية المطلوبة")

    temp_dir = Path(tempfile.mkdtemp(prefix="arabic-contextual-font-"))
    input_dir, output_path = temp_dir / "glyphs", temp_dir / "arabic-font.ttf"
    input_dir.mkdir()
    try:
        uploaded: list[tuple[str, bytes]] = []
        seen: set[tuple[int, str]] = set()
        required_forms = required_arabic_form_keys()
        total_upload_bytes = 0
        for upload in glyphs:
            filename = Path(upload.filename or "").name
            match = FORM_IMAGE_NAME.fullmatch(filename)
            if not match:
                raise HTTPException(
                    status_code=422,
                    detail="سمّ الصور بالشكل CODEPOINT.FORM.png، مثل 0628.init.png",
                )
            key = (int(match.group(1), 16), match.group(2).lower())
            if key not in required_forms:
                raise HTTPException(status_code=422, detail=f"الشكل {key[1]} غير مطلوب للحرف U+{key[0]:04X}")
            if key in seen:
                raise HTTPException(status_code=422, detail=f"تم تكرار صورة U+{key[0]:04X} للشكل {key[1]}")
            seen.add(key)
            content = await upload.read(MAX_GLYPH_BYTES + 1)
            if len(content) > MAX_GLYPH_BYTES:
                raise HTTPException(status_code=413, detail=f"حجم الصورة {filename} يتجاوز 8 ميغابايت")
            total_upload_bytes += len(content)
            if total_upload_bytes > MAX_CONTEXTUAL_UPLOAD_BYTES:
                raise HTTPException(status_code=413, detail="مجموع أحجام صور الأشكال السياقية يتجاوز 64 ميغابايت")
            uploaded.append((filename, content))

        normalized = await run_in_threadpool(normalize_glyph_images, uploaded, threshold)
        for filename, image in normalized.items():
            match = FORM_IMAGE_NAME.fullmatch(filename)
            if match is None:
                raise HTTPException(status_code=422, detail="اسم صورة الشكل السياقي غير صالح")
            image.save(input_dir / f"{int(match.group(1), 16):04X}.{match.group(2).lower()}.png")
        await run_in_threadpool(
            build_font_from_form_images,
            input_dir,
            output_path,
            BuildSettings(threshold=threshold),
            False,
            font_name,
        )
        payload = output_path.read_bytes()
        background_tasks.add_task(_cleanup, str(temp_dir))
        return _response_for_ttf(payload, output_format)
    except HTTPException:
        _cleanup(str(temp_dir))
        raise
    except ValueError as error:
        _cleanup(str(temp_dir))
        raise HTTPException(status_code=422, detail=str(error)) from error
    except Exception as error:
        _cleanup(str(temp_dir))
        raise HTTPException(status_code=422, detail=f"تعذر بناء الخط من الأشكال السياقية: {error}") from error


@app.post("/api/build-font-vectors")
async def build_vector_font_endpoint(request: VectorBuildRequest, background_tasks: BackgroundTasks) -> Response:
    """Build a font from JSON vector contours without raster decoding."""
    output_format = _format_name(request.output_format)
    vectors = {glyph.codepoint: [tuple((point[0], point[1]) for point in contour) for contour in glyph.contours] for glyph in request.glyphs}
    if len(vectors) != len(request.glyphs):
        raise HTTPException(status_code=422, detail="لا يمكن تكرار codepoint داخل طلب المتجهات")
    _validate_complete_codepoints(set(vectors), request.allow_incomplete)
    temp_dir = Path(tempfile.mkdtemp(prefix="arabic-vector-font-"))
    output_path = temp_dir / "arabic-vector-font.ttf"
    try:
        await run_in_threadpool(build_font_from_vectors, vectors, output_path, BuildSettings(threshold=request.threshold), request.allow_incomplete, request.font_name, None)
        payload = output_path.read_bytes()
        background_tasks.add_task(_cleanup, str(temp_dir))
        return _response_for_ttf(payload, output_format)
    except ValueError as error:
        _cleanup(str(temp_dir))
        raise HTTPException(status_code=422, detail=str(error)) from error
    except Exception as error:
        _cleanup(str(temp_dir))
        raise HTTPException(status_code=422, detail=f"تعذر بناء الخط المتجهي: {error}") from error


def run_server() -> None:
    """Start Uvicorn using environment-configurable host and port."""
    uvicorn.run("arabic_font_engine.api:app", host=os.getenv("ARABIC_FONT_HOST", "0.0.0.0"), port=int(os.getenv("ARABIC_FONT_PORT", "8765")), reload=False)
