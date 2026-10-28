/**
 * Insert (or replace) a classic `kern` format-0 table in an sfnt buffer.
 * opentype.js 1.3.4 cannot write kerning, so we patch the binary ourselves
 * and recompute every table checksum plus head.checkSumAdjustment.
 */
import type { KernPair } from './autoKern';

function checksum(bytes: Uint8Array): number {
  let sum = 0;
  const n = Math.ceil(bytes.length / 4);
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    const v = ((bytes[o] ?? 0) << 24) | ((bytes[o + 1] ?? 0) << 16) | ((bytes[o + 2] ?? 0) << 8) | (bytes[o + 3] ?? 0);
    sum = (sum + (v >>> 0)) >>> 0;
  }
  return sum;
}

function buildKern(pairs: KernPair[]): Uint8Array {
  const sorted = [...pairs].sort((a, b) => a.left - b.left || a.right - b.right);
  const n = sorted.length;
  const len = 4 + 14 + n * 6;
  const buf = new Uint8Array(len);
  const dv = new DataView(buf.buffer);
  dv.setUint16(0, 0); dv.setUint16(2, 1);
  dv.setUint16(4, 0); dv.setUint16(6, 14 + n * 6); dv.setUint16(8, 0x0001);
  let es = 0; while ((1 << (es + 1)) <= n) es++;
  const sr = (1 << es) * 6;
  dv.setUint16(10, n); dv.setUint16(12, sr); dv.setUint16(14, es); dv.setUint16(16, n * 6 - sr);
  sorted.forEach((p, i) => {
    const o = 18 + i * 6;
    dv.setUint16(o, p.left); dv.setUint16(o + 2, p.right); dv.setInt16(o + 4, p.value);
  });
  return buf;
}

export function insertKernTable(input: ArrayBuffer, pairs: KernPair[]): ArrayBuffer {
  if (!pairs.length) return input;
  const src = new DataView(input);
  const sfntVersion = src.getUint32(0);
  const num = src.getUint16(4);
  const tables: Array<{ tag: string; data: Uint8Array }> = [];
  for (let i = 0; i < num; i++) {
    const r = 12 + i * 16;
    const tag = String.fromCharCode(src.getUint8(r), src.getUint8(r + 1), src.getUint8(r + 2), src.getUint8(r + 3));
    const off = src.getUint32(r + 8), len = src.getUint32(r + 12);
    if (tag === 'kern') continue;
    tables.push({ tag, data: new Uint8Array(input.slice(off, off + len)) });
  }
  tables.push({ tag: 'kern', data: buildKern(pairs) });
  tables.sort((a, b) => (a.tag < b.tag ? -1 : a.tag > b.tag ? 1 : 0));

  const head = tables.find(t => t.tag === 'head');
  if (head) new DataView(head.data.buffer).setUint32(8, 0);

  const n = tables.length;
  let total = 12 + 16 * n;
  const offsets: number[] = [];
  for (const t of tables) { offsets.push(total); total += (t.data.length + 3) & ~3; }
  const out = new Uint8Array(total);
  const dv = new DataView(out.buffer);
  let es = 0; while ((1 << (es + 1)) <= n) es++;
  const sr = (1 << es) * 16;
  dv.setUint32(0, sfntVersion); dv.setUint16(4, n); dv.setUint16(6, sr); dv.setUint16(8, es); dv.setUint16(10, n * 16 - sr);
  tables.forEach((t, i) => {
    const r = 12 + i * 16;
    for (let k = 0; k < 4; k++) dv.setUint8(r + k, t.tag.charCodeAt(k));
    dv.setUint32(r + 4, checksum(t.data));
    dv.setUint32(r + 8, offsets[i]);
    dv.setUint32(r + 12, t.data.length);
    out.set(t.data, offsets[i]);
  });
  if (head) {
    const idx = tables.indexOf(head);
    const adj = (0xb1b0afba - checksum(out)) >>> 0;
    dv.setUint32(offsets[idx] + 8, adj);
  }
  return out.buffer;
}
