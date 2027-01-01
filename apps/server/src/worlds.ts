import { randomBytes } from 'node:crypto';
import { GameHost, type ContentDB, type ScriptRegistry } from '@world/shared';
import type { TokenAuth } from './auth';
import type { Store, WorldRow } from './store';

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
 * The lobby's worlds in the store (list, create, import, remove), and in-process hosts
 * for tests and tools. The running server hosts each world in its own process through
 * the matchmaker (`matchmaker.ts`, DESIGN.md §7.8), which uses this for the store side.
 */
export class WorldManager {
  private readonly loaded = new Map<string, Loaded>();
  private readonly timer: ReturnType<typeof setInterval>;

  constructor(
    private readonly store: Store,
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

  /**
   * Open a single-player game to co-op (DESIGN.md §22, open question 4): a new world
   * starts from the uploaded save, and the uploader gets a token for the player who
   * owns the party in it, so they rejoin as themselves and friends join beside them.
   * A signed-in uploader (`account`, DESIGN.md §7.7) owns it as their account instead,
   * and keeps their session token.
   */
  importSave(name: string, save: Record<string, unknown>, account?: { id: string; token: string }): WorldInfo & { token: string } {
    const seed = Number(save.seed);
    const players = Array.isArray(save.players) ? (save.players as { id?: unknown }[]) : [];
    const owner = typeof players[0]?.id === 'string' ? (players[0].id as string) : null;
    if (!Number.isFinite(seed) || !owner || !Array.isArray(save.entities)) throw new Error('Not a save game');
    // The single-player id ('local') becomes a proper token identity everywhere it appears.
    const id = account?.id ?? this.auth.issue('').playerId;
    const remap = (v: unknown): unknown => {
      if (v === owner) return id;
      if (Array.isArray(v)) return v.map(remap);
      if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k === owner ? id : k, remap(x)]));
      return v;
    };
    const moved = remap(save) as Record<string, unknown>;
    // Load it once before accepting it: a save that does not load never becomes a world.
    new GameHost({ seed, db: this.content.db, scripts: this.content.scripts, save: moved, auth: () => ({ playerId: id, token: '' }) }).stop();
    const info = this.create(name, seed);
    this.store.writeSave(info.id, moved as { minutes: number });
    return { ...this.info(this.store.get(info.id)!), token: account?.token ?? this.auth.issue(info.id, id).token };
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

  /** The world's seed and per-region static hashes, as `welcome` sends them (DESIGN.md §6.3). */
  regionHashes(id: string): { seed: number; hashes: Record<string, string> } | null {
    const h = this.host(id);
    if (!h) return null;
    return { seed: h.sim.seed, hashes: Object.fromEntries([...h.sim.regions].map(([r, w]) => [r, w.hash])) };
  }

  /** Remove a world and its save (dev servers only: tests clean up after themselves). */
  remove(id: string): boolean {
    if (!this.store.get(id)) return false;
    const l = this.loaded.get(id);
    if (l) {
      l.host.stop();
      this.loaded.delete(id);
    }
    this.store.delete(id);
    return true;
  }

  shutdown(): void {
    clearInterval(this.timer);
    for (const id of [...this.loaded.keys()]) this.unload(id);
  }
}
