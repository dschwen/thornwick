import type { CosmosDef, RegionDef, ShardDef, StoryEventDef } from '../content/schema';

/**
 * The shattered world (DESIGN.md §8.7): shards orbit a small central sun on
 * Kepler orbits and tumble about an axis that lies near their own horizontal
 * plane, so a shard's top face turns towards the sun (day) and away from it
 * (night). Everything here is a pure function of the game clock (minutes), so
 * server, worker and client agree on time of day, sun direction and where every
 * other shard hangs in the sky.
 *
 * Frames: the inertial frame is Y-up with the mean orbital plane as XZ. A
 * shard's local frame is its region's frame (Y up, origin at the region centre).
 */

export type V3 = [number, number, number];
/** 3×3 row-major rotation; its columns are the local axes expressed in the parent frame. */
export type M3 = [number, number, number, number, number, number, number, number, number];

const DEG = Math.PI / 180;
const TAU = Math.PI * 2;
export const MIN_PER_DAY = 1440;

const dot = (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const scale = (a: V3, s: number): V3 => [a[0] * s, a[1] * s, a[2] * s];
const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const len = (a: V3): number => Math.sqrt(dot(a, a));
const norm = (a: V3): V3 => scale(a, 1 / (len(a) || 1));

/** Matrix with the given columns. */
const fromCols = (a: V3, b: V3, c: V3): M3 => [a[0], b[0], c[0], a[1], b[1], c[1], a[2], b[2], c[2]];
export const mulV = (m: M3, v: V3): V3 => [m[0] * v[0] + m[1] * v[1] + m[2] * v[2], m[3] * v[0] + m[4] * v[1] + m[5] * v[2], m[6] * v[0] + m[7] * v[1] + m[8] * v[2]];
/** mᵀ·v (inverse rotation). */
export const mulTV = (m: M3, v: V3): V3 => [m[0] * v[0] + m[3] * v[1] + m[6] * v[2], m[1] * v[0] + m[4] * v[1] + m[7] * v[2], m[2] * v[0] + m[5] * v[1] + m[8] * v[2]];
const mul = (a: M3, b: M3): M3 => {
  const o = new Array(9).fill(0) as M3;
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) o[r * 3 + c] = a[r * 3]! * b[c]! + a[r * 3 + 1]! * b[3 + c]! + a[r * 3 + 2]! * b[6 + c]!;
  return o;
};
const transpose = (m: M3): M3 => [m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]];

/** Rotation by `angle` about unit axis `k` (Rodrigues). */
function axisAngle(k: V3, angle: number): M3 {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const t = 1 - c;
  const [x, y, z] = k;
  return [t * x * x + c, t * x * y - s * z, t * x * z + s * y, t * x * y + s * z, t * y * y + c, t * y * z - s * x, t * x * z - s * y, t * y * z + s * x, t * z * z + c];
}

/** Solve Kepler's equation E − e·sin E = M. */
export function eccentricAnomaly(M: number, e: number): number {
  let E = e < 0.8 ? M : Math.PI;
  for (let i = 0; i < 12; i++) {
    const d = (E - e * Math.sin(E) - M) / (1 - e * Math.cos(E));
    E -= d;
    if (Math.abs(d) < 1e-13) break;
  }
  return E;
}

interface Precomputed {
  def: ShardDef;
  a: number;
  e: number;
  /** Mean motion, rad/min. */
  n: number;
  m0: number;
  P: V3;
  Q: V3;
  /** Spin axis in the inertial frame. */
  axis: V3;
  /** Fixed part of the orientation: maps the local spin axis onto `axis`. */
  base: M3;
  /** Sidereal spin rate, rad/min, and the phase that puts local noon where `spin.phase` says. */
  w: number;
  theta0: number;
  /** Local-frame spin axis, noon direction and west direction (all ⊥ to each other). */
  L: V3;
  N: V3;
  W: V3;
  dayMinutes: number;
  phase: number;
  /**
   * Scripted orbital decay (story events, DESIGN.md §12.5): each drift starts when its
   * event's actions do (`start`, minutes; null = not yet) and adds up to `e`.
   */
  drifts: { event: string; delay: number; e: number; tau: number; start: number | null }[];
  /** Scripted collision: driven into `target` from `start` over `dur` minutes, then shattered. */
  impact: { event: string; delay: number; target: string; dur: number; start: number | null; dir: V3 | null } | null;
  /** When the shard's crystal was made whole again (minutes); the orbit settles back after. */
  restored: number | null;
}

