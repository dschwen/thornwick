import { activeRegionDef, MIN_PER_DAY } from '@world/shared';
import { describe, expect, it } from 'vitest';
import { authored, join, makeHost, run, until, type TestClient } from './helpers';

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

/** Walk the leader to an NPC, talk, and ask about a keyword (or only greet). */
function ask(host: ReturnType<typeof makeHost>, c: TestClient, npc: number, keyword?: string): void {
  const sim = host.sim;
  const p = sim.posOf(npc)!;
  dev(c, { op: 'teleport', region: p.region, x: p.x + 1.2, z: p.z + 1.2 });
  run(host, 0.2);
  c.cmd({ t: 'talk', id: sim.leaderOf(c.playerId)!, target: npc });
  expect(until(host, () => !!sim.player(c.playerId)!.dialogue, 20)).toBe(true);
  if (keyword) c.cmd({ t: 'say', keyword });
  run(host, 0.3);
  if (sim.player(c.playerId)!.dialogue) c.cmd({ t: 'say', bye: true });
  run(host, 0.2);
}

/** To Sefa's bedside (q_shadow 80), having met her. */
function bedside(): { host: ReturnType<typeof makeHost>; c: TestClient } {
  const host = makeHost();
  const c = join(host, 'a');
  dev(c, { op: 'god', on: true });
  c.cmd({ t: 'options', autoPause: { sighted: false, lowHp: false, spellDone: false, roundEnd: false } });
  dev(c, { op: 'quest', id: 'q_shadow', stage: 70 });
  run(host, 0.5);
  ask(host, c, authored(host.sim, 'sefa'));
  expect(host.sim.flags.met_sefa).toBe(true);
  expect(host.sim.quests.get('q_shadow')?.stage).toBe(80);
  return { host, c };
}

function reload(host: ReturnType<typeof makeHost>, c: TestClient): { host: ReturnType<typeof makeHost>; c: TestClient } {
  c.cmd({ t: 'save' });
  run(host, 0.05);
  const loaded = makeHost({ save: JSON.parse(c.last('save')!.data) });
  loaded.update();
  expect(loaded.sim.stateHash()).toBe(host.sim.stateHash());
  const c2 = join(loaded, 'a');
  dev(c2, { op: 'god', on: true });
  run(loaded, 0.2);
  return { host: loaded, c: c2 };
}

/** The key NPCs of the epilogue, then Ithren, who closes it. */
function epilogue(host: ReturnType<typeof makeHost>, c: TestClient): void {
  for (const id of ['npc_tam', 'npc_rook', 'maelis']) ask(host, c, authored(host.sim, id));
  for (const f of ['epi_tam', 'epi_rook', 'epi_maelis']) expect(host.sim.flags[f]).toBe(true);
  ask(host, c, authored(host.sim, 'ithren'));
  expect(host.sim.flags.epi_told).toBe(true);
  run(host, 1);
  expect(host.sim.quests.get('q_epilogue')).toMatchObject({ stage: 100, complete: true });
}

