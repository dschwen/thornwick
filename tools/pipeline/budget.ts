/**
 * Download budget (DESIGN.md §20): everything the production client can fetch before
 * the first playable frame (the built JS/CSS/HTML, the Basis transcoder and every
 * authored model in assets/index.json) must stay under 15 MB.
 *
 *   npx tsx tools/pipeline/budget.ts [dist dir]   (default apps/client/dist)
 */
import { readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const LIMIT = 15 * 2 ** 20;
const dist = process.argv[2] ?? 'apps/client/dist';
const files: [string, number][] = [];
const walk = (d: string): void => {
  for (const f of readdirSync(d)) {
    const p = join(d, f);
    const s = statSync(p);
    if (s.isDirectory()) walk(p);
    else files.push([relative(dist, p), s.size]);
  }
};
walk(dist);
// Source maps are never fetched by players.
const counted = files.filter(([f]) => !f.endsWith('.map'));
const total = counted.reduce((a, [, n]) => a + n, 0);
const top = [...counted].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([f, n]) => `${f} ${(n / 2 ** 20).toFixed(2)} MB`);
console.log(`[budget] initial download ${(total / 2 ** 20).toFixed(2)} MB of ${LIMIT / 2 ** 20} MB (${counted.length} files; largest: ${top.join(', ')})`);
if (total > LIMIT) {
  console.error('[budget] FAIL: over the initial download budget');
  process.exit(1);
}
