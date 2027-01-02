import type { BuildingDef, RegionDef, RegionManifest } from '../content/schema';
import { detLen, detSinCos, Hasher, mulberry32, type Vec2 } from '../math';
import { bakeSplat, decodeBytes, encodeBytes } from './ground';
import { NavGrid } from './navgrid';
import { islandShape, Terrain } from './terrain';

export type PropKind = 'oak' | 'pine' | 'rock' | 'wall' | 'pillar' | 'rubble' | 'model' | (string & {});

export interface PropInstance {
  kind: PropKind;
  /** Felled (DESIGN.md §8.1): a stump now; set from `felled:` flags, never hashed. */
  felled?: boolean;
  x: number;
  z: number;
  /** Visual only (never used by simulation). */
  yaw: number;
  scale: number;
}

/** Building with derived door geometry. Walls are hollow; the door cell is a usable entity. */
export interface Building extends BuildingDef {
  /** Centre of the door cell (inside the wall line). */
  doorCell: Vec2;
  /** Point just outside the door. */
  outside: Vec2;
  /** Point inside, near the centre. */
  inside: Vec2;
}

export interface LightSpot {
  x: number;
  z: number;
  y: number;
  color: number;
  always: boolean;
}

export interface StaticWorld {
  region: string;
  def: RegionDef;
  terrain: Terrain;
  nav: NavGrid;
  /** Upper nav layers (DESIGN.md §8.6), by id; level 0 is `nav`. */
  levels: WorldLevel[];
  props: PropInstance[];
  buildings: Building[];
  sites: { id: string; x: number; z: number }[];
  lights: LightSpot[];
  models: RegionManifest['models'];
  /** Blender `COL` boxes (manifest regions): block nav and the camera. */
  colliders?: RegionManifest['colliders'];
  /** Blender `INTERIOR_VOLUME` boxes: inside one, its roof and upper-floor models hide. */
  interiors?: RegionManifest['interiors'];
  /** Authored water bodies: surface level and extent (the basin is in the terrain). */
  ponds: { x: number; z: number; r: number; level: number }[];
  /** Rivers: centreline samples [x, z, water level] about 1 m apart; `fall` ends at the rim. */
  rivers?: River[];
  /** Painted ground layers (world/ground.ts); absent = procedural rules. Not hashed. */
  splat?: Uint8Array;
  spawn: Vec2;
  /** Hash of everything that must match between server and client. */
  hash: string;
}

/** One nav layer over the ground: an upper floor or loft inside a building. */
export interface WorldLevel {
  id: number;
  building: string;
  /** World height of its floor. */
  y: number;
  nav: NavGrid;
  /** Cells to draw: floor, wall or railing, in 1 m cells (world coordinates). */
  cells: { x: number; z: number; ch: '.' | '#' | '=' }[];
}

export interface River {
  width: number;
  samples: [number, number, number][];
  fall: boolean;
}

const DOOR_DIR: Record<BuildingDef['door'], [number, number]> = { n: [0, -1], s: [0, 1], e: [1, 0], w: [-1, 0] };

export function deriveBuilding(b: BuildingDef): Building {
  const [dx, dz] = DOOR_DIR[b.door];
  // Door cell sits on the wall line (same cells blockWalls uses) at the middle of the door side.
  const wallX = dx < 0 ? Math.floor(b.x - b.hx) : dx > 0 ? Math.ceil(b.x + b.hx) - 1 : Math.floor(b.x);
  const wallZ = dz < 0 ? Math.floor(b.z - b.hz) : dz > 0 ? Math.ceil(b.z + b.hz) - 1 : Math.floor(b.z);
  const doorCell = { x: wallX + 0.5, z: wallZ + 0.5 };
  return {
    ...b,
    doorCell,
    outside: { x: doorCell.x + dx * 1.5, z: doorCell.z + dz * 1.5 },
    inside: { x: doorCell.x - dx * 1.5, z: doorCell.z - dz * 1.5 },
  };
}

/** Block the perimeter cells of a building, leaving the door cell open (the door entity blocks it). */
function blockWalls(nav: NavGrid, b: Building): void {
  const x0 = Math.floor(b.x - b.hx);
  const x1 = Math.ceil(b.x + b.hx) - 1;
  const z0 = Math.floor(b.z - b.hz);
  const z1 = Math.ceil(b.z + b.hz) - 1;
  const dcx = Math.floor(b.doorCell.x);
  const dcz = Math.floor(b.doorCell.z);
  for (let z = z0; z <= z1; z++) {
    for (let x = x0; x <= x1; x++) {
      const edge = x === x0 || x === x1 || z === z0 || z === z1;
      if (!edge || (x === dcx && z === dcz) || !nav.inside(x, z)) continue;
      nav.setBlocked(x, z, true);
      nav.setOpaque(x, z);
    }
  }
}

