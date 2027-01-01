import { fork, type ChildProcess } from 'node:child_process';
import type { ClientMsg, ContentDB, ScriptRegistry, ServerMsg } from '@world/shared';
import type { TokenAuth } from './auth';
import type { FromWorld, ToWorld } from './ipc';
import type { Store } from './store';
import { WorldManager, type WorldInfo } from './worlds';

const IDLE_UNLOAD_MS = 5 * 60_000;

/** Tells `main.ts` to run as a world process. */
export const WORLD_PROCESS_ENV = 'THORNWICK_WORLD_PROCESS';

interface Proc {
  child: ChildProcess;
  ready: boolean;
  queue: ToWorld[];
  links: Map<string, { send: (msg: ServerMsg) => void; close: (reason: string) => void }>;
  info: { players: number; names: string[]; minutes: number };
  emptySince: number | null;
  stopping: Promise<void> | null;
  requests: Map<number, (r: { seed: number; hashes: Record<string, string> }) => void>;
}

/** One client connection into a world process. */
export interface WorldLink {
  receive(msg: ClientMsg): void;
  close(): void;
}

/**
 * The matchmaker (DESIGN.md §7.8): one Node process per world instance, and this maps
 * worldId → process. It owns the sockets, the store and the accounts. World processes
 * are forked on the first join, fed every client message over IPC, and stopped (with a
 * final save) after sitting empty. A world that crashes drops only its own players.
 */
export class Matchmaker {
  private readonly procs = new Map<string, Proc>();
  private readonly lobby: WorldManager;
  private readonly timer: ReturnType<typeof setInterval>;
  private nextReq = 1;

  constructor(
    private readonly store: Store,
    content: { db: ContentDB; scripts: ScriptRegistry },
    private readonly auth: TokenAuth,
    private readonly opts: { dev: boolean; defaultSeed: number; entry?: string; execArgv?: string[] },
  ) {
    this.lobby = new WorldManager(store, content, auth, opts);
    this.timer = setInterval(() => this.reap(), 30_000);
    this.timer.unref();
  }

  /** Process ids by world, for tests and the health check. */
  get processes(): Record<string, number | undefined> {
    return Object.fromEntries([...this.procs].map(([id, p]) => [id, p.child.pid]));
  }

  list(): WorldInfo[] {
    return this.lobby.list().map((w) => {
      const p = this.procs.get(w.id);
      return p ? { ...w, players: p.info.players, playerNames: p.info.names, minutes: p.info.minutes || w.minutes, loaded: true } : w;
    });
  }

  create(name: string, seed?: number): WorldInfo {
    return this.lobby.create(name, seed);
  }

  importSave(...args: Parameters<WorldManager['importSave']>): ReturnType<WorldManager['importSave']> {
    return this.lobby.importSave(...args);
  }

  remove(id: string): boolean {
    const p = this.procs.get(id);
    if (p) {
      p.child.kill();
      this.procs.delete(id);
    }
    return this.lobby.remove(id);
  }

  async regionHashes(id: string): Promise<{ seed: number; hashes: Record<string, string> } | null> {
    const p = await this.proc(id);
    if (!p) return null;
    const req = this.nextReq++;
    return new Promise((ok) => {
      p.requests.set(req, ok);
      this.post(p, { t: 'hashes', req });
    });
  }

  /** Connect a client to a world, starting its process if needed. */
  async join(world: string, conn: string, link: { send: (msg: ServerMsg) => void; close: (reason: string) => void }): Promise<WorldLink | null> {
    const p = await this.proc(world);
    if (!p) return null;
    p.links.set(conn, link);
    p.emptySince = null;
    this.post(p, { t: 'connect', conn });
    const verify = this.auth.forWorld(world);
    return {
      receive: (msg) => {
        if (!this.procs.has(world)) return;
        // Identity is settled here, where the secret and the accounts live.
        const auth = msg.t === 'hello' ? verify(typeof msg.token === 'string' ? msg.token : undefined) : undefined;
        this.post(p, { t: 'msg', conn, msg, ...(auth ? { auth } : {}) });
      },
      close: () => {
        p.links.delete(conn);
        if (this.procs.get(world) === p) this.post(p, { t: 'disconnect', conn });
      },
    };
  }

  private async proc(id: string): Promise<Proc | null> {
    const running = this.procs.get(id);
    if (running && !running.stopping) return running;
    if (running?.stopping) await running.stopping;
    const row = this.store.get(id);
    if (!row) return null;
    // The same entry the server runs (main.ts in dev, the bundle in production).
    const child = fork(this.opts.entry ?? process.argv[1]!, [], {
      env: { ...process.env, [WORLD_PROCESS_ENV]: id },
      execArgv: this.opts.execArgv ?? process.execArgv.filter((a) => !a.startsWith('--watch')),
      serialization: 'advanced',
    });
    const p: Proc = { child, ready: false, queue: [], links: new Map(), info: { players: 0, names: [], minutes: Math.round(row.minutes) }, emptySince: null, stopping: null, requests: new Map() };
    this.procs.set(id, p);
    child.on('message', (m: FromWorld) => this.onMessage(id, p, m));
    child.on('exit', (code) => {
      if (this.procs.get(id) === p) this.procs.delete(id);
      for (const l of p.links.values()) l.send({ t: 'error', message: 'The world stopped. Reconnect to rejoin.' });
      p.links.clear();
      if (code) console.warn(`[worlds] ${id} exited with code ${code}`);
    });
    this.post(p, { t: 'init', world: id, seed: row.seed, save: this.store.loadSave(id) as Record<string, unknown> | null, dev: this.opts.dev });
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

  private onMessage(id: string, p: Proc, m: FromWorld): void {
    switch (m.t) {
      case 'ready':
        p.ready = true;
        console.log(`[worlds] ${id} running in process ${m.pid}`);
        for (const q of p.queue.splice(0)) p.child.send(q);
        return;
      case 'send':
        p.links.get(m.conn)?.send(m.msg);
        return;
      case 'close':
        p.links.get(m.conn)?.close(m.reason);
        return;
      case 'autosave':
        this.store.writeSave(id, m.data);
        return;
      case 'info':
        p.info = { players: m.players, names: m.names, minutes: m.minutes };
        return;
      case 'hashes':
        p.requests.get(m.req)?.({ seed: m.seed, hashes: m.hashes });
        p.requests.delete(m.req);
        return;
      case 'stopped':
        return;
    }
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
    for (const [id, p] of this.procs) {
      if (p.info.players > 0 || p.links.size > 0) {
        p.emptySince = null;
        continue;
      }
      p.emptySince ??= now;
      if (now - p.emptySince > IDLE_UNLOAD_MS) {
        console.log(`[worlds] stopping idle world ${id}`);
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
