import opentype from 'opentype.js';
import { parseSVGPath } from './aiTracer';
import { correctContourDirections } from './normalization';
import { pathBoundingBox } from './normalization/pathGeometry';

export const CODE_GLYPH_PLACEHOLDER_PREFIX = 'code-glyph-placeholder-';

export interface ParsedPathCode {
  path: opentype.Path;
  contourCount: number;
  commandCount: number;
  source: string;
}

type CommandObject = {
  type: string;
  x?: number;
  y?: number;
  x1?: number;
  y1?: number;
  x2?: number;
  y2?: number;
};

function isCommandObject(value: unknown): value is CommandObject {
  if (!value || typeof value !== 'object') return false;
  const cmd = value as Partial<CommandObject>;
  return typeof cmd.type === 'string';
}

function addParsedPath(path: opentype.Path, d: string) {
  const commands = parseSVGPath(d);
  for (const cmd of commands) {
    if (cmd.type === 'M' && typeof cmd.x === 'number' && typeof cmd.y === 'number') {
      path.moveTo(cmd.x, cmd.y);
    } else if (cmd.type === 'L' && typeof cmd.x === 'number' && typeof cmd.y === 'number') {
      path.lineTo(cmd.x, cmd.y);
    } else if (cmd.type === 'C' &&
      typeof cmd.cp1x === 'number' && typeof cmd.cp1y === 'number' &&
      typeof cmd.cp2x === 'number' && typeof cmd.cp2y === 'number' &&
      typeof cmd.x === 'number' && typeof cmd.y === 'number') {
      path.curveTo(cmd.cp1x, cmd.cp1y, cmd.cp2x, cmd.cp2y, cmd.x, cmd.y);
    } else if (cmd.type === 'Q' &&
      typeof cmd.cp1x === 'number' && typeof cmd.cp1y === 'number' &&
      typeof cmd.x === 'number' && typeof cmd.y === 'number') {
      path.quadTo(cmd.cp1x, cmd.cp1y, cmd.x, cmd.y);
    } else if (cmd.type === 'Z') {
      path.close();
    }
  }
}

function commandObjectsToPath(commands: CommandObject[]): opentype.Path {
  const path = new opentype.Path();
  for (const cmd of commands) {
    const type = cmd.type.toUpperCase();
    if (type === 'M' && typeof cmd.x === 'number' && typeof cmd.y === 'number') {
      path.moveTo(cmd.x, cmd.y);
    } else if (type === 'L' && typeof cmd.x === 'number' && typeof cmd.y === 'number') {
      path.lineTo(cmd.x, cmd.y);
    } else if (type === 'C' &&
      typeof cmd.x1 === 'number' && typeof cmd.y1 === 'number' &&
      typeof cmd.x2 === 'number' && typeof cmd.y2 === 'number' &&
      typeof cmd.x === 'number' && typeof cmd.y === 'number') {
      path.curveTo(cmd.x1, cmd.y1, cmd.x2, cmd.y2, cmd.x, cmd.y);
    } else if (type === 'Q' &&
      typeof cmd.x1 === 'number' && typeof cmd.y1 === 'number' &&
      typeof cmd.x === 'number' && typeof cmd.y === 'number') {
      path.quadTo(cmd.x1, cmd.y1, cmd.x, cmd.y);
    } else if (type === 'Z') {
      path.close();
    }
  }
  return path;
}

