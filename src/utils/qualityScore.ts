/**
 * Objective quality metric: how closely does the generated glyph match the
 * source image?
 *
 * Until now every judgement about "did that setting help?" was made by eye on a
 * small preview, which made it impossible to tell improvement from regression.
 * This module renders the produced outline and the source image into the same
 * normalized raster and reports the Intersection-over-Union (IoU) of the ink.
 *
 * 100% = pixel-perfect match of the traced shape to the source silhouette.
 * Typical good traces land in the 85-97% range; anything under ~60% means the
 * outline genuinely lost the shape (or a fallback glyph was substituted).
 */
import opentype from 'opentype.js';

const GRID = 128;

/** Rasterize an image file into a normalized GRID×GRID ink mask. */
async function rasterizeImage(file: File, threshold: number): Promise<Uint8Array | null> {
  const bitmap = await loadBitmap(file);
  if (!bitmap) return null;

  const canvas = document.createElement('canvas');
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;

  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bitmap as any, 0, 0);

  const { data, width, height } = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const ink: boolean[] = new Array(width * height).fill(false);

  let minX = width, minY = height, maxX = -1, maxY = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const alpha = data[i + 3];
      const lum = (data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114);
      const isInk = alpha > 20 && lum < threshold;
      if (isInk) {
        ink[y * width + x] = true;
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (maxX < 0) return null;
  return resampleMask(ink, width, minX, minY, maxX, maxY);
}

/** Rasterize an opentype path into the same normalized GRID×GRID ink mask. */
function rasterizePath(path: opentype.Path): Uint8Array | null {
  const d = path.toPathData(2);
  if (!d || d.length < 4) return null;

  const box = path.getBoundingBox();
  const w = box.x2 - box.x1;
  const h = box.y2 - box.y1;
  if (!(w > 0) || !(h > 0)) return null;

  const canvas = document.createElement('canvas');
  canvas.width = GRID;
  canvas.height = GRID;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;

  // Fit the outline's bounding box into the grid and flip Y (font Y↑ → canvas Y↓).
  const scale = Math.min(GRID / w, GRID / h);
  const offX = (GRID - w * scale) / 2;
  const offY = (GRID - h * scale) / 2;

  ctx.save();
  ctx.translate(offX - box.x1 * scale, GRID - offY + box.y1 * scale);
  ctx.scale(scale, -scale);
  ctx.fillStyle = '#000';
  try {
    ctx.fill(new Path2D(d), 'nonzero');
  } catch {
    ctx.restore();
    return null;
  }
  ctx.restore();

  const { data } = ctx.getImageData(0, 0, GRID, GRID);
  const mask = new Uint8Array(GRID * GRID);
  for (let i = 0; i < GRID * GRID; i++) {
    mask[i] = data[i * 4 + 3] > 100 ? 1 : 0;
  }
  return mask;
}

/** Crop the ink bbox out of a full-size mask and resample to GRID×GRID. */
function resampleMask(
  ink: boolean[],
  width: number,
  minX: number,
  minY: number,
  maxX: number,
  maxY: number,
): Uint8Array {
  const bw = maxX - minX + 1;
  const bh = maxY - minY + 1;
  const scale = Math.min(GRID / bw, GRID / bh);
  const offX = (GRID - bw * scale) / 2;
  const offY = (GRID - bh * scale) / 2;

  const mask = new Uint8Array(GRID * GRID);
  for (let gy = 0; gy < GRID; gy++) {
    for (let gx = 0; gx < GRID; gx++) {
      const sx = Math.floor((gx - offX) / scale) + minX;
      const sy = Math.floor((gy - offY) / scale) + minY;
      if (sx < minX || sx > maxX || sy < minY || sy > maxY) continue;
      if (ink[sy * width + sx]) mask[gy * GRID + gx] = 1;
    }
  }
  return mask;
}

async function loadBitmap(file: File): Promise<ImageBitmap | HTMLImageElement | null> {
  try {
    if (typeof createImageBitmap === 'function') return await createImageBitmap(file);
  } catch {
    /* fall through to <img> */
  }
  return new Promise(resolve => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      resolve(null);
    };
    img.src = url;
  });
}

/**
 * Compare a generated outline against its source image.
 * Returns an IoU percentage (0-100), or `null` if either side couldn't be rendered.
 */
export async function scoreGlyph(
  file: File,
  path: opentype.Path,
  threshold = 128,
): Promise<number | null> {
  try {
    const [target, produced] = await Promise.all([
      rasterizeImage(file, threshold),
      Promise.resolve(rasterizePath(path)),
    ]);
    if (!target || !produced) return null;

    let intersection = 0;
    let union = 0;
    let ta = 0;
    let pa = 0;
    for (let i = 0; i < target.length; i++) {
      const a = target[i];
      const b = produced[i];
      if (a) ta++;
      if (b) pa++;
      if (a || b) union++;
      if (a && b) intersection++;
    }
    if (import.meta.env.DEV) {
      const bb = path.getBoundingBox();
      console.debug(
        `[quality] ink target=${ta} produced=${pa} inter=${intersection} bbox=`,
        bb,
      );
    }
    if (union === 0) return null;
    return Math.round((intersection / union) * 1000) / 10;

  } catch (err) {
    console.warn('quality score failed:', err);
    return null;
  }
}

/** Average score across glyph results, ignoring nulls. */
export function averageScore(scores: Array<number | null | undefined>): number | null {
  const vals = scores.filter((s): s is number => typeof s === 'number');
  if (vals.length === 0) return null;
  return Math.round((vals.reduce((a, b) => a + b, 0) / vals.length) * 10) / 10;
}

/** Grid size of the comparison masks (exposed for diagnostics). */
export const QUALITY_GRID = GRID;

/**
 * Diagnostic helper: returns the two normalized masks that `scoreGlyph`
 * compares, so a mismatch can be inspected visually instead of guessed at.
 */
export async function debugMasks(
  file: File,
  path: opentype.Path,
  threshold = 128,
): Promise<{ target: Uint8Array | null; produced: Uint8Array | null }> {
  return {
    target: await rasterizeImage(file, threshold),
    produced: rasterizePath(path),
  };
}

