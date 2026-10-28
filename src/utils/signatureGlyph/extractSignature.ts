import opentype from 'opentype.js';
import { traceImageWithPotrace, potracePathsToOpentype } from '../potraceTracer';
import { SIGNATURE_CONFIG } from '@/data/signatureConfig';

export interface SignatureExtractionResult {
  success: boolean;
  glyph?: any;
  pathD?: string;
  width?: number;
  height?: number;
  error?: string;
  source?: 'svg' | 'raster';
}

/**
 * If the uploaded file is already an SVG, extract path data directly —
 * this preserves perfect vector quality (no raster → trace step).
 */
async function extractFromSvg(file: File): Promise<SignatureExtractionResult | null> {
  const isSvg = file.type === 'image/svg+xml' || /\.svg$/i.test(file.name);
  if (!isSvg) return null;

  try {
    const text = await file.text();
    const doc = new DOMParser().parseFromString(text, 'image/svg+xml');
    const svgEl = doc.querySelector('svg');
    if (!svgEl) return { success: false, error: 'لا يوجد عنصر <svg> صالح في الملف' };

    // Determine viewBox / dimensions
    const vb = svgEl.getAttribute('viewBox');
    let vbX = 0, vbY = 0, vbW = 0, vbH = 0;
    if (vb) {
      const parts = vb.split(/[\s,]+/).map(Number);
      [vbX, vbY, vbW, vbH] = parts;
    } else {
      vbW = parseFloat(svgEl.getAttribute('width') || '0');
      vbH = parseFloat(svgEl.getAttribute('height') || '0');
    }
    if (!vbW || !vbH) {
      vbW = parseFloat(svgEl.getAttribute('width') || '1000') || 1000;
      vbH = parseFloat(svgEl.getAttribute('height') || '1000') || 1000;
    }

    // Collect all path d attributes. We translate to origin (vbX, vbY = 0).
    const paths = Array.from(doc.querySelectorAll('path'))
      .map(p => p.getAttribute('d'))
      .filter((d): d is string => !!d && d.trim().length > 0)
      .map(d => ({ d }));

    if (paths.length === 0) {
      return { success: false, error: 'الملف SVG لا يحتوي على عناصر <path>' };
    }

    const out: any = {
      success: true,
      pathD: paths.map(p => p.d).join(' '),
      width: vbW,
      height: vbH,
      source: 'svg',
    };
    out._paths = paths;
    out._viewBox = { x: vbX, y: vbY, w: vbW, h: vbH };
    return out;
  } catch (e: any) {
    return { success: false, error: e?.message ?? 'فشل قراءة ملف SVG' };
  }
}

/**
 * Trace the signature image with detail-preserving Potrace settings and
 * return an opentype.Glyph positioned to align with the rest of the font.
 *
 * For SVG inputs, paths are extracted directly (no raster tracing) for
 * pixel-perfect vector quality.
 */
export async function extractSignatureGlyph(
  file: File,
  opts?: { threshold?: number; contrast?: number }
): Promise<SignatureExtractionResult> {
  // Try direct SVG extraction first.
  const svgResult = await extractFromSvg(file);
  let paths: { d: string }[] = [];
  let width = 0;
  let height = 0;
  let source: 'svg' | 'raster' = 'raster';

  if (svgResult) {
    if (!svgResult.success) return svgResult;
    paths = (svgResult as any)._paths;
    width = svgResult.width!;
    height = svgResult.height!;
    source = 'svg';
  } else {
    const potraceOpts = {
      ...SIGNATURE_CONFIG.potrace,
      ...(opts?.threshold !== undefined ? { threshold: opts.threshold } : {}),
      ...(opts?.contrast !== undefined ? { contrast: opts.contrast } : {}),
    };
    const result = await traceImageWithPotrace(file, potraceOpts);
    if (!result.success || result.paths.length === 0) {
      return { success: false, error: result.error ?? 'فشل تتبع الرمز' };
    }
    paths = result.paths;
    width = result.width;
    height = result.height;
  }

  const path = new opentype.Path();
  potracePathsToOpentype(
    paths,
    width,
    height,
    path,
    /*glyphWidth*/ 700,
    /*glyphHeight*/ 700,
    /*baselineY*/ 100,
    /*offsetX*/ 50
  );

  const glyph = new opentype.Glyph({
    name: SIGNATURE_CONFIG.glyphName,
    unicode: SIGNATURE_CONFIG.unicode,
    advanceWidth: 800,
    path,
  });

  return {
    success: true,
    glyph,
    pathD: paths.map(p => p.d).join(' '),
    width,
    height,
    source,
  };
}