function transformSvgSpaceToFontSpace(path: opentype.Path, contourCount: number): opentype.Path {
  const box = pathBoundingBox(path);
  if (!box) throw new Error('لم أجد أوامر مسار صالحة داخل الكود.');

  const sourceWidth = Math.max(1, box.x2 - box.x1);
  const sourceHeight = Math.max(1, box.y2 - box.y1);
  const targetWidth = 620;
  const targetHeight = 820;
  const scale = Math.min(targetWidth / sourceWidth, targetHeight / sourceHeight);
  const left = 40 + (targetWidth - sourceWidth * scale) / 2;
  const bottom = -80 + (targetHeight - sourceHeight * scale) / 2;

  const out = new opentype.Path();
  const mapX = (x: number) => Math.round((left + (x - box.x1) * scale) * 100) / 100;
  const mapY = (y: number) => Math.round((bottom + (box.y2 - y) * scale) * 100) / 100;

  for (const cmd of path.commands as CommandObject[]) {
    const type = cmd.type.toUpperCase();
    if (type === 'M' && typeof cmd.x === 'number' && typeof cmd.y === 'number') {
      out.moveTo(mapX(cmd.x), mapY(cmd.y));
    } else if (type === 'L' && typeof cmd.x === 'number' && typeof cmd.y === 'number') {
      out.lineTo(mapX(cmd.x), mapY(cmd.y));
    } else if (type === 'C' &&
      typeof cmd.x1 === 'number' && typeof cmd.y1 === 'number' &&
      typeof cmd.x2 === 'number' && typeof cmd.y2 === 'number' &&
      typeof cmd.x === 'number' && typeof cmd.y === 'number') {
      out.curveTo(mapX(cmd.x1), mapY(cmd.y1), mapX(cmd.x2), mapY(cmd.y2), mapX(cmd.x), mapY(cmd.y));
    } else if (type === 'Q' &&
      typeof cmd.x1 === 'number' && typeof cmd.y1 === 'number' &&
      typeof cmd.x === 'number' && typeof cmd.y === 'number') {
      out.quadTo(mapX(cmd.x1), mapY(cmd.y1), mapX(cmd.x), mapY(cmd.y));
    } else if (type === 'Z') {
      out.close();
    }
  }

  // Direction analysis compares every contour with every other contour. Large
  // artwork datasets (the uploaded example has 1,117 paths) already preserve
  // their SVG winding, so avoid an expensive quadratic pass that would freeze
  // the page while importing them.
  return contourCount <= 200 ? correctContourDirections(out) : out;
}

function extractPathStrings(value: any): string[] {
  if (!value) return [];
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap(extractPathStrings);
  if (typeof value !== 'object') return [];

  const out: string[] = [];
  for (const key of ['path', 'd', 'svgPath']) {
    if (typeof value[key] === 'string') out.push(value[key]);
  }
  for (const key of ['contours', 'paths', 'glyphs']) {
    if (Array.isArray(value[key])) out.push(...value[key].flatMap(extractPathStrings));
  }
  return out;
}

function extractSvgPathStrings(raw: string): string[] {
  const out: string[] = [];
  const pathRegex = /<path\b[^>]*\bd=(['"])(.*?)\1/gis;
  let match: RegExpExecArray | null;
  while ((match = pathRegex.exec(raw)) !== null) {
    if (match[2]) out.push(match[2]);
  }
  return out;
}

export function parsePathCode(raw: string): ParsedPathCode {
  const trimmed = raw.trim();
  if (!trimmed) throw new Error('الصق الكود أو ارفع ملف JSON/SVG أولاً.');

  let source = 'SVG path';
  let rawPath = new opentype.Path();
  let pathStrings: string[] = [];

  try {
    const parsed = JSON.parse(trimmed);
    if (Array.isArray(parsed?.commands) && parsed.commands.every(isCommandObject)) {
      source = 'opentype commands';
      rawPath = commandObjectsToPath(parsed.commands);
      const box = pathBoundingBox(rawPath);
      if (!box) throw new Error('ملف الأوامر لا يحتوي مساراً صالحاً.');
      return {
        path: correctContourDirections(rawPath),
        contourCount: rawPath.commands.filter(c => c.type === 'M').length,
        commandCount: rawPath.commands.length,
        source,
      };
    }
    pathStrings = extractPathStrings(parsed);
    source = 'JSON contours';
  } catch {
    pathStrings = extractSvgPathStrings(trimmed);
    if (pathStrings.length === 0) pathStrings = [trimmed];
  }

  const validPathStrings = pathStrings.filter(p => /[MLCQZ]/i.test(p));
  if (validPathStrings.length === 0) throw new Error('لم أجد path أو contours داخل الكود.');

  for (const d of validPathStrings) addParsedPath(rawPath, d);
  const transformed = transformSvgSpaceToFontSpace(rawPath, validPathStrings.length);

  return {
    path: transformed,
    contourCount: validPathStrings.length,
    commandCount: transformed.commands.length,
    source,
  };
}

export function serializePathCode(path: opentype.Path): string {
  return JSON.stringify({ commands: path.commands }, null, 2);
}

export function createCodeGlyphPlaceholder(char: string): File {
  const safeName = `${CODE_GLYPH_PLACEHOLDER_PREFIX}${char.codePointAt(0) ?? 0}.svg`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 128 128"><rect width="128" height="128" fill="white"/><text x="64" y="74" text-anchor="middle" font-size="54" font-family="sans-serif" fill="black">${char}</text></svg>`;
  return new File([svg], safeName, { type: 'image/svg+xml' });
}

export function isCodeGlyphPlaceholder(file: File | null | undefined): boolean {
  return !!file && file.name.startsWith(CODE_GLYPH_PLACEHOLDER_PREFIX);
}