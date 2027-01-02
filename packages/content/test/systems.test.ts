import { describe, expect, it } from 'vitest';
import { awardXp, xpForLevel, carryLimit, conditionOf, defenseOf, moveItem, performAttack, salePrice, spawnCreature, weaponOf, wearItem, WORN, containerLoad, effectiveSpeed, encumbrance, OVERLOAD, felledFlag, isTree, countItems, reachDistance, spawnItem, GameHost, importParty, MAX_PARTY, PROTOCOL_VERSION, recruit, serializeSave, type ServerMsg } from '@world/shared';
import { createContent } from '../src/index';
import { authored, join, makeHost, run, until } from './helpers';

describe('party growth and orders (DESIGN.md §11)', () => {
  it('offers talent choices at their levels; the player picks one, and skill points are spent (ROADMAP 5)', () => {
    const host = makeHost();
    const c = join(host, 'c1');
    const sim = host.sim;
    const warrior = sim.partyOf(c.playerId).find((e) => sim.world.get(e, 'stats')!.cls === 'warrior')!;
    const st = sim.world.get(warrior, 'stats')!;
    const hp1 = st.maxHp;
    awardXp(sim, c.playerId, xpForLevel(4) * 4); // everyone to level 4
    expect(st.level).toBe(4);
    // Nothing is granted by itself: two choices wait (levels 2 and 4), and three skill points.
    expect(st.talents ?? []).toEqual([]);
    expect(st.picks).toEqual([2, 4]);
    expect(st.points).toBe(3);
    // The earliest choice comes first: a level-4 talent is refused while level 2 is open.
    c.cmd({ t: 'learnTalent', id: warrior, talent: 'veteran' });
    run(host, 0.1);
    expect(st.talents ?? []).toEqual([]);
    c.cmd({ t: 'learnTalent', id: warrior, talent: 'shield_wall' });
    c.cmd({ t: 'learnTalent', id: warrior, talent: 'veteran' });
    run(host, 0.1);
    expect(st.talents).toEqual(['shield_wall', 'veteran']);
    expect(st.picks).toBeUndefined();
    expect(st.maxHp).toBeGreaterThan(hp1 + 8);
    // Nothing more to choose, and a talent of another class is refused.
    c.cmd({ t: 'learnTalent', id: warrior, talent: 'iron_hide' });
    run(host, 0.1);
    expect(st.talents).toHaveLength(2);
    // Skill points: +1 rank each, capped at level/2 + 2 ranks.
    const melee = st.skills.melee ?? 0;
    c.cmd({ t: 'trainSkill', id: warrior, skill: 'melee' });
    c.cmd({ t: 'trainSkill', id: warrior, skill: 'melee' });
    c.cmd({ t: 'trainSkill', id: warrior, skill: 'melee' });
    c.cmd({ t: 'trainSkill', id: warrior, skill: 'nonsense' });
    run(host, 0.1);
    expect(st.skills.melee).toBe(Math.min(4, melee + 3));
    // The ranger takes Wayfinder: its skill ranks arrive with it.
    const ranger = sim.partyOf(c.playerId).find((e) => sim.world.get(e, 'stats')!.cls === 'ranger')!;
    const rst = sim.world.get(ranger, 'stats')!;
    c.cmd({ t: 'learnTalent', id: ranger, talent: 'keen_eye' });
    c.cmd({ t: 'learnTalent', id: ranger, talent: 'wayfinder' });
    run(host, 0.1);
    expect(rst.skills.lockpicking).toBe(3);
    // Another player cannot choose for my characters.
    const d = join(host, 'c2', 'Other');
    const pst = sim.world.get(sim.partyOf(c.playerId).find((e) => sim.world.get(e, 'stats')!.cls === 'priest')!, 'stats')!;
    d.cmd({ t: 'learnTalent', id: sim.partyOf(c.playerId).find((e) => sim.world.get(e, 'stats')!.cls === 'priest')!, talent: 'devout' });
    run(host, 0.1);
    expect(pst.talents ?? []).toEqual([]);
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
  it('a companion is dismissed; Brisk is hired through dialogue, levels to the party, and the party caps at four', () => {
    const host = makeHost();
    const c = join(host, 'c1');
    const sim = host.sim;
    awardXp(sim, c.playerId, xpForLevel(3) * 4); // party to level 3
    const brisk = authored(sim, 'brisk');
    const p = sim.posOf(brisk)!;
    c.cmd({ t: 'dev', op: { op: 'teleport', region: p.region, x: p.x + 1.5, z: p.z + 1.5 } } as never);
    c.cmd({ t: 'dev', op: { op: 'give', item: 'gold', qty: 400 } } as never);
    run(host, 0.2);
    // The company is full (four), so one of them waits here first (ROADMAP 5).
    const corin = sim.partyOf(c.playerId).find((e) => sim.world.get(e, 'actor')!.def === 'corin')!;
    c.cmd({ t: 'dismiss', id: corin });
    run(host, 0.1);
    expect(sim.partyOf(c.playerId)).toHaveLength(3);
    expect(sim.world.get(corin, 'actor')!.kind).toBe('npc');
    expect(sim.world.get(corin, 'talker')!.story).toBe('corin');
    // The leader can't be dismissed.
    c.cmd({ t: 'dismiss', id: sim.partyOf(c.playerId)[0]! });
    const gold = countItems(sim, sim.partyOf(c.playerId), 'gold');
    const lead = sim.leaderOf(c.playerId)!;
    c.cmd({ t: 'talk', id: lead, target: brisk });
    expect(until(host, () => !!sim.player(c.playerId)!.dialogue, 20)).toBe(true);
    c.cmd({ t: 'say', keyword: 'hire' });
    run(host, 0.3);
    const party = sim.partyOf(c.playerId);
    expect(party).toHaveLength(4);
    expect(party).toContain(brisk);
    const st = sim.world.get(brisk, 'stats')!;
    expect(st.cls).toBe('ranger');
    expect(st.level).toBe(sim.world.get(lead, 'stats')!.level);
    expect(sim.world.get(brisk, 'actor')!.name).toBe('Brisk');
    expect(sim.world.has(brisk, 'schedule')).toBe(false);
    expect(countItems(sim, party, 'gold')).toBe(gold - 150);
    // She survives a save round trip as a party member.
    const again = makeHost({ save: JSON.parse(JSON.stringify(serializeSave(sim))) });
    expect(again.sim.partyOf(c.playerId)).toHaveLength(4);
    // Corin waits where he was left, and still talks.
    expect(again.sim.world.get(corin, 'talker')?.story).toBe('corin');
    expect(again.sim.world.has(corin, 'owner')).toBe(false);
    // A fifth is refused.
    expect(sim.partyOf(c.playerId).length).toBe(MAX_PARTY);
    const tam = authored(sim, 'npc_tam');
    expect(recruit(sim, c.playerId, tam, 'warrior')).toBe('full');
  });
});

describe('reach needs line of sight (DESIGN.md §7.7, §8.4)', () => {
  it('cannot take an item through a wall, but can through the open doorway', () => {
    const host = makeHost();
    const c = join(host, 'a');
    const sim = host.sim;
    const world = sim.region('oljaer');
    // A house whose back wall is clear outside (no other wall or tree right behind it).
    const b = world.buildings.find((bd) => !bd.ruined && bd.hx >= 2.5 && bd.hz >= 2.5)!;
    const [dx, dz] = ({ n: [0, -1], s: [0, 1], e: [1, 0], w: [-1, 0] } as const)[b.door];
    // Item just inside the back wall; the leader just outside it, 1.6 m away.
    const back = { x: b.x - dx * (b.hx - 1.5), z: b.z - dz * (b.hz - 1.5) };
    const outside = { x: b.x - dx * (b.hx + 0.6), z: b.z - dz * (b.hz + 0.6) };
    const item = spawnItem(sim, 'bread', 1, { region: 'oljaer', ...back });
    const lead = sim.partyOf(c.playerId)[0]!;
    const t = sim.world.get(lead, 'transform')!;
    Object.assign(t, { region: 'oljaer', ...outside });
    expect(Math.hypot(t.x - back.x, t.z - back.z)).toBeLessThan(2.2);
    expect(reachDistance(sim, lead, item)).toBe(Infinity);
    // In the open doorway, with the item placed by the door inside, it can be reached.
    const nav = world.nav;
    const door = { x: b.doorCell.x, z: b.doorCell.z };
    nav.setDoor(Math.floor(door.x), Math.floor(door.z), 3);
    const near = spawnItem(sim, 'bread', 1, { region: 'oljaer', x: door.x - dx * 0.9, z: door.z - dz * 0.9 });
    Object.assign(t, { x: door.x + dx * 0.9, z: door.z + dz * 0.9 });
    expect(reachDistance(sim, lead, near)).toBeLessThan(2.2);
  });
});

describe('per-player flags (DESIGN.md §11.5)', () => {
  it('keeps one player’s flags from the others, replicates them only to them, and saves them', () => {
    const host = makeHost();
    const a = join(host, 'a', 'Ada');
    const b = join(host, 'b', 'Bo');
    host.sim.setPlayerFlag(a.playerId, 'met_tovin', true);
    run(host, 2);
    expect(a.last('journal')!.playerFlags?.met_tovin).toBe(true);
    expect(b.last('journal')?.playerFlags?.met_tovin).toBeUndefined();
    expect(host.sim.flags.met_tovin).toBeUndefined();
    const loaded = makeHost({ save: JSON.parse(JSON.stringify(serializeSave(host.sim))) });
    expect(loaded.sim.players.get(a.playerId)!.flags.met_tovin).toBe(true);
    expect(loaded.sim.players.get(b.playerId)!.flags.met_tovin).toBeUndefined();
  });
});

describe('bandwidth caps (DESIGN.md §7.3, priority accumulator)', () => {
  it('keeps each delta within the byte budget, sends the party first, and lets nothing starve', () => {
    const host = makeHost({ byteBudget: 400 });
    const c = join(host, 'a');
    run(host, 1);
    // Wake the whole village: everyone walks somewhere new.
    host.sim.minutes += 6 * 60;
    c.cmd({ t: 'move', ids: host.sim.partyOf(c.playerId), x: 120, z: 120 });
    const party = new Set(host.sim.partyOf(c.playerId));
    let partyFirst = 0;
    let deltas = 0;
    for (let i = 0; i < 60; i++) {
      const before = c.msgs.length;
      host.update();
      for (const m of c.msgs.slice(before)) {
        if (m.t !== 'snap' || m.full || !m.ents.length) continue;
        deltas++;
        const sizes = m.ents.map((e) => JSON.stringify(e).length);
        // Within budget, except that one update always goes out even if it alone is larger.
        expect(sizes.length === 1 || sizes.reduce((a, b) => a + b, 0) <= 400).toBe(true);
        if (party.has(m.ents[0]!.id)) partyFirst++;
      }
    }
    expect(deltas).toBeGreaterThan(10);
    expect(partyFirst).toBeGreaterThan(0);
    // Once things settle, every held-back update is delivered.
    run(host, 10);
    host.sim.paused = true;
    run(host, 5);
    const session = [...(host as unknown as { sessions: Map<string, { pending: Map<number, number> }> }).sessions.values()][0]!;
    expect(session.pending.size).toBe(0);
  });
});

describe('nav levels (DESIGN.md §8.6)', () => {
  it('takes the party up to the tavern loft and back, keeping spaces apart', () => {
    const host = makeHost();
    const c = join(host, 'a');
    const sim = host.sim;
    const party = sim.partyOf(c.playerId);
    const lead = party[0]!;
    const w = sim.region('oljaer');
    expect(w.levels.map((l) => l.id)).toEqual([1]);
    const loft = w.levels[0]!;
    expect(loft.y).toBeGreaterThan(w.terrain.heightAt(128, 152) + 2.5);
    // Loft floor cells are walkable only on level 1; the gallery's open air nowhere.
    expect(loft.nav.walkable(125.5, 153.5)).toBe(true);
    expect(loft.nav.walkable(125.5, 149.5)).toBe(false);
    // The chest upstairs is out of reach from the bar right below it.
    const chest = authored(sim, 'loft_chest');
    expect(sim.world.get(chest, 'transform')!.level).toBe(1);
    c.cmd({ t: 'dev', op: { op: 'teleport', region: 'oljaer', x: 126.5, z: 153.5 } } as never);
    run(host, 0.2);
    expect(reachDistance(sim, lead, chest)).toBe(Infinity);

    // Up the stairs.
    c.cmd({ t: 'dev', op: { op: 'teleport', region: 'oljaer', x: 131.5, z: 148.8 } } as never);
    run(host, 0.2);
    c.cmd({ t: 'use', id: lead, target: authored(sim, 'tavern_stairs_up') });
    expect(until(host, () => sim.world.get(lead, 'transform')!.level === 1, 20)).toBe(true);
    const up = party.filter((e) => sim.world.get(e, 'transform')!.level === 1);
    expect(up.length).toBe(party.length);
    // Walk across the loft and open the chest.
    c.cmd({ t: 'move', ids: [lead], x: 126.5, z: 153.5 });
    expect(until(host, () => Math.hypot(sim.world.get(lead, 'transform')!.x - 126.5, sim.world.get(lead, 'transform')!.z - 153.5) < 1.2, 30)).toBe(true);
    expect(sim.world.get(lead, 'transform')!.level).toBe(1);
    expect(reachDistance(sim, lead, chest)).toBeLessThan(2);
    // Someone below at the same spot does not collide with the party above.
    const below = sim.world.get(authored(sim, 'tavern_table1'), 'transform')!;
    expect(below.level ?? 0).toBe(0);
    // Replicated: clients learn the level.
    run(host, 0.2);
    const st = sim.entityState(lead, c.playerId)!;
    expect(st.lv).toBe(1);

    // Saves keep the level.
    const again = makeHost({ save: JSON.parse(JSON.stringify(serializeSave(sim))) });
    expect(again.sim.world.get(lead, 'transform')!.level).toBe(1);

    // And back down.
    c.cmd({ t: 'move', ids: [lead], x: 131.5, z: 153.5 });
    run(host, 4);
    c.cmd({ t: 'use', id: lead, target: authored(sim, 'tavern_stairs_down') });
    expect(until(host, () => !sim.world.get(lead, 'transform')!.level, 20)).toBe(true);
    expect(w.nav.walkable(sim.world.get(lead, 'transform')!.x, sim.world.get(lead, 'transform')!.z)).toBe(true);
  });
});

describe('felling trees (DESIGN.md §8.1)', () => {
  it('turns a static tree into logs, a stump and open ground, kept in saves', () => {
    const host = makeHost();
    const c = join(host, 'a');
    const sim = host.sim;
    const w = sim.region('oljaer');
    const i = w.props.findIndex((p) => isTree(p) && Math.hypot(p.x - 130, p.z - 100) < 40);
    expect(i).toBeGreaterThanOrEqual(0);
    const tree = w.props[i]!;
    const lead = sim.partyOf(c.playerId)[0]!;
    c.cmd({ t: 'dev', op: { op: 'teleport', region: 'oljaer', x: tree.x + 1.5, z: tree.z } } as never);
    run(host, 0.2);
    expect(w.nav.staticWalkable(tree.x, tree.z)).toBe(false);
    // No axe: nothing happens.
    c.cmd({ t: 'chop', id: lead, x: tree.x, z: tree.z });
    run(host, 3);
    expect(w.props[i]!.felled).toBeFalsy();
    c.cmd({ t: 'dev', op: { op: 'give', item: 'hatchet', qty: 1 } } as never);
    run(host, 0.1);
    c.cmd({ t: 'chop', id: lead, x: tree.x, z: tree.z });
    expect(until(host, () => !!w.props[i]!.felled, 10)).toBe(true);
    expect(sim.flags[felledFlag('oljaer', i)]).toBeTypeOf('number');
    expect(w.nav.staticWalkable(tree.x, tree.z)).toBe(true);
    const logs = [...sim.world.store('item')].filter(([, it]) => it.def === 'log');
    expect(logs.length).toBe(2);
    // A fresh host from the save rebuilds the world and fells the same tree.
    const again = makeHost({ save: JSON.parse(JSON.stringify(serializeSave(sim))) });
    expect(again.sim.region('oljaer').props[i]!.felled).toBe(true);
    expect(again.sim.region('oljaer').nav.staticWalkable(tree.x, tree.z)).toBe(true);
  });
});

describe('stacking crates to reach a window (DESIGN.md §1)', () => {
  it('pushes one crate onto another, climbs the stack and goes in through the loft window', () => {
    const host = makeHost();
    const c = join(host, 'a');
    const sim = host.sim;
    const lead = sim.partyOf(c.playerId)[0]!;
    const window = authored(sim, 'loft_window');
    const b = authored(sim, 'yard_crate_b');
    const cc = authored(sim, 'yard_crate_c');
    const pos = (e: number) => sim.world.get(e, 'transform')!;
    // Push `crate` once from the side opposite `dir`.
    const push = (crate: number, dx: number, dz: number): void => {
      const t = pos(crate);
      c.cmd({ t: 'dev', op: { op: 'teleport', region: 'oljaer', x: t.x - dx * 1.1, z: t.z - dz * 1.1 } } as never);
      run(host, 0.1);
      const lt = pos(lead);
      lt.x = t.x - dx * 1.1;
      lt.z = t.z - dz * 1.1;
      c.cmd({ t: 'push', id: lead, target: crate });
      run(host, 1.5);
    };
    // Too high without a stack.
    c.cmd({ t: 'dev', op: { op: 'teleport', region: 'oljaer', x: 126.8, z: 157.6 } } as never);
    run(host, 0.2);
    c.cmd({ t: 'use', id: lead, target: window });
    run(host, 2);
    expect(pos(lead).level ?? 0).toBe(0);
    expect(c.msgs.some((m) => m.t === 'snap' && m.ev.some((e) => e.k === 'msg' && e.text.key === 'msg.too_high'))).toBe(true);
    // Crate B east twice and north once, under the window.
    push(b, 1, 0);
    push(b, 1, 0);
    push(b, 0, -1);
    expect([pos(b).x, pos(b).z]).toEqual([126.5, 157.5]);
    // One crate is not enough.
    c.cmd({ t: 'use', id: lead, target: window });
    run(host, 2);
    expect(pos(lead).level ?? 0).toBe(0);
    // Crate C west twice, north once, then west again: it climbs onto B.
    push(cc, -1, 0);
    push(cc, -1, 0);
    push(cc, 0, -1);
    expect([pos(cc).x, pos(cc).z]).toEqual([127.5, 157.5]);
    push(cc, -1, 0);
    expect([pos(cc).x, pos(cc).z]).toEqual([126.5, 157.5]);
    expect(sim.world.get(cc, 'usable')!.stack).toBe(1);
    expect(sim.entityState(cc, c.playerId)!.stack).toBe(1);
    // The bottom crate cannot move while carrying another.
    push(b, 1, 0);
    expect([pos(b).x, pos(b).z]).toEqual([126.5, 157.5]);
    // Now the window is in reach: the party climbs in to the loft (level 1).
    c.cmd({ t: 'use', id: lead, target: window });
    expect(until(host, () => pos(lead).level === 1, 20)).toBe(true);
    // The stack is kept in saves.
    const again = makeHost({ save: JSON.parse(JSON.stringify(serializeSave(sim))) });
    expect(again.sim.world.get(cc, 'usable')!.stack).toBe(1);
  });
});

describe('co-op pause votes count only connected players (DESIGN.md §7.6)', () => {
  it('pauses when everyone online agrees, even with offline players restored from the save', () => {
    const first = makeHost({ persistent: true } as never);
    join(first, 'x', 'Xan');
    join(first, 'y', 'Yva');
    run(first, 0.2);
    const host = makeHost({ save: JSON.parse(JSON.stringify(serializeSave(first.sim))), persistent: true } as never);
    expect(host.sim.players.size).toBeGreaterThanOrEqual(2);
    const a = join(host, 'a', 'Ann');
    const b = join(host, 'b', 'Bo');
    run(host, 0.1);
    a.cmd({ t: 'pause', paused: true });
    run(host, 0.1);
    expect(host.sim.paused).toBe(false);
    b.cmd({ t: 'pause', paused: true });
    run(host, 0.1);
    expect(host.sim.paused).toBe(true);
  });
});

describe('carrying (DESIGN.md §8.4)', () => {
  it('weight against a Might-based limit: burdened slows, the hard limit refuses, an ox draught helps', () => {
    const host = makeHost();
    const c = join(host, 'a');
    const sim = host.sim;
    c.cmd({ t: 'options', autoPause: { sighted: false, lowHp: false, spellDone: false, roundEnd: false } });
    const party = sim.partyOf(c.playerId);
    // Capacity follows Might: 20 + 3 × Might.
    for (const e of party) expect(carryLimit(sim, e)).toBe(20 + 3 * sim.world.get(e, 'stats')!.attrs.might);
    const selka = party.reduce((a, b) => (sim.world.get(a, 'stats')!.attrs.might <= sim.world.get(b, 'stats')!.attrs.might ? a : b));
    const at = sim.posOf(selka)!;
    const limit = carryLimit(sim, selka);
    // Packs also fill by volume (bulk, a hard limit); give her room so this tests weight alone.
    sim.world.get(selka, 'container')!.maxBulk = 500;
    const fast = effectiveSpeed(sim, selka);
    const take = (qty: number): number => {
      const ingots = spawnItem(sim, 'iron_ingot', qty, { region: at.region, x: sim.posOf(selka)!.x + 0.5, z: sim.posOf(selka)!.z });
      c.cmd({ t: 'take', id: selka, item: ingots });
      run(host, 2);
      return ingots;
    };
    // Enough iron to go over the limit, but not past the hard limit: taken, and she slows.
    const over = Math.ceil((limit - containerLoad(sim, selka).weight) / 2) + 2;
    take(over);
    expect(encumbrance(sim, selka)).toBe('burdened');
    expect(effectiveSpeed(sim, selka)).toBeLessThan(fast);
    // A pile that would take her past the hard limit stays on the ground.
    const pile = take(Math.ceil((limit * OVERLOAD - containerLoad(sim, selka).weight) / 2) + 3);
    expect(sim.world.has(pile, 'transform')).toBe(true);
    expect(c.msgs.some((m) => m.t === 'snap' && JSON.stringify(m).includes('err.too_heavy'))).toBe(true);
    // Level-ups and effects count at once: an ox draught adds 4 Might = 12 of capacity.
    const draught = spawnItem(sim, 'ox_draught', 1, { container: selka });
    c.cmd({ t: 'consume', id: selka, item: draught });
    run(host, 0.2);
    expect(carryLimit(sim, selka)).toBe(limit + 12);
    const state = sim.entityState(selka, c.playerId) as { capacity?: number; load?: number };
    expect(state.capacity).toBe(limit + 12);
    // A chest is strict: its own weight limit, no encumbrance.
    expect(encumbrance(sim, authored(sim, 'miller_chest'))).toBe('none');
  });
});


describe('gear condition (DESIGN.md §8.4)', () => {
  it('weapons and armour wear in combat; worn costs a point, broken gives nothing; smiths mend', () => {
    const host = makeHost();
    const c = join(host, 'c1');
    const sim = host.sim;
    c.cmd({ t: 'options', autoPause: { sighted: false, lowHp: false, spellDone: false, roundEnd: false } });
    const party = sim.partyOf(c.playerId);
    const hero = party[0]!;
    const sword = spawnItem(sim, 'long_sword', 1, { container: hero });
    expect(moveItem(sim, sword, { equip: { owner: hero, slot: 'mainhand' } })).toBeNull();
    const mail = spawnItem(sim, 'chainmail', 1, { container: hero });
    expect(moveItem(sim, mail, { equip: { owner: hero, slot: 'body' } })).toBeNull();
    expect(conditionOf(sim, sword)).toBe(1);

    // Real fighting: swings that land wear the sword; hits taken wear the mail.
    const at = sim.posOf(hero)!;
    const wolf = spawnCreature(sim, 'wolf', at.region, at.x + 1, at.z);
    for (let i = 0; i < 40 && conditionOf(sim, sword) === 1; i++) performAttack(sim, hero, wolf), sim.world.get(wolf, 'stats')!.hp = 99;
    expect(conditionOf(sim, sword)).toBeLessThan(1);
    for (let i = 0; i < 40 && conditionOf(sim, mail) === 1; i++) performAttack(sim, wolf, hero), sim.world.get(hero, 'stats')!.hp = 99;
    expect(conditionOf(sim, mail)).toBeLessThan(1);
    // The condition replicates (and stays present at 1 so a repair replicates too).
    expect((sim.entityState(sword, c.playerId) as { cond?: number }).cond).toBe(conditionOf(sim, sword));

    // Worn: −1 to hit with the sword, −1 defence from the mail.
    const def0 = defenseOf(sim, hero);
    sim.world.get(sword, 'item')!.cond = WORN - 0.01;
    sim.world.get(mail, 'item')!.cond = WORN - 0.01;
    expect(weaponOf(sim, hero).attackMod).toBe(-1);
    expect(defenseOf(sim, hero)).toBe(def0 - 1);
    // Broken: the sword is no better than a fist, the mail gives nothing; the owner is told.
    expect(wearItem(sim, sword, 1)).toBe(true);
    sim.world.get(mail, 'item')!.cond = 0;
    expect(weaponOf(sim, hero).item).toBeUndefined();
    expect(defenseOf(sim, hero)).toBe(def0 - sim.db.item('chainmail').armor!.defense);
    // Worn goods fetch less.
    expect(salePrice(100, 0.4, 0.5)).toBe(20);
    expect(salePrice(100, 0.4, 0)).toBe(4);

    // Condition survives a save.
    const back = JSON.parse(JSON.stringify(serializeSave(sim))) as { entities: { id: number; c: unknown }[] };
    const saved = back.entities.find((e) => e.id === mail);
    expect((saved!.c as { item: { cond?: number } }).item.cond).toBe(0);

    // Brannoc mends both, for a fee, during working hours.
    const brannoc = authored(sim, 'npc_brannoc');
    const p = sim.posOf(brannoc)!;
    c.cmd({ t: 'dev', op: { op: 'teleport', region: p.region, x: p.x + 1, z: p.z + 1 } } as never);
    c.cmd({ t: 'dev', op: { op: 'give', item: 'gold', qty: 500 } } as never);
    for (let i = 0; i < 48 && sim.world.get(brannoc, 'actor')!.activity !== 'work'; i++) c.cmd({ t: 'dev', op: { op: 'advanceTime', minutes: 30 } } as never), run(host, 0.6);
    run(host, 0.5);
    const gold = countItems(sim, party, 'gold');
    c.cmd({ t: 'repair', shop: 'brannoc_smithy', item: sword, actor: hero });
    c.cmd({ t: 'repair', shop: 'brannoc_smithy', item: mail, actor: hero });
    run(host, 0.5);
    expect(conditionOf(sim, sword)).toBe(1);
    expect(conditionOf(sim, mail)).toBe(1);
    expect(countItems(sim, party, 'gold')).toBeLessThan(gold);
    expect(defenseOf(sim, hero)).toBe(def0);
    // The tavern does not mend.
    sim.world.get(sword, 'item')!.cond = 0.3;
    c.cmd({ t: 'repair', shop: 'rook_tavern', item: sword, actor: hero });
    run(host, 0.3);
    expect(conditionOf(sim, sword)).toBe(0.3);
  });
});
