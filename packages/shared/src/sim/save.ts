import { applyFelled } from '../world/felling';
import { fogDecode, fogEncode, fogSpec } from '../world/fog';
import { rebuildRegionStates } from './story';
import { COMPONENT_NAMES, type Components } from '../components';
import type { Entity } from '../ecs';
import { rebuildDynamicNav } from './spawn';
import type { FlagValue, QuestState, Simulation } from './simulation';

/**
 * Diff-based save games (DESIGN.md §17): authored entities that never changed are
 * not stored — they are rebuilt from content — so saves stay small.
 */
export const SAVE_VERSION = 2;

export interface SavedEntity {
  id: number;
  c: Partial<Components>;
}

export interface SaveGame {
  v: number;
  seed: number;
  content: string;
  time: number;
  tick: number;
  minutes: number;
  rng: number;
  nextId: number;
  flags: Record<string, FlagValue>;
  quests: [string, QuestState][];
  kills: Record<string, number>;
  shopStock: Record<string, Record<string, number>>;
  timers: { at: number; script: string; args: Record<string, unknown> }[];
  /** `fog`: explored cells by region (base64 bitsets, DESIGN.md §15.1). */
  players: { id: string; name: string; keywords: string[]; flags?: Record<string, FlagValue>; fog?: Record<string, string> }[];
  entities: SavedEntity[];
  removedAuthored: string[];
  navOverrides: Record<string, { x: number; z: number; block: boolean }[]>;
  stored: Record<string, SavedEntity[]>;
}

/** Version upgrades. Each entry migrates a save *from* that version to the next. */
export const MIGRATIONS: Record<number, (s: Record<string, unknown>) => Record<string, unknown>> = {
  1: (s) => ({ ...s, v: 2, timers: [], stored: {}, navOverrides: {} }),
};

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

function dump(sim: Simulation, e: Entity): Partial<Components> {
  const c: Record<string, unknown> = {};
  for (const name of COMPONENT_NAMES) {
    const v = sim.world.get(e, name);
    if (v !== undefined) c[name] = clone(v);
  }
  return c as Partial<Components>;
}

export function serializeSave(sim: Simulation): SaveGame {
  const entities: SavedEntity[] = [];
  for (const e of [...sim.world.entities].sort((a, b) => a - b)) {
    if (!sim.world.has(e, 'authored') || sim.touched.has(e)) entities.push({ id: e, c: dump(sim, e) });
  }
  const navOverrides: SaveGame['navOverrides'] = {};
  for (const [id, r] of sim.regions) if (r.def.navOverrides.length) navOverrides[id] = clone(r.def.navOverrides);
  return {
    v: SAVE_VERSION,
    seed: sim.seed,
    content: sim.db.hash,
    time: sim.time,
    tick: sim.tick,
    minutes: sim.minutes,
    rng: sim.rng.state,
    nextId: sim.world.nextEntityId,
    flags: clone(sim.flags),
    quests: clone([...sim.quests.entries()]),
    kills: clone(sim.kills),
    shopStock: clone(sim.shopStock),
    timers: clone(sim.timers),
    players: [...sim.players.values()].map((p) => ({ id: p.id, name: p.name, keywords: [...p.keywords], flags: { ...p.flags }, fog: Object.fromEntries(Object.entries(p.explored).map(([r, b]) => [r, fogEncode(b)])) })),
    entities,
    removedAuthored: [...sim.removedAuthored],
    navOverrides,
    stored: clone(sim.storedParties),
  };
}

export function migrate(raw: Record<string, unknown>): SaveGame {
  let s = raw;
  let guard = 0;
  while (typeof s.v === 'number' && s.v < SAVE_VERSION && guard++ < 50) {
    const m = MIGRATIONS[s.v];
    if (!m) throw new Error(`No migration from save version ${s.v}`);
    s = m(s);
  }
  if (s.v !== SAVE_VERSION) throw new Error(`Unsupported save version ${String(s.v)}`);
  return s as unknown as SaveGame;
}

function restoreEntity(sim: Simulation, id: Entity, c: Partial<Components>): void {
  if (sim.world.alive(id)) for (const name of COMPONENT_NAMES) sim.world.remove(id, name);
  else sim.world.create(id);
  for (const name of COMPONENT_NAMES) {
    const v = c[name];
    if (v !== undefined) sim.world.add(id, name, clone(v) as never);
  }
  const a = sim.world.get(id, 'authored');
  if (a) sim.authoredIndex.set(a.id, id);
}

