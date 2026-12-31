import type { RegionDef, ShardDef, ShardProxy } from '../content/schema';
import { RegionDef as RegionSchema } from '../content/schema';
import { edgeRadius } from './terrain';
import { buildRegion, type StaticWorld } from './worldgen';

/** Angles and rings of a baked proxy (DESIGN.md §10.5). */
export const PROXY_ANGLES = 48;
export const PROXY_RINGS = 6;

/** A stand-in region for a scenery-only shard, so its proxy comes from the same generator. */
export function sceneryRegion(s: ShardDef): RegionDef {
  const r = s.radius ?? 40;
  const size = 2 * Math.ceil((r * 1.4 + 6) / 2) * 2;
  return RegionSchema.parse({
    id: `shard_${s.id}`,
    kind: 'overworld',
    generator: 'shard',
    shard: s.id,
    size,
    seed: s.seed,
    water: -1000,
    island: {
      radius: r,
      wobble: s.kind === 'debris' ? 0.3 : s.kind === 'barren' ? 0.16 : 0.1,
      relief: Math.max(2, r * (s.kind === 'debris' ? 0.5 : s.kind === 'barren' ? 0.18 : 0.1)),
      plateau: s.kind === 'village' ? r * 0.45 : 0,
      trees: s.kind === 'wild' ? 1.2 : s.kind === 'village' ? 0.7 : 0,
      town: s.kind === 'village' ? { seed: s.seed, radius: r * 0.38, lot: 14 } : undefined,
    },
    spawn: { x: size / 2, z: size / 2 },
  });
}

/** Reduce a shard's static world to a proxy: outline, a few rings of heights, house boxes and tree clumps. */
export function bakeProxy(world: StaticWorld, shard: ShardDef): ShardProxy {
  const t = world.terrain;
  const island = t.island;
  if (!island) throw new Error(`Shard ${shard.id}: region ${world.region} is not an island`);
  const outline: number[] = [];
  for (let j = 0; j < PROXY_ANGLES; j++) {
    const a = (j / PROXY_ANGLES) * Math.PI * 2;
    outline.push(edgeRadius(island, island.cx + Math.cos(a), island.cz + Math.sin(a)));
  }
  const heights: number[] = [];
  for (let k = 0; k <= PROXY_RINGS; k++) {
    for (let j = 0; j < PROXY_ANGLES; j++) {
      const a = (j / PROXY_ANGLES) * Math.PI * 2;
      const r = (k / PROXY_RINGS) * (outline[j]! - 1.5);
      heights.push(Math.round(t.heightAt(island.cx + Math.cos(a) * r, island.cz + Math.sin(a) * r) * 10) / 10);
    }
  }
  const cx = island.cx;
  const cz = island.cz;
  const houses = world.buildings.map((b) => [b.x - cx, b.z - cz, b.hx, b.hz, b.height, b.wall, b.roof] as [number, number, number, number, number, number, number]);
  // Trees in 10 m bins become one clump each.
  const bins = new Map<string, { x: number; z: number; n: number; pine: number }>();
  for (const p of world.props) {
    if (p.kind !== 'oak' && p.kind !== 'pine') continue;
    const key = `${Math.floor(p.x / 10)},${Math.floor(p.z / 10)}`;
    const b = bins.get(key) ?? { x: 0, z: 0, n: 0, pine: 0 };
    b.x += p.x;
    b.z += p.z;
    b.n++;
    if (p.kind === 'pine') b.pine++;
    bins.set(key, b);
  }
  const trees = [...bins.values()].map((b) => [Math.round((b.x / b.n - cx) * 10) / 10, Math.round((b.z / b.n - cz) * 10) / 10, Math.round(Math.min(2.2, 0.8 + Math.sqrt(b.n) * 0.5) * 10) / 10, b.pine * 2 > b.n ? 1 : 0] as [number, number, number, number]);
  const radius = outline.reduce((a, b) => a + b, 0) / outline.length;
  return { radius, depth: shard.depth ?? radius * 0.8, outline: outline.map((r) => Math.round(r * 10) / 10), rings: PROXY_RINGS, heights, houses, trees };
}

/** Proxies for every shard: visitable ones from their real region, the rest from a stand-in island. */
export function bakeProxies(shards: ShardDef[], regions: RegionDef[]): Record<string, ShardProxy> {
  const out: Record<string, ShardProxy> = {};
  for (const s of shards) {
    const def = s.region ? regions.find((r) => r.id === s.region) : sceneryRegion(s);
    if (!def) throw new Error(`Shard ${s.id}: unknown region '${s.region}'`);
    out[s.id] = bakeProxy(buildRegion(def, 0), s);
  }
  return out;
}
