import { storySystem } from './story';
import { weatherAt, type Weather } from '../world/weather';
import { COMPONENT_NAMES, type Components } from '../components';
import type { ContentDB } from '../content/db';
import { World, type Entity } from '../ecs';
import { Rng, type Vec2 } from '../math';
import type { GameEvent, LocText, PlayerMsg } from '../net/protocol';
import { buildRegion, type StaticWorld } from '../world/worldgen';
import { Cosmos } from '../world/cosmos';
import { combatSystem, effectsSystem, isHostile } from './combat';
import type { Formation } from './commands';
import type { DialogueSession } from './dialogue';
import { intentSystem } from './interact';
import { movementSystem, processPathQueue, separationSystem } from './movement';
import { questSystem } from './quests';
import { scheduleSystem } from './schedule';
import type { ScriptRegistry } from './script';
import { spawnRegionContent } from './spawn';
import { SpatialHash } from './spatial';
import { spaceOf } from './space';
import { buildEntityState } from './state';

export const TICK_RATE = 20;
export const DT = 1 / TICK_RATE;
/** Game minutes per real second: 1 → a full day takes 24 real minutes. */
export const GAME_MINUTES_PER_SECOND = 1;
export const START_MINUTES = 8 * 60;
/** A* searches allowed per tick (count-based so replays stay deterministic). */
export const PATH_BUDGET = 16;

export type FlagValue = number | string | boolean;

export interface PlayerState {
  id: string;
  name: string;
  locale: string;
  keywords: Set<string>;
  /**
   * Per-player flags (DESIGN.md §11.5): what this player's party did or was told, as
   * against world flags everyone shares (a door opened, a city fallen). Saved with the
   * player and replicated only to them.
   */
  flags: Record<string, FlagValue>;
  /** Containers this player currently has open (their contents replicate to them). */
  open: Set<Entity>;
  /** Auto-pause triggers this player wants (DESIGN.md §11.2). */
  autoPause: AutoPause;
  tactical: boolean;
  pauseVote: boolean;
  dialogue: DialogueSession | null;
  /**
   * The shop this player has open. Its merchant waits while the party stays in reach, the
   * shop stays open, and `until` (sim time) has not passed.
   */
  trade?: { merchant: Entity; shop: string; until: number };
  formation: Formation;
  god: boolean;
  inCombat: boolean;
  journalDirty: boolean;
  /** Fog of war (DESIGN.md §15.1): explored cells by region, one bit each. Saved. */
  explored: Record<string, Uint8Array>;
  /** Cells explored since the host last sent them, by region. */
  fogNew: Record<string, number[]>;
  /** Send the whole grid next time (after a dev reveal). */
  fogResend: boolean;
}

export interface QuestState {
  stage: number;
  complete: boolean;
  log: number[];
  /** Kill counter snapshot when the current stage began (for kill objectives). */
  base: number;
}

export interface SimOptions {
  seed: number;
  db: ContentDB;
  scripts: ScriptRegistry;
  dev?: boolean;
}

/**
 * The authoritative game simulation. Pure logic: no timers, no I/O, no rendering.
 * It runs identically inside the browser worker (single-player) and the Node server.
 * Systems live in sibling modules and operate on this object.
 */
export interface AutoPause {
  sighted: boolean;
  lowHp: boolean;
  spellDone: boolean;
  roundEnd: boolean;
}

export const DEFAULT_AUTOPAUSE: AutoPause = { sighted: true, lowHp: true, spellDone: false, roundEnd: false };

export class Simulation {
  readonly world = new World<Components>();
  readonly db: ContentDB;
  /** This world's own sky: restoring a crystal settles orbits in this world only (DESIGN.md §8.7). */
  readonly cosmos: Cosmos;
  readonly scripts: ScriptRegistry;
  readonly seed: number;
  readonly dev: boolean;
  readonly regions = new Map<string, StaticWorld>();
  rng: Rng;
  /** Simulation seconds (scaled by speed, frozen while paused). */
  time = 0;
  /** `time` before the current step (systems detect interval crossings with it). */
  prevTime = 0;
  tick = 0;
  minutes = START_MINUTES;
  paused = false;
  speed = 1;

  flags: Record<string, FlagValue> = {};
  quests = new Map<string, QuestState>();
  kills: Record<string, number> = {};
  shopStock: Record<string, Record<string, number>> = {};
  readonly players = new Map<string, PlayerState>();
  timers: { at: number; script: string; args: Record<string, unknown> }[] = [];
  /** Parties of players who left a co-op world, keyed by player id. */
  storedParties: Record<string, import('./save').SavedEntity[]> = {};

  events: GameEvent[] = [];
  outbox: { to: string; msg: PlayerMsg }[] = [];
  dirty = new Set<Entity>();
  /** Entities changed since spawn (saves include them). */
  touched = new Set<Entity>();
  removed: Entity[] = [];
  removedAuthored = new Set<string>();
  readonly authoredIndex = new Map<string, Entity>();
  /** `${region}:${cx}:${cz}` → door entity */
  readonly doorCells = new Map<string, Entity>();
  pathQueue: Entity[] = [];
  readonly hashes = new Map<string, SpatialHash>();

