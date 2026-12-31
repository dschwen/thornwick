import { activeRegionDef, MIN_PER_DAY } from '@world/shared';
import { describe, expect, it } from 'vitest';
import { authored, join, makeHost, run, type TestClient } from './helpers';

const dev = (c: TestClient, op: Record<string, unknown>): void => c.cmd({ t: 'dev', op } as never);

/** Bring the story to Sefa's bedside, then let the Anvil fall (8 h 30 min later). */
function loose(c: TestClient, host: ReturnType<typeof makeHost>): number {
  dev(c, { op: 'quest', id: 'q_shadow', stage: 80 });
  run(host, 2);
  const at = Number(host.sim.flags.event_anvil_loosed);
  expect(Number.isFinite(at)).toBe(true);
  return at;
}

describe('story events, cutscenes and region states (DESIGN.md §12.5)', () => {
  it('starts the backstory drifts at the beginning, without a trigger', () => {
    const host = makeHost();
    join(host, 'a');
    run(host, 2);
    expect(host.sim.flags.event_drift_oljaer).toBe(0);
    expect(host.sim.cosmos.decayOf('oljaer', host.sim.minutes)).toBeGreaterThan(0.1);
    expect(host.sim.flags.event_anvil_loosed).toBeUndefined();
  });

  it('drives the Anvil into Aumen, ruins the city and plays the cutscene for every player', () => {
    const host = makeHost();
    const a = join(host, 'a');
    const b = join(host, 'b', 'Other');
    const at = loose(a, host);
    const cosmos = host.sim.cosmos;
    // Halfway down, the rock is closer than it ever comes on its own orbit.
    const im = cosmos.impactOf('the_anvil', at + 30 + 240);
    expect(im?.target).toBe('aumen');
    expect(im!.u).toBeGreaterThan(0.3);
    expect(im!.u).toBeLessThan(0.7);
    const gap = (t: number): number => {
      const p = cosmos.position('the_anvil', t);
      const q = cosmos.position('aumen', t);
      return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
    };
    expect(gap(at + 30 + 470)).toBeLessThan(gap(at + 30 + 60));
    expect(host.sim.flags.region_aumen).toBeUndefined();
    dev(a, { op: 'advanceTime', minutes: 520 });
    run(host, 2);
    expect(host.sim.flags.event_aumen_struck_done).toBeDefined();
    expect(host.sim.flags.region_aumen).toBe('ruin');
    expect(cosmos.gone('the_anvil', host.sim.minutes)).toBe(true);
    for (const c of [a, b]) expect(c.msgs.some((m) => m.t === 'cutscene' && m.id === 'anvil_falls')).toBe(true);
    // The city is the ruin now: a crater, the camp, and the way down.
    const def = activeRegionDef(host.sim.db, 'aumen', host.sim.flags)!;
    expect(def.id).toBe('aumen');
    expect(def.island?.ruin).toBeGreaterThan(0);
    const world = host.sim.regions.get('aumen')!;
    expect(world.def.island?.ruin).toBeGreaterThan(0);
    expect(world.terrain.heightAt(292, 176)).toBeLessThan(world.terrain.heightAt(224, 224) - 3);
    expect(world.buildings.some((bd) => bd.ruined)).toBe(true);
    expect(() => authored(host.sim, 'deeps_mouth')).not.toThrow();
    expect(() => authored(host.sim, 'ruin_odric')).not.toThrow();
    // Aumen's own orbit is shaken loose a little further.
    expect(cosmos.decayOf('aumen', host.sim.minutes + 10 * MIN_PER_DAY)).toBeGreaterThan(cosmos.decayOf('aumen', at - 1));
  });

  it('keeps the ruin across a save and load', () => {
    const host = makeHost();
    const c = join(host, 'a');
    loose(c, host);
    dev(c, { op: 'advanceTime', minutes: 600 });
    run(host, 2);
    c.cmd({ t: 'save' });
    run(host, 0.05);
    const loaded = makeHost({ save: JSON.parse(c.last('save')!.data) });
    loaded.update();
    expect(loaded.sim.regions.get('aumen')!.def.island?.ruin).toBeGreaterThan(0);
    expect(loaded.sim.stateHash()).toBe(host.sim.stateHash());
    const c2 = join(loaded, 'b');
    const w = c2.last('welcome')!;
    expect(w.regionStates?.aumen).toBe('ruin');
    expect(w.regionHashes.aumen).toBe(loaded.sim.regions.get('aumen')!.hash);
  });

  it('opens the Deeps and the belly temple, and the founders’ tablet ends the trail', () => {
    const host = makeHost();
    const c = join(host, 'a');
    loose(c, host);
    dev(c, { op: 'advanceTime', minutes: 600 });
    run(host, 2);
    dev(c, { op: 'quest', id: 'q_ruin', stage: 10 });
    for (const [region, id] of [['aumen', 'deeps_mouth'], ['aumen_deeps', 'temple_stair'], ['aumen_temple', 'founders_tablet']] as const) {
      const target = authored(host.sim, id);
      const t = host.sim.world.get(target, 'transform')!;
      expect(t.region).toBe(region);
      dev(c, { op: 'teleport', region, x: t.x, z: t.z + 1.6 });
      run(host, 1);
      const lead = host.sim.partyOf(c.playerId)[0]!;
      c.cmd({ t: 'use', id: lead, target });
      run(host, 4);
    }
    expect(host.sim.flags.founders_read).toBe(true);
    expect(host.sim.quests.get('q_ruin')!.stage).toBe(40);
  });
});
