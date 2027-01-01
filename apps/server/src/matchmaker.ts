import { fork, type ChildProcess } from 'node:child_process';
import { mergeShardSaves, type ClientMsg, type ContentDB, type Handoff, type ScriptRegistry, type ServerMsg } from '@world/shared';
import type { TokenAuth } from './auth';
import type { FromWorld, ToWorld } from './ipc';
import type { Store } from './store';
import { WorldManager, type WorldInfo } from './worlds';

const IDLE_UNLOAD_MS = 5 * 60_000;

/** Tells `main.ts` to run as a world process. */
export const WORLD_PROCESS_ENV = 'THORNWICK_WORLD_PROCESS';

type Link = { send: (msg: ServerMsg) => void; close: (reason: string) => void };

interface Proc {
  world: string;
  shard: number;
  child: ChildProcess;
  ready: boolean;
  queue: ToWorld[];
  links: Map<string, Link>;
  info: { players: number; names: string[]; minutes: number };
  emptySince: number | null;
  stopping: Promise<void> | null;
  requests: Map<number, (r: { seed: number; hashes: Record<string, string> }) => void>;
}

/** A connection: the shard process it is bound to, and the hello that bound it. */
interface Conn {
  world: string;
  link: Link;
  proc: Proc | null;
  hello: ClientMsg | null;
  auth: { playerId: string; token: string } | null;
  /** Messages that arrive while it is being bound or moved. */
  held: ClientMsg[] | null;
}

/** Per world: which shard holds each player's party, and (when split) each shard's save. */
interface WorldState {
  directory: Map<string, number>;
  parts: (Record<string, unknown> | null)[];
  /** The whole save the split started from: a shard with no save of its own starts here. */
  base: Record<string, unknown> | null;
}

/** How a split world is stored: every shard's save, where each party is, and the layout. */
interface SplitSave {
  minutes: number;
  shards: (Record<string, unknown> | null)[];
  directory: Record<string, number>;
  layout: string[][];
  base: Record<string, unknown> | null;
}

const isSplit = (s: Record<string, unknown> | null): s is Record<string, unknown> & SplitSave => !!s && Array.isArray(s.shards);

/** One client connection into a world. */
export interface WorldLink {
  receive(msg: ClientMsg): void;
  close(): void;
}

/**
 * Region groups for worlds split into shards (DESIGN.md §7.8), from `REGION_SHARDS`:
 * groups separated by `|`, regions by `,`, e.g. `oljaer,crypt|aumen|far_lantern`.
 * Regions no group names belong to the first shard. One group means no split.
 */
export function parseShards(spec: string | undefined): string[][] | null {
  if (!spec?.trim()) return null;
  const groups = spec.split('|').map((g) => g.split(',').map((r) => r.trim()).filter(Boolean)).filter((g) => g.length);
  return groups.length > 1 ? groups : null;
}

/**
 * The matchmaker (DESIGN.md §7.8): one Node process per world instance, and this maps
 * worldId → process. It owns the sockets, the store and the accounts. World processes
 * are forked on the first join, fed every client message over IPC, and stopped (with a
 * final save) after sitting empty. A world that crashes drops only its own players.
 *
 * A large world can also be split into **region shards** (`REGION_SHARDS`): one process
 * per group of regions. A party that travels into another shard's region is handed off
 * with everything it carries, and its connection follows it. World flags, quest stages
 * and the clock are shared between the shards, and their saves are kept together.
 */
export class Matchmaker {
  private readonly procs = new Map<string, Proc>();
  private readonly conns = new Map<string, Conn>();
  private readonly worlds = new Map<string, WorldState>();
  private readonly lobby: WorldManager;
  private readonly timer: ReturnType<typeof setInterval>;
  private layout: string[][] | null;
  private readonly shardOfRegion = new Map<string, number>();
  private nextReq = 1;

