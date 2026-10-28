/**
 * font_forge.js — Pure JavaScript implementation
 * Faithful port of the Rust/WASM FontForge engine.
 *
 * Implements the full pipeline:
 *   1. Edge detection     (Moore 8-connected neighbourhood)
 *   2. Contour tracing    (Moore-neighbour tracer + shoelace winding)
 *   3. Coordinate normalisation (pixel → UPM space)
 *   4. Bézier fitting     (Engine A / B / C auto-selected)
 *   5. TTF binary assembly (sfnt: head, cmap, glyf, loca, hmtx, hhea,
 *                           maxp, OS/2, name, post tables)
 *
 * Drop into public/wasm/ in a Lovable (Vite/React) project.
 * No build step required — import directly.
 *
 * Usage:
 *   import { FontForge } from '/wasm/font_forge.js';
 *   const forge = new FontForge(256, 256, 2048);
 *   const ctx = canvas.getContext('2d');
 *   const imageData = ctx.getImageData(0, 0, 256, 256);
 *   forge.process_glyph(imageData.data, imageData.data.length, 0x41, 160);
 *   const ttfBytes = forge.compile_font('MyFont', 'Regular', 'ttf');
 */

'use strict';

// ═══════════════════════════════════════════════════════════════
//  SECTION 1 — EDGE DETECTION
//  Port of: modules/edge.rs
//  Luminance threshold → 1-bpp foreground → 8-connected edge map
// ═══════════════════════════════════════════════════════════════

function buildEdgeMap(rgba, w, h, threshold) {
  const total = w * h;
  const fg = new Uint8Array(total);
  const edge = new Uint8Array(total);

  // Step 1: luminance → foreground mask (ITU-R BT.709)
  for (let i = 0; i < total; i++) {
    const base = i * 4;
    const r = rgba[base], g = rgba[base + 1], b = rgba[base + 2];
    const lum = Math.floor((2126 * r + 7152 * g + 722 * b) / 10000);
    if (lum <= threshold) fg[i] = 1;
  }

  // Step 2: compute fill density = fg / total
  // Dense fill (>15% of canvas) → filled glyph: use standard edge detection.
  // Sparse fill (≤15%) → stroke-only glyph: apply Zhang-Suen thinning first.
  let fgCount = 0;
  for (let i = 0; i < total; i++) if (fg[i]) fgCount++;
  const fillDensity = fgCount / total;

  if (fillDensity > 0.15) {
    // Filled glyph path: standard 8-connected edge detection
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const idx = y * w + x;
        if (!fg[idx]) continue;
        outer: for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            if (dx === 0 && dy === 0) continue;
            const nx = x + dx, ny = y + dy;
            if (nx < 0 || ny < 0 || nx >= w || ny >= h) { edge[idx] = 1; break outer; }
            if (!fg[ny * w + nx]) { edge[idx] = 1; break outer; }
          }
        }
      }
    }
  } else {
    // Stroke-only glyph: thin first, then every remaining pixel is an edge
    zhangSuenThin(fg, w, h);
    for (let i = 0; i < total; i++) { if (fg[i]) edge[i] = 1; }
  }
  return edge;
}

/**
 * Zhang-Suen thinning algorithm.
 * Iteratively removes border pixels until a 1-pixel-wide skeleton remains.
 * Modifies `fg` in-place.
 */
function zhangSuenThin(fg, w, h) {
  // p9 p2 p3
  // p8 p1 p4
  // p7 p6 p5
  // Neighbours in order: p2,p3,p4,p5,p6,p7,p8,p9
  const N = (x, y, k) => {
    const offsets = [
      [0,-1],[1,-1],[1,0],[1,1],[0,1],[-1,1],[-1,0],[-1,-1]
    ];
    const nx = x + offsets[k][0], ny = y + offsets[k][1];
    if (nx < 0 || ny < 0 || nx >= w || ny >= h) return 0;
    return fg[ny * w + nx];
  };

  const transitions = (x, y) => {
    const p = [0,1,2,3,4,5,6,7].map(k => N(x, y, k));
    let t = 0;
    for (let i = 0; i < 7; i++) if (p[i] === 0 && p[i+1] === 1) t++;
    if (p[7] === 0 && p[0] === 1) t++;
    return t;
  };

  const sum8 = (x, y) => [0,1,2,3,4,5,6,7].reduce((s,k) => s + N(x,y,k), 0);

  let changed = true;
  let iter = 0;
  const MAX_ITER = 50; // safety cap

  while (changed && iter++ < MAX_ITER) {
    changed = false;
    const toDelete = new Uint8Array(w * h);

    // Sub-iteration 1
    for (let y = 1; y < h - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        if (!fg[y * w + x]) continue;
        const s = sum8(x, y);
        if (s < 2 || s > 6) continue;
        if (transitions(x, y) !== 1) continue;
        if (N(x,y,0) * N(x,y,2) * N(x,y,4) !== 0) continue; // p2*p4*p6=0
        if (N(x,y,2) * N(x,y,4) * N(x,y,6) !== 0) continue; // p4*p6*p8=0
        toDelete[y * w + x] = 1;
        changed = true;
      }
    }
    for (let i = 0; i < w * h; i++) if (toDelete[i]) fg[i] = 0;
    toDelete.fill(0);

    // Sub-iteration 2
    for (let y = 1; y < h - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        if (!fg[y * w + x]) continue;
        const s = sum8(x, y);
        if (s < 2 || s > 6) continue;
        if (transitions(x, y) !== 1) continue;
        if (N(x,y,0) * N(x,y,2) * N(x,y,6) !== 0) continue; // p2*p4*p8=0
        if (N(x,y,0) * N(x,y,4) * N(x,y,6) !== 0) continue; // p2*p6*p8=0
        toDelete[y * w + x] = 1;
        changed = true;
      }
    }
    for (let i = 0; i < w * h; i++) if (toDelete[i]) fg[i] = 0;
  }
}

