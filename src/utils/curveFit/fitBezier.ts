/**
 * Philip Schneider's least-squares cubic Bézier fitting (Graphics Gems, 1990)
 * with Newton–Raphson reparameterisation. Given a polyline and end tangents,
 * returns the fewest cubics that stay within `maxError` of every point.
 */
export type Pt = { x: number; y: number };
export type Cubic = [Pt, Pt, Pt, Pt];

const add = (a: Pt, b: Pt): Pt => ({ x: a.x + b.x, y: a.y + b.y });
const sub = (a: Pt, b: Pt): Pt => ({ x: a.x - b.x, y: a.y - b.y });
const mul = (a: Pt, s: number): Pt => ({ x: a.x * s, y: a.y * s });
const dot = (a: Pt, b: Pt) => a.x * b.x + a.y * b.y;
const len = (a: Pt) => Math.hypot(a.x, a.y);
export const normalize = (a: Pt): Pt => {
  const l = len(a);
  return l > 1e-12 ? { x: a.x / l, y: a.y / l } : { x: 0, y: 0 };
};

function bez(b: Cubic, t: number): Pt {
  const mt = 1 - t;
  return {
    x: mt * mt * mt * b[0].x + 3 * mt * mt * t * b[1].x + 3 * mt * t * t * b[2].x + t * t * t * b[3].x,
    y: mt * mt * mt * b[0].y + 3 * mt * mt * t * b[1].y + 3 * mt * t * t * b[2].y + t * t * t * b[3].y,
  };
}
function bezD1(b: Cubic, t: number): Pt {
  const mt = 1 - t;
  return add(add(mul(sub(b[1], b[0]), 3 * mt * mt), mul(sub(b[2], b[1]), 6 * mt * t)), mul(sub(b[3], b[2]), 3 * t * t));
}
function bezD2(b: Cubic, t: number): Pt {
  return add(
    mul(add(sub(b[2], mul(b[1], 2)), b[0]), 6 * (1 - t)),
    mul(add(sub(b[3], mul(b[2], 2)), b[1]), 6 * t),
  );
}

function chordParams(d: Pt[], first: number, last: number): number[] {
  const u = [0];
  for (let i = first + 1; i <= last; i++) u.push(u[u.length - 1] + len(sub(d[i], d[i - 1])));
  const total = u[u.length - 1] || 1;
  return u.map(v => v / total);
}

function generate(d: Pt[], first: number, last: number, u: number[], t1: Pt, t2: Pt): Cubic {
  const p0 = d[first];
  const p3 = d[last];
  let c00 = 0, c01 = 0, c11 = 0, x0 = 0, x1 = 0;
  for (let i = 0; i < u.length; i++) {
    const t = u[i], mt = 1 - t;
    const b0 = mt * mt * mt, b1 = 3 * mt * mt * t, b2 = 3 * mt * t * t, b3 = t * t * t;
    const a1 = mul(t1, b1);
    const a2 = mul(t2, b2);
    c00 += dot(a1, a1);
    c01 += dot(a1, a2);
    c11 += dot(a2, a2);
    const tmp = sub(d[first + i], add(mul(p0, b0 + b1), mul(p3, b2 + b3)));
    x0 += dot(a1, tmp);
    x1 += dot(a2, tmp);
  }
  const det = c00 * c11 - c01 * c01;
  let al = det !== 0 ? (x0 * c11 - x1 * c01) / det : 0;
  let ar = det !== 0 ? (c00 * x1 - c01 * x0) / det : 0;
  const seg = len(sub(p3, p0));
  const eps = 1e-6 * seg;
  if (!(al > eps) || !(ar > eps) || al > seg * 3 || ar > seg * 3) {
    al = ar = seg / 3;
  }
  return [p0, add(p0, mul(t1, al)), add(p3, mul(t2, ar)), p3];
}

function maxErr(d: Pt[], first: number, last: number, b: Cubic, u: number[]): [number, number] {
  let max = 0;
  let split = Math.floor((last - first + 1) / 2) + first;
  for (let i = first + 1; i < last; i++) {
    const p = bez(b, u[i - first]);
    const e = (p.x - d[i].x) ** 2 + (p.y - d[i].y) ** 2;
    if (e >= max) { max = e; split = i; }
  }
  return [max, split];
}