function hashWorld(w: Omit<StaticWorld, 'hash'>): string {
  const h = new Hasher().str(w.region);
  h.bytes(new Uint8Array(w.terrain.heights.buffer, w.terrain.heights.byteOffset, w.terrain.heights.byteLength));
  h.bytes(w.nav.blocked);
  for (const p of w.props) h.str(p.kind).num(p.x).num(p.z);
  for (const b of w.buildings) h.str(b.id).num(b.x).num(b.z);
  for (const p of w.ponds) h.num(p.x).num(p.z).num(p.r).num(p.level);
  for (const r of w.rivers ?? []) for (const [x, z, l] of r.samples) h.num(x).num(z).num(l);
  for (const l of w.levels) h.num(l.id).num(l.y).bytes(l.nav.blocked);
  return h.hex();
}

function buildLevels(w: Omit<StaticWorld, 'hash' | 'levels'>): WorldLevel[] {
  return w.def.levels.map((l) => {
    const b = w.buildings.find((x) => x.id === l.building);
    if (!b) throw new Error(`Region ${w.region}: level ${l.id} names unknown building '${l.building}'`);
    const nav = new NavGrid(w.nav.width, w.nav.height);
    nav.blocked.fill(1);
    const cells: WorldLevel['cells'] = [];
    l.map.forEach((row, dz) => {
      for (let dx = 0; dx < row.length; dx++) {
        const ch = row[dx]!;
        const x = l.origin.x + dx;
        const z = l.origin.z + dz;
        if (ch === '.') nav.setBlocked(x, z, false);
        else if (ch === '#') nav.setOpaque(x, z);
        if (ch === '.' || ch === '#' || ch === '=') cells.push({ x, z, ch });
      }
    });
    return { id: l.id, building: l.building, y: w.terrain.heightAt(b.x, b.z) + l.y, nav, cells };
  });
}

/** The nav layer a position is on (DESIGN.md §8.6). */
export function navAt(w: StaticWorld, level: number | undefined): NavGrid {
  return level ? (w.levels.find((l) => l.id === level)?.nav ?? w.nav) : w.nav;
}

function finish(w: Omit<StaticWorld, 'hash' | 'levels'>): StaticWorld {
  for (const o of w.def.navOverrides) w.nav.setBlocked(o.x, o.z, o.block);
  const full = { ...w, levels: buildLevels(w) };
  return { ...full, hash: hashWorld(full) };
}

function lightsOf(def: RegionDef): LightSpot[] {
  return def.lights.map((l) => ({ x: l.x, z: l.z, y: l.y, color: l.color, always: l.always }));
}

/** Procedural valley with authored buildings, sites and lanterns. */
/** Nav footprint of a procedural valley prop. */
function propRadius(p: PropInstance): number {
  return p.kind === 'rock' ? 0.55 * p.scale : 0.45;
}

/**
 * Bake a procedurally generated region into a manifest (DESIGN.md §13.3): the
 * starting point for hand-authoring it in Blender, and the reference input for the
 * manifest loader (a baked region rebuilds to the same nav grid and props).
 */
export function bakeManifest(world: StaticWorld, opts: { splat?: boolean } = {}): RegionManifest {
  const splat = world.splat ?? (opts.splat ? bakeSplat(world) : undefined);
  return {
    version: 1,
    size: world.terrain.size,
    heights: encodeHeights(world.terrain.heights),
    props: world.props.map((p) => ({ kind: p.kind, x: p.x, z: p.z, yaw: p.yaw, scale: p.scale, radius: propRadius(p) })),
    navBlocks: [],
    water: world.ponds.map((p) => ({ ...p })),
    rivers: (world.rivers ?? []).map((r) => ({ width: r.width, fall: r.fall, samples: r.samples.map((s) => [...s] as [number, number, number]) })),
    models: world.models.map((m) => ({ ...m })),
    entities: [],
    sites: [],
    usables: [],
    lights: [],
    navWalk: [],
    colliders: (world.colliders ?? []).map((c) => ({ ...c })),
    interiors: (world.interiors ?? []).map((v) => ({ ...v })),
    ...(splat ? { splat: encodeBytes(splat) } : {}),
  };
}

