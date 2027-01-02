import { it } from 'vitest';
import { performAbility, spawnCreature, statusOf } from '@world/shared';
import { dist, join, makeHost, run } from './helpers';
it('dbg', () => {
  const host = makeHost();
  const c = join(host, 'c1');
  c.cmd({ t: 'dev', op: { op: 'god', on: true } } as never);
  c.cmd({ t: 'options', autoPause: { sighted: false, lowHp: false, spellDone: false, roundEnd: false } });
  run(host, 0.1);
  const sim = host.sim;
  const party = sim.partyOf(c.playerId);
  const by = (k: string) => party.find((e) => sim.world.get(e, 'stats')!.cls === k)!;
  const warrior = by('warrior'), mage = by('mage');
  const st = sim.world.get(warrior, 'stats')!; st.abilities.push('taunt');
  const mt = sim.world.get(mage, 'transform')!;
  const w1 = spawnCreature(sim, 'wolf', mt.region, mt.x + 2, mt.z + 1);
  run(host, 0.1);
  sim.world.add(w1, 'intent', { type: 'attack', target: mage, point: null, ability: null, item: null, player: null, manual: false, repathAt: 0 });
  const wt = sim.world.get(warrior, 'transform')!;
  console.log('d', dist(sim, w1, warrior), performAbility(sim, warrior, 'taunt', null, { x: wt.x, z: wt.z }), statusOf(sim, w1, 'taunt'));
  for (let i = 0; i < 6; i++) { run(host, 0.2); console.log(i, JSON.stringify(sim.world.get(w1, 'intent')), sim.world.get(w1,'actor')!.dead, warrior, mage); }
});
