/**
 * Compare a fresh GPU bench run with the checked-in baseline (ROADMAP 9, DESIGN.md §20).
 * CI has no GPU, so this runs locally after `tools/gpu/bench.sh`:
 *   npm run bench:compare [fresh.json] [baseline.json]
 * A row is matched by mode, scene, backend and quality. It is flagged as slower when its
 * median or p95 frame time grew by more than the tolerance (10 %). Capped rows are
 * compared on the median only, because vsync quantises them to 16.7 ms steps.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export interface BenchRow {
  mode: string;
  scene?: string;
  backend: string;
  quality: string;
  fps: number;
  median: number;
  p95: number;
}

export interface Regression {
  key: string;
  metric: 'median' | 'p95';
  before: number;
  after: number;
  ratio: number;
}

export const rowKey = (r: BenchRow): string => `${r.mode}/${r.scene ?? 'village'}/${r.backend}/${r.quality}`;

export function compare(baseline: BenchRow[], fresh: BenchRow[], tolerance = 0.1): { regressions: Regression[]; missing: string[]; compared: number } {
  const base = new Map(baseline.map((r) => [rowKey(r), r]));
  const regressions: Regression[] = [];
  const missing: string[] = [];
  let compared = 0;
  for (const r of fresh) {
    const b = base.get(rowKey(r));
    if (!b) {
      missing.push(rowKey(r));
      continue;
    }
    compared++;
    const metrics: ('median' | 'p95')[] = r.mode === 'capped' ? ['median'] : ['median', 'p95'];
    for (const m of metrics) {
      const ratio = r[m] / b[m];
      if (ratio > 1 + tolerance) regressions.push({ key: rowKey(r), metric: m, before: b[m], after: r[m], ratio });
    }
  }
  return { regressions, missing, compared };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const fresh = process.argv[2] ?? 'tools/gpu/bench.json';
  const baseline = process.argv[3] ?? 'bench/baseline.json';
  const res = compare(JSON.parse(readFileSync(baseline, 'utf8')), JSON.parse(readFileSync(fresh, 'utf8')));
  console.log(`compared ${res.compared} rows against ${baseline}`);
  for (const k of res.missing) console.log(`  new (no baseline): ${k}`);
  for (const g of res.regressions) console.log(`  SLOWER ${g.key} ${g.metric}: ${g.before.toFixed(2)} → ${g.after.toFixed(2)} ms (+${((g.ratio - 1) * 100).toFixed(0)} %)`);
  if (!res.regressions.length) console.log('  no regressions over 10 %');
  // A soft check: warn, never fail (frame times on a shared desktop GPU are noisy).
}
