import { filterBlackOnly } from './blackOnlyFilter';
import opentype from 'opentype.js';
import { ImageTracer, TracingOptions, PathCommand, Contour } from './imageTracer';
import { parseSVGPath } from './aiTracer';
import { traceImageWithPotrace, potracePathsToOpentype } from './potraceTracer';
import { superTraceImage } from './superTracer';
import { ARABIC_LETTERS, ARABIC_LETTER_MAP } from '@/data/arabicLetters';
import { buildArabicGlyphsForLetter, attachArabicConnectors } from './arabicShapeGenerator';
import {
  normalizeGlyphs,
  toOpentypeGlyph,
  correctContourDirections,
  RawGlyph,
  GlyphClass,
} from './normalization';
import { scoreGlyph } from './qualityScore';
import { applyFontMetadata, addArabicSubstitutions } from './fontMetadata';


export interface FontSettings {
  fontName: string;
  fontSize: number;
  letterSpacing: number;
  threshold: number;
  smoothing: number;
  simplification?: number;
  contrastEnhancement: number;
  noiseReduction: boolean;
  tracingMode: 'pixel' | 'trace' | 'ai' | 'pixeltrace' | 'fontforge' | 'super' | 'python' | 'noto';
  /** Trace only near-black pixels; colours/greys become background. */
  blackOnly?: boolean;
  /** Darkness cutoff 1..100 (higher = accept lighter greys). */
  blackLevel?: number;
  script?: 'latin' | 'arabic';
}

export interface FontGenerationProgress {
  stage: string;
  character?: string;
  progress: number;
  total: number;
}

export interface GlyphResult {
  char: string;
  status: 'success' | 'fallback' | 'failed';
  source?: 'ai' | 'trace' | 'traced-fallback' | 'fallback';
  error?: string;
  contourCount?: number;
  /** Glyph class assigned by the normalization stage. */
  glyphClass?: GlyphClass;
  /** IoU match against the source image, 0-100. */
  quality?: number | null;
  /** True when the class scale was rejected as an outlier trace. */
  outlier?: boolean;
}


export class FontGenerator {
  private imageTracer: ImageTracer;
  private onProgress?: (progress: FontGenerationProgress) => void;
  public glyphResults: GlyphResult[] = [];

  constructor(onProgress?: (progress: FontGenerationProgress) => void) {
    this.imageTracer = new ImageTracer();
    this.onProgress = onProgress;
  }

  /** Optional extra glyph (e.g. signature/logo) to inject into the font. */
  private extraGlyphs: any[] = [];

  /** Per-character opentype.Path overrides from the Post-Trace Node Editor. */
  private editedPaths: Record<string, any> = {};

  /** Set a signature/logo glyph to be embedded in subsequent font builds. */
  setSignatureGlyph(glyph: any | null) {
    this.extraGlyphs = glyph ? [glyph] : [];
    this.cachedGlyphs = null;
    this.cachedSignature = '';
  }

  /**
   * Register user-edited glyph paths. During build, any character with an
   * edited path bypasses the tracing pipeline entirely.
   */
  setEditedPaths(paths: Record<string, any>) {
    this.editedPaths = paths || {};
    this.cachedGlyphs = null;
    this.cachedSignature = '';
  }

  async generateTTFFile(
    settings: FontSettings,
    characterImages: { [key: string]: File }
  ): Promise<Blob> {
    const font = await this.buildFont(settings, characterImages);
    const buffer = font.toArrayBuffer();
    return new Blob([buffer], { type: 'font/ttf' });
  }

  async generateOTFFile(
    settings: FontSettings,
    characterImages: { [key: string]: File }
  ): Promise<Blob> {
    const font = await this.buildFont(settings, characterImages);
    (font as any).outlinesFormat = 'cff';
    const buffer = font.toArrayBuffer();
    return new Blob([buffer], { type: 'font/otf' });
  }

  private cachedGlyphs: any[] | null = null;
  private cachedSignature: string = '';

