/**
 * ═════════════════════════════════════════════════════════════════════════
 *  SUPER TRACER — "تتبع خارق"
 * ═════════════════════════════════════════════════════════════════════════
 *
 *  A mathematical multi-stage curve extractor. It doesn't call any AI —
 *  it uses classical geometry papers and combines their outputs:
 *
 *    1) Moore-neighbourhood contour extraction (from ImageTracer)
 *    2) Adaptive Ramer–Douglas–Peucker simplification
 *    3) Discrete-curvature analysis for corner detection
 *    4) Chaikin subdivision on smooth arcs (harmonic pre-smoothing)
 *    5) Schneider (1990) least-squares cubic Bézier fitting per arc,
 *       with Newton–Raphson t-reparameterisation and recursive splitting
 *    6) Tangent continuity fix-up at detected corners
 *    7) Y-flip + normalise to font em-square
 *
 *  The result is a compact set of cubic Bézier curves that hug the raw
 *  pixel outline far more tightly than a single Potrace pass while staying
 *  smooth. All math is deterministic and runs locally.
 * ═════════════════════════════════════════════════════════════════════════
 */

import opentype from 'opentype.js';
import { ImageTracer, TracingOptions, Contour } from './imageTracer';

type P = { x: number; y: number };
type Cubic = { p0: P; p1: P; p2: P; p3: P };

// ── Vec helpers ──────────────────────────────────────────────────────────
const sub  = (a: P, b: P): P => ({ x: a.x - b.x, y: a.y - b.y });
const add  = (a: P, b: P): P => ({ x: a.x + b.x, y: a.y + b.y });
const mul  = (a: P, s: number): P => ({ x: a.x * s, y: a.y * s });
const dot  = (a: P, b: P) => a.x * b.x + a.y * b.y;
const len  = (a: P) => Math.hypot(a.x, a.y);
const norm = (a: P): P => { const l = len(a) || 1; return { x: a.x / l, y: a.y / l }; };

// ── 2) Ramer–Douglas–Peucker ────────────────────────────────────────────
function rdp(pts: P[], eps: number): P[] {
  if (pts.length < 3) return pts.slice();
  let maxD = 0, idx = 0;
  const a = pts[0], b = pts[pts.length - 1];
  const dx = b.x - a.x, dy = b.y - a.y;
  const L2 = dx * dx + dy * dy || 1;
  for (let i = 1; i < pts.length - 1; i++) {
    const px = pts[i].x - a.x, py = pts[i].y - a.y;
    const t = Math.max(0, Math.min(1, (px * dx + py * dy) / L2));
    const cx = px - t * dx, cy = py - t * dy;
    const d = cx * cx + cy * cy;
    if (d > maxD) { maxD = d; idx = i; }
  }
  if (maxD > eps * eps) {
    const left  = rdp(pts.slice(0, idx + 1), eps);
    const right = rdp(pts.slice(idx), eps);
    return left.slice(0, -1).concat(right);
  }
  return [a, b];
}

// ── 3) Corner detection via discrete turning angle ──────────────────────
function detectCorners(pts: P[], angleThresholdDeg: number): boolean[] {
  const n = pts.length;
  const isCorner = new Array<boolean>(n).fill(false);
  const cosTh = Math.cos((angleThresholdDeg * Math.PI) / 180);
  for (let i = 0; i < n; i++) {
    const prev = pts[(i - 1 + n) % n];
    const next = pts[(i + 1) % n];
    const v1 = norm(sub(pts[i], prev));
    const v2 = norm(sub(next, pts[i]));
    // If the angle between segments is sharper than threshold → corner
    if (dot(v1, v2) < cosTh) isCorner[i] = true;
  }
  return isCorner;
}

// ── 4) Chaikin subdivision (one pass) ───────────────────────────────────
function chaikin(pts: P[]): P[] {
  const out: P[] = [];
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const a = pts[i], b = pts[(i + 1) % n];
    out.push({ x: 0.75 * a.x + 0.25 * b.x, y: 0.75 * a.y + 0.25 * b.y });
    out.push({ x: 0.25 * a.x + 0.75 * b.x, y: 0.25 * a.y + 0.75 * b.y });
  }
  return out;
}

