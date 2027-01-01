import type { Entity } from '../ecs';
import { applyEffectTo, damage, heal } from './combat';
import { countItems, giveItem, spawnItem, takeItems } from './items';
import { openDoor } from './movement';
import { setQuestStage } from './quests';
import type { FlagValue, Simulation } from './simulation';
import { spawnCreature } from './spawn';

/**
 * The narrow API content scripts get (DESIGN.md §12.3). Scripts never touch the ECS
 * directly, which keeps them replicable, save-safe and — later — sandboxable.
 */
export interface ScriptContext {
  /** Local hour where the players start; hourIn for any other region's shard. */
  readonly hour: number;
  /** Game clock in minutes (the cosmos's time). */
  readonly minutes: number;
  readonly time: number;
  hourIn(region: string): number;
  rng(): number;
  flag(name: string): FlagValue | undefined;
  setFlag(name: string, value: FlagValue): void;
  /** Per-player flags (§11.5). */
  playerFlag(player: string, name: string): FlagValue | undefined;
  setPlayerFlag(player: string, name: string, value: FlagValue): void;
  quest(id: string): number;
  setQuest(id: string, stage: number): void;
  learn(player: string, keyword: string): void;
  message(player: string | null, key: string, params?: Record<string, string | number>): void;
  say(e: Entity, text: string): void;
  party(player: string): Entity[];
  has(player: string, item: string, qty?: number): boolean;
  take(player: string, item: string, qty?: number): boolean;
  give(actor: Entity, item: string, qty?: number): void;
  spawnItem(def: string, qty: number, region: string, x: number, z: number): Entity;
  spawnCreature(def: string, region: string, x: number, z: number): Entity;
  destroy(e: Entity): void;
  position(e: Entity): { region: string; x: number; z: number } | null;
  itemDef(e: Entity): string | null;
  authored(id: string): Entity | null;
  setLocked(e: Entity, locked: boolean): void;
  setOpen(e: Entity, open: boolean): void;
  heal(e: Entity, amount: number): void;
  hurt(e: Entity, amount: number): void;
  effect(e: Entity, effect: string): void;
  fx(region: string, fx: string, x: number, z: number, radius?: number): void;
  after(seconds: number, script: string, args?: Record<string, unknown>): void;
}

export interface ScriptArgs {
  player?: string;
  actor?: Entity;
  target?: Entity;
  item?: Entity;
  [k: string]: unknown;
}

/** Return false to fall through to the default behaviour. */
export type ScriptFn = (ctx: ScriptContext, args: ScriptArgs) => boolean | void;

export interface ScriptRegistry {
  handlers: Record<string, ScriptFn>;
  context(sim: Simulation): ScriptContext;
}

export function createScriptRegistry(handlers: Record<string, ScriptFn>): ScriptRegistry {
  const cache = new WeakMap<Simulation, ScriptContext>();
  return {
    handlers,
    context(sim) {
      let ctx = cache.get(sim);
      if (!ctx) {
        ctx = makeContext(sim);
        cache.set(sim, ctx);
      }
      return ctx;
    },
  };
}

function makeContext(sim: Simulation): ScriptContext {
  return {
    get hour() {
      return sim.hour;
    },
    get minutes() {
      return sim.minutes;
    },
    get time() {
      return sim.time;
    },
    hourIn: (region) => sim.hourIn(region),
    rng: () => sim.rng.next(),
    flag: (n) => sim.flags[n],
    setFlag: (n, v) => sim.setFlag(n, v),
    playerFlag: (p, n) => sim.players.get(p)?.flags[n],
    setPlayerFlag: (p, n, v) => sim.setPlayerFlag(p, n, v),
    quest: (id) => sim.quests.get(id)?.stage ?? 0,
    setQuest: (id, stage) => setQuestStage(sim, id, stage),
    learn: (p, k) => sim.learn(p, k),
    message: (p, key, params) => sim.message(p, key, params),
    say: (e, text) => {
      const t = sim.world.get(e, 'transform');
      if (t) sim.emit({ k: 'say', region: t.region, id: e, text });
    },
    party: (p) => sim.partyOf(p),
    has: (p, item, qty = 1) => countItems(sim, sim.partyOf(p), item) >= qty,
    take: (p, item, qty = 1) => takeItems(sim, sim.partyOf(p), item, qty),
    give: (actor, item, qty = 1) => {
      giveItem(sim, actor, item, qty);
    },
    spawnItem: (def, qty, region, x, z) => spawnItem(sim, def, qty, { region, x, z }),
    spawnCreature: (def, region, x, z) => spawnCreature(sim, def, region, x, z),
    destroy: (e) => sim.destroy(e),
    position: (e) => sim.posOf(e),
    itemDef: (e) => sim.world.get(e, 'item')?.def ?? null,
    authored: (id) => sim.authoredIndex.get(id) ?? null,
    setLocked: (e, locked) => {
      const u = sim.world.get(e, 'usable');
      if (!u) return;
      u.locked = locked;
      if (u.kind === 'door') openDoor(sim, e, false);
      sim.markDirty(e);
    },
    setOpen: (e, open) => {
      const u = sim.world.get(e, 'usable');
      if (!u) return;
      if (u.kind === 'door') openDoor(sim, e, open);
      else {
        u.open = open;
        sim.markDirty(e);
      }
    },
    heal: (e, n) => heal(sim, e, n),
    hurt: (e, n) => damage(sim, e, n, null, false),
    effect: (e, id) => applyEffectTo(sim, e, id),
    fx: (region, fx, x, z, radius = 0) => sim.emit({ k: 'fx', region, fx, from: [x, z], to: [x, z], radius }),
    after: (seconds, script, args = {}) => {
      sim.timers.push({ at: sim.time + seconds, script, args });
    },
  };
}
