/**
 * Low-level geometry helpers over `opentype.Path` command arrays.
 * Kept separate so the normalization stage never depends on which tracing
 * engine produced the path.
 */
import opentype from 'opentype.js';

export interface Box {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

type Cmd = any;

/** Every (x, y) pair present in a command, including control points. */
function cmdPoints(cmd: Cmd): Array<{ x: number; y: number }> {
  const pts: Array<{ x: number; y: number }> = [];
  if (typeof cmd.x1 === 'number' && typeof cmd.y1 === 'number') pts.push({ x: cmd.x1, y: cmd.y1 });
  if (typeof cmd.x2 === 'number' && typeof cmd.y2 === 'number') pts.push({ x: cmd.x2, y: cmd.y2 });
  if (typeof cmd.x === 'number' && typeof cmd.y === 'number') pts.push({ x: cmd.x, y: cmd.y });
  return pts;
}

/**
 * Bounding box over on-curve AND control points.
 *
 * We deliberately include control points rather than using
 * `path.getBoundingBox()`: an unstable Bézier fit can push a control point far
 * outside the visual outline, and if we ignored it the glyph could still spill
 * out of the em square after scaling. Including them keeps the result safe.
 */
export function pathBoundingBox(path: opentype.Path): Box | null {
  let x1 = Infinity;
  let y1 = Infinity;
  let x2 = -Infinity;
  let y2 = -Infinity;

  for (const cmd of (path.commands as Cmd[]) || []) {
    for (const p of cmdPoints(cmd)) {
      if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
      if (p.x < x1) x1 = p.x;
      if (p.y < y1) y1 = p.y;
      if (p.x > x2) x2 = p.x;
      if (p.y > y2) y2 = p.y;
    }
  }

  if (!Number.isFinite(x1) || !Number.isFinite(y1)) return null;
  return { x1, y1, x2, y2 };
}

/**
 * Horizontal extent of the part of the path at or above `minY`.
 *
 * Used for descenders: the advance width must be derived from the glyph *body*,
 * otherwise a long tail on `g` or `y` inflates the advance and leaves a visible
 * hole before the next character.
 */
export function bodyHorizontalExtent(
  path: opentype.Path,
  minY: number,
): { x1: number; x2: number } | null {
  let x1 = Infinity;
  let x2 = -Infinity;

  for (const cmd of (path.commands as Cmd[]) || []) {
    for (const p of cmdPoints(cmd)) {
      if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
      if (p.y < minY) continue;
      if (p.x < x1) x1 = p.x;
      if (p.x > x2) x2 = p.x;
    }
  }

  if (!Number.isFinite(x1)) return null;
  return { x1, x2 };
}

/** Apply `scale` then `translate` to every point of a path, returning a new path. */
export function transformPath(
  path: opentype.Path,
  scale: number,
  dx: number,
  dy: number,
): opentype.Path {
  const out = new opentype.Path();
  const map = (v: number, offset: number) => Math.round((v * scale + offset) * 100) / 100;

  for (const cmd of (path.commands as Cmd[]) || []) {
    const c: Cmd = { type: cmd.type };
    if (typeof cmd.x1 === 'number') c.x1 = map(cmd.x1, dx);
    if (typeof cmd.y1 === 'number') c.y1 = map(cmd.y1, dy);
    if (typeof cmd.x2 === 'number') c.x2 = map(cmd.x2, dx);
    if (typeof cmd.y2 === 'number') c.y2 = map(cmd.y2, dy);
    if (typeof cmd.x === 'number') c.x = map(cmd.x, dx);
    if (typeof cmd.y === 'number') c.y = map(cmd.y, dy);
    (out.commands as Cmd[]).push(c);
  }

  return out;
}

/** Signed area of a closed polygon (positive = clockwise in font coords). */
export function signedArea(points: Array<{ x: number; y: number }>): number {
  let a = 0;
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    const q = points[(i + 1) % points.length];
    a += p.x * q.y - q.x * p.y;
  }
  return a / 2;
}

/** Split a path into per-contour command runs (each starting at a moveTo). */
export function splitContours(path: opentype.Path): Cmd[][] {
  const contours: Cmd[][] = [];
  let current: Cmd[] = [];
  for (const cmd of (path.commands as Cmd[]) || []) {
    if (cmd.type === 'M') {
      if (current.length > 0) contours.push(current);
      current = [cmd];
    } else {
      current.push(cmd);
    }
  }
  if (current.length > 0) contours.push(current);
  return contours;
}

export function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}
