import { describe, expect, it } from 'vitest';
import { conditionHolds, type GameHost } from '@world/shared';
import { authored, join, makeHost, run, until, type TestClient } from './helpers';

/**
 * Side quests (ROADMAP 3): two or three per settlement, each played through headless
 * here, plus the story conditions on barks, schedules and shop stock they lean on.
 */
const dev = (c: TestClient, op: Record<string, unknown>): void => c.cmd({ t: 'dev', op } as never);
const told = (c: TestClient, key: string): boolean => c.msgs.some((m) => m.t === 'snap' && m.ev.some((e) => e.k === 'msg' && e.text.key === key));

function start(): { host: GameHost; c: TestClient } {
  const host = makeHost();
  const c = join(host, 'c1');
  dev(c, { op: 'god', on: true });
  c.cmd({ t: 'options', autoPause: { sighted: false, lowHp: false, spellDone: false, roundEnd: false } });
  run(host, 0.2);
  return { host, c };
}

function driver(host: GameHost, c: TestClient) {
  const sim = host.sim;
  const lead = () => sim.leaderOf(c.playerId)!;
  const q = (id: string): number => sim.quests.get(id)?.stage ?? 0;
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
  /** Advance the clock until the region's local hour is `h`. */
  const toHour = (region: string, h: number): void => {
    for (let i = 0; i < 48 && sim.hourIn(region) !== h; i++) {
      dev(c, { op: 'advanceTime', minutes: 30 });
      run(host, 0.05);
    }
    expect(sim.hourIn(region)).toBe(h);
  };
  const killAll = (ids: string[]): void => {
    for (const id of ids) {
      dev(c, { op: 'kill', id: authored(sim, id) });
      run(host, 0.1);
    }
  };
  const ruinAumen = (): void => {
    dev(c, { op: 'regionState', region: 'aumen', state: 'ruin' });
    dev(c, { op: 'flag', name: 'aumen_ruined', value: true });
    run(host, 0.3);
  };
  return { sim, lead, q, go, talk, use, toHour, killAll, ruinAumen };
}

describe('story conditions on barks, schedules and stock (ROADMAP 3)', () => {
  it('evaluates flags, values, quest stages and negation', () => {
    const { host } = start();
    const sim = host.sim;
    expect(conditionHolds(sim, undefined)).toBe(true);
    expect(conditionHolds(sim, { flag: 'x', not: false })).toBe(false);
    sim.setFlag('x', 'guild');
    expect(conditionHolds(sim, { flag: 'x', not: false })).toBe(true);
    expect(conditionHolds(sim, { flag: 'x', value: 'refugees', not: false })).toBe(false);
    expect(conditionHolds(sim, { flag: 'x', value: 'guild', not: true })).toBe(false);
    expect(conditionHolds(sim, { quest: 'q_lamb', stage: 10, not: false })).toBe(false);
    sim.quests.set('q_lamb', { stage: 10, complete: false, log: [10], base: 0 } as never);
    expect(conditionHolds(sim, { quest: 'q_lamb', stage: 10, not: false })).toBe(true);
    expect(conditionHolds(sim, { quest: 'q_lamb', complete: true, not: false })).toBe(false);
  });

  it('says a deed bark only once the deed is done, and prefers it then', () => {
    const { host, c } = start();
    const { sim } = driver(host, c);
    const rook = authored(sim, 'npc_rook');
    const heard = (key: string): boolean => c.msgs.some((m) => m.t === 'snap' && m.ev.some((e) => e.k === 'say' && (e as { text: string }).text === key));
    // Rook tends the bar from morning to night: stand next to him there.
    const toHour = driver(host, c).toHour;
    toHour('oljaer', 12);
    run(host, 30);
    driver(host, c).go('npc_rook');
    // Rook works the bar in the evening; give him time for a handful of barks.
    const tk = sim.world.get(rook, 'talker')!;
    const bark = (): void => {
      for (let i = 0; i < 12; i++) {
        tk.nextBark = 0;
        run(host, 1.5);
      }
    };
    bark();
    expect(heard('bark.rook.rats')).toBe(false);
    dev(c, { op: 'quest', id: 'q_rats', stage: 100 });
    run(host, 0.2);
    bark();
    expect(heard('bark.rook.rats')).toBe(true);
  });

  it("switches Aumen's survivors to a routine once the Bound Rock is understood", () => {
    const { host, c } = start();
    const d = driver(host, c);
    d.ruinAumen();
    const r = authored(d.sim, 'ruin_refugee1');
    const place = (): string => {
      const s = d.sim.world.get(r, 'schedule')!;
      return s.entries[s.active]?.place ?? '';
    };
    d.toHour('aumen', 12);
    run(host, 2);
    expect(place()).toBe('camp');
    dev(c, { op: 'quest', id: 'q_ruin', stage: 100 });
    run(host, 2);
    expect(place()).toBe('soup');
    d.toHour('aumen', 8);
    run(host, 2);
    expect(place()).toBe('queue');
  });

  it('puts furred cloaks in Marra\'s stock only after the strike goes the refugees\' way', () => {
    const { host, c } = start();
    const d = driver(host, c);
    const stock = () => (d.sim as unknown as { shopStock: Record<string, Record<string, number>> }).shopStock.cold_hearth ?? {};
    d.talk('marra', 'trade');
    expect(stock().furred_cloak).toBeUndefined();
    dev(c, { op: 'flag', name: 'strike_over', value: 'refugees' });
    d.talk('marra', 'trade');
    expect(stock().furred_cloak).toBe(3);
  });
});