  private async buildFont(
    settings: FontSettings,
    characterImages: { [key: string]: File }
  ): Promise<opentype.Font> {
    const chars = Object.keys(characterImages);
    const total = chars.length;

    const sig = JSON.stringify({
      mode: settings.tracingMode,
      threshold: settings.threshold,
      smoothing: settings.smoothing,
      contrast: settings.contrastEnhancement,
      noise: settings.noiseReduction,
      hasSignature: this.extraGlyphs.length,
      editedChars: Object.keys(this.editedPaths).sort(),
      chars: chars.map(c => `${c}:${characterImages[c].size}:${characterImages[c].lastModified}`),
    });

    const fullSig = sig + `|black:${settings.blackOnly ? settings.blackLevel ?? 80 : 'off'}`;
    let glyphs: any[];
    if (this.cachedGlyphs && this.cachedSignature === fullSig) {
      glyphs = this.cachedGlyphs;
      this.report('استخدام النتائج المحفوظة', undefined, total, total);
    } else {
      let inputs = characterImages;
      if (settings.blackOnly) {
        this.report('عزل اللون الأسود', undefined, 0, total);
        inputs = {};
        for (const c of chars) {
          const f = characterImages[c];
          inputs[c] = f.name.startsWith('code-glyph-placeholder-')
            ? f
            : await filterBlackOnly(f, settings.blackLevel ?? 80).catch(() => f);
        }
      }
      glyphs = await this.buildGlyphs(settings, inputs);
      if (this.extraGlyphs.length > 0) glyphs.push(...this.extraGlyphs);
      this.cachedGlyphs = glyphs;
      this.cachedSignature = fullSig;
    }

    this.report('إنشاء ملف الخط', undefined, total, total);

    const font = new opentype.Font({
      familyName: settings.fontName || 'MyFont',
      styleName: 'Regular',
      unitsPerEm: 1000,
      ascender: 800,
      descender: -200,
      glyphs,
    });

    // Declare the vertical metrics we actually designed (x-height, cap-height,
    // typo ascender/descender) so design apps align text like our preview does.
    applyFontMetadata(font, { fontName: settings.fontName, script: settings.script });

    // Arabic: build init/medi/fina so plain Arabic text gets shaped, instead of
    // relying on the text already containing Presentation Forms-B characters.
    if (settings.script === 'arabic') addArabicSubstitutions(font);

    return font;
  }

