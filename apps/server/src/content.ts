import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createContent, handlers } from '@world/content';
import { loadVersionedBundle } from '@world/content/build';
import { loadMods, type ContentDB, type ScriptRegistry } from '@world/shared';

/**
 * The content a server process runs on: the versioned bundle, checked on load
 * (DESIGN.md §12.1), with mod packs from MODS_DIR sandboxed over the built-in scripts
 * (§12.3). The matchmaker and every world process load it the same way.
 */
export async function loadServerContent(log = true): Promise<{ db: ContentDB; scripts: ScriptRegistry }> {
  const dir = process.env.MODS_DIR ? resolve(process.env.MODS_DIR) : null;
  const packs = dir && existsSync(dir)
    ? readdirSync(dir).filter((f) => f.endsWith('.js')).sort().map((f) => ({ id: f.slice(0, -3), source: readFileSync(join(dir, f), 'utf8') }))
    : [];
  const mods = await loadMods(packs, handlers);
  if (log) {
    for (const [id, ids] of Object.entries(mods.registered)) console.log(`[mods] ${id}: ${ids.join(', ')}`);
    for (const f of mods.failed) console.warn(`[mods] ${f.id} failed to load: ${f.error}`);
  }
  return createContent(loadVersionedBundle(), mods.handlers);
}
