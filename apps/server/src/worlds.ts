import { randomBytes } from 'node:crypto';
import { GameHost, type ContentDB, type ScriptRegistry } from '@world/shared';
import type { TokenAuth } from './auth';
import type { WorldRow, WorldStore } from './store';

export interface WorldInfo {
  id: string;
  name: string;
  players: number;
  playerNames: string[];
  minutes: number;
  loaded: boolean;
}

interface Loaded {
  host: GameHost;
  emptySince: number | null;
}

const IDLE_UNLOAD_MS = 5 * 60_000;
export const MAX_WORLDS = 32;

/**
 * Many co-op worlds per process (DESIGN.md §15.2). Worlds load lazily on first join,
 * autosave to SQLite every few game minutes and when the last player leaves, and are
 * unloaded after sitting empty for a while.
 */
export class WorldManager {
  private readonly loaded = new Map<string, Loaded>();
  private readonly timer: ReturnType<typeof setInterval>;

  constructor(
    private readonly store: WorldStore,
    private readonly content: { db: ContentDB; scripts: ScriptRegistry },
    private readonly auth: TokenAuth,
    private readonly opts: { dev: boolean; defaultSeed: number },
  ) {
    if (this.store.list().length === 0) this.store.create('thornwick', 'Thornwick', opts.defaultSeed);
    this.timer = setInterval(() => this.reap(), 30_000);
  }

  list(): WorldInfo[] {
    return this.store.list().map((w) => this.info(w));
  }

  private info(w: WorldRow): WorldInfo {
    const l = this.loaded.get(w.id);
    return {
      id: w.id,
      name: w.name,
      players: l?.host.playerCount ?? 0,
      playerNames: l?.host.playerNames ?? [],
      minutes: l ? Math.round(l.host.sim.minutes) : Math.round(w.minutes),
      loaded: !!l,
    };
  }

  create(name: string, seed?: number): WorldInfo {
    if (this.store.list().length >= MAX_WORLDS) throw new Error('World limit reached');
    const clean = name.replace(/[^\p{L}\p{N} '\-]/gu, '').trim().slice(0, 32) || 'New World';
    const id = `${clean.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 20) || 'world'}-${randomBytes(2).toString('hex')}`;
    const s = Number.isFinite(seed) ? Math.floor(seed!) >>> 0 : randomBytes(4).readUInt32LE();
    return this.info(this.store.create(id, clean, s));
  }

  /** The running host for a world, loading it from its last save if needed. */
  host(id: string): GameHost | null {
    const existing = this.loaded.get(id);
    if (existing) {
      existing.emptySince = null;
      return existing.host;
    }
    const row = this.store.get(id);
    if (!row) return null;
    const save = this.store.loadSave(id);
    const host = new GameHost({
      seed: row.seed,
      db: this.content.db,
      scripts: this.content.scripts,
      dev: this.opts.dev,
      world: id,
      save: save ?? undefined,
      persistent: true,
      auth: this.auth.forWorld(id),
      autosave: (s) => this.store.writeSave(id, s),
      autosaveMinutes: 5,
    });
    host.recording = false;
    host.start();
    this.loaded.set(id, { host, emptySince: null });
    console.log(`[worlds] loaded ${id} (seed ${row.seed}${save ? ', from save' : ', fresh'})`);
    return host;
  }

  private reap(): void {
    const now = Date.now();
    for (const [id, l] of this.loaded) {
      if (l.host.playerCount > 0) {
        l.emptySince = null;
        continue;
      }
      l.emptySince ??= now;
      if (now - l.emptySince > IDLE_UNLOAD_MS) {
        this.unload(id);
        console.log(`[worlds] unloaded idle world ${id}`);
      }
    }
  }

  private unload(id: string): void {
    const l = this.loaded.get(id);
    if (!l) return;
    l.host.stop();
    l.host.saveNow();
    this.loaded.delete(id);
  }

  shutdown(): void {
    clearInterval(this.timer);
    for (const id of [...this.loaded.keys()]) this.unload(id);
  }
}
