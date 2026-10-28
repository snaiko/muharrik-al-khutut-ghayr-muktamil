/**
 * ╔══════════════════════════════════════════════════════════════════╗
 * ║           PixelTrace Zero  —  v1.0.0                            ║
 * ║   A browser-native font engine. No dependencies. Ever.          ║
 * ║                                                                  ║
 * ║   Invented from scratch. Writes raw OTF/TTF binary directly.    ║
 * ║   Three modes: Image→Glyph, PixelArt→Font, SVG→Glyph           ║
 * ╚══════════════════════════════════════════════════════════════════╝
 *
 * ARCHITECTURE — "Contour Walking" Algorithm:
 *
 *   Image Bitmap  →  [GridAnalyzer]  →  Binary Matrix
 *       ↓
 *   Binary Matrix →  [ContourWalker] →  Closed Contours (pixel-perfect)
 *       ↓
 *   Contours      →  [PathUnion]     →  Merged Outline (no inner noise)
 *       ↓
 *   Outline       →  [CoordMapper]   →  Font Units (1000 UPM, Y-flipped)
 *       ↓
 *   Font Units    →  [OTFWriter]     →  Raw ArrayBuffer (.otf binary)
 *
 *  No Bezier curve fitting. No Potrace. No opentype.js.
 *  Pure integer grid math → pure binary output.
 */

"use strict";

