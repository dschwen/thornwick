import { describe, expect, it } from 'vitest';
import { buildRegion, ContentDB, eccentricAnomaly, countItems, goldOf, MIN_PER_DAY, serializeSave, type GameHost, type ServerMsg, type V3 } from '@world/shared';
import { buildBundle } from '../src/build';
import { authored, join, makeHost, run, until, type TestClient } from './helpers';

const bundle = buildBundle();
const db = new ContentDB(bundle);
const cosmos = db.cosmos;
const dist = (a: V3, b: V3): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

describe('cosmos (DESIGN.md §8.7)', () => {
  it('lets a drained shard’s orbit slip: a growing, bounded wander with the period kept', () => {
    expect(cosmos.decayOf('oljaer', 0)).toBeGreaterThan(0.1);
    expect(cosmos.decayOf('oljaer', 30 * MIN_PER_DAY)).toBeGreaterThan(cosmos.decayOf('oljaer', 10 * MIN_PER_DAY));
    expect(cosmos.decayOf('oljaer', 400 * MIN_PER_DAY)).toBeLessThanOrEqual(1);
    expect(cosmos.decayOf('thistlemoor', 30 * MIN_PER_DAY)).toBe(0);
    // Aumen and Oljaer stray from their loop of the first days, but stay within a ferry's reach.
    const year = 24 * MIN_PER_DAY;
    const gap = (t: number): number => dist(cosmos.position('oljaer', t), cosmos.position('aumen', t));
    const late = gap(10 * year + 0.3 * year);
    expect(Math.abs(late - gap(0.3 * year))).toBeGreaterThan(20);
    for (let k = 0; k < 200; k++) {
      const d = gap(k * 0.1 * year + 5 * year);
      expect(d).toBeGreaterThan(700);
      expect(d).toBeLessThan(2800);
    }
  });

  it('solves Kepler’s equation', () => {
    for (const e of [0, 0.02, 0.3]) for (const M of [0.1, 1, 2.5, 5]) {
      const E = eccentricAnomaly(M, e);
      expect(E - e * Math.sin(E)).toBeCloseTo(M, 10);
    }
  });

  it('moves every shard on a closed Kepler orbit with Kepler’s third law', () => {
    // Shards whose crystal is drained are left out: their orbits slip on purpose (tested below).
    for (const id of [...cosmos.shards.keys()].filter((s) => !cosmos.scripted(s))) {
      const T = cosmos.period(id);
      const a = cosmos.shards.get(id)!.orbit.a;
      expect(T * T / (a * a * a)).toBeCloseTo((4 * Math.PI * Math.PI) / cosmos.mu, 6);
      const p0 = cosmos.position(id, 1000);
      expect(dist(p0, cosmos.position(id, 1000 + T))).toBeLessThan(1e-6 * a);
      // Distance from the sun stays within a(1 ± e); angular momentum is conserved.
      const e = cosmos.shards.get(id)!.orbit.e;
      let h0 = 0;
      for (let k = 0; k < 24; k++) {
        const t = (T * k) / 24;
        const r = cosmos.position(id, t);
        const len = Math.hypot(...r);
        expect(len).toBeGreaterThan(a * (1 - e) - 1e-6);
        expect(len).toBeLessThan(a * (1 + e) + 1e-6);
        const r2 = cosmos.position(id, t + 0.01);
        const v: V3 = [(r2[0] - r[0]) / 0.01, (r2[1] - r[1]) / 0.01, (r2[2] - r[2]) / 0.01];
        const h = Math.hypot(r[1] * v[2] - r[2] * v[1], r[2] * v[0] - r[0] * v[2], r[0] * v[1] - r[1] * v[0]);
        if (k === 0) h0 = h;
        else expect(Math.abs(h - h0) / h0).toBeLessThan(1e-3);
      }
    }
  });

  it('gives Oljaer a 24 h day from tumbling towards and away from the sun', () => {
    const start = cosmos.localTime('oljaer', 480);
    expect(Math.floor(start.hour)).toBe(8);
    expect(start.day).toBe(1);
    let prev = cosmos.localTime('oljaer', 0).hour;
    for (let t = 10; t < 3 * MIN_PER_DAY; t += 10) {
      const lt = cosmos.localTime('oljaer', t);
      const step = (lt.hour - prev + 24) % 24;
      expect(step).toBeGreaterThan(0);
      expect(step).toBeLessThan(0.2);
      prev = lt.hour;
      // The sun is up in the day and beneath the shard at night.
      if (lt.hour > 7 && lt.hour < 17) expect(lt.elevation).toBeGreaterThan(0);
      if (lt.hour > 19 || lt.hour < 5) expect(lt.elevation).toBeLessThan(0);
    }
    // Noon is when the sun is highest.
    const noon = cosmos.localTime('oljaer', 12 * 60).elevation;
    for (const h of [9, 11, 13, 15]) expect(cosmos.localTime('oljaer', h * 60).elevation).toBeLessThan(noon + 0.01);
    // Days count up with the clock.
    expect(cosmos.localTime('oljaer', 2.5 * MIN_PER_DAY).day).toBe(3);
  });

  it('keeps each shard on its own solar day', () => {
    const day = (id: string): number => {
      // Time between two successive local noons (highest sun).
      const noons: number[] = [];
      let last = cosmos.localTime(id, 0).hour;
      for (let t = 1; t < 4 * MIN_PER_DAY && noons.length < 2; t += 1) {
        const h = cosmos.localTime(id, t).hour;
        if (last < 12 && h >= 12) noons.push(t);
        last = h;
      }
      return (noons[1]! - noons[0]!) / 60;
    };
    expect(day('oljaer')).toBeCloseTo(24, 0);
    expect(day('aumen')).toBeCloseTo(21, 0);
  });

  it('never lets two shards touch within a year (the rubble of the last collision aside)', () => {
    const ids = [...cosmos.shards.keys()];
    const debris = (id: string): boolean => cosmos.shards.get(id)!.kind === 'debris';
    const radius = (id: string): number => bundle.proxies[id]!.radius * 1.15;
    let worst = Infinity;
    for (let t = 0; t < 365 * MIN_PER_DAY; t += 120) {
      const pos = ids.map((id) => cosmos.position(id, t));
      for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) if (!(debris(ids[i]!) && debris(ids[j]!))) worst = Math.min(worst, dist(pos[i]!, pos[j]!) - radius(ids[i]!) - radius(ids[j]!));
    }
    expect(worst).toBeGreaterThan(40);
  });

  it('shows Aumen across the sky from Oljaer, and agrees about it from both sides', () => {
    for (let t = 0; t < 30 * MIN_PER_DAY; t += 300) {
      const a = cosmos.sky('oljaer', t).find((s) => s.id === 'aumen')!;
      expect(a.dist).toBeGreaterThan(900);
      expect(a.dist).toBeLessThan(2500);
      // Aumen's centre seen from Oljaer, carried back into Aumen's frame, is the origin.
      const back = cosmos.transfer('oljaer', 'aumen', t, a.pos);
      expect(Math.hypot(...back)).toBeLessThan(1e-6);
      const o = cosmos.sky('aumen', t).find((s) => s.id === 'oljaer')!;
      expect(o.dist).toBeCloseTo(a.dist, 6);
    }
  });
});