  constructor(
    private readonly store: Store,
    private readonly content: { db: ContentDB; scripts: ScriptRegistry },
    private readonly auth: TokenAuth,
    private readonly opts: { dev: boolean; defaultSeed: number; entry?: string; execArgv?: string[]; shards?: string[][] | null },
  ) {
    this.lobby = new WorldManager(store, content, auth, opts);
    this.timer = setInterval(() => this.reap(), 30_000);
    this.timer.unref();
    this.layout = opts.shards !== undefined ? opts.shards : parseShards(process.env.REGION_SHARDS);
    if (this.layout) {
      const known = content.db.regions;
      for (const r of this.layout.flat()) if (!known.has(r)) console.warn(`[worlds] REGION_SHARDS names unknown region '${r}' (known: ${[...known.keys()].join(', ')})`);
      this.layout = this.layout.map((g) => g.filter((r) => known.has(r)));
      this.layout.forEach((g, i) => g.forEach((r) => this.shardOfRegion.set(r, i)));
      for (const r of content.db.regions.keys()) if (!this.shardOfRegion.has(r)) this.shardOfRegion.set(r, 0);
    }
  }

  /** Process ids by world (by `world#shard` when split), for tests and logs. */
  get processes(): Record<string, number | undefined> {
    return Object.fromEntries([...this.procs].map(([k, p]) => [k, p.child.pid]));
  }

  /** The region groups when worlds are split into shards, else null. */
  get shards(): string[][] | null {
    return this.layout;
  }

  /** The shard a player's party is in (split worlds). */
  shardOf(world: string, playerId: string): number | undefined {
    return this.stateOf(world).directory.get(playerId);
  }

  private key(world: string, shard: number): string {
    return this.layout ? `${world}#${shard}` : world;
  }

  private regionsOf(shard: number): string[] {
    return [...this.shardOfRegion].filter(([, s]) => s === shard).map(([r]) => r);
  }

  private shardFor(region: string): number {
    return this.shardOfRegion.get(region) ?? 0;
  }

  private stateOf(world: string): WorldState {
    let w = this.worlds.get(world);
    if (!w) {
      const save = this.savedWorld(world);
      w = isSplit(save)
        ? { directory: new Map(Object.entries(save.directory ?? {})), parts: save.shards, base: save.base ?? null }
        : { directory: new Map(), parts: [], base: save };
      this.worlds.set(world, w);
    }
    return w;
  }

  /**
   * The world's save as this server runs it. One saved under another split, or split and
   * now run whole, is merged back into one save first (and stored so).
   */
  private savedWorld(world: string): Record<string, unknown> | null {
    const raw = this.store.loadSave(world);
    if (!isSplit(raw) || (Array.isArray(raw.layout) && JSON.stringify(raw.layout) === JSON.stringify(this.layout))) return raw;
    const old = raw.layout ?? [];
    const ownerOf = (r: string): number => Math.max(0, old.findIndex((g) => g.includes(r)));
    const seed = this.store.get(world)?.seed ?? this.opts.defaultSeed;
    const parts = raw.shards.map((p) => p ?? raw.base);
    const merged = mergeShardSaves(this.content, seed, parts, ownerOf, raw.directory ?? {}) ?? raw.base;
    console.log(`[worlds] ${world}: merged ${raw.shards.length} region-shard saves into one`);
    if (merged) this.store.writeSave(world, merged as unknown as { minutes: number });
    return merged as Record<string, unknown> | null;
  }

  private siblings(world: string): Proc[] {
    return [...this.procs.values()].filter((p) => p.world === world);
  }

  list(): WorldInfo[] {
    return this.lobby.list().map((w) => {
      const ps = this.siblings(w.id);
      if (!ps.length) return w;
      const first = ps.find((p) => p.shard === 0) ?? ps[0]!;
      return {
        ...w,
        players: ps.reduce((n, p) => n + p.info.players, 0),
        playerNames: ps.flatMap((p) => p.info.names),
        minutes: first.info.minutes || w.minutes,
        loaded: true,
      };
    });
  }

  create(name: string, seed?: number): WorldInfo {
    return this.lobby.create(name, seed);
  }

  importSave(...args: Parameters<WorldManager['importSave']>): ReturnType<WorldManager['importSave']> {
    return this.lobby.importSave(...args);
  }

  remove(id: string): boolean {
    for (const p of this.siblings(id)) {
      p.child.kill();
      this.procs.delete(this.key(id, p.shard));
    }
    this.worlds.delete(id);
    return this.lobby.remove(id);
  }