  private async buildGlyphs(
    settings: FontSettings,
    characterImages: { [key: string]: File }
  ): Promise<any[]> {
    const chars = Object.keys(characterImages);
    const total = chars.length;
    this.glyphResults = [];
    this.report('تهيئة الخط', undefined, 0, total);

    const notdefGlyph = this.createNotdefGlyph();
    const spaceGlyph = new opentype.Glyph({
      name: 'space',
      unicode: 32,
      advanceWidth: 300,
      path: new opentype.Path(),
    });

    const glyphs: any[] = [notdefGlyph, spaceGlyph];
    // Potrace (professional curve tracing) drives BOTH the 'trace' mode and
    // the 'ai' mode. Previously only 'ai' reached Potrace, so 'trace' silently
    // fell through to the raw pixel tracer and produced byte-identical fonts
    // for both 'pixel' and 'trace' — i.e. settings appeared to have no effect.
    const useSmart = settings.tracingMode === 'ai' || settings.tracingMode === 'trace';

    const tracingOptions: TracingOptions = {
      threshold: settings.threshold,
      smoothing: settings.smoothing,
      simplification: 1.5,
      contrastEnhancement: settings.contrastEnhancement || 0,
      noiseReduction: settings.noiseReduction !== false,
      mode: settings.tracingMode === 'pixel' ? 'pixel' : 'trace',
    };

    // Map UI threshold (1..100) → Potrace alphamax (0..1.334) — corner sharpness.
    const alphamax = Math.max(0, Math.min(1.334, (settings.threshold / 100) * 1.334));
    // Smoothing slider 1..10 (default 2). Drives path simplification.
    const smoothing = Math.max(1, Math.min(10, settings.smoothing || 2));
    const opttolerance = 0.1 + (smoothing / 10) * 1.5;
    const turdsize = settings.noiseReduction ? Math.max(2, Math.round((settings.simplification ?? 0) * 5)) : 0;

    // Pre-processing inputs forwarded to Canvas filter stage in potraceTracer.
    const contrastMul = 1 + Math.max(0, Math.min(100, settings.contrastEnhancement || 0)) / 100;
    const potraceOpts = {
      alphamax,
      opttolerance,
      turdsize,
      opticurve: 1,
      contrast: contrastMul,
      blurRadius: 0.75,
      threshold: Math.round((settings.threshold / 100) * 255),
      grayscale: true,
    };

    const isArabic = settings.script === 'arabic';


    // ── Pass 1: trace every character into RAW paths (no scaling decisions yet)
    // Normalization happens afterwards, once we can see the whole set — that is
    // the only way to give a class of letters a common size and baseline.
    const rawGlyphs: RawGlyph[] = [];
    const sourceFiles = new Map<string, File>();
    const resultByChar = new Map<string, GlyphResult>();

    for (let i = 0; i < chars.length; i++) {
      const char = chars[i];
      this.report(
        useSmart ? '✨ التتبع الذكي (Potrace)' : 'معالجة الحرف',
        char, i, total
      );

      try {
        // ─── User-edited path shortcut (Post-Trace Node Editor) ───
        // Manual edits are already authored in font coordinates, so they bypass
        // normalization entirely — re-scaling them would undo the user's work.
        if (this.editedPaths[char]) {
          glyphs.push(new opentype.Glyph({
            name: char,
            unicode: char.charCodeAt(0),
            advanceWidth: 650,
            path: this.editedPaths[char],
          }));
          this.glyphResults.push({ char, status: 'success', source: 'ai', contourCount: -1 });
          await new Promise(r => setTimeout(r, 0));
          continue;
        }

        // ─── Arabic path: generate up to 4 forms per letter ───
        if (isArabic && ARABIC_LETTER_MAP[char]) {
          const letter = ARABIC_LETTER_MAP[char];
          const result = await buildArabicGlyphsForLetter(letter, characterImages[char], {
            potrace: potraceOpts,
            fallbackOptions: tracingOptions,
            imageTracer: this.imageTracer,
          });
          if (result.success && result.glyphs.length > 0) {
            for (const g of result.glyphs) {
              rawGlyphs.push({
                char,
                name: g.name,
                unicode: g.unicode,
                path: correctContourDirections(g.path),
                forceClass: 'arabic',
              });
            }
            sourceFiles.set(char, characterImages[char]);
            const res: GlyphResult = {
              char, status: 'success',
              source: settings.tracingMode === 'ai' ? 'ai' : 'trace',
              contourCount: result.glyphs.length,
            };
            resultByChar.set(char, res);
            this.glyphResults.push(res);
          } else {
            glyphs.push(this.createFallbackGlyph(char));
            this.glyphResults.push({ char, status: 'fallback', source: 'fallback', error: 'فشل توليد الأشكال العربية' });
          }
          await new Promise(r => setTimeout(r, 0));
          continue;
        }

        // ─── Latin / default path ───
        let opentypePath: opentype.Path | null = null;
        let contourCount = 0;
        let source: GlyphResult['source'] = settings.tracingMode === 'ai' ? 'ai' : 'trace';

        if (settings.tracingMode === 'super') {
          const superRes = await superTraceImage(characterImages[char], {
            threshold: settings.threshold,
            contrastEnhancement: settings.contrastEnhancement || 0,
            noiseReduction: settings.noiseReduction !== false,
            smoothing: settings.smoothing,
          });
          if (superRes.success && superRes.path) {
            opentypePath = superRes.path;
            contourCount = superRes.bezierCount;
            source = 'ai';
          } else {
            console.warn(`⚠️ Super trace failed for ${char}: ${superRes.error} — fallback pixel trace`);
            const fallback = await this.imageTracer.processImage(characterImages[char], tracingOptions);
            if (fallback.success && fallback.contours.length > 0) {
              opentypePath = this.contoursToOpentypePath(fallback.contours, fallback.width, fallback.height);
              contourCount = fallback.contours.length;
              source = 'traced-fallback';
            }
          }
        } else if (useSmart) {
          const result = await traceImageWithPotrace(characterImages[char], potraceOpts);
          if (result.success && result.paths.length > 0) {
            opentypePath = new opentype.Path();
            potracePathsToOpentype(result.paths, result.width, result.height, opentypePath);
            contourCount = result.paths.length;
          } else {
            console.warn(`⚠️ Potrace failed for ${char}: ${result.error} — falling back to pixel tracing`);
            const fallback = await this.imageTracer.processImage(characterImages[char], tracingOptions);
            if (fallback.success && fallback.contours.length > 0) {
              opentypePath = this.contoursToOpentypePath(fallback.contours, fallback.width, fallback.height);
              contourCount = fallback.contours.length;
              source = 'traced-fallback';
            }
          }
        } else {
          const result = await this.imageTracer.processImage(characterImages[char], tracingOptions);
          if (result.success && result.contours.length > 0) {
            opentypePath = this.contoursToOpentypePath(result.contours, result.width, result.height);
            contourCount = result.contours.length;
          } else {
            console.warn(`⚠️ Trace failed for ${char}: ${result.error}`);
          }
        }

        if (opentypePath) {
          rawGlyphs.push({
            char,
            unicode: char.charCodeAt(0),
            name: char,
            path: correctContourDirections(opentypePath),
          });
          sourceFiles.set(char, characterImages[char]);
          const res: GlyphResult = { char, status: 'success', source, contourCount };
          resultByChar.set(char, res);
          this.glyphResults.push(res);
        } else {
          glyphs.push(this.createFallbackGlyph(char));
          this.glyphResults.push({ char, status: 'fallback', source: 'fallback', error: 'فشل الاستخراج' });
        }
      } catch (err) {
        console.error(`❌ Error for ${char}:`, err);
        glyphs.push(this.createFallbackGlyph(char));
        this.glyphResults.push({ char, status: 'fallback', source: 'fallback', error: String(err) });
      }

      await new Promise(r => setTimeout(r, 0));
    }

    // ── Pass 2: normalize the whole set together ─────────────────────────────
    this.report('توحيد الأحجام وخط الأساس', undefined, total, total);
    const tightness = 1 / (1 + Math.max(-40, Math.min(200, settings.letterSpacing || 0)) / 50);
    const normalized = normalizeGlyphs(rawGlyphs, { tightness });

    // Arabic joining bars are drawn after normalization, in final font units,
    // so they sit exactly on the letter's ink and on a shared kashida line.
    if (isArabic) attachArabicConnectors(normalized);

    for (const g of normalized) {
      glyphs.push(toOpentypeGlyph(g));
      const res = resultByChar.get(g.char);
      if (res) {
        res.glyphClass = g.cls;
        res.outlier = g.outlier;
      }
    }

    // ── Pass 3: objective quality score (IoU vs. the source image) ───────────
    this.report('قياس جودة التطابق', undefined, total, total);
    const scored = new Set<string>();
    const pxThreshold = Math.round((Math.max(1, Math.min(100, settings.threshold)) / 100) * 255);
    for (const g of normalized) {
      if (scored.has(g.char)) continue; // one score per source image
      scored.add(g.char);
      const file = sourceFiles.get(g.char);
      const res = resultByChar.get(g.char);
      if (!file || !res) continue;
      res.quality = await scoreGlyph(file, g.path, pxThreshold);
      await new Promise(r => setTimeout(r, 0));
    }

    return glyphs;

  }