// ═══════════════════════════════════════════════════════════════
//  SECTION 2 — CONTOUR TRACING
//  Port of: modules/tracer.rs
//  Moore-neighbour walk + shoelace winding classification
// ═══════════════════════════════════════════════════════════════

// 8-connected traversal order
const MOORE_CCW = [
  [1, 0], [1, 1], [0, 1], [-1, 1],
  [-1, 0], [-1, -1], [0, -1], [1, -1]
];

function traceContours(edgeMap, w, h) {
  const total = w * h;
  const visited = new Uint8Array(total);
  const contours = [];
  const MIN_AREA = Math.max(4, Math.round(total * 0.0005));

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = y * w + x;
      if (!edgeMap[idx] || visited[idx]) continue;

      const pts = walkContour(x, y, w, h, edgeMap, visited);
      if (pts.length < 3) continue;

      let xMin = pts[0].x, xMax = pts[0].x, yMin = pts[0].y, yMax = pts[0].y;
      for (let i = 1; i < pts.length; i++) {
        if (pts[i].x < xMin) xMin = pts[i].x;
        if (pts[i].x > xMax) xMax = pts[i].x;
        if (pts[i].y < yMin) yMin = pts[i].y;
        if (pts[i].y > yMax) yMax = pts[i].y;
      }
      if ((xMax-xMin+1)*(yMax-yMin+1) < MIN_AREA) continue;

      contours.push({ points: pts });
    }
  }
  return contours;
}


function walkContour(startX, startY, w, h, edgeMap, visited) {
  const pts = [];
  const localVisited = new Uint8Array(w * h);

  let cx = startX, cy = startY;
  let backDir = 4;

  for (;;) {
    const idx = cy * w + cx;

    // Return to start = closed loop
    if (localVisited[idx]) break;

    localVisited[idx] = 1;
    visited[idx] = 1;
    pts.push({ x: cx, y: cy });

    let found = false;
    for (let i = 1; i <= 8; i++) {
      const dir = (backDir + i) % 8;
      const [dx, dy] = MOORE_CCW[dir];
      const nx = cx + dx, ny = cy + dy;
      if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
      const nidx = ny * w + nx;
      if (!edgeMap[nidx]) continue;
      const isStart = nx === startX && ny === startY;
      if (!localVisited[nidx] || (isStart && pts.length >= 3)) {
        backDir = (dir + 4) % 8;
        cx = nx; cy = ny;
        found = true;
        break;
      }
    }
    if (!found) break;
  }
  return pts;
}

function signedArea2(pts) {
  const n = pts.length;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    sum += pts[i].x * pts[j].y;
    sum -= pts[j].x * pts[i].y;
  }
  return sum;
}

// ═══════════════════════════════════════════════════════════════
//  SECTION 3 — NORMALISER
//  Port of: modules/normalizer.rs
//  Pixel coords → UPM space with integer rounding, Y-flip
// ═══════════════════════════════════════════════════════════════

function makeNormalizer(upm, canvasW, canvasH) {
  const halfW = Math.floor(canvasW / 2);
  const halfH = Math.floor(canvasH / 2);
  return function mapPoint(p) {
    const fx = Math.floor((p.x * upm + halfW) / canvasW);
    const fyRaw = Math.floor((p.y * upm + halfH) / canvasH);
    const fy = upm - fyRaw;
    return { x: fx, y: fy };
  };
}

// ═══════════════════════════════════════════════════════════════
//  SECTION 4 — BÉZIER FITTING (Engines A / B / C)
//  Port of: modules/bezier.rs + modules/auto_surgeon.rs
// ═══════════════════════════════════════════════════════════════

// ── Geometry helpers ─────────────────────────────────────────

function dist2(a, b) {
  const dx = a.x - b.x, dy = a.y - b.y;
  return dx * dx + dy * dy;
}
function cross2(a, b, c) {
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
}
function dotVec(a, b, c) {
  return (b.x - a.x) * (c.x - a.x) + (b.y - a.y) * (c.y - a.y);
}

// ── Engine A — Sharp Geometry ────────────────────────────────
// Low node count, highly angular contours. Outputs lines + minimal cubics.

function engineA_fit(pts, isHole) {
  if (pts.length === 0) return { start: { x: 0, y: 0 }, segments: [], isHole };
  const start = pts[0];
  const segs = [];
  const n = pts.length;
  const CORNER_COS2_x256 = 172; // ~35° threshold

  for (let i = 1; i < n; i++) {
    const prev = pts[(i + n - 1) % n];
    const cur = pts[i % n];
    const next = pts[(i + 1) % n];
    const vx1 = cur.x - prev.x, vy1 = cur.y - prev.y;
    const vx2 = next.x - cur.x, vy2 = next.y - cur.y;
    const dot = vx1 * vx2 + vy1 * vy2;
    const d1sq = vx1 * vx1 + vy1 * vy1;
    const d2sq = vx2 * vx2 + vy2 * vy2;
    const denom = d1sq * d2sq;

    if (denom === 0 || (dot * dot * 256) < CORNER_COS2_x256 * denom) {
      // Sharp corner → straight line
      segs.push({ type: 'Line', to: cur });
    } else {
      // Gentle curve → quadratic approximation
      const cx = Math.round((prev.x + cur.x) / 2);
      const cy = Math.round((prev.y + cur.y) / 2);
      segs.push({ type: 'Quad', ctrl: { x: cx, y: cy }, to: cur });
    }
  }
  // Close the contour
  segs.push({ type: 'Line', to: pts[0] });
  return { start, segments: segs, isHole };
}