/**
 * Content ids renamed since the save (bundle.aliases): regions, item and creature defs,
 * and quest ids are mapped to their new names before anything is restored.
 */
function applyAliases(sim: Simulation, s: SaveGame): void {
  const a = sim.db.bundle.aliases;
  const re = (m: Record<string, string>, id: string): string => m[id] ?? id;
  const fix = (c: Partial<Components>): void => {
    if (c.transform) c.transform.region = re(a.regions, c.transform.region);
    if (c.usable?.portal) c.usable.portal.region = re(a.regions, c.usable.portal.region);
    if (c.item) c.item.def = re(a.items, c.item.def);
    if (c.actor) c.actor.def = re(a.creatures, c.actor.def);
  };
  for (const e of s.entities) fix(e.c);
  for (const party of Object.values(s.stored ?? {})) for (const e of party) fix(e.c);
  s.quests = s.quests.map(([id, q]) => [re(a.quests, id), q]);
  if (s.navOverrides) s.navOverrides = Object.fromEntries(Object.entries(s.navOverrides).map(([r, o]) => [re(a.regions, r), o]));
}

/** Load a save into a freshly constructed Simulation (same seed & content). */
export function loadSave(sim: Simulation, raw: Record<string, unknown>): void {
  const s = migrate(raw);
  applyAliases(sim, s);
  if (s.content !== sim.db.hash) console.warn(`[save] content changed since save (${s.content} → ${sim.db.hash}); loading anyway`);
  sim.time = s.time;
  sim.tick = s.tick;
  sim.minutes = s.minutes;
  sim.rng.state = s.rng;
  sim.flags = clone(s.flags);
  // Felled trees (DESIGN.md §8.1) are static-world changes kept as flags.
  for (const r of sim.regions.values()) applyFelled(r, sim.flags);
  sim.cosmos.syncFlags(sim.flags);
  rebuildRegionStates(sim);
  sim.quests = new Map(clone(s.quests));
  sim.kills = clone(s.kills);
  sim.shopStock = clone(s.shopStock);
  sim.timers = clone(s.timers);
  sim.storedParties = clone(s.stored ?? {});
  for (const id of s.removedAuthored) {
    const e = sim.authoredIndex.get(id);
    if (e !== undefined) sim.destroy(e);
    sim.removedAuthored.add(id);
  }
  for (const se of s.entities) restoreEntity(sim, se.id, se.c);
  sim.world.nextEntityId = s.nextId;
  // A region renamed or removed since the save: carry whatever stood there to the start.
  const start = sim.db.regions.get(sim.startRegion)!.spawn;
  for (const e of sim.world.query('transform')) {
    const t = sim.world.get(e, 'transform')!;
    if (sim.db.regions.has(t.region)) continue;
    const id = sim.world.get(e, 'authored')?.id;
    const home = id === undefined ? undefined : [...sim.db.regions.values()].map((r) => ({ r, p: r.placements.find((p) => p.id === id) })).find((h) => h.p);
    console.warn(`[save] region '${t.region}' no longer exists; moving entity ${e} to ${home?.r.id ?? sim.startRegion}`);
    if (home?.p) {
      t.region = home.r.id;
      t.x = home.p.x;
      t.z = home.p.z;
    } else {
      t.region = sim.startRegion;
      t.x = start.x + (e % 5) * 0.8;
      t.z = start.z + (Math.floor(e / 5) % 5) * 0.8;
    }
  }
  for (const [region, ov] of Object.entries(s.navOverrides ?? {})) {
    const r = sim.regions.get(region);
    if (!r) continue;
    r.def.navOverrides = clone(ov);
    for (const o of ov) r.nav.setBlocked(o.x, o.z, o.block);
  }
  rebuildDynamicNav(sim);
  for (const p of s.players) {
    const st = sim.ensurePlayer(p.id, p.name);
    for (const k of p.keywords) st.keywords.add(k);
    Object.assign(st.flags, p.flags ?? {});
    for (const [r, b64] of Object.entries(p.fog ?? {})) {
      const bits = sim.regions.has(r) ? fogDecode(fogSpec(sim.region(r)), b64) : null;
      if (bits) st.explored[r] = bits;
    }
  }
  // Everything restored counts as touched so the next save keeps it.
  for (const se of s.entities) sim.touched.add(se.id);
  sim.dirty.clear();
  sim.removed = [];
}

