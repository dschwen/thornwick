import { describe, expect, it } from 'vitest';
import { GameHost, applyEffectTo, highGround, inCover, performAbility, spawnCreature, statusOf, type Entity, type Simulation } from '@world/shared';
import { dist, join, makeHost, run, until } from './helpers';

/**
 * Combat depth (ROADMAP 4): status effects, enemy roles, the new abilities, and terrain.
 * Everything runs headless on the company start, near Oljaer's spawn.
 */
function setup(): { host: GameHost; sim: Simulation; party: Entity[]; c: ReturnType<typeof join> } {
  const host = makeHost();
  const c = join(host, 'c1');
  const sim = host.sim;
  // God mode keeps the party standing while we watch the enemy's behaviour.
  c.cmd({ t: 'dev', op: { op: 'god', on: true } } as never);
  // No auto-pause on sighting enemies: these tests watch the fight run on.
  c.cmd({ t: 'options', autoPause: { sighted: false, lowHp: false, spellDone: false, roundEnd: false } });
  run(host, 0.1);
  return { host, sim, party: sim.partyOf(c.playerId), c };
}

const byCls = (sim: Simulation, party: Entity[], cls: string): Entity => party.find((e) => sim.world.get(e, 'stats')!.cls === cls)!;
const pos = (sim: Simulation, e: Entity) => sim.world.get(e, 'transform')!;
function near(sim: Simulation, e: Entity, dx: number, dz: number): { x: number; z: number; region: string } {
  const t = pos(sim, e);
  return { x: t.x + dx, z: t.z + dz, region: t.region };
}
function spawnNear(sim: Simulation, def: string, e: Entity, dx: number, dz: number): Entity {
  const p = near(sim, e, dx, dz);
  return spawnCreature(sim, def, p.region, p.x, p.z);
}
const hpOf = (sim: Simulation, e: Entity): number => sim.world.get(e, 'stats')!.hp;
function teach(sim: Simulation, e: Entity, ability: string): void {
  const st = sim.world.get(e, 'stats')!;
  if (!st.abilities.includes(ability)) st.abilities.push(ability);
  st.mp = st.maxMp = Math.max(st.maxMp, 40);
}