  constructor(opts: SimOptions) {
    this.db = opts.db;
    this.cosmos = new Cosmos(opts.db.bundle.cosmos, opts.db.bundle.regions, opts.db.bundle.events);
    this.scripts = opts.scripts;
    this.seed = opts.seed;
    this.dev = !!opts.dev;
    this.rng = new Rng(opts.seed ^ 0xa11ce);
    for (const def of this.db.regions.values()) this.regions.set(def.id, buildRegion(def, opts.seed, this.db.bundle.manifests));
    for (const id of this.regions.keys()) spawnRegionContent(this, id);
    this.touched.clear();
  }

  /** Whole local hour where the players start (see hourIn for any other region). */
  get hour(): number {
    return this.hourIn(this.db.bundle.startRegion);
  }

  /** Whole local solar hour on the shard a region lies on (DESIGN.md §8.7). */
  hourIn(region: string): number {
    return Math.floor(this.cosmos.hourIn(region, this.minutes)) % 24;
  }

  /** Current weather in a region (pure function of seed + clock; dungeons have none). */
  weather(region: string): Weather {
    const def = this.region(region).def;
    return weatherAt(this.seed, this.minutes, def.kind !== 'dungeon', def.climate);
  }

  region(id: string): StaticWorld {
    const r = this.regions.get(id);
    if (!r) throw new Error(`Unknown region '${id}'`);
    return r;
  }

  get startRegion(): string {
    return this.db.bundle.startRegion;
  }

  // ---------------------------------------------------------------- bookkeeping

  markDirty(e: Entity): void {
    this.dirty.add(e);
    this.touched.add(e);
  }

  destroy(e: Entity): void {
    if (!this.world.alive(e)) return;
    // Contained/equipped items go with their holder.
    for (const child of this.childrenOf(e)) this.destroy(child);
    const authored = this.world.get(e, 'authored');
    if (authored) {
      this.removedAuthored.add(authored.id);
      this.authoredIndex.delete(authored.id);
    }
    this.world.destroy(e);
    this.dirty.delete(e);
    this.touched.delete(e);
    this.removed.push(e);
    for (const p of this.players.values()) p.open.delete(e);
  }

  /** Remove a player's party and everything it carries. */
  despawnPlayer(playerId: string): void {
    for (const e of this.partyOf(playerId)) this.destroy(e);
  }

  childrenOf(e: Entity): Entity[] {
    const out: Entity[] = [];
    for (const [c, v] of this.world.store('contained')) if (v.parent === e) out.push(c);
    for (const [c, v] of this.world.store('equipped')) if (v.owner === e) out.push(c);
    return out;
  }

  emit(ev: GameEvent): void {
    this.events.push(ev);
  }

  send(to: string, msg: PlayerMsg): void {
    this.outbox.push({ to, msg });
  }

  /** Localised log line for one player (or everyone when `to` is null). */
  message(to: string | null, key: string, p?: LocText['p']): void {
    this.emit({ k: 'msg', to, text: { key, p } });
  }

  player(id: string): PlayerState | undefined {
    return this.players.get(id);
  }

  ensurePlayer(id: string, name: string, locale = 'en'): PlayerState {
    let p = this.players.get(id);
    if (!p) {
      p = {
        id,
        name,
        locale,
        keywords: new Set(['name', 'job', 'bye']),
        flags: {},
        open: new Set(),
        autoPause: { ...DEFAULT_AUTOPAUSE },
        tactical: false,
        pauseVote: false,
        dialogue: null,
        formation: 'v',
        god: false,
        inCombat: false,
        journalDirty: true,
        explored: {},
        fogNew: {},
        fogResend: false,
      };
      this.players.set(id, p);
    } else {
      p.name = name;
      p.locale = locale;
      p.journalDirty = true;
    }
    return p;
  }

  /** Living and downed PCs of a player, in creation order. */
  partyOf(playerId: string): Entity[] {
    const out: Entity[] = [];
    for (const [e, o] of this.world.store('owner')) if (o.playerId === playerId && this.world.has(e, 'actor')) out.push(e);
    // In the order they joined (ROADMAP 5): the leader first, recruits after.
    const joined = (e: Entity): number => this.world.get(e, 'owner')!.joined ?? 0;
    return out.sort((a, b) => joined(a) - joined(b) || a - b);
  }

  ownedBy(e: Entity, playerId: string): boolean {
    return this.world.get(e, 'owner')?.playerId === playerId;
  }

  leaderOf(playerId: string): Entity | null {
    for (const e of this.partyOf(playerId)) if (!this.world.get(e, 'actor')!.dead) return e;
    return null;
  }