export interface LocalTime {
  /** Local solar hour, 0 ≤ hour < 24 (true sun, so it wobbles a little through the year). */
  hour: number;
  /** Local day number, starting at 1. */
  day: number;
  /** Unit vector towards the sun in the shard's local frame. */
  sun: V3;
  /** Sun elevation above the local horizon, radians. */
  elevation: number;
}

export interface RelativeShard {
  id: string;
  /** Other shard's centre in the viewer's local frame (metres). */
  pos: V3;
  /** Other shard's orientation in the viewer's local frame. */
  rot: M3;
  /** Direction from the other shard towards the sun, in the viewer's local frame. */
  sun: V3;
  dist: number;
}

/** A restored crystal pulls its shard's orbit back with this time constant (3 days, in minutes). */
export const RESTORE_TAU = 3 * MIN_PER_DAY;

export class Cosmos {
  /** Gravitational parameter of the sun, m³/min². */
  readonly mu: number;
  readonly shards = new Map<string, ShardDef>();
  private readonly pre = new Map<string, Precomputed>();
  private readonly regionShard = new Map<string, string>();

  private readonly sizes = new Map<string, number>();

  constructor(readonly def: CosmosDef, regions: Iterable<RegionDef> = [], events: readonly StoryEventDef[] = []) {
    const yearMin = def.sun.year * MIN_PER_DAY;
    this.mu = (4 * Math.PI * Math.PI * def.sun.orbit ** 3) / (yearMin * yearMin);
    for (const s of def.shards) {
      this.shards.set(s.id, s);
      if (s.region) this.regionShard.set(s.region, s.id);
      this.pre.set(s.id, this.precompute(s));
    }
    for (const r of regions) {
      if (r.shard) this.regionShard.set(r.id, r.shard);
      // A shard's size is its island's, where it has one (the outdoor region on it).
      if (r.shard && r.island && r.kind !== 'dungeon') this.sizes.set(r.shard, Math.max(this.sizes.get(r.shard) ?? 0, r.island.radius));
    }
    for (const ev of events) {
      if (ev.when.start) this.startEvents.add(ev.id);
      for (const a of ev.actions) {
        if (!('orbit' in a)) continue;
        const p = this.pre.get(a.orbit);
        if (!p) continue;
        // Backstory events are under way from the start, whatever the flags say.
        const start = ev.when.start ? ev.delay : null;
        if ('drift' in a) p.drifts.push({ event: ev.id, delay: ev.delay, e: a.drift, tau: a.days * MIN_PER_DAY, start });
        else p.impact = { event: ev.id, delay: ev.delay, target: a.collide, dur: a.hours * 60, start, dir: null };
      }
    }
  }

  private precompute(s: ShardDef): Precomputed {
    const { a, e } = s.orbit;
    const i = s.orbit.i * DEG;
    const O = s.orbit.node * DEG;
    const w = s.orbit.peri * DEG;
    // Perifocal axes in the classic Z-up frame, then rotated to Y-up: (x, y, z) → (x, z, −y).
    const zUp = (x: number, y: number, z: number): V3 => [x, z, -y];
    const P = zUp(Math.cos(O) * Math.cos(w) - Math.sin(O) * Math.sin(w) * Math.cos(i), Math.sin(O) * Math.cos(w) + Math.cos(O) * Math.sin(w) * Math.cos(i), Math.sin(w) * Math.sin(i));
    const Q = zUp(-Math.cos(O) * Math.sin(w) - Math.sin(O) * Math.cos(w) * Math.cos(i), -Math.sin(O) * Math.sin(w) + Math.cos(O) * Math.cos(w) * Math.cos(i), Math.cos(w) * Math.sin(i));
    const h = cross(P, Q);
    const eps = s.spin.obliquity * DEG;
    const axis = norm(add(scale(h, Math.cos(eps)), scale(P, Math.sin(eps))));
    // Local frame: the spin axis leans `latitude` up out of the horizontal plane, pointing north (−Z).
    const lat = s.spin.latitude * DEG;
    const L: V3 = [0, Math.sin(lat), -Math.cos(lat)];
    const N: V3 = [0, Math.cos(lat), Math.sin(lat)];
    const W = cross(L, N);
    let u = sub(P, scale(axis, dot(P, axis)));
    if (len(u) < 1e-6) u = sub(Q, scale(axis, dot(Q, axis)));
    u = norm(u);
    const base = mul(fromCols(axis, u, cross(axis, u)), transpose(fromCols(L, N, W)));
    const n = Math.sqrt(this.mu / (a * a * a));
    const yearMin = TAU / n;
    const dayMinutes = s.spin.day * 60;
    const p: Precomputed = {
      def: s,
      a,
      e,
      n,
      m0: s.orbit.m0 * DEG,
      P,
      Q,
      axis,
      base,
      w: TAU * (1 / dayMinutes + 1 / yearMin),
      theta0: 0,
      L,
      N,
      W,
      dayMinutes,
      phase: s.spin.phase,
      restored: null,
      drifts: [],
      impact: null,
    };
    // Spinning by +δ about the axis moves the local hour forward by δ·12/π.
    const raw = this.hourAt(p, 0);
    p.theta0 = (((s.spin.phase - raw) * Math.PI) / 12) % TAU;
    return p;
  }

