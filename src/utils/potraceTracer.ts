// Vendored copy of esm-potrace-wasm with a one-line patch: after the wasm
// heap grows during _malloc, the HEAPU8 view is refreshed before writing the
// image. Upstream ships a stale view → "offset is out of bounds" on any
// image larger than ~100×100 px. See src/vendor/potrace-wasm/index.js.
import { potrace, init as initPotrace } from '@/vendor/potrace-wasm';
import { parseSVGPath } from './aiTracer';

let initPromise: Promise<void> | null = null;
async function ensureInit() {
  if (!initPromise) initPromise = initPotrace();
  return initPromise;
}

export interface PotraceTraceResult {
  success: boolean;
  paths: { d: string }[];
  width: number;
  height: number;
  error?: string;
}

export interface PotraceOptions {
  turdsize?: number;       // despeckle (smaller = more detail)
  alphamax?: number;       // corner threshold (0=sharp corners, 1.3=smooth)
  opttolerance?: number;   // curve fitting tolerance (higher = simpler paths)
  opticurve?: number;      // 0/1 enable curve optimization
  /** Pre-process: contrast multiplier (default 1.5 = +50%) */
  contrast?: number;
  /** Pre-process: gaussian blur radius in px, 0.5–1 recommended (default 0.75) */
  blurRadius?: number;
  /** Pre-process: convert to grayscale before threshold (default true) */
  grayscale?: boolean;
  /** Threshold midpoint 0..255 (default 128). Soft sigmoid for smooth ~50% transitions. */
  threshold?: number;
}

/**
 * Pre-process source image on a Canvas before Potrace:
 *   1) draw at native resolution
 *   2) apply CSS filter: grayscale + contrast + light gaussian blur (anti-aliasing)
 *   3) binarise with a soft sigmoid threshold so values near the midpoint
 *      transition smoothly instead of flipping abruptly.
 */
async function preprocessToBitmap(
  file: File,
  opts: PotraceOptions
): Promise<ImageBitmap> {
  const src = await createImageBitmap(file);
  const w = src.width;
  const h = src.height;

  const contrast = opts.contrast ?? 1.5;
  const blur = Math.max(0, Math.min(2, opts.blurRadius ?? 0.75));
  const grayscale = opts.grayscale !== false;
  const threshold = Math.max(1, Math.min(254, opts.threshold ?? 128));

  const stage = document.createElement('canvas');
  stage.width = w;
  stage.height = h;
  const sctx = stage.getContext('2d')!;
  const filters: string[] = [];
  if (grayscale) filters.push('grayscale(100%)');
  filters.push(`contrast(${Math.round(contrast * 100)}%)`);
  if (blur > 0) filters.push(`blur(${blur}px)`);
  sctx.filter = filters.join(' ');
  sctx.drawImage(src, 0, 0, w, h);
  src.close?.();

  const img = sctx.getImageData(0, 0, w, h);
  const data = img.data;
  // Sigmoid steepness: higher = sharper, lower = smoother across the threshold.
  const k = 0.12;
  for (let i = 0; i < data.length; i += 4) {
    const lum = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
    const t = 1 / (1 + Math.exp(k * (lum - threshold)));
    const v = t > 0.5 ? 0 : 255;
    data[i] = data[i + 1] = data[i + 2] = v;
    data[i + 3] = 255;
  }
  sctx.putImageData(img, 0, 0);

  return await createImageBitmap(stage);
}

/**
 * Trace an image using Potrace (industry-standard vector tracer used by Inkscape).
 * Returns SVG paths in the original image's pixel coordinate space (Y-down).
 */
