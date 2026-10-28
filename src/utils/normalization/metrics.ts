/**
 * Horizontal metrics: side bearings and advance width.
 *
 * Base formula taken from the proven `hw2font` pipeline:
 *   sideBearing = UPM * 0.04 / tightness
 *   advanceWidth = inkWidth + 2 * sideBearing
 *
 * On top of that we apply OPTICAL spacing. opentype.js 1.3.4 cannot write a
 * `kern`/GPOS table, so real kerning pairs are out of reach in the browser.
 * The classic substitute (and what most handwriting-font tools actually ship)
 * is to derive each side bearing from how much the ink *leans away* from its
 * bounding box on that side: round letters like `O` and open shapes like `L`
 * get tighter bearings than flat-sided letters like `H`. This removes the
 * visible gaps that fixed bearings leave, without a kerning table.
 */
import opentype from 'opentype.js';
import { UPM, GlyphClass, CLASS_BANDS } from './glyphClasses';
import { pathBoundingBox, bodyHorizontalExtent, splitContours } from './pathGeometry';
import { flattenContour } from './unionOverlap';

export interface GlyphMetrics {
  advanceWidth: number;
  leftSideBearing: number;
  rightSideBearing: number;
  inkWidth: number;
  /** Horizontal shift to apply to a path already placed at the base bearing. */
  shift: number;
}

/** Base side bearing as a fraction of the em square. */
export const BEARING_FRACTION = 0.04;

export function sideBearingFor(tightness: number): number {
  const t = Math.max(0.25, Math.min(4, tightness || 1));
  return Math.round((UPM * BEARING_FRACTION) / t);
}

/** How much of the measured ink inset is reclaimed from the bearing. */
const OPTICAL_STRENGTH = 0.5;
/** Bearings never shrink below this fraction of the base bearing. */
const OPTICAL_FLOOR = 0.35;
const SCANLINES = 24;

/** Mean horizontal inset of the ink from its bounding box, per side. */
function opticalInsets(
  path: opentype.Path,
  cls: GlyphClass,
): { left: number; right: number } {
  const box = pathBoundingBox(path);
  if (!box) return { left: 0, right: 0 };

  const rings = splitContours(path).map(flattenContour).filter(r => r.length >= 3);
  if (rings.length === 0) return { left: 0, right: 0 };

  const band = CLASS_BANDS[cls];
  const yLo = Math.max(box.y1, Math.min(band.bottom, box.y2));
  const yHi = Math.min(box.y2, Math.max(band.top, box.y1));
  if (!(yHi > yLo)) return { left: 0, right: 0 };

  const leftInsets: number[] = [];
  const rightInsets: number[] = [];

  for (let i = 0; i < SCANLINES; i++) {
    const y = yLo + ((i + 0.5) / SCANLINES) * (yHi - yLo);
    let minX = Infinity;
    let maxX = -Infinity;
    for (const ring of rings) {
      for (let j = 0; j < ring.length; j++) {
        const a = ring[j];
        const b = ring[(j + 1) % ring.length];
        if (a.y === b.y) continue;
        if (y < Math.min(a.y, b.y) || y > Math.max(a.y, b.y)) continue;
        const x = a.x + ((y - a.y) / (b.y - a.y)) * (b.x - a.x);
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
      }
    }
    if (!Number.isFinite(minX)) continue;
    leftInsets.push(minX - box.x1);
    rightInsets.push(box.x2 - maxX);
  }

  const mean = (v: number[]) => (v.length ? v.reduce((a, b) => a + b, 0) / v.length : 0);
  return { left: Math.max(0, mean(leftInsets)), right: Math.max(0, mean(rightInsets)) };
}

/**
 * Compute metrics for an already-normalized (scaled + positioned) path whose
 * ink currently starts at the base side bearing.
 *
 * For descenders the width is measured from the glyph body at or above the
 * baseline only, so a long tail does not inflate the advance width.
 */
export function computeMetrics(
  path: opentype.Path,
  cls: GlyphClass,
  tightness: number,
): GlyphMetrics {
  const sb = sideBearingFor(tightness);
  const box = pathBoundingBox(path);

  if (!box) {
    return { advanceWidth: sb * 2, leftSideBearing: sb, rightSideBearing: sb, inkWidth: 0, shift: 0 };
  }

  let x1 = box.x1;
  let x2 = box.x2;

  if (cls === 'descender' || cls === 'arabic') {
    const body = bodyHorizontalExtent(path, 0);
    if (body && body.x2 > body.x1) {
      x1 = body.x1;
      x2 = body.x2;
    }
  }

  const inkWidth = Math.max(0, x2 - x1);

  // Optical bearings — Arabic joins are handled by the kashida stage instead.
  let left = sb;
  let right = sb;
  if (cls !== 'arabic') {
    const insets = opticalInsets(path, cls);
    const floor = sb * OPTICAL_FLOOR;
    left = Math.max(floor, sb - insets.left * OPTICAL_STRENGTH);
    right = Math.max(floor, sb - insets.right * OPTICAL_STRENGTH);
  }

  left = Math.round(left);
  right = Math.round(right);

  const advanceWidth = Math.max(left + right, Math.round(inkWidth + left + right));

  return {
    advanceWidth,
    leftSideBearing: left,
    rightSideBearing: right,
    inkWidth,
    // The path was placed with its ink starting at `sb`; move it to `left`.
    shift: left - sb,
  };
}
