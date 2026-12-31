/**
 * Bake a procedural region into a Blender-ready manifest (DESIGN.md §13.3).
 *
 *   npm run export-region -- oljaer [--seed 1337] [--out path] [--no-splat]
 *
 * The output (default packages/content/regions/<id>.manifest.json) can be imported
 * into Blender with tools/blender/world_export.py ("Import Region Manifest"), edited,
 * and exported back. Point a region at it with `generator: manifest` and
 * `manifest: <file>` in its YAML.
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { bakeManifest, buildRegion } from '@world/shared';
import { buildBundle, CONTENT_ROOT } from '../../packages/content/src/build';

const args = process.argv.slice(2);
const id = args.find((a) => !a.startsWith('--')) ?? 'oljaer';
const opt = (k: string): string | undefined => {
  const i = args.indexOf(`--${k}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const seed = Number(opt('seed') ?? process.env.WORLD_SEED ?? 1337);
const bundle = buildBundle();
const def = bundle.regions.find((r) => r.id === id);
if (!def) {
  console.error(`No region '${id}'. Known: ${bundle.regions.map((r) => r.id).join(', ')}`);
  process.exit(1);
}
if (def.generator !== 'valley' && def.generator !== 'shard') {
  console.error(`Region '${id}' uses generator '${def.generator}'; only procedural valleys and shards can be baked.`);
  process.exit(1);
}
const world = buildRegion(def, seed, bundle.manifests);
const out = opt('out') ?? join(CONTENT_ROOT, 'regions', `${id}.manifest.json`);
// Include the procedural ground layers as a splat map, ready for painting in Blender.
const manifest = bakeManifest(world, { splat: !args.includes('--no-splat') });
writeFileSync(out, JSON.stringify(manifest));
console.log(`[export-region] ${id} (seed ${seed}) → ${out}: ${manifest.size} m, ${manifest.props.length} props${manifest.splat ? ', splat' : ''}, world hash ${world.hash}`);
