import { ContentDB, createScriptRegistry, type ContentBundle, type ScriptFn, type ScriptRegistry } from '@world/shared';
import bundleJson from '../dist/bundle.json';
import { handlers } from '../scripts/index';

/** The compiled content bundle (run `npm run build -w @world/content` to refresh). */
export const bundle = bundleJson as unknown as ContentBundle;

/**
 * The content database and script registry. `mods` are handlers from sandboxed mod packs
 * (`loadMods`, DESIGN.md §12.3), merged over the built-in ones.
 */
export function createContent(b: ContentBundle = bundle, mods: Record<string, ScriptFn> = {}): { db: ContentDB; scripts: ScriptRegistry } {
  return { db: new ContentDB(b), scripts: createScriptRegistry({ ...handlers, ...mods }) };
}

export { handlers };
