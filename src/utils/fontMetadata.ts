/**
 * Font-level metadata and OpenType layout features.
 *
 * Two gaps this closes:
 *  1. Vertical metrics / OS/2 fields were left to opentype.js defaults, so the
 *     x-height and cap-height we deliberately design in `CLASS_BANDS` were not
 *     declared to the OS. Design apps then guessed them, which made the font
 *     align differently from the preview.
 *  2. Arabic fonts need a GSUB table (`init` / `medi` / `fina`) so the shaper can
 *     pick the positional form of a BASE code point. Without it, only text that
 *     already contains Presentation Forms-B characters joined up.
 */
import opentype from 'opentype.js';
import { ASCENT, DESCENT, CLASS_BANDS } from './normalization/glyphClasses';
import { ARABIC_LETTERS } from '@/data/arabicLetters';

export interface MetadataOptions {
  fontName: string;
  script?: 'latin' | 'arabic';
}

/** Declare real vertical metrics + naming so other apps render as we preview. */
export function applyFontMetadata(font: opentype.Font, opts: MetadataOptions): void {
  const capHeight = CLASS_BANDS.cap.top;
  const xHeight = CLASS_BANDS.xheight.top;

  (font as any).tables.os2 = {
    ...((font as any).tables.os2 || {}),
    sxHeight: xHeight,
    sCapHeight: capHeight,
    sTypoAscender: ASCENT,
    sTypoDescender: DESCENT,
    sTypoLineGap: 100,
    usWinAscent: ASCENT,
    usWinDescent: Math.abs(DESCENT),
    fsType: 0,
    achVendID: 'LOVB',
    usWeightClass: 400,
    usWidthClass: 5,
    sFamilyClass: 0,
  };

  const names = (font as any).names || {};
  const name = opts.fontName || 'MyFont';
  const set = (key: string, value: string) => {
    names[key] = { en: value };
  };
  set('fontFamily', name);
  set('fontSubfamily', 'Regular');
  set('fullName', `${name} Regular`);
  set('postScriptName', name.replace(/[^A-Za-z0-9]/g, '') || 'MyFont');
  set('version', 'Version 1.000');
  set('designer', name);
  set('manufacturer', 'Image to Font');
  set('license', 'Created by the font owner from their own artwork.');
  set('description', opts.script === 'arabic'
    ? 'Arabic handwriting font generated from images.'
    : 'Font generated from images.');
  (font as any).names = names;
}

/**
 * Build `init` / `medi` / `fina` single substitutions for the Arabic script so
 * plain Arabic text (base code points) is shaped into the correct forms.
 *
 * Features must be registered in alphabetical order — fina, init, medi.
 */
export function addArabicSubstitutions(font: opentype.Font): void {
  const byName = new Map<string, number>();
  const glyphSet: any = (font as any).glyphs;
  const count = glyphSet.length ?? 0;
  for (let i = 0; i < count; i++) {
    const g = glyphSet.get(i);
    if (g?.name) byName.set(g.name, i);
  }

  const hex = (cp: number) => `uni${cp.toString(16).toUpperCase().padStart(4, '0')}`;
  const sub = (font as any).substitution;
  if (!sub) return;

  const pairs: Array<{ feature: 'fina' | 'init' | 'medi'; from: number; to?: number }> = [];
  for (const letter of ARABIC_LETTERS) {
    pairs.push({ feature: 'fina', from: letter.base, to: letter.forms.final });
    if (letter.connectsAfter) {
      pairs.push({ feature: 'init', from: letter.base, to: letter.forms.initial });
      pairs.push({ feature: 'medi', from: letter.base, to: letter.forms.medial });
    }
  }

  // Alphabetical feature order is a hard requirement of opentype.js.
  const order: Array<'fina' | 'init' | 'medi'> = ['fina', 'init', 'medi'];
  for (const feature of order) {
    for (const p of pairs) {
      if (p.feature !== feature || !p.to) continue;
      const fromIdx = byName.get(hex(p.from));
      const toIdx = byName.get(hex(p.to));
      if (fromIdx === undefined || toIdx === undefined) continue;
      try {
        sub.addSingle(feature, { sub: fromIdx, by: toIdx }, 'arab');
      } catch (err) {
        console.warn(`GSUB ${feature} failed for U+${p.from.toString(16)}`, err);
      }
    }
  }
}
