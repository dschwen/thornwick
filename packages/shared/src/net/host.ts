import { regionStates } from '../sim/story';
import type { ContentDB } from '../content/db';
import type { Entity } from '../ecs';
import { applyCommand } from '../sim/apply';
import type { Command } from '../sim/commands';
import { rootOf } from '../sim/items';
import { importParty, loadSave, restoreParty, serializeSave, storeParty, type SaveGame, type SavedEntity } from '../sim/save';
import type { ScriptRegistry } from '../sim/script';
import { DT, Simulation, TICK_RATE, type FlagValue, type PlayerState, type QuestState } from '../sim/simulation';
import { fogDecode, fogEncode, fogSpec } from '../world/fog';
import { fogSystem } from '../sim/fog';
import { spawnLeader, spawnParty } from '../sim/spawn';
import { buildError, defaultBuild, type LeaderBuild } from '../rules/build';
import { PROTOCOL_VERSION, type ClientMsg, type EntityState, type GameEvent, type ServerMsg, type SnapshotMsg } from './protocol';

/** Anything that can deliver server messages to one client: a WebSocket, a worker port, a test stub. */
export interface ClientLink {
  send(msg: ServerMsg): void;
  close?(reason: string): void;
}

export interface HostOptions {
  seed: number;
  db: ContentDB;
  scripts: ScriptRegistry;
  dev?: boolean;
  world?: string;
  save?: Record<string, unknown>;
  /** A character file (exportParty) the first player to join starts with instead of the default party. */
  party?: unknown;
  /**
   * How a new player starts (ROADMAP 5): `leader` (default) with the leader they built
   * and nobody else, companions found in the world; `company` with the four written
   * companions of party.yaml (tests and old worlds).
   */
  start?: 'leader' | 'company';
  /** Map a client token to a stable player id (server: HMAC-signed; worker: fixed). */
  auth?: (token: string | undefined, name: string) => { playerId: string; token: string } | null;
  /** Keep parties of players who leave (server worlds) instead of deleting them. */
  persistent?: boolean;
  /** Called with a fresh save every `autosaveMinutes` game minutes and when the last player leaves. */
  autosave?: (save: SaveGame) => void;
  autosaveMinutes?: number;
  /** Interest radius in metres (DESIGN.md §7.3). */
  interestRadius?: number;
  /**
   * Bytes of entity updates per client per tick (DESIGN.md §7.3, priority accumulator).
   * Default 2048 (≈ 40 KB/s ceiling; steady play stays far below it). Full snapshots
   * are exempt.
   */
  byteBudget?: number;
  /**
   * Region shards (DESIGN.md §7.8): the regions this host owns when one world is split
   * across processes. A party that ends up anywhere else is handed off (`onHandoff`);
   * world flags, quest stages and the clock are shared through `onGlobal`/`applyGlobal`.
   */
  regions?: string[];
  onHandoff?: (h: Handoff) => void;
  onGlobal?: (g: GlobalState) => void;
}

/** A player moving to another region shard: who they are and everything their party is. */
export interface Handoff {
  playerId: string;
  name: string;
  locale: string;
  keywords: string[];
  flags: Record<string, FlagValue>;
  /** Explored cells by region (base64 bitsets), so the map travels with the player. */
  fog: Record<string, string>;
  region: string;
  party: SavedEntity[];
}

/** World state every region shard shares (DESIGN.md §7.8). */
export interface GlobalState {
  flags: Record<string, FlagValue>;
  quests: [string, QuestState][];
  minutes?: number;
}

/** Priority an entity's pending update gains per tick it waits: party, nearby actors, the rest. */
const PRIORITY = { party: 8, combat: 6, near: 4, far: 1 } as const;
const NEAR_M = 30;

export type LogEntry =
  | { tick: number; k: 'join'; conn: string; name: string; token: string | undefined; build?: LeaderBuild }
  | { tick: number; k: 'leave'; conn: string }
  | { tick: number; k: 'cmd'; player: string; cmd: Command };

interface Session {
  link: ClientLink;
  playerId: string | null;
  name: string;
  known: Map<Entity, EntityState>;
  /** Updates held back by the byte budget, with the priority they have accumulated. */
  pending: Map<Entity, number>;
}

const sameValue = (a: unknown, b: unknown): boolean => {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  return JSON.stringify(a) === JSON.stringify(b);
};