describe('Oljaer side quests (ROADMAP 3)', () => {
  it('The Lost Lamb: find her by the wolf woods, she follows you home', () => {
    const { host, c } = start();
    const d = driver(host, c);
    d.talk('npc_tam', 'lamb');
    expect(until(host, () => d.q('q_lamb') === 10, 3) ? 10 : d.q('q_lamb')).toBe(10);
    d.talk('lost_lamb');
    expect(until(host, () => d.q('q_lamb') === 20, 3) ? 20 : d.q('q_lamb')).toBe(20);
    const lamb = authored(d.sim, 'lost_lamb');
    expect(d.sim.world.get(lamb, 'intent')?.type).toBe('follow');
    // Walk the leader back to Tam; the lamb trails along.
    const tam = d.sim.posOf(authored(d.sim, 'npc_tam'))!;
    c.cmd({ t: 'move', ids: [d.lead()], x: tam.x + 2, z: tam.z + 2 } as never);
    expect(until(host, () => {
      const p = d.sim.posOf(lamb)!;
      return Math.hypot(p.x - tam.x, p.z - tam.z) < 7;
    }, 240)).toBe(true);
    d.talk('npc_tam', 'lamb');
    expect(until(host, () => d.q('q_lamb') === 100, 3) ? 100 : d.q('q_lamb')).toBe(100);
    expect(d.sim.world.get(lamb, 'intent')?.type).not.toBe('follow');
  });

  it("The Miller's Wheel: find the sluice setting, ends up and the middle down", () => {
    const { host, c } = start();
    const d = driver(host, c);
    d.talk('npc_edda', 'wheel');
    expect(until(host, () => d.q('q_wheel') === 10, 3) ? 10 : d.q('q_wheel')).toBe(10);
    const flagged = (n: number, on: boolean) => () => !!d.sim.flags[`sluice_${n}`] === on;
    d.use('sluice2', flagged(2, true));
    expect(told(c, 'msg.sluice_spill')).toBe(true);
    d.use('sluice2', flagged(2, false));
    d.use('sluice1', flagged(1, true));
    expect(d.sim.flags.wheel_fixed).toBeFalsy();
    d.use('sluice3', () => !!d.sim.flags.wheel_fixed);
    expect(until(host, () => d.q('q_wheel') === 20, 3) ? 20 : d.q('q_wheel')).toBe(20);
    d.talk('npc_edda', 'wheel');
    expect(until(host, () => d.q('q_wheel') === 100, 3) ? 100 : d.q('q_wheel')).toBe(100);
  });

  it('The Fishing Contest: two trout from the pond, judged by Rook', () => {
    const { host, c } = start();
    const d = driver(host, c);
    d.talk('npc_rook', 'contest');
    expect(until(host, () => d.q('q_fishing') === 10, 3) ? 10 : d.q('q_fishing')).toBe(10);
    const count = (item: string): number =>
      d.sim.partyOf(c.playerId).reduce((n, e) => n + d.sim.childrenOf(e).reduce((m, i) => m + (d.sim.world.get(i, 'item')?.def === item ? d.sim.world.get(i, 'item')!.qty : 0), 0), 0);
    for (let i = 0; i < 60 && d.q('q_fishing') === 10; i++) {
      const before = c.msgs.length;
      d.use('fishing_spot', () => c.msgs.length > before && (told(c, 'msg.fish_caught') || told(c, 'msg.fish_nothing')));
      run(host, 0.6);
    }
    expect(count('trout')).toBeGreaterThanOrEqual(2);
    expect(until(host, () => d.q('q_fishing') === 20, 3) ? 20 : d.q('q_fishing')).toBe(20);
    d.talk('npc_rook', 'contest');
    expect(until(host, () => d.q('q_fishing') === 100, 3) ? 100 : d.q('q_fishing')).toBe(100);
  });
});

