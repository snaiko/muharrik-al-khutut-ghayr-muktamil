/**
 * Image Tracer - Converts raster images to vector contours using Moore boundary tracing.
 * 
 * Pipeline: Image → Canvas → Binary Mask → Boundary Following → Simplification → PathCommands
 */

export interface TracingOptions {
  threshold: number;
  smoothing: number;
  simplification: number;
  contrastEnhancement: number;
  noiseReduction: boolean;
  mode: 'trace' | 'pixel';
}

export interface ImageProcessingResult {
  success: boolean;
  pathCommands: PathCommand[];
  contours: Contour[];
  width: number;
  height: number;
  error?: string;
}

export interface PathCommand {
  type: 'M' | 'L' | 'C' | 'Q' | 'Z';
  x?: number;
  y?: number;
  cp1x?: number;
  cp1y?: number;
  cp2x?: number;
  cp2y?: number;
}

export interface Contour {
  points: { x: number; y: number }[];
  isHole: boolean;
  area: number;
}

const GRID_SIZE = 256; // Balanced: preserves detail without exploding contour count on high thresholds

// Moore neighborhood: 8 directions clockwise starting from right
const MOORE_DX = [1, 1, 0, -1, -1, -1, 0, 1];
const MOORE_DY = [0, 1, 1, 1, 0, -1, -1, -1];

export class ImageTracer {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;

  constructor() {
    this.canvas = document.createElement('canvas');
    this.ctx = this.canvas.getContext('2d')!;
  }

  async processImage(imageFile: File, options: TracingOptions): Promise<ImageProcessingResult> {
    try {
      const img = await this.loadImage(imageFile);

      this.canvas.width = GRID_SIZE;
      this.canvas.height = GRID_SIZE;
      this.ctx.clearRect(0, 0, GRID_SIZE, GRID_SIZE);

      // Draw image centered and filling the grid
      const padding = 4;
      const availSize = GRID_SIZE - padding * 2;
      const scale = Math.min(availSize / img.width, availSize / img.height);
      const w = img.width * scale;
      const h = img.height * scale;
      const ox = (GRID_SIZE - w) / 2;
      const oy = (GRID_SIZE - h) / 2;

      // White background
      this.ctx.fillStyle = 'white';
      this.ctx.fillRect(0, 0, GRID_SIZE, GRID_SIZE);
      this.ctx.drawImage(img, ox, oy, w, h);

      const imageData = this.ctx.getImageData(0, 0, GRID_SIZE, GRID_SIZE);
      const binary = this.toBinary(imageData, options.threshold);

      // Only apply noise reduction when explicitly enabled - preserves sparks/specks
      if (options.noiseReduction === true) {
        this.removeNoise(binary, GRID_SIZE, GRID_SIZE);
      }

      // Extract contours using boundary following
      const contours = this.extractContours(binary, GRID_SIZE, GRID_SIZE);

      if (contours.length === 0) {
        return { success: false, pathCommands: [], contours: [], width: GRID_SIZE, height: GRID_SIZE, error: 'لم يتم العثور على أشكال في الصورة' };
      }

      // Safety caps to prevent UI freeze on extreme settings (e.g. threshold 90 + simplification 0)
      const MAX_CONTOURS = 200;
      const MAX_TOTAL_POINTS = 20000;
      const ABSOLUTE_MIN_AREA = 2; // never keep single-pixel noise — would explode contour count

      const simpVal = options.simplification ?? 0;
      const userMinArea = simpVal <= 0 ? ABSOLUTE_MIN_AREA : Math.max(ABSOLUTE_MIN_AREA, simpVal * 4);

      // Sort by area descending and keep only the largest contours
      const filtered = contours
        .filter(c => Math.abs(c.area) >= userMinArea)
        .sort((a, b) => Math.abs(b.area) - Math.abs(a.area))
        .slice(0, MAX_CONTOURS);

      if (filtered.length === 0) {
        return { success: false, pathCommands: [], contours: [], width: GRID_SIZE, height: GRID_SIZE, error: 'الأشكال المكتشفة صغيرة جداً' };
      }

      // Simplification: 0 = raw edges, but auto-enable mild simplification if point count would explode
      const totalRawPoints = filtered.reduce((s, c) => s + c.points.length, 0);
      let tolerance = simpVal <= 0 ? 0 : simpVal * 0.5;
      if (tolerance === 0 && totalRawPoints > MAX_TOTAL_POINTS) {
        // Auto-scale tolerance to bring point count under the cap
        tolerance = Math.max(0.5, (totalRawPoints / MAX_TOTAL_POINTS) * 0.5);
      }

      const simplified: Contour[] = [];
      let runningPoints = 0;
      for (const contour of filtered) {
        const pts = tolerance > 0 ? this.douglasPeucker(contour.points, tolerance) : contour.points;
        if (pts.length >= 3) {
          simplified.push({ ...contour, points: pts });
          runningPoints += pts.length;
          if (runningPoints > MAX_TOTAL_POINTS) break;
        }
      }

      // Convert to path commands - smoothing 0 = raw straight segments preserving every jag
      let allCommands: PathCommand[] = [];
      for (const contour of simplified) {
        const cmds = options.smoothing > 0
          ? this.toSmoothCommands(contour.points, options.smoothing)
          : this.toLineCommands(contour.points);
        allCommands = allCommands.concat(cmds);
      }

      return {
        success: allCommands.length > 0,
        pathCommands: allCommands,
        contours: simplified,
        width: GRID_SIZE,
        height: GRID_SIZE
      };
    } catch (error) {
      return {
        success: false,
        pathCommands: [],
        contours: [],
        width: 0,
        height: 0,
        error: error instanceof Error ? error.message : 'خطأ في معالجة الصورة'
      };
    }
  }

