import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..');
const COMPASS = /\b(north|south|east|west)(ern|wards?|-east|-west)?\b|\b(nord|süd|ost|west)(en|lich|hang|wand|stollen)?\b|\b(nord|süd)\w+/i;

/** Player-facing lines: locale values and Ink text, without comments. */
function playerText(): { where: string; text: string }[] {
  const out: { where: string; text: string }[] = [];
  for (const f of ['en.yaml', 'de.yaml']) {
    readFileSync(join(ROOT, 'locale', f), 'utf8').split('\n').forEach((l, i) => {
      if (!l.trim().startsWith('#')) out.push({ where: `locale/${f}:${i + 1}`, text: l.replace(/^\s*[\w.]+:/, '') });
    });
  }
  for (const lang of readdirSync(join(ROOT, 'dialogue'))) {
    for (const f of readdirSync(join(ROOT, 'dialogue', lang)).filter((f) => f.endsWith('.ink'))) {
      readFileSync(join(ROOT, 'dialogue', lang, f), 'utf8').split('\n').forEach((l, i) => {
        if (!l.trim().startsWith('//')) out.push({ where: `dialogue/${lang}/${f}:${i + 1}`, text: l });
      });
    }
  }
  return out;
}

describe('directions by landmark (DESIGN.md §12.4)', () => {
  it('no one gives compass directions: shards adrift round a sun have no north', () => {
    const bad = playerText().filter((l) => COMPASS.test(l.text)).map((l) => `${l.where}: ${l.text.trim().slice(0, 80)}`);
    expect(bad).toEqual([]);
  });
});
