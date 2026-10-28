import opentype from 'opentype.js';
import { traceImageWithPotrace, potracePathsToOpentype, PotraceOptions } from './potraceTracer';
import { ImageTracer, TracingOptions } from './imageTracer';
import { ArabicLetter, ARABIC_LETTER_MAP } from '@/data/arabicLetters';
import { NormalizedGlyph } from './normalization/normalizeGlyph';
import { pathBoundingBox, transformPath } from './normalization/pathGeometry';

/**
 * Arabic glyph forms — generated from a SINGLE isolated-form image per letter.
 *
 * Two stages:
 *  1. `buildArabicGlyphsForLetter` traces the uploaded image ONCE and emits the
 *     same body outline for every Presentation Form the letter needs. No tails
 *     are added here, because at this point the glyph has not been scaled or
 *     placed on the baseline yet — a tail added now would be stretched by the
 *     normalization stage and would drift away from the letter body.
 *  2. `attachArabicConnectors` runs AFTER normalization, in final font
 *     coordinates. It draws the kashida (joining bar) directly onto the edge of
 *     the glyph's real ink and removes the side bearing on any joining side, so
 *     neighbouring letters actually touch instead of floating apart.
 */

// Raw tracing box (pre-normalization). Normalization decides the final size.
const GLYPH_BODY_W = 550;
const GLYPH_BODY_H = 700;
const BODY_OFFSET_X = 50;
const BASELINE_Y = 100;

/** Kashida geometry in final font units (em = 1000). */
const KASHIDA_THICKNESS = 55;
const TAIL_LEN = 85;
/** How far the bar reaches back INTO the letter so the join is watertight. */
const TAIL_OVERLAP = 30;
/** Side bearing used on a non-joining side of an Arabic glyph. */
const ARABIC_SIDE_BEARING = 25;

export type ArabicForm = 'isolated' | 'final' | 'initial' | 'medial';

interface BuildOptions {
  potrace: PotraceOptions;
  fallbackOptions: TracingOptions;
  imageTracer: ImageTracer;
}

interface TraceCache {
  potraceResult?: Awaited<ReturnType<typeof traceImageWithPotrace>>;
  fallbackResult?: Awaited<ReturnType<ImageTracer['processImage']>>;
}

/** Trace the uploaded isolated image into a raw (un-normalized) outline. */
async function traceBody(
  file: File,
  opts: BuildOptions,
  cache: TraceCache
): Promise<opentype.Path | null> {
  if (!cache.potraceResult) {
    cache.potraceResult = await traceImageWithPotrace(file, opts.potrace);
  }
  const result = cache.potraceResult;
  const path = new opentype.Path();

  if (result.success && result.paths.length > 0) {
    potracePathsToOpentype(
      result.paths,
      result.width,
      result.height,
      path,
      GLYPH_BODY_W,
      GLYPH_BODY_H,
      BASELINE_Y,
      BODY_OFFSET_X
    );
    return path;
  }

  // Fallback: pixel tracer
  try {
    if (!cache.fallbackResult) {
      cache.fallbackResult = await opts.imageTracer.processImage(file, opts.fallbackOptions);
    }
    const f = cache.fallbackResult;
    if (f.success && f.contours.length > 0) {
      // Scale by the source frame, not by a fit-to-box: Arabic letters differ
      // hugely in height (ا vs. ب) and that difference must survive tracing.
      const scale = GLYPH_BODY_H / (f.height || 1);
      const ox = BODY_OFFSET_X;
      const tx = (x: number) => x * scale + ox;
      const ty = (y: number) => GLYPH_BODY_H - y * scale + BASELINE_Y;
      for (const contour of f.contours) {
        const pts = contour.points;
        if (pts.length < 3) continue;
        const rev = pts.map(p => ({ x: tx(p.x), y: ty(p.y) })).reverse();
        path.moveTo(rev[0].x, rev[0].y);
        for (let i = 1; i < rev.length; i++) path.lineTo(rev[i].x, rev[i].y);
        path.close();
      }
      return path;
    }
  } catch { /* ignore */ }

  return null;
}

/** Clone a path so each positional form can be transformed independently. */
function clonePath(src: opentype.Path): opentype.Path {
  const p = new opentype.Path();
  (p as any).commands = (src as any).commands.map((c: any) => ({ ...c }));
  return p;
}

export interface ArabicFormGlyph {
  name: string;
  unicode: number;
  form: ArabicForm;
  path: opentype.Path;
}

/**
 * Generate every Presentation Form for one letter from its isolated image.
 * The base code point (U+06xx) is mapped as well, so plain typing works even
 * when the shaper does not cascade into the Presentation Forms block.
 */