export async function traceImageWithPotrace(
  file: File,
  options: PotraceOptions = {}
): Promise<PotraceTraceResult> {
  try {
    await ensureInit();

    const bitmap = await preprocessToBitmap(file, options);
    const width = bitmap.width;
    const height = bitmap.height;

    const svg = await potrace(bitmap, {
      turdsize: options.turdsize ?? 2,
      turnpolicy: 4,
      alphamax: options.alphamax ?? 1,
      opticurve: options.opticurve ?? 1,
      // Higher opttolerance => stronger path simplification (fewer anchors → cleaner OTF/CFF).
      opttolerance: options.opttolerance ?? 0.4,
      pathonly: false,
      extractcolors: false,
      posterizelevel: 2,
      posterizationalgorithm: 0,
    });

    // Potrace emits coordinates in a *scaled user space*, NOT raw image
    // pixels: the SVG wraps paths in <g transform="translate(0,H) scale(s,-s)">
    // where s is typically 0.1 (10x internal resolution + Y flip).
    // Previously we ignored this transform, so every glyph came out scaled
    // AND vertically flipped (a→ɐ, n→u, M→W). Parse it and bake it into the
    // path coordinates so `paths` really are in image pixel space (Y-down),
    // matching this module's documented contract.
    let tdx = 0, tdy = height, sx = 1, sy = -1;
    const gMatch = /<g[^>]*\stransform="translate\((-?[\d.]+)[ ,]+(-?[\d.]+)\)\s*scale\((-?[\d.]+)[ ,]+(-?[\d.]+)\)"/.exec(svg);
    if (gMatch) {
      tdx = parseFloat(gMatch[1]);
      tdy = parseFloat(gMatch[2]);
      sx = parseFloat(gMatch[3]);
      sy = parseFloat(gMatch[4]);
    }
    const toImageX = (x: number) => tdx + sx * x;
    const toImageY = (y: number) => tdy + sy * y;

    const paths: { d: string }[] = [];
    const pathRegex = /<path[^>]*\sd="([^"]+)"/g;
    let m: RegExpExecArray | null;
    while ((m = pathRegex.exec(svg)) !== null) {
      const d = m[1].trim();
      if (d.length > 0) paths.push({ d: bakeTransform(d, toImageX, toImageY) });
    }

    if (paths.length === 0) {
      return { success: false, paths: [], width, height, error: 'Potrace لم يُنتج أي مسارات' };
    }

    return { success: true, paths, width, height };
  } catch (err) {
    return {
      success: false,
      paths: [],
      width: 0,
      height: 0,
      error: err instanceof Error ? err.message : 'فشل تتبع Potrace',
    };
  }
}

/**
 * Re-serialize an SVG path with a coordinate transform baked in.
 * Uses the full parser (below) so relative commands, S/T shorthands, H/V and
 * arcs are all normalised to absolute M/L/C/Q/Z before transforming.
 */
function bakeTransform(d: string, fx: (x: number) => number, fy: (y: number) => number): string {
  const r = (v: number) => Math.round(v * 100) / 100;
  const cmds = parseFullSVGPath(d);
  const parts: string[] = [];
  for (const c of cmds) {
    switch (c.type) {
      case 'M': parts.push(`M${r(fx(c.x))} ${r(fy(c.y))}`); break;
      case 'L': parts.push(`L${r(fx(c.x))} ${r(fy(c.y))}`); break;
      case 'C': parts.push(`C${r(fx(c.cp1x))} ${r(fy(c.cp1y))} ${r(fx(c.cp2x))} ${r(fy(c.cp2y))} ${r(fx(c.x))} ${r(fy(c.y))}`); break;
      case 'Q': parts.push(`Q${r(fx(c.cp1x))} ${r(fy(c.cp1y))} ${r(fx(c.x))} ${r(fy(c.y))}`); break;
      case 'Z': parts.push('Z'); break;
    }
  }
  return parts.join(' ');
}

/* ─────────── Winding-order normalisation (TrueType/CFF nonzero rule) ───────────
 * Font formats have NO fill-rule: filling is decided purely by path direction
 * (outer contour clockwise, holes counter-clockwise). Potrace emits SVG that
 * relies on fill-rule="evenodd", so hole directions are not guaranteed.
 * We therefore rebuild every subpath, measure its signed area, detect nesting
 * by point-in-polygon tests, and reverse any contour whose direction does not
 * match its nesting depth before emitting to opentype.js.
 * ---------------------------------------------------------------------------*/