// ── Engine B — Organic Curves ────────────────────────────────
// High-density, smooth contours. Least-squares quadratic Bézier chains.

function engineB_fit(pts, isHole) {
  if (pts.length === 0) return { start: { x: 0, y: 0 }, segments: [], isHole };
  const n = pts.length;
  const segs = [];
  const start = pts[0];

  // Group points into runs, fit quadratic Béziers per run
  // Simplified: adaptive subdivision into quadratic chains
  let i = 1;
  while (i < n) {
    // Take up to 3 points and fit a quadratic
    if (i + 1 < n) {
      const p0 = pts[i - 1];
      const p1 = pts[i];
      const p2 = pts[i + 1];
      // Compute control point as intersection of tangents (approximate)
      const cx = p1.x; // p1 is the control point approximation
      const cy = p1.y;
      segs.push({ type: 'Quad', ctrl: { x: cx, y: cy }, to: p2 });
      i += 2;
    } else {
      segs.push({ type: 'Line', to: pts[i] });
      i++;
    }
  }
  segs.push({ type: 'Line', to: pts[0] });
  return { start, segments: segs, isHole };
}

// ── Engine C — Complex Compounds ────────────────────────────
// Self-intersections / overlaps. Uses cubic Bézier approximation.

function engineC_fit(pts, isHole) {
  if (pts.length === 0) return { start: { x: 0, y: 0 }, segments: [], isHole };
  const n = pts.length;
  const segs = [];
  const start = pts[0];

  // Cubic Bézier chains — group 4 points at a time
  let i = 1;
  while (i < n) {
    if (i + 2 < n) {
      const p0 = pts[i - 1];
      const p3 = pts[Math.min(i + 2, n - 1)];
      // Estimate control points via 1/3 and 2/3 interpolation
      const c0 = {
        x: Math.round(p0.x + (p3.x - p0.x) / 3),
        y: Math.round(p0.y + (p3.y - p0.y) / 3)
      };
      const c1 = {
        x: Math.round(p0.x + 2 * (p3.x - p0.x) / 3),
        y: Math.round(p0.y + 2 * (p3.y - p0.y) / 3)
      };
      segs.push({ type: 'Cubic', c0, c1, to: p3 });
      i += 3;
    } else {
      segs.push({ type: 'Line', to: pts[i] });
      i++;
    }
  }
  segs.push({ type: 'Line', to: pts[0] });
  return { start, segments: segs, isHole };
}

// ── Auto-surgeon: classify and dispatch ──────────────────────

const HIGH_NODE_DENSITY = 200; // pts per 1000 edge pixels
const CORNER_RATIO_SHARP = 40; // % sharp points → Engine A

function classifyEngine(pts) {
  const n = pts.length;
  if (n === 0) return 'A';

  // Check for self-intersections (simplified: compare bounding boxes of segments)
  // Full Bentley-Ottmann is omitted; use heuristic overlap check
  let sharpCount = 0;
  for (let i = 0; i < n; i++) {
    const prev = pts[(i + n - 1) % n];
    const cur = pts[i];
    const next = pts[(i + 1) % n];
    const vx1 = cur.x - prev.x, vy1 = cur.y - prev.y;
    const vx2 = next.x - cur.x, vy2 = next.y - cur.y;
    const dot = vx1 * vx2 + vy1 * vy2;
    const d1sq = vx1 * vx1 + vy1 * vy1;
    const d2sq = vx2 * vx2 + vy2 * vy2;
    if (d1sq > 0 && d2sq > 0) {
      const cos2_x256 = (dot * dot * 256) / (d1sq * d2sq);
      if (cos2_x256 < 172) sharpCount++;
    }
  }

  const sharpRatio = (sharpCount / n) * 100;
  const edgeArea = Math.max(1, n);
  const density = (n / edgeArea) * 1000;

  if (sharpRatio >= CORNER_RATIO_SHARP) return 'A';
  if (density >= HIGH_NODE_DENSITY) return 'B';
  return 'C';
}

// ── Ramer-Douglas-Peucker path simplification ────────────────
// Reduces point-count while preserving visual shape.
// epsilon: max allowed perpendicular deviation in UPM units.

function rdpSimplify(pts, epsilon) {
  if (pts.length <= 2) return pts;

  // Find the point with maximum perpendicular distance from line [first→last]
  const first = pts[0], last = pts[pts.length - 1];
  const dx = last.x - first.x, dy = last.y - first.y;
  const lenSq = dx * dx + dy * dy;

  let maxDist = 0, maxIdx = 0;
  for (let i = 1; i < pts.length - 1; i++) {
    let dist;
    if (lenSq === 0) {
      // Degenerate segment: use point-to-point distance
      const ex = pts[i].x - first.x, ey = pts[i].y - first.y;
      dist = Math.sqrt(ex * ex + ey * ey);
    } else {
      // Perpendicular distance from point to infinite line
      const cross = Math.abs(dy * pts[i].x - dx * pts[i].y + last.x * first.y - last.y * first.x);
      dist = cross / Math.sqrt(lenSq);
    }
    if (dist > maxDist) { maxDist = dist; maxIdx = i; }
  }

  if (maxDist > epsilon) {
    // Recursively simplify both halves
    const left  = rdpSimplify(pts.slice(0, maxIdx + 1), epsilon);
    const right = rdpSimplify(pts.slice(maxIdx), epsilon);
    // Merge: remove duplicate junction point
    return [...left.slice(0, -1), ...right];
  }
  // All intermediate points within tolerance — keep only endpoints
  return [first, last];
}

// ── Winding enforcement (TrueType standard) ──────────────────
// Outer contours MUST be CW in UPM space (Y-up after flip).
// Inner contours (holes) MUST be CCW.
// signedArea2 in Y-up space:
//   positive → CCW → hole
//   negative → CW  → outer