function diff(prev: EntityState, next: EntityState): EntityState | null {
  const out: Record<string, unknown> = { id: next.id };
  let changed = false;
  for (const [k, v] of Object.entries(next)) {
    if (k === 'id') continue;
    if (!sameValue((prev as unknown as Record<string, unknown>)[k], v)) {
      out[k] = v;
      changed = true;
    }
  }
  return changed ? (out as unknown as EntityState) : null;
}

/**
 * Authoritative game host. Owns the Simulation, admits clients, queues their
 * commands and applies them on tick boundaries, and replicates state per client
 * with interest management and field-level deltas.
 *
 * The same class runs in the browser's sim worker (single-player, one link) and in
 * the Node server (co-op, many links) — see DESIGN.md §6–7.
 */
/** Players connected to one world at once (DESIGN.md §2, §22). */
export const MAX_PLAYERS = 6;

export class GameHost {
  readonly sim: Simulation;
  /** Network tick: keeps advancing while the simulation is paused, so client clocks stay in sync. */
  netTick = 0;
  readonly log: LogEntry[] = [];
  recording = true;
  private readonly sessions = new Map<string, Session>();
  private readonly queue: { playerId: string; cmd: Command }[] = [];
  private timer: ReturnType<typeof setInterval> | null = null;
  private lastAutosave: number;
  private readonly radius: number;

  constructor(readonly opts: HostOptions) {
    this.sim = new Simulation({ seed: opts.seed, db: opts.db, scripts: opts.scripts, dev: opts.dev });
    if (opts.save) loadSave(this.sim, opts.save);
    this.lastAutosave = this.sim.minutes;
    this.radius = opts.interestRadius ?? 110;
  }

  get playerCount(): number {
    let n = 0;
    for (const s of this.sessions.values()) if (s.playerId) n++;
    return n;
  }

  /** Player states of the connected players. */
  private online(): NonNullable<ReturnType<Simulation['player']>>[] {
    const out: NonNullable<ReturnType<Simulation['player']>>[] = [];
    for (const s of this.sessions.values()) {
      const p = s.playerId ? this.sim.player(s.playerId) : undefined;
      if (p) out.push(p);
    }
    return out;
  }

  get playerNames(): string[] {
    return [...this.sessions.values()].filter((s) => s.playerId).map((s) => s.name);
  }

  /** Register a transport-level connection. Nothing is sent until it says hello. */
  connect(connId: string, link: ClientLink): void {
    this.sessions.set(connId, { link, playerId: null, name: '', known: new Map(), pending: new Map() });
  }

  disconnect(connId: string): void {
    const s = this.sessions.get(connId);
    if (!s) return;
    this.sessions.delete(connId);
    if (!s.playerId) return;
    if (this.recording) this.log.push({ tick: this.netTick, k: 'leave', conn: connId });
    const p = this.sim.player(s.playerId);
    if (p?.dialogue) p.dialogue = null;
    if (this.opts.persistent) {
      // The party waits in the world, and so does the player's record (keywords, own
      // flags, explored map): a player who comes back finds them as they left them.
      storeParty(this.sim, s.playerId);
      if (p) {
        Object.assign(p, { pauseVote: false, tactical: false, inCombat: false, fogNew: {} });
        p.open.clear();
      }
    } else {
      this.sim.despawnPlayer(s.playerId);
      this.sim.players.delete(s.playerId);
    }
    if (this.playerCount <= 1) {
      this.sim.paused = false;
      this.sim.speed = 1;
    }
    if (this.playerCount === 0) this.opts.autosave?.(serializeSave(this.sim));
  }

  receive(connId: string, msg: ClientMsg): void {
    const s = this.sessions.get(connId);
    if (!s || typeof msg !== 'object' || msg === null) return;
    switch (msg.t) {
      case 'hello':
        this.hello(connId, s, msg);
        break;
      case 'cmd':
        if (s.playerId && typeof msg.cmd === 'object' && msg.cmd !== null) this.queue.push({ playerId: s.playerId, cmd: msg.cmd });
        break;
    }
  }

