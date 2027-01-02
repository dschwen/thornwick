import { applyFelled } from '../world/felling';
import type { RegionDef, StoryEventDef, Condition } from '../content/schema';
import type { ContentDB } from '../content/db';
import type { Entity } from '../ecs';
import { buildRegion } from '../world/worldgen';
import { spawnRegionContent } from './spawn';
import type { FlagValue, Simulation } from './simulation';

/**
 * Story events (DESIGN.md §12.5): scripted world changes driven by story progress, not
 * by the clock. An event fires once, the first time its condition holds, and stamps the
 * flag `event_<id>` with the game minute. Its actions happen `delay` minutes later:
 * orbit changes are computed by the cosmos from that flag on every machine; flags,
 * region states, cutscenes, messages and scripts are applied here, on the host, and
 * marked done with `event_<id>_done`.
 */
export function storySystem(sim: Simulation): void {
  let fired = false;
  for (const ev of sim.db.bundle.events) {
    const key = `event_${ev.id}`;
    if (sim.flags[key] === undefined) {
      if (!holds(sim, ev)) continue;
      sim.flags[key] = ev.when.start ? 0 : Math.round(sim.minutes);
      fired = true;
    }
    const at = Number(sim.flags[key]) + ev.delay;
    if (sim.flags[`${key}_done`] !== undefined || sim.minutes < at) continue;
    sim.flags[`${key}_done`] = Math.round(sim.minutes);
    fired = true;
    for (const a of ev.actions) {
      if ('flag' in a) sim.flags[a.flag] = (a.value ?? Math.round(sim.minutes)) as FlagValue;
      else if ('region' in a) setRegionState(sim, a.region, a.state);
      else if ('cutscene' in a) for (const p of sim.players.keys()) sim.send(p, { t: 'cutscene', id: a.cutscene, at: Math.round(sim.minutes) });
      else if ('message' in a) sim.message(null, a.message);
      else if ('script' in a) sim.runScript(a.script, { event: ev.id });
    }
  }
  if (fired) {
    sim.cosmos.syncFlags(sim.flags);
    for (const p of sim.players.values()) p.journalDirty = true;
  }
}

/** Whether a story condition holds (ROADMAP 3): barks, schedules and shop stock use it. */
export function conditionHolds(sim: Simulation, c: Condition | undefined): boolean {
  if (!c) return true;
  let ok = true;
  if (c.flag !== undefined) {
    const v = sim.flags[c.flag];
    ok = c.value !== undefined ? v === c.value : v !== undefined && v !== false && v !== 0 && v !== '';
  }
  if (ok && c.quest !== undefined) {
    const q = sim.quests.get(c.quest);
    ok = !!q && (c.complete ? q.complete : q.stage >= (c.stage ?? 1) || q.complete);
  }
  return c.not ? !ok : ok;
}

function holds(sim: Simulation, ev: StoryEventDef): boolean {
  const w = ev.when;
  if (w.start) return true;
  if (w.quest === undefined && w.flag === undefined) return false;
  if (w.quest !== undefined) {
    const q = sim.quests.get(w.quest);
    if (!q || (w.stage !== undefined && q.stage < w.stage && !q.complete)) return false;
  }
  // Event stamps are game minutes, and 0 is a minute: only unset or false means no.
  if (w.flag !== undefined && (sim.flags[w.flag] === undefined || sim.flags[w.flag] === false)) return false;
  return true;
}

/** The region definition in force for `id`: its base, or the state the flag `region_<id>` names. */
export function activeRegionDef(db: ContentDB, id: string, flags: Record<string, unknown>): RegionDef | undefined {
  const base = db.regions.get(id);
  const state = flags[`region_${id}`];
  if (typeof state !== 'string') return base;
  const def = db.bundle.regionStates.find((s) => s.replaces === id && s.state === state);
  return def ? { ...def, id } : base;
}

/** The state each region is in, for the welcome message (clients build the same terrain). */
export function regionStates(flags: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(flags)) if (k.startsWith('region_') && typeof v === 'string') out[k.slice(7)] = v;
  return out;
}

/**
 * Put a region into another state (DESIGN.md §12.5): rebuild its static world from the
 * state's definition, take away what the old state placed there, and place the new
 * state's content. Party members caught there are moved to the new state's spawn.
 * Everything the new state places counts as changed, so saves keep it (on load only
 * the static world is rebuilt, see `rebuildRegionStates`).
 */
export function setRegionState(sim: Simulation, id: string, state: string): void {
  if (sim.flags[`region_${id}`] === state) return;
  sim.flags[`region_${id}`] = state;
  const def = activeRegionDef(sim.db, id, sim.flags);
  if (!def || !sim.regions.has(id)) return;
  for (const e of [...sim.world.query('authored', 'transform')]) {
    if (sim.world.get(e, 'transform')!.region === id && !sim.world.has(e, 'owner')) sim.destroy(e);
  }
  // Loose items and corpses of the old state go too; parties stay.
  for (const e of [...sim.world.query('transform')]) {
    if (sim.world.get(e, 'transform')!.region === id && !sim.world.has(e, 'owner')) sim.destroy(e);
  }
  for (const k of [...sim.doorCells.keys()]) if (k.startsWith(`${id}:`)) sim.doorCells.delete(k);
  sim.regions.set(id, buildRegion(def, sim.seed, sim.db.bundle.manifests));
  applyFelled(sim.region(id), sim.flags);
  sim.hashes.delete(id);
  const before = new Set<Entity>(sim.world.entities);
  spawnRegionContent(sim, id);
  for (const e of sim.world.entities) if (!before.has(e)) sim.touched.add(e);
  const spawn = def.spawn;
  let i = 0;
  for (const e of sim.world.query('owner', 'transform')) {
    const t = sim.world.get(e, 'transform')!;
    if (t.region !== id) continue;
    const nav = sim.region(id).nav;
    const p = nav.nearestWalkable(spawn.x + (i % 3) * 1.2, spawn.z + Math.floor(i / 3) * 1.2) ?? spawn;
    t.x = p.x;
    t.z = p.z;
    i++;
    sim.world.remove(e, 'intent');
    const m = sim.world.get(e, 'mover');
    if (m) Object.assign(m, { path: [], index: 0, pending: null });
    sim.markDirty(e);
  }
}

/** After loading a save: build each region's static world for the state its flag names. */
export function rebuildRegionStates(sim: Simulation): void {
  for (const id of Object.keys(regionStates(sim.flags))) {
    const def = activeRegionDef(sim.db, id, sim.flags);
    if (!def || !sim.regions.has(id)) continue;
    for (const k of [...sim.doorCells.keys()]) if (k.startsWith(`${id}:`)) sim.doorCells.delete(k);
    sim.regions.set(id, buildRegion(def, sim.seed, sim.db.bundle.manifests));
    applyFelled(sim.region(id), sim.flags);
  }
}