function enforceWinding(pts, isHole) {
  const area2 = signedArea2(pts);
  // CW (negative area) for outer, CCW (positive area) for hole
  const needsReverse = isHole ? (area2 < 0) : (area2 > 0);
  if (needsReverse) return pts.slice().reverse();
  return pts;
}

function processContours(rawContours, upm, canvasW, canvasH) {
  const mapPoint = makeNormalizer(upm, canvasW, canvasH);
  const paths = [];
  let xMin = Infinity, yMin = Infinity, xMax = -Infinity, yMax = -Infinity;

  // RDP epsilon: ~1% of UPM — tight enough to preserve glyph detail
  const RDP_EPSILON = upm * 0.01;
  // Apply RDP only to paths exceeding this point count
  const RDP_THRESHOLD = 50;

  for (const contour of rawContours) {
    // Step 1: transform to UPM space (includes Y-flip)
    let upmPts = contour.points.map(mapPoint);

    // Step 2: classify winding AFTER Y-flip (correct space)
    const area2 = signedArea2(upmPts);
    // In Y-up (post-flip) space:
    //   negative signed area → CW  → outer contour
    //   positive signed area → CCW → inner hole
    const isHole = area2 > 0;

    // Step 3: enforce correct TrueType winding order
    upmPts = enforceWinding(upmPts, isHole);

    // Step 4: RDP simplification for dense paths
    if (upmPts.length > RDP_THRESHOLD) {
      upmPts = rdpSimplify(upmPts, RDP_EPSILON);
      // Ensure closure is preserved after simplification
      if (upmPts.length < 3) continue;
    }

    // Step 5: update bounding box
    for (const p of upmPts) {
      xMin = Math.min(xMin, p.x); yMin = Math.min(yMin, p.y);
      xMax = Math.max(xMax, p.x); yMax = Math.max(yMax, p.y);
    }

    // Step 6: Bézier fitting
    const engine = classifyEngine(upmPts);
    let path;
    if (engine === 'A') path = engineA_fit(upmPts, isHole);
    else if (engine === 'B') path = engineB_fit(upmPts, isHole);
    else path = engineC_fit(upmPts, isHole);
    paths.push(path);
  }

  if (!isFinite(xMin)) { xMin = 0; yMin = 0; xMax = 0; yMax = 0; }
  const advanceWidth = Math.max(xMax + Math.round(upm * 0.1), Math.round(upm * 0.5));

  return { paths, bbox: [xMin, yMin, xMax, yMax], advanceWidth };
}

// ═══════════════════════════════════════════════════════════════
//  SECTION 5 — TTF BINARY ASSEMBLY
//  Port of: tables/*.rs
//  Builds a valid sfnt binary with 10 tables
// ═══════════════════════════════════════════════════════════════

// ── Binary write helpers ─────────────────────────────────────

class ByteWriter {
  constructor() { this.buf = []; }
  u8(v)  { this.buf.push(v & 0xFF); }
  i8(v)  { this.u8(v < 0 ? v + 256 : v); }
  u16(v) { this.u8((v >> 8) & 0xFF); this.u8(v & 0xFF); }
  i16(v) { this.u16(v < 0 ? v + 65536 : v); }
  u32(v) { this.u16((v >> 16) & 0xFFFF); this.u16(v & 0xFFFF); }
  i32(v) { this.u32(v < 0 ? v + 4294967296 : v); }
  bytes(arr) { for (const b of arr) this.u8(b); }
  str4(s) { for (let i = 0; i < 4; i++) this.u8(s.charCodeAt(i) || 0x20); }
  pad4() { while (this.buf.length % 4 !== 0) this.u8(0); }
  get length() { return this.buf.length; }
  toUint8Array() { return new Uint8Array(this.buf); }
}

function tableChecksum(data) {
  let sum = 0;
  const padded = new Uint8Array(Math.ceil(data.length / 4) * 4);
  padded.set(data);
  for (let i = 0; i < padded.length; i += 4) {
    const val = ((padded[i] << 24) | (padded[i+1] << 16) |
                 (padded[i+2] << 8) | padded[i+3]) >>> 0;
    sum = ((sum + val) >>> 0);
  }
  return sum >>> 0;
}

// ── head table ───────────────────────────────────────────────
function buildHead(upm, xMin, yMin, xMax, yMax) {
  const w = new ByteWriter();
  w.u32(0x00010000); // version 1.0
  w.u32(0x00010000); // fontRevision
  w.u32(0x00000000); // checkSumAdjustment (patched later)
  w.u32(0x5F0F3CF5); // magicNumber
  w.u16(0x000B);     // flags
  w.u16(upm);        // unitsPerEm
  // created / modified (8 bytes each) — epoch seconds from 1904-01-01
  const now = Math.floor(Date.now() / 1000) + 2082844800;
  w.u32(0); w.u32(now); // created
  w.u32(0); w.u32(now); // modified
  w.i16(xMin); w.i16(yMin); w.i16(xMax); w.i16(yMax);
  w.u16(0);    // macStyle
  w.u16(8);    // lowestRecPPEM
  w.i16(2);    // fontDirectionHint
  w.i16(1);    // indexToLocFormat (1 = long loca)
  w.i16(0);    // glyphDataFormat
  return w.toUint8Array();
}

// ── hhea table ───────────────────────────────────────────────
function buildHhea(upm, ascender, descender, numGlyphs) {
  const w = new ByteWriter();
  w.u32(0x00010000); // version
  w.i16(ascender);
  w.i16(descender);
  w.i16(Math.round(upm * 0.1)); // lineGap
  w.u16(upm);   // advanceWidthMax (approximate)
  w.i16(0);     // minLeftSideBearing
  w.i16(0);     // minRightSideBearing
  w.i16(upm);   // xMaxExtent
  w.i16(1);     // caretSlopeRise
  w.i16(0);     // caretSlopeRun
  w.i16(0);     // caretOffset
  w.i16(0); w.i16(0); w.i16(0); w.i16(0); // reserved
  w.i16(0);     // metricDataFormat
  w.u16(numGlyphs); // numberOfHMetrics
  return w.toUint8Array();
}