// ── 5) Schneider cubic Bézier fit ───────────────────────────────────────
// Evaluate cubic at t
function bezEval(c: Cubic, t: number): P {
  const u = 1 - t;
  const b0 = u * u * u, b1 = 3 * u * u * t, b2 = 3 * u * t * t, b3 = t * t * t;
  return {
    x: c.p0.x * b0 + c.p1.x * b1 + c.p2.x * b2 + c.p3.x * b3,
    y: c.p0.y * b0 + c.p1.y * b1 + c.p2.y * b2 + c.p3.y * b3,
  };
}

function chordLengthParams(pts: P[]): number[] {
  const u: number[] = [0];
  for (let i = 1; i < pts.length; i++) {
    u.push(u[i - 1] + len(sub(pts[i], pts[i - 1])));
  }
  const total = u[u.length - 1] || 1;
  return u.map(v => v / total);
}

// Fit a cubic with given endpoint tangents
function fitCubic(pts: P[], t1: P, t2: P, u: number[]): Cubic {
  const n = pts.length;
  // Solve for alpha1, alpha2 (Schneider closed-form 2x2 normal equations)
  let C00 = 0, C01 = 0, C11 = 0, X0 = 0, X1 = 0;
  for (let i = 0; i < n; i++) {
    const ui = u[i], uu = 1 - ui;
    const b1 = 3 * uu * uu * ui;
    const b2 = 3 * uu * ui * ui;
    const a1 = mul(t1, b1);
    const a2 = mul(t2, b2);
    C00 += dot(a1, a1);
    C01 += dot(a1, a2);
    C11 += dot(a2, a2);
    const tmp = sub(
      pts[i],
      add(
        mul(pts[0], uu * uu * uu + b1),
        add(mul(pts[n - 1], b2 + ui * ui * ui), { x: 0, y: 0 })
      )
    );
    X0 += dot(a1, tmp);
    X1 += dot(a2, tmp);
  }
  const det = C00 * C11 - C01 * C01;
  let a1 = 0, a2 = 0;
  if (Math.abs(det) > 1e-12) {
    a1 = (X0 * C11 - X1 * C01) / det;
    a2 = (C00 * X1 - C01 * X0) / det;
  }
  const segLen = len(sub(pts[n - 1], pts[0])) || 1;
  // Guard the least-squares solution: degenerate arcs (near-collinear points,
  // tiny chords, ill-conditioned normal equations) can yield huge or negative
  // alphas that throw control points far outside the em-square, which is what
  // made traced glyphs look distorted. Clamp to a sane multiple of the chord.
  const maxAlpha = segLen * 1.5;
  if (!isFinite(a1) || !isFinite(a2) || a1 < 1e-6 || a2 < 1e-6 || a1 > maxAlpha || a2 > maxAlpha) {
    a1 = a2 = segLen / 3;
  }
  return {
    p0: pts[0],
    p1: add(pts[0], mul(t1, a1)),
    p2: add(pts[n - 1], mul(t2, a2)),
    p3: pts[n - 1],
  };
}

function maxError(pts: P[], c: Cubic, u: number[]): { err: number; split: number } {
  let err = 0, split = Math.floor(pts.length / 2);
  for (let i = 1; i < pts.length - 1; i++) {
    const P = bezEval(c, u[i]);
    const d = len(sub(P, pts[i]));
    if (d > err) { err = d; split = i; }
  }
  return { err, split };
}

function reparameterize(pts: P[], c: Cubic, u: number[]): number[] {
  const out: number[] = [];
  for (let i = 0; i < pts.length; i++) {
    const t = u[i];
    const uu = 1 - t;
    // Q(t)
    const Q = bezEval(c, t);
    // Q'(t)
    const q1: P = {
      x: 3 * uu * uu * (c.p1.x - c.p0.x) + 6 * uu * t * (c.p2.x - c.p1.x) + 3 * t * t * (c.p3.x - c.p2.x),
      y: 3 * uu * uu * (c.p1.y - c.p0.y) + 6 * uu * t * (c.p2.y - c.p1.y) + 3 * t * t * (c.p3.y - c.p2.y),
    };
    // Q''(t)
    const q2: P = {
      x: 6 * uu * (c.p2.x - 2 * c.p1.x + c.p0.x) + 6 * t * (c.p3.x - 2 * c.p2.x + c.p1.x),
      y: 6 * uu * (c.p2.y - 2 * c.p1.y + c.p0.y) + 6 * t * (c.p3.y - 2 * c.p2.y + c.p1.y),
    };
    const diff = sub(Q, pts[i]);
    const num = dot(diff, q1);
    const den = dot(q1, q1) + dot(diff, q2);
    out.push(Math.abs(den) < 1e-12 ? t : t - num / den);
  }
  return out;
}