describe('Aumen side quests (ROADMAP 3)', () => {
  it('Under the Rubble: dig the family out in time', () => {
    const { host, c } = start();
    const d = driver(host, c);
    d.ruinAumen();
    d.talk('nell', 'house');
    expect(until(host, () => d.q('q_trapped') === 10, 3) ? 10 : d.q('q_trapped')).toBe(10);
    for (const r of ['rubble1', 'rubble2', 'rubble3']) {
      const e = authored(d.sim, r);
      d.use(r, () => !d.sim.world.alive(e));
    }
    expect(d.sim.flags.family_saved).toBe(true);
    expect(until(host, () => d.q('q_trapped') === 20, 3) ? 20 : d.q('q_trapped')).toBe(20);
    // The timer firing later does no harm.
    dev(c, { op: 'advanceTime', minutes: 150 });
    run(host, 0.5);
    expect(until(host, () => d.q('q_trapped') === 20, 3) ? 20 : d.q('q_trapped')).toBe(20);
  });

  it('Under the Rubble: two hours and the knocking stops', () => {
    const { host, c } = start();
    const d = driver(host, c);
    d.ruinAumen();
    d.talk('nell', 'house');
    expect(until(host, () => d.q('q_trapped') === 10, 3) ? 10 : d.q('q_trapped')).toBe(10);
    dev(c, { op: 'advanceTime', minutes: 130 });
    run(host, 0.5);
    expect(until(host, () => d.q('q_trapped') === 90, 3) ? 90 : d.q('q_trapped')).toBe(90);
    expect(told(c, 'msg.family_lost')).toBe(true);
  });

  it('The Burnt Quarter: clear out the looters for Odric', () => {
    const { host, c } = start();
    const d = driver(host, c);
    d.ruinAumen();
    d.talk('ruin_odric', 'looters');
    expect(until(host, () => d.q('q_looters') === 10, 3) ? 10 : d.q('q_looters')).toBe(10);
    d.killAll(['looter1', 'looter2', 'looter3']);
    expect(until(host, () => d.q('q_looters') === 20, 5)).toBe(true);
    d.talk('ruin_odric', 'looters');
    expect(until(host, () => d.q('q_looters') === 100, 3) ? 100 : d.q('q_looters')).toBe(100);
  });

  it("Tovin's List: a witness, a locket by the crater, Bel on Vesk Tor", () => {
    const { host, c } = start();
    const d = driver(host, c);
    d.ruinAumen();
    d.talk('tovin', 'list');
    expect(until(host, () => d.q('q_missing') === 10, 3) ? 10 : d.q('q_missing')).toBe(10);
    d.talk('nell', 'bel');
    expect(until(host, () => d.q('q_missing') === 20, 3) ? 20 : d.q('q_missing')).toBe(20);
    const locket = d.go('bel_locket');
    c.cmd({ t: 'take', id: d.lead(), item: locket });
    expect(until(host, () => d.q('q_missing') === 30, 20)).toBe(true);
    d.talk('bel');
    expect(d.sim.flags.bel_found).toBe(true);
    expect(until(host, () => d.q('q_missing') === 40, 3) ? 40 : d.q('q_missing')).toBe(40);
    d.talk('tovin', 'list');
    expect(until(host, () => d.q('q_missing') === 100, 3) ? 100 : d.q('q_missing')).toBe(100);
  });
});