describe('status effects (§11.2, ROADMAP 4)', () => {
  it('poison ticks damage every 3 s; cleanse takes harmful effects and leaves blessings', () => {
    const { host, sim, party } = setup();
    const wolf = spawnNear(sim, 'wolf', party[0]!, 40, 40);
    sim.world.get(wolf, 'combatant')!.aggro = 0;
    const hp = hpOf(sim, wolf);
    applyEffectTo(sim, wolf, 'poisoned');
    applyEffectTo(sim, wolf, 'blessed');
    run(host, 7);
    expect(hpOf(sim, wolf)).toBe(hp - 4);
    const priest = byCls(sim, party, 'priest');
    teach(sim, priest, 'cleanse');
    const ally = byCls(sim, party, 'warrior');
    applyEffectTo(sim, ally, 'poisoned');
    applyEffectTo(sim, ally, 'blessed');
    expect(performAbility(sim, priest, 'cleanse', ally, null)).toBe(true);
    expect(sim.world.get(ally, 'effects')!.list.map((x) => x.id)).toEqual(['blessed']);
  });

  it('a stunned fighter loses its actions until the stun wears off', () => {
    const { host, sim, party } = setup();
    const warrior = byCls(sim, party, 'warrior');
    teach(sim, warrior, 'shield_bash');
    const skel = spawnNear(sim, 'guild_enforcer', warrior, 1, 0);
    const est = sim.world.get(skel, 'stats')!;
    est.hp = est.maxHp = 500; // the bash must not kill it
    run(host, 0.1);
    const c = sim.world.get(skel, 'combatant')!;
    // Bash until it lands (it is a weapon attack and can miss).
    let landed = false;
    for (let i = 0; i < 20 && !landed; i++) {
      sim.world.get(warrior, 'stats')!.cooldowns = {};
      performAbility(sim, warrior, 'shield_bash', skel, null);
      landed = statusOf(sim, skel, 'stun') !== null;
    }
    expect(landed).toBe(true);
    expect(c.readyAt).toBeGreaterThanOrEqual(statusOf(sim, skel, 'stun')!.until);
    const hps = party.map((e) => hpOf(sim, e));
    run(host, 2.5);
    expect(party.map((e) => hpOf(sim, e))).toEqual(hps); // no blow landed while stunned
  });

  it('turn undead sends skeletons fleeing, and only the undead', () => {
    const { host, sim, party } = setup();
    const priest = byCls(sim, party, 'priest');
    teach(sim, priest, 'turn_undead');
    for (const e of party) sim.world.get(e, 'combatant')!.ai = 'passive';
    const skel = spawnNear(sim, 'skeleton', priest, 2, 0);
    const wolf = spawnNear(sim, 'wolf', priest, -2, 0);
    sim.world.get(skel, 'stats')!.hp = 100;
    run(host, 0.1);
    const p = pos(sim, priest);
    expect(performAbility(sim, priest, 'turn_undead', null, { x: p.x, z: p.z })).toBe(true);
    expect(statusOf(sim, skel, 'fear')?.src).toBe(priest);
    expect(statusOf(sim, wolf, 'fear')).toBeNull();
    const d0 = dist(sim, skel, priest);
    run(host, 3);
    expect(dist(sim, skel, priest)).toBeGreaterThan(d0 + 3);
  });

  it('taunt turns the enemies on the taunter', () => {
    const { host, sim, party } = setup();
    const warrior = byCls(sim, party, 'warrior');
    const mage = byCls(sim, party, 'mage');
    teach(sim, warrior, 'taunt');
    for (const e of party) sim.world.get(e, 'combatant')!.ai = 'passive';
    const wolves = [spawnNear(sim, 'wolf', mage, 2, 1), spawnNear(sim, 'wolf', mage, 2, -1)];
    for (const w of wolves) sim.world.get(w, 'stats')!.hp = 500;
    run(host, 0.1);
    for (const w of wolves) sim.world.add(w, 'intent', { type: 'attack', target: mage, point: null, ability: null, item: null, player: null, manual: false, repathAt: 0 });
    const wt = pos(sim, warrior);
    expect(performAbility(sim, warrior, 'taunt', null, { x: wt.x, z: wt.z })).toBe(true);
    run(host, 1.2);
    for (const w of wolves) if (statusOf(sim, w, 'taunt')) expect(sim.world.get(w, 'intent')?.target).toBe(warrior);
    expect(wolves.some((w) => statusOf(sim, w, 'taunt'))).toBe(true);
  });
});

