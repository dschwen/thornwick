import { ContentDB, createScriptRegistry, type ContentBundle, type ScriptRegistry } from '@world/shared';
import bundleJson from '../dist/bundle.json';
import { handlers } from '../scripts/index';

/** The compiled content bundle (run `npm run build -w @world/content` to refresh). */
export const bundle = bundleJson as unknown as ContentBundle;

export function createContent(b: ContentBundle = bundle): { db: ContentDB; scripts: ScriptRegistry } {
  return { db: new ContentDB(b), scripts: createScriptRegistry(handlers) };
}

export { handlers };