  /**
   * Convert structured contours (from image tracer) to opentype Path.
   * 
   * Screen coords (Y↓) → Font coords (Y↑):
   * - Flip Y: fontY = glyphTop - (screenY - minY) * scale
   * - After Y-flip, winding reverses. So:
   *   - Outer contours (non-holes): emit points in REVERSE order → becomes CW in font coords
   *   - Holes: emit points in FORWARD order → becomes CCW in font coords
   */
  private contoursToOpentypePath(contours: Contour[], srcW: number, srcH: number): opentype.Path {
    // Scale by the SOURCE IMAGE FRAME, never fit-to-box.
    //
    // The old code squeezed each glyph's ink into a fixed 550x700 rectangle, so
    // every letter arrived at the normalization stage the same height and its
    // class-median logic had nothing left to work with (thin `I` == round `O`).
    const glyphHeight = 700;
    const scale = glyphHeight / (srcH || 1);
    const offsetX = 50;
    const baselineY = 100; // Y offset from bottom

    // Transform: scale + flip Y
    const tx = (x: number) => x * scale + offsetX;
    const ty = (y: number) => glyphHeight - y * scale + baselineY;

    const path = new opentype.Path();

    for (const contour of contours) {
      const pts = contour.points;
      if (pts.length < 3) continue;

      // Transform all points to font coordinates
      const fontPts = pts.map(p => ({ x: tx(p.x), y: ty(p.y) }));

      // After Y-flip, winding is reversed. So:
      // - For outer contours (originally traced CW in screen), they become CCW after flip.
      //   We need CW in font coords → reverse the point order.
      // - For holes (originally traced CCW in screen), they become CW after flip.
      //   We need CCW in font coords → reverse the point order too.
      // Actually simpler: just reverse ALL contours after Y-flip to restore original winding,
      // then the tracer's original winding (outer=CW screen, but we want outer=CW font).
      //
      // Wait - let's think clearly:
      // In screen coords (Y↓): Moore trace of outer boundary goes CW.
      //   signedArea > 0 means CW in screen coords.
      // After Y-flip: CW becomes CCW.
      // TrueType wants outer = CW (in font coords, Y↑).
      // So we need to reverse outer contours.
      // 
      // For holes: Moore trace of hole boundary goes CCW in screen coords.
      // After Y-flip: CCW becomes CW.
      // TrueType wants holes = CCW (in font coords, Y↑).
      // So we need to reverse hole contours too.
      //
      // Conclusion: reverse ALL contours after Y-flip.

      const reversed = [...fontPts].reverse();

      path.moveTo(reversed[0].x, reversed[0].y);
      for (let i = 1; i < reversed.length; i++) {
        path.lineTo(reversed[i].x, reversed[i].y);
      }
      path.close();
    }

    return path;
  }

