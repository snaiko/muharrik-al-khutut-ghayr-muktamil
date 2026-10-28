/**
 * Real "Remove Overlap" for glyph outlines — the piece FontForge gives the
 * reference pipelines for free via `importOutlines(..., ("removeoverlap", ...))`.
 *
 * Direction correction alone (see `removeOverlap.ts`) cannot fix a glyph whose
 * ink self-intersects: two overlapping strokes wound the same way cancel each
 * other under the non-zero fill rule and leave a hole where ink should be
 * (typical for `t`, crossed strokes, or joined Arabic letters with kashida
 * bars).
 *
 * Strategy:
 *   1. Flatten every contour into a polygon (curves are sampled adaptively).
 *   2. Cheap detection: only if two segments actually cross do we rebuild.
 *   3. Boolean union via `polygon-clipping` (outer rings unioned, holes
 *      subtracted), then re-emit as polygonal contours with correct winding.
 *
 * Curves are preserved whenever no overlap exists, so clean traces keep their
 * Bézier quality; only genuinely self-overlapping glyphs are polygonised.
 */
import opentype from 'opentype.js';
import polygonClipping from 'polygon-clipping';
import { signedArea, splitContours } from './pathGeometry';

type Cmd = any;
type Pt = { x: number; y: number };

/** Curve sampling density (segments per curve). */
const CURVE_STEPS = 12;

function cubic(p0: Pt, p1: Pt, p2: Pt, p3: Pt, t: number): Pt {
  const mt = 1 - t;
  const a = mt * mt * mt, b = 3 * mt * mt * t, c = 3 * mt * t * t, d = t * t * t;
  return {
    x: a * p0.x + b * p1.x + c * p2.x + d * p3.x,
    y: a * p0.y + b * p1.y + c * p2.y + d * p3.y,
  };
}

function quad(p0: Pt, p1: Pt, p2: Pt, t: number): Pt {
  const mt = 1 - t;
  return {
    x: mt * mt * p0.x + 2 * mt * t * p1.x + t * t * p2.x,
    y: mt * mt * p0.y + 2 * mt * t * p1.y + t * t * p2.y,
  };
}

/** Flatten one contour's commands into a closed polygon. */
export function flattenContour(cmds: Cmd[]): Pt[] {
  const pts: Pt[] = [];
  let cur: Pt | null = null;
  for (const c of cmds) {
    if (c.type === 'M') {
      cur = { x: c.x, y: c.y };
      pts.push(cur);
    } else if (c.type === 'L') {
      cur = { x: c.x, y: c.y };
      pts.push(cur);
    } else if (c.type === 'C' && cur) {
      const p0 = cur;
      const p1 = { x: c.x1, y: c.y1 };
      const p2 = { x: c.x2, y: c.y2 };
      const p3 = { x: c.x, y: c.y };
      for (let i = 1; i <= CURVE_STEPS; i++) pts.push(cubic(p0, p1, p2, p3, i / CURVE_STEPS));
      cur = p3;
    } else if (c.type === 'Q' && cur) {
      const p0 = cur;
      const p1 = { x: c.x1, y: c.y1 };
      const p2 = { x: c.x, y: c.y };
      for (let i = 1; i <= CURVE_STEPS; i++) pts.push(quad(p0, p1, p2, i / CURVE_STEPS));
      cur = p2;
    }
  }
  return pts;
}

function segmentsCross(a: Pt, b: Pt, c: Pt, d: Pt): boolean {
  // Bounding-box reject first (cheap).
  if (Math.max(a.x, b.x) < Math.min(c.x, d.x) || Math.max(c.x, d.x) < Math.min(a.x, b.x)) return false;
  if (Math.max(a.y, b.y) < Math.min(c.y, d.y) || Math.max(c.y, d.y) < Math.min(a.y, b.y)) return false;

  const cross = (p: Pt, q: Pt, r: Pt) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  const d1 = cross(a, b, c);
  const d2 = cross(a, b, d);
  const d3 = cross(c, d, a);
  const d4 = cross(c, d, b);
  // Proper crossing only (touching endpoints are legal in font outlines).
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}

