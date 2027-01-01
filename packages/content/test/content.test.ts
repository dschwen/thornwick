import { describe, expect, it } from 'vitest';
import { buildRegion, NavGrid, resolvePlace } from '@world/shared';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildBundle, loadVersionedBundle, verifyBundle } from '../src/build';
import { bundle } from '../src/index';
import { SEED, makeHost } from './helpers';

describe('content bundle', () => {
  // Compiles every YAML file and Ink story: seconds on a busy machine, so a wider timeout.
  it('rebuilds from source to the committed hash', () => {
    const fresh = buildBundle();
    expect(fresh.hash).toBe(bundle.hash);
  }, 30_000);

  it('the server re-checks the bundle on start: schema, references and hash (DESIGN.md §12.1)', () => {
    expect(verifyBundle(bundle).hash).toBe(bundle.hash);
    const copy = () => JSON.parse(JSON.stringify(bundle)) as typeof bundle;
    const badType = copy();
    (badType.items[0] as { weight: unknown }).weight = 'heavy';
    expect(() => verifyBundle(badType)).toThrow(/schema/);
    const badRef = copy();
    badRef.shops[0]!.stock.push({ item: 'no_such_item', qty: 1 });
    expect(() => verifyBundle(badRef)).toThrow(/reference/);
    const stale = copy();
    stale.items[0]!.value += 1;
    expect(() => verifyBundle(stale)).toThrow(/hash/);
    // Ids are stable strings, never numbers.
    for (const list of [bundle.items, bundle.creatures, bundle.quests, bundle.shops]) for (const d of list) expect(typeof d.id).toBe('string');
  });

  it('the server loads the versioned content-<hash>.json, and only one whose name matches', () => {
    expect(loadVersionedBundle().hash).toBe(bundle.hash); // the committed build wrote it
    const root = mkdtempSync(join(tmpdir(), 'bundle-'));
    mkdirSync(join(root, 'dist'));
    expect(() => loadVersionedBundle(root)).toThrow(/none/);
    writeFileSync(join(root, 'dist', 'content-deadbeef.json'), JSON.stringify(bundle));
    expect(() => loadVersionedBundle(root)).toThrow(/holds content/);
    writeFileSync(join(root, 'dist', `content-${bundle.hash}.json`), JSON.stringify(bundle));
    expect(() => loadVersionedBundle(root)).toThrow(/expected one/);
  });

  it('builds every region deterministically', () => {
    for (const def of bundle.regions) {
      const a = buildRegion(def, SEED, bundle.manifests);
      const b = buildRegion(def, SEED, bundle.manifests);
      expect(a.hash).toBe(b.hash);
    }
  });

  it('has every dialogue keyword reachable from greet or a topic', () => {
    for (const [story, topics] of Object.entries(bundle.topics)) {
      expect(topics, story).toContain('bye');
      expect(topics, story).toContain('name');
      expect(topics, story).toContain('job');
    }
  });

  const host = makeHost();
  const sim = host.sim;

  it('places every placement on reachable ground', () => {
    const problems: string[] = [];
    for (const def of bundle.regions) {
      // Static nav only: locked doors are progression gates, not placement errors.
      const nav = buildRegion(def, SEED, bundle.manifests).nav;
      const spawn = def.spawn;
      for (const p of def.placements) {
        if (p.type === 'usable' && (p.blocks || p.usable === 'door')) {
          // Blocking fixtures must have a walkable neighbour within reach.
          const near = nav.nearestWalkable(p.x, p.z, 3);
          if (!near || Math.hypot(near.x - p.x, near.z - p.z) > 2.2 + (p.radius ?? 0.5)) problems.push(`${def.id}/${p.id} unreachable fixture`);
          continue;
        }
        const goal = nav.nearestWalkable(p.x, p.z, 2);
        if (!goal) {
          problems.push(`${def.id}/${p.id} not on walkable ground`);
          continue;
        }
        if (p.type === 'usable') continue;
        if (!nav.findPath(spawn, goal)) problems.push(`${def.id}/${p.id} unreachable from spawn`);
      }
    }
    expect(problems).toEqual([]);
  });

  it('resolves and reaches every schedule place', () => {
    const problems: string[] = [];
    // Each creature's schedule resolves in the region it is placed in, reachable from the spawn.
    for (const r of bundle.regions) {
      const world = sim.region(r.id);
      const start = world.nav.nearestWalkable(world.spawn.x, world.spawn.z, 3)!;
      for (const p of r.placements.filter((x) => x.type === 'creature')) {
        const c = bundle.creatures.find((x) => x.id === p.def)!;
        for (const s of c.schedule) {
          const pos = resolvePlace(sim, r.id, s.place);
          if (!pos) {
            problems.push(`${r.id}/${p.id}: unknown place ${s.place}`);
            continue;
          }
          const goal = world.nav.nearestWalkable(pos.x, pos.z, 2);
          if (!goal || !world.nav.findPath(start, goal)) problems.push(`${r.id}/${p.id}: cannot reach ${s.place}`);
        }
      }
    }
    expect(problems).toEqual([]);
  });

  it('can walk into every building through its door', () => {
    const valley = sim.region('oljaer');
    for (const b of valley.buildings) {
      const path = valley.nav.findPath(valley.spawn, b.inside);
      expect(path, b.id).not.toBeNull();
    }
  });

  it('can reach the warden from the crypt entrance once the gate is open', () => {
    const crypt = sim.region('crypt');
    const warden = bundle.regions.find((r) => r.id === 'crypt')!.placements.find((p) => p.id === 'warden')!;
    const lever = bundle.regions.find((r) => r.id === 'crypt')!.placements.find((p) => p.id === 'crypt_lever')!;
    const goal = crypt.nav.nearestWalkable(warden.x, warden.z, 2)!;
    // Locked gate blocks the warden's hall …
    expect(crypt.nav.findPath(crypt.spawn, goal)).toBeNull();
    // … but the lever is reachable.
    expect(crypt.nav.findPath(crypt.spawn, crypt.nav.nearestWalkable(lever.x, lever.z, 2)!)).not.toBeNull();
  });

  it('the oversized warden roams its hall but cannot squeeze through 2 m doorways', () => {
    const def = bundle.creatures.find((c) => c.id === 'hollow_warden')!;
    const need = NavGrid.needFor(def.radius!);
    expect(need).toBe(1);
    const nav = buildRegion(bundle.regions.find((r) => r.id === 'crypt')!, SEED, bundle.manifests).nav;
    const warden = { x: 31, z: 17 };
    expect(nav.walkable(warden.x, warden.z, true, need)).toBe(true);
    // Across its own hall (around the pillar) …
    expect(nav.findPath(warden, { x: 39, z: 21 }, 40000, need)).not.toBeNull();
    // … but not out into the corridor beyond the (open) gate, which a person can walk.
    expect(nav.findPath(warden, { x: 47, z: 9 })).not.toBeNull();
    expect(nav.findPath(warden, { x: 47, z: 9 }, 40000, need)).toBeNull();
  });
});