function buildValley(def: RegionDef, worldSeed: number): StaticWorld {
  const seed = (worldSeed + def.seed) | 0;
  const size = def.size;
  const C = size / 2;
  const terrain = Terrain.valley({ seed, size, waterLevel: def.water });
  const nav = NavGrid.fromTerrain(terrain);
  const buildings = def.buildings.map(deriveBuilding);
  for (const b of buildings) blockWalls(nav, b);
  for (const l of def.lights) nav.blockCircle(l.x, l.z, 0.4);

  const rng = mulberry32(seed ^ 0x5eed);
  const props: PropInstance[] = [];
  const nearBuilding = (x: number, z: number, margin: number): boolean =>
    buildings.some((b) => Math.abs(x - b.x) < b.hx + margin && Math.abs(z - b.z) < b.hz + margin);
  const nearSite = (x: number, z: number, r: number): boolean =>
    def.sites.some((s) => (s.x - x) * (s.x - x) + (s.z - z) * (s.z - z) < r * r) ||
    def.placements.some((p) => (p.x - x) * (p.x - x) + (p.z - z) * (p.z - z) < 2.5 * 2.5);

  for (let i = 0; i < 3000 && props.length < 1200; i++) {
    const x = 4 + rng() * (size - 8);
    const z = 4 + rng() * (size - 8);
    const yaw = rng() * Math.PI * 2;
    const scale = 0.75 + rng() * 0.6;
    const dx = x - C;
    const dz = z - C;
    const d = Math.sqrt(dx * dx + dz * dz);
    const clump = rng();
    if (d < 40 || nearBuilding(x, z, 3) || nearSite(x, z, 4)) continue;
    const h = terrain.heightAt(x, z);
    if (h < def.water + 0.6) continue;
    if (!nav.walkable(x, z)) continue;
    if (clump > 0.35 + 0.65 * Math.min(1, (d - 40) / 60)) continue;
    props.push({ kind: h > 9 ? 'pine' : 'oak', x, z, yaw, scale });
  }
  for (let i = 0; i < 260; i++) {
    const x = 4 + rng() * (size - 8);
    const z = 4 + rng() * (size - 8);
    const yaw = rng() * Math.PI * 2;
    const scale = 0.5 + rng() * 1.4;
    const dx = x - C;
    const dz = z - C;
    if (dx * dx + dz * dz < 34 * 34 || nearSite(x, z, 3)) continue;
    if (terrain.heightAt(x, z) < def.water + 0.2) continue;
    props.push({ kind: 'rock', x, z, yaw, scale });
  }
  for (const p of props) nav.blockCircle(p.x, p.z, propRadius(p));

  return finish({ region: def.id, def, terrain, nav, props, buildings, sites: def.sites, lights: lightsOf(def), models: [], spawn: def.spawn, ponds: [] });
}

const TOWN_WALLS = [0xe2d3b5, 0xd9c9a6, 0xe8dcc0, 0xcfbf9f, 0xb8a890, 0xe8e4dc, 0xc9b89a];
const TOWN_ROOFS = [0x8b4a2b, 0x5a4a3a, 0x7a3a22, 0x5a5f6a, 0x6a3a2a, 0x9a5a32];

/**
 * Procedural town for a city shard: a grid of lots inside `town.radius`, one
 * house per lot with its door facing the town centre, leaving the `keep`
 * circles (plazas, docks) and authored buildings clear.
 */
