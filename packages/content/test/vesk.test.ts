import { describe, expect, it } from 'vitest';
import { buildRegion, ContentDB, groundWeights, weatherAt, type GameHost } from '@world/shared';
import { buildBundle } from '../src/build';
import { authored, join, makeHost, run, until, type TestClient } from './helpers';

/**
 * Vesk Tor (ROADMAP 2): a cold mining shard with its own ferry, two dungeons and a stop
 * on the thief's trail where, for once, the party can arrive first.
 */
const bundle = buildBundle();
const db = new ContentDB(bundle);
const dev = (c: TestClient, op: Record<string, unknown>): void => c.cmd({ t: 'dev', op } as never);
/** Whether the player has been shown a message with this locale key. */
const told = (c: TestClient, key: string): boolean => c.msgs.some((m) => m.t === 'snap' && m.ev.some((e) => e.k === 'msg' && e.text.key === key));

function driver(host: GameHost, c: TestClient) {
  const sim = host.sim;
  const lead = () => sim.leaderOf(c.playerId)!;
  const go = (id: string): number => {
    const e = authored(sim, id);
    const p = sim.posOf(e)!;
    dev(c, { op: 'teleport', region: p.region, x: p.x + 1.2, z: p.z + 1.2 });
    run(host, 0.2);
    return e;
  };
  const talk = (id: string, ...words: string[]): void => {
    const npc = go(id);
    c.cmd({ t: 'talk', id: lead(), target: npc });
    expect(until(host, () => !!sim.player(c.playerId)!.dialogue, 20), id).toBe(true);
    run(host, 0.1);
    for (const w of words) {
      c.cmd({ t: 'say', keyword: w });
      run(host, 0.2);
    }
    if (sim.player(c.playerId)!.dialogue) c.cmd({ t: 'say', bye: true });
    run(host, 0.3);
  };
  const use = (id: string, done: () => boolean): void => {
    const e = go(id);
    c.cmd({ t: 'use', id: lead(), target: e });
    expect(until(host, done, 30), id).toBe(true);
  };
  return { sim, lead, go, talk, use };
}

function start(): { host: GameHost; c: TestClient } {
  const host = makeHost();
  const c = join(host, 'c1');
  dev(c, { op: 'god', on: true });
  c.cmd({ t: 'options', autoPause: { sighted: false, lowHp: false, spellDone: false, roundEnd: false } });
  dev(c, { op: 'give', item: 'gold', qty: 1000 });
  run(host, 0.2);
  return { host, c };
}

describe('the cold shard (ROADMAP 2, §8.7)', () => {
  it('is cold: snow for rain, snow on the ground, pines only, and ice you can walk on', () => {
    const vesk = buildRegion(db.regions.get('vesk_tor')!, 1337, bundle.manifests);
    expect(vesk.def.climate).toBe('cold');
    const trees = vesk.props.filter((p) => p.kind === 'oak' || p.kind === 'pine');
    expect(trees.length).toBeGreaterThan(20);
    expect(trees.every((p) => p.kind === 'pine')).toBe(true);
    const pond = vesk.ponds[0]!;
    expect(vesk.nav.walkable(pond.x, pond.z)).toBe(true);
    // Away from paths the ground is mostly snow.
    const open = groundWeights(vesk, 120, 220);
    expect(open.snow).toBeGreaterThan(0.6);
    // The same slot that rains on Oljaer snows on Vesk Tor.
    let slot = 4 * 180;
    while (weatherAt(1337, slot + 60).kind !== 'rain' && weatherAt(1337, slot + 60).kind !== 'storm') slot += 180;
    const there = weatherAt(1337, slot + 60, true, 'cold');
    expect(['snow', 'blizzard']).toContain(there.kind);
    expect(there.rain).toBe(0);
    expect(there.snow).toBeGreaterThan(0.5);
    const oljaer = buildRegion(db.regions.get('oljaer')!, 1337, bundle.manifests);
    expect(oljaer.props.some((p) => p.kind === 'oak')).toBe(true);
  });

  it('is on the ferry map: the Skua from Aumen and back, for the fare', () => {
    const { host, c } = start();
    const d = driver(host, c);
    d.talk('ysra', 'sail');
    expect(d.sim.posOf(d.lead())!.region).toBe('vesk_tor');
    d.talk('dunmore', 'sail');
    expect(d.sim.posOf(d.lead())!.region).toBe('aumen');
  });
});