describe('the three endings (ROADMAP 1, §12.4)', () => {
  it('help (§12.4): the cure, the light goes home, the epilogue walk survives a reload', () => {
    let { host, c } = bedside();
    ask(host, c, authored(host.sim, 'sefa'), 'help');
    expect(host.sim.flags.sefa_choice).toBe('help');
    expect(host.sim.quests.get('q_cure')?.stage).toBe(10);
    // Once chosen, the other ways are closed.
    ask(host, c, authored(host.sim, 'sefa'), 'force');
    expect(host.sim.flags.sefa_choice).toBe('help');
    for (const item of ['starglass_dew', 'heartsease', 'warden_ash']) dev(c, { op: 'give', item, qty: 1 });
    ask(host, c, authored(host.sim, 'sefa'), 'cure');
    expect(host.sim.flags.ending_help).toBe(true);
    expect(host.sim.quests.get('q_shadow')?.complete).toBe(true);
    expect(host.sim.quests.get('q_epilogue')?.stage).toBe(10);
    run(host, 90);
    dev(c, { op: 'advanceTime', minutes: 2 });
    run(host, 1);
    expect(c.msgs.some((m) => m.t === 'cutscene' && m.id === 'epilogue_help')).toBe(true);
    ({ host, c } = reload(host, c));
    expect(host.sim.quests.get('q_epilogue')?.stage).toBe(10);
    epilogue(host, c);
  });

  it('confront: Sefa fights at the Lantern, flees at 30 %, and Corvin dies', () => {
    let { host, c } = bedside();
    const sim = host.sim;
    ask(host, c, authored(sim, 'sefa'), 'force');
    expect(sim.flags.sefa_choice).toBe('confront');
    expect(sim.quests.get('q_shadow')?.stage).toBe(85);
    expect(() => authored(sim, 'sefa')).toThrow();
    const fury = [...sim.world.query('actor')].find((e) => sim.world.get(e, 'actor')!.def === 'sefa_fury')!;
    expect(fury).toBeDefined();
    const ft = sim.posOf(fury)!;
    dev(c, { op: 'teleport', region: ft.region, x: ft.x, z: ft.z + 4 });
    run(host, 0.2);
    c.cmd({ t: 'attack', ids: sim.partyOf(c.playerId), target: fury });
    expect(until(host, () => !!sim.flags.sefa_fled, 240)).toBe(true);
    // She was never killed: gone, and the satchel lies where she stood.
    expect(sim.world.alive(fury)).toBe(false);
    expect(sim.kills.sefa_fury).toBeUndefined();
    expect(sim.world.get(authored(sim, 'corvin'), 'actor')!.dead).toBe(true);
    const satchel = [...sim.world.query('item')].find((e) => sim.world.get(e, 'item')!.def === 'sefa_satchel')!;
    expect(satchel).toBeDefined();
    ({ host, c } = reload(host, c));
    const s2 = [...host.sim.world.query('item')].find((e) => host.sim.world.get(e, 'item')!.def === 'sefa_satchel')!;
    const sp = host.sim.posOf(s2)!;
    dev(c, { op: 'teleport', region: sp.region, x: sp.x + 0.8, z: sp.z });
    run(host, 0.2);
    c.cmd({ t: 'use', id: host.sim.leaderOf(c.playerId)!, target: s2 });
    expect(until(host, () => !!host.sim.flags.ending_confront, 20)).toBe(true);
    expect(host.sim.quests.get('q_shadow')).toMatchObject({ stage: 95, complete: true });
    expect(host.sim.flags.crystal_far_lantern_restored).toBeDefined();
    expect(host.sim.quests.get('q_epilogue')?.stage).toBe(20);
    epilogue(host, c);
  });

  it('let her finish: the sky fails, the Needle falls on Far Lantern, and it stays fallen', () => {
    let { host, c } = bedside();
    const sim = host.sim;
    ask(host, c, authored(sim, 'sefa'), 'leave');
    expect(sim.flags.sefa_let_be).toBe(true);
    run(host, 1);
    dev(c, { op: 'advanceTime', minutes: 70 });
    run(host, 1);
    expect(sim.flags.event_sky_fails_1_done).toBeDefined();
    dev(c, { op: 'advanceTime', minutes: 250 });
    run(host, 1);
    expect(sim.flags.event_sky_fails_2_done).toBeDefined();
    expect(sim.cosmos.impactOf('the_needle', sim.minutes + 60)?.target).toBe('far_lantern');
    dev(c, { op: 'advanceTime', minutes: 610 });
    run(host, 1);
    expect(sim.flags.ending_fallen).toBe(true);
    expect(sim.flags.region_far_lantern).toBe('fallen');
    expect(sim.quests.get('q_epilogue')).toMatchObject({ stage: 30, complete: true });
    expect(c.msgs.some((m) => m.t === 'cutscene' && m.id === 'lantern_falls')).toBe(true);
    const lantern = sim.regions.get('far_lantern')!;
    expect(lantern.terrain.heightAt(132, 128)).toBeLessThan(lantern.terrain.heightAt(128, 205) - 3);
    ({ host, c } = reload(host, c));
    expect(host.sim.regions.get('far_lantern')!.def.island?.ruin).toBeGreaterThan(0);
    expect(c.last('welcome')!.regionStates?.far_lantern).toBe('fallen');
  });
});