function reparam(d: Pt[], first: number, b: Cubic, u: number[]): number[] {
  return u.map((t, i) => {
    const diff = sub(bez(b, t), d[first + i]);
    const d1 = bezD1(b, t);
    const d2 = bezD2(b, t);
    const num = dot(diff, d1);
    const den = dot(d1, d1) + dot(diff, d2);
    if (Math.abs(den) < 1e-12) return t;
    return Math.max(0, Math.min(1, t - num / den));
  });
}

function fitRec(d: Pt[], first: number, last: number, t1: Pt, t2: Pt, err2: number, out: Cubic[], depth: number) {
  if (last - first === 1 || depth > 24) {
    const dist = len(sub(d[last], d[first])) / 3;
    out.push([d[first], add(d[first], mul(t1, dist)), add(d[last], mul(t2, dist)), d[last]]);
    return;
  }
  let u = chordParams(d, first, last);
  let b = generate(d, first, last, u, t1, t2);
  let [e, split] = maxErr(d, first, last, b, u);
  if (e < err2) { out.push(b); return; }
  if (e < err2 * 4) {
    for (let k = 0; k < 4; k++) {
      u = reparam(d, first, b, u);
      b = generate(d, first, last, u, t1, t2);
      [e, split] = maxErr(d, first, last, b, u);
      if (e < err2) { out.push(b); return; }
    }
  }
  split = Math.max(first + 1, Math.min(last - 1, split));
  let tc = normalize(sub(d[split - 1], d[split + 1]));
  if (tc.x === 0 && tc.y === 0) tc = normalize(sub(d[split - 1], d[split]));
  fitRec(d, first, split, t1, tc, err2, out, depth + 1);
  fitRec(d, split, last, mul(tc, -1), t2, err2, out, depth + 1);
}

export function fitCubics(d: Pt[], t1: Pt, t2: Pt, maxError: number): Cubic[] {
  const out: Cubic[] = [];
  if (d.length < 2) return out;
  fitRec(d, 0, d.length - 1, t1, t2, maxError * maxError, out, 0);
  return out;
}

/** Split a cubic at its interior x/y extrema so each piece is monotonic. */
export function splitAtExtrema(b: Cubic): Cubic[] {
  const ts: number[] = [];
  for (const k of ['x', 'y'] as const) {
    const a = -b[0][k] + 3 * b[1][k] - 3 * b[2][k] + b[3][k];
    const bb = 2 * (b[0][k] - 2 * b[1][k] + b[2][k]);
    const c = b[1][k] - b[0][k];
    const roots: number[] = [];
    if (Math.abs(a) < 1e-9) { if (Math.abs(bb) > 1e-9) roots.push(-c / bb); }
    else {
      const disc = bb * bb - 4 * a * c;
      if (disc >= 0) { const s = Math.sqrt(disc); roots.push((-bb + s) / (2 * a), (-bb - s) / (2 * a)); }
    }
    for (const r of roots) if (r > 0.08 && r < 0.92) ts.push(r);
  }
  if (!ts.length) return [b];
  ts.sort((x, y) => x - y);
  const out: Cubic[] = [];
  let cur = b;
  let prev = 0;
  for (const t of ts) {
    const local = (t - prev) / (1 - prev);
    if (local <= 0.02 || local >= 0.98) continue;
    const [l, r] = deCasteljau(cur, local);
    out.push(l);
    cur = r;
    prev = t;
  }
  out.push(cur);
  return out;
}

function deCasteljau(b: Cubic, t: number): [Cubic, Cubic] {
  const lerp = (p: Pt, q: Pt) => ({ x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t });
  const a = lerp(b[0], b[1]), c = lerp(b[1], b[2]), e = lerp(b[2], b[3]);
  const f = lerp(a, c), g = lerp(c, e);
  const m = lerp(f, g);
  return [[b[0], a, f, m], [m, g, e, b[3]]];
}
