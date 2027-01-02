import { detLen, smoothstep } from '../math';
import type { StaticWorld } from './worldgen';

/**
 * Ground layers (DESIGN.md §8.2 / §13.3). Grass is the base; four weights in
 * 0..1 paint dirt paths, beach sand, cliff rock and snow over it. They come
 * from procedural rules, or from a splat map painted in Blender and shipped in
 * the region manifest (RGBA = path, sand, rock, snow; one texel per terrain vertex).
 * Purely visual: never part of the world hash, so painting never desyncs a game.
 */
export interface GroundWeights {
  path: number;
  sand: number;
  rock: number;
  snow: number;
}

export type Segment = [number, number, number, number];

function segDist(px: number, pz: number, ax: number, az: number, bx: number, bz: number): number {
  const dx = bx - ax;
  const dz = bz - az;
  const l2 = dx * dx + dz * dz || 1;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / l2));
  return detLen(px - (ax + dx * t), pz - (az + dz * t));
}

/** Dirt paths from every building door to the village well (or region centre). */
export function pathSegments(world: StaticWorld): Segment[] {
  const hub = world.sites.find((s) => s.id === 'well') ?? { x: world.terrain.size / 2, z: world.terrain.size / 2 };
  const segs: Segment[] = world.buildings.map((b) => [b.outside.x, b.outside.z, hub.x, hub.z]);
  // Docks and `road_*` sites get a road to the hub too.
  for (const s of world.sites) if (s.id === 'dock' || s.id.startsWith('road_')) segs.push([s.x, s.z, hub.x, hub.z]);
  return segs;
}

/** Procedural layer weights at a terrain vertex. */
export function proceduralWeights(world: StaticWorld, x: number, z: number, segs: Segment[] = pathSegments(world)): GroundWeights {
  const { terrain } = world;
  const h = terrain.vertex(x, z);
  const [, ny] = terrain.normalAt(x, z);
  let path = 0;
  for (const s of segs) path = Math.max(path, 1 - smoothstep(0.8, 2.0, segDist(x, z, s[0], s[1], s[2], s[3])));
  const hub = world.sites.find((s) => s.id === 'well');
  if (hub) path = Math.max(path, 1 - smoothstep(4, 8, detLen(x - hub.x, z - hub.z)));
  const rock = smoothstep(0.86, 0.7, ny);
  // Cold shards (ROADMAP 2): snow lies everywhere but on trodden paths and bare cliffs.
  const cold = world.def.climate === 'cold' ? 0.92 * (1 - 0.75 * path) * (1 - 0.8 * rock) : 0;
  return {
    path,
    sand: cold > 0 ? 0 : 1 - smoothstep(terrain.waterLevel + 0.2, terrain.waterLevel + 1.4, h),
    rock,
    snow: Math.max(cold, smoothstep(22, 27, h) * smoothstep(0.7, 0.85, ny)),
  };
}

/** Layer weights at an integer terrain vertex: the painted splat if any, else the rules. */
export function groundWeights(world: StaticWorld, x: number, z: number, segs?: Segment[]): GroundWeights {
  const s = world.splat;
  if (!s) return proceduralWeights(world, x, z, segs);
  const res = world.terrain.size + 1;
  const i = (Math.min(Math.max(Math.round(z), 0), res - 1) * res + Math.min(Math.max(Math.round(x), 0), res - 1)) * 4;
  return { path: s[i]! / 255, sand: s[i + 1]! / 255, rock: s[i + 2]! / 255, snow: s[i + 3]! / 255 };
}

/** Bake the procedural rules into an RGBA splat ((size+1)² texels). */
export function bakeSplat(world: StaticWorld): Uint8Array {
  const res = world.terrain.size + 1;
  const out = new Uint8Array(res * res * 4);
  const segs = pathSegments(world);
  for (let z = 0; z < res; z++)
    for (let x = 0; x < res; x++) {
      const w = proceduralWeights(world, x, z, segs);
      out.set([w.path, w.sand, w.rock, w.snow].map((v) => Math.round(Math.min(1, Math.max(0, v)) * 255)), (z * res + x) * 4);
    }
  return out;
}

export function encodeBytes(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export function decodeBytes(b64: string, count: number): Uint8Array {
  const bin = atob(b64);
  if (bin.length !== count) throw new Error(`splat: expected ${count} bytes, got ${bin.length}`);
  const out = new Uint8Array(count);
  for (let i = 0; i < count; i++) out[i] = bin.charCodeAt(i);
  return out;
}