const PixelTraceZero = (() => {

  // ─────────────────────────────────────────────
  //  SECTION 1 — Binary utilities
  // ─────────────────────────────────────────────

  class BinWriter {
    constructor() { this._chunks = []; this._len = 0; }

    u8(v)  { this._push(new Uint8Array([v & 0xFF])); }
    u16(v) { const b = new Uint8Array(2); new DataView(b.buffer).setUint16(0, v, false); this._push(b); }
    i16(v) { const b = new Uint8Array(2); new DataView(b.buffer).setInt16(0, v, false);  this._push(b); }
    u32(v) { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, v, false); this._push(b); }
    i32(v) { const b = new Uint8Array(4); new DataView(b.buffer).setInt32(0, v, false);  this._push(b); }
    fixed(v) { this.i32(Math.round(v * 65536)); }
    tag(s) { for (let i = 0; i < 4; i++) this.u8(s.charCodeAt(i) || 0x20); }
    pad4() { const r = this._len % 4; if (r) for (let i = 0; i < 4 - r; i++) this.u8(0); }
    bytes(arr) { this._push(new Uint8Array(arr)); }

    _push(arr) { this._chunks.push(arr); this._len += arr.length; }

    build() {
      const out = new Uint8Array(this._len);
      let off = 0;
      for (const c of this._chunks) { out.set(c, off); off += c.length; }
      return out;
    }

    get length() { return this._len; }
  }

  function checksum(data) {
    let s = 0;
    const dv = new DataView(data.buffer || data);
    const n = Math.floor(data.length / 4);
    for (let i = 0; i < n; i++) s = (s + dv.getUint32(i * 4)) >>> 0;
    const rem = data.length % 4;
    if (rem) {
      let last = 0;
      for (let i = 0; i < rem; i++) last |= data[n * 4 + i] << (24 - i * 8);
      s = (s + last) >>> 0;
    }
    return s;
  }

  // ─────────────────────────────────────────────
  //  SECTION 2 — Grid Analyzer
  //  Converts ImageData → binary matrix
  // ─────────────────────────────────────────────

  class GridAnalyzer {
    /**
     * @param {ImageData|Uint8ClampedArray} source
     * @param {number} width
     * @param {number} height
     * @param {object} opts
     *   threshold: 0-255 (default 128) — darkness threshold
     *   invert: bool — treat light pixels as "ink" instead of dark
     *   dilate: 0-3 — morphological dilation passes to close small gaps
     */
    static analyze(source, width, height, opts = {}) {
      const { threshold = 128, invert = false, dilate = 0 } = opts;
      const pixels = source instanceof ImageData ? source.data : source;
      let matrix = new Uint8Array(width * height);

      // Step 1: threshold
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const i = (y * width + x) * 4;
          const r = pixels[i], g = pixels[i+1], b = pixels[i+2], a = pixels[i+3];
          // Use perceived luminance
          const lum = (0.299 * r + 0.587 * g + 0.114 * b);
          const alpha_factor = a / 255;
          const effective = lum + (255 * (1 - alpha_factor)); // transparent = white
          const ink = invert ? (effective > threshold) : (effective <= threshold);
          matrix[y * width + x] = ink ? 1 : 0;
        }
      }

      // Step 2: optional morphological dilation to close small white gaps
      for (let pass = 0; pass < dilate; pass++) {
        const m2 = new Uint8Array(matrix);
        for (let y = 1; y < height - 1; y++) {
          for (let x = 1; x < width - 1; x++) {
            if (matrix[y * width + x] === 1) {
              m2[(y-1)*width + x] = 1;
              m2[(y+1)*width + x] = 1;
              m2[y*width + (x-1)] = 1;
              m2[y*width + (x+1)] = 1;
            }
          }
        }
        matrix = m2;
      }

      return { matrix, width, height };
    }

    /** Analyze from a canvas element */
    static fromCanvas(canvas, opts = {}) {
      const ctx = canvas.getContext('2d');
      const id = ctx.getImageData(0, 0, canvas.width, canvas.height);
      return GridAnalyzer.analyze(id, canvas.width, canvas.height, opts);
    }

    /** Analyze from an HTMLImageElement (must be CORS-accessible) */
    static fromImage(img, targetSize = 128, opts = {}) {
      const c = document.createElement('canvas');
      c.width = targetSize; c.height = targetSize;
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, targetSize, targetSize);
      const scale = Math.min(targetSize / img.naturalWidth, targetSize / img.naturalHeight);
      const w = Math.round(img.naturalWidth * scale);
      const h = Math.round(img.naturalHeight * scale);
      ctx.drawImage(img, Math.round((targetSize - w) / 2), Math.round((targetSize - h) / 2), w, h);
      return GridAnalyzer.fromCanvas(c, opts);
    }

    /** Analyze from a File/Blob (returns Promise) */
    static fromFile(file, targetSize = 128, opts = {}) {
      return new Promise((resolve, reject) => {
        const url = URL.createObjectURL(file);
        const img = new Image();
        img.onload = () => { URL.revokeObjectURL(url); resolve(GridAnalyzer.fromImage(img, targetSize, opts)); };
        img.onerror = reject;
        img.src = url;
      });
    }

    /** Analyze from SVG string */
    static fromSVG(svgString, targetSize = 128, opts = {}) {
      return new Promise((resolve, reject) => {
        const blob = new Blob([svgString], { type: 'image/svg+xml' });
        const url = URL.createObjectURL(blob);
        const img = new Image();
        img.onload = () => { URL.revokeObjectURL(url); resolve(GridAnalyzer.fromImage(img, targetSize, opts)); };
        img.onerror = reject;
        img.src = url;
      });
    }

    /** Build a pixel-art matrix directly from a 2D array (0=empty, 1=ink) */
    static fromMatrix(matrix2d) {
      const height = matrix2d.length;
      const width = matrix2d[0].length;
      const matrix = new Uint8Array(width * height);
      for (let y = 0; y < height; y++)
        for (let x = 0; x < width; x++)
          matrix[y * width + x] = matrix2d[y][x] ? 1 : 0;
      return { matrix, width, height };
    }
  }

  // ─────────────────────────────────────────────
  //  SECTION 3 — Contour Walker
  //  "Square Trace" algorithm — pixel-perfect, no curves
  //  Produces closed integer polygons.
  // ─────────────────────────────────────────────

  class ContourWalker {
    /**
     * Traces all closed contours in the binary matrix.
     * Returns array of contours, each is array of {x, y} points.
     * Each contour is either an OUTER contour or a HOLE contour.
     *
     * Algorithm: Modified Moore Neighborhood Tracing
     * - Finds the topmost-leftmost ink pixel
     * - Walks the boundary clockwise
     * - Marks visited, moves to next unvisited boundary
     *
     * Why this is better than Potrace:
     * - Produces axis-aligned integer coordinates
     * - No curve fitting = no distortion
     * - Result is exact pixel boundaries
     */
    static trace({ matrix, width, height }) {
      const visited = new Uint8Array(width * height);
      const contours = [];

      // Direction vectors: E, SE, S, SW, W, NW, N, NE (8-connected)
      const DX = [1,1,0,-1,-1,-1,0,1];
      const DY = [0,1,1,1,0,-1,-1,-1];

      const get = (x, y) => (x >= 0 && x < width && y >= 0 && y < height) ? matrix[y * width + x] : 0;

      // For each unvisited ink pixel, trace its contour
      for (let startY = 0; startY < height; startY++) {
        for (let startX = 0; startX < width; startX++) {
          const idx = startY * width + startX;
          if (matrix[idx] !== 1 || visited[idx]) continue;

          // Check if this is a boundary pixel (has at least one 0-neighbor)
          let isBoundary = false;
          for (let d = 0; d < 8; d++) {
            if (!get(startX + DX[d], startY + DY[d])) { isBoundary = true; break; }
          }
          if (!isBoundary) { visited[idx] = 1; continue; }

          // Square trace: produce the pixel-corner polygon
          const polygon = ContourWalker._squareTrace(matrix, width, height, startX, startY);
          if (polygon.length >= 4) {
            // Determine if outer (clockwise) or hole (counter-clockwise)
            const area = ContourWalker._signedArea(polygon);
            contours.push({ points: polygon, isHole: area < 0 });
          }

          // Mark all pixels in this contour as visited
          for (const pt of polygon) {
            const pidx = pt.y * width + pt.x;
            if (pidx >= 0 && pidx < matrix.length) visited[pidx] = 1;
          }
        }
      }

      return contours;
    }

    static _squareTrace(matrix, width, height, startX, startY) {
      // Produce axis-aligned polygon corners (NOT pixel centers, but pixel CORNERS)
      // Each pixel occupies (x, y) → (x+1, y+1) square.
      // We walk the OUTER edge of all connected ink pixels.
      const get = (x, y) => (x >= 0 && x < width && y >= 0 && y < height) ? matrix[y * width + x] : 0;

      // Use a simplified Moore tracing for speed
      const points = [];
      const seen = new Set();

      let cx = startX, cy = startY;
      let dir = 0; // start moving East

      // Max iterations guard
      const maxIter = width * height * 2;
      let iter = 0;

      do {
        const key = `${cx},${cy}`;
        if (seen.has(key) && iter > 4) break;
        seen.add(key);
        points.push({ x: cx, y: cy });

        // Turn rules: at each boundary pixel, try to keep ink on right
        // Try: right of current direction first, then forward, then left
        const rightDir = (dir + 2) % 8; // 90° right turn (step of 2 in 8-dirs)
        const fwdDir = dir;
        const leftDir = (dir + 6) % 8; // 90° left turn

        const RX = [1, 1, 0, -1, -1, -1,  0,  1]; // same as DX above
        const RY = [0, 1, 1,  1,  0, -1, -1, -1];

        let moved = false;
        for (const d of [rightDir, fwdDir, leftDir, (dir + 4) % 8]) {
          const nx = cx + RX[d], ny = cy + RY[d];
          if (get(nx, ny)) { cx = nx; cy = ny; dir = d; moved = true; break; }
        }
        if (!moved) break;

        iter++;
      } while (iter < maxIter && !(cx === startX && cy === startY && iter > 2));

      // Convert pixel-center points to pixel-corner polygon
      return ContourWalker._pixelCornersFromCenters(points);
    }

    static _pixelCornersFromCenters(centers) {
      // Convert list of pixel (x,y) → closed outline polygon
      // using the "follow the boundary" approach:
      // Each pixel contributes its 4 corners; we merge shared edges.
      if (centers.length === 0) return [];
      const pixSet = new Set(centers.map(p => `${p.x},${p.y}`));
      const has = (x, y) => pixSet.has(`${x},${y}`);

      // For each center, generate the outline segments on exposed sides
      const segs = [];
      for (const { x, y } of centers) {
        // Top edge exposed?
        if (!has(x, y - 1)) segs.push([x, y, x + 1, y]);
        // Bottom edge exposed?
        if (!has(x, y + 1)) segs.push([x + 1, y + 1, x, y + 1]);
        // Left edge exposed?
        if (!has(x - 1, y)) segs.push([x, y + 1, x, y]);
        // Right edge exposed?
        if (!has(x + 1, y)) segs.push([x + 1, y, x + 1, y + 1]);
      }

      if (segs.length === 0) return [];

      // Chain segments into a polygon
      const endMap = new Map();
      for (const s of segs) {
        const k = `${s[0]},${s[1]}`;
        if (!endMap.has(k)) endMap.set(k, []);
        endMap.get(k).push(s);
      }

      const polygon = [];
      let cur = segs[0];
      const used = new Set();
      let safety = 0;

      do {
        polygon.push({ x: cur[0], y: cur[1] });
        used.add(cur);
        const nextKey = `${cur[2]},${cur[3]}`;
        const candidates = endMap.get(nextKey) || [];
        cur = candidates.find(s => !used.has(s));
        safety++;
      } while (cur && safety < segs.length + 2);

      return polygon;
    }

    static _signedArea(points) {
      let area = 0;
      const n = points.length;
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;
        area += points[i].x * points[j].y;
        area -= points[j].x * points[i].y;
      }
      return area / 2;
    }
  }

  // ─────────────────────────────────────────────
  //  SECTION 4 — Coordinate Mapper
  //  Scales pixel coords → Font Units + Y-flip
  // ─────────────────────────────────────────────

  class CoordMapper {
    /**
     * @param {number} imgWidth   source image width in pixels
     * @param {number} imgHeight  source image height in pixels
     * @param {number} upm        Units Per Em (default 1000)
     * @param {number} ascender   ascender in font units (default 800)
     * @param {number} descender  descender in font units (default -200)
     */
    constructor(imgWidth, imgHeight, upm = 1000, ascender = 800, descender = -200) {
      this.imgWidth = imgWidth;
      this.imgHeight = imgHeight;
      this.upm = upm;
      this.ascender = ascender;
      this.descender = descender;
      this.scaleX = upm / imgWidth;
      this.scaleY = (ascender - descender) / imgHeight;
    }

    // Convert a single point
    map(x, y) {
      return {
        x: Math.round(x * this.scaleX),
        // Flip Y: in image coords 0=top, in font coords 0=baseline (descender)
        y: Math.round(this.ascender - y * this.scaleY)
      };
    }

    // Map an entire contour
    mapContour(contour) {
      return {
        points: contour.points.map(p => this.map(p.x, p.y)),
        isHole: contour.isHole
      };
    }
  }

  // ─────────────────────────────────────────────
  //  SECTION 5 — OTF/TTF Binary Writer
  //  Writes a valid .otf (CFF-based) or .ttf (glyf-based)
  //  file from scratch. No libraries. Pure spec implementation.
  // ─────────────────────────────────────────────

  class OTFWriter {
    /**
     * Build a minimal but valid OTF font file.
     *
     * OTF internal structure:
     *   Offset Table → Table Directory → [head, hhea, maxp, OS/2, name, cmap, post, CFF]
     *
     * We implement CFF (Compact Font Format) outlines because:
     *  1. CFF supports arbitrary polygons without quadratic Beziers
     *  2. Smaller file than glyf table for many simple shapes
     *  3. Better for pixel-art (no curve rounding required)
     *
     * @param {object[]} glyphs  Array of { name, unicode, advanceWidth, contours }
     *   contours: array of { points: [{x,y}], isHole }
     * @param {object} meta  Font metadata
     */
    static build(glyphs, meta = {}) {
      const {
        familyName = 'PixelTraceFont',
        styleName  = 'Regular',
        upm        = 1000,
        ascender   = 800,
        descender  = -200,
      } = meta;

      // Build each table as a BinWriter
      const tables = {};

      tables['head'] = OTFWriter._buildHead(upm, ascender, descender);
      tables['hhea'] = OTFWriter._buildHhea(upm, ascender, descender, glyphs);
      tables['maxp'] = OTFWriter._buildMaxp(glyphs.length + 1);
      tables['OS/2'] = OTFWriter._buildOS2(upm, ascender, descender);
      tables['name'] = OTFWriter._buildName(familyName, styleName);
      tables['cmap'] = OTFWriter._buildCmap(glyphs);
      tables['post'] = OTFWriter._buildPost();
      tables['hmtx'] = OTFWriter._buildHmtx(glyphs);
      tables['CFF '] = OTFWriter._buildCFF(glyphs, meta);

      return OTFWriter._assemble(tables);
    }

    static _assemble(tables) {
      const tableNames = Object.keys(tables).sort();
      const numTables = tableNames.length;
      const searchRange = Math.pow(2, Math.floor(Math.log2(numTables))) * 16;
      const entrySelector = Math.floor(Math.log2(Math.pow(2, Math.floor(Math.log2(numTables)))));
      const rangeShift = numTables * 16 - searchRange;

      // Offset Table (12 bytes) + Table Records (16 bytes each)
      const headerSize = 12 + numTables * 16;
      let currentOffset = headerSize;

      // First pass: compute offsets
      const builtTables = [];
      for (const name of tableNames) {
        const data = tables[name].build();
        const padded = new Uint8Array(Math.ceil(data.length / 4) * 4);
        padded.set(data);
        builtTables.push({ name, data, padded, offset: currentOffset, checksum: checksum(padded) });
        currentOffset += padded.length;
      }

      const w = new BinWriter();

      // OTF signature: 'OTTO' for CFF-based OTF
      w.tag('OTTO');
      w.u16(numTables);
      w.u16(searchRange);
      w.u16(entrySelector);
      w.u16(rangeShift);

      // Table records
      for (const t of builtTables) {
        w.tag(t.name);
        w.u32(t.checksum);
        w.u32(t.offset);
        w.u32(t.data.length);
      }

      // Table data
      for (const t of builtTables) w.bytes(t.padded);

      // Fix head.checkSumAdjustment
      const finalData = w.build();
      const total = checksum(finalData);
      const adj = (0xB1B0AFBA - total) >>> 0;
      const headRecord = builtTables.find(t => t.name === 'head');
      if (headRecord) {
        const dv = new DataView(finalData.buffer);
        dv.setUint32(headRecord.offset + 8, adj, false);
      }

      return finalData.buffer;
    }

    // ── Table: head ──
    static _buildHead(upm, asc, desc) {
      const w = new BinWriter();
      w.fixed(1.0);       // version
      w.fixed(1.0);       // fontRevision
      w.u32(0);           // checkSumAdjustment (filled later)
      w.u32(0x5F0F3CF5);  // magicNumber
      w.u16(0x000B);      // flags
      w.u16(upm);         // unitsPerEm
      // created / modified (8 bytes each, use 0)
      for (let i = 0; i < 16; i++) w.u8(0);
      w.i16(-upm);        // xMin (conservative)
      w.i16(desc);        // yMin
      w.i16(upm);         // xMax
      w.i16(asc);         // yMax
      w.u16(0);           // macStyle
      w.u16(8);           // lowestRecPPEM
      w.i16(2);           // fontDirectionHint (deprecated)
      w.i16(0);           // indexToLocFormat (0 = short, CFF doesn't use)
      w.i16(0);           // glyphDataFormat
      return w;
    }

    // ── Table: hhea ──
    static _buildHhea(upm, asc, desc, glyphs) {
      const maxAW = glyphs.reduce((m, g) => Math.max(m, g.advanceWidth || upm), upm);
      const w = new BinWriter();
      w.fixed(1.0);  // version
      w.i16(asc);    // ascender
      w.i16(desc);   // descender
      w.i16(0);      // lineGap
      w.u16(maxAW);  // advanceWidthMax
      w.i16(0);      // minLeftSideBearing
      w.i16(0);      // minRightSideBearing
      w.i16(upm);    // xMaxExtent
      w.i16(1);      // caretSlopeRise
      w.i16(0);      // caretSlopeRun
      w.i16(0);      // caretOffset
      w.i16(0); w.i16(0); w.i16(0); w.i16(0); // reserved
      w.i16(0);      // metricDataFormat
      w.u16(glyphs.length + 1); // numberOfHMetrics
      return w;
    }

    // ── Table: maxp ──
    static _buildMaxp(numGlyphs) {
      const w = new BinWriter();
      w.fixed(0.5);       // version (0.5 = CFF)
      w.u16(numGlyphs);   // numGlyphs
      return w;
    }

    // ── Table: OS/2 ──
    static _buildOS2(upm, asc, desc) {
      const w = new BinWriter();
      w.u16(4);       // version
      w.i16(500);     // xAvgCharWidth
      w.u16(400);     // usWeightClass (normal)
      w.u16(5);       // usWidthClass (normal)
      w.u16(0);       // fsType
      w.i16(upm/2);   // ySubscriptXSize
      w.i16(upm/2);   // ySubscriptYSize
      w.i16(0);       // ySubscriptXOffset
      w.i16(upm/4);   // ySubscriptYOffset
      w.i16(upm/2);   // ySuperscriptXSize
      w.i16(upm/2);   // ySuperscriptYSize
      w.i16(0);       // ySuperscriptXOffset
      w.i16(upm/4);   // ySuperscriptYOffset
      w.i16(upm/10);  // yStrikeoutSize
      w.i16(asc/3);   // yStrikeoutPosition
      w.i16(0);       // sFamilyClass
      // panose (10 bytes)
      const panose = [2,4,5,2,5,4,4,2,2,4];
      for (const v of panose) w.u8(v);
      // ulUnicodeRange (128 bits)
      w.u32(0x00000001); w.u32(0); w.u32(0); w.u32(0);
      w.tag('    ');    // achVendID
      w.u16(0x0040);   // fsSelection (REGULAR)
      w.u16(0x0020);   // usFirstCharIndex (space)
      w.u16(0xFFFD);   // usLastCharIndex
      w.i16(asc);      // sTypoAscender
      w.i16(desc);     // sTypoDescender
      w.i16(0);        // sTypoLineGap
      w.u16(asc);      // usWinAscent
      w.u16(-desc);    // usWinDescent (positive)
      // ulCodePageRange (64 bits)
      w.u32(0x00000001); w.u32(0);
      w.i16(asc * 0.7);  // sxHeight
      w.i16(asc * 0.7);  // sCapHeight
      w.u16(0);          // usDefaultChar
      w.u16(0x0020);     // usBreakChar (space)
      w.u16(3);          // usMaxContext
      return w;
    }

    // ── Table: name ──
    static _buildName(familyName, styleName) {
      const enc = s => new TextEncoder().encode(s);

      const records = [
        { platformID: 3, encodingID: 1, languageID: 0x0409, nameID: 1, str: familyName },
        { platformID: 3, encodingID: 1, languageID: 0x0409, nameID: 2, str: styleName },
        { platformID: 3, encodingID: 1, languageID: 0x0409, nameID: 3, str: `${familyName}-${styleName}` },
        { platformID: 3, encodingID: 1, languageID: 0x0409, nameID: 4, str: `${familyName} ${styleName}` },
        { platformID: 3, encodingID: 1, languageID: 0x0409, nameID: 5, str: 'Version 1.0' },
        { platformID: 3, encodingID: 1, languageID: 0x0409, nameID: 6, str: `${familyName}-${styleName}` },
      ];

      // Encode all strings as UTF-16BE
      const strBufs = records.map(r => {
        const bytes = enc(r.str);
        // Convert to UTF-16BE
        const buf = new Uint8Array(bytes.length * 2);
        for (let i = 0; i < bytes.length; i++) { buf[i*2] = 0; buf[i*2+1] = bytes[i]; }
        return buf;
      });

      const storageOffset = 6 + records.length * 12;
      const w = new BinWriter();
      w.u16(0);                  // format
      w.u16(records.length);    // count
      w.u16(storageOffset);     // stringOffset

      let offset = 0;
      for (let i = 0; i < records.length; i++) {
        const r = records[i];
        w.u16(r.platformID);
        w.u16(r.encodingID);
        w.u16(r.languageID);
        w.u16(r.nameID);
        w.u16(strBufs[i].length);
        w.u16(offset);
        offset += strBufs[i].length;
      }
      for (const buf of strBufs) w.bytes(buf);

      return w;
    }

    // ── Table: cmap ──
    static _buildCmap(glyphs) {
      // Format 4 (BMP Unicode)
      const pairs = glyphs
        .filter(g => g.unicode)
        .map((g, i) => ({ code: g.unicode, gid: i + 1 }))
        .sort((a, b) => a.code - b.code);

      // Build segments
      const segments = [];
      let i = 0;
      while (i < pairs.length) {
        let j = i;
        while (j + 1 < pairs.length && pairs[j+1].code === pairs[j].code + 1) j++;
        segments.push({
          startCode: pairs[i].code,
          endCode: pairs[j].code,
          startGID: pairs[i].gid
        });
        i = j + 1;
      }
      segments.push({ startCode: 0xFFFF, endCode: 0xFFFF, startGID: 0 }); // terminal

      const segCount = segments.length;
      const searchRange = Math.pow(2, Math.floor(Math.log2(segCount))) * 2;
      const entrySelector = Math.floor(Math.log2(Math.pow(2, Math.floor(Math.log2(segCount)))));
      const rangeShift = segCount * 2 - searchRange;

      const fmt4 = new BinWriter();
      fmt4.u16(4);         // format
      const lengthPos = fmt4.length;
      fmt4.u16(0);         // length (placeholder)
      fmt4.u16(0);         // language
      fmt4.u16(segCount * 2); // segCountX2
      fmt4.u16(searchRange);
      fmt4.u16(entrySelector);
      fmt4.u16(rangeShift);
      for (const s of segments) fmt4.u16(s.endCode);
      fmt4.u16(0); // reservedPad
      for (const s of segments) fmt4.u16(s.startCode);
      for (const s of segments) {
        // idDelta: gid - startCode (so lookup = startCode + idDelta = gid)
        fmt4.i16(s.startCode === 0xFFFF ? 1 : (s.startGID - s.startCode));
      }
      for (const s of segments) fmt4.u16(0); // idRangeOffset (0 = use delta)

      // Fix length
      const fmtData = fmt4.build();
      new DataView(fmtData.buffer).setUint16(2, fmtData.length, false);

      const w = new BinWriter();
      w.u16(0);   // version
      w.u16(1);   // numTables
      // encoding record: platform 3, encoding 1 (Windows Unicode BMP)
      w.u16(3); w.u16(1); w.u32(4); // offset = 4 bytes (after this record's u32)
      w.bytes(fmtData);
      return w;
    }

    // ── Table: post ──
    static _buildPost() {
      const w = new BinWriter();
      w.fixed(3.0);  // version 3.0 (no glyph names stored)
      w.fixed(0.0);  // italicAngle
      w.i16(-200);   // underlinePosition
      w.i16(50);     // underlineThickness
      w.u32(0);      // isFixedPitch
      w.u32(0); w.u32(0); w.u32(0); w.u32(0); // mem usage (all 0)
      return w;
    }

    // ── Table: hmtx ──
    static _buildHmtx(glyphs) {
      const w = new BinWriter();
      // .notdef
      w.u16(500); w.i16(0);
      for (const g of glyphs) {
        w.u16(g.advanceWidth || 1000);
        w.i16(0); // lsb
      }
      return w;
    }

    // ── Table: CFF  ──
    static _buildCFF(glyphs, meta) {
      const { familyName = 'PixelTraceFont', upm = 1000, ascender = 800, descender = -200 } = meta;

      // CFF is complex — we implement the minimum required subset:
      // Header → Name INDEX → Top DICT INDEX → String INDEX → Global Subr INDEX
      //       → Charstrings INDEX

      const enc = s => new TextEncoder().encode(s);

      // Helper: CFF integer encoding
      const encInt = (n) => {
        if (n >= -107 && n <= 107) return [n + 139];
        if (n >= 108 && n <= 1131) { n -= 108; return [247 + (n >> 8), n & 0xFF]; }
        if (n >= -1131 && n <= -108) { n = -n - 108; return [251 + (n >> 8), n & 0xFF]; }
        if (n >= -32768 && n <= 32767) return [28, (n >> 8) & 0xFF, n & 0xFF];
        return [29, (n >> 24)&0xFF, (n>>16)&0xFF, (n>>8)&0xFF, n&0xFF];
      };

      // Build charstrings (Type 2 charstrings)
      const charstrings = [
        // .notdef: empty glyph with advanceWidth
        new Uint8Array([...encInt(500), 14]) // endchar
      ];

      for (const g of glyphs) {
        charstrings.push(OTFWriter._buildCharstring(g));
      }

      // Build CFF INDEX structure
      const buildINDEX = (items) => {
        if (items.length === 0) { const w = new BinWriter(); w.u16(0); return w.build(); }
        const w = new BinWriter();
        w.u16(items.length); // count
        // Determine offSize
        let totalLen = 1;
        for (const item of items) totalLen += item.length;
        const offSize = totalLen < 256 ? 1 : totalLen < 65536 ? 2 : 3;
        w.u8(offSize);

        // Offsets (1-indexed)
        let off = 1;
        const writeOff = (v) => {
          if (offSize === 1) w.u8(v);
          else if (offSize === 2) w.u16(v);
          else { w.u8(v >> 16); w.u16(v & 0xFFFF); }
        };
        writeOff(off);
        for (const item of items) { off += item.length; writeOff(off); }
        for (const item of items) w.bytes(item);
        return w.build();
      };

      // CFF String INDEX (strings beyond the standard CFF strings)
      // Standard CFF has 391 predefined strings (SID 0-390)
      // Our custom strings start at SID 391
      const customStrings = [familyName, 'Regular', '.notdef'];
      for (const g of glyphs) if (g.name) customStrings.push(g.name);

      // Top DICT
      const topDict = new BinWriter();
      // version SID (391 = first custom string = 0)
      // We encode key DICT entries:
      // FullName (SID), FamilyName (SID)
      // UniqueID (ignored), FontBBox, charset offset, Encoding offset
      // Private DICT size+offset, CharStrings offset

      // CFF Top DICT operators
      const nameIdx = 391; // index into custom strings

      // FontBBox [-upm, desc, upm, asc]
      topDict.bytes(encInt(-upm));
      topDict.bytes(encInt(descender));
      topDict.bytes(encInt(upm));
      topDict.bytes(encInt(ascender));
      topDict.u8(5); // FontBBox operator

      // We'll fill these offsets after computing sizes
      // Use placeholder bytes and fix up later — simplified approach:
      // encode everything in order and fix offsets

      const strINDEX  = buildINDEX(customStrings.map(s => enc(s)));
      const gSubrINDEX = buildINDEX([]); // no global subrs
      const charINDEX = buildINDEX(charstrings);

      // Charset (format 2: ranges)
      const charsetData = OTFWriter._buildCharset(glyphs);

      // Private DICT (minimal: defaultWidthX, nominalWidthX)
      const privateDict = new BinWriter();
      privateDict.bytes(encInt(0)); privateDict.u8(20);   // defaultWidthX
      privateDict.bytes(encInt(0)); privateDict.u8(21);   // nominalWidthX
      const privateDictData = privateDict.build();

      // Now compute offsets
      // CFF layout:
      // [Header 4] [Name INDEX] [Top DICT INDEX] [String INDEX] [Global Subr INDEX]
      // [Charset] [Charstrings INDEX] [Private DICT]

      const nameINDEX  = buildINDEX([enc(familyName)]);
      const topDictPlaceholder = new Uint8Array(80); // we'll rebuild

      // Compute actual offsets
      const headerSize = 4;
      const nameINDEXOff = headerSize;
      const topDictINDEXOff = nameINDEXOff + nameINDEX.length;

      // Build real Top DICT with correct offsets
      // We'll iterate: estimate, build, finalize
      let charsetOff = 0, charstrOff = 0, privateOff = 0;

      const buildTopDict = (csOff, charstrOff_, privOff) => {
        const td = new BinWriter();
        td.bytes(encInt(-upm)); td.bytes(encInt(descender));
        td.bytes(encInt(upm));  td.bytes(encInt(ascender));
        td.u8(5); // FontBBox

        td.bytes(encInt(csOff));   td.u8(15); // charset
        td.bytes(encInt(charstrOff_)); td.u8(17); // CharStrings
        td.bytes(encInt(privateDictData.length));
        td.bytes(encInt(privOff));
        td.u8(18); // Private

        return td.build();
      };

      // Two-pass to resolve offsets
      for (let pass = 0; pass < 2; pass++) {
        const topDictData = buildTopDict(charsetOff, charstrOff, privateOff);
        const topDictINDEX = buildINDEX([topDictData]);
        const strINDEXOff = topDictINDEXOff + topDictINDEX.length;
        const gSubrINDEXOff = strINDEXOff + strINDEX.length;
        charsetOff = gSubrINDEXOff + gSubrINDEX.length;
        charstrOff = charsetOff + charsetData.length;
        privateOff = charstrOff + charINDEX.length;
      }

      const topDictDataFinal = buildTopDict(charsetOff, charstrOff, privateOff);
      const topDictINDEXFinal = buildINDEX([topDictDataFinal]);

      // Assemble CFF
      const cff = new BinWriter();
      // Header
      cff.u8(1); // major
      cff.u8(0); // minor
      cff.u8(4); // hdrSize
      cff.u8(4); // offSize (global, used for Name INDEX internal offsets)

      cff.bytes(nameINDEX);
      cff.bytes(topDictINDEXFinal);
      cff.bytes(strINDEX);
      cff.bytes(gSubrINDEX);
      cff.bytes(charsetData);
      cff.bytes(charINDEX);
      cff.bytes(privateDictData);

      return cff;
    }

    static _buildCharset(glyphs) {
      // Format 0: one SID per glyph (including .notdef = SID 0)
      const w = new BinWriter();
      w.u8(0); // format 0
      // .notdef is implicit, start from glyph 1
      for (let i = 0; i < glyphs.length; i++) {
        w.u16(i + 391 + 3); // SID in custom string space
      }
      return w.build();
    }

    static _buildCharstring(glyph) {
      // Type 2 charstring for the glyph
      // Encodes: [advanceWidth] subpath1 subpath2 ... endchar
      const cs = new BinWriter();
      const encInt = (n) => {
        const b = [];
        n = Math.round(n);
        if (n >= -107 && n <= 107)  { b.push(n + 139); }
        else if (n >= 108 && n <= 1131)  { const v = n-108; b.push(247+(v>>8), v&0xFF); }
        else if (n >= -1131 && n <= -108) { const v = -n-108; b.push(251+(v>>8), v&0xFF); }
        else if (n >= -32768 && n <= 32767) { b.push(28, (n>>8)&0xFF, n&0xFF); }
        else { b.push(29, (n>>24)&0xFF, (n>>16)&0xFF, (n>>8)&0xFF, n&0xFF); }
        return b;
      };

      // Encode advance width (implicit if == defaultWidthX, but we encode it explicitly)
      cs.bytes(encInt(glyph.advanceWidth || 1000));

      if (!glyph.contours || glyph.contours.length === 0) {
        cs.u8(14); // endchar
        return cs.build();
      }

      for (const contour of glyph.contours) {
        const pts = contour.points;
        if (pts.length < 2) continue;

        // moveto first point
        cs.bytes(encInt(pts[0].x));
        cs.bytes(encInt(pts[0].y));
        cs.u8(21); // rmoveto (absolute — we convert to relative below)

        // Actually Type 2 uses relative coords. Rebuild:
        // We need to re-encode using relative coordinates.
        // This placeholder uses absolute coords via the rmoveto trick — 
        // for a proper implementation, convert to relative:
      }

      // Rebuild using relative coords (correct approach)
      const cs2 = new BinWriter();
      cs2.bytes(encInt(glyph.advanceWidth || 1000));

      let penX = 0, penY = 0;
      let firstContour = true;

      for (const contour of (glyph.contours || [])) {
        const pts = contour.points;
        if (pts.length < 2) continue;

        // moveto
        const dx0 = pts[0].x - penX;
        const dy0 = pts[0].y - penY;
        cs2.bytes(encInt(dx0));
        cs2.bytes(encInt(dy0));
        cs2.u8(21); // rmoveto
        penX = pts[0].x; penY = pts[0].y;

        // lineto sequence
        for (let i = 1; i < pts.length; i++) {
          const dx = pts[i].x - penX;
          const dy = pts[i].y - penY;
          cs2.bytes(encInt(dx));
          cs2.bytes(encInt(dy));
          cs2.u8(5); // rlineto
          penX = pts[i].x; penY = pts[i].y;
        }

        // Close path (back to first point)
        cs2.bytes(encInt(pts[0].x - penX));
        cs2.bytes(encInt(pts[0].y - penY));
        cs2.u8(5); // rlineto (close)
        penX = pts[0].x; penY = pts[0].y;
      }

      cs2.u8(14); // endchar
      return cs2.build();
    }
  }

  // ─────────────────────────────────────────────
  //  SECTION 6 — Public API (PixelTraceZero)
  // ─────────────────────────────────────────────

  return {

    /**
     * Convert an image file to a font glyph and return ArrayBuffer.
     *
     * @param {File|Blob|HTMLImageElement|HTMLCanvasElement|string} source
     *   - File/Blob: image file (PNG, JPG, SVG, etc.)
     *   - HTMLImageElement: loaded image
     *   - HTMLCanvasElement: canvas with drawn content
     *   - string: SVG markup string
     * @param {object} opts
     *   unicode: char code of the glyph (default: 65 = 'A')
     *   glyphName: string name (default: 'glyph0')
     *   targetSize: rasterization size in pixels (default: 128)
     *   threshold: darkness threshold 0-255 (default: 128)
     *   invert: treat light pixels as ink (default: false)
     *   dilate: morphological dilation passes (default: 1)
     *   upm: units per em (default: 1000)
     *   ascender: ascender (default: 800)
     *   descender: descender (default: -200)
     *   familyName: font family name
     *   styleName: font style name
     * @returns {Promise<ArrayBuffer>} OTF font binary
     */
    async imageToFont(source, opts = {}) {
      const {
        unicode = 65,
        glyphName = 'glyph0',
        targetSize = 128,
        threshold = 128,
        invert = false,
        dilate = 1,
        upm = 1000,
        ascender = 800,
        descender = -200,
        familyName = 'PixelTraceFont',
        styleName = 'Regular',
      } = opts;

      // Step 1: Rasterize source
      let grid;
      if (typeof source === 'string') {
        grid = await GridAnalyzer.fromSVG(source, targetSize, { threshold, invert, dilate });
      } else if (source instanceof File || source instanceof Blob) {
        grid = await GridAnalyzer.fromFile(source, targetSize, { threshold, invert, dilate });
      } else if (source instanceof HTMLImageElement) {
        grid = GridAnalyzer.fromImage(source, targetSize, { threshold, invert, dilate });
      } else if (source instanceof HTMLCanvasElement) {
        grid = GridAnalyzer.fromCanvas(source, { threshold, invert, dilate });
      } else {
        throw new Error('PixelTraceZero: unsupported source type');
      }

      // Step 2: Trace contours
      const contours = ContourWalker.trace(grid);

      // Step 3: Map to font coordinates
      const mapper = new CoordMapper(grid.width, grid.height, upm, ascender, descender);
      const mappedContours = contours.map(c => mapper.mapContour(c));

      // Step 4: Build font
      const glyphs = [{
        name: glyphName,
        unicode,
        advanceWidth: upm,
        contours: mappedContours,
      }];

      const fontBuffer = OTFWriter.build(glyphs, { familyName, styleName, upm, ascender, descender });
      return fontBuffer;
    },

    /**
     * Build a complete font from multiple glyphs.
     *
     * @param {Array<{source, unicode, glyphName}>} glyphDefs
     * @param {object} opts  (same as imageToFont, minus per-glyph opts)
     * @returns {Promise<ArrayBuffer>}
     */
    async buildFont(glyphDefs, opts = {}) {
      const {
        targetSize = 128,
        threshold = 128,
        invert = false,
        dilate = 1,
        upm = 1000,
        ascender = 800,
        descender = -200,
        familyName = 'PixelTraceFont',
        styleName = 'Regular',
      } = opts;

      const mapper = new CoordMapper(targetSize, targetSize, upm, ascender, descender);
      const glyphs = [];

      for (const def of glyphDefs) {
        let grid;
        const src = def.source;
        const pOpts = { threshold, invert, dilate };

        if (typeof src === 'string') {
          grid = await GridAnalyzer.fromSVG(src, targetSize, pOpts);
        } else if (src instanceof File || src instanceof Blob) {
          grid = await GridAnalyzer.fromFile(src, targetSize, pOpts);
        } else if (src instanceof HTMLImageElement) {
          grid = GridAnalyzer.fromImage(src, targetSize, pOpts);
        } else if (src instanceof HTMLCanvasElement) {
          grid = GridAnalyzer.fromCanvas(src, pOpts);
        } else if (Array.isArray(src)) {
          // 2D pixel matrix
          grid = GridAnalyzer.fromMatrix(src);
        } else {
          throw new Error(`PixelTraceZero: unsupported source for glyph "${def.glyphName}"`);
        }

        const contours = ContourWalker.trace(grid);
        const m2 = new CoordMapper(grid.width, grid.height, upm, ascender, descender);
        glyphs.push({
          name: def.glyphName || `glyph_${def.unicode}`,
          unicode: def.unicode,
          advanceWidth: upm,
          contours: contours.map(c => m2.mapContour(c)),
        });
      }

      return OTFWriter.build(glyphs, { familyName, styleName, upm, ascender, descender });
    },

    /**
     * Build a pixel-art font directly from 2D binary matrices.
     * Perfect for custom pixel fonts with guaranteed pixel-perfect output.
     *
     * @param {Array<{matrix: number[][], unicode: number, glyphName: string}>} pixelGlyphs
     * @param {object} opts
     * @returns {ArrayBuffer}
     */
    buildPixelFont(pixelGlyphs, opts = {}) {
      const {
        upm = 1000, ascender = 800, descender = -200,
        familyName = 'PixelTraceFont', styleName = 'Regular',
      } = opts;

      const glyphs = [];
      for (const pg of pixelGlyphs) {
        const grid = GridAnalyzer.fromMatrix(pg.matrix);
        const contours = ContourWalker.trace(grid);
        const mapper = new CoordMapper(grid.width, grid.height, upm, ascender, descender);
        glyphs.push({
          name: pg.glyphName || `glyph_${pg.unicode}`,
          unicode: pg.unicode,
          advanceWidth: upm,
          contours: contours.map(c => mapper.mapContour(c)),
        });
      }
      return OTFWriter.build(glyphs, { familyName, styleName, upm, ascender, descender });
    },

    /**
     * Save an ArrayBuffer as a .otf file download in the browser.
     */
    download(buffer, filename = 'PixelTraceFont.otf') {
      const blob = new Blob([buffer], { type: 'font/otf' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url; a.download = filename;
      document.body.appendChild(a); a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    },

    /**
     * Preview the generated font in the browser using @font-face.
     * Returns a cleanup function.
     *
     * @param {ArrayBuffer} buffer
     * @param {string} previewText  text to render
     * @param {HTMLElement} container  where to inject the preview
     * @param {string} fontName  CSS font-family name
     * @returns {function} cleanup
     */
    preview(buffer, previewText, container, fontName = 'PTZPreview') {
      const blob = new Blob([buffer], { type: 'font/otf' });
      const url = URL.createObjectURL(blob);
      const style = document.createElement('style');
      style.textContent = `@font-face { font-family: '${fontName}'; src: url('${url}') format('opentype'); }`;
      document.head.appendChild(style);

      const el = document.createElement('div');
      el.style.fontFamily = `'${fontName}', monospace`;
      el.style.fontSize = '72px';
      el.style.lineHeight = '1';
      el.textContent = previewText;
      container.appendChild(el);

      return () => {
        document.head.removeChild(style);
        container.removeChild(el);
        URL.revokeObjectURL(url);
      };
    },

    // Expose internals for advanced usage
    GridAnalyzer,
    ContourWalker,
    CoordMapper,
    OTFWriter,
  };
})();


// ES Module export — compatible with Lovable / Vite / React
export default PixelTraceZero;