export function townBuildings(def: RegionDef): BuildingDef[] {
  const town = def.island?.town;
  if (!town) return [];
  const rng = mulberry32((town.seed ^ 0x70e7) >>> 0);
  const C = def.size / 2;
  const lot = town.lot;
  const n = Math.ceil(town.radius / lot);
  const out: BuildingDef[] = [];
  const clashes = (x: number, z: number, hx: number, hz: number): boolean =>
    def.buildings.some((b) => Math.abs(b.x - x) < b.hx + hx + 3 && Math.abs(b.z - z) < b.hz + hz + 3) ||
    town.keep.some((k) => detLen(k.x - x, k.z - z) < k.r + Math.max(hx, hz)) ||
    def.placements.some((p) => Math.abs(p.x - x) < hx + 1.5 && Math.abs(p.z - z) < hz + 1.5);
  for (let gz = -n; gz <= n; gz++) {
    for (let gx = -n; gx <= n; gx++) {
      const roll = rng();
      const x = C + gx * lot;
      const z = C + gz * lot;
      // Two cross avenues through the centre stay open.
      if (gx === 0 || gz === 0 || detLen(x - C, z - C) > town.radius || roll < 0.22) continue;
      const room = (lot - 6) / 2;
      const hx = Math.round((2.5 + rng() * (room - 2.5)) * 2) / 2;
      const hz = Math.round((2.5 + rng() * (room - 2.5)) * 2) / 2;
      const height = [2.8, 3.6, 4.4][Math.floor(rng() * 3)]!;
      const wall = TOWN_WALLS[Math.floor(rng() * TOWN_WALLS.length)]!;
      const roof = TOWN_ROOFS[Math.floor(rng() * TOWN_ROOFS.length)]!;
      if (clashes(x, z, hx, hz)) continue;
      const dx = C - x;
      const dz = C - z;
      const door: BuildingDef['door'] = Math.abs(dx) > Math.abs(dz) ? (dx > 0 ? 'e' : 'w') : dz > 0 ? 's' : 'n';
      // After an impact: nothing stands in a crater, and many houses are shells. The roll is
      // a hash of the lot, not the town's random stream, so the intact town is unchanged and
      // the survivors stand where they stood.
      const ruinRoll = (Math.imul((gx + 1000) * 73856093 ^ (gz + 1000) * 19349663, 0x9e3779b1) >>> 0) / 4294967296;
      const isl = def.island!;
      if (isl.craters.some((c) => detLen(c.x - x, c.z - z) < c.r * 1.25 + Math.max(hx, hz))) continue;
      if (isl.ruin > 0 && ruinRoll < isl.ruin) {
        out.push({ id: `town_${gx + n}_${gz + n}`, x, z, hx, hz, door, height, roof, wall: darken(wall), ruined: true });
        continue;
      }
      out.push({ id: `town_${gx + n}_${gz + n}`, x, z, hx, hz, door, height, roof, wall, locked: roll > 0.8 });
    }
  }
  return out;
}

/** Soot-darkened wall colour of a ruined house. */
function darken(c: number): number {
  const r = (c >> 16) & 255;
  const g = (c >> 8) & 255;
  const b = c & 255;
  return (Math.floor(r * 0.62) << 16) | (Math.floor(g * 0.6) << 8) | Math.floor(b * 0.58);
}

/**
 * Carve impact craters: a smooth bowl, then a thrown-up rim that falls back to the
 * old ground over half a radius.
 */
function carveCraters(terrain: Terrain, craters: { x: number; z: number; r: number; depth: number }[]): void {
  const res = terrain.size + 1;
  for (const c of craters) {
    const R = c.r * 1.5;
    for (let z = Math.max(0, Math.floor(c.z - R)); z <= Math.min(terrain.size, Math.ceil(c.z + R)); z++)
      for (let x = Math.max(0, Math.floor(c.x - R)); x <= Math.min(terrain.size, Math.ceil(c.x + R)); x++) {
        const d = detLen(x - c.x, z - c.z) / c.r;
        if (d >= 1.5) continue;
        const i = z * res + x;
        const rim = 1.6 * Math.max(0, 1 - Math.abs(d - 1) / 0.5);
        const bowl = d < 1 ? -c.depth * (1 - d * d) : 0;
        terrain.heights[i] = terrain.heights[i]! + bowl + rim;
      }
  }
}

