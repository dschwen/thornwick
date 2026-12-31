import { describe, expect, it } from 'vitest';
import { awardXp, countItems, GameHost, importParty, MAX_PARTY, PROTOCOL_VERSION, recruit, serializeSave, type ServerMsg } from '@world/shared';
import { createContent } from '../src/index';
import { authored, join, makeHost, run, until } from './helpers';

describe('party growth and orders (DESIGN.md §11)', () => {
  it('grants class talents at their levels: stats, skills and hit points', () => {
    const host = makeHost();
    const c = join(host, 'c1');
    const sim = host.sim;
    const warrior = sim.partyOf(c.playerId).find((e) => sim.world.get(e, 'stats')!.cls === 'warrior')!;
    const st = sim.world.get(warrior, 'stats')!;
    const hp1 = st.maxHp;
    awardXp(sim, c.playerId, 100 * 4 * 3 * 4); // everyone to level 4
    expect(st.level).toBeGreaterThanOrEqual(4);
    expect(st.talents).toEqual(['shield_wall', 'veteran']);
    expect(st.maxHp).toBeGreaterThan(hp1 + 8);
    const ranger = sim.partyOf(c.playerId).find((e) => sim.world.get(e, 'stats')!.cls === 'ranger')!;
    expect(sim.world.get(ranger, 'stats')!.skills.lockpicking).toBe(3);
  });

  it('walks queued waypoints in order, and a fresh order clears the queue', () => {
    const host = makeHost();
    const c = join(host, 'c1');
    const sim = host.sim;
    const [a] = sim.partyOf(c.playerId);
    const p0 = sim.posOf(a!)!;
    c.cmd({ t: 'move', ids: [a!], x: p0.x + 6, z: p0.z });
    c.cmd({ t: 'move', ids: [a!], x: p0.x + 6, z: p0.z + 6, queue: true });
    c.cmd({ t: 'move', ids: [a!], x: p0.x, z: p0.z + 6, queue: true });
    run(host, 0.2);
    expect(sim.world.get(a!, 'mover')!.queue).toHaveLength(2);
    expect(until(host, () => {
      const p = sim.posOf(a!)!;
      return Math.hypot(p.x - p0.x, p.z - (p0.z + 6)) < 1 && !sim.world.get(a!, 'mover')!.queue;
    }, 30)).toBe(true);
    c.cmd({ t: 'move', ids: [a!], x: p0.x + 6, z: p0.z });
    c.cmd({ t: 'move', ids: [a!], x: p0.x, z: p0.z, queue: true });
    run(host, 0.2);
    c.cmd({ t: 'move', ids: [a!], x: p0.x + 3, z: p0.z + 3 });
    run(host, 0.2);
    expect(sim.world.get(a!, 'mover')!.queue).toBeUndefined();
  });
});