/** Cheap test: does the outline actually self-overlap? */
function hasOverlap(rings: Pt[][]): boolean {
  const segs: Array<{ a: Pt; b: Pt; ring: number; idx: number }> = [];
  for (let r = 0; r < rings.length; r++) {
    const ring = rings[r];
    for (let i = 0; i < ring.length; i++) {
      segs.push({ a: ring[i], b: ring[(i + 1) % ring.length], ring: r, idx: i });
    }
  }
  // Guard against pathological point counts (keeps the main thread responsive).
  if (segs.length > 4000) return false;

  for (let i = 0; i < segs.length; i++) {
    for (let j = i + 1; j < segs.length; j++) {
      const s = segs[i], t = segs[j];
      if (s.ring === t.ring) {
        const n = rings[s.ring].length;
        const adjacent = t.idx === (s.idx + 1) % n || s.idx === (t.idx + 1) % n;
        if (adjacent) continue;
      }
      if (segmentsCross(s.a, s.b, t.a, t.b)) return true;
    }
  }
  return false;
}

function pointInPolygon(pt: Pt, poly: Pt[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if (a.y > pt.y !== b.y > pt.y && pt.x < ((b.x - a.x) * (pt.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

function emitRing(path: opentype.Path, ring: number[][], wantClockwise: boolean) {
  const pts: Pt[] = ring.map(([x, y]) => ({ x, y }));
  // polygon-clipping repeats the first point at the end; drop it.
  if (pts.length > 1) {
    const f = pts[0], l = pts[pts.length - 1];
    if (f.x === l.x && f.y === l.y) pts.pop();
  }
  if (pts.length < 3) return;
  const isClockwise = signedArea(pts) > 0;
  const seq = isClockwise === wantClockwise ? pts : [...pts].reverse();
  path.moveTo(seq[0].x, seq[0].y);
  for (let i = 1; i < seq.length; i++) path.lineTo(seq[i].x, seq[i].y);
  path.close();
}

/**
 * Union self-overlapping ink into a single clean outline.
 * Returns the ORIGINAL path (curves intact) when nothing overlaps.
 */
export function unionOverlaps(path: opentype.Path): opentype.Path {
  const contours = splitContours(path);
  if (contours.length === 0) return path;

  const rings = contours.map(flattenContour).filter(r => r.length >= 3);
  if (rings.length === 0) return path;
  if (!hasOverlap(rings)) return path;

  // Classify: nesting depth decides outer ring vs. hole.
  const areas = rings.map(signedArea);
  const outers: Pt[][] = [];
  const holes: Pt[][] = [];
  for (let i = 0; i < rings.length; i++) {
    let depth = 0;
    for (let j = 0; j < rings.length; j++) {
      if (i === j) continue;
      if (Math.abs(areas[j]) <= Math.abs(areas[i])) continue;
      if (pointInPolygon(rings[i][0], rings[j])) depth++;
    }
    (depth % 2 === 0 ? outers : holes).push(rings[i]);
  }
  if (outers.length === 0) return path;

  const toGeom = (r: Pt[]): any => [r.map(p => [p.x, p.y])];

  try {
    let result: any = polygonClipping.union(toGeom(outers[0]), ...outers.slice(1).map(toGeom));
    if (holes.length > 0) {
      result = polygonClipping.difference(result, ...holes.map(toGeom));
    }
    if (!result || result.length === 0) return path;

    const out = new opentype.Path();
    for (const poly of result) {
      for (let r = 0; r < poly.length; r++) {
        // First ring of a polygon is its outer boundary (clockwise in font units),
        // every following ring is a hole (counter-clockwise).
        emitRing(out, poly[r], r === 0);
      }
    }
    return (out.commands as Cmd[]).length > 0 ? out : path;
  } catch (err) {
    console.warn('unionOverlaps failed, keeping original outline', err);
    return path;
  }
}