/** A floating island (generator 'shard'): see Terrain.shard and DESIGN.md §8.7. */
function buildShard(def: RegionDef, worldSeed: number): StaticWorld {
  const isl = def.island;
  if (!isl) throw new Error(`Region ${def.id}: generator 'shard' needs an island`);
  if (2 * isl.radius * (1 + isl.wobble * 1.3) + 8 > def.size) throw new Error(`Region ${def.id}: island radius ${isl.radius} does not fit size ${def.size}`);
  // Shards are authored places: their shape ignores the per-world seed, so the
  // proxies baked into the content bundle match what you land on.
  void worldSeed;
  const seed = def.seed | 0;
  const size = def.size;
  const C = size / 2;
  const terrain = Terrain.shard({ seed, size, radius: isl.radius, wobble: isl.wobble, relief: isl.relief, plateau: isl.plateau, plateauHeight: isl.plateauHeight });
  carveCraters(terrain, isl.craters);
  // Frozen ponds (cold climate) have a flat bed just under the ice, which is walkable.
  const ponds = carvePonds(terrain, def.climate === 'cold' ? isl.ponds.map((p) => ({ ...p, depth: 0 })) : isl.ponds);
  const rivers = isl.rivers.map((r) => carveRiver(terrain, r, ponds));
  const nav = NavGrid.fromTerrain(terrain);
  // Frozen ponds (cold climate) are ice you can walk on.
  if (def.climate !== 'cold') for (const p of ponds) blockWater(nav, terrain, p);
  for (const r of rivers) blockRiver(nav, terrain, r);
  const buildings = [...def.buildings, ...townBuildings(def)].map(deriveBuilding);
  for (const b of buildings) blockWalls(nav, b);
  for (const l of def.lights) nav.blockCircle(l.x, l.z, 0.4);

  const rng = mulberry32(seed ^ 0x5eed);
  const props: PropInstance[] = [];
  const nearBuilding = (x: number, z: number, margin: number): boolean =>
    buildings.some((b) => Math.abs(x - b.x) < b.hx + margin && Math.abs(z - b.z) < b.hz + margin);
  const nearSite = (x: number, z: number, r: number): boolean =>
    def.sites.some((s) => (s.x - x) * (s.x - x) + (s.z - z) * (s.z - z) < r * r) ||
    def.placements.some((p) => (p.x - x) * (p.x - x) + (p.z - z) * (p.z - z) < 2.5 * 2.5);
  const clear = isl.town ? isl.town.radius + 6 : isl.plateau;
  // Roads (doors and docks to the hub, ground.ts) stay clear of trees and rocks.
  const hub = def.sites.find((s) => s.id === 'well') ?? { x: C, z: C };
  const roads = def.sites.filter((s) => s.id === 'dock' || s.id.startsWith('road_')).map((s) => [s.x, s.z, hub.x, hub.z] as const);
  const onRoad = (x: number, z: number, w: number): boolean =>
    // …and a clearing round the dock itself.
    roads.some(([ax, az]) => detLen(x - ax, z - az) < w * 3.5) ||
    roads.some(([ax, az, bx, bz]) => {
      const dx = bx - ax;
      const dz = bz - az;
      const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1)));
      return detLen(x - ax - dx * t, z - az - dz * t) < w;
    });
  const area = Math.PI * isl.radius * isl.radius;
  const attempts = Math.round((area / 16000) * 1300 * isl.trees);
  for (let i = 0; i < attempts; i++) {
    const x = 4 + rng() * (size - 8);
    const z = 4 + rng() * (size - 8);
    const yaw = rng() * Math.PI * 2;
    const scale = 0.75 + rng() * 0.6;
    const d = detLen(x - C, z - C);
    const clump = rng();
    if (d < clear || !terrain.onShard(x, z, 4) || nearBuilding(x, z, 3) || nearSite(x, z, 4) || onRoad(x, z, 3.5)) continue;
    if (!nav.walkable(x, z)) continue;
    if (clump > 0.35 + 0.65 * Math.min(1, (d - clear) / 50)) continue;
    props.push({ kind: def.climate === 'cold' || terrain.heightAt(x, z) > 9 ? 'pine' : 'oak', x, z, yaw, scale });
  }
  const rocks = Math.round((area / 16000) * 110);
  for (let i = 0; i < rocks; i++) {
    const x = 4 + rng() * (size - 8);
    const z = 4 + rng() * (size - 8);
    const yaw = rng() * Math.PI * 2;
    const scale = 0.5 + rng() * 1.4;
    // Rocks gather towards the broken rim.
    if (detLen(x - C, z - C) < clear - 6 || !terrain.onShard(x, z, 2) || nearSite(x, z, 3) || nearBuilding(x, z, 2) || onRoad(x, z, 2.5)) continue;
    if (terrain.edgeDistance(x, z) > 30 && rng() < 0.6) continue;
    props.push({ kind: 'rock', x, z, yaw, scale });
  }
  // Rubble from an impact: thrown out round each crater and fallen into the streets.
  if (isl.craters.length || isl.ruin > 0) {
    const rr = mulberry32(seed ^ 0xdeb15);
    const tr = isl.town?.radius ?? isl.plateau;
    const count = Math.round(isl.ruin * tr * 3 + isl.craters.reduce((n, c) => n + c.r * 4, 0));
    for (let i = 0; i < count; i++) {
      const c = isl.craters.length && rr() < 0.55 ? isl.craters[Math.floor(rr() * isl.craters.length)]! : null;
      const a = rr() * Math.PI * 2;
      const [sn, cs] = detSinCos(a);
      const dist = c ? c.r * (0.9 + rr() * 1.1) : rr() * tr;
      const x = (c ? c.x : C) + cs * dist;
      const z = (c ? c.z : C) + sn * dist;
      const yaw = rr() * Math.PI * 2;
      const scale = 0.35 + rr() * (c ? 1.4 : 0.7);
      if (!terrain.onShard(x, z, 3) || nearSite(x, z, 3) || nearBuilding(x, z, 1.5) || onRoad(x, z, 2) || !nav.walkable(x, z)) continue;
      props.push({ kind: 'rock', x, z, yaw, scale });
    }
  }
  for (const p of props) nav.blockCircle(p.x, p.z, propRadius(p));
  return finish({ region: def.id, def, terrain, nav, props, buildings, sites: def.sites, lights: lightsOf(def), models: [], spawn: def.spawn, ponds, rivers });
}