describe('shard regions', () => {
  it('keeps every walkable cell and placement on the island', () => {
    for (const id of ['oljaer', 'aumen']) {
      const def = db.regions.get(id)!;
      const w = buildRegion(def, 1337);
      expect(w.terrain.island).toBeTruthy();
      for (let z = 0; z < w.nav.height; z++) {
        for (let x = 0; x < w.nav.width; x++) if (w.nav.walkable(x + 0.5, z + 0.5)) expect(w.terrain.onShard(x + 0.5, z + 0.5)).toBe(true);
      }
      for (const p of def.placements) expect(w.terrain.edgeDistance(p.x, p.z), `${id}/${p.id}`).toBeGreaterThan(2);
      // Shards ignore the per-world seed so their baked proxies match.
      expect(buildRegion(def, 7).hash).toBe(w.hash);
    }
  });

  it('bakes a proxy for every shard that matches the real island', () => {
    for (const s of bundle.cosmos.shards) expect(bundle.proxies[s.id], s.id).toBeTruthy();
    const w = buildRegion(db.regions.get('aumen')!, 0);
    const p = bundle.proxies.aumen!;
    expect(p.houses.length).toBe(w.buildings.length);
    expect(p.radius).toBeGreaterThan(180);
    expect(p.radius).toBeLessThan(200);
  });
});

