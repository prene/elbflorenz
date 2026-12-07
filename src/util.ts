// Small math, geometry and random helpers shared across the game.

export const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
export const TAU = Math.PI * 2;

/** Wrap an angle to (-PI, PI]. */
export function wrapAngle(a: number): number {
  a = (a + Math.PI) % TAU;
  if (a < 0) a += TAU;
  return a - Math.PI;
}

/** Move angle a towards b by at most step radians. */
export function approachAngle(a: number, b: number, step: number): number {
  const d = wrapAngle(b - a);
  return Math.abs(d) <= step ? b : a + Math.sign(d) * step;
}

export const dist = (ax: number, ay: number, bx: number, by: number) => Math.hypot(bx - ax, by - ay);
export const dist2 = (ax: number, ay: number, bx: number, by: number) => (bx - ax) ** 2 + (by - ay) ** 2;

/** Mulberry32 seeded PRNG. */
export function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const rand = (lo: number, hi: number) => lo + Math.random() * (hi - lo);
export const randInt = (lo: number, hi: number) => Math.floor(rand(lo, hi + 1));
export const chance = (p: number) => Math.random() < p;
export function pickOne<T>(arr: readonly T[]): T {
  return arr[Math.floor(Math.random() * arr.length)];
}

/** Deterministic hash of an integer to [0,1). */
export function hash01(n: number): number {
  let x = Math.imul(n ^ 0x9e3779b9, 0x85ebca6b);
  x ^= x >>> 13;
  x = Math.imul(x, 0xc2b2ae35);
  x ^= x >>> 16;
  return (x >>> 0) / 4294967296;
}

/** Closest point on segment AB to P: returns t in [0,1]. */
export function segT(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax, dy = by - ay;
  const l = dx * dx + dy * dy;
  if (l === 0) return 0;
  return clamp(((px - ax) * dx + (py - ay) * dy) / l, 0, 1);
}

export function segDist2(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const t = segT(px, py, ax, ay, bx, by);
  return dist2(px, py, ax + (bx - ax) * t, ay + (by - ay) * t);
}

/** Point-in-polygon on an interleaved ring [x0,y0,x1,y1,...]. */
export function pointInRing(x: number, y: number, r: ArrayLike<number>): boolean {
  let inside = false;
  const n = r.length;
  for (let i = 0, j = n - 2; i < n; j = i, i += 2) {
    const yi = r[i + 1], yj = r[j + 1];
    if (yi > y !== yj > y && x < ((r[j] - r[i]) * (y - yi)) / (yj - yi) + r[i]) inside = !inside;
  }
  return inside;
}

/** Point in polygon with holes (even-odd over all rings). */
export function pointInPoly(x: number, y: number, rings: ArrayLike<number>[]): boolean {
  let inside = false;
  for (const r of rings) if (pointInRing(x, y, r)) inside = !inside;
  return inside;
}

/**
 * Ray (origin o, direction d, length L) vs segment AB. Returns distance along ray or -1.
 */
export function raySeg(ox: number, oy: number, dx: number, dy: number, L: number, ax: number, ay: number, bx: number, by: number): number {
  const ex = bx - ax, ey = by - ay;
  const den = dx * ey - dy * ex;
  if (Math.abs(den) < 1e-9) return -1;
  const fx = ax - ox, fy = ay - oy;
  const t = (fx * ey - fy * ex) / den;
  const u = (fx * dy - fy * dx) / den;
  if (t >= 0 && t <= L && u >= 0 && u <= 1) return t;
  return -1;
}

/** Ray vs circle; returns distance or -1. */
export function rayCircle(ox: number, oy: number, dx: number, dy: number, L: number, cx: number, cy: number, r: number): number {
  const fx = ox - cx, fy = oy - cy;
  const b = fx * dx + fy * dy;
  const c = fx * fx + fy * fy - r * r;
  const disc = b * b - c;
  if (disc < 0) return -1;
  const s = Math.sqrt(disc);
  let t = -b - s;
  if (t < 0) t = -b + s;
  if (t < 0 || t > L) return -1;
  return t;
}