describe('economy and persistence (DESIGN.md §11.7, §17)', () => {
  it('restocks shops each day up to their listed stock', () => {
    const host = makeHost();
    const c = join(host, 'c1');
    const sim = host.sim;
    const party = sim.partyOf(c.playerId);
    const rook = authored(sim, 'npc_rook');
    const p = sim.posOf(rook)!;
    c.cmd({ t: 'dev', op: { op: 'teleport', region: p.region, x: p.x + 1, z: p.z + 1 } } as never);
    c.cmd({ t: 'dev', op: { op: 'give', item: 'gold', qty: 500 } } as never);
    // The tavern opens in the evening.
    for (let i = 0; i < 48 && sim.world.get(rook, 'actor')!.activity !== 'work'; i++) c.cmd({ t: 'dev', op: { op: 'advanceTime', minutes: 30 } } as never), run(host, 0.6);
    run(host, 0.5);
    c.cmd({ t: 'buy', shop: 'rook_tavern', item: 'rope', qty: 1, actor: party[0]! });
    run(host, 0.5);
    const stock = sim.shopStock.rook_tavern!;
    const left = stock.rope!;
    expect(countItems(sim, party, 'rope')).toBeGreaterThan(0);
    sim.minutes += 24 * 60;
    c.cmd({ t: 'buy', shop: 'rook_tavern', item: 'rope', qty: 1, actor: party[0]! });
    run(host, 0.5);
    expect(sim.shopStock.rook_tavern!.rope).toBe(left); // restocked by one, then sold one
  });

  it('maps renamed content ids when loading an older save', () => {
    const host = makeHost();
    const c = join(host, 'c1');
    run(host, 0.3);
    const save = JSON.parse(JSON.stringify(serializeSave(host.sim))) as { entities: { c: { transform?: { region: string } } }[] };
    for (const e of save.entities) if (e.c.transform?.region === 'oljaer') e.c.transform.region = 'valley';
    const again = makeHost({ save: save as unknown as Record<string, unknown> });
    // valley → oljaer comes from data/aliases.yaml: everything stays exactly where it was.
    const before = host.sim.posOf(host.sim.partyOf(c.playerId)[0]!)!;
    const after = again.sim.posOf(again.sim.partyOf(c.playerId)[0]!)!;
    expect(after).toEqual(before);
  });

  it('carries a party, with its gear, into another world as a character file', () => {
    const host = makeHost();
    const c = join(host, 'c1');
    const sim = host.sim;
    const party = sim.partyOf(c.playerId);
    sim.world.get(party[0]!, 'actor')!.name = 'Wanderer';
    awardXp(sim, c.playerId, 1200);
    const gold = countItems(sim, party, 'gold');
    const msgs: ServerMsg[] = [];
    c.cmd({ t: 'exportParty' });
    run(host, 0.2);
    const file = JSON.parse((c.msgs.find((m) => m.t === 'partyFile') as Extract<ServerMsg, { t: 'partyFile' }>).data);
    expect(sim.partyOf(c.playerId)).toHaveLength(4); // exporting changes nothing
    expect(importParty(sim, 'nobody', { kind: 'nope' })).toBe(false);

    const { db, scripts } = createContent();
    const other = new GameHost({ seed: 5, db, scripts, party: file, auth: () => ({ playerId: 'p2', token: 'p2' }) });
    other.stop();
    other.connect('x', { send: (m) => msgs.push(m) });
    other.receive('x', { t: 'hello', protocol: PROTOCOL_VERSION, name: 'Second' });
    expect(msgs.some((m) => m.t === 'welcome')).toBe(true);
    const p2 = other.sim.partyOf('p2');
    expect(p2).toHaveLength(4);
    expect(other.sim.world.get(p2[0]!, 'actor')!.name).toBe('Wanderer');
    expect(other.sim.world.get(p2[0]!, 'stats')!.level).toBe(sim.world.get(party[0]!, 'stats')!.level);
    expect(countItems(other.sim, p2, 'gold')).toBe(gold);
    expect(other.sim.posOf(p2[0]!)!.region).toBe(other.sim.startRegion);
  });
});

describe('recruitment (DESIGN.md §11.1)', () => {
  it('hires Brisk through dialogue, levels her to the party, and caps the party at six', () => {
    const host = makeHost();
    const c = join(host, 'c1');
    const sim = host.sim;
    awardXp(sim, c.playerId, 4 * 600); // party to level 3
    const brisk = authored(sim, 'brisk');
    const p = sim.posOf(brisk)!;
    c.cmd({ t: 'dev', op: { op: 'teleport', region: p.region, x: p.x + 1.5, z: p.z + 1.5 } } as never);
    c.cmd({ t: 'dev', op: { op: 'give', item: 'gold', qty: 400 } } as never);
    run(host, 0.2);
    const gold = countItems(sim, sim.partyOf(c.playerId), 'gold');
    const lead = sim.leaderOf(c.playerId)!;
    c.cmd({ t: 'talk', id: lead, target: brisk });
    expect(until(host, () => !!sim.player(c.playerId)!.dialogue, 20)).toBe(true);
    c.cmd({ t: 'say', keyword: 'hire' });
    run(host, 0.3);
    const party = sim.partyOf(c.playerId);
    expect(party).toHaveLength(5);
    expect(party).toContain(brisk);
    const st = sim.world.get(brisk, 'stats')!;
    expect(st.cls).toBe('ranger');
    expect(st.level).toBe(sim.world.get(lead, 'stats')!.level);
    expect(sim.world.get(brisk, 'actor')!.name).toBe('Brisk');
    expect(sim.world.has(brisk, 'schedule')).toBe(false);
    expect(countItems(sim, party, 'gold')).toBe(gold - 150);
    // She survives a save round trip as a party member.
    const again = makeHost({ save: JSON.parse(JSON.stringify(serializeSave(sim))) });
    expect(again.sim.partyOf(c.playerId)).toHaveLength(5);
    // Sixth joins; a seventh is refused.
    const tam = authored(sim, 'npc_tam');
    expect(recruit(sim, c.playerId, tam, 'warrior')).toBe('joined');
    const extra = sim.partyOf(c.playerId).length;
    expect(extra).toBe(MAX_PARTY);
    const edda = authored(sim, 'npc_edda');
    expect(recruit(sim, c.playerId, edda, 'priest')).toBe('full');
  });
});
