import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseDocument } from 'yaml';

/**
 * Developer-only: write an in-game editor export (DESIGN.md §16.2) back into the
 * content sources. Region placements and nav overrides go to regions/<id>.yaml;
 * schedule edits go to data/creatures.yaml. Comments and formatting elsewhere in the
 * files are preserved (yaml Document API). The content watcher then rebuilds the bundle.
 */
export function writeRegionExport(contentDir: string, raw: string): { files: string[] } {
  const data = JSON.parse(raw) as {
    region: string;
    placements: unknown[];
    navOverrides: unknown[];
    schedules: Record<string, unknown[]>;
  };
  if (!/^[a-z0-9_-]+$/.test(data.region)) throw new Error('bad region id');
  const files: string[] = [];
  const regionFile = join(contentDir, 'regions', `${data.region}.yaml`);
  if (!existsSync(regionFile)) throw new Error(`no such region file: ${data.region}`);
  const doc = parseDocument(readFileSync(regionFile, 'utf8'));
  doc.set('placements', doc.createNode(data.placements, { flow: false }));
  const placements = doc.get('placements') as { items: { flow?: boolean }[] };
  for (const item of placements.items) item.flow = true; // one placement per line, like the hand-written files
  if (Array.isArray(data.navOverrides) && data.navOverrides.length) doc.set('navOverrides', data.navOverrides);
  writeFileSync(regionFile, doc.toString({ lineWidth: 0 }));
  files.push(regionFile);

  const creatureFile = join(contentDir, 'data', 'creatures.yaml');
  if (existsSync(creatureFile) && data.schedules && Object.keys(data.schedules).length) {
    const cdoc = parseDocument(readFileSync(creatureFile, 'utf8'));
    const list = cdoc.contents as unknown as { items: { get(k: string): unknown; set(k: string, v: unknown): void }[] };
    let changed = false;
    for (const node of list.items) {
      const id = node.get('id');
      const sched = typeof id === 'string' ? data.schedules[id] : undefined;
      if (!sched) continue;
      const entries = sched.map((e) => {
        const { hour, place, activity, roam } = e as Record<string, unknown>;
        return roam ? { hour, place, activity, roam } : { hour, place, activity };
      });
      const n = cdoc.createNode(entries);
      for (const item of (n as unknown as { items: { flow?: boolean }[] }).items) item.flow = true;
      node.set('schedule', n);
      changed = true;
    }
    if (changed) {
      writeFileSync(creatureFile, cdoc.toString({ lineWidth: 0 }));
      files.push(creatureFile);
    }
  }
  return { files };
}
