/**
 * Deterministic math helpers.
 *
 * Everything that affects the *static* world (terrain, prop placement, nav grid)
 * must produce bit-identical results on every machine, because clients rebuild the
 * static world from the seed instead of downloading it. Only integer ops, + - * /
 * and Math.sqrt / Math.floor (all IEEE-exact) are allowed in those code paths.
 * Math.sin/cos/atan2/exp are NOT guaranteed identical across JS engines.
 */

export interface Vec2 {
  x: number;
  z: number;
}

export const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);
export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

export function smoothstep(e0: number, e1: number, x: number): number {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
}

export function dist(a: Vec2, b: Vec2): number {
  const dx = a.x - b.x;
  const dz = a.z - b.z;
  return Math.sqrt(dx * dx + dz * dz);
}

/** Shortest signed angular difference b - a, in (-PI, PI]. */
export function angleDelta(a: number, b: number): number {
  let d = (b - a) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d <= -Math.PI) d += Math.PI * 2;
  return d;
}

export function angleLerp(a: number, b: number, t: number): number {
  return a + angleDelta(a, b) * t;
}

/** Small, fast, deterministic PRNG with serialisable state. */
export class Rng {
  constructor(public state: number) {
    this.state |= 0;
  }

  next(): number {
    this.state = (this.state + 0x6d2b79f5) | 0;
    let t = Math.imul(this.state ^ (this.state >>> 15), 1 | this.state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  /** Integer in [lo, hi]. */
  int(lo: number, hi: number): number {
    return lo + Math.floor(this.next() * (hi - lo + 1));
  }

  pick<T>(list: readonly T[]): T {
    return list[Math.floor(this.next() * list.length)]!;
  }
}

/** Functional wrapper kept for static-world generation code. */
export function mulberry32(seed: number): () => number {
  const r = new Rng(seed);
  return () => r.next();
}

/** Integer lattice hash → [0, 1). */
export function hash2i(x: number, y: number, seed: number): number {
  let h = Math.imul(x | 0, 0x27d4eb2d) ^ Math.imul(y | 0, 0x165667b1) ^ Math.imul(seed | 0, 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/** 2D value noise in [0, 1). */
export function valueNoise2(x: number, y: number, seed: number): number {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const xf = x - xi;
  const yf = y - yi;
  const u = xf * xf * (3 - 2 * xf);
  const v = yf * yf * (3 - 2 * yf);
  const a = hash2i(xi, yi, seed);
  const b = hash2i(xi + 1, yi, seed);
  const c = hash2i(xi, yi + 1, seed);
  const d = hash2i(xi + 1, yi + 1, seed);
  return lerp(lerp(a, b, u), lerp(c, d, u), v);
}

/** Fractal Brownian motion over value noise, normalised to [0, 1). */
export function fbm2(x: number, y: number, seed: number, octaves = 5): number {
  let sum = 0;
  let amp = 0.5;
  let freq = 1;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    sum += amp * valueNoise2(x * freq, y * freq, seed + i * 1013);
    norm += amp;
    amp *= 0.5;
    freq *= 2;
  }
  return sum / norm;
}

/** FNV-1a over bytes; used for static-world and state hashes. */
export class Hasher {
  private h = 0x811c9dc5;
  private readonly f64 = new Float64Array(1);
  private readonly u8 = new Uint8Array(this.f64.buffer);

  bytes(b: Uint8Array): this {
    let h = this.h;
    for (let i = 0; i < b.length; i++) {
      h ^= b[i]!;
      h = Math.imul(h, 0x01000193);
    }
    this.h = h;
    return this;
  }

  num(n: number): this {
    this.f64[0] = n;
    return this.bytes(this.u8);
  }

  str(s: string): this {
    for (let i = 0; i < s.length; i++) {
      this.h ^= s.charCodeAt(i);
      this.h = Math.imul(this.h, 0x01000193);
    }
    return this;
  }

  hex(): string {
    return (this.h >>> 0).toString(16).padStart(8, '0');
  }
}

// ---------------------------------------------------------------- bit-exact trig (DESIGN.md §6.3)
// Static world generation may only use + − × ÷, floor and sqrt, which IEEE 754 rounds
// exactly on every engine. Math.sin/cos/atan2/hypot are implementation-approximated, so
// generation code uses these instead: plain polynomials, identical on V8, SpiderMonkey
// and JavaScriptCore. Accuracy ~1e-13 (sin/cos) and ~1e-8 rad (atan2): plenty for shapes.

const TWO_PI = 2 * Math.PI;

/** sin and cos of `a` (radians), bit-exact across engines. */
export function detSinCos(a: number): [number, number] {
  // Reduce to [−π, π), take a quarter angle (|q| ≤ π/4) and double twice.
  const r = a - TWO_PI * Math.floor(a / TWO_PI + 0.5);
  const q = r / 4;
  const q2 = q * q;
  let s = q * (1 - (q2 / 6) * (1 - (q2 / 20) * (1 - (q2 / 42) * (1 - (q2 / 72) * (1 - (q2 / 110) * (1 - q2 / 156))))));
  let c = 1 - (q2 / 2) * (1 - (q2 / 12) * (1 - (q2 / 30) * (1 - (q2 / 56) * (1 - (q2 / 90) * (1 - q2 / 132)))));
  for (let k = 0; k < 2; k++) {
    const s2 = 2 * s * c;
    c = c * c - s * s;
    s = s2;
  }
  return [s, c];
}

/** atan(t) for |t| ≤ tan(π/8): odd series to t^17. */
function atanSmall(t: number): number {
  const t2 = t * t;
  let p = 1 / 17;
  for (let k = 15; k >= 1; k -= 2) p = 1 / k - t2 * p;
  return t * p;
}

/** atan2(y, x), bit-exact across engines (range −π … π). */
export function detAtan2(y: number, x: number): number {
  const ax = x < 0 ? -x : x;
  const ay = y < 0 ? -y : y;
  if (ax === 0 && ay === 0) return 0;
  const t = ay <= ax ? ay / ax : ax / ay; // 0 … 1
  // atan(t) = π/4 + atan((t − 1)/(t + 1)) brings t > tan(π/8) into range.
  let a = t > 0.41421356237309503 ? Math.PI / 4 + atanSmall((t - 1) / (t + 1)) : atanSmall(t);
  if (ay > ax) a = Math.PI / 2 - a;
  if (x < 0) a = Math.PI - a;
  return y < 0 ? -a : a;
}

/** √(dx² + dz²) with correctly rounded ops only (unlike Math.hypot). */
export function detLen(dx: number, dz: number): number {
  return Math.sqrt(dx * dx + dz * dz);
}