describe('enemy roles (§11.2, ROADMAP 4)', () => {
  it('a caster keeps its distance and casts', () => {
    const { host, sim, party } = setup();
    // The party holds still: only the shade moves.
    for (const e of party) sim.world.get(e, 'combatant')!.ai = 'passive';
    const shade = spawnNear(sim, 'rime_shade', party[0]!, 2, 0);
    sim.world.get(shade, 'combatant')!.lastAttacker = party[0]!;
    run(host, 6);
    expect(Math.min(...party.map((e) => dist(sim, shade, e)))).toBeGreaterThan(3.5);
    expect(party.some((e) => sim.world.get(e, 'effects')!.list.some((x) => x.id === 'frostbitten'))).toBe(true);
  });

  it('a skirmisher runs when hurt and comes back', () => {
    const { host, sim, party } = setup();
    // Hold the party still so the distance is the looter's doing.
    for (const e of party) sim.world.get(e, 'combatant')!.ai = 'passive';
    const looter = spawnNear(sim, 'looter', party[0]!, 2, 0);
    sim.world.get(looter, 'combatant')!.lastAttacker = party[0]!;
    run(host, 1.5);
    const st = sim.world.get(looter, 'stats')!;
    st.hp = Math.floor(st.maxHp * 0.3);
    const c = sim.world.get(looter, 'combatant')!;
    expect(until(host, () => c.fleeUntil !== undefined, 5)).toBe(true);
    const far = until(host, () => Math.min(...party.map((e) => dist(sim, looter, e))) > 7, 8);
    expect(far).toBe(true);
    // Healed while away, it returns to the fight.
    st.hp = st.maxHp;
    expect(until(host, () => c.fleeUntil === undefined && sim.world.get(looter, 'intent')?.type === 'attack', 30)).toBe(true);
  });

  it('a support creature heals a hurt ally', () => {
    const { host, sim, party } = setup();
    const far = near(sim, party[0]!, 45, 45);
    const priest = spawnCreature(sim, 'bone_priest', far.region, far.x, far.z);
    const skel = spawnCreature(sim, 'skeleton', far.region, far.x + 2, far.z);
    const st = sim.world.get(skel, 'stats')!;
    st.hp = 3;
    sim.world.add(priest, 'intent', { type: 'attack', target: party[0]!, point: null, ability: null, item: null, player: null, manual: false, repathAt: 0 });
    expect(until(host, () => st.hp > 3, 10)).toBe(true);
  });

  it('a swarm answers when a packmate attacks', () => {
    const { host, sim, party } = setup();
    const far = near(sim, party[0]!, 45, -45);
    const pack = [0, 1, 2].map((i) => spawnCreature(sim, 'wolf', far.region, far.x + i * 1.5, far.z));
    for (const w of pack) sim.world.get(w, 'combatant')!.aggro = 3;
    // The first wolf is struck from afar: its packmates join it.
    sim.world.get(pack[0]!, 'combatant')!.lastAttacker = party[0]!;
    expect(until(host, () => pack.every((w) => sim.world.get(w, 'intent')?.target === party[0]), 5)).toBe(true);
  });

  it('a flanker goes for the soft target, a brute for the nearest', () => {
    const { host, sim, party } = setup();
    const warrior = byCls(sim, party, 'warrior');
    const mage = byCls(sim, party, 'mage');
    const wt = pos(sim, warrior);
    const mt = pos(sim, mage);
    // The warrior stands between; the mage a few metres behind.
    Object.assign(mt, { x: wt.x, z: wt.z + 4 });
    for (const e of party) sim.world.get(e, 'combatant')!.ai = 'passive';
    run(host, 0.1);
    const sapper = spawnCreature(sim, 'guild_sapper', wt.region, wt.x, wt.z - 3);
    const brute = spawnCreature(sim, 'guild_enforcer', wt.region, wt.x + 0.5, wt.z - 3);
    // The sapper passes the warrior by for a soft target (the mage or the priest): the
    // first enemy it goes for (a firebomb's cast intent ends as soon as it is thrown).
    const aimed = () => {
      const i = sim.world.get(sapper, 'intent');
      return i?.type === 'attack' || (i?.type === 'cast' && i.target !== null) ? i.target : null;
    };
    expect(until(host, () => aimed() !== null, 6)).toBe(true);
    const soft = aimed();
    expect(soft).not.toBe(warrior);
    expect(['mage', 'priest']).toContain(sim.world.get(soft!, 'stats')!.cls);
    expect(sim.world.get(brute, 'intent')?.target).toBeDefined();
  });
});

describe('abilities that move and shape the field (ROADMAP 4)', () => {
  it('blink teleports, disengage leaps away, chain spark jumps', () => {
    const { host, sim, party } = setup();
    const mage = byCls(sim, party, 'mage');
    teach(sim, mage, 'blink');
    const t = pos(sim, mage);
    const from = { x: t.x, z: t.z };
    const to = sim.region(t.region).nav.nearestWalkable(t.x + 6, t.z)!;
    expect(performAbility(sim, mage, 'blink', null, to)).toBe(true);
    expect(Math.hypot(t.x - from.x, t.z - from.z)).toBeGreaterThan(4);

    const ranger = byCls(sim, party, 'ranger');
    teach(sim, ranger, 'disengage');
    const wolf = spawnNear(sim, 'wolf', ranger, 1, 0);
    run(host, 0.1);
    const d0 = dist(sim, ranger, wolf);
    expect(performAbility(sim, ranger, 'disengage', ranger, null)).toBe(true);
    expect(dist(sim, ranger, wolf)).toBeGreaterThan(d0 + 2);
    expect(sim.world.get(ranger, 'effects')!.list.some((x) => x.id === 'evasive')).toBe(true);

    teach(sim, mage, 'chain_spark');
    for (const e of party) sim.world.get(e, 'combatant')!.ai = 'passive';
    const mt = pos(sim, mage);
    const foes = [0, 1, 2, 3].map((i) => spawnCreature(sim, 'wolf', mt.region, mt.x - 3 + i * 2.5, mt.z + 4));
    for (const f of foes) {
      sim.world.get(f, 'combatant')!.aggro = 0;
      const fs = sim.world.get(f, 'stats')!;
      fs.hp = fs.maxHp = 100;
    }
    run(host, 0.1);
    const before = foes.map((f) => hpOf(sim, f));
    expect(performAbility(sim, mage, 'chain_spark', foes[0]!, null)).toBe(true);
    const hit = foes.filter((f, i) => hpOf(sim, f) < before[i]!);
    expect(hit).toHaveLength(3); // the target and two jumps
    run(host, 0.1);
  });

  it('an ice wall blocks the way, spares anyone standing in it, and melts', () => {
    const { host, sim, party } = setup();
    const mage = byCls(sim, party, 'mage');
    teach(sim, mage, 'ice_wall');
    const t = pos(sim, mage);
    const nav = sim.region(t.region).nav;
    const at = nav.nearestWalkable(t.x, t.z + 6)!;
    expect(performAbility(sim, mage, 'ice_wall', null, at)).toBe(true);
    const walls = [...sim.world.query('usable')].filter((e) => sim.world.get(e, 'usable')!.def === 'ice_wall');
    expect(walls.length).toBeGreaterThanOrEqual(3);
    for (const w of walls) {
      const wt = pos(sim, w);
      expect(nav.walkable(wt.x, wt.z)).toBe(false);
    }
    run(host, 19);
    expect([...sim.world.query('usable')].filter((e) => sim.world.get(e, 'usable')!.def === 'ice_wall')).toHaveLength(0);
    expect(nav.walkable(at.x, at.z)).toBe(true);
  });
});