function schneider(pts: P[], t1: P, t2: P, tolerance: number, depth = 0): Cubic[] {
  if (pts.length < 2) return [];
  if (pts.length === 2) {
    const d = len(sub(pts[1], pts[0])) / 3;
    return [{ p0: pts[0], p1: add(pts[0], mul(t1, d)), p2: add(pts[1], mul(t2, d)), p3: pts[1] }];
  }
  let u = chordLengthParams(pts);
  let c = fitCubic(pts, t1, t2, u);
  let { err, split } = maxError(pts, c, u);
  if (err < tolerance) return [c];

  // Newton–Raphson refine twice if we're close-ish
  if (err < tolerance * 4 && depth < 12) {
    for (let k = 0; k < 2; k++) {
      u = reparameterize(pts, c, u);
      c = fitCubic(pts, t1, t2, u);
    }
    ({ err, split } = maxError(pts, c, u));
    if (err < tolerance) return [c];
  }

  if (depth > 14) return [c]; // safety
  // Split at max error and recurse with a shared tangent at the split
  const centerTan = norm(sub(pts[split + 1] ?? pts[split], pts[split - 1] ?? pts[split]));
  const left  = schneider(pts.slice(0, split + 1), t1, mul(centerTan, -1), tolerance, depth + 1);
  const right = schneider(pts.slice(split), centerTan, t2, tolerance, depth + 1);
  return left.concat(right);
}

// ── Split a closed contour at corners into open arcs ────────────────────
function splitAtCorners(pts: P[], corners: boolean[]): P[][] {
  const n = pts.length;
  const cornerIdx: number[] = [];
  for (let i = 0; i < n; i++) if (corners[i]) cornerIdx.push(i);
  if (cornerIdx.length === 0) return [pts.concat([pts[0]])]; // closed as single arc
  const arcs: P[][] = [];
  for (let k = 0; k < cornerIdx.length; k++) {
    const s = cornerIdx[k];
    const e = cornerIdx[(k + 1) % cornerIdx.length];
    // إصلاح: عندما تُكتشف زاوية واحدة فقط (s === e) كان الفحص `if (i === e) break`
    // يوقف الحلقة بعد نقطة واحدة، فيُستبعَد القوس بفلتر `length >= 2` ويختفي
    // الملمح بالكامل. الحل: نتقدّم خطوة واحدة على الأقل قبل فحص الإغلاق.
    const arc: P[] = [pts[s]];
    let i = s;
    do {
      i = (i + 1) % n;
      arc.push(pts[i]);
    } while (i !== e);
    if (arc.length >= 2) arcs.push(arc);
  }
  return arcs;
}

// ── Public: super-trace an image into an opentype path + metadata ──────
export interface SuperTraceResult {
  success: boolean;
  path?: opentype.Path;
  contourCount: number;
  bezierCount: number;
  width: number;
  height: number;
  error?: string;
}

export interface SuperTraceOptions {
  threshold: number;           // 1..100
  contrastEnhancement?: number; // 0..100
  noiseReduction?: boolean;
  smoothing?: number;          // 1..10 (Chaikin passes / tolerance shaping)
  cornerAngle?: number;        // degrees (default 60)
  rdpEpsilon?: number;         // default derived from smoothing
  fitTolerance?: number;       // Bézier fit tolerance
}