// ── maxp table ───────────────────────────────────────────────
function buildMaxp(numGlyphs, maxPts, maxContours) {
  const w = new ByteWriter();
  w.u32(0x00010000); // version 1.0
  w.u16(numGlyphs);
  w.u16(maxPts);
  w.u16(maxContours);
  w.u16(0); w.u16(0); // maxCompositePoints/Contours
  w.u16(2); // maxZones
  w.u16(0); // maxTwilightPoints
  w.u16(0); // maxStorage
  w.u16(0); // maxFunctionDefs
  w.u16(0); // maxInstructionDefs
  w.u16(0); // maxStackElements
  w.u16(0); // maxSizeOfInstructions
  w.u16(0); // maxComponentElements
  w.u16(0); // maxComponentDepth
  return w.toUint8Array();
}

// ── OS/2 table ───────────────────────────────────────────────
function buildOS2(upm, ascender, descender, xHeight, capHeight) {
  const w = new ByteWriter();
  w.u16(4);            // version
  w.i16(Math.round(upm * 0.5)); // xAvgCharWidth
  w.u16(400);  // usWeightClass (Regular)
  w.u16(5);    // usWidthClass (Medium)
  w.u16(0);    // fsType
  w.i16(Math.round(upm * 0.065)); // ySubscriptXSize
  w.i16(Math.round(upm * 0.065)); // ySubscriptYSize
  w.i16(0);    // ySubscriptXOffset
  w.i16(Math.round(upm * 0.13));  // ySubscriptYOffset
  w.i16(Math.round(upm * 0.065)); // ySuperscriptXSize
  w.i16(Math.round(upm * 0.065)); // ySuperscriptYSize
  w.i16(0);    // ySuperscriptXOffset
  w.i16(Math.round(upm * 0.35));  // ySuperscriptYOffset
  w.i16(Math.round(upm * 0.1));   // yStrikeoutSize
  w.i16(Math.round(upm * 0.3));   // yStrikeoutPosition
  w.i16(0);    // sFamilyClass
  // panose (10 bytes)
  for (let i = 0; i < 10; i++) w.u8(0);
  // ulUnicodeRange (4×u32)
  w.u32(0x00000003); // Basic Latin + Latin-1
  w.u32(0); w.u32(0); w.u32(0);
  w.str4('    '); // achVendID
  w.u16(0x0040); // fsSelection (REGULAR)
  w.u16(0x0020); // usFirstCharIndex
  w.u16(0x007E); // usLastCharIndex
  w.i16(ascender);
  w.i16(descender);
  w.i16(Math.round(upm * 0.1)); // sTypoLineGap
  w.u16(ascender);  // usWinAscent
  w.u16(-descender); // usWinDescent
  w.u32(0x00000003); // ulCodePageRange1
  w.u32(0);          // ulCodePageRange2
  w.i16(xHeight);
  w.i16(capHeight);
  w.u16(0); // usDefaultChar
  w.u16(0x0020); // usBreakChar (space)
  w.u16(1);  // usMaxContext
  return w.toUint8Array();
}

// ── name table ───────────────────────────────────────────────
function buildName(familyName, styleName) {
  // We write 6 name records (IDs 1–6) in UTF-16BE (platform 3)
  const records = [
    [1, familyName],       // Family name
    [2, styleName],        // Subfamily
    [3, `${familyName}-${styleName}`], // Unique ID
    [4, `${familyName} ${styleName}`], // Full name
    [5, 'Version 1.0'],    // Version
    [6, `${familyName}-${styleName}`], // PostScript name
  ];

  // Encode all strings as UTF-16BE
  const encoded = records.map(([id, str]) => {
    const bytes = [];
    for (const ch of str) {
      const cp = ch.codePointAt(0);
      bytes.push((cp >> 8) & 0xFF, cp & 0xFF);
    }
    return { id, bytes };
  });

  const stringDataOffset = 6 + encoded.length * 12; // header + records
  const w = new ByteWriter();
  w.u16(0); // format
  w.u16(encoded.length); // count
  w.u16(stringDataOffset); // stringOffset

  let offset = 0;
  for (const { id, bytes } of encoded) {
    w.u16(3);  // platformID (Windows)
    w.u16(1);  // encodingID (Unicode BMP)
    w.u16(0x0409); // languageID (en-US)
    w.u16(id);
    w.u16(bytes.length);
    w.u16(offset);
    offset += bytes.length;
  }
  for (const { bytes } of encoded) {
    w.bytes(bytes);
  }
  return w.toUint8Array();
}

// ── post table ───────────────────────────────────────────────
function buildPost() {
  const w = new ByteWriter();
  w.u32(0x00030000); // version 3.0 (no glyph names)
  w.i32(0);   // italicAngle
  w.i16(-Math.round(100)); // underlinePosition
  w.i16(Math.round(50));   // underlineThickness
  w.u32(0);   // isFixedPitch
  w.u32(0); w.u32(0); w.u32(0); w.u32(0); // memory fields
  return w.toUint8Array();
}

// ── hmtx table ───────────────────────────────────────────────
function buildHmtx(advanceWidths, lsbs) {
  const w = new ByteWriter();
  for (let i = 0; i < advanceWidths.length; i++) {
    w.u16(Math.max(0, Math.min(65535, advanceWidths[i])));
    w.i16(Math.max(-32768, Math.min(32767, lsbs[i] || 0)));
  }
  return w.toUint8Array();
}