/**
 * Carve a river (DESIGN.md §8.3). The centreline is resampled about every metre; the
 * water sits 0.35 m under the bank and never rises downstream, so a hill in the way
 * becomes a little gorge. A river that starts in a pond takes the pond's level, and one
 * with `fall` runs on to the rim, where it keeps its level to the lip.
 */
function carveRiver(terrain: Terrain, def: { points: [number, number][]; width: number; depth: number; fall: boolean }, ponds: StaticWorld['ponds']): River {
  const pts: [number, number][] = [];
  for (let i = 0; i + 1 < def.points.length; i++) {
    const [ax, az] = def.points[i]!;
    const [bx, bz] = def.points[i + 1]!;
    const n = Math.max(1, Math.ceil(detLen(bx - ax, bz - az)));
    for (let k = 0; k < n; k++) pts.push([ax + ((bx - ax) * k) / n, az + ((bz - az) * k) / n]);
  }
  pts.push(def.points[def.points.length - 1]!);
  if (def.fall) {
    const [px, pz] = pts[pts.length - 2]!;
    const [lx, lz] = pts[pts.length - 1]!;
    const l = detLen(lx - px, lz - pz) || 1;
    const dx = (lx - px) / l;
    const dz = (lz - pz) / l;
    for (let k = 1; k <= 120 && terrain.onShard(pts[pts.length - 1]![0], pts[pts.length - 1]![1]); k++) pts.push([lx + dx * k, lz + dz * k]);
  }
  const [sx, sz] = pts[0]!;
  const source = ponds.find((p) => detLen(p.x - sx, p.z - sz) <= p.r + 1);
  const samples: [number, number, number][] = [];
  let level = source ? source.level : terrain.heightAt(sx, sz) - 0.35;
  for (const [x, z] of pts) {
    // Near the lip the ground falls away: hold the level so the water leaves level.
    const inPond = source !== undefined && detLen(source.x - x, source.z - z) <= source.r + 1;
    if (!inPond && terrain.onShard(x, z, 2)) level = Math.min(level - 0.01, terrain.heightAt(x, z) - 0.35);
    else if (samples.length) level -= 0.01;
    samples.push([x, z, level]);
  }
  const w = def.width;
  // Banks widen with the cut, so a deep stretch becomes a valley, not a slot.
  let maxCut = 0;
  for (const [x, z, l] of samples) if (terrain.onShard(x, z, 2)) maxCut = Math.max(maxCut, terrain.heightAt(x, z) - l);
  const bankFor = (cut: number): number => 2.5 + 3 * Math.max(0, cut);
  const res = terrain.size + 1;
  let minX = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxZ = -Infinity;
  for (const [x, z] of samples) {
    minX = Math.min(minX, x);
    minZ = Math.min(minZ, z);
    maxX = Math.max(maxX, x);
    maxZ = Math.max(maxZ, z);
  }
  const R = w + bankFor(maxCut);
  const orig = terrain.heights.slice();
  for (let z = Math.max(0, Math.floor(minZ - R)); z <= Math.min(terrain.size, Math.ceil(maxZ + R)); z++)
    for (let x = Math.max(0, Math.floor(minX - R)); x <= Math.min(terrain.size, Math.ceil(maxX + R)); x++) {
      const near = nearestOnRiver(samples, x, z);
      if (near.d >= R) continue;
      const i = z * res + x;
      const d = near.d / w;
      const bank = bankFor(orig[i]! - near.level);
      if (d < 1) terrain.heights[i] = Math.min(terrain.heights[i]!, near.level - def.depth * (1 - d * d) - 0.15);
      else if (near.d < w + bank) {
        // Smoothstep from the waterline up to the untouched ground.
        const t = (near.d - w) / bank;
        terrain.heights[i] = Math.min(terrain.heights[i]!, lerpNum(near.level - 0.15, orig[i]!, t * t * (3 - 2 * t)));
      }
    }
  return { width: w, samples, fall: def.fall };
}

/** Distance from (x, z) to a river's centreline, and the water level there. */
export function nearestOnRiver(samples: River['samples'], x: number, z: number): { d: number; level: number } {
  let best = Infinity;
  let level = 0;
  for (let i = 0; i + 1 < samples.length; i++) {
    const [ax, az, al] = samples[i]!;
    const [bx, bz, bl] = samples[i + 1]!;
    const dx = bx - ax;
    const dz = bz - az;
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1)));
    const d = detLen(x - ax - dx * t, z - az - dz * t);
    if (d < best) {
      best = d;
      level = al + (bl - al) * t;
    }
  }
  return { d: best, level };
}

