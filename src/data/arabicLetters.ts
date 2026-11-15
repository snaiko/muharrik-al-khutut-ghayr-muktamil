// Arabic basic alphabet with Unicode Presentation Forms-B mapping.
// The standard grid keeps one base image per letter. The Python contextual
// workflow separately collects every distinct positional form from the user.
//
// Reference: Unicode block "Arabic Presentation Forms-B" (U+FE70..U+FEFF).
// Each connecting letter has 4 forms: isolated / final / initial / medial.
// Non-connecting letters (ا د ذ ر ز و) only have isolated + final.

export interface ArabicLetter {
  /** The base isolated character the user sees in the grid */
  char: string;
  /** Arabic name for display */
  name: string;
  /** Base Unicode codepoint (e.g. 0x0628 for ب) */
  base: number;
  /** Whether this letter connects to the next letter (i.e. has initial/medial forms) */
  connectsAfter: boolean;
  /** Presentation Forms-B codepoints */
  forms: {
    isolated: number;
    final: number;
    initial?: number;
    medial?: number;
  };
}

export type ArabicFormName = 'isol' | 'init' | 'medi' | 'fina';

export interface ArabicFormUpload {
  key: string;
  base: number;
  form: ArabicFormName;
  label: string;
  presentationCodepoint: number;
}

export const ARABIC_LETTERS: ArabicLetter[] = [
  { char: 'ا', name: 'ألف',  base: 0x0627, connectsAfter: false, forms: { isolated: 0xFE8D, final: 0xFE8E } },
  { char: 'ء', name: 'همزة', base: 0x0621, connectsAfter: false, forms: { isolated: 0xFE80, final: 0xFE80 } },
  { char: 'ب', name: 'باء',  base: 0x0628, connectsAfter: true,  forms: { isolated: 0xFE8F, final: 0xFE90, initial: 0xFE91, medial: 0xFE92 } },
  { char: 'ت', name: 'تاء',  base: 0x062A, connectsAfter: true,  forms: { isolated: 0xFE95, final: 0xFE96, initial: 0xFE97, medial: 0xFE98 } },
  { char: 'ث', name: 'ثاء',  base: 0x062B, connectsAfter: true,  forms: { isolated: 0xFE99, final: 0xFE9A, initial: 0xFE9B, medial: 0xFE9C } },
  { char: 'ج', name: 'جيم',  base: 0x062C, connectsAfter: true,  forms: { isolated: 0xFE9D, final: 0xFE9E, initial: 0xFE9F, medial: 0xFEA0 } },
  { char: 'ح', name: 'حاء',  base: 0x062D, connectsAfter: true,  forms: { isolated: 0xFEA1, final: 0xFEA2, initial: 0xFEA3, medial: 0xFEA4 } },
  { char: 'خ', name: 'خاء',  base: 0x062E, connectsAfter: true,  forms: { isolated: 0xFEA5, final: 0xFEA6, initial: 0xFEA7, medial: 0xFEA8 } },
  { char: 'د', name: 'دال',  base: 0x062F, connectsAfter: false, forms: { isolated: 0xFEA9, final: 0xFEAA } },
  { char: 'ذ', name: 'ذال',  base: 0x0630, connectsAfter: false, forms: { isolated: 0xFEAB, final: 0xFEAC } },
  { char: 'ر', name: 'راء',  base: 0x0631, connectsAfter: false, forms: { isolated: 0xFEAD, final: 0xFEAE } },
  { char: 'ز', name: 'زاي',  base: 0x0632, connectsAfter: false, forms: { isolated: 0xFEAF, final: 0xFEB0 } },
  { char: 'س', name: 'سين',  base: 0x0633, connectsAfter: true,  forms: { isolated: 0xFEB1, final: 0xFEB2, initial: 0xFEB3, medial: 0xFEB4 } },
  { char: 'ش', name: 'شين',  base: 0x0634, connectsAfter: true,  forms: { isolated: 0xFEB5, final: 0xFEB6, initial: 0xFEB7, medial: 0xFEB8 } },
  { char: 'ص', name: 'صاد',  base: 0x0635, connectsAfter: true,  forms: { isolated: 0xFEB9, final: 0xFEBA, initial: 0xFEBB, medial: 0xFEBC } },
  { char: 'ض', name: 'ضاد',  base: 0x0636, connectsAfter: true,  forms: { isolated: 0xFEBD, final: 0xFEBE, initial: 0xFEBF, medial: 0xFEC0 } },
  { char: 'ط', name: 'طاء',  base: 0x0637, connectsAfter: true,  forms: { isolated: 0xFEC1, final: 0xFEC2, initial: 0xFEC3, medial: 0xFEC4 } },
  { char: 'ظ', name: 'ظاء',  base: 0x0638, connectsAfter: true,  forms: { isolated: 0xFEC5, final: 0xFEC6, initial: 0xFEC7, medial: 0xFEC8 } },
  { char: 'ع', name: 'عين',  base: 0x0639, connectsAfter: true,  forms: { isolated: 0xFEC9, final: 0xFECA, initial: 0xFECB, medial: 0xFECC } },
  { char: 'غ', name: 'غين',  base: 0x063A, connectsAfter: true,  forms: { isolated: 0xFECD, final: 0xFECE, initial: 0xFECF, medial: 0xFED0 } },
  { char: 'ف', name: 'فاء',  base: 0x0641, connectsAfter: true,  forms: { isolated: 0xFED1, final: 0xFED2, initial: 0xFED3, medial: 0xFED4 } },
  { char: 'ق', name: 'قاف',  base: 0x0642, connectsAfter: true,  forms: { isolated: 0xFED5, final: 0xFED6, initial: 0xFED7, medial: 0xFED8 } },
  { char: 'ك', name: 'كاف',  base: 0x0643, connectsAfter: true,  forms: { isolated: 0xFED9, final: 0xFEDA, initial: 0xFEDB, medial: 0xFEDC } },
  { char: 'ل', name: 'لام',  base: 0x0644, connectsAfter: true,  forms: { isolated: 0xFEDD, final: 0xFEDE, initial: 0xFEDF, medial: 0xFEE0 } },
  { char: 'م', name: 'ميم',  base: 0x0645, connectsAfter: true,  forms: { isolated: 0xFEE1, final: 0xFEE2, initial: 0xFEE3, medial: 0xFEE4 } },
  { char: 'ن', name: 'نون',  base: 0x0646, connectsAfter: true,  forms: { isolated: 0xFEE5, final: 0xFEE6, initial: 0xFEE7, medial: 0xFEE8 } },
  { char: 'ه', name: 'هاء',  base: 0x0647, connectsAfter: true,  forms: { isolated: 0xFEE9, final: 0xFEEA, initial: 0xFEEB, medial: 0xFEEC } },
  { char: 'ة', name: 'تاء مربوطة', base: 0x0629, connectsAfter: false, forms: { isolated: 0xFE93, final: 0xFE94 } },
  { char: 'و', name: 'واو',  base: 0x0648, connectsAfter: false, forms: { isolated: 0xFEED, final: 0xFEEE } },
  { char: 'ي', name: 'ياء',  base: 0x064A, connectsAfter: true,  forms: { isolated: 0xFEF1, final: 0xFEF2, initial: 0xFEF3, medial: 0xFEF4 } },
  { char: 'ى', name: 'ألف مقصورة', base: 0x0649, connectsAfter: false, forms: { isolated: 0xFEEF, final: 0xFEF0 } },
];