type Seg =
  | { type: 'L'; x: number; y: number }
  | { type: 'C'; cp1x: number; cp1y: number; cp2x: number; cp2y: number; x: number; y: number }
  | { type: 'Q'; cp1x: number; cp1y: number; x: number; y: number };

interface SubPath {
  start: { x: number; y: number };
  segs: Seg[];
  poly: { x: number; y: number }[]; // flattened polygon for area / containment
  area: number;                     // signed area (>0 = CCW in Y-up coords)
}

function flattenSubPath(sp: { start: { x: number; y: number }; segs: Seg[] }) {
  const pts: { x: number; y: number }[] = [{ ...sp.start }];
  let cx = sp.start.x, cy = sp.start.y;
  const STEPS = 8;
  for (const s of sp.segs) {
    if (s.type === 'L') {
      pts.push({ x: s.x, y: s.y });
    } else if (s.type === 'C') {
      for (let i = 1; i <= STEPS; i++) {
        const t = i / STEPS, u = 1 - t;
        pts.push({
          x: u * u * u * cx + 3 * u * u * t * s.cp1x + 3 * u * t * t * s.cp2x + t * t * t * s.x,
          y: u * u * u * cy + 3 * u * u * t * s.cp1y + 3 * u * t * t * s.cp2y + t * t * t * s.y,
        });
      }
    } else {
      for (let i = 1; i <= STEPS; i++) {
        const t = i / STEPS, u = 1 - t;
        pts.push({
          x: u * u * cx + 2 * u * t * s.cp1x + t * t * s.x,
          y: u * u * cy + 2 * u * t * s.cp1y + t * t * s.y,
        });
      }
    }
    cx = s.x; cy = s.y;
  }
  return pts;
}

function signedArea(poly: { x: number; y: number }[]) {
  let a = 0;
  for (let i = 0, n = poly.length; i < n; i++) {
    const p = poly[i], q = poly[(i + 1) % n];
    a += p.x * q.y - q.x * p.y;
  }
  return a / 2;
}

