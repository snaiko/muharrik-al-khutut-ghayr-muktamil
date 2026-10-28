import opentype from 'opentype.js';
import { traceImageWithPotrace, potracePathsToOpentype } from './potraceTracer';
import { FontSettings } from './fontGenerator';

/**
 * Editable node model for the Post-Trace Node Editor.
 *
 * All coordinates are in **font-space** (opentype units, Y-up).
 * Glyph box conventionally: x in [0..700], y in [-200..800].
 */
export type NodeType = 'corner' | 'smooth';

export interface EditNode {
  x: number;
  y: number;
  type: NodeType;
  /** Incoming Bézier control handle (from previous node). */
  cpIn?: { x: number; y: number };
  /** Outgoing Bézier control handle (to next node). */
  cpOut?: { x: number; y: number };
}

export interface EditContour {
  nodes: EditNode[];
  closed: boolean;
}

export type EditPath = EditContour[];

// ─────────────────────────────────────────────────────────────
// opentype.Path  ⇄  EditPath conversion
// ─────────────────────────────────────────────────────────────

/**
 * Convert an opentype.Path (drawing commands) into the editable node model.
 * Quadratic curves are promoted to cubic for uniform handling.
 */
export function opentypePathToEditPath(path: any): EditPath {
  const contours: EditPath = [];
  let current: EditContour | null = null;
  let startNode: EditNode | null = null;
  let lastNode: EditNode | null = null;

  const commit = () => {
    if (current && current.nodes.length > 0) contours.push(current);
    current = null;
    startNode = null;
    lastNode = null;
  };

  for (const cmd of (path.commands || [])) {
    switch (cmd.type) {
      case 'M': {
        commit();
        current = { nodes: [], closed: false };
        const n: EditNode = { x: cmd.x, y: cmd.y, type: 'corner' };
        current.nodes.push(n);
        startNode = n;
        lastNode = n;
        break;
      }
      case 'L': {
        if (!current || !lastNode) break;
        const n: EditNode = { x: cmd.x, y: cmd.y, type: 'corner' };
        current.nodes.push(n);
        lastNode = n;
        break;
      }
      case 'C': {
        if (!current || !lastNode) break;
        lastNode.cpOut = { x: cmd.x1, y: cmd.y1 };
        const n: EditNode = {
          x: cmd.x, y: cmd.y,
          type: 'smooth',
          cpIn: { x: cmd.x2, y: cmd.y2 },
        };
        current.nodes.push(n);
        lastNode = n;
        break;
      }
      case 'Q': {
        if (!current || !lastNode) break;
        // Elevate quadratic (P0, Q, P1) → cubic (P0, C1, C2, P1)
        const c1x = lastNode.x + (2 / 3) * (cmd.x1 - lastNode.x);
        const c1y = lastNode.y + (2 / 3) * (cmd.y1 - lastNode.y);
        const c2x = cmd.x + (2 / 3) * (cmd.x1 - cmd.x);
        const c2y = cmd.y + (2 / 3) * (cmd.y1 - cmd.y);
        lastNode.cpOut = { x: c1x, y: c1y };
        const n: EditNode = {
          x: cmd.x, y: cmd.y,
          type: 'smooth',
          cpIn: { x: c2x, y: c2y },
        };
        current.nodes.push(n);
        lastNode = n;
        break;
      }
      case 'Z': {
        if (current) {
          current.closed = true;
          // If the final "close" edge is curved, opentype doesn't store it
          // as a command — closing is a straight line back to startNode.
        }
        break;
      }
    }
  }
  commit();

  return contours;
}

/**
 * Convert the editable node model back into an opentype.Path.
 * Straight edges (no cpOut on prev, no cpIn on next) become lineTo;
 * otherwise a cubic curveTo is emitted (missing handles collapse to endpoints).
 */
export function editPathToOpentypePath(edit: EditPath): any {
  const path = new opentype.Path();
  for (const contour of edit) {
    if (contour.nodes.length < 2) continue;
    const nodes = contour.nodes;
    path.moveTo(nodes[0].x, nodes[0].y);

    const edgeCount = contour.closed ? nodes.length : nodes.length - 1;
    for (let i = 0; i < edgeCount; i++) {
      const a = nodes[i];
      const b = nodes[(i + 1) % nodes.length];
      const hasOut = !!a.cpOut;
      const hasIn = !!b.cpIn;
      if (hasOut || hasIn) {
        const c1 = a.cpOut ?? { x: a.x, y: a.y };
        const c2 = b.cpIn ?? { x: b.x, y: b.y };
        path.curveTo(c1.x, c1.y, c2.x, c2.y, b.x, b.y);
      } else {
        path.lineTo(b.x, b.y);
      }
    }
    if (contour.closed) path.close();
  }
  return path;
}

