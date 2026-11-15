import { ARABIC_LETTERS, ArabicFormName } from '@/data/arabicLetters';

export const ARABIC_VECTOR_FONT_FORMAT = 'arabic-vector-font';
export const ARABIC_VECTOR_FONT_VERSION = 1;
export const ARABIC_VECTOR_FONT_UPM = 1000;
const MAX_PATH_LENGTH = 200_000;
const MAX_DOCUMENT_BYTES = 8 * 1024 * 1024;
const MAX_TEXT_LENGTH = 256;
const DEFAULT_ADVANCE = 500;
const PREVIEW_MARGIN = 80;

export interface VectorPoint {
  x: number;
  y: number;
}

export interface ArabicVectorGlyphForm {
  path: string;
  advance: number;
  joinPrev?: VectorPoint;
  joinNext?: VectorPoint;
}

export interface ArabicVectorGlyph {
  forms: Partial<Record<ArabicFormName, ArabicVectorGlyphForm>>;
}

export interface ArabicVectorFontDocument {
  format: typeof ARABIC_VECTOR_FONT_FORMAT;
  version: typeof ARABIC_VECTOR_FONT_VERSION;
  name: string;
  unitsPerEm: typeof ARABIC_VECTOR_FONT_UPM;
  baseline: number;
  spaceAdvance: number;
  glyphs: Record<string, ArabicVectorGlyph>;
}

export interface ArabicVectorLayoutGlyph {
  codepoint: number;
  form: ArabicFormName;
  path: string;
  x: number;
  y: number;
  advance: number;
  missing: boolean;
}

export interface ArabicVectorLayout {
  glyphs: ArabicVectorLayoutGlyph[];
  width: number;
  issues: string[];
}

const FORM_NAMES = new Set<ArabicFormName>(['isol', 'init', 'medi', 'fina']);
const ARABIC_LETTER_BY_CODEPOINT = new Map(ARABIC_LETTERS.map(letter => [letter.base, letter]));
const PATH_TOKEN_PATTERN = /[a-zA-Z]|[-+]?(?:\d*\.)?\d+(?:[eE][-+]?\d+)?/g;
const PATH_NUMBER_PATTERN = /^[-+]?(?:\d*\.)?\d+(?:[eE][-+]?\d+)?$/;
const ALLOWED_PATH_COMMANDS = new Set('MmLlHhVvCcSsQqTtAaZz');
const PATH_COMMAND_ARGUMENTS: Record<string, number> = {
  M: 2,
  L: 2,
  H: 1,
  V: 1,
  C: 6,
  S: 4,
  Q: 4,
  T: 2,
  A: 7,
};

export function createArabicVectorFont(): ArabicVectorFontDocument {
  return {
    format: ARABIC_VECTOR_FONT_FORMAT,
    version: ARABIC_VECTOR_FONT_VERSION,
    name: 'Arabic Vector Draft',
    unitsPerEm: ARABIC_VECTOR_FONT_UPM,
    baseline: 800,
    spaceAdvance: 300,
    glyphs: {},
  };
}

export function formatCodepoint(codepoint: number): string {
  return codepoint.toString(16).toUpperCase().padStart(4, '0');
}