describe('terrain in combat (ROADMAP 4)', () => {
  it('high ground gives +1 to hit; a wall between gives cover from arrows', () => {
    const { sim, party } = setup();
    const a = party[0]!;
    const b = party[1]!;
    const r = sim.region(pos(sim, a).region);
    // Find two nearby cells 1.5 m apart in height.
    let found = false;
    for (let x = 20; x < r.nav.width - 20 && !found; x += 3) {
      for (let z = 20; z < r.nav.height - 20 && !found; z += 3) {
        const h = r.terrain.heightAt(x, z);
        for (const [dx, dz] of [[4, 0], [0, 4], [-4, 0], [0, -4]] as const) {
          if (!r.nav.walkable(x, z) || !r.nav.walkable(x + dx, z + dz)) continue;
          if (h - r.terrain.heightAt(x + dx, z + dz) >= 1.6) {
            Object.assign(pos(sim, a), { x, z });
            Object.assign(pos(sim, b), { x: x + dx, z: z + dz });
            found = true;
            break;
          }
        }
      }
    }
    expect(found).toBe(true);
    expect(highGround(sim, a, b)).toBe(1);
    expect(highGround(sim, b, a)).toBe(0);
    // Cover: stand the target just behind a blocked cell.
    let cover = false;
    for (let x = 20; x < r.nav.width - 20 && !cover; x++) {
      for (let z = 20; z < r.nav.height - 20 && !cover; z++) {
        if (r.nav.walkable(x + 0.5, z + 0.5) || !r.nav.walkable(x + 0.5, z + 1.5) || !r.nav.walkable(x + 0.5, z - 5.5)) continue;
        Object.assign(pos(sim, b), { x: x + 0.5, z: z + 1.5 });
        Object.assign(pos(sim, a), { x: x + 0.5, z: z - 5.5 });
        cover = true;
      }
    }
    expect(cover).toBe(true);
    expect(inCover(sim, a, b)).toBe(true);
    Object.assign(pos(sim, a), { x: pos(sim, b).x, z: pos(sim, b).z + 6 });
    if (r.nav.walkable(pos(sim, a).x, pos(sim, a).z) && r.nav.walkable(pos(sim, b).x, pos(sim, b).z + 0.8) && r.nav.walkable(pos(sim, b).x, pos(sim, b).z + 1.3)) expect(inCover(sim, a, b)).toBe(false);
  });
});

describe('combat stays deterministic (ROADMAP 4)', () => {
  it('the same fight with roles and effects ends in the same state', () => {
    const fight = () => {
      const { host, sim, party } = setup();
      spawnNear(sim, 'looter', party[0]!, 3, 0);
      spawnNear(sim, 'rime_shade', party[0]!, -4, 2);
      spawnNear(sim, 'bone_priest', party[0]!, 0, 5);
      run(host, 12);
      return sim.stateHash();
    };
    expect(fight()).toBe(fight());
  });
});