  private hello(connId: string, s: Session, msg: Extract<ClientMsg, { t: 'hello' }>): void {
    if (s.playerId) return;
    if (msg.protocol !== PROTOCOL_VERSION) {
      s.link.send({ t: 'error', message: `Protocol mismatch: server ${PROTOCOL_VERSION}, client ${msg.protocol}` });
      return;
    }
    const name = String(msg.name ?? 'Adventurer').slice(0, 24) || 'Adventurer';
    const auth = this.opts.auth ? this.opts.auth(msg.token, name) : { playerId: `p${connId}`, token: '' };
    if (!auth) {
      s.link.send({ t: 'error', message: 'Authentication failed' });
      return;
    }
    if ([...this.sessions.values()].some((o) => o.playerId === auth.playerId)) {
      s.link.send({ t: 'error', message: 'This character is already connected' });
      return;
    }
    // DESIGN.md §2: at most MAX_PLAYERS connected players (each with a party of up to 4).
    if (this.playerCount >= MAX_PLAYERS) {
      s.link.send({ t: 'error', message: `This world is full (${MAX_PLAYERS} players)` });
      return;
    }
    if (this.recording) this.log.push({ tick: this.netTick, k: 'join', conn: connId, name, token: msg.token, ...(msg.build ? { build: msg.build } : {}) });
    s.playerId = auth.playerId;
    s.name = name;
    const locale = typeof msg.locale === 'string' && this.sim.db.bundle.locale[msg.locale] ? msg.locale : 'en';
    this.sim.ensurePlayer(auth.playerId, name, locale);
    if (!restoreParty(this.sim, auth.playerId) && this.sim.partyOf(auth.playerId).length === 0) {
      const imported = this.opts.party !== undefined && importParty(this.sim, auth.playerId, this.opts.party);
      if (this.opts.party !== undefined) delete this.opts.party;
      if (!imported) {
        if (this.opts.start === 'company') spawnParty(this.sim, auth.playerId, this.playerCount - 1);
        else spawnLeader(this.sim, auth.playerId, this.leaderBuild(msg.build, name), this.playerCount - 1);
      }
    }
    const regionHashes: Record<string, string> = {};
    for (const [id, r] of this.sim.regions) regionHashes[id] = r.hash;
    s.link.send({
      t: 'welcome',
      protocol: PROTOCOL_VERSION,
      playerId: auth.playerId,
      token: auth.token,
      seed: this.opts.seed,
      tickRate: TICK_RATE,
      contentHash: this.sim.db.hash,
      regionHashes,
      regionStates: regionStates(this.sim.flags),
      dev: !!this.opts.dev,
      world: this.opts.world ?? 'default',
    });
    s.known.clear();
    s.link.send(this.snapshotFor(s, new Set(), [], [], true));
    this.sendFog(s, this.sim.player(auth.playerId)!, true);
  }

  /** The leader a joining player built, or a default one if the build is missing or illegal (§7.7). */
  private leaderBuild(build: unknown, name: string): LeaderBuild {
    const classes = new Set(this.sim.db.bundle.classes.map((c) => c.id));
    if (buildError(build, classes) === null) return build as LeaderBuild;
    const cls = this.sim.db.bundle.classes[0]!;
    const wanted = build && typeof build === 'object' ? (build as { cls?: unknown }).cls : undefined;
    const pick = typeof wanted === 'string' ? this.sim.db.classes.get(wanted) ?? cls : cls;
    return defaultBuild(name, pick.id, pick.attrs);
  }

  /** Fog of war to its player (DESIGN.md §15.1): whole grids, or what is new. */
  private sendFog(s: Session, p: PlayerState, full: boolean): void {
    if (full || p.fogResend) {
      s.link.send({ t: 'fog', full: Object.fromEntries(Object.entries(p.explored).map(([r, b]) => [r, fogEncode(b)])) });
      p.fogResend = false;
    } else if (Object.keys(p.fogNew).length) s.link.send({ t: 'fog', add: p.fogNew });
    p.fogNew = {};
  }