/** Quick lookup by character */
export const ARABIC_LETTER_MAP: Record<string, ArabicLetter> = Object.fromEntries(
  ARABIC_LETTERS.map(l => [l.char, l])
);

/** Legacy base-image workflow sources; dotted variants may be derived from these. */
export const ARABIC_REQUIRED_IMAGE_CODEPOINTS = new Set([
  0x0621, 0x0627, 0x0628, 0x0629, 0x062C, 0x0630, 0x0632, 0x0634,
  0x0636, 0x0638, 0x063A,
  0x0641, 0x0642, 0x0643, 0x0644, 0x0645, 0x0646, 0x0647, 0x0648,
  0x0649, 0x064A,
]);

export const ARABIC_AUTO_DERIVED_CODEPOINTS = new Set(
  ARABIC_LETTERS
    .map(letter => letter.base)
    .filter(codepoint => !ARABIC_REQUIRED_IMAGE_CODEPOINTS.has(codepoint)),
);

const FORM_UPLOAD_DETAILS: Array<{ key: keyof ArabicLetter['forms']; form: ArabicFormName; label: string }> = [
  { key: 'isolated', form: 'isol', label: 'منفصل' },
  { key: 'initial', form: 'init', label: 'أولي' },
  { key: 'medial', form: 'medi', label: 'وسطي' },
  { key: 'final', form: 'fina', label: 'نهائي' },
];

export const ARABIC_CONTEXTUAL_FORM_UPLOADS: ArabicFormUpload[] = ARABIC_LETTERS.flatMap(letter => {
  const seenPresentationForms = new Set<number>();
  return FORM_UPLOAD_DETAILS.flatMap(({ key, form, label }) => {
    const presentationCodepoint = letter.forms[key];
    if (presentationCodepoint === undefined || seenPresentationForms.has(presentationCodepoint)) return [];
    seenPresentationForms.add(presentationCodepoint);
    return [{
      key: `${letter.base.toString(16).toUpperCase().padStart(4, '0')}.${form}`,
      base: letter.base,
      form,
      label,
      presentationCodepoint,
    }];
  });
});