// ─────────────────────────────────────────────────────────────
// JSON serialization (for saving edits across sessions)
// ─────────────────────────────────────────────────────────────

export function serializeEditPath(edit: EditPath): string {
  return JSON.stringify(edit);
}

export function deserializeEditPath(raw: string): EditPath | null {
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;
    return parsed as EditPath;
  } catch {
    return null;
  }
}

// ─────────────────────────────────────────────────────────────
// Single-character tracing (for populating the editor initially)
// ─────────────────────────────────────────────────────────────

/**
 * Trace a single character image via Potrace and return an opentype.Path
 * placed in the standard glyph box (matches FontGenerator conventions).
 */
export async function traceSingleGlyphPath(
  file: File,
  settings: FontSettings
): Promise<any | null> {
  const alphamax = Math.max(0, Math.min(1.334, (settings.threshold / 100) * 1.334));
  const smoothing = Math.max(1, Math.min(10, settings.smoothing || 2));
  const opttolerance = 0.1 + (smoothing / 10) * 1.5;
  const turdsize = settings.noiseReduction ? Math.max(2, Math.round((settings.simplification ?? 0) * 5)) : 0;
  const contrastMul = 1 + Math.max(0, Math.min(100, settings.contrastEnhancement || 0)) / 100;

  const result = await traceImageWithPotrace(file, {
    alphamax,
    opttolerance,
    turdsize,
    opticurve: 1,
    contrast: contrastMul,
    blurRadius: 0.75,
    threshold: Math.round((settings.threshold / 100) * 255),
    grayscale: true,
  });

  if (!result.success || result.paths.length === 0) return null;

  const path = new opentype.Path();
  potracePathsToOpentype(result.paths, result.width, result.height, path);
  return path;
}

// ─────────────────────────────────────────────────────────────
// Editing operations
// ─────────────────────────────────────────────────────────────

/** Remove a node; if contour drops below 2 nodes, contour is dropped. */
export function deleteNode(edit: EditPath, contourIdx: number, nodeIdx: number): EditPath {
  return edit
    .map((c, ci) => {
      if (ci !== contourIdx) return c;
      const nodes = c.nodes.filter((_, ni) => ni !== nodeIdx);
      return { ...c, nodes };
    })
    .filter(c => c.nodes.length >= 2);
}

/** Move a node to new coordinates (also shifts its handles by the delta). */
export function moveNode(
  edit: EditPath, contourIdx: number, nodeIdx: number,
  newX: number, newY: number
): EditPath {
  return edit.map((c, ci) => {
    if (ci !== contourIdx) return c;
    return {
      ...c,
      nodes: c.nodes.map((n, ni) => {
        if (ni !== nodeIdx) return n;
        const dx = newX - n.x;
        const dy = newY - n.y;
        return {
          ...n,
          x: newX, y: newY,
          cpIn: n.cpIn ? { x: n.cpIn.x + dx, y: n.cpIn.y + dy } : undefined,
          cpOut: n.cpOut ? { x: n.cpOut.x + dx, y: n.cpOut.y + dy } : undefined,
        };
      }),
    };
  });
}

/** Delete every node inside an axis-aligned rectangle (font-space coords). */
export function eraseRect(
  edit: EditPath, x0: number, y0: number, x1: number, y1: number
): EditPath {
  const [minX, maxX] = x0 < x1 ? [x0, x1] : [x1, x0];
  const [minY, maxY] = y0 < y1 ? [y0, y1] : [y1, y0];
  return edit
    .map(c => ({
      ...c,
      nodes: c.nodes.filter(n => !(n.x >= minX && n.x <= maxX && n.y >= minY && n.y <= maxY)),
    }))
    .filter(c => c.nodes.length >= 2);
}

/** Convert a node between corner (no handles) and smooth (mirrored handles). */
export function toggleNodeType(edit: EditPath, contourIdx: number, nodeIdx: number): EditPath {
  return edit.map((c, ci) => {
    if (ci !== contourIdx) return c;
    return {
      ...c,
      nodes: c.nodes.map((n, ni) => {
        if (ni !== nodeIdx) return n;
        if (n.type === 'corner') {
          // Derive tangent from neighbors
          const prev = c.nodes[(ni - 1 + c.nodes.length) % c.nodes.length];
          const next = c.nodes[(ni + 1) % c.nodes.length];
          const tx = (next.x - prev.x) / 4;
          const ty = (next.y - prev.y) / 4;
          return {
            ...n, type: 'smooth',
            cpIn: { x: n.x - tx, y: n.y - ty },
            cpOut: { x: n.x + tx, y: n.y + ty },
          };
        }
        return { ...n, type: 'corner', cpIn: undefined, cpOut: undefined };
      }),
    };
  });
}