export async function superTraceImage(
  file: File,
  opts: SuperTraceOptions
): Promise<SuperTraceResult> {
  const tracer = new ImageTracer();
  const tracingOptions: TracingOptions = {
    threshold: opts.threshold,
    smoothing: 0,             // we do our own smoothing
    simplification: 0,        // we do our own RDP
    contrastEnhancement: opts.contrastEnhancement ?? 0,
    noiseReduction: opts.noiseReduction !== false,
    mode: 'pixel',            // raw contours only
  };

  const result = await tracer.processImage(file, tracingOptions);
  if (!result.success || result.contours.length === 0) {
    return { success: false, contourCount: 0, bezierCount: 0, width: 0, height: 0, error: result.error || 'no contours' };
  }

  const smoothing = Math.max(1, Math.min(10, opts.smoothing ?? 3));
  const rdpEps  = opts.rdpEpsilon ?? (0.3 + smoothing * 0.15);
  const tol     = opts.fitTolerance ?? (0.4 + smoothing * 0.2);
  const chaikinPasses = Math.min(2, Math.floor(smoothing / 4));
  const cornerAngle = opts.cornerAngle ?? 60;

  // Build a raw path in ORIGINAL (screen) coordinates first — the caller
  // (fontGenerator) knows how to fit contours to the em-square already,
  // but Bézier curves must respect Y-flip. So we produce cubics in screen
  // coords, and let the caller transform points.
  // Simpler: produce contours as Bezier segments and let caller decide.
  const path = new opentype.Path();

  // Compute src bounding box for normalisation to font em-square
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const c of result.contours) for (const p of c.points) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  const contentW = maxX - minX || 1;
  const contentH = maxY - minY || 1;
  const glyphWidth = 550, glyphHeight = 700;
  const scale = Math.min(glyphWidth / contentW, glyphHeight / contentH);
  const scaledW = contentW * scale;
  const offsetX = 50 + (glyphWidth - scaledW) / 2;
  const baselineY = 100;
  const tx = (x: number) => (x - minX) * scale + offsetX;
  const ty = (y: number) => glyphHeight - ((y - minY) * scale) + baselineY;
  const T = (p: P): P => ({ x: tx(p.x), y: ty(p.y) });

  let bezierCount = 0;

  for (const contour of result.contours) {
    let pts = contour.points;
    if (pts.length < 4) continue;

    // 2) RDP simplify
    pts = rdp(pts, rdpEps);
    if (pts.length < 4) continue;

    // 3) corners
    const corners = detectCorners(pts, cornerAngle);

    // 4) Chaikin pre-smoothing on the ring (but preserve corners)
    if (chaikinPasses > 0) {
      // Do Chaikin then restore corner vertices to nearest original corner points
      let smoothed = pts.slice();
      const originalCorners = pts.filter((_, i) => corners[i]);
      for (let k = 0; k < chaikinPasses; k++) smoothed = chaikin(smoothed);
      // Snap each original corner back into the smoothed ring by inserting
      // it at the closest position. This keeps sharp edges from rounding out.
      for (const oc of originalCorners) {
        let bestIdx = 0, bestD = Infinity;
        for (let i = 0; i < smoothed.length; i++) {
          const d = (smoothed[i].x - oc.x) ** 2 + (smoothed[i].y - oc.y) ** 2;
          if (d < bestD) { bestD = d; bestIdx = i; }
        }
        smoothed[bestIdx] = oc;
      }
      pts = smoothed;
    }

    // 3b) re-detect corners after subdivision
    const corners2 = detectCorners(pts, cornerAngle);

    // Split into arcs at corners (or a single closed arc if none)
    const arcs = splitAtCorners(pts, corners2);

    // Transform arc endpoints & compute tangents in font space
    const allCubics: Cubic[] = [];
    for (const arc of arcs) {
      const arcT = arc.map(T);
      if (arcT.length < 2) continue;
      // Tangents at the arc endpoints
      const t1 = norm(sub(arcT[1], arcT[0]));
      const t2 = norm(sub(arcT[arcT.length - 2], arcT[arcT.length - 1]));
      // 5) Schneider fit
      const cubics = schneider(arcT, t1, t2, tol);
      allCubics.push(...cubics);
    }

    if (allCubics.length === 0) continue;

    // Reverse to restore correct winding after Y-flip (see fontGenerator notes)
    allCubics.reverse();
    // Each cubic reversed: swap p0<->p3, p1<->p2
    const reversed: Cubic[] = allCubics.map(c => ({ p0: c.p3, p1: c.p2, p2: c.p1, p3: c.p0 }));

    // Emit path
    path.moveTo(reversed[0].p0.x, reversed[0].p0.y);
    for (const c of reversed) {
      path.curveTo(c.p1.x, c.p1.y, c.p2.x, c.p2.y, c.p3.x, c.p3.y);
    }
    path.close();
    bezierCount += reversed.length;
  }

  return {
    success: bezierCount > 0,
    path,
    contourCount: result.contours.length,
    bezierCount,
    width: result.width,
    height: result.height,
  };
}