export function validatePathData(value: unknown): string {
  if (typeof value !== 'string') throw new Error('بيانات المسار يجب أن تكون نصًا.');
  const path = value.trim();
  if (!path || path.length > MAX_PATH_LENGTH) {
    throw new Error('المسار فارغ أو يتجاوز الحد المسموح.');
  }
  const tokens = path.match(PATH_TOKEN_PATTERN) ?? [];
  const residue = path.replace(PATH_TOKEN_PATTERN, '').replace(/[\s,]/g, '');
  if (residue || tokens.length === 0 || !/^[Mm]/.test(tokens[0])) {
    throw new Error('صيغة مسار SVG غير صالحة أو غير مدعومة.');
  }
  for (const token of tokens) {
    if (/^[a-zA-Z]$/.test(token)) {
      if (!ALLOWED_PATH_COMMANDS.has(token)) throw new Error(`أمر SVG غير مدعوم: ${token}`);
      continue;
    }
    const number = Number(token);
    if (!PATH_NUMBER_PATTERN.test(token) || !Number.isFinite(number) || Math.abs(number) > 1_000_000) {
      throw new Error('يحتوي المسار على إحداثيات غير صالحة.');
    }
  }
  return path;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readPoint(value: unknown, label: string): VectorPoint | undefined {
  if (value === undefined) return undefined;
  if (!isRecord(value) || typeof value.x !== 'number' || typeof value.y !== 'number') {
    throw new Error(`${label}: المرساة يجب أن تحتوي إحداثيي x وy.`);
  }
  if (
    !Number.isFinite(value.x) ||
    !Number.isFinite(value.y) ||
    Math.abs(value.x) > 10_000 ||
    Math.abs(value.y) > 10_000
  ) {
    throw new Error(`${label}: إحداثيات المرساة خارج النطاق.`);
  }
  return { x: value.x, y: value.y };
}

export function validateArabicVectorFont(value: unknown): ArabicVectorFontDocument {
  if (!isRecord(value)) throw new Error('ملف الخط يجب أن يكون كائن JSON.');
  if (value.format !== ARABIC_VECTOR_FONT_FORMAT || value.version !== ARABIC_VECTOR_FONT_VERSION) {
    throw new Error('صيغة الملف أو إصدارها غير معروف.');
  }
  if (
    typeof value.name !== 'string' ||
    value.name.trim().length === 0 ||
    value.name.length > 64 ||
    value.unitsPerEm !== ARABIC_VECTOR_FONT_UPM ||
    typeof value.baseline !== 'number' ||
    !Number.isFinite(value.baseline) ||
    value.baseline < 0 ||
    value.baseline > ARABIC_VECTOR_FONT_UPM ||
    typeof value.spaceAdvance !== 'number' ||
    !Number.isFinite(value.spaceAdvance) ||
    value.spaceAdvance < 0 ||
    value.spaceAdvance > 10_000 ||
    !isRecord(value.glyphs)
  ) {
    throw new Error('بيانات الخط الأساسية غير صالحة.');
  }

  const glyphs: ArabicVectorFontDocument['glyphs'] = {};
  for (const [key, glyphValue] of Object.entries(value.glyphs)) {
    if (!/^[0-9A-Fa-f]{4,6}$/.test(key) || !isRecord(glyphValue) || !isRecord(glyphValue.forms)) {
      throw new Error(`تعريف الحرف ${key} غير صالح.`);
    }
    const codepoint = Number.parseInt(key, 16);
    if (!ARABIC_LETTER_BY_CODEPOINT.has(codepoint)) {
      throw new Error(`الحرف U+${key.toUpperCase()} خارج مجموعة العربية الأساسية المدعومة.`);
    }
    const letter = ARABIC_LETTER_BY_CODEPOINT.get(codepoint);
    if (!letter) throw new Error(`تعذر تحميل بيانات الحرف U+${key.toUpperCase()}.`);
    const forms: ArabicVectorGlyph['forms'] = {};
    for (const [formName, formValue] of Object.entries(glyphValue.forms)) {
      if (!FORM_NAMES.has(formName as ArabicFormName) || !isRecord(formValue)) {
        throw new Error(`الشكل ${formName} للحرف U+${key.toUpperCase()} غير صالح.`);
      }
      if (
        (formName === 'init' && letter.forms.initial === undefined) ||
        (formName === 'medi' && letter.forms.medial === undefined)
      ) {
        throw new Error(`الشكل ${formName} غير مستخدم للحرف U+${key.toUpperCase()}.`);
      }
      if (
        typeof formValue.advance !== 'number' ||
        !Number.isFinite(formValue.advance) ||
        formValue.advance <= 0 ||
        formValue.advance > 10_000
      ) {
        throw new Error(`قيمة advance للشكل ${formName} غير صالحة.`);
      }
      forms[formName as ArabicFormName] = {
        path: typeof formValue.path === 'string' && !formValue.path.trim()
          ? ''
          : validatePathData(formValue.path),
        advance: formValue.advance,
        joinPrev: readPoint(formValue.joinPrev, `U+${key}.${formName}`),
        joinNext: readPoint(formValue.joinNext, `U+${key}.${formName}`),
      };
    }
    glyphs[formatCodepoint(codepoint)] = { forms };
  }

  return {
    format: ARABIC_VECTOR_FONT_FORMAT,
    version: ARABIC_VECTOR_FONT_VERSION,
    name: value.name.trim(),
    unitsPerEm: ARABIC_VECTOR_FONT_UPM,
    baseline: value.baseline,
    spaceAdvance: value.spaceAdvance,
    glyphs,
  };
}

export function parseArabicVectorFontJson(text: string): ArabicVectorFontDocument {
  if (new TextEncoder().encode(text).byteLength > MAX_DOCUMENT_BYTES) {
    throw new Error('حجم ملف الخط يتجاوز 8 ميغابايت.');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error('ملف الخط ليس JSON صالحًا.');
  }
  return validateArabicVectorFont(parsed);
}

export function extractNormalizedSvgPath(svgText: string): string {
  if (svgText.length > 2 * 1024 * 1024) throw new Error('ملف SVG يتجاوز 2 ميغابايت.');
  const document = new DOMParser().parseFromString(svgText, 'image/svg+xml');
  if (document.querySelector('parsererror') || document.documentElement.localName !== 'svg') {
    throw new Error('تعذر قراءة ملف SVG.');
  }
  if (document.documentElement.hasAttribute('transform')) {
    throw new Error('لا يدعم المحرر transform على عنصر SVG الرئيسي.');
  }
  const viewBox = document.documentElement.getAttribute('viewBox')?.trim().split(/[\s,]+/).map(Number);
  if (
    !viewBox ||
    viewBox.length !== 4 ||
    viewBox.some(part => !Number.isFinite(part)) ||
    viewBox[2] <= 0 ||
    viewBox[3] <= 0
  ) {
    throw new Error('يجب أن يحتوي SVG على viewBox صالح بأبعاد موجبة.');
  }
  const elements = Array.from(document.documentElement.querySelectorAll('*'));
  if (elements.length === 0 || elements.some(element => element.localName !== 'path')) {
    throw new Error('يقبل المحرر مسارات path فقط؛ احذف النصوص أو الصور أو العناصر الأخرى من SVG.');
  }
  const scale = ARABIC_VECTOR_FONT_UPM / Math.max(viewBox[2], viewBox[3]);
  const offsetX = (ARABIC_VECTOR_FONT_UPM - viewBox[2] * scale) / 2 - viewBox[0] * scale;
  const offsetY = (ARABIC_VECTOR_FONT_UPM - viewBox[3] * scale) / 2 - viewBox[1] * scale;
  const paths = elements.map(element => {
    if (element.hasAttribute('transform')) {
      throw new Error('لا يدعم المحرر تحويلات transform داخل SVG؛ حوّل المسار إلى إحداثيات مساحة العمل أولًا.');
    }
    return normalizeSvgPath(element.getAttribute('d'), scale, offsetX, offsetY);
  });
  return paths.join(' ');
}

function normalizeSvgPath(
  value: string | null,
  scale: number,
  offsetX: number,
  offsetY: number,
): string {
  const path = validatePathData(value);
  const tokens = path.match(PATH_TOKEN_PATTERN) ?? [];
  let tokenIndex = 0;
  let command = '';
  let x = 0;
  let y = 0;
  let startX = 0;
  let startY = 0;
  const normalized: string[] = [];
  const transformX = (point: number) => offsetX + point * scale;
  const transformY = (point: number) => offsetY + point * scale;
  const format = (point: number) => Number(point.toFixed(3)).toString();

  while (tokenIndex < tokens.length) {
    if (/^[a-zA-Z]$/.test(tokens[tokenIndex])) {
      command = tokens[tokenIndex];
      tokenIndex += 1;
    } else if (!command) {
      throw new Error('مسار SVG لا يبدأ بأمر moveto.');
    }

    const upperCommand = command.toUpperCase();
    if (!ALLOWED_PATH_COMMANDS.has(command)) {
      throw new Error(`أمر SVG غير مدعوم: ${command}`);
    }
    if (upperCommand === 'Z') {
      normalized.push('Z');
      x = startX;
      y = startY;
      command = '';
      continue;
    }

    const argumentCount = PATH_COMMAND_ARGUMENTS[upperCommand];
    if (tokenIndex + argumentCount > tokens.length) {
      throw new Error(`المسار ينقصه إحداثي لأمر ${command}.`);
    }
    const values = tokens.slice(tokenIndex, tokenIndex + argumentCount).map(Number);
    if (values.some(number => !Number.isFinite(number))) {
      throw new Error('يحتوي المسار على إحداثيات غير صالحة.');
    }
    if (
      upperCommand === 'A' &&
      (values[0] < 0 || values[1] < 0 || ![0, 1].includes(values[3]) || ![0, 1].includes(values[4]))
    ) {
      throw new Error('قيم قوس SVG غير صالحة.');
    }
    tokenIndex += argumentCount;

    const relative = command !== upperCommand;
    const absolutePoint = (pointX: number, pointY: number): [number, number] => (
      relative ? [x + pointX, y + pointY] : [pointX, pointY]
    );
    const emitPoint = (pointX: number, pointY: number) => [
      format(transformX(pointX)),
      format(transformY(pointY)),
    ];

    if (upperCommand === 'M' || upperCommand === 'L' || upperCommand === 'T') {
      [x, y] = absolutePoint(values[0], values[1]);
      if (upperCommand === 'M') {
        startX = x;
        startY = y;
      }
      normalized.push(`${upperCommand} ${emitPoint(x, y).join(' ')}`);
      if (upperCommand === 'M') command = relative ? 'l' : 'L';
    } else if (upperCommand === 'H' || upperCommand === 'V') {
      if (upperCommand === 'H') x = relative ? x + values[0] : values[0];
      else y = relative ? y + values[0] : values[0];
      normalized.push(`L ${emitPoint(x, y).join(' ')}`);
    } else if (upperCommand === 'C') {
      const first = absolutePoint(values[0], values[1]);
      const second = absolutePoint(values[2], values[3]);
      [x, y] = absolutePoint(values[4], values[5]);
      normalized.push(`C ${[...emitPoint(...first), ...emitPoint(...second), ...emitPoint(x, y)].join(' ')}`);
    } else if (upperCommand === 'S' || upperCommand === 'Q') {
      const control = absolutePoint(values[0], values[1]);
      const end = absolutePoint(values[2], values[3]);
      [x, y] = end;
      normalized.push(`${upperCommand} ${[...emitPoint(...control), ...emitPoint(x, y)].join(' ')}`);
    } else if (upperCommand === 'A') {
      [x, y] = absolutePoint(values[5], values[6]);
      normalized.push(
        `A ${format(values[0] * scale)} ${format(values[1] * scale)} ${values[2]} ${values[3]} ${values[4]} ${emitPoint(x, y).join(' ')}`,
      );
    }

    if (tokenIndex < tokens.length && !/^[a-zA-Z]$/.test(tokens[tokenIndex])) {
      if (upperCommand === 'M') continue;
      if (upperCommand === 'H' || upperCommand === 'V') continue;
      continue;
    }
  }

  return validatePathData(normalized.join(' '));
}

function formForIndex(codepoints: number[], index: number): ArabicFormName {
  const current = ARABIC_LETTER_BY_CODEPOINT.get(codepoints[index]);
  if (!current) return 'isol';
  const previous = ARABIC_LETTER_BY_CODEPOINT.get(codepoints[index - 1]);
  const next = ARABIC_LETTER_BY_CODEPOINT.get(codepoints[index + 1]);
  const joinsPrevious = Boolean(previous?.connectsAfter && current.base !== 0x0621);
  const joinsNext = Boolean(current.connectsAfter && next && next.base !== 0x0621);
  if (joinsPrevious && joinsNext) return 'medi';
  if (joinsPrevious) return 'fina';
  if (joinsNext) return 'init';
  return 'isol';
}

export function shapeArabicVectorText(
  font: ArabicVectorFontDocument,
  text: string,
): ArabicVectorLayout {
  if (text.length > MAX_TEXT_LENGTH) throw new Error('المعاينة محدودة بـ256 محرفًا.');
  const codepoints = Array.from(text, character => character.codePointAt(0) ?? 0);
  const issues: string[] = [];
  const glyphs = codepoints.map((codepoint, index): ArabicVectorLayoutGlyph => {
    if (codepoint === 0x20 || codepoint === 0x0a) {
      return {
        codepoint,
        form: 'isol',
        path: '',
        x: 0,
        y: 0,
        advance: font.spaceAdvance * (codepoint === 0x0a ? 2 : 1),
        missing: false,
      };
    }
    const letter = ARABIC_LETTER_BY_CODEPOINT.get(codepoint);
    if (!letter) {
      issues.push(`المحرف U+${formatCodepoint(codepoint)} غير مدعوم في هذه النسخة.`);
      return {
        codepoint,
        form: 'isol',
        path: '',
        x: 0,
        y: 0,
        advance: DEFAULT_ADVANCE,
        missing: true,
      };
    }
    const form = formForIndex(codepoints, index);
    const glyphForm = font.glyphs[formatCodepoint(codepoint)]?.forms[form];
    if (!glyphForm) {
      issues.push(`الشكل ${form} للحرف ${String.fromCodePoint(codepoint)} غير موجود.`);
    } else if (!glyphForm.path) {
      issues.push(`مسار الشكل ${form} للحرف ${String.fromCodePoint(codepoint)} فارغ.`);
    }
    return {
      codepoint,
      form,
      path: glyphForm?.path ?? '',
      x: 0,
      y: 0,
      advance: glyphForm?.advance ?? DEFAULT_ADVANCE,
      missing: !glyphForm?.path,
    };
  });

  for (let index = glyphs.length - 2; index >= 0; index -= 1) {
    const rightGlyph = glyphs[index];
    const leftGlyph = glyphs[index + 1];
    const rightSource = font.glyphs[formatCodepoint(rightGlyph.codepoint)]?.forms[rightGlyph.form];
    const leftSource = font.glyphs[formatCodepoint(leftGlyph.codepoint)]?.forms[leftGlyph.form];
    const currentLetter = ARABIC_LETTER_BY_CODEPOINT.get(rightGlyph.codepoint);
    const nextLetter = ARABIC_LETTER_BY_CODEPOINT.get(leftGlyph.codepoint);
    const connects = Boolean(
      currentLetter?.connectsAfter &&
      nextLetter &&
      nextLetter.base !== 0x0621,
    );
    if (connects && rightSource?.joinNext && leftSource?.joinPrev) {
      rightGlyph.x = leftGlyph.x + leftSource.joinPrev.x - rightSource.joinNext.x;
      rightGlyph.y = leftGlyph.y + leftSource.joinPrev.y - rightSource.joinNext.y;
    } else {
      rightGlyph.x = leftGlyph.x + rightGlyph.advance;
      rightGlyph.y = leftGlyph.y;
      if (connects) {
        issues.push(
          `وصلة ${String.fromCodePoint(rightGlyph.codepoint)}-${String.fromCodePoint(leftGlyph.codepoint)} تحتاج مرساتي joinNext وjoinPrev؛ استُخدمت المسافة advance.`,
        );
      }
    }
  }

  if (glyphs.length === 0) return { glyphs, width: 1, issues };
  const minX = Math.min(0, ...glyphs.map(glyph => glyph.x));
  const maxX = Math.max(...glyphs.map(glyph => glyph.x + glyph.advance));
  const width = Math.max(1, maxX - minX + PREVIEW_MARGIN * 2);
  for (const glyph of glyphs) glyph.x += PREVIEW_MARGIN - minX;
  return { glyphs, width, issues };
}