/** River water is not walkable: block the cells under its surface. */
function blockRiver(nav: NavGrid, terrain: Terrain, r: River): void {
  const done = new Set<number>();
  for (const [sx, sz] of r.samples) {
    for (let z = Math.floor(sz - r.width - 1); z <= Math.ceil(sz + r.width + 1); z++)
      for (let x = Math.floor(sx - r.width - 1); x <= Math.ceil(sx + r.width + 1); x++) {
        const key = z * 65536 + x;
        if (done.has(key) || !terrain.inBounds(x + 0.5, z + 0.5)) continue;
        done.add(key);
        const near = nearestOnRiver(r.samples, x + 0.5, z + 0.5);
        if (near.d < r.width + 0.3 && terrain.heightAt(x + 0.5, z + 0.5) < near.level + 0.15) nav.blockCircle(x + 0.5, z + 0.5, 0.4);
      }
  }
}

/**
 * Carve each pond's basin: the water surface sits just below the lowest ground on its
 * rim, and the bed falls away as a smooth bowl, so the water never spills.
 */
function carvePonds(terrain: Terrain, ponds: { x: number; z: number; r: number; depth: number }[]): StaticWorld['ponds'] {
  const res = terrain.size + 1;
  const out: StaticWorld['ponds'] = [];
  for (const p of ponds) {
    let rim = Infinity;
    for (let k = 0; k < 32; k++) {
      // 32 rim samples, rotated by integer steps of a known cos/sin pair: exact everywhere.
      const [s, c] = RIM[k]!;
      rim = Math.min(rim, terrain.heightAt(p.x + c * p.r, p.z + s * p.r));
    }
    const level = rim - 0.25;
    const R = p.r + 2;
    for (let z = Math.max(0, Math.floor(p.z - R)); z <= Math.min(terrain.size, Math.ceil(p.z + R)); z++)
      for (let x = Math.max(0, Math.floor(p.x - R)); x <= Math.min(terrain.size, Math.ceil(p.x + R)); x++) {
        const d = detLen(x - p.x, z - p.z) / p.r;
        const i = z * res + x;
        if (d < 1) terrain.heights[i] = Math.min(terrain.heights[i]!, level - p.depth * (1 - d * d) - 0.15);
        else if (d < R / p.r) terrain.heights[i] = Math.min(terrain.heights[i]!, lerpNum(level - 0.15, terrain.heights[i]!, (d - 1) / (R / p.r - 1)));
      }
    out.push({ x: p.x, z: p.z, r: p.r, level });
  }
  return out;
}

const lerpNum = (a: number, b: number, t: number): number => a + (b - a) * t;
const RIM: [number, number][] = Array.from({ length: 32 }, (_, k) => detSinCos((k / 32) * Math.PI * 2));

/** Water is not walkable: block the cells whose ground lies under a pond's surface. */
function blockWater(nav: NavGrid, terrain: Terrain, p: StaticWorld['ponds'][number]): void {
  for (let z = Math.floor(p.z - p.r - 1); z <= Math.ceil(p.z + p.r + 1); z++)
    for (let x = Math.floor(p.x - p.r - 1); x <= Math.ceil(p.x + p.r + 1); x++)
      if (terrain.heightAt(x + 0.5, z + 0.5) < p.level + 0.15) nav.blockCircle(x + 0.5, z + 0.5, 0.4);
}

/**
 * Hand-drawn ASCII dungeon (an Ultima-style tile map): '#' wall, '.' floor,
 * 'P' pillar, 'r' rubble, ' ' solid rock. Each character is `cell` metres.
 */
