import pg from 'pg';
import type { Store, WorldRow } from './store';

/**
 * Postgres world storage for hosted servers (DESIGN.md §3, §17), chosen by
 * `DATABASE_URL`. A server holds at most a few dozen worlds, so `open()` loads their
 * rows (saves included) into memory. Reads then stay synchronous like SQLite's, and
 * every write updates memory at once and is written behind, in order, on one
 * connection. `close()` waits for the queue to drain.
 */
export class PgStore implements Store {
  private readonly rows = new Map<string, WorldRow & { save: string | null }>();
  private readonly metas = new Map<string, string>();
  private chain: Promise<unknown> = Promise.resolve();
  /** The last write error, if any (also logged). */
  lastError: Error | null = null;

  private constructor(private readonly client: pg.Client) {}

  static async open(url: string): Promise<PgStore> {
    const client = new pg.Client({ connectionString: url });
    await client.connect();
    await client.query(`
      CREATE TABLE IF NOT EXISTS worlds (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        seed BIGINT NOT NULL,
        created BIGINT NOT NULL,
        updated BIGINT NOT NULL,
        minutes DOUBLE PRECISION NOT NULL DEFAULT 480,
        save TEXT
      );
      CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);
    `);
    const store = new PgStore(client);
    for (const r of (await client.query('SELECT id, name, seed, created, updated, minutes, save FROM worlds')).rows as Record<string, unknown>[]) {
      store.rows.set(String(r.id), { id: String(r.id), name: String(r.name), seed: Number(r.seed), created: Number(r.created), updated: Number(r.updated), minutes: Number(r.minutes), save: (r.save as string | null) ?? null });
    }
    for (const r of (await client.query('SELECT k, v FROM meta')).rows as { k: string; v: string }[]) store.metas.set(r.k, r.v);
    return store;
  }

  private write(sql: string, params: unknown[]): void {
    this.chain = this.chain.then(
      () => this.client.query(sql, params),
    ).catch((err: Error) => {
      this.lastError = err;
      console.error('[pgstore] write failed:', err.message);
    });
  }

  /** Resolves once every write so far has reached the database. */
  flush(): Promise<void> {
    return this.chain.then(() => undefined);
  }

  meta(key: string): string | null {
    return this.metas.get(key) ?? null;
  }

  setMeta(key: string, value: string): void {
    this.metas.set(key, value);
    this.write('INSERT INTO meta (k, v) VALUES ($1, $2) ON CONFLICT (k) DO UPDATE SET v = EXCLUDED.v', [key, value]);
  }

  private row(r: WorldRow & { save: string | null }): WorldRow {
    return { id: r.id, name: r.name, seed: r.seed, created: r.created, updated: r.updated, minutes: r.minutes };
  }

  list(): WorldRow[] {
    return [...this.rows.values()].sort((a, b) => a.created - b.created).map((r) => this.row(r));
  }

  get(id: string): WorldRow | null {
    const r = this.rows.get(id);
    return r ? this.row(r) : null;
  }

  create(id: string, name: string, seed: number): WorldRow {
    const now = Date.now();
    const r = { id, name, seed, created: now, updated: now, minutes: 480, save: null };
    this.rows.set(id, r);
    this.write('INSERT INTO worlds (id, name, seed, created, updated) VALUES ($1, $2, $3, $4, $5)', [id, name, seed, now, now]);
    return this.row(r);
  }

  loadSave(id: string): Record<string, unknown> | null {
    const s = this.rows.get(id)?.save;
    return s ? (JSON.parse(s) as Record<string, unknown>) : null;
  }

  writeSave(id: string, save: { minutes: number }): void {
    const r = this.rows.get(id);
    if (!r) return;
    r.save = JSON.stringify(save);
    r.updated = Date.now();
    r.minutes = save.minutes;
    this.write('UPDATE worlds SET save = $1, updated = $2, minutes = $3 WHERE id = $4', [r.save, r.updated, r.minutes, id]);
  }

  delete(id: string): void {
    this.rows.delete(id);
    this.write('DELETE FROM worlds WHERE id = $1', [id]);
  }

  async close(): Promise<void> {
    await this.flush();
    await this.client.end();
  }
}