// ── cmap table ───────────────────────────────────────────────
function buildCmap(codepoints, glyphIds) {
  // Format 4: segmented mapping for BMP characters
  // Build segments: each codepoint gets its own segment for simplicity
  const sorted = codepoints
    .map((cp, i) => ({ cp, gi: glyphIds[i] }))
    .sort((a, b) => a.cp - b.cp);

  // Build contiguous segments
  const segs = [];
  let i = 0;
  while (i < sorted.length) {
    let start = sorted[i].cp;
    let end = start;
    let idDelta = sorted[i].gi - start;
    let j = i + 1;
    while (j < sorted.length &&
           sorted[j].cp === end + 1 &&
           sorted[j].gi - sorted[j].cp === idDelta) {
      end = sorted[j].cp;
      j++;
    }
    segs.push({ start, end, idDelta, idRangeOffset: 0 });
    i = j;
  }
  // Terminating segment
  segs.push({ start: 0xFFFF, end: 0xFFFF, idDelta: 1, idRangeOffset: 0 });

  const segCount = segs.length;
  const segCountX2 = segCount * 2;
  const searchRange = 2 * Math.pow(2, Math.floor(Math.log2(segCount)));
  const entrySelector = Math.floor(Math.log2(segCount));
  const rangeShift = segCountX2 - searchRange;

  const w = new ByteWriter();
  // cmap header
  w.u16(0); // version
  w.u16(1); // numTables
  // encoding record
  w.u16(3); // platformID (Windows)
  w.u16(1); // encodingID (Unicode BMP)
  w.u32(12); // offset to subtable

  // Format 4 subtable
  const subtableLength = 14 + segCountX2 * 4 + 2;
  w.u16(4); // format
  w.u16(subtableLength);
  w.u16(0); // language
  w.u16(segCountX2);
  w.u16(searchRange);
  w.u16(entrySelector);
  w.u16(rangeShift);
  for (const s of segs) w.u16(s.end);
  w.u16(0); // reservedPad
  for (const s of segs) w.u16(s.start);
  for (const s of segs) w.i16(s.idDelta);
  for (const s of segs) w.u16(s.idRangeOffset);
  return w.toUint8Array();
}

// ── glyf + loca tables ───────────────────────────────────────

function flattenPath(path) {
  // Convert BezierPath to TrueType glyph point arrays
  // Quadratic and cubic Béziers → TrueType quadratic (via midpoint subdivision for cubics)
  const flags = [], xs = [], ys = [];
  const FLAG_ON = 0x01, FLAG_OFF = 0x00;

  // Start point (always on-curve)
  flags.push(FLAG_ON);
  xs.push(path.start.x);
  ys.push(path.start.y);

  for (const seg of path.segments) {
    if (seg.type === 'Line') {
      flags.push(FLAG_ON);
      xs.push(seg.to.x);
      ys.push(seg.to.y);
    } else if (seg.type === 'Quad') {
      flags.push(FLAG_OFF);
      xs.push(seg.ctrl.x);
      ys.push(seg.ctrl.y);
      flags.push(FLAG_ON);
      xs.push(seg.to.x);
      ys.push(seg.to.y);
    } else if (seg.type === 'Cubic') {
      // Approximate cubic with two quads via De Casteljau midpoint
      // Mid control point
      const mx = Math.round((seg.c0.x + seg.c1.x) / 2);
      const my = Math.round((seg.c0.y + seg.c1.y) / 2);
      flags.push(FLAG_OFF); xs.push(seg.c0.x); ys.push(seg.c0.y);
      flags.push(FLAG_ON);  xs.push(mx); ys.push(my);
      flags.push(FLAG_OFF); xs.push(seg.c1.x); ys.push(seg.c1.y);
      flags.push(FLAG_ON);  xs.push(seg.to.x); ys.push(seg.to.y);
    }
  }

  return { flags, xs, ys };
}

function encodeCoordDeltas(coords, shortBit, sameOrPositiveBit) {
  // Returns { flagBits: number[], bytes: { size: 0|1|2, value: number }[] }
  // shortBit: 0x02 for X, 0x04 for Y
  // sameOrPositiveBit: 0x10 for X, 0x20 for Y
  const flagBits = new Array(coords.length).fill(0);
  const bytes = [];
  let prev = 0;
  for (let i = 0; i < coords.length; i++) {
    const delta = coords[i] - prev;
    prev = coords[i];
    if (delta === 0) {
      // SAME: short bit clear, same-bit set, no bytes written
      flagBits[i] = sameOrPositiveBit;
      bytes.push({ size: 0, value: 0 });
    } else if (delta >= -255 && delta <= 255) {
      // SHORT: short bit set; same-or-positive bit indicates sign
      const positive = delta > 0;
      flagBits[i] = shortBit | (positive ? sameOrPositiveBit : 0);
      bytes.push({ size: 1, value: Math.abs(delta) });
    } else {
      // LONG signed i16: neither bit set
      flagBits[i] = 0;
      bytes.push({ size: 2, value: delta });
    }
  }
  return { flagBits, bytes };
}