  async regionHashes(id: string): Promise<{ seed: number; hashes: Record<string, string> } | null> {
    const p = await this.proc(id, 0);
    if (!p) return null;
    const req = this.nextReq++;
    return new Promise((ok) => {
      p.requests.set(req, ok);
      this.post(p, { t: 'hashes', req });
    });
  }

  /**
   * Connect a client to a world. Its hello binds it to a process: the shard holding the
   * player's party, or the start region's shard for a newcomer.
   */
  async join(world: string, conn: string, link: Link): Promise<WorldLink | null> {
    if (!this.store.get(world)) return null;
    const c: Conn = { world, link, proc: null, hello: null, auth: null, held: [] };
    this.conns.set(conn, c);
    // An unsplit world starts its process at once, as a single process always did.
    if (!this.layout) await this.proc(world, 0);
    const verify = this.auth.forWorld(world);
    return {
      receive: (msg) => {
        if (msg.t === 'hello' && !c.hello) {
          c.hello = msg;
          // Identity is settled here, where the secret and the accounts live.
          c.auth = verify(typeof msg.token === 'string' ? msg.token : undefined);
          const shard = !this.layout ? 0 : (this.stateOf(world).directory.get(c.auth.playerId) ?? this.shardFor(this.content.db.bundle.startRegion));
          void this.bind(conn, c, shard);
          return;
        }
        if (c.held) c.held.push(msg);
        else if (c.proc && this.live(c.proc)) this.post(c.proc, { t: 'msg', conn, msg });
      },
      close: () => {
        this.conns.delete(conn);
        const p = c.proc;
        if (!p) return;
        p.links.delete(conn);
        if (this.live(p)) this.post(p, { t: 'disconnect', conn });
      },
    };
  }

  private live(p: Proc): boolean {
    return this.procs.get(this.key(p.world, p.shard)) === p;
  }

  /** Bind (or move) a connection to a shard process and replay its hello there. */
  private async bind(conn: string, c: Conn, shard: number): Promise<void> {
    c.held ??= [];
    const p = await this.proc(c.world, shard);
    if (!p || !this.conns.has(conn)) return;
    c.proc = p;
    p.links.set(conn, c.link);
    p.emptySince = null;
    if (this.layout) this.stateOf(c.world).directory.set(c.auth!.playerId, shard);
    this.post(p, { t: 'connect', conn });
    this.post(p, { t: 'msg', conn, msg: c.hello!, auth: c.auth! });
    for (const m of c.held.splice(0)) this.post(p, { t: 'msg', conn, msg: m });
    c.held = null;
  }

  /** A party left its shard's regions: send it to the owner, then move its player there. */
  private async handoff(from: Proc, h: Handoff): Promise<void> {
    const to = this.shardFor(h.region);
    this.stateOf(from.world).directory.set(h.playerId, to);
    const target = await this.proc(from.world, to);
    if (!target) return;
    this.post(target, { t: 'handoff', h });
    for (const [conn, c] of this.conns) {
      if (c.world !== from.world || c.auth?.playerId !== h.playerId || c.proc !== from) continue;
      from.links.delete(conn);
      this.post(from, { t: 'disconnect', conn });
      c.proc = null;
      await this.bind(conn, c, to);
    }
  }

  private async proc(world: string, shard: number): Promise<Proc | null> {
    const k = this.key(world, shard);
    const running = this.procs.get(k);
    if (running && !running.stopping) return running;
    if (running?.stopping) await running.stopping;
    const row = this.store.get(world);
    if (!row) return null;
    // The same entry the server runs (main.ts in dev, the bundle in production).
    const child = fork(this.opts.entry ?? process.argv[1]!, [], {
      env: { ...process.env, [WORLD_PROCESS_ENV]: k },
      execArgv: this.opts.execArgv ?? process.execArgv.filter((a) => !a.startsWith('--watch')),
      serialization: 'advanced',
    });
    const p: Proc = { world, shard, child, ready: false, queue: [], links: new Map(), info: { players: 0, names: [], minutes: Math.round(row.minutes) }, emptySince: null, stopping: null, requests: new Map() };
    this.procs.set(k, p);
    child.on('message', (m: FromWorld) => this.onMessage(p, m));
    child.on('exit', (code) => {
      if (this.procs.get(k) === p) this.procs.delete(k);
      for (const l of p.links.values()) l.send({ t: 'error', message: 'The world stopped. Reconnect to rejoin.' });
      p.links.clear();
      if (code) console.warn(`[worlds] ${k} exited with code ${code}`);
    });
    // A split world keeps one save per shard. Split for the first time, every shard
    // starts from the last whole save (parties outside a shard's regions move on at once).
    const w = this.stateOf(world);
    const save = this.layout ? (w.parts[shard] ?? w.base) : w.base;
    if (!this.layout) this.worlds.delete(world);
    this.post(p, { t: 'init', world, seed: row.seed, save, dev: this.opts.dev, ...(this.layout ? { regions: this.regionsOf(shard) } : {}) });
    return p;
  }