describe('skyship ferries', () => {
  const dev = (c: TestClient, op: Record<string, unknown>): void => c.cmd({ t: 'dev', op } as never);
  const say = (host: GameHost, c: TestClient, keyword: string): void => {
    c.cmd({ t: 'say', keyword });
    run(host, 0.1);
  };

  it('sails the party to Aumen for the fare, and not without it', () => {
    const host = makeHost();
    const c = join(host, 'c1');
    const sim = host.sim;
    const captain = authored(sim, 'maelis');
    const p = sim.posOf(captain)!;
    expect(p.region).toBe('oljaer');
    dev(c, { op: 'teleport', region: 'oljaer', x: p.x + 1.5, z: p.z + 1.5 });
    run(host, 0.2);
    const party = sim.partyOf(c.playerId);
    const talk = (): void => {
      c.cmd({ t: 'talk', id: party[0]!, target: captain });
      expect(until(host, () => !!sim.player(c.playerId)!.dialogue, 20)).toBe(true);
      run(host, 0.1);
    };
    // Too poor: the captain refuses and nobody moves.
    talk();
    expect(sim.quests.get('q_passage')?.stage ?? 0).toBeGreaterThanOrEqual(10);
    say(host, c, 'passage');
    expect(sim.quests.get('q_passage')!.stage).toBe(20);
    const gold0 = goldOf(sim, party);
    expect(gold0).toBeLessThan(150);
    say(host, c, 'sail');
    expect(sim.posOf(party[0]!)!.region).toBe('oljaer');
    say(host, c, 'bye');
    run(host, 0.5);
    // With the fare: everyone aboard lands at Aumen's docks 9 hours later.
    dev(c, { op: 'give', item: 'gold', qty: 200 });
    run(host, 0.2);
    const before = sim.minutes;
    const voyages: ServerMsg[] = [];
    const n = c.msgs.length;
    talk();
    say(host, c, 'sail');
    run(host, 0.2);
    for (const m of c.msgs.slice(n)) if (m.t === 'snap' && m.ev.some((e) => e.k === 'voyage')) voyages.push(m);
    expect(voyages.length).toBe(1);
    for (const e of party) expect(sim.posOf(e)!.region).toBe('aumen');
    expect(sim.minutes - before).toBeGreaterThanOrEqual(9 * 60);
    expect(goldOf(sim, party)).toBe(gold0 + 200 - 150);
    expect(sim.quests.get('q_passage')!.stage).toBe(100);
    // Aumen keeps its own clock: its people follow Aumen's hours.
    expect(sim.hourIn('aumen')).toBe(Math.floor(cosmos.localTime('aumen', sim.minutes).hour));
    expect(sim.hourIn('aumen')).not.toBe(sim.hourIn('oljaer'));
  });

  it('follows the thief of light from Oljaer’s crystal to Aumen’s ledger', () => {
    const host = makeHost();
    const c = join(host, 'c1');
    const sim = host.sim;
    const party = sim.partyOf(c.playerId);
    const quest = (): number => sim.quests.get('q_shadow')?.stage ?? 0;
    const go = (id: string): number => {
      const e = authored(sim, id);
      const p = sim.posOf(e)!;
      dev(c, { op: 'teleport', region: p.region, x: p.x + 1.4, z: p.z + 1.4 });
      run(host, 0.2);
      return e;
    };
    const talk = (id: string, ...words: string[]): void => {
      const npc = go(id);
      c.cmd({ t: 'talk', id: party[0]!, target: npc });
      expect(until(host, () => !!sim.player(c.playerId)!.dialogue, 20), id).toBe(true);
      run(host, 0.1);
      for (const w of words) say(host, c, w);
      say(host, c, 'bye');
      run(host, 0.3);
    };
    const examine = (id: string): void => {
      const e = go(id);
      c.cmd({ t: 'use', id: party[0]!, target: e });
      expect(until(host, () => sim.flags[`crystal_${id.split('_')[0]}_seen`] === true, 30), id).toBe(true);
    };
    // Oljaer: the drained heart-stone in the barrow, then the witnesses.
    examine('oljaer_crystal');
    expect(quest()).toBe(20);
    talk('npc_tam', 'stranger');
    expect(sim.flags.w_tam).toBe(true);
    talk('maelis', 'stranger');
    run(host, 1);
    expect(quest()).toBe(30);
    // Aumen: the dark monument, the guard, and Odric's ledger.
    dev(c, { op: 'give', item: 'gold', qty: 200 });
    talk('maelis', 'sail');
    expect(sim.posOf(party[0]!)!.region).toBe('aumen');
    examine('aumen_crystal');
    run(host, 1);
    expect(quest()).toBe(40);
    talk('monument_guard', 'monument', 'stranger');
    talk('odric', 'stranger');
    run(host, 1);
    expect(quest()).toBe(50);
    expect(sim.player(c.playerId)!.keywords.has('far_lantern')).toBe(true);
  });

  it('ends the hunt at Far Lantern: the reveal, a cure without light, and the orbits settle', () => {
    const host = makeHost();
    const c = join(host, 'c1');
    const sim = host.sim;
    const party = sim.partyOf(c.playerId);
    const stage = (q: string): number => sim.quests.get(q)?.stage ?? 0;
    const go = (id: string): number => {
      const e = authored(sim, id);
      const p = sim.posOf(e)!;
      dev(c, { op: 'teleport', region: p.region, x: p.x + 1.4, z: p.z + 1.4 });
      run(host, 0.2);
      return e;
    };
    const talk = (id: string, ...words: string[]): void => {
      const npc = go(id);
      c.cmd({ t: 'talk', id: party[0]!, target: npc });
      expect(until(host, () => !!sim.player(c.playerId)!.dialogue, 20), id).toBe(true);
      run(host, 0.1);
      for (const w of words) say(host, c, w);
      say(host, c, 'bye');
      run(host, 0.3);
    };
    const use = (id: string, done: () => boolean): void => {
      const e = go(id);
      c.cmd({ t: 'use', id: party[0]!, target: e });
      expect(until(host, done, 30), id).toBe(true);
    };
    // Picking up the trail where Aumen left it, with the barrow already cleared.
    dev(c, { op: 'quest', id: 'q_shadow', stage: 50 });
    dev(c, { op: 'quest', id: 'q_barrow', stage: 40 });
    dev(c, { op: 'give', item: 'gold', qty: 1000 });
    run(host, 0.2);
    talk('hesk', 'sail');
    expect(sim.posOf(party[0]!)!.region).toBe('far_lantern');
    use('far_lantern_crystal', () => sim.flags.crystal_far_lantern_seen === true);
    run(host, 1);
    expect(stage('q_shadow')).toBe(60);
    talk('ithren', 'stranger');
    run(host, 1);
    expect(stage('q_shadow')).toBe(70);
    talk('sefa');
    expect(stage('q_shadow')).toBe(80);
    talk('ithren', 'cure');
    expect(stage('q_cure')).toBe(10);
    // The three ingredients: the Warden's ash, Saffa's last root, starglass dew at night.
    dev(c, { op: 'kill', id: authored(sim, 'warden') });
    use('warden_urn', () => sim.flags.warden_ash_taken === true);
    talk('saffa', 'heartsease');
    expect(sim.flags.heartsease_sold).toBe(true);
    for (let k = 0; k < 30 && !(sim.hourIn('far_lantern') >= 22 || sim.hourIn('far_lantern') < 4); k++) dev(c, { op: 'advanceTime', minutes: 60 }), run(host, 0.05);
    use('lantern_tower', () => hasItem('starglass_dew'));
    const before = sim.cosmos.decayOf('far_lantern', sim.minutes);
    talk('sefa', 'cure');
    expect(sim.flags.cure_brewed).toBe(true);
    expect(stage('q_cure')).toBe(100);
    expect(stage('q_shadow')).toBe(100);
    // Every drained crystal has its light back.
    for (const shard of ['oljaer', 'aumen', 'far_lantern']) expect(sim.flags[`crystal_${shard}_restored`], shard).toBeDefined();
    // The orbits settle back once the light is home.
    expect(before).toBeGreaterThan(0.3);
    expect(sim.cosmos.decayOf('far_lantern', sim.minutes + 15 * MIN_PER_DAY)).toBeLessThan(before * 0.01);
    expect(sim.cosmos.decayOf('oljaer', sim.minutes + 15 * MIN_PER_DAY)).toBeLessThan(0.01);
    function hasItem(def: string): boolean {
      return countItems(sim, party, def) > 0;
    }
  });

  it('the story’s own rules (DESIGN.md §12.4): every witness tells one thing, the cure waits on night and the Warden', () => {
    const host = makeHost();
    const c = join(host, 'c1');
    const sim = host.sim;
    const party = sim.partyOf(c.playerId);
    const me = () => sim.player(c.playerId)!;
    const go = (id: string): number => {
      const e = authored(sim, id);
      const p = sim.posOf(e)!;
      dev(c, { op: 'teleport', region: p.region, x: p.x + 1.4, z: p.z + 1.4 });
      run(host, 0.2);
      return e;
    };
    const talk = (id: string, word: string): string => {
      const npc = go(id);
      c.cmd({ t: 'talk', id: party[0]!, target: npc });
      expect(until(host, () => !!me().dialogue, 20), id).toBe(true);
      run(host, 0.1);
      say(host, c, word);
      const text = (c.last('dialogue') as Extract<ServerMsg, { t: 'dialogue' }> | undefined)?.lines.join(' ') ?? '';
      say(host, c, 'bye');
      run(host, 0.3);
      return text;
    };
    const use = (id: string): void => {
      c.cmd({ t: 'use', id: party[0]!, target: go(id) });
      run(host, 3);
    };
    // Before the crystal, nobody has seen a stranger; the drained crystal teaches the word.
    expect(me().keywords.has('stranger')).toBe(false);
    use('oljaer_crystal');
    expect(sim.flags.crystal_oljaer_seen).toBe(true);
    expect(me().keywords.has('stranger')).toBe(true);
    // Rook adds one thing: Aumen silver, the cough.
    expect(talk('npc_rook', 'stranger')).toMatch(/Aumen silver/);
    expect(sim.flags.w_rook).toBe(true);
    // In Aumen, Saffa tells of the remedies, once the monument has been seen.
    dev(c, { op: 'quest', id: 'q_shadow', stage: 40 });
    dev(c, { op: 'flag', name: 'crystal_aumen_seen', value: true });
    expect(talk('saffa', 'stranger')).toMatch(/wasting/);
    expect(sim.flags.w_saffa).toBe(true);
    // Hesk flew her out, holding her bag like a baby.
    expect(talk('hesk', 'stranger')).toMatch(/baby/);

    // The cure's ingredients keep their conditions.
    dev(c, { op: 'quest', id: 'q_shadow', stage: 80 });
    dev(c, { op: 'quest', id: 'q_cure', stage: 10 });
    use('warden_urn');
    expect(sim.flags.warden_ash_taken).toBeUndefined(); // the Warden still walks
    const hour = () => sim.hourIn('far_lantern');
    for (let k = 0; k < 30 && !(hour() >= 10 && hour() < 22); k++) dev(c, { op: 'advanceTime', minutes: 60 }), run(host, 0.05);
    use('lantern_tower');
    expect(countItems(sim, party, 'starglass_dew')).toBe(0); // no dew by day
    for (let k = 0; k < 30 && !(hour() >= 22 || hour() < 4); k++) dev(c, { op: 'advanceTime', minutes: 60 }), run(host, 0.05);
    use('lantern_tower');
    expect(countItems(sim, party, 'starglass_dew')).toBe(1);
  });

  it('loads a save from before a region was renamed, putting everyone back somewhere real', () => {
    const host = makeHost();
    const c = join(host, 'c1');
    run(host, 0.5);
    const save = serializeSave(host.sim) as unknown as { entities: { c: { transform?: { region: string } } }[] };
    for (const e of save.entities) if (e.c.transform?.region === 'oljaer') e.c.transform.region = 'valley';
    const again = makeHost({ save: save as unknown as Record<string, unknown> });
    const tam = again.sim.posOf(authored(again.sim, 'npc_tam'))!;
    expect(tam.region).toBe('oljaer');
    for (const e of again.sim.partyOf(c.playerId)) expect(again.sim.posOf(e)!.region).toBe('oljaer');
  });
});

