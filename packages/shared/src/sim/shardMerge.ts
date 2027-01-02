import type { ContentDB } from '../content/db';
import { COMPONENT_NAMES, type Components } from '../components';
import type { Entity } from '../ecs';
import { loadSave, serializeSave, storeParty, type SaveGame } from './save';
import type { ScriptRegistry } from './script';
import { Simulation } from './simulation';

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

/**
 * Join the saves of a world split into region shards (DESIGN.md §7.8) into one save, for
 * when the world runs unsplit again or under a different split. Every shard simulates a
 * whole copy of the world but only its own regions are live, so the merge takes
 *  - each region's entities (with what they carry) and removed authored entities from the
 *    shard that owned the region,
 *  - each player's party and player record from the shard that holds it (`directory`),
 *  - world flags, quests and the clock from the first shard (the shards share them).
 * Authored entities keep their ids (every shard builds them identically from content);
 * anything spawned in play gets a fresh id.
 */
export function mergeShardSaves(
  content: { db: ContentDB; scripts: ScriptRegistry },
  seed: number,
  parts: (Record<string, unknown> | null)[],
  ownerOf: (region: string) => number,
  directory: Record<string, number>,
): SaveGame | null {
  const sims = parts.map((p) => {
    if (!p) return null;
    const s = new Simulation({ seed, db: content.db, scripts: content.scripts });
    loadSave(s, p);
    return s;
  });
  const baseIdx = sims.findIndex(Boolean);
  if (baseIdx < 0) return null;
  const base = sims[baseIdx]!;
  const isParty = (sim: Simulation, e: Entity): boolean => sim.world.has(e, 'owner') && sim.world.has(e, 'actor');

  // Parties first, out of every copy: they come back from the shard that holds them.
  const parties = new Map<string, { from: Simulation; stored: NonNullable<Simulation['storedParties'][string]> }>();
  const players = new Set<string>();
  for (const s of sims) if (s) for (const pid of [...s.players.keys(), ...Object.keys(s.storedParties)]) players.add(pid);
  for (const pid of players) {
    const holder = sims[directory[pid] ?? baseIdx] ?? base;
    for (const s of sims) if (s) storeParty(s, pid);
    const stored = holder.storedParties[pid];
    if (stored) parties.set(pid, { from: holder, stored });
  }

  // Regions from their owners.
  for (const r of content.db.regions.keys()) {
    const src = sims[ownerOf(r)];
    if (!src || src === base) continue;
    for (const e of [...base.world.query('transform')]) if (base.world.get(e, 'transform')!.region === r && !isParty(base, e)) base.destroy(e);
    const placed = new Set(content.db.regions.get(r)!.placements.map((p) => p.id));
    for (const id of src.removedAuthored) if (placed.has(id)) base.removedAuthored.add(id);
    const roots = [...src.world.query('transform')].filter((e) => src.world.get(e, 'transform')!.region === r && !isParty(src, e));
    transplant(base, src, roots);
    base.regions.get(r)!.def.navOverrides = clone(src.regions.get(r)!.def.navOverrides);
  }

  base.storedParties = {};
  for (const [pid, { from, stored }] of parties) {
    base.storedParties[pid] = stored;
    const rec = from.players.get(pid);
    if (rec) {
      const st = base.ensurePlayer(pid, rec.name, rec.locale);
      st.keywords = new Set(rec.keywords);
      st.flags = { ...rec.flags };
      st.explored = Object.fromEntries(Object.entries(rec.explored).map(([r, b]) => [r, b.slice()]));
    }
  }
  return serializeSave(base);
}

/** Copy entities (and everything they carry) from one simulation into another. */
function transplant(base: Simulation, src: Simulation, roots: Entity[]): void {
  const all: Entity[] = [];
  const visit = (e: Entity): void => {
    all.push(e);
    for (const c of src.childrenOf(e)) visit(c);
  };
  roots.forEach(visit);
  const remap = new Map<Entity, Entity>();
  for (const e of all) {
    const a = src.world.get(e, 'authored');
    if (a) {
      // The same authored entity elsewhere in the base copy (it wandered): this one wins.
      const there = base.authoredIndex.get(a.id);
      if (there !== undefined) base.destroy(there);
      base.removedAuthored.delete(a.id);
    }
    const id = a && !base.world.alive(e) ? base.world.create(e) : base.world.create();
    remap.set(e, id);
    if (a) base.authoredIndex.set(a.id, id);
  }
  for (const e of all) {
    const id = remap.get(e)!;
    const c: Partial<Components> = {};
    for (const name of COMPONENT_NAMES) {
      const v = src.world.get(e, name);
      if (v !== undefined) (c as Record<string, unknown>)[name] = clone(v);
    }
    if (c.contained) c.contained.parent = remap.get(c.contained.parent) ?? c.contained.parent;
    if (c.equipped) c.equipped.owner = remap.get(c.equipped.owner) ?? c.equipped.owner;
    for (const name of COMPONENT_NAMES) {
      const v = c[name];
      if (v !== undefined) base.world.add(id, name, v as never);
    }
    base.touched.add(id);
  }
}
