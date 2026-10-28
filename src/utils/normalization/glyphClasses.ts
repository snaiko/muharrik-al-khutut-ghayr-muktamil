/**
 * Glyph classification + vertical metric targets.
 *
 * Based on the proven approach used by `ewilderj/hw2font` and `yashlamba/handwrite`:
 * a glyph is NOT scaled to fill an arbitrary box. Instead every character belongs
 * to a *class* (cap / x-height / ascender / descender / digit / punctuation) and
 * each class has a fixed target band inside the em square.
 *
 * This is the stage our pipeline was missing entirely: previously every traced
 * glyph was force-fitted into the same 550x700 rectangle, which is exactly why
 * `I`, `O`, `a` and `g` all came out looking like the same-sized blob.
 */

export const UPM = 1000;
export const ASCENT = 800;
export const DESCENT = -200;

export type GlyphClass =
  | 'cap'
  | 'digit'
  | 'xheight'
  | 'ascender'
  | 'descender'
  | 'punctuation'
  | 'arabic'
  | 'other';

/** Vertical band a class occupies, in font units (baseline = 0). */
export interface ClassBand {
  /** Bottom of the ink band. Negative = below baseline. */
  bottom: number;
  /** Top of the ink band. */
  top: number;
}

export const CLASS_BANDS: Record<GlyphClass, ClassBand> = {
  // Capitals sit on the baseline and reach cap-height.
  cap: { bottom: 0, top: 700 },
  // Digits share cap-height by convention (lining figures).
  digit: { bottom: 0, top: 700 },
  // Lowercase without extenders only reach x-height.
  xheight: { bottom: 0, top: 500 },
  // Ascenders reach slightly above cap-height, as in most real typefaces.
  ascender: { bottom: 0, top: 730 },
  // Descenders: body up to x-height, tail down to the descender line.
  descender: { bottom: -200, top: 500 },
  // Punctuation is small and roughly centred on the x-height band.
  punctuation: { bottom: 0, top: 480 },
  // Arabic script: the median letter rests just below the baseline (a few
  // letters such as ر / و dip lower) and the tallest reach ascender height.
  arabic: { bottom: -60, top: 620 },

  other: { bottom: 0, top: 700 },
};

const XHEIGHT_LETTERS = new Set('acemnorsuvwxz'.split(''));
const ASCENDER_LETTERS = new Set('bdfhklt'.split(''));
const DESCENDER_LETTERS = new Set('gjpqy'.split(''));
const PUNCTUATION = new Set(
  ['.', ',', ':', ';', '!', '?', "'", '"', '-', '_', '(', ')', '[', ']', '{', '}', '/', '\\', '*', '&', '#', '@'],
);

/** Arabic Unicode block (basic + supplement + extended-A + presentation forms). */
function isArabicChar(ch: string): boolean {
  const cp = ch.codePointAt(0) ?? 0;
  return (
    (cp >= 0x0600 && cp <= 0x06ff) ||
    (cp >= 0x0750 && cp <= 0x077f) ||
    (cp >= 0x08a0 && cp <= 0x08ff) ||
    (cp >= 0xfb50 && cp <= 0xfdff) ||
    (cp >= 0xfe70 && cp <= 0xfeff)
  );
}

export function classifyGlyph(char: string): GlyphClass {
  if (!char) return 'other';
  const ch = char[0];

  if (isArabicChar(ch)) return 'arabic';
  if (ch >= '0' && ch <= '9') return 'digit';
  if (ch >= 'A' && ch <= 'Z') return 'cap';
  if (XHEIGHT_LETTERS.has(ch)) return 'xheight';
  if (ASCENDER_LETTERS.has(ch)) return 'ascender';
  if (DESCENDER_LETTERS.has(ch)) return 'descender';
  // 'i' and 'j' carry dots: treat 'i' as an ascender-height glyph so the dot
  // is not scaled up into the cap band.
  if (ch === 'i') return 'ascender';
  if (PUNCTUATION.has(ch)) return 'punctuation';
  return 'other';
}

export function bandHeight(cls: GlyphClass): number {
  const b = CLASS_BANDS[cls];
  return b.top - b.bottom;
}