  private get(id: string): Precomputed {
    const p = this.pre.get(id);
    if (!p) throw new Error(`Unknown shard '${id}'`);
    return p;
  }

  /** The shard a region lies on (a dungeon names the shard above it). */
  shardOf(region: string): string | undefined {
    return this.regionShard.get(region);
  }

  /** Orbital period in minutes. */
  period(id: string): number {
    return TAU / this.get(id).n;
  }

  /** Centre of the shard in the inertial frame at game time t (minutes). */
  position(id: string, t: number): V3 {
    return this.posOf(this.get(id), t);
  }

  /** Eccentricity at time t: the element plus whatever scripted drifts have let slip. */
  private eccAt(p: Precomputed, t: number): number {
    const slip = (u: number): number => {
      let s = 0;
      for (const d of p.drifts) if (d.start !== null && u > d.start) s += d.e * (1 - Math.exp(-(u - d.start) / d.tau));
      return s;
    };
    if (p.restored === null || t <= p.restored) return p.e + slip(t);
    return p.e + slip(p.restored) * Math.exp(-(t - p.restored) / RESTORE_TAU);
  }

  /** Whether story events move this shard (drift or collision): its orbit is not a plain ellipse. */
  scripted(id: string): boolean {
    const p = this.get(id);
    return p.drifts.length > 0 || p.impact !== null;
  }

  /**
   * A shard on a collision course: 0 → 1 as it closes on `target`, ≥ 1 once it has
   * shattered against it (`at` is the moment of impact). Null when none is under way.
   */
  /** A shard's radius in metres: its island's, else its own `radius`. */
  sizeOf(id: string): number {
    return this.sizes.get(id) ?? this.shards.get(id)?.radius ?? 40;
  }

  impactOf(id: string, t: number): { target: string; u: number; at: number } | null {
    const im = this.get(id).impact;
    if (!im || im.start === null || t < im.start) return null;
    return { target: im.target, u: (t - im.start) / im.dur, at: im.start + im.dur };
  }

  /** Shattered by an impact before time t. */
  gone(id: string, t: number): boolean {
    const im = this.impactOf(id, t);
    return !!im && im.u >= 1;
  }

  /**
   * The shard's crystal was made whole at game time `at` (minutes), or null: not (yet).
   * Driven by the replicated flag `crystal_<shard>_restored` on every machine, so all
   * agree (see syncCosmos in the simulation and the client's journal handler).
   */
  restore(id: string, at: number | null): void {
    const p = this.pre.get(id);
    if (p) p.restored = at;
  }

  /**
   * Apply the replicated flags: `crystal_<shard>_restored` and the story events'
   * `event_<id>` stamps (DESIGN.md §12.5). Pure function of the flags, so every machine
   * computes the same sky.
   */
  syncFlags(flags: Record<string, unknown>): void {
    const startOf = (event: string, delay: number): number | null => {
      const v = flags[`event_${event}`];
      return typeof v === 'number' ? v + delay : null;
    };
    for (const [id, p] of this.pre) {
      const v = flags[`crystal_${id}_restored`];
      this.restore(id, typeof v === 'number' ? v : null);
      const backstory = (event: string): boolean => this.startEvents.has(event);
      for (const d of p.drifts) d.start = backstory(d.event) ? d.delay : startOf(d.event, d.delay);
      if (p.impact) {
        const s = backstory(p.impact.event) ? p.impact.delay : startOf(p.impact.event, p.impact.delay);
        if (s !== p.impact.start) p.impact.dir = null;
        p.impact.start = s;
      }
    }
  }

  /** Events that fire at the start (backstory): they need no flag. */
  private readonly startEvents = new Set<string>();

  /**
   * How far a shard's orbit has slipped, 0 (held) … 1 (as far as its drifts go). Only
   * drifts that have begun by `t` count: one still waiting on its story event (the bad
   * ending's, say) is no part of how far the shard can slip yet.
   */
  decayOf(id: string, t: number): number {
    const p = this.get(id);
    const total = p.drifts.reduce((s, d) => s + (d.start !== null && d.start < t ? d.e : 0), 0);
    return total > 0 ? (this.eccAt(p, t) - p.e) / total : 0;
  }

