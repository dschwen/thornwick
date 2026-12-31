import { ContentDB } from '@world/shared';
import { bundle } from '@world/content';

/** Content definitions on the main thread: item/creature/ability defs for the UI and renderer. */
export const db = new ContentDB(bundle);
export { bundle };