function buildAscii(def: RegionDef): StaticWorld {
  const map = def.map ?? [];
  const cell = def.cell;
  const size = def.size;
  const terrain = Terrain.flat(size, 0, -10);
  const nav = new NavGrid(size, size);
  nav.blocked.fill(1);
  const props: PropInstance[] = [];
  const at = (cx: number, cz: number): string => map[cz]?.[cx] ?? ' ';
  const solid = (ch: string): boolean => ch === '#' || ch === ' ';

  for (let cz = 0; cz < map.length; cz++) {
    for (let cx = 0; cx < map[cz]!.length; cx++) {
      const ch = at(cx, cz);
      const wx = cx * cell + cell / 2;
      const wz = cz * cell + cell / 2;
      if (solid(ch)) {
        // Only walls that border floor are rendered.
        let border = false;
        for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]] as const) {
          if (!solid(at(cx + dx, cz + dz))) border = true;
        }
        if (border) props.push({ kind: 'wall', x: wx, z: wz, yaw: 0, scale: cell });
        for (let z = cz * cell; z < (cz + 1) * cell; z++) for (let x = cx * cell; x < (cx + 1) * cell; x++) nav.setOpaque(x, z);
        continue;
      }
      for (let z = cz * cell; z < (cz + 1) * cell; z++) for (let x = cx * cell; x < (cx + 1) * cell; x++) nav.setBlocked(x, z, false);
      if (ch === 'P') {
        props.push({ kind: 'pillar', x: wx, z: wz, yaw: 0, scale: 1 });
        nav.blockCircle(wx, wz, 0.6);
      } else if (ch === 'r') {
        props.push({ kind: 'rubble', x: wx, z: wz, yaw: (cx * 7 + cz * 3) % 6, scale: 1 });
        nav.blockCircle(wx, wz, 0.7);
      }
    }
  }
  for (const l of def.lights) nav.blockCircle(l.x, l.z, 0.3);
  return finish({ region: def.id, def, terrain, nav, props, buildings: [], sites: def.sites, lights: lightsOf(def), models: [], spawn: def.spawn, ponds: [] });
}

function decodeHeights(b64: string, count: number): Float32Array {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const view = new DataView(bytes.buffer);
  const out = new Float32Array(count);
  for (let i = 0; i < count; i++) out[i] = view.getFloat32(i * 4, true);
  return out;
}

export function encodeHeights(heights: Float32Array): string {
  const view = new DataView(new ArrayBuffer(heights.length * 4));
  heights.forEach((h, i) => view.setFloat32(i * 4, h, true));
  const bytes = new Uint8Array(view.buffer);
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/** Region authored in Blender and exported as a manifest (DESIGN.md §13). */
function buildManifest(def: RegionDef, manifest: RegionManifest, worldSeed: number): StaticWorld {
  const res = manifest.size + 1;
  // A shard edited in Blender keeps its outline (nav keeps clear of the edge).
  void worldSeed;
  const island = def.island ? islandShape({ seed: def.seed | 0, size: manifest.size, radius: def.island.radius, wobble: def.island.wobble }) : null;
  const terrain = new Terrain(manifest.size, def.water, decodeHeights(manifest.heights, res * res), island);
  const nav = NavGrid.fromTerrain(terrain);
  const ponds = manifest.water.map((p) => ({ ...p }));
  for (const p of ponds) blockWater(nav, terrain, p);
  const rivers: River[] = manifest.rivers.map((r) => ({ width: r.width, fall: r.fall, samples: r.samples.map((s) => [...s] as [number, number, number]) }));
  for (const r of rivers) blockRiver(nav, terrain, r);
  const buildings = def.buildings.map(deriveBuilding);
  for (const b of buildings) blockWalls(nav, b);
  for (const l of def.lights) nav.blockCircle(l.x, l.z, 0.4);
  const props: PropInstance[] = manifest.props.map((p) => ({ kind: p.kind, x: p.x, z: p.z, yaw: p.yaw, scale: p.scale }));
  for (const p of manifest.props) if (p.radius) nav.blockCircle(p.x, p.z, p.radius);
  for (const r of manifest.navBlocks) nav.blockRect(r.x, r.z, r.hx, r.hz);
  for (const c of manifest.colliders) {
    nav.blockRect(c.x, c.z, c.hx, c.hz);
    for (let z = Math.floor(c.z - c.hz); z < Math.ceil(c.z + c.hz); z++) for (let x = Math.floor(c.x - c.hx); x < Math.ceil(c.x + c.hx); x++) nav.setOpaque(x, z);
  }
  const splat = manifest.splat ? decodeBytes(manifest.splat, res * res * 4) : undefined;
  return finish({ region: def.id, def, terrain, nav, props, buildings, sites: def.sites, lights: lightsOf(def), models: manifest.models, colliders: manifest.colliders, interiors: manifest.interiors, splat, spawn: def.spawn, ponds, rivers });
}

export function buildRegion(def: RegionDef, worldSeed: number, manifests: Record<string, RegionManifest> = {}): StaticWorld {
  switch (def.generator) {
    case 'valley':
      return buildValley(def, worldSeed);
    case 'ascii':
      return buildAscii(def);
    case 'shard':
      return buildShard(def, worldSeed);
    case 'manifest': {
      const m = def.manifest ? manifests[def.manifest] : undefined;
      if (!m) throw new Error(`Region ${def.id}: manifest '${def.manifest}' not in bundle`);
      return buildManifest(def, m, worldSeed);
    }
  }
}