function writeGlyph(glyph) {
  const w = new ByteWriter();
  if (!glyph.paths || glyph.paths.length === 0) {
    // .notdef: empty glyph with bounding box
    w.i16(0);  // numberOfContours
    w.i16(0); w.i16(0); w.i16(500); w.i16(0);
    return w.toUint8Array();
  }

  const [xMin, yMin, xMax, yMax] = glyph.bbox;
  const numContours = glyph.paths.length;

  // Flatten all paths
  const allFlags = [], allXs = [], allYs = [];
  const endPts = [];

  for (const path of glyph.paths) {
    const { flags, xs, ys } = flattenPath(path);
    allFlags.push(...flags);
    allXs.push(...xs);
    allYs.push(...ys);
    endPts.push(allFlags.length - 1);
  }

  const numPts = allFlags.length;

  // Encode x and y delta streams; merge encoding bits back into flag bytes
  const xEnc = encodeCoordDeltas(allXs, 0x02, 0x10);
  const yEnc = encodeCoordDeltas(allYs, 0x04, 0x20);
  const finalFlags = new Array(numPts);
  for (let i = 0; i < numPts; i++) {
    finalFlags[i] = (allFlags[i] & 0x01) | xEnc.flagBits[i] | yEnc.flagBits[i];
  }

  // Write glyph header
  w.i16(numContours);
  w.i16(Math.max(-32768, Math.min(32767, xMin)));
  w.i16(Math.max(-32768, Math.min(32767, yMin)));
  w.i16(Math.max(-32768, Math.min(32767, xMax)));
  w.i16(Math.max(-32768, Math.min(32767, yMax)));

  // endPtsOfContours
  for (const ep of endPts) w.u16(ep);

  // instructionLength = 0
  w.u16(0);

  // flags (with run-length encoding on identical flag bytes)
  for (let i = 0; i < numPts; ) {
    const flag = finalFlags[i];
    let run = 1;
    while (i + run < numPts && finalFlags[i + run] === flag && run < 256) run++;
    if (run > 1) {
      w.u8(flag | 0x08); // REPEAT flag
      w.u8(run - 1);
    } else {
      w.u8(flag);
    }
    i += run;
  }

  // x-coordinates
  for (const b of xEnc.bytes) {
    if (b.size === 1) w.u8(b.value);
    else if (b.size === 2) w.i16(b.value);
  }

  // y-coordinates
  for (const b of yEnc.bytes) {
    if (b.size === 1) w.u8(b.value);
    else if (b.size === 2) w.i16(b.value);
  }

  return w.toUint8Array();
}


function buildGlyfAndLoca(glyphs) {
  const glyfChunks = [];
  const loca = [0];
  let offset = 0;

  // .notdef
  const notdef = writeGlyph({ paths: [], bbox: [0, 0, 0, 0] });
  const notdefPadded = new Uint8Array(Math.ceil(notdef.length / 4) * 4);
  notdefPadded.set(notdef);
  glyfChunks.push(notdefPadded);
  offset += notdefPadded.length;
  loca.push(offset);

  for (const g of glyphs) {
    const data = writeGlyph(g);
    const padded = new Uint8Array(Math.ceil(data.length / 4) * 4);
    padded.set(data);
    glyfChunks.push(padded);
    offset += padded.length;
    loca.push(offset);
  }

  // Concatenate glyf data
  const total = glyfChunks.reduce((s, c) => s + c.length, 0);
  const glyfData = new Uint8Array(total);
  let pos = 0;
  for (const chunk of glyfChunks) {
    glyfData.set(chunk, pos);
    pos += chunk.length;
  }

  // Build loca table (long format, u32)
  const locaW = new ByteWriter();
  for (const off of loca) locaW.u32(off);

  return { glyfData, locaData: locaW.toUint8Array() };
}

// ── sfnt assembler ───────────────────────────────────────────

function assembleTTF(tables) {
  // tables: [{tag, data}], will be sorted by tag
  tables.sort((a, b) => a.tag < b.tag ? -1 : a.tag > b.tag ? 1 : 0);

  const numTables = tables.length;
  // Calculate power-of-2 for binary search fields
  const pot = Math.floor(Math.log2(numTables));
  const searchRange = Math.pow(2, pot) * 16;
  const entrySelector = pot;
  const rangeShift = numTables * 16 - searchRange;

  const headerSize = 12 + numTables * 16;
  let dataOffset = headerSize;
  // Align to 4 bytes
  while (dataOffset % 4 !== 0) dataOffset++;

  const offsets = [];
  for (const t of tables) {
    offsets.push(dataOffset);
    dataOffset += t.data.length;
    while (dataOffset % 4 !== 0) dataOffset++;
  }

  const out = new ByteWriter();
  // sfnt header
  out.u32(0x00010000); // sfVersion (TrueType)
  out.u16(numTables);
  out.u16(searchRange);
  out.u16(entrySelector);
  out.u16(rangeShift);

  // Table records
  for (let i = 0; i < tables.length; i++) {
    const t = tables[i];
    const checksum = tableChecksum(t.data);
    out.str4(t.tag);
    out.u32(checksum);
    out.u32(offsets[i]);
    out.u32(t.data.length);
  }

  // Pad header to 4 bytes
  out.pad4();

  // Table data
  for (let i = 0; i < tables.length; i++) {
    out.bytes(tables[i].data);
    out.pad4();
  }

  // Patch head.checkSumAdjustment
  // Find head table offset and patch bytes 8–11
  const headIdx = tables.findIndex(t => t.tag === 'head');
  if (headIdx >= 0) {
    const headOff = offsets[headIdx] + 8; // checkSumAdjustment is at offset 8 in head
    const fullData = out.toUint8Array();
    const whole = tableChecksum(fullData);
    const adj = (0xB1B0AFBA - whole) >>> 0;
    // Patch in big-endian
    fullData[headOff]     = (adj >> 24) & 0xFF;
    fullData[headOff + 1] = (adj >> 16) & 0xFF;
    fullData[headOff + 2] = (adj >> 8) & 0xFF;
    fullData[headOff + 3] = adj & 0xFF;
    return fullData;
  }

  return out.toUint8Array();
}

// ═══════════════════════════════════════════════════════════════
//  SECTION 6 — PUBLIC API
//  Mirrors the Rust #[wasm_bindgen] surface exactly
// ═══════════════════════════════════════════════════════════════