export function formatMoney(v: number): string {
  const s = Math.round(Math.abs(v)).toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return (v < 0 ? '−' : '') + s + ' €';
}

export function formatTime(sec: number): string {
  sec = Math.max(0, Math.ceil(sec));
  return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
}

/** Parse '#rrggbb' to [r,g,b]. */
export function hexToRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** Multiply a hex colour's brightness by f and return rgb() string. */
export function shade(hex: string, f: number): string {
  const [r, g, b] = hexToRgb(hex);
  return `rgb(${clamp(Math.round(r * f), 0, 255)},${clamp(Math.round(g * f), 0, 255)},${clamp(Math.round(b * f), 0, 255)})`;
}

/** Mix hex colour towards another by t. */
export function mixHex(a: string, b: string, t: number): string {
  const A = hexToRgb(a), B = hexToRgb(b);
  const c = A.map((v, i) => Math.round(lerp(v, B[i], t)));
  return '#' + c.map((v) => v.toString(16).padStart(2, '0')).join('');
}

/** Compressed-sparse-row spatial grid for static items (built once). */
export class StaticGrid {
  readonly cols: number;
  readonly rows: number;
  readonly start: Int32Array;
  readonly items: Int32Array;
  constructor(readonly cell: number, width: number, height: number, count: number, bbox: (i: number, out: Float64Array) => void) {
    this.cols = Math.ceil(width / cell) + 1;
    this.rows = Math.ceil(height / cell) + 1;
    const n = this.cols * this.rows;
    const counts = new Int32Array(n + 1);
    const bb = new Float64Array(4);
    const ranges = new Int32Array(count * 4);
    for (let i = 0; i < count; i++) {
      bbox(i, bb);
      const x0 = clamp(Math.floor(bb[0] / cell), 0, this.cols - 1);
      const y0 = clamp(Math.floor(bb[1] / cell), 0, this.rows - 1);
      const x1 = clamp(Math.floor(bb[2] / cell), 0, this.cols - 1);
      const y1 = clamp(Math.floor(bb[3] / cell), 0, this.rows - 1);
      ranges[i * 4] = x0; ranges[i * 4 + 1] = y0; ranges[i * 4 + 2] = x1; ranges[i * 4 + 3] = y1;
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) counts[y * this.cols + x + 1]++;
    }
    for (let i = 1; i <= n; i++) counts[i] += counts[i - 1];
    this.start = counts;
    this.items = new Int32Array(counts[n]);
    const fill = counts.slice(0, n);
    for (let i = 0; i < count; i++) {
      const x0 = ranges[i * 4], y0 = ranges[i * 4 + 1], x1 = ranges[i * 4 + 2], y1 = ranges[i * 4 + 3];
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) this.items[fill[y * this.cols + x]++] = i;
    }
  }

  /** Visit unique item ids overlapping the rect. `stamp` array dedupes across cells. */
  query(x0: number, y0: number, x1: number, y1: number, stamp: Uint32Array, tag: number, visit: (i: number) => void | boolean): void {
    const c = this.cell;
    const gx0 = clamp(Math.floor(x0 / c), 0, this.cols - 1), gx1 = clamp(Math.floor(x1 / c), 0, this.cols - 1);
    const gy0 = clamp(Math.floor(y0 / c), 0, this.rows - 1), gy1 = clamp(Math.floor(y1 / c), 0, this.rows - 1);
    for (let gy = gy0; gy <= gy1; gy++)
      for (let gx = gx0; gx <= gx1; gx++) {
        const k = gy * this.cols + gx;
        for (let j = this.start[k], e = this.start[k + 1]; j < e; j++) {
          const i = this.items[j];
          if (stamp[i] === tag) continue;
          stamp[i] = tag;
          if (visit(i) === true) return;
        }
      }
  }
}

/** Monotonic tag source for StaticGrid de-duplication. */
export class Stamper {
  private tag = 1;
  readonly stamp: Uint32Array;
  constructor(n: number) {
    this.stamp = new Uint32Array(n);
  }
  next(): number {
    this.tag++;
    if (this.tag >= 0xfffffff0) {
      this.stamp.fill(0);
      this.tag = 1;
    }
    return this.tag;
  }
}