  private applyQueued(): void {
    const solo = this.playerCount <= 1;
    for (const { playerId, cmd } of this.queue.splice(0)) {
      if (this.recording) this.log.push({ tick: this.netTick, k: 'cmd', player: playerId, cmd });
      const p = this.sim.player(playerId);
      if (!p) continue;
      if (cmd.t === 'pause') {
        if (solo) this.sim.paused = !!cmd.paused;
        else {
          p.pauseVote = !!cmd.paused;
          if (!cmd.paused) for (const o of this.sim.players.values()) o.pauseVote = false;
          // Only connected players vote: those restored from a save may be offline.
          this.sim.paused = this.online().every((o) => o.pauseVote);
        }
        continue;
      }
      if (cmd.t === 'tactical') {
        p.tactical = !!cmd.on;
        this.sim.speed = this.online().some((o) => o.tactical) ? 0.25 : 1;
        continue;
      }
      try {
        applyCommand(this.sim, cmd, playerId, { soloTime: solo });
      } catch (err) {
        console.warn('[host] command failed', cmd, err);
      }
    }
  }

  /** Advance one network tick. */
  update(): void {
    this.applyQueued();
    this.netTick++;
    this.sim.step(DT);
    // Fog of war on the network clock: it runs through a pause (the view must not stay
    // dark around a party that paused the moment it arrived).
    if (this.netTick % 10 === 5) fogSystem(this.sim);
    const events = this.sim.takeEvents();
    const dirty = this.sim.consumeDirty();
    const removed = this.sim.takeRemoved();
    const outbox = this.sim.takeOutbox();

    // Auto-pause when enemies appear (solo only, if the player wants it).
    if (this.playerCount === 1) {
      const trigger = { sighted: 'sighted', lowhp: 'lowHp', spelldone: 'spellDone', round: 'roundEnd' } as const;
      for (const ev of events) {
        const k = trigger[ev.k as keyof typeof trigger];
        const to = 'to' in ev && typeof ev.to === 'string' ? ev.to : null;
        if (k && to && this.sim.player(to)?.autoPause[k]) this.sim.paused = true;
      }
    }
    for (const s of this.sessions.values()) {
      if (!s.playerId) continue;
      s.link.send(this.snapshotFor(s, dirty, removed, events, false));
      for (const o of outbox) if (o.to === s.playerId) s.link.send(o.msg);
      const p = this.sim.player(s.playerId);
      if (p) this.sendFog(s, p, false);
    }
    // Players away keep their grids; what they missed is in them already.
    for (const p of this.sim.players.values()) if (Object.keys(p.fogNew).length) p.fogNew = {};
    if (this.opts.regions) this.shardDuties();
    const every = this.opts.autosaveMinutes ?? 5;
    if (this.opts.autosave && this.playerCount > 0 && this.sim.minutes - this.lastAutosave >= every) {
      this.lastAutosave = this.sim.minutes;
      this.opts.autosave(serializeSave(this.sim));
    }
  }

  /** Entities this player should know about right now. */
  private interest(playerId: string): Set<Entity> {
    const sim = this.sim;
    const w = sim.world;
    const party = sim.partyOf(playerId);
    const anchors = party.map((e) => w.get(e, 'transform')!).filter(Boolean);
    const open = sim.player(playerId)?.open ?? new Set<Entity>();
    const r2 = this.radius * this.radius;
    const out = new Set<Entity>();
    for (const e of w.entities) {
      if (w.has(e, 'hidden')) continue;
      const t = w.get(e, 'transform');
      if (t) {
        if (party.includes(e) || anchors.some((a) => a.region === t.region && (a.x - t.x) ** 2 + (a.z - t.z) ** 2 <= r2)) out.add(e);
        continue;
      }
      if (!w.has(e, 'item')) continue;
      const root = rootOf(sim, e);
      if (party.includes(root)) {
        out.add(e);
        continue;
      }
      for (let cur: Entity | undefined = w.get(e, 'contained')?.parent; cur !== undefined; cur = w.get(cur, 'contained')?.parent) {
        if (open.has(cur)) {
          out.add(e);
          break;
        }
      }
    }
    return out;
  }

  private basePriority(e: Entity, party: Set<Entity>, anchors: { region: string; x: number; z: number }[]): number {
    if (party.has(e)) return PRIORITY.party;
    const w = this.sim.world;
    const actor = w.get(e, 'actor');
    const t = w.get(e, 'transform');
    if (actor && t) {
      const intent = w.get(e, 'intent');
      if (!actor.dead && (intent?.type === 'attack' || intent?.type === 'cast')) return PRIORITY.combat;
      if (anchors.some((a) => a.region === t.region && (a.x - t.x) ** 2 + (a.z - t.z) ** 2 <= NEAR_M * NEAR_M)) return PRIORITY.near;
    }
    return PRIORITY.far;
  }