export async function buildArabicGlyphsForLetter(
  letter: ArabicLetter,
  file: File,
  opts: BuildOptions
): Promise<{ glyphs: ArabicFormGlyph[]; success: boolean }> {
  const cache: TraceCache = {};
  const body = await traceBody(file, opts, cache);
  if (!body) return { glyphs: [], success: false };

  const hex = (cp: number) => `uni${cp.toString(16).toUpperCase().padStart(4, '0')}`;
  const glyphs: ArabicFormGlyph[] = [
    { name: hex(letter.forms.isolated), unicode: letter.forms.isolated, form: 'isolated', path: clonePath(body) },
    { name: hex(letter.base), unicode: letter.base, form: 'isolated', path: clonePath(body) },
    { name: hex(letter.forms.final), unicode: letter.forms.final, form: 'final', path: clonePath(body) },
  ];

  if (letter.connectsAfter && letter.forms.initial && letter.forms.medial) {
    glyphs.push(
      { name: hex(letter.forms.initial), unicode: letter.forms.initial, form: 'initial', path: clonePath(body) },
      { name: hex(letter.forms.medial), unicode: letter.forms.medial, form: 'medial', path: clonePath(body) },
    );
  }

  return { glyphs, success: true };
}

/** Which side(s) of a rendered glyph carry a joining bar. */
export function tailSidesForForm(form: ArabicForm): { left: boolean; right: boolean } {
  // Arabic runs right-to-left, so in LTR glyph coordinates the RIGHT edge is the
  // start of the letter (towards the previous letter) and the LEFT edge is the
  // end (towards the next letter).
  return {
    right: form === 'final' || form === 'medial',
    left: form === 'initial' || form === 'medial',
  };
}

function addBar(path: opentype.Path, x0: number, x1: number, y0: number, y1: number) {
  // Clockwise in font coordinates (Y up) → filled contour.
  path.moveTo(x0, y0);
  path.lineTo(x0, y1);
  path.lineTo(x1, y1);
  path.lineTo(x1, y0);
  path.close();
}

/**
 * Draw kashida bars on normalized Arabic glyphs and re-derive their metrics so
 * connected letters touch. Mutates the glyphs in place.
 */
export function attachArabicConnectors(glyphs: NormalizedGlyph[]): void {
  const arabic = glyphs.filter(g => g.cls === 'arabic');
  if (arabic.length === 0) return;

  // Shared kashida height: the common ink bottom of the whole Arabic set, so
  // every letter joins along one straight line.
  const bottoms: number[] = [];
  for (const g of arabic) {
    const box = pathBoundingBox(g.path);
    if (box) bottoms.push(box.y1);
  }
  // Slightly above the median ink bottom: a bar placed at the very lowest ink
  // would visibly dip below most letters at the join.
  bottoms.sort((a, b) => a - b);
  const kashidaY = bottoms[Math.min(bottoms.length - 1, Math.round((bottoms.length - 1) * 0.7))];

  for (const g of arabic) {
    const letter = ARABIC_LETTER_MAP[g.char];
    if (!letter) continue;

    // Recover the form from the glyph's code point.
    const f = letter.forms;
    let form: ArabicForm = 'isolated';
    if (g.unicode === f.final) form = 'final';
    else if (g.unicode === f.initial) form = 'initial';
    else if (g.unicode === f.medial) form = 'medial';

    const sides = tailSidesForForm(form);
    const box = pathBoundingBox(g.path);
    if (!box) continue;

    const y0 = kashidaY;
    const y1 = kashidaY + KASHIDA_THICKNESS;

    if (sides.right) addBar(g.path, box.x2 - TAIL_OVERLAP, box.x2 + TAIL_LEN, y0, y1);
    if (sides.left) addBar(g.path, box.x1 - TAIL_LEN, box.x1 + TAIL_OVERLAP, y0, y1);

    // Re-place the glyph: zero bearing on any joining side so the bars of two
    // neighbouring letters meet exactly, normal bearing elsewhere.
    const full = pathBoundingBox(g.path);
    if (!full) continue;
    const leftBearing = sides.left ? 0 : ARABIC_SIDE_BEARING;
    const rightBearing = sides.right ? 0 : ARABIC_SIDE_BEARING;
    const dx = leftBearing - full.x1;

    g.path = transformPath(g.path, 1, dx, 0);
    g.metrics = {
      ...g.metrics,
      leftSideBearing: leftBearing,
      rightSideBearing: rightBearing,
      shift: 0,
      inkWidth: full.x2 - full.x1,
      advanceWidth: Math.round((full.x2 - full.x1) + leftBearing + rightBearing),
    };
  }
}