/** Detach a player's party (and everything they carry) when they leave a co-op world. */
export function storeParty(sim: Simulation, playerId: string): void {
  const party = sim.partyOf(playerId);
  if (!party.length) return;
  const all: Entity[] = [];
  const visit = (e: Entity): void => {
    all.push(e);
    for (const c of sim.childrenOf(e)) visit(c);
  };
  party.forEach(visit);
  sim.storedParties[playerId] = all.map((e) => {
    const c = dump(sim, e);
    delete c.intent;
    return { id: e, c };
  });
  for (const p of party) sim.destroy(p);
}

/** Re-create a stored party with fresh entity ids. Returns true if there was one. */
/** Format tag of a portable character file. */
export const PARTY_FILE = 'thornwick-party';

export interface PartyFile {
  kind: typeof PARTY_FILE;
  v: 1;
  content: string;
  entities: SavedEntity[];
}

/**
 * The player's party with everything it carries, as a portable character file
 * (DESIGN.md §17). Nothing in the world changes.
 */
export function exportParty(sim: Simulation, playerId: string): PartyFile {
  const all: Entity[] = [];
  const visit = (e: Entity): void => {
    all.push(e);
    for (const c of sim.childrenOf(e)) visit(c);
  };
  sim.partyOf(playerId).forEach(visit);
  return {
    kind: PARTY_FILE,
    v: 1,
    content: sim.db.hash,
    entities: all.map((e) => {
      const c = dump(sim, e);
      delete c.intent;
      delete c.authored;
      return { id: e, c };
    }),
  };
}

/**
 * Bring a character file's party into this world for `playerId`: ownership moves to the
 * new player, the adventurers arrive at the world's spawn, and anything the file names
 * that this content doesn't know is left behind. Returns false for a file that isn't one.
 */
export function importParty(sim: Simulation, playerId: string, file: unknown): boolean {
  const f = file as Partial<PartyFile>;
  if (!f || f.kind !== PARTY_FILE || f.v !== 1 || !Array.isArray(f.entities) || f.entities.length > 400) return false;
  const known = (c: Partial<Components>): boolean =>
    (!c.item || sim.db.items.has(c.item.def)) && (!c.actor || sim.db.creatures.has(c.actor.def) || !!c.owner);
  const entities = f.entities.filter((e) => e && typeof e.id === 'number' && e.c && known(e.c));
  const leaders = entities.filter((e) => e.c.owner);
  if (!leaders.length || leaders.length > 6) return false;
  const region = sim.startRegion;
  const spawn = sim.db.regions.get(region)!.spawn;
  leaders.forEach((e, i) => {
    e.c.owner = { ...e.c.owner!, playerId };
    if (e.c.transform) e.c.transform = { ...e.c.transform, region, x: spawn.x + (i % 2) * 1.2, z: spawn.z + Math.floor(i / 2) * 1.2 };
  });
  for (const e of entities) if (!e.c.owner && e.c.transform) e.c.transform = { ...e.c.transform, region };
  sim.storedParties[playerId] = clone(entities);
  return restoreParty(sim, playerId);
}

export function restoreParty(sim: Simulation, playerId: string): boolean {
  const stored = sim.storedParties[playerId];
  if (!stored?.length) return false;
  delete sim.storedParties[playerId];
  const remap = new Map<number, Entity>();
  for (const se of stored) remap.set(se.id, sim.world.create());
  for (const se of stored) {
    const id = remap.get(se.id)!;
    const c = clone(se.c);
    if (c.contained) c.contained.parent = remap.get(c.contained.parent) ?? c.contained.parent;
    if (c.equipped) c.equipped.owner = remap.get(c.equipped.owner) ?? c.equipped.owner;
    if (c.combatant) c.combatant.lastAttacker = null;
    if (c.mover) c.mover = { path: [], index: 0, pending: null };
    for (const name of COMPONENT_NAMES) {
      const v = c[name];
      if (v !== undefined) sim.world.add(id, name, v as never);
    }
    sim.markDirty(id);
  }
  return true;
}
