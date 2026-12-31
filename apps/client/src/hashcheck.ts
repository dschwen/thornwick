import { buildRegion } from '@world/shared';
import { bundle, db } from './content';

/**
 * Cross-engine determinism probe (DESIGN.md §6.3): build every region's static world
 * for `?seed=` and print the hashes, which crossengine.spec.ts compares with the
 * server's. Pure JS, so it runs in browsers without WebGL.
 */
const seed = Number(new URLSearchParams(location.search).get('seed') ?? 1337) >>> 0;
const out: Record<string, string> = {};
for (const def of db.regions.values()) out[def.id] = buildRegion(def, seed, bundle.manifests).hash;
document.getElementById('hashes')!.textContent = JSON.stringify(out);