  /** Regions with at least one player character in them run at full fidelity. */
  activeRegions(): Set<string> {
    const s = new Set<string>();
    for (const e of this.world.query('owner', 'transform')) s.add(this.world.get(e, 'transform')!.region);
    return s;
  }

  hostile(a: Entity, b: Entity): boolean {
    return isHostile(this, a, b);
  }

  setFlag(name: string, value: FlagValue): void {
    this.flags[name] = value;
    if ((name.startsWith('crystal_') && name.endsWith('_restored')) || name.startsWith('event_')) this.cosmos.syncFlags(this.flags);
    for (const p of this.players.values()) p.journalDirty = true;
  }

  /** Set a flag for one player only (DESIGN.md §11.5). */
  setPlayerFlag(playerId: string, name: string, value: FlagValue): void {
    const p = this.players.get(playerId);
    if (!p) return;
    p.flags[name] = value;
    p.journalDirty = true;
  }

  learn(playerId: string, keyword: string): void {
    const p = this.players.get(playerId);
    if (!p || p.keywords.has(keyword)) return;
    p.keywords.add(keyword);
    p.journalDirty = true;
    this.message(playerId, 'msg.learned', { keyword });
  }

  posOf(e: Entity): Vec2 & { region: string; level?: number } | null {
    const t = this.world.get(e, 'transform');
    return t ? { x: t.x, z: t.z, region: t.region, ...(t.level ? { level: t.level } : {}) } : null;
  }

  // ---------------------------------------------------------------- tick

  step(dt: number): void {
    if (this.paused) return;
    const sdt = dt * this.speed;
    this.tick++;
    this.prevTime = this.time;
    this.time += sdt;
    this.minutes += GAME_MINUTES_PER_SECOND * sdt;
    const active = this.activeRegions();
    this.rebuildHashes(active);
    if (this.tick % 10 === 0) scheduleSystem(this, active);
    combatSystem(this, active);
    intentSystem(this, active);
    processPathQueue(this, PATH_BUDGET);
    movementSystem(this, sdt, active);
    separationSystem(this, active);
    effectsSystem(this, active);
    if (this.tick % 20 === 0) {
      questSystem(this);
      storySystem(this);
    }
    this.runTimers();
  }

  private rebuildHashes(active: Set<string>): void {
    // One hash per space (DESIGN.md §8.6): a region's ground and each of its levels.
    for (const r of active) {
      for (const key of [r, ...this.region(r).levels.map((l) => `${r}#${l.id}`)]) {
        let h = this.hashes.get(key);
        if (!h) {
          h = new SpatialHash(4);
          this.hashes.set(key, h);
        }
        h.clear();
      }
    }
    for (const e of this.world.query('actor', 'transform')) {
      const t = this.world.get(e, 'transform')!;
      if (active.has(t.region) && !this.world.has(e, 'hidden')) this.hashes.get(spaceOf(t))?.insert(e, t.x, t.z);
    }
  }

  private runTimers(): void {
    if (!this.timers.length) return;
    const due = this.timers.filter((t) => t.at <= this.time);
    if (!due.length) return;
    this.timers = this.timers.filter((t) => t.at > this.time);
    for (const t of due) this.runScript(t.script, t.args);
  }

  runScript(id: string, args: Record<string, unknown>): boolean {
    const fn = this.scripts.handlers[id];
    if (!fn) {
      console.warn(`[sim] missing script '${id}'`);
      return false;
    }
    return fn(this.scripts.context(this), args) !== false;
  }

  // ---------------------------------------------------------------- replication

  /** Replicated view of an entity for a given viewer (owner gets private detail). */
  entityState(e: Entity, viewer: string | null) {
    return buildEntityState(this, e, viewer);
  }

  consumeDirty(): Set<Entity> {
    const d = this.dirty;
    this.dirty = new Set();
    return d;
  }

  takeRemoved(): Entity[] {
    const r = this.removed;
    this.removed = [];
    return r;
  }

  takeEvents(): GameEvent[] {
    const e = this.events;
    this.events = [];
    return e;
  }

  takeOutbox(): { to: string; msg: PlayerMsg }[] {
    const o = this.outbox;
    this.outbox = [];
    return o;
  }

  /** Stable hash of the whole dynamic state (replay verification). */
  stateHash(): string {
    const parts: string[] = [String(this.tick), this.minutes.toFixed(4), JSON.stringify(this.flags), JSON.stringify([...this.players.values()].map((p) => [p.id, p.flags]))];
    const ids = [...this.world.entities].sort((a, b) => a - b);
    for (const e of ids) {
      const comps: Record<string, unknown> = {};
      for (const name of COMPONENT_NAMES) {
        const v = this.world.get(e, name);
        if (v !== undefined) comps[name] = v;
      }
      parts.push(`${e}:${JSON.stringify(comps)}`);
    }
    let h = 0x811c9dc5;
    const s = parts.join('|');
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    return (h >>> 0).toString(16);
  }
}