function pointInPoly(pt: { x: number; y: number }, poly: { x: number; y: number }[]) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x, yi = poly[i].y, xj = poly[j].x, yj = poly[j].y;
    if ((yi > pt.y) !== (yj > pt.y) && pt.x < ((xj - xi) * (pt.y - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

/** Reverse a subpath, swapping cubic control points so geometry is identical. */
function reverseSubPath(sp: SubPath): SubPath {
  const pts: { x: number; y: number }[] = [sp.start, ...sp.segs.map(s => ({ x: s.x, y: s.y }))];
  const segs: Seg[] = [];
  for (let i = sp.segs.length - 1; i >= 0; i--) {
    const s = sp.segs[i];
    const target = pts[i]; // previous on-curve point becomes the destination
    if (s.type === 'L') {
      segs.push({ type: 'L', x: target.x, y: target.y });
    } else if (s.type === 'C') {
      segs.push({
        type: 'C',
        cp1x: s.cp2x, cp1y: s.cp2y,
        cp2x: s.cp1x, cp2y: s.cp1y,
        x: target.x, y: target.y,
      });
    } else {
      segs.push({ type: 'Q', cp1x: s.cp1x, cp1y: s.cp1y, x: target.x, y: target.y });
    }
  }
  const start = pts[pts.length - 1];
  const rebuilt = { start, segs };
  const poly = flattenSubPath(rebuilt);
  return { ...rebuilt, poly, area: signedArea(poly) };
}

/**
 * Convert SVG "d" paths (in image pixel coords, Y-down) to opentype.Path
 * commands, applying the fit/flip transform and correcting winding order so
 * holes actually render as holes inside the generated TTF/OTF.
 */
export function potracePathsToOpentype(
  paths: { d: string }[],
  imgW: number,
  imgH: number,
  opentypePath: any,
  glyphWidth = 550,
  glyphHeight = 700,
  baselineY = 100,
  offsetX = 50
) {
  // Transform: scale by the SOURCE IMAGE height (not a fit-to-box), then flip Y.
  //
  // Fitting each glyph into a fixed 550x700 box made every letter come out the
  // same height, which destroyed exactly the information the normalization
  // stage needs (a narrow `I` and a round `O` became identical in size).
  // Scaling by the image frame keeps each letter's real proportion, and the
  // class-median normalization then decides its final size.
  const scale = glyphHeight / (imgH || 1);
  const ox = offsetX;
  const tx = (x: number) => x * scale + ox;
  const ty = (y: number) => glyphHeight - y * scale + baselineY;

  // 1) Parse every path into transformed subpaths (font coords, Y-up).
  const subpaths: SubPath[] = [];
  for (const p of paths) {
    const cmds = parseFullSVGPath(p.d);
    if (cmds.length === 0) continue;

    let cur: { start: { x: number; y: number }; segs: Seg[] } | null = null;
    const push = () => {
      if (cur && cur.segs.length >= 2) {
        const poly = flattenSubPath(cur);
        subpaths.push({ ...cur, poly, area: signedArea(poly) });
      }
      cur = null;
    };

    for (const c of cmds) {
      switch (c.type) {
        case 'M':
          push();
          cur = { start: { x: tx(c.x), y: ty(c.y) }, segs: [] };
          break;
        case 'L':
          cur?.segs.push({ type: 'L', x: tx(c.x), y: ty(c.y) });
          break;
        case 'C':
          cur?.segs.push({
            type: 'C',
            cp1x: tx(c.cp1x), cp1y: ty(c.cp1y),
            cp2x: tx(c.cp2x), cp2y: ty(c.cp2y),
            x: tx(c.x), y: ty(c.y),
          });
          break;
        case 'Q':
          cur?.segs.push({ type: 'Q', cp1x: tx(c.cp1x), cp1y: ty(c.cp1y), x: tx(c.x), y: ty(c.y) });
          break;
        case 'Z':
          push();
          break;
      }
    }
    push();
  }

  if (subpaths.length === 0) return;

  // 2) Nesting depth: how many other contours contain this one.
  const depths = subpaths.map((sp, i) => {
    // Use a vertex plus the polygon centroid-ish sample for robustness.
    const probe = sp.poly[0];
    let d = 0;
    for (let j = 0; j < subpaths.length; j++) {
      if (i === j) continue;
      if (Math.abs(subpaths[j].area) <= Math.abs(sp.area)) continue; // only larger can contain
      if (pointInPoly(probe, subpaths[j].poly)) d++;
    }
    return d;
  });

  // 3) Emit with corrected winding: even depth (outer) = clockwise (area < 0 in
  //    Y-up coords), odd depth (hole) = counter-clockwise (area > 0).
  for (let i = 0; i < subpaths.length; i++) {
    const wantCCW = depths[i] % 2 === 1;
    const isCCW = subpaths[i].area > 0;
    const sp = isCCW === wantCCW ? subpaths[i] : reverseSubPath(subpaths[i]);

    opentypePath.moveTo(sp.start.x, sp.start.y);
    for (const s of sp.segs) {
      if (s.type === 'L') opentypePath.lineTo(s.x, s.y);
      else if (s.type === 'C') opentypePath.curveTo(s.cp1x, s.cp1y, s.cp2x, s.cp2y, s.x, s.y);
      else opentypePath.quadTo(s.cp1x, s.cp1y, s.x, s.y);
    }
    opentypePath.close();
  }
}


/**
 * Full SVG path parser supporting both absolute & relative commands.
 */
function parseFullSVGPath(d: string): any[] {
  const out: any[] = [];
  const tokens = d.match(/([MmLlHhVvCcSsQqTtAaZz])|(-?\d*\.?\d+(?:e[-+]?\d+)?)/gi);
  if (!tokens) return out;

  let i = 0;
  let cmd = '';
  let cx = 0, cy = 0;        // current point
  let startX = 0, startY = 0; // subpath start
  let lastC2x = 0, lastC2y = 0;
  let lastQ1x = 0, lastQ1y = 0;
  let lastWasCubic = false, lastWasQuad = false;

  const num = () => parseFloat(tokens[i++]);

  while (i < tokens.length) {
    const t = tokens[i];
    if (/[a-zA-Z]/.test(t)) { cmd = t; i++; }
    const upper = cmd.toUpperCase();
    const rel = cmd === cmd.toLowerCase();

    switch (upper) {
      case 'M': {
        let x = num(), y = num();
        if (rel) { x += cx; y += cy; }
        out.push({ type: 'M', x, y });
        cx = x; cy = y; startX = x; startY = y;
        cmd = rel ? 'l' : 'L'; // implicit lineto after moveto
        lastWasCubic = lastWasQuad = false;
        break;
      }
      case 'L': {
        let x = num(), y = num();
        if (rel) { x += cx; y += cy; }
        out.push({ type: 'L', x, y });
        cx = x; cy = y;
        lastWasCubic = lastWasQuad = false;
        break;
      }
      case 'H': {
        let x = num();
        if (rel) x += cx;
        out.push({ type: 'L', x, y: cy });
        cx = x;
        lastWasCubic = lastWasQuad = false;
        break;
      }
      case 'V': {
        let y = num();
        if (rel) y += cy;
        out.push({ type: 'L', x: cx, y });
        cy = y;
        lastWasCubic = lastWasQuad = false;
        break;
      }
      case 'C': {
        let c1x = num(), c1y = num(), c2x = num(), c2y = num(), x = num(), y = num();
        if (rel) { c1x += cx; c1y += cy; c2x += cx; c2y += cy; x += cx; y += cy; }
        out.push({ type: 'C', cp1x: c1x, cp1y: c1y, cp2x: c2x, cp2y: c2y, x, y });
        lastC2x = c2x; lastC2y = c2y;
        cx = x; cy = y;
        lastWasCubic = true; lastWasQuad = false;
        break;
      }
      case 'S': {
        let c2x = num(), c2y = num(), x = num(), y = num();
        if (rel) { c2x += cx; c2y += cy; x += cx; y += cy; }
        const c1x = lastWasCubic ? 2 * cx - lastC2x : cx;
        const c1y = lastWasCubic ? 2 * cy - lastC2y : cy;
        out.push({ type: 'C', cp1x: c1x, cp1y: c1y, cp2x: c2x, cp2y: c2y, x, y });
        lastC2x = c2x; lastC2y = c2y;
        cx = x; cy = y;
        lastWasCubic = true; lastWasQuad = false;
        break;
      }
      case 'Q': {
        let c1x = num(), c1y = num(), x = num(), y = num();
        if (rel) { c1x += cx; c1y += cy; x += cx; y += cy; }
        out.push({ type: 'Q', cp1x: c1x, cp1y: c1y, x, y });
        lastQ1x = c1x; lastQ1y = c1y;
        cx = x; cy = y;
        lastWasQuad = true; lastWasCubic = false;
        break;
      }
      case 'T': {
        let x = num(), y = num();
        if (rel) { x += cx; y += cy; }
        const c1x = lastWasQuad ? 2 * cx - lastQ1x : cx;
        const c1y = lastWasQuad ? 2 * cy - lastQ1y : cy;
        out.push({ type: 'Q', cp1x: c1x, cp1y: c1y, x, y });
        lastQ1x = c1x; lastQ1y = c1y;
        cx = x; cy = y;
        lastWasQuad = true; lastWasCubic = false;
        break;
      }
      case 'Z': {
        out.push({ type: 'Z' });
        cx = startX; cy = startY;
        lastWasCubic = lastWasQuad = false;
        break;
      }
      default:
        // Unknown — skip token to avoid infinite loop
        if (!/[a-zA-Z]/.test(t)) i++;
        break;
    }
  }
  return out;
}