  private posOf(p: Precomputed, t: number): V3 {
    const im = p.impact;
    if (im && im.start !== null && t >= im.start) {
      const target = this.get(im.target);
      if (!im.dir) im.dir = norm(sub(this.keplerOf(p, im.start), this.posOf(target, im.start)));
      // Contact point on the side it came from: the two rims meet, a little overlapped.
      const reach = (this.sizeOf(p.def.id) + this.sizeOf(target.def.id)) * 0.8;
      const contact = add(this.posOf(target, t), scale(im.dir, reach));
      const u = Math.min(1, (t - im.start) / im.dur);
      // Accelerating fall onto the target (u²), then held there in pieces.
      const k = u * u;
      return add(scale(this.keplerOf(p, t), 1 - k), scale(contact, k));
    }
    return this.keplerOf(p, t);
  }

  private keplerOf(p: Precomputed, t: number): V3 {
    const e = this.eccAt(p, t);
    const E = eccentricAnomaly(p.m0 + p.n * t, e);
    const x = p.a * (Math.cos(E) - e);
    const y = p.a * Math.sqrt(1 - e * e) * Math.sin(E);
    return add(scale(p.P, x), scale(p.Q, y));
  }

  /** Local → inertial rotation of the shard at time t. */
  orientation(id: string, t: number): M3 {
    const p = this.get(id);
    return this.rotOf(p, t);
  }

  private rotOf(p: Precomputed, t: number): M3 {
    return mul(axisAngle(p.axis, p.theta0 + p.w * t), p.base);
  }

  private hourAt(p: Precomputed, t: number): number {
    const sun = this.sunOf(p, t);
    const H = Math.atan2(dot(sun, p.W), dot(sun, p.N));
    const h = 12 - (H * 12) / Math.PI;
    return ((h % 24) + 24) % 24;
  }

  private sunOf(p: Precomputed, t: number): V3 {
    return mulTV(this.rotOf(p, t), norm(scale(this.posOf(p, t), -1)));
  }

  /** Local solar time and sun direction on a shard. */
  localTime(id: string, t: number): LocalTime {
    const p = this.get(id);
    const sun = this.sunOf(p, t);
    const hour = this.hourAt(p, t);
    const mean = p.phase + (24 * t) / p.dayMinutes;
    const day = Math.round((mean - hour) / 24) + 1;
    return { hour, day, sun, elevation: Math.asin(Math.max(-1, Math.min(1, sun[1]))) };
  }

  /** Local hour for a region's shard; regions off any shard keep the plain 24 h clock. */
  hourIn(region: string, t: number): number {
    const id = this.shardOf(region);
    return id ? this.localTime(id, t).hour : ((t / 60) % 24 + 24) % 24;
  }

  /** The sun as seen from a shard: direction and distance, local frame. */
  sunFrom(id: string, t: number): { dir: V3; dist: number } {
    const p = this.get(id);
    const r = this.posOf(p, t);
    return { dir: mulTV(this.rotOf(p, t), norm(scale(r, -1))), dist: len(r) };
  }

  /** Every other shard as seen from `viewer` at time t, nearest first. */
  sky(viewer: string, t: number): RelativeShard[] {
    const v = this.get(viewer);
    const rv = this.posOf(v, t);
    const Rv = this.rotOf(v, t);
    const out: RelativeShard[] = [];
    for (const p of this.pre.values()) {
      if (p === v) continue;
      const ro = this.posOf(p, t);
      const pos = mulTV(Rv, sub(ro, rv));
      out.push({ id: p.def.id, pos, rot: mul(transpose(Rv), this.rotOf(p, t)), sun: mulTV(Rv, norm(scale(ro, -1))), dist: len(pos) });
    }
    return out.sort((a, b) => a.dist - b.dist);
  }

  /** Express a point given in `from`'s local frame in `to`'s local frame (shard centres as origins). */
  transfer(from: string, to: string, t: number, point: V3): V3 {
    const f = this.get(from);
    const g = this.get(to);
    const inertial = add(this.posOf(f, t), mulV(this.rotOf(f, t), point));
    return mulTV(this.rotOf(g, t), sub(inertial, this.posOf(g, t)));
  }

  /** Rotation taking `from`-local directions to `to`-local directions. */
  transferRot(from: string, to: string, t: number): M3 {
    return mul(transpose(this.rotOf(this.get(to), t)), this.rotOf(this.get(from), t));
  }
}
