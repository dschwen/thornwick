import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildBundle } from '../../../packages/content/src/build';

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((f) => (f.isDirectory() ? files(join(dir, f.name)) : /\.tsx?$/.test(f.name) ? [join(dir, f.name)] : []));
}

describe('client locale keys', () => {
  it('every literal t() key used by the client exists in English', () => {
    const en = buildBundle().locale.en!;
    const missing = new Set<string>();
    for (const f of files(join(__dirname, '../src'))) {
      const src = readFileSync(f, 'utf8');
      for (const m of src.matchAll(/\bt\('([a-z_]+\.[a-z0-9_.]+)'/g)) if (!(m[1]! in en)) missing.add(`${m[1]} (${f.split('/src/')[1]})`);
    }
    expect([...missing]).toEqual([]);
  }, 30_000);
});