  private eventVisible(ev: GameEvent, playerId: string, regions: Set<string>): boolean {
    switch (ev.k) {
      case 'msg':
        return ev.to === null || ev.to === playerId;
      case 'level':
      case 'sighted':
      case 'lowhp':
      case 'spelldone':
      case 'round':
        return ev.to === playerId;
      case 'rested':
        return ev.to === null || ev.to === playerId;
      case 'voyage':
        return ev.player === playerId;
      default:
        return regions.has(ev.region);
    }
  }

  private snapshotFor(s: Session, dirty: Set<Entity>, removed: Entity[], events: GameEvent[], full: boolean): SnapshotMsg {
    const playerId = s.playerId!;
    const visible = this.interest(playerId);
    const ents: EntityState[] = [];
    const gone: number[] = [];
    for (const id of removed) {
      s.pending.delete(id);
      if (s.known.delete(id)) gone.push(id);
    }
    for (const id of [...s.known.keys()]) {
      if (!visible.has(id)) {
        s.known.delete(id);
        s.pending.delete(id);
        gone.push(id);
      }
    }
    // Candidates: new to this client, changed this tick, or held back earlier.
    const party = new Set(this.sim.partyOf(playerId));
    const anchors = [...party].map((e) => this.sim.world.get(e, 'transform')!).filter(Boolean);
    const updates: { e: Entity; state: EntityState; msg: EntityState; prio: number; bytes: number }[] = [];
    for (const e of visible) {
      const prev = s.known.get(e);
      if (prev && !dirty.has(e) && !s.pending.has(e)) continue;
      const state = this.sim.entityState(e, playerId);
      if (!state) continue;
      const msg = prev ? diff(prev, state) : state;
      if (!msg) {
        s.pending.delete(e);
        s.known.set(e, state);
        continue;
      }
      updates.push({ e, state, msg, prio: (s.pending.get(e) ?? 0) + this.basePriority(e, party, anchors), bytes: full ? 0 : JSON.stringify(msg).length });
    }
    // Priority accumulator (DESIGN.md §7.3): the most urgent updates go first; what does
    // not fit in this tick's budget waits, and its priority grows until it is sent.
    updates.sort((a, b) => b.prio - a.prio || a.e - b.e);
    const budget = full ? Infinity : this.opts.byteBudget ?? 2048;
    let used = 0;
    for (const u of updates) {
      if (used > 0 && used + u.bytes > budget) {
        s.pending.set(u.e, u.prio);
        continue;
      }
      used += u.bytes;
      ents.push(u.msg);
      s.known.set(u.e, u.state);
      s.pending.delete(u.e);
    }
    const regions = new Set(this.sim.partyOf(playerId).map((e) => this.sim.world.get(e, 'transform')!.region));
    return {
      t: 'snap',
      tick: this.netTick,
      minutes: Math.round(this.sim.minutes * 100) / 100,
      paused: this.sim.paused,
      speed: this.sim.speed,
      full,
      ents,
      gone,
      ev: events.filter((ev) => this.eventVisible(ev, playerId, regions)),
      players: this.playerCount,
      pauseVotes: this.online().filter((p) => p.pauseVote).length,
      combat: !!this.sim.player(playerId)?.inCombat,
    };
  }

  /** Persist immediately through the autosave hook (shutdown, unload). */
  // ------------------------------------------------------------ region shards

  private readonly syncedFlags = new Map<string, string>();
  private readonly syncedQuests = new Map<string, string>();