  /**
   * Convert AI-generated SVG paths to opentype Path.
   * AI returns paths in TrueType coordinate space (Y↑, 0-1000).
   */
  private svgPathsToOpentypePath(paths: { d: string }[]): opentype.Path {
    const path = new opentype.Path();

    for (const p of paths) {
      const commands = parseSVGPath(p.d);
      for (const cmd of commands) {
        switch (cmd.type) {
          case 'M': path.moveTo(cmd.x!, cmd.y!); break;
          case 'L': path.lineTo(cmd.x!, cmd.y!); break;
          case 'C': path.curveTo(cmd.cp1x!, cmd.cp1y!, cmd.cp2x!, cmd.cp2y!, cmd.x!, cmd.y!); break;
          case 'Q': path.quadTo(cmd.cp1x!, cmd.cp1y!, cmd.x!, cmd.y!); break;
          case 'Z': path.close(); break;
        }
      }
    }

    return path;
  }

  private createNotdefGlyph(): any {
    const path = new opentype.Path();
    // Outer rectangle (CW in font coords Y↑)
    path.moveTo(100, 0); path.lineTo(500, 0); path.lineTo(500, 700); path.lineTo(100, 700); path.close();
    // Inner rectangle (CCW = hole)
    path.moveTo(150, 50); path.lineTo(150, 650); path.lineTo(450, 650); path.lineTo(450, 50); path.close();
    return new opentype.Glyph({ name: '.notdef', unicode: 0, advanceWidth: 600, path });
  }