describe('rivers (DESIGN.md §8.3)', () => {
  const db = new ContentDB(buildBundle());
  const w = buildRegion(db.regions.get('oljaer')!, 0);

  it('carves a brook from the pond that only falls downstream and pours off the rim', () => {
    const [r] = w.rivers ?? [];
    expect(r).toBeTruthy();
    const s = r!.samples;
    expect(s.length).toBeGreaterThan(40);
    // Starts at the pond's surface and never rises.
    expect(s[0]![2]).toBeCloseTo(w.ponds[0]!.level, 5);
    for (let i = 1; i < s.length; i++) expect(s[i]![2]).toBeLessThan(s[i - 1]![2]);
    // The mouth is past the rim; the water sits under the banks along the way.
    const [mx, mz] = s[s.length - 1]!;
    expect(w.terrain.onShard(mx, mz)).toBe(false);
    for (const [x, z, level] of s.filter((_, i) => i % 5 === 0 && w.terrain.onShard(_[0], _[1], 3))) {
      expect(w.terrain.heightAt(x, z)).toBeLessThan(level);
      expect(w.nav.walkable(x, z)).toBe(false);
    }
  });

  it('leaves both banks reachable on foot (the brook never cuts the shard in two)', () => {
    const [r] = w.rivers!;
    const mid = r!.samples[Math.floor(r!.samples.length / 2)]!;
    const [ax, az] = r!.samples[Math.floor(r!.samples.length / 2) - 2]!;
    const nx = -(mid[1] - az);
    const nz = mid[0] - ax;
    const l = Math.hypot(nx, nz);
    const a = w.nav.nearestWalkable(mid[0] + (nx / l) * 6, mid[1] + (nz / l) * 6)!;
    const b = w.nav.nearestWalkable(mid[0] - (nx / l) * 6, mid[1] - (nz / l) * 6)!;
    expect(w.nav.findPath(a, b, 400000)).not.toBeNull();
  });
});
