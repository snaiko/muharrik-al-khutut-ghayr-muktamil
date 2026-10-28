/**
 * The normalization stage — the piece this project was missing.
 *
 * It runs AFTER any tracing engine and BEFORE the font is assembled, so it works
 * identically for all six tracing modes (pixel / potrace / ai / pixeltrace /
 * fontforge / super). No tracer code is touched.
 *
 * Two-pass design:
 *   Pass 1 — measure the raw bounding box of every traced glyph.
 *   Pass 2 — per glyph class, derive ONE shared scale from the median box height
 *            and ONE shared baseline offset from the median vertical residual,
 *            then apply them to every member of the class.
 *
 * Why a shared, median-derived scale instead of fitting each glyph to its band:
 * fitting each glyph individually destroys the natural relative size differences
 * between letters (and lets a single bad trace define its own size). Using the
 * class median keeps letters consistent with each other while a noisy outlier
 * can no longer drag the whole class off the baseline.
 */
import opentype from 'opentype.js';
import {
  CLASS_BANDS,
  GlyphClass,
  bandHeight,
  classifyGlyph,
} from './glyphClasses';
import { computeMetrics, sideBearingFor, GlyphMetrics } from './metrics';
import { median, pathBoundingBox, transformPath, Box } from './pathGeometry';
import { unionOverlaps } from './unionOverlap';

export interface RawGlyph {
  /** Character (or glyph name for Arabic positional forms). */
  char: string;
  /** Unicode code point to map, if any. */
  unicode?: number;
  /** Glyph name override (used by Arabic positional forms). */
  name?: string;
  path: opentype.Path;
  /** Force a specific class instead of deriving it from `char`. */
  forceClass?: GlyphClass;
}

export interface NormalizedGlyph {
  char: string;
  name: string;
  unicode?: number;
  path: opentype.Path;
  cls: GlyphClass;
  metrics: GlyphMetrics;
  scale: number;
  /** True when the glyph's own fit deviated so far from its class that the
   *  class scale was rejected in favour of an individual fit. */
  outlier: boolean;
}

export interface NormalizeOptions {
  /** Spacing tightness; 1 = default 4% bearings, >1 = tighter. */
  tightness?: number;
}

function percentile(values: number[], q: number): number {
  const v = [...values].filter(Number.isFinite).sort((a, b) => a - b);
  if (v.length === 0) return 0;
  const i = Math.min(v.length - 1, Math.max(0, Math.round((v.length - 1) * q)));
  return v[i];
}

/** Deviation factor beyond which a glyph is treated as an outlier trace. */
const OUTLIER_FACTOR = 2.5;

interface Measured {
  raw: RawGlyph;
  cls: GlyphClass;
  box: Box;
  ownScale: number;
}

export function normalizeGlyphs(
  rawGlyphs: RawGlyph[],
  options: NormalizeOptions = {},
): NormalizedGlyph[] {
  const tightness = options.tightness ?? 1;
  const sb = sideBearingFor(tightness);

  // ── Pass 1: measure ──────────────────────────────────────────────────────
  const measured: Measured[] = [];
  for (const raw of rawGlyphs) {
    const box = pathBoundingBox(raw.path);
    if (!box) continue;
    const h = box.y2 - box.y1;
    if (!(h > 0)) continue;
    const cls = raw.forceClass ?? classifyGlyph(raw.char);
    measured.push({ raw, cls, box, ownScale: bandHeight(cls) / h });
  }

  // ── Pass 2a: one scale per class, from the median box height ──────────────
  const byClass = new Map<GlyphClass, Measured[]>();
  for (const m of measured) {
    const list = byClass.get(m.cls) ?? [];
    list.push(m);
    byClass.set(m.cls, list);
  }

  const classScale = new Map<GlyphClass, number>();
  for (const [cls, list] of byClass) {
    const heights = list.map(m => m.box.y2 - m.box.y1);
    // Latin classes share a fixed band, so the median height defines the scale.
    // Arabic letters differ wildly in height (ا vs. ب), and only the tallest
    // should reach the top of the band — using the median there would blow the
    // whole alphabet up to ascender height.
    const ref = cls === 'arabic' ? percentile(heights, 0.9) : median(heights);
    classScale.set(cls, ref > 0 ? bandHeight(cls) / ref : 1);
  }


  // ── Pass 2b: one baseline offset per class, from the median residual ──────
  // For each glyph we compute where its ink bottom would land under the class
  // scale; the median of those residuals becomes the shared vertical shift, so
  // all members of a class rest on a common baseline.
  const classOffset = new Map<GlyphClass, number>();
  for (const [cls, list] of byClass) {
    const s = classScale.get(cls) ?? 1;
    const band = CLASS_BANDS[cls];
    const residuals = list.map(m => band.bottom - m.box.y1 * s);
    classOffset.set(cls, median(residuals));
  }

  // ── Apply ────────────────────────────────────────────────────────────────
  const out: NormalizedGlyph[] = [];
  for (const m of measured) {
    const band = CLASS_BANDS[m.cls];
    let scale = classScale.get(m.cls) ?? m.ownScale;
    let dy = classOffset.get(m.cls) ?? band.bottom - m.box.y1 * scale;
    let outlier = false;

    // A trace whose size is wildly different from its class is almost certainly
    // broken; give it its own fit rather than letting the class scale explode it
    // out of the em square.
    const ratio = scale / m.ownScale;
    // Arabic keeps the shared class scale on purpose: an individual fit would
    // stretch every letter to the same height and destroy the alphabet's shape.
    if (m.cls !== 'arabic' && (!Number.isFinite(ratio) || ratio > OUTLIER_FACTOR || ratio < 1 / OUTLIER_FACTOR)) {
      scale = m.ownScale;
      dy = band.bottom - m.box.y1 * scale;
      outlier = true;
    }

    // Horizontal: place the ink so it starts exactly at the left side bearing.
    const dx = sb - m.box.x1 * scale;

    // Boolean union of self-overlapping ink (FontForge's "removeoverlap").
    // Runs in final coordinates so tolerances are in font units.
    let path = unionOverlaps(transformPath(m.raw.path, scale, dx, dy));
    const metrics = computeMetrics(path, m.cls, tightness);
    // Optical spacing may pull the ink slightly closer to the origin.
    if (metrics.shift !== 0) path = transformPath(path, 1, metrics.shift, 0);

    out.push({
      char: m.raw.char,
      name: m.raw.name ?? m.raw.char,
      unicode: m.raw.unicode,
      path,
      cls: m.cls,
      metrics,
      scale,
      outlier,
    });
  }

  return out;
}

/** Build an `opentype.Glyph` from a normalized glyph. */
export function toOpentypeGlyph(g: NormalizedGlyph): any {
  return new opentype.Glyph({
    name: g.name,
    unicode: g.unicode,
    advanceWidth: g.metrics.advanceWidth,
    path: g.path,
  });
}