  private createFallbackGlyph(char: string): any {
    const path = new opentype.Path();
    // Small diamond shape
    path.moveTo(300, 200);
    path.lineTo(400, 400);
    path.lineTo(300, 600);
    path.lineTo(200, 400);
    path.close();
    return new opentype.Glyph({ name: char, unicode: char.charCodeAt(0), advanceWidth: 600, path });
  }

  private report(stage: string, character?: string, progress = 0, total = 1) {
    this.onProgress?.({ stage, character, progress, total });
  }

  /**
   * Get processed contours for a single character (for preview).
   */
  async getCharacterContours(
    file: File,
    settings: FontSettings
  ): Promise<{ contours: Contour[]; width: number; height: number } | null> {
    if (settings.tracingMode === 'ai' || settings.tracingMode === 'pixeltrace' || settings.tracingMode === 'python') {
      // These modes do not expose browser-side contours for the node editor.
      return null;
    }

    const tracingOptions: TracingOptions = {
      threshold: settings.threshold,
      smoothing: settings.smoothing,
      simplification: 1.5,
      contrastEnhancement: settings.contrastEnhancement || 0,
      noiseReduction: settings.noiseReduction !== false,
      mode: settings.tracingMode as 'pixel' | 'trace'
    };

    const result = await this.imageTracer.processImage(file, tracingOptions);
    if (result.success && result.contours.length > 0) {
      return { contours: result.contours, width: result.width, height: result.height };
    }
    return null;
  }

  async generateSVGFile(
    settings: FontSettings,
    characterImages: { [key: string]: File }
  ): Promise<Blob> {
    const tracingOptions: TracingOptions = {
      threshold: settings.threshold,
      smoothing: settings.smoothing,
      simplification: 1.5,
      contrastEnhancement: settings.contrastEnhancement || 0,
      noiseReduction: settings.noiseReduction !== false,
      mode: settings.tracingMode === 'pixel' ? 'pixel' : 'trace'
    };

    const chars = Object.keys(characterImages);
    const glyphSize = 100;
    const padding = 10;
    const cols = Math.min(chars.length, 10);
    const rows = Math.ceil(chars.length / cols);
    const totalW = cols * (glyphSize + padding) + padding;
    const totalH = rows * (glyphSize + padding) + padding;

    let svgContent = `<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${totalW} ${totalH}" width="${totalW}" height="${totalH}">\n`;
    svgContent += `<rect width="${totalW}" height="${totalH}" fill="white"/>\n`;

    for (let i = 0; i < chars.length; i++) {
      const char = chars[i];
      const col = i % cols;
      const row = Math.floor(i / cols);
      const ox = padding + col * (glyphSize + padding);
      const oy = padding + row * (glyphSize + padding);

      try {
        const result = await this.imageTracer.processImage(characterImages[char], tracingOptions);
        if (result.success && result.pathCommands.length > 0) {
          const pathD = result.pathCommands.map(cmd => {
            switch (cmd.type) {
              case 'M': return `M${cmd.x} ${cmd.y}`;
              case 'L': return `L${cmd.x} ${cmd.y}`;
              case 'C': return `C${cmd.cp1x} ${cmd.cp1y} ${cmd.cp2x} ${cmd.cp2y} ${cmd.x} ${cmd.y}`;
              case 'Z': return 'Z';
              default: return '';
            }
          }).join(' ');

          const scale = glyphSize / result.width;
          svgContent += `<g transform="translate(${ox},${oy}) scale(${scale})">\n`;
          svgContent += `  <path d="${pathD}" fill="black" fill-rule="evenodd"/>\n`;
          svgContent += `</g>\n`;
        } else {
          svgContent += `<text x="${ox + glyphSize / 2}" y="${oy + glyphSize / 2}" text-anchor="middle" dominant-baseline="central" font-size="40" fill="#ccc">${char}</text>\n`;
        }
      } catch {
        svgContent += `<text x="${ox + glyphSize / 2}" y="${oy + glyphSize / 2}" text-anchor="middle" dominant-baseline="central" font-size="40" fill="#ccc">${char}</text>\n`;
      }
    }

    svgContent += '</svg>';
    return new Blob([svgContent], { type: 'image/svg+xml' });
  }
}
