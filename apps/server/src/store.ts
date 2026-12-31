import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export interface WorldRow {
  id: string;
  name: string;
  seed: number;
  created: number;
  updated: number;
  minutes: number;
}

/**
 * Durable world storage (DESIGN.md §17): world metadata and the latest diff-based save
 * of each world. The interface is synchronous: SQLite is, and the Postgres store
 * serves reads from memory and writes behind (`pgstore.ts`).
 */
export interface Store {
  meta(key: string): string | null;
  setMeta(key: string, value: string): void;
  list(): WorldRow[];
  get(id: string): WorldRow | null;
  create(id: string, name: string, seed: number): WorldRow;
  loadSave(id: string): Record<string, unknown> | null;
  writeSave(id: string, save: { minutes: number }): void;
  delete(id: string): void;
  close(): void | Promise<void>;
}

/** One SQLite file per server (the default; `DB_FILE`). Small synchronous writes at autosave cadence. */
export class WorldStore implements Store {
  private readonly db: DatabaseSync;

  constructor(file: string) {
    if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS worlds (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        seed INTEGER NOT NULL,
        created INTEGER NOT NULL,
        updated INTEGER NOT NULL,
        minutes REAL NOT NULL DEFAULT 480,
        save TEXT
      );
      CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);
    `);
  }

  meta(key: string): string | null {
    const row = this.db.prepare('SELECT v FROM meta WHERE k = ?').get(key) as { v: string } | undefined;
    return row?.v ?? null;
  }

  setMeta(key: string, value: string): void {
    this.db.prepare('INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').run(key, value);
  }

  list(): WorldRow[] {
    return this.db.prepare('SELECT id, name, seed, created, updated, minutes FROM worlds ORDER BY created').all() as unknown as WorldRow[];
  }

  get(id: string): WorldRow | null {
    return (this.db.prepare('SELECT id, name, seed, created, updated, minutes FROM worlds WHERE id = ?').get(id) as unknown as WorldRow) ?? null;
  }

  create(id: string, name: string, seed: number): WorldRow {
    const now = Date.now();
    this.db.prepare('INSERT INTO worlds (id, name, seed, created, updated) VALUES (?, ?, ?, ?, ?)').run(id, name, seed, now, now);
    return this.get(id)!;
  }

  loadSave(id: string): Record<string, unknown> | null {
    const row = this.db.prepare('SELECT save FROM worlds WHERE id = ?').get(id) as { save: string | null } | undefined;
    return row?.save ? (JSON.parse(row.save) as Record<string, unknown>) : null;
  }

  writeSave(id: string, save: { minutes: number }): void {
    this.db.prepare('UPDATE worlds SET save = ?, updated = ?, minutes = ? WHERE id = ?').run(JSON.stringify(save), Date.now(), save.minutes, id);
  }

  delete(id: string): void {
    this.db.prepare('DELETE FROM worlds WHERE id = ?').run(id);
  }

  close(): void {
    this.db.close();
  }
}