  /**
   * Extract all contours from a binary image using Moore boundary tracing.
   * Returns outer contours and holes with proper labeling.
   */
  private extractContours(binary: boolean[], w: number, h: number): Contour[] {
    const contours: Contour[] = [];
    // Labels: 0 = unvisited background, -1 = visited background, >0 = component ID
    const labels = new Int32Array(w * h);
    let nextLabel = 1;

    const getPixel = (x: number, y: number): boolean => {
      if (x < 0 || x >= w || y < 0 || y >= h) return false;
      return binary[y * w + x];
    };

    // Mark the EXTERIOR background as visited first. Without this the exterior
    // counts as an unlabeled "hole" below the shape's bottom edge, so every
    // outer boundary gets traced a second time as a hole — the duplicate
    // contour then cancels the real one under the nonzero fill rule (an "I"
    // disappears, an "O" fills solid).
    for (let x = 0; x < w; x++) {
      this.floodFillBackground(labels, binary, w, h, x, 0);
      this.floodFillBackground(labels, binary, w, h, x, h - 1);
    }
    for (let y = 0; y < h; y++) {
      this.floodFillBackground(labels, binary, w, h, 0, y);
      this.floodFillBackground(labels, binary, w, h, w - 1, y);
    }

    // Scan image top-to-bottom, left-to-right

    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const idx = y * w + x;

        if (binary[idx]) {
          // Foreground pixel
          const isTopBorder = !getPixel(x, y - 1); // pixel above is background
          const isBottomBorder = !getPixel(x, y + 1); // pixel below is background

          if (isTopBorder && labels[idx] === 0) {
            // Start of a new outer contour
            const points = this.traceBoundary(binary, w, h, x, y, 7); // start looking up-left
            if (points.length >= 3) {
              const area = this.signedArea(points);
              // Label this component
              this.floodFillLabel(binary, labels, w, h, x, y, nextLabel);
              contours.push({
                points,
                isHole: false,
                area: Math.abs(area)
              });
              nextLabel++;
            } else if (labels[idx] === 0) {
              labels[idx] = nextLabel++;
            }
          }

          if (isBottomBorder && labels[idx] > 0) {
            // Potential hole border - check if (x, y+1) is unlabeled background
            const belowIdx = (y + 1) * w + x;
            if (y + 1 < h && !binary[belowIdx] && labels[belowIdx] === 0) {
              const points = this.traceBoundary(binary, w, h, x, y, 3); // start looking down-right
              if (points.length >= 3) {
                const area = this.signedArea(points);
                // Mark background below as visited hole
                this.floodFillBackground(labels, binary, w, h, x, y + 1);
                contours.push({
                  points,
                  isHole: true,
                  area: Math.abs(area)
                });
              }
            }
          }
        } else {
          // Background pixel - if unlabeled and not at image border, could be inner
          // (handled by hole detection above)
        }
      }
    }

    return contours;
  }

  /**
   * Moore boundary tracing: follows the boundary of a foreground region.
   * startDir: the direction to start searching from (index into MOORE_DX/DY).
   */
  private traceBoundary(binary: boolean[], w: number, h: number, startX: number, startY: number, startDir: number): { x: number; y: number }[] {
    const points: { x: number; y: number }[] = [];
    const getPixel = (x: number, y: number): boolean => {
      if (x < 0 || x >= w || y < 0 || y >= h) return false;
      return binary[y * w + x];
    };

    let cx = startX, cy = startY;
    let dir = startDir;
    const maxSteps = w * h * 2;
    let steps = 0;
    let firstVisit = true;

    do {
      points.push({ x: cx, y: cy });

      // Search Moore neighborhood for next boundary pixel
      let found = false;
      for (let i = 0; i < 8; i++) {
        const checkDir = (dir + i) % 8;
        const nx = cx + MOORE_DX[checkDir];
        const ny = cy + MOORE_DY[checkDir];

        if (getPixel(nx, ny)) {
          // Found next foreground pixel
          // Backtrack direction: opposite of the direction we came from
          dir = (checkDir + 5) % 8; // (checkDir + 4 + 1) % 8, start search from one past backtrack
          cx = nx;
          cy = ny;
          found = true;
          break;
        }
      }

      if (!found) break; // Isolated pixel

      steps++;
      if (steps > maxSteps) break;

      // Check if we're back at the start
      if (!firstVisit && cx === startX && cy === startY) break;
      firstVisit = false;
    } while (true);

    // Remove duplicate consecutive points
    const cleaned: { x: number; y: number }[] = [];
    for (const p of points) {
      if (cleaned.length === 0 || cleaned[cleaned.length - 1].x !== p.x || cleaned[cleaned.length - 1].y !== p.y) {
        cleaned.push(p);
      }
    }

    return cleaned;
  }

  /**
   * Flood fill to label a foreground component.
   */
  private floodFillLabel(binary: boolean[], labels: Int32Array, w: number, h: number, startX: number, startY: number, label: number) {
    const stack: [number, number][] = [[startX, startY]];
    while (stack.length > 0) {
      const [x, y] = stack.pop()!;
      const idx = y * w + x;
      if (x < 0 || x >= w || y < 0 || y >= h) continue;
      if (!binary[idx] || labels[idx] !== 0) continue;
      labels[idx] = label;
      stack.push([x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]);
    }
  }

  /**
   * Flood fill background region (for hole marking).
   */
  private floodFillBackground(labels: Int32Array, binary: boolean[], w: number, h: number, startX: number, startY: number) {
    const stack: [number, number][] = [[startX, startY]];
    while (stack.length > 0) {
      const [x, y] = stack.pop()!;
      const idx = y * w + x;
      if (x < 0 || x >= w || y < 0 || y >= h) continue;
      if (binary[idx] || labels[idx] !== 0) continue;
      labels[idx] = -1; // mark as visited background
      stack.push([x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]);
    }
  }

  private signedArea(points: { x: number; y: number }[]): number {
    let area = 0;
    for (let i = 0; i < points.length; i++) {
      const j = (i + 1) % points.length;
      area += points[i].x * points[j].y;
      area -= points[j].x * points[i].y;
    }
    return area / 2;
  }

  private loadImage(file: File): Promise<HTMLImageElement> {
    return new Promise((resolve, reject) => {
      const img = new (window.Image as any)() as HTMLImageElement;
      const url = URL.createObjectURL(file);
      img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('فشل في تحميل الصورة')); };
      img.src = url;
    });
  }

  private toBinary(imageData: ImageData, threshold: number): boolean[] {
    const data = imageData.data;
    const len = imageData.width * imageData.height;
    const binary: boolean[] = new Array(len);

    // Step 1: compute luminance for every pixel + min/max for auto-normalization.
    // This makes every threshold step (1..100) produce a visible difference, even
    // on already high-contrast images, because the luminance range is stretched
    // across the full 0..255 span before the threshold is applied.
    const lum = new Float32Array(len);
    let lMin = 255, lMax = 0;
    for (let i = 0; i < len; i++) {
      const idx = i * 4;
      const alpha = data[idx + 3];
      if (alpha < 32) {
        lum[i] = 255; // treat fully transparent as background-white
        continue;
      }
      const v = 0.299 * data[idx] + 0.587 * data[idx + 1] + 0.114 * data[idx + 2];
      lum[i] = v;
      if (v < lMin) lMin = v;
      if (v > lMax) lMax = v;
    }

    // Avoid divide-by-zero on pure flat images.
    const span = Math.max(1, lMax - lMin);

    // Step 2: map threshold (1..100) to a *normalized* cutoff inside [lMin, lMax].
    // This way threshold=50 means "halfway between the darkest and lightest pixel
    // in THIS image", and threshold=99 vs 100 actually differ even on b/w art.
    const t = lMin + (threshold / 100) * span;

    for (let i = 0; i < len; i++) {
      const idx = i * 4;
      const alpha = data[idx + 3];
      // At very high threshold (>=95) include semi-transparent pixels too,
      // so the user can pick up faint sparks/edges by pushing the slider up.
      const alphaCutoff = threshold >= 95 ? 16 : 128;
      if (alpha < alphaCutoff) { binary[i] = false; continue; }
      binary[i] = lum[i] < t;
    }
    return binary;
  }

  private removeNoise(binary: boolean[], w: number, h: number): void {
    const copy = [...binary];
    for (let y = 1; y < h - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        let count = 0;
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            if (copy[(y + dy) * w + (x + dx)]) count++;
          }
        }
        binary[y * w + x] = count >= 5;
      }
    }
  }

  private douglasPeucker(points: { x: number; y: number }[], tolerance: number): { x: number; y: number }[] {
    if (points.length <= 3) return points;
    let maxDist = 0, maxIdx = 0;
    const first = points[0], last = points[points.length - 1];
    for (let i = 1; i < points.length - 1; i++) {
      const d = this.pointToLineDist(points[i], first, last);
      if (d > maxDist) { maxDist = d; maxIdx = i; }
    }
    if (maxDist > tolerance) {
      const left = this.douglasPeucker(points.slice(0, maxIdx + 1), tolerance);
      const right = this.douglasPeucker(points.slice(maxIdx), tolerance);
      return [...left.slice(0, -1), ...right];
    }
    return [first, last];
  }

  private pointToLineDist(p: { x: number; y: number }, a: { x: number; y: number }, b: { x: number; y: number }): number {
    const A = p.x - a.x, B = p.y - a.y, C = b.x - a.x, D = b.y - a.y;
    const lenSq = C * C + D * D;
    if (lenSq === 0) return Math.sqrt(A * A + B * B);
    const t = Math.max(0, Math.min(1, (A * C + B * D) / lenSq));
    return Math.sqrt((p.x - (a.x + t * C)) ** 2 + (p.y - (a.y + t * D)) ** 2);
  }

  private toLineCommands(points: { x: number; y: number }[]): PathCommand[] {
    const cmds: PathCommand[] = [{ type: 'M', x: points[0].x, y: points[0].y }];
    for (let i = 1; i < points.length; i++) cmds.push({ type: 'L', x: points[i].x, y: points[i].y });
    cmds.push({ type: 'Z' });
    return cmds;
  }

  private toSmoothCommands(points: { x: number; y: number }[], smoothing: number): PathCommand[] {
    if (points.length < 3) return this.toLineCommands(points);
    const cmds: PathCommand[] = [{ type: 'M', x: points[0].x, y: points[0].y }];
    const tension = Math.min(smoothing / 20, 0.3);
    for (let i = 1; i < points.length; i++) {
      const prev = points[i - 1], curr = points[i];
      const prevPrev = points[Math.max(0, i - 2)];
      const next = points[(i + 1) % points.length];
      cmds.push({
        type: 'C',
        cp1x: prev.x + tension * (curr.x - prevPrev.x),
        cp1y: prev.y + tension * (curr.y - prevPrev.y),
        cp2x: curr.x - tension * (next.x - prev.x),
        cp2y: curr.y - tension * (next.y - prev.y),
        x: curr.x, y: curr.y
      });
    }
    cmds.push({ type: 'Z' });
    return cmds;
  }
}