  /** After a tick: hand off parties outside this shard, publish changed world state. */
  private shardDuties(): void {
    const owned = new Set(this.opts.regions);
    for (const s of this.sessions.values()) {
      const pid = s.playerId;
      if (!pid) continue;
      const lead = this.sim.partyOf(pid)[0];
      const t = lead !== undefined ? this.sim.world.get(lead, 'transform') : undefined;
      if (!t || owned.has(t.region)) continue;
      const p = this.sim.player(pid)!;
      p.dialogue = null;
      storeParty(this.sim, pid);
      const party = this.sim.storedParties[pid] ?? [];
      delete this.sim.storedParties[pid];
      this.sim.players.delete(pid);
      s.playerId = null;
      const fog = Object.fromEntries(Object.entries(p.explored).map(([r, b]) => [r, fogEncode(b)]));
      this.opts.onHandoff?.({ playerId: pid, name: p.name, locale: p.locale, keywords: [...p.keywords], flags: { ...p.flags }, fog, region: t.region, party });
    }
    const flags: Record<string, FlagValue> = {};
    for (const [k, v] of Object.entries(this.sim.flags)) {
      const j = JSON.stringify(v);
      if (this.syncedFlags.get(k) !== j) {
        this.syncedFlags.set(k, j);
        flags[k] = v;
      }
    }
    const quests: [string, QuestState][] = [];
    for (const [id, q] of this.sim.quests) {
      const j = JSON.stringify(q);
      if (this.syncedQuests.get(id) !== j) {
        this.syncedQuests.set(id, j);
        quests.push([id, JSON.parse(j) as QuestState]);
      }
    }
    const clock = this.sim.tick % TICK_RATE === 0;
    if (Object.keys(flags).length || quests.length || clock) this.opts.onGlobal?.({ flags, quests, ...(clock ? { minutes: this.sim.minutes } : {}) });
  }

  /** Everything shared, for a shard that has just started. */
  globalState(): GlobalState {
    return { flags: { ...this.sim.flags }, quests: JSON.parse(JSON.stringify([...this.sim.quests])) as [string, QuestState][], minutes: this.sim.minutes };
  }

  /** Take in world state another shard changed (it is not published back). */
  applyGlobal(g: GlobalState): void {
    for (const [k, v] of Object.entries(g.flags)) {
      const j = JSON.stringify(v);
      this.syncedFlags.set(k, j);
      if (JSON.stringify(this.sim.flags[k]) !== j) this.sim.setFlag(k, v);
    }
    for (const [id, q] of g.quests) {
      const j = JSON.stringify(q);
      this.syncedQuests.set(id, j);
      this.sim.quests.set(id, JSON.parse(j) as QuestState);
      for (const p of this.sim.players.values()) p.journalDirty = true;
    }
    if (g.minutes !== undefined && Math.abs(this.sim.minutes - g.minutes) > 0.25) this.sim.minutes = g.minutes;
  }

  /** A party arriving from another shard: it is restored when its player says hello here. */
  acceptHandoff(h: Handoff): void {
    const p = this.sim.ensurePlayer(h.playerId, h.name, h.locale);
    for (const k of h.keywords) p.keywords.add(k);
    Object.assign(p.flags, h.flags);
    for (const [r, b64] of Object.entries(h.fog ?? {})) {
      const bits = this.sim.regions.has(r) ? fogDecode(fogSpec(this.sim.region(r)), b64) : null;
      if (bits) p.explored[r] = bits;
    }
    this.sim.storedParties[h.playerId] = h.party;
  }

  saveNow(): void {
    this.opts.autosave?.(serializeSave(this.sim));
  }

  /** Run the fixed-rate loop with catch-up (bounded so a stalled process doesn't spiral). */
  start(): void {
    if (this.timer) return;
    const stepMs = 1000 / TICK_RATE;
    let last = performance.now();
    let acc = 0;
    this.timer = setInterval(() => {
      const now = performance.now();
      acc = Math.min(acc + (now - last), stepMs * 5);
      last = now;
      while (acc >= stepMs) {
        this.update();
        acc -= stepMs;
      }
    }, stepMs / 2);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /**
   * Re-run a recorded session from its command log on a fresh host and return the
   * final state hash. Identical hashes prove the simulation is reproducible.
   */
  static replay(opts: HostOptions, log: LogEntry[], ticks: number, onTick?: (host: GameHost) => void): GameHost {
    const host = new GameHost({ ...opts, autosave: undefined });
    host.recording = false;
    const sink: ClientLink = { send: () => {} };
    let i = 0;
    for (let tick = 0; tick < ticks; tick++) {
      while (i < log.length && log[i]!.tick === tick) {
        const e = log[i++]!;
        if (e.k === 'join') {
          host.connect(e.conn, sink);
          host.receive(e.conn, { t: 'hello', protocol: PROTOCOL_VERSION, name: e.name, token: e.token, ...(e.build ? { build: e.build } : {}) });
        } else if (e.k === 'leave') host.disconnect(e.conn);
        else host.queue.push({ playerId: e.player, cmd: e.cmd });
      }
      host.update();
      onTick?.(host);
    }
    return host;
  }
}
