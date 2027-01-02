/**
 * Write the built-in clip keyframes (apps/client/src/render/clipdata.ts) as JSON for the
 * Blender asset build, which bakes them into the GLBs (ROADMAP 8).
 *
 *   npx tsx tools/blender/export_clips.ts   → tools/blender/clips.json
 */
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BIPED_CLIPS, QUAD_CLIPS } from '../../apps/client/src/render/clipdata';

export function clipsJson(): string {
  return `${JSON.stringify({ biped: BIPED_CLIPS, quadruped: QUAD_CLIPS })}\n`;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const out = join(dirname(fileURLToPath(import.meta.url)), 'clips.json');
  writeFileSync(out, clipsJson());
  console.log('[clips] wrote', out);
}
