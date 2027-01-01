import { cpSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { createContent } from '@world/content';
import { GameHost, PROTOCOL_VERSION, exportRegion, type ServerMsg } from '@world/shared';
import { writeRegionExport } from '../src/devContent';

const CONTENT = fileURLToPath(new URL('../../../packages/content/', import.meta.url));

describe('in-engine editor write-back (DESIGN.md §14)', () => {
  it('moves and places things in the world and writes them back to the YAML, keeping its comments', () => {
    const dir = mkdtempSync(join(tmpdir(), 'content-'));
    try {
      cpSync(join(CONTENT, 'regions'), join(dir, 'regions'), { recursive: true });
      cpSync(join(CONTENT, 'data'), join(dir, 'data'), { recursive: true });
      const { db, scripts } = createContent();
      const host = new GameHost({ seed: 1337, db, scripts, dev: true });
      const msgs: ServerMsg[] = [];
      host.connect('c', { send: (m) => msgs.push(m) });
      host.receive('c', { t: 'hello', protocol: PROTOCOL_VERSION, name: 'Ed' });
      const sim = host.sim;
      const cmd = (op: Record<string, unknown>): void => host.receive('c', { t: 'cmd', cmd: { t: 'dev', op } as never });
      // Move Edda, place a new wolf, change a schedule hour.
      const edda = sim.authoredIndex.get('npc_edda')!;
      cmd({ op: 'moveEntity', id: edda, x: 120.5, z: 110.25 });
      cmd({ op: 'spawn', kind: 'creature', def: 'wolf', region: 'oljaer', x: 60, z: 70 });
      host.update();
      const data = JSON.parse(exportRegion(sim, 'oljaer')) as { schedules: Record<string, { hour: number }[]> };
      data.schedules.edda = data.schedules.edda!.map((e, i) => (i === 0 ? { ...e, hour: e.hour + 1 } : e));
      const before = readFileSync(join(dir, 'regions', 'oljaer.yaml'), 'utf8');

      const { files } = writeRegionExport(dir, JSON.stringify(data));
      expect(files.length).toBe(2);
      const after = readFileSync(join(dir, 'regions', 'oljaer.yaml'), 'utf8');
      // Comments survive (YAML document API), and one placement per line as by hand.
      for (const line of before.split('\n').filter((l) => l.startsWith('#'))) expect(after).toContain(line);
      const region = parse(after) as { placements: { id: string; x: number; z: number; def: string }[] };
      expect(region.placements.find((p) => p.id === 'npc_edda')).toMatchObject({ x: 120.5, z: 110.25 });
      expect(region.placements.find((p) => p.id.startsWith('ed_wolf'))).toMatchObject({ def: 'wolf', x: 60, z: 70 });
      expect(after).toMatch(/^ {2}- \{ id: npc_edda, .*\}$/m);
      const creatures = readFileSync(join(dir, 'data', 'creatures.yaml'), 'utf8');
      expect(creatures).toContain('# Villagers of Oljaer');
      const eddaDef = (parse(creatures) as { id: string; schedule?: { hour: number }[] }[]).find((c) => c.id === 'edda')!;
      expect(eddaDef.schedule![0]!.hour).toBe(data.schedules.edda![0]!.hour);
      // Only content ids may name a file.
      expect(() => writeRegionExport(dir, JSON.stringify({ ...data, region: '../etc' }))).toThrow(/bad region/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
