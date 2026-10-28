/**
 * fontForgeBridge.js
 *
 * جسر JavaScript المحسّن — يعمل مباشرة بدون WASM خارجي.
 * يستخدم font_forge.js (المحرك الجاهز للمتصفح).
 *
 * الاستخدام:
 *   import { FontForgeBridge, loadTextGlyph } from '@/utils/fontForgeBridge.js';
 *   const bridge = await FontForgeBridge.init(256, 256, 2048);
 *   bridge.loadGlyph(canvas, 0x41, 160);
 *   bridge.download('MyFont', 'Regular', 'ttf');
 */

import { FontForge as _FontForgeCtor } from './font_forge.js';

export class FontForgeBridge {
  /**
   * تهيئة المحرك.
   */
  static async init(canvasW = 256, canvasH = 256, upm = 2048) {
    const instance = new _FontForgeCtor(canvasW, canvasH, upm);
    return new FontForgeBridge(instance, canvasW, canvasH);
  }

  constructor(engine, canvasW, canvasH) {
    this._engine = engine;
    this._canvasW = canvasW;
    this._canvasH = canvasH;
  }

  /**
   * معالجة حرف من Canvas HTML.
   * @param {HTMLCanvasElement} canvas
   * @param {number} codepoint - Unicode (مثال: 0x41 للحرف A)
   * @param {number} threshold - عتبة الإضاءة 0–255 (الافتراضي: 160)
   * @returns {number} عدد الخطوط الخارجية
   */
  loadGlyph(canvas, codepoint, threshold = 160) {
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('لا يمكن الحصول على 2D context من الكانفاس');
    const imageData = ctx.getImageData(0, 0, this._canvasW, this._canvasH);
    return this._engine.process_glyph(
      imageData.data,
      imageData.data.length,
      codepoint,
      threshold
    );
  }

  /**
   * تجميع الخط وإرجاعه كـ Blob.
   * @param {string} family - اسم عائلة الخط
   * @param {string} style  - نمط الخط (Regular, Bold...)
   * @param {'ttf'|'otf'} format
   * @returns {Blob}
   */
  compile(family, style = 'Regular', format = 'ttf') {
    const bytes = this._engine.compile_font(family, style, format);
    const mimeType = format === 'otf'
      ? 'font/otf'
      : 'font/ttf';
    return new Blob([bytes], { type: mimeType });
  }

  /**
   * تجميع الخط وتنزيله مباشرة.
   * @param {string} family
   * @param {string} style
   * @param {'ttf'|'otf'} format
   */
  download(family, style = 'Regular', format = 'ttf') {
    const blob = this.compile(family, style, format);
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${family}-${style}.${format}`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }

  /**
   * تحميل الخط في المتصفح وإرجاع اسم CSS لاستخدامه في font-family.
   * @param {string} family
   * @param {string} style
   * @returns {Promise<string>} اسم CSS الجاهز للاستخدام
   */
  async previewInBrowser(family, style = 'Regular') {
    const blob = this.compile(family, style, 'ttf');
    const url = URL.createObjectURL(blob);
    const cssFamily = `${family}_${style}_preview_${Date.now()}`;
    const fontFace = new FontFace(cssFamily, `url(${url})`);
    const loaded = await fontFace.load();
    document.fonts.add(loaded);
    return cssFamily;
  }

  /** إعادة تهيئة المحرك لخط جديد */
  reset() {
    this._engine.reset();
  }

  /** عدد الحروف المُحمَّلة حتى الآن */
  get glyphCount() {
    return this._engine.glyph_count;
  }
}

/**
 * دالة مساعدة: رسم حرف نصي على Canvas وإضافته للخط.
 * @param {FontForgeBridge} bridge
 * @param {string} text        - الحرف أو النص المراد رسمه
 * @param {number} codepoint   - Unicode
 * @param {number} size        - حجم الكانفاس بالبكسل (الافتراضي: 256)
 * @param {string} fontStyle   - CSS font property (الافتراضي: 'bold 200px monospace')
 * @returns {number} عدد الخطوط
 */
export async function loadTextGlyph(bridge, text, codepoint, size = 256, fontStyle = 'bold 200px monospace') {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');

  // خلفية بيضاء
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, size, size);

  // رسم الحرف
  ctx.fillStyle = '#000000';
  ctx.font = fontStyle;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, size / 2, size / 2);

  return bridge.loadGlyph(canvas, codepoint);
}
