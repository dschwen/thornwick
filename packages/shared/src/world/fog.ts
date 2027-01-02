import type { StaticWorld } from './worldgen';

/**
 * Fog of war (DESIGN.md §15.1): each region is a grid of square cells, explored by a
 * player once one of the party (or, in co-op, anyone's party) has seen it. Outdoors sight
 * is a radius; in dungeons it is also stopped by walls and closed doors, and the cells are
 * finer so a corridor does not reveal the room behind its wall.
 */
export interface FogSpec {
  /** Cell edge in metres. */
  cell: number;
  /** Cells along each side (the grid covers the region's square). */
  n: number;
  /** Sight radius in metres. */
  radius: number;
  /** Whether walls and closed doors block sight. */
  los: boolean;
}

export function fogSpec(world: Pick<StaticWorld, 'def' | 'terrain'>): FogSpec {
  const dungeon = world.def.kind === 'dungeon';
  const cell = dungeon ? 4 : 8;
  return { cell, n: Math.ceil(world.terrain.size / cell), radius: dungeon ? 16 : 24, los: dungeon };
}

/** The cell index of a point, or -1 outside the grid. */
export function fogIndex(spec: FogSpec, x: number, z: number): number {
  const cx = Math.floor(x / spec.cell);
  const cz = Math.floor(z / spec.cell);
  return cx < 0 || cz < 0 || cx >= spec.n || cz >= spec.n ? -1 : cz * spec.n + cx;
}

/**
 * Every cell a viewer at (x, z) sees, once each. A cell is seen when its centre, or in a
 * dungeon any of five points across it with a clear line to the viewer, is within sight.
 * `skip` leaves out cells the caller no longer needs (already explored).
 */
export function seenCells(world: Pick<StaticWorld, 'nav'>, spec: FogSpec, x: number, z: number, visit: (i: number) => void, skip?: (i: number) => boolean): void {
  const { cell, n, radius } = spec;
  const r = Math.ceil(radius / cell) + 1;
  const cx0 = Math.floor(x / cell);
  const cz0 = Math.floor(z / cell);
  const reach = radius + cell * 0.5;
  const inset = cell * 0.3;
  const viewer = { x, z };
  for (let cz = Math.max(0, cz0 - r); cz <= Math.min(n - 1, cz0 + r); cz++) {
    for (let cx = Math.max(0, cx0 - r); cx <= Math.min(n - 1, cx0 + r); cx++) {
      const i = cz * n + cx;
      if (skip?.(i)) continue;
      const mx = (cx + 0.5) * cell;
      const mz = (cz + 0.5) * cell;
      if (Math.hypot(mx - x, mz - z) > reach) continue;
      // The viewer's own cell is always seen.
      if (!spec.los || (cx === cx0 && cz === cz0)) {
        visit(i);
        continue;
      }
      const points: [number, number][] = [[mx, mz], [mx - inset, mz - inset], [mx + inset, mz - inset], [mx - inset, mz + inset], [mx + inset, mz + inset]];
      if (points.some(([px, pz]) => Math.hypot(px - x, pz - z) <= radius && world.nav.sightClear(viewer, { x: px, z: pz }, 1))) visit(i);
    }
  }
}

/** An empty explored grid: one bit per cell. */
export function fogBits(spec: FogSpec): Uint8Array {
  return new Uint8Array(Math.ceil((spec.n * spec.n) / 8));
}

export function fogHas(bits: Uint8Array, i: number): boolean {
  return i >= 0 && (bits[i >> 3]! & (1 << (i & 7))) !== 0;
}

/** Set cell `i`; whether it was new. */
export function fogSet(bits: Uint8Array, i: number): boolean {
  const b = 1 << (i & 7);
  if (i < 0 || bits[i >> 3]! & b) return false;
  bits[i >> 3]! |= b;
  return true;
}

/** Base64, for saves and the wire. */
export function fogEncode(bits: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bits.length; i++) s += String.fromCharCode(bits[i]!);
  return btoa(s);
}

/** Decode a saved grid; null if it does not fit `spec` (the region was resized). */
export function fogDecode(spec: FogSpec, b64: string): Uint8Array | null {
  let raw: string;
  try {
    raw = atob(b64);
  } catch {
    return null;
  }
  const bits = fogBits(spec);
  if (raw.length !== bits.length) return null;
  for (let i = 0; i < raw.length; i++) bits[i] = raw.charCodeAt(i);
  return bits;
}