describe('Far Lantern side quests (ROADMAP 3)', () => {
  it('The Lens Gear: cast it at a forge, Ithren fits it', () => {
    const { host, c } = start();
    const d = driver(host, c);
    d.talk('ithren', 'gear');
    expect(until(host, () => d.q('q_gear') === 10, 3) ? 10 : d.q('q_gear')).toBe(10);
    dev(c, { op: 'give', item: 'iron_ingot', qty: 1 });
    const forge = d.go('smithy_forge');
    c.cmd({ t: 'craft', station: forge, recipe: 'cast_lens_gear', actor: d.lead() });
    expect(until(host, () => d.q('q_gear') === 20, 20)).toBe(true);
    d.talk('ithren', 'gear');
    expect(until(host, () => d.q('q_gear') === 100, 3) ? 100 : d.q('q_gear')).toBe(100);
    expect(d.sim.flags.lens_fixed).toBe(true);
  });

  it('The Night Round: four lamps, only after dark', () => {
    const { host, c } = start();
    const d = driver(host, c);
    d.talk('ithren', 'round');
    expect(until(host, () => d.q('q_round') === 10, 3) ? 10 : d.q('q_round')).toBe(10);
    d.toHour('far_lantern', 13);
    d.use('lamp_post1', () => told(c, 'msg.lamp_daylight'));
    expect(d.sim.flags.lamp_1).toBeFalsy();
    d.toHour('far_lantern', 21);
    for (const n of [1, 2, 3, 4]) d.use(`lamp_post${n}`, () => !!d.sim.flags[`lamp_${n}`]);
    expect(until(host, () => d.q('q_round') === 20, 3) ? 20 : d.q('q_round')).toBe(20);
    d.talk('ithren', 'round');
    expect(until(host, () => d.q('q_round') === 100, 3) ? 100 : d.q('q_round')).toBe(100);
  });
});

describe('Vesk Tor side quests (ROADMAP 3)', () => {
  it("The Strike, the refugees' way: Orrin's side, Vane gives in, reputation moves", () => {
    const { host, c } = start();
    const d = driver(host, c);
    dev(c, { op: 'quest', id: 'q_deep_cut', stage: 100 });
    d.talk('orrin', 'strike', 'join');
    expect(d.sim.flags.strike_side).toBe('refugees');
    expect(until(host, () => d.q('q_strike') === 20, 3) ? 20 : d.q('q_strike')).toBe(20);
    d.talk('harrow_vane', 'strike');
    expect(d.sim.flags.strike_over).toBe('refugees');
    expect(until(host, () => d.q('q_strike') === 100, 5)).toBe(true);
    expect(d.sim.flags.rep_refugees).toBe(2);
    expect(d.sim.flags.rep_guild).toBe(0);
    expect(told(c, 'msg.rep_up')).toBe(true);
  });

  it('The Crawler Nest: five ice crawlers for Tesk', () => {
    const { host, c } = start();
    const d = driver(host, c);
    d.talk('tesk', 'nest');
    expect(until(host, () => d.q('q_nest') === 10, 3) ? 10 : d.q('q_nest')).toBe(10);
    d.killAll(['dc_crawler1', 'dc_crawler2', 'dc_crawler3', 'dc_crawler4', 'dc_crawler5']);
    expect(until(host, () => d.q('q_nest') === 20, 5)).toBe(true);
    d.talk('tesk', 'nest');
    expect(until(host, () => d.q('q_nest') === 100, 3) ? 100 : d.q('q_nest')).toBe(100);
  });
});
