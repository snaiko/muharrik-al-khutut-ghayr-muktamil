/**
 * Contour direction correction — the browser equivalent of FontForge's
 * `correctdir` (which the reference Python pipelines get for free via
 * `importOutlines(..., ("removeoverlap", "correctdir"))`).
 *
 * TrueType/CFF fill rules require outer contours and holes to wind in opposite
 * directions. If they don't, closed letters (`O`, `B`, `8`, `a`) render as solid
 * blobs. We determine nesting depth by point-in-polygon tests and force:
 *   even depth (outer)  → clockwise
 *   odd depth  (hole)   → counter-clockwise
 *
 * Note: this corrects direction and drops degenerate contours. It does NOT
 * perform a true boolean union of self-overlapping outlines — that needs a path
 * ops library (skia-pathops / Clipper) and is not available client-side. In
 * practice traced glyph outlines from a single ink blob rarely self-overlap.
 */
import opentype from 'opentype.js';
import { signedArea, splitContours } from './pathGeometry';

type Cmd = any;

/** Sample a contour into a polygon (on-curve points + control points). */
function contourPolygon(cmds: Cmd[]): Array<{ x: number; y: number }> {
  const pts: Array<{ x: number; y: number }> = [];
  for (const cmd of cmds) {
    if (cmd.type === 'Z') continue;
    if (typeof cmd.x1 === 'number' && typeof cmd.y1 === 'number') pts.push({ x: cmd.x1, y: cmd.y1 });
    if (typeof cmd.x2 === 'number' && typeof cmd.y2 === 'number') pts.push({ x: cmd.x2, y: cmd.y2 });
    if (typeof cmd.x === 'number' && typeof cmd.y === 'number') pts.push({ x: cmd.x, y: cmd.y });
  }
  return pts;
}

function pointInPolygon(pt: { x: number; y: number }, poly: Array<{ x: number; y: number }>): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    if (a.y > pt.y !== b.y > pt.y && pt.x < ((b.x - a.x) * (pt.y - a.y)) / (b.y - a.y) + a.x) {
      inside = !inside;
    }
  }
  return inside;
}

/** Reverse a contour's command run, preserving curve control-point order. */
function reverseContour(cmds: Cmd[]): Cmd[] {
  const pointsOnly = cmds.filter(c => c.type !== 'Z');
  if (pointsOnly.length === 0) return cmds;

  // Collect the on-curve chain with the curve that leads INTO each point.
  const start = { x: pointsOnly[0].x, y: pointsOnly[0].y };
  const segs: Array<{ to: { x: number; y: number }; cmd: Cmd }> = [];
  for (let i = 1; i < pointsOnly.length; i++) {
    segs.push({ to: { x: pointsOnly[i].x, y: pointsOnly[i].y }, cmd: pointsOnly[i] });
  }

  const out: Cmd[] = [];
  const last = segs.length > 0 ? segs[segs.length - 1].to : start;
  out.push({ type: 'M', x: last.x, y: last.y });

  for (let i = segs.length - 1; i >= 0; i--) {
    const seg = segs[i];
    const target = i === 0 ? start : segs[i - 1].to;
    const c = seg.cmd;
    if (c.type === 'C') {
      out.push({ type: 'C', x1: c.x2, y1: c.y2, x2: c.x1, y2: c.y1, x: target.x, y: target.y });
    } else if (c.type === 'Q') {
      out.push({ type: 'Q', x1: c.x1, y1: c.y1, x: target.x, y: target.y });
    } else {
      out.push({ type: 'L', x: target.x, y: target.y });
    }
  }

  out.push({ type: 'Z' });
  return out;
}

/** Minimum absolute area for a contour to be kept (font units squared). */
const MIN_AREA = 4;

export function correctContourDirections(path: opentype.Path): opentype.Path {
  const contours = splitContours(path);
  if (contours.length === 0) return path;

  const polys = contours.map(contourPolygon);
  const areas = polys.map(signedArea);

  const out = new opentype.Path();

  for (let i = 0; i < contours.length; i++) {
    if (polys[i].length < 3) continue;
    if (Math.abs(areas[i]) < MIN_AREA) continue; // degenerate sliver

    // Nesting depth: how many other contours contain this one's first point.
    let depth = 0;
    for (let j = 0; j < contours.length; j++) {
      if (i === j || polys[j].length < 3) continue;
      if (Math.abs(areas[j]) <= Math.abs(areas[i])) continue;
      if (pointInPolygon(polys[i][0], polys[j])) depth++;
    }

    const wantClockwise = depth % 2 === 0;
    const isClockwise = areas[i] > 0;
    const cmds = wantClockwise === isClockwise ? contours[i] : reverseContour(contours[i]);

    for (const c of cmds) (out.commands as Cmd[]).push(c);
    if (cmds[cmds.length - 1]?.type !== 'Z') (out.commands as Cmd[]).push({ type: 'Z' });
  }

  return (out.commands as Cmd[]).length > 0 ? out : path;
}
