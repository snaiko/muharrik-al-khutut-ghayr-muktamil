/**
 * Curve cleanup: re-fits any traced outline as a small number of smooth
 * cubic Béziers, while keeping genuine sharp corners sharp.
 *
 *   1. flatten + resample each contour uniformly
 *   2. detect corners (turn angle over an arc-length window, non-max suppressed)
 *   3. split at corners; straight runs become lines, the rest Schneider cubics
 *   4. split cubics at x/y extrema (designer convention)
 */
import opentype from 'opentype.js';
import { splitContours } from '../normalization/pathGeometry';
import { flattenContour } from '../normalization/unionOverlap';
import { Cubic, Pt, fitCubics, normalize, splitAtExtrema } from './fitBezier';

export interface CurveFitOptions {
  /** Turn angle (degrees) above which a point is a hard corner. */
  cornerAngle?: number;
  /** Max deviation in font units. */
  tolerance?: number;
}

const STEP = 4;

function resample(pts: Pt[], step: number): Pt[] {
  const ring = [...pts, pts[0]];
  const out: Pt[] = [pts[0]];
  let carry = 0;
  for (let i = 1; i < ring.length; i++) {
    const a = ring[i - 1], b = ring[i];
    const segLen = Math.hypot(b.x - a.x, b.y - a.y);
    let pos = step - carry;
    while (pos < segLen) {
      const t = pos / segLen;
      out.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
      pos += step;
    }
    carry = segLen - (pos - step);
  }
  const last = out[out.length - 1];
  if (Math.hypot(last.x - pts[0].x, last.y - pts[0].y) < step * 0.5) out.pop();
  return out;
}

function findCorners(p: Pt[], cornerDeg: number): number[] {
  const n = p.length;
  const k = Math.max(2, Math.round(12 / STEP));
  const turn = new Array(n).fill(0);
  for (let i = 0; i < n; i++) {
    const a = p[(i - k + n) % n], c = p[i], b = p[(i + k) % n];
    const v1 = normalize({ x: c.x - a.x, y: c.y - a.y });
    const v2 = normalize({ x: b.x - c.x, y: b.y - c.y });
    const cos = Math.max(-1, Math.min(1, v1.x * v2.x + v1.y * v2.y));
    turn[i] = (Math.acos(cos) * 180) / Math.PI;
  }
  const corners: number[] = [];
  for (let i = 0; i < n; i++) {
    if (turn[i] < cornerDeg) continue;
    let isMax = true;
    for (let j = -k; j <= k && isMax; j++) {
      if (j === 0) continue;
      const t = turn[(i + j + n) % n];
      if (t > turn[i] || (t === turn[i] && j < 0)) isMax = false;
    }
    if (isMax) corners.push(i);
  }
  return corners;
}

function isStraight(seg: Pt[], tol: number): boolean {
  const a = seg[0], b = seg[seg.length - 1];
  const dx = b.x - a.x, dy = b.y - a.y;
  const L = Math.hypot(dx, dy);
  if (L < 1e-6) return false;
  for (let i = 1; i < seg.length - 1; i++) {
    const d = Math.abs((seg[i].x - a.x) * dy - (seg[i].y - a.y) * dx) / L;
    if (d > tol) return false;
  }
  return true;
}

type Piece = { kind: 'L'; to: Pt } | { kind: 'C'; c: Cubic };

function fitContour(cmds: any[], opts: Required<CurveFitOptions>): Piece[] | null {
  const raw = flattenContour(cmds);
  if (raw.length < 4) return null;
  const p = resample(raw, STEP);
  const n = p.length;
  if (n < 8) return null;

  let corners = findCorners(p, opts.cornerAngle);
  const smoothStart = corners.length === 0;
  if (smoothStart) corners = [0];

  const pieces: Piece[] = [];
  for (let ci = 0; ci < corners.length; ci++) {
    const s = corners[ci];
    const e = corners[(ci + 1) % corners.length];
    const seg: Pt[] = [];
    let i = s;
    do { seg.push(p[i]); i = (i + 1) % n; } while (i !== e);
    seg.push(p[e]);
    if (seg.length < 2) continue;

    if (isStraight(seg, opts.tolerance)) {
      pieces.push({ kind: 'L', to: seg[seg.length - 1] });
      continue;
    }
    let t1: Pt, t2: Pt;
    if (smoothStart) {
      t1 = normalize({ x: p[1].x - p[n - 1].x, y: p[1].y - p[n - 1].y });
      t2 = { x: -t1.x, y: -t1.y };
    } else {
      const m = Math.min(3, seg.length - 1);
      t1 = normalize({ x: seg[m].x - seg[0].x, y: seg[m].y - seg[0].y });
      const L = seg.length - 1;
      t2 = normalize({ x: seg[L - m].x - seg[L].x, y: seg[L - m].y - seg[L].y });
    }
    for (const c of fitCubics(seg, t1, t2, opts.tolerance)) {
      for (const part of splitAtExtrema(c)) pieces.push({ kind: 'C', c: part });
    }
  }
  const start = p[corners[0]];
  // sanity
  for (const pc of pieces) {
    const pts = pc.kind === 'L' ? [pc.to] : pc.c;
    for (const q of pts) if (!Number.isFinite(q.x) || !Number.isFinite(q.y)) return null;
  }
  (pieces as any).start = start;
  return pieces;
}

export function countPoints(path: opentype.Path): number {
  return (path.commands as any[]).filter(c => c.type !== 'Z').length;
}

export function fitPath(path: opentype.Path, options: CurveFitOptions = {}): opentype.Path {
  const opts: Required<CurveFitOptions> = {
    cornerAngle: options.cornerAngle ?? 60,
    tolerance: options.tolerance ?? 1.5,
  };
  const out = new opentype.Path();
  for (const cmds of splitContours(path)) {
    let pieces: Piece[] | null = null;
    try { pieces = fitContour(cmds, opts); } catch { pieces = null; }
    if (!pieces || pieces.length === 0) {
      for (const c of cmds) out.commands.push({ ...c });
      if (cmds.length && cmds[cmds.length - 1].type !== 'Z') out.close();
      continue;
    }
    const start: Pt = (pieces as any).start;
    out.moveTo(start.x, start.y);
    pieces.forEach((pc, idx) => {
      const isLast = idx === pieces!.length - 1;
      if (pc.kind === 'L') {
        if (!isLast) out.lineTo(pc.to.x, pc.to.y);
      } else {
        out.curveTo(pc.c[1].x, pc.c[1].y, pc.c[2].x, pc.c[2].y, pc.c[3].x, pc.c[3].y);
      }
    });
    out.close();
  }
  // Round to integer font units — TrueType/CFF store integers anyway.
  for (const c of out.commands as any[]) {
    for (const k of ['x', 'y', 'x1', 'y1', 'x2', 'y2']) if (typeof c[k] === 'number') c[k] = Math.round(c[k]);
  }
  return out;
}
