/**
 * Automatic pair kerning from horizontal ink profiles.
 * For each pair (L, R) we find the tightest horizontal gap across shared
 * scanlines and move the pair so that gap matches a reference pair (HH).
 */
import opentype from 'opentype.js';
import { splitContours } from '../normalization/pathGeometry';
import { flattenContour } from '../normalization/unionOverlap';

export interface KernPair { left: number; right: number; value: number }

const Y_MIN = -220, Y_MAX = 820, ROWS = 52;

interface Profile { index: number; ch: string; left: number[]; right: number[] }

function profile(glyph: any, index: number): Profile | null {
  const path: opentype.Path = glyph.path;
  if (!path?.commands?.length) return null;
  const rings = splitContours(path).map(flattenContour).filter(r => r.length >= 3);
  if (!rings.length) return null;
  const adv = glyph.advanceWidth ?? 0;
  const left: number[] = [], right: number[] = [];
  let any = false;
  for (let r = 0; r < ROWS; r++) {
    const y = Y_MIN + ((r + 0.5) / ROWS) * (Y_MAX - Y_MIN);
    let minX = Infinity, maxX = -Infinity;
    for (const ring of rings) {
      for (let j = 0; j < ring.length; j++) {
        const a = ring[j], b = ring[(j + 1) % ring.length];
        if (a.y === b.y || y < Math.min(a.y, b.y) || y > Math.max(a.y, b.y)) continue;
        const x = a.x + ((y - a.y) / (b.y - a.y)) * (b.x - a.x);
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
      }
    }
    if (Number.isFinite(minX)) { any = true; left.push(minX); right.push(adv - maxX); }
    else { left.push(NaN); right.push(NaN); }
  }
  return any ? { index, ch: String.fromCodePoint(glyph.unicode), left, right } : null;
}

function gap(L: Profile, R: Profile): number | null {
  let best = Infinity;
  for (let r = 0; r < ROWS; r++) {
    // allow a one-row tolerance so thin diagonals still meet
    for (const rr of [r - 1, r, r + 1]) {
      if (rr < 0 || rr >= ROWS) continue;
      const a = L.right[r], b = R.left[rr];
      if (Number.isFinite(a) && Number.isFinite(b)) best = Math.min(best, a + b);
    }
  }
  return Number.isFinite(best) ? best : null;
}

const isLatin = (u: number) => u > 32 && u < 0x0250;

/** strength 0..1 */
export function computeKerning(font: opentype.Font, strength: number): KernPair[] {
  if (!(strength > 0)) return [];
  const profiles: Profile[] = [];
  for (let i = 0; i < font.glyphs.length; i++) {
    const g: any = font.glyphs.get(i);
    if (typeof g.unicode !== 'number' || !isLatin(g.unicode)) continue;
    const p = profile(g, i);
    if (p) profiles.push(p);
  }
  if (profiles.length < 2) return [];

  const H = profiles.find(p => p.ch === 'H') ?? profiles.find(p => p.ch === 'n');
  const gaps: number[] = [];
  const all: Array<[Profile, Profile, number]> = [];
  for (const L of profiles) for (const R of profiles) {
    const g = gap(L, R);
    if (g !== null) { all.push([L, R, g]); gaps.push(g); }
  }
  let ref = H ? gap(H, H) : null;
  if (ref === null) { gaps.sort((a, b) => a - b); ref = gaps[Math.floor(gaps.length / 2)] ?? 0; }

  const pairs: KernPair[] = [];
  for (const [L, R, g] of all) {
    // Open shapes (A/V, T/o) have huge gaps; only reclaim part of it.
    let v = (ref - g) * strength * 0.7;
    v = Math.max(-150, Math.min(60, v));
    v = Math.round(v);
    if (Math.abs(v) >= 8) pairs.push({ left: L.index, right: R.index, value: v });
  }
  pairs.sort((a, b) => Math.abs(b.value) - Math.abs(a.value));
  return pairs.slice(0, 10000);
}

export function applyKerningToFont(font: opentype.Font, pairs: KernPair[]) {
  const kp: Record<string, number> = {};
  for (const p of pairs) kp[`${p.left},${p.right}`] = p.value;
  (font as any).kerningPairs = kp;
}