  private post(p: Proc, m: ToWorld): void {
    if (!p.ready && m.t !== 'init') {
      p.queue.push(m);
      return;
    }
    if (p.child.connected) p.child.send(m);
    else if (m.t === 'init') p.queue.unshift(m);
  }

  private onMessage(p: Proc, m: FromWorld): void {
    const k = this.key(p.world, p.shard);
    switch (m.t) {
      case 'ready':
        p.ready = true;
        console.log(`[worlds] ${k} running in process ${m.pid}${this.layout ? ` (regions ${this.regionsOf(p.shard).join(', ')})` : ''}`);
        for (const q of p.queue.splice(0)) p.child.send(q);
        // A shard starting in a running world catches up on the shared state.
        for (const s of this.siblings(p.world)) if (s !== p && s.ready) this.post(s, { t: 'globalFull' });
        return;
      case 'send':
        p.links.get(m.conn)?.send(m.msg);
        return;
      case 'close':
        p.links.get(m.conn)?.close(m.reason);
        return;
      case 'autosave':
        this.saveFrom(p, m.data);
        return;
      case 'info':
        p.info = { players: m.players, names: m.names, minutes: m.minutes };
        return;
      case 'hashes':
        p.requests.get(m.req)?.({ seed: m.seed, hashes: m.hashes });
        p.requests.delete(m.req);
        return;
      case 'handoff':
        void this.handoff(p, m.h);
        return;
      case 'global': {
        // The first shard keeps the clock; the others follow it.
        const { minutes, ...rest } = m.g;
        const g = p.shard === 0 && minutes !== undefined ? { ...rest, minutes } : rest;
        for (const s of this.siblings(p.world)) if (s !== p) this.post(s, { t: 'global', g });
        return;
      }
      case 'stopped':
        return;
    }
  }

  private saveFrom(p: Proc, data: { minutes: number } & Record<string, unknown>): void {
    if (!this.layout) {
      this.store.writeSave(p.world, data);
      return;
    }
    const w = this.stateOf(p.world);
    w.parts[p.shard] = data;
    const parts = Array.from({ length: this.layout.length }, (_, i) => w.parts[i] ?? null);
    const minutes = (parts[0]?.minutes as number | undefined) ?? data.minutes;
    const split: SplitSave = { minutes, shards: parts, directory: Object.fromEntries(w.directory), layout: this.layout, base: w.base };
    this.store.writeSave(p.world, split);
  }

  private stop(p: Proc): Promise<void> {
    p.stopping ??= new Promise((ok) => {
      p.child.once('exit', () => ok());
      if (p.child.connected) p.child.send({ t: 'stop' } satisfies ToWorld);
      else ok();
    });
    return p.stopping;
  }

  private reap(): void {
    const now = Date.now();
    for (const [k, p] of this.procs) {
      if (p.info.players > 0 || p.links.size > 0) {
        p.emptySince = null;
        continue;
      }
      p.emptySince ??= now;
      if (now - p.emptySince > IDLE_UNLOAD_MS) {
        console.log(`[worlds] stopping idle world ${k}`);
        void this.stop(p);
      }
    }
  }

  async shutdown(): Promise<void> {
    clearInterval(this.timer);
    this.lobby.shutdown();
    await Promise.all([...this.procs.values()].map((p) => this.stop(p)));
  }
}