describe('the Cold Stop (q_vesk, ROADMAP 2)', () => {
  it('gets there first: the witnesses, the vault, and the thief at the heart-stone', () => {
    const { host, c } = start();
    const d = driver(host, c);
    const stage = (q: string) => d.sim.quests.get(q)?.stage ?? 0;
    dev(c, { op: 'quest', id: 'q_shadow', stage: 40 });
    dev(c, { op: 'flag', name: 'crystal_aumen_seen', value: true });
    run(host, 0.2);
    d.talk('odric', 'stranger');
    expect(d.sim.flags.trail_vesk).toBe(true);
    expect(stage('q_vesk')).toBe(10);
    d.talk('ysra', 'sail');
    d.talk('dunmore');
    run(host, 1);
    expect(stage('q_vesk')).toBe(20);
    // The vault is sealed until Ketter owns up, and he won't until the child has told.
    d.use('vault_gate', () => told(c, 'msg.vault_sealed'));
    expect(d.sim.posOf(d.lead())!.region).toBe('vesk_tor');
    d.talk('harrow_vane', 'vault');
    expect(d.sim.flags.w_vane).toBe(true);
    d.talk('ketter', 'lady');
    expect(d.sim.flags.w_ketter).toBeUndefined();
    d.talk('pip', 'stranger');
    expect(d.sim.flags.w_pip).toBe(true);
    d.talk('ketter', 'lady');
    expect(d.sim.flags.vault_open).toBe(true);
    run(host, 1);
    expect(stage('q_vesk')).toBe(30);
    // In: she is there, mid-drain. The fight cannot be won; at 80 % she is gone.
    d.use('vault_gate', () => d.sim.posOf(d.lead())!.region === 'vesk_vault');
    const thief = [...d.sim.world.query('actor')].find((e) => d.sim.world.get(e, 'actor')!.def === 'sefa_caught')!;
    expect(thief).toBeDefined();
    c.cmd({ t: 'attack', ids: d.sim.partyOf(c.playerId), target: thief });
    expect(until(host, () => !!d.sim.flags.sefa_escaped_vault, 180)).toBe(true);
    expect(d.sim.world.alive(thief)).toBe(false);
    d.use('vesk_crystal', () => d.sim.flags.crystal_vesk_tor_seen === true);
    expect(told(c, 'msg.crystal_vesk_tor_half')).toBe(true);
    run(host, 1);
    expect(d.sim.quests.get('q_vesk')).toMatchObject({ stage: 100, complete: true });
    expect(d.sim.flags.event_drift_vesk_tor).toBeDefined();
  });

  it('comes too late once Sefa has been met: the heart-stone is dark and nobody is there', () => {
    const { host, c } = start();
    const d = driver(host, c);
    dev(c, { op: 'flag', name: 'met_sefa', value: true });
    dev(c, { op: 'flag', name: 'vault_open', value: true });
    run(host, 0.2);
    d.use('vault_gate', () => d.sim.posOf(d.lead())!.region === 'vesk_vault');
    expect([...d.sim.world.query('actor')].some((e) => d.sim.world.get(e, 'actor')!.def === 'sefa_caught')).toBe(false);
    d.use('vesk_crystal', () => d.sim.flags.crystal_vesk_tor_seen === true);
    expect(told(c, 'msg.crystal_vesk_tor')).toBe(true);
  });

  it('pays for the breakaway crew’s tally book (q_deep_cut)', () => {
    const { host, c } = start();
    const d = driver(host, c);
    d.talk('harrow_vane', 'deep_cut');
    expect(d.sim.quests.get('q_deep_cut')?.stage).toBe(10);
    d.use('deep_cut_mouth', () => d.sim.posOf(d.lead())!.region === 'vesk_deep_cut');
    expect(d.sim.flags.visited_deep_cut).toBe(true);
    dev(c, { op: 'give', item: 'crew_ledger', qty: 1 });
    run(host, 1);
    expect(d.sim.quests.get('q_deep_cut')?.stage).toBe(20);
    d.talk('harrow_vane');
    expect(d.sim.quests.get('q_deep_cut')).toMatchObject({ stage: 100, complete: true });
  });
});