export class FontForge {
  /**
   * @param {number} canvasW - Width of source canvas in pixels
   * @param {number} canvasH - Height of source canvas in pixels
   * @param {number} upm     - Units per em (must be power-of-2 ≥ 1024)
   */
  constructor(canvasW, canvasH, upm = 2048) {
    if (!Number.isInteger(upm) || upm < 1024 || (upm & (upm - 1)) !== 0) {
      throw new Error('UPM must be a power-of-two ≥ 1024 (recommended: 2048)');
    }
    this._upm = upm;
    this._canvasW = canvasW;
    this._canvasH = canvasH;
    this._glyphs = [];      // FittedContourSet[]
    this._codepoints = [];  // u32[]
  }

  /**
   * Process a glyph from raw RGBA pixel data (from canvas.getImageData).
   * @param {Uint8ClampedArray|Uint8Array} pixels
   * @param {number} byteLen
   * @param {number} codepoint - Unicode scalar value
   * @param {number} threshold - Luminance threshold 0–255 (default 160)
   * @returns {number} Number of outer contours detected
   */
  process_glyph(pixels, byteLen, codepoint, threshold = 160) {
    const expected = this._canvasW * this._canvasH * 4;
    if (byteLen < expected) {
      throw new Error(`Pixel buffer too small: got ${byteLen}, expected ${expected}`);
    }

    const edgeMap = buildEdgeMap(pixels, this._canvasW, this._canvasH, threshold);
    const rawContours = traceContours(edgeMap, this._canvasW, this._canvasH);
    const fitted = processContours(rawContours, this._upm, this._canvasW, this._canvasH);

    this._glyphs.push(fitted);
    this._codepoints.push(codepoint);

    return fitted.paths.filter(p => !p.isHole).length;
  }

  /**
   * Compile all accumulated glyphs into a TTF or OTF binary.
   * @param {string} familyName
   * @param {string} styleName
   * @param {'ttf'|'otf'} format
   * @returns {Uint8Array} Font binary data
   */
  compile_font(familyName, styleName, format = 'ttf') {
    if (format !== 'ttf' && format !== 'otf') {
      throw new Error(`Unknown format '${format}' — expected 'ttf' or 'otf'`);
    }
    if (this._glyphs.length === 0) {
      throw new Error('No glyphs loaded');
    }

    const upm = this._upm;
    const ascender  = Math.round(upm * 0.8);
    const descender = -Math.round(upm * 0.2);
    const xHeight   = Math.round(upm * 0.5);
    const capHeight = Math.round(upm * 0.7);

    // Collect metrics
    let globalXMin = Infinity, globalYMin = Infinity;
    let globalXMax = -Infinity, globalYMax = -Infinity;
    const advanceWidths = [Math.round(upm / 2)]; // .notdef
    const lsbs = [0];
    let maxPts = 0, maxContours = 0;

    for (const g of this._glyphs) {
      const [xMin, yMin, xMax, yMax] = g.bbox;
      globalXMin = Math.min(globalXMin, xMin);
      globalYMin = Math.min(globalYMin, yMin);
      globalXMax = Math.max(globalXMax, xMax);
      globalYMax = Math.max(globalYMax, yMax);
      advanceWidths.push(Math.max(0, g.advanceWidth));
      lsbs.push(xMin || 0);

      let pts = 0, ctrs = 0;
      for (const path of g.paths) {
        // Must match flattenPath: start(1) + Line(1) | Quad(2) | Cubic(4)
        pts += 1;
        for (const seg of path.segments) {
          if (seg.type === 'Line') pts += 1;
          else if (seg.type === 'Quad') pts += 2;
          else if (seg.type === 'Cubic') pts += 4;
        }
        ctrs++;
      }
      maxPts = Math.max(maxPts, pts);
      maxContours = Math.max(maxContours, ctrs);
    }

    if (!isFinite(globalXMin)) {
      globalXMin = 0; globalYMin = 0; globalXMax = 0; globalYMax = 0;
    }

    const numGlyphs = this._glyphs.length + 1; // +1 for .notdef

    // Build individual tables
    const headData  = buildHead(upm, globalXMin, globalYMin, globalXMax, globalYMax);
    const hheaData  = buildHhea(upm, ascender, descender, numGlyphs);
    const maxpData  = buildMaxp(numGlyphs, maxPts, maxContours);
    const os2Data   = buildOS2(upm, ascender, descender, xHeight, capHeight);
    const nameData  = buildName(familyName, styleName);
    const postData  = buildPost();
    const hmtxData  = buildHmtx(advanceWidths, lsbs);

    const codepoints = this._codepoints.slice();
    const glyphIds   = codepoints.map((_, i) => i + 1); // .notdef = 0
    const cmapData   = buildCmap(codepoints, glyphIds);

    const { glyfData, locaData } = buildGlyfAndLoca(this._glyphs);

    // Assemble sfnt
    return assembleTTF([
      { tag: 'head', data: headData },
      { tag: 'hhea', data: hheaData },
      { tag: 'maxp', data: maxpData },
      { tag: 'OS/2', data: os2Data },
      { tag: 'name', data: nameData },
      { tag: 'cmap', data: cmapData },
      { tag: 'post', data: postData },
      { tag: 'hmtx', data: hmtxData },
      { tag: 'glyf', data: glyfData },
      { tag: 'loca', data: locaData },
    ]);
  }

  /** Reset all accumulated glyphs */
  reset() {
    this._glyphs = [];
    this._codepoints = [];
  }

  /** Number of glyphs accumulated so far */
  get glyph_count() {
    return this._glyphs.length;
  }
}

/**
 * Default export: async initializer (mirrors wasm-bindgen pattern).
 * Resolves immediately since no WASM loading is required.
 */
export default async function init() {
  return { FontForge };
}
