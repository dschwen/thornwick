import { describe, expect, it } from 'vitest';
import { countItems, damage, decode, encode, GameHost, goldOf, PROTOCOL_VERSION, type Entity, type ServerMsg } from '@world/shared';
import { authored, dist, join, makeHost, run, until, type TestClient } from './helpers';

const dev = (c: TestClient, op: Record<string, unknown>): void => c.cmd({ t: 'dev', op } as never);
const leader = (host: GameHost, c: TestClient): Entity => host.sim.partyOf(c.playerId)[0]!;
const lastDialogue = (c: TestClient) => c.last('dialogue');

function talkTo(host: GameHost, c: TestClient, npcId: string): Extract<ServerMsg, { t: 'dialogue' }> {
  const npc = authored(host.sim, npcId);
  const p = host.sim.posOf(npc)!;
  dev(c, { op: 'teleport', region: p.region, x: p.x + 1.5, z: p.z + 1.5 });
  run(host, 0.1);
  c.cmd({ t: 'talk', id: leader(host, c), target: npc });
  expect(until(host, () => !!host.sim.player(c.playerId)!.dialogue, 20)).toBe(true);
  run(host, 0.1);
  return lastDialogue(c)!;
}

function say(host: GameHost, c: TestClient, keyword: string): Extract<ServerMsg, { t: 'dialogue' }> {
  const before = c.msgs.length;
  c.cmd({ t: 'say', keyword });
  run(host, 0.1);
  const m = c.msgs.slice(before).reverse().find((x) => x.t === 'dialogue');
  expect(m, `reply to ${keyword}`).toBeTruthy();
  return m as never;
}

describe('dialogue and quests', () => {
  it('runs the mill quest end to end through keywords', () => {
    const host = makeHost();
    const c = join(host, 'a');
    const greet = talkTo(host, c, 'npc_edda');
    expect(greet.lines.join(' ')).toContain('Edda');
    expect(greet.topics).toContain('oljaer');
    const wheat = say(host, c, 'job');
    expect(wheat.topics).toContain('wheat');
    say(host, c, 'wheat');
    expect(host.sim.quests.get('q_mill')?.stage).toBe(10);
    dev(c, { op: 'give', item: 'wheat', qty: 4 });
    run(host, 1.1);
    expect(host.sim.quests.get('q_mill')?.stage).toBe(20);
    const done = say(host, c, 'wheat');
    expect(done.lines.join(' ')).toContain('flour');
    expect(host.sim.quests.get('q_mill')?.complete).toBe(true);
    expect(countItems(host.sim, host.sim.partyOf(c.playerId), 'flour')).toBe(3);
    expect(done.topics.filter((t) => t === 'bye').length).toBe(1);
    run(host, 1.1);
    const journal = c.last('journal')!;
    expect(journal.quests.find((q) => q.id === 'q_mill')?.complete).toBe(true);
    c.cmd({ t: 'say', bye: true });
    run(host, 0.1);
    expect(host.sim.player(c.playerId)!.dialogue).toBeNull();
  });

  it('talks German to a German player: translated Ink, topic names and typed German words (§12.2)', () => {
    const host = makeHost();
    const c = join(host, 'a', 'Tester', 'de');
    const greet = talkTo(host, c, 'npc_edda');
    expect(greet.lines.join(' ')).toContain('Ich bin Edda');
    const job = say(host, c, 'job');
    // The markup names the topic id and the German word.
    expect(job.lines.join(' ')).toContain('[[wheat=Weizen]]');
    expect(job.topics).toContain('wheat');
    // Typed in German (any case, umlauts folded) finds the same topic.
    say(host, c, 'WEIZEN');
    expect(host.sim.quests.get('q_mill')?.stage).toBe(10);
    const well = say(host, c, 'Brunnen');
    expect(well.lines.join(' ')).toContain('glitzert');
    const barrow = say(host, c, 'hügelgrab');
    expect(barrow.lines.join(' ')).toContain('Hügelgrab');
    // An English player in the same world still hears English.
    c.cmd({ t: 'say', bye: true });
    run(host, 0.2);
    const e = join(host, 'b', 'Other');
    const eg = talkTo(host, e, 'npc_edda');
    expect(eg.lines.join(' ')).toMatch(/Edda|millstone/);
    expect(eg.lines.join(' ')).not.toContain('Mühlstein');
  });

  it('clears the rats from the tavern cellar for Rook (q_rats)', () => {
    const host = makeHost();
    const c = join(host, 'a');
    c.cmd({ t: 'options', autoPause: { sighted: false, lowHp: false, spellDone: false, roundEnd: false } });
    const greet = talkTo(host, c, 'npc_rook');
    expect(greet.topics).toContain('cellar');
    say(host, c, 'cellar');
    expect(host.sim.quests.get('q_rats')?.stage).toBe(10);
    const party = host.sim.partyOf(c.playerId);
    expect(countItems(host.sim, party, 'cellar_key')).toBe(1);
    c.cmd({ t: 'say', bye: true });
    run(host, 0.1);
    // Down through the trapdoor behind the bar: the key unlocks it, the second use climbs down.
    const a = leader(host, c);
    const trapdoor = authored(host.sim, 'cellar_trapdoor');
    dev(c, { op: 'teleport', region: 'oljaer', x: 129.5, z: 153.5 });
    run(host, 0.2);
    c.cmd({ t: 'use', id: a, target: trapdoor });
    run(host, 2);
    c.cmd({ t: 'use', id: a, target: trapdoor });
    expect(until(host, () => host.sim.posOf(a)!.region === 'tavern_cellar', 10)).toBe(true);
    // The party fights its way through to the hollow at the back.
    dev(c, { op: 'give', item: 'healing_potion', qty: 4 });
    c.cmd({ t: 'move', ids: party, x: 16.5, z: 9.5 });
    expect(until(host, () => (host.sim.kills.cellar_rat ?? 0) >= 6, 180)).toBe(true);
    run(host, 1.1);
    expect(host.sim.quests.get('q_rats')?.stage).toBe(20);
    // The split in the rock they came up through.
    dev(c, { op: 'teleport', region: 'tavern_cellar', x: 19.5, z: 12.5 });
    run(host, 0.2);
    c.cmd({ t: 'use', id: a, target: authored(host.sim, 'cellar_crack') });
    expect(until(host, () => host.sim.flags.cellar_crack_seen === true, 10)).toBe(true);
    // Back to Rook, with his mother's ring from the nest.
    dev(c, { op: 'give', item: 'rooks_ring', qty: 1 });
    const gold = countItems(host.sim, party, 'gold');
    talkTo(host, c, 'npc_rook');
    const paid = say(host, c, 'cellar');
    expect(host.sim.quests.get('q_rats')?.complete).toBe(true);
    expect(countItems(host.sim, party, 'rooks_ring')).toBe(0);
    expect(countItems(host.sim, party, 'gold')).toBe(gold + 15 + 20);
    expect(paid.topics).toContain('crack');
    const crack = say(host, c, 'crack');
    expect(crack.lines.join(' ')).toContain('crystal');
    expect(host.sim.flags.rook_told_crack).toBe(true);
  });

  it('answers unknown keywords and ends when walking away', () => {
    const host = makeHost();
    const c = join(host, 'a');
    talkTo(host, c, 'npc_tam');
    const r = say(host, c, 'dragons');
    expect(r.lines.join(' ')).toContain("Couldn't tell you");
    dev(c, { op: 'teleport', region: 'oljaer', x: 131, z: 134 });
    run(host, 1.2);
    expect(host.sim.player(c.playerId)!.dialogue).toBeNull();
  });

  it('gives the barrow key through an ink choice', () => {
    const host = makeHost();
    const c = join(host, 'a');
    talkTo(host, c, 'npc_wennick');
    const r = say(host, c, 'barrow');
    expect(r.choices.length).toBe(2);
    c.cmd({ t: 'say', choice: 0 });
    run(host, 0.1);
    expect(countItems(host.sim, host.sim.partyOf(c.playerId), 'barrow_key')).toBe(1);
    expect(host.sim.quests.get('q_barrow')?.stage).toBe(20);
  });
});

describe('co-op conversations (DESIGN.md §11.4)', () => {
  it('lets a nearby player watch along and vote, while the talker decides', () => {
    const host = makeHost();
    const a = join(host, 'a', 'Ada');
    const b = join(host, 'b', 'Bo');
    const npc = authored(host.sim, 'npc_wennick');
    const p = host.sim.posOf(npc)!;
    dev(b, { op: 'teleport', region: p.region, x: p.x - 3, z: p.z - 3 });
    talkTo(host, a, 'npc_wennick');
    say(host, a, 'barrow');
    const seen = [...b.msgs].reverse().find((m) => m.t === 'dialogue') as Extract<ServerMsg, { t: 'dialogue' }> | undefined;
    expect(seen?.watching).toBe('Ada');
    expect(seen?.choices.length).toBe(2);
    expect(seen?.topics).toEqual([]);
    // Bo votes for the second choice; Ada sees the tally.
    b.cmd({ t: 'say', vote: 1 });
    run(host, 0.1);
    expect(lastDialogue(a)!.votes).toEqual([0, 1]);
    // Bo cannot choose for Ada; a choice from a watcher does nothing.
    b.cmd({ t: 'say', choice: 0 });
    run(host, 0.1);
    expect(countItems(host.sim, host.sim.partyOf(a.playerId), 'barrow_key')).toBe(0);
    a.cmd({ t: 'say', choice: 0 });
    run(host, 0.1);
    expect(countItems(host.sim, host.sim.partyOf(a.playerId), 'barrow_key')).toBe(1);
    // Bo closes the view; the conversation goes on for Ada.
    b.cmd({ t: 'say', bye: true });
    run(host, 0.1);
    expect(([...b.msgs].reverse().find((m) => m.t === 'dialogue') as { ended: boolean }).ended).toBe(true);
    expect(host.sim.player(a.playerId)!.dialogue).not.toBeNull();
  });
});

describe('world interaction', () => {
  it('fishes the old key out of the well with a rope (script)', () => {
    const host = makeHost();
    const c = join(host, 'a');
    dev(c, { op: 'give', item: 'rope', qty: 1 });
    dev(c, { op: 'teleport', region: 'oljaer', x: 131, z: 131 });
    run(host, 0.1);
    const party = host.sim.partyOf(c.playerId);
    const rope = [...host.sim.world.store('item')].find(([e, it]) => it.def === 'rope' && party.some((p) => host.sim.world.get(e, 'contained')?.parent === p))![0];
    c.cmd({ t: 'useWith', id: party[0]!, item: rope, target: authored(host.sim, 'well') });
    expect(until(host, () => !!host.sim.flags.well_key_found, 15)).toBe(true);
    run(host, 1.1);
    expect(countItems(host.sim, party, 'old_key')).toBe(1);
    expect(host.sim.quests.get('q_well')?.complete).toBe(true);
  });

  it('auto-opens a closed door when walking into a building', () => {
    const host = makeHost();
    const c = join(host, 'a');
    const valley = host.sim.region('oljaer');
    const tavern = valley.buildings.find((b) => b.id === 'tavern')!;
    const door = authored(host.sim, 'tavern.door');
    expect(host.sim.world.get(door, 'usable')!.open).toBe(false);
    dev(c, { op: 'teleport', region: 'oljaer', x: tavern.outside.x, z: tavern.outside.z - 3 });
    run(host, 0.1);
    const a = leader(host, c);
    c.cmd({ t: 'move', ids: [a], x: tavern.inside.x, z: tavern.inside.z });
    expect(until(host, () => dist(host.sim, a, door) > 1 && host.sim.posOf(a)!.z > tavern.doorCell.z + 0.6, 20)).toBe(true);
    expect(host.sim.world.get(door, 'usable')!.open).toBe(true);
  });

  it('picks a lock, loots, crafts and trades', () => {
    const host = makeHost();
    const c = join(host, 'a');
    const sim = host.sim;
    const party = sim.partyOf(c.playerId);
    // Crafting: wheat → flour at the millstone.
    dev(c, { op: 'give', item: 'wheat', qty: 2 });
    dev(c, { op: 'teleport', region: 'oljaer', x: 121.5, z: 118.5 });
    run(host, 0.1);
    c.cmd({ t: 'use', id: party[0]!, target: authored(sim, 'millstone') });
    expect(until(host, () => !!c.last('craft'), 10)).toBe(true);
    c.cmd({ t: 'craft', station: authored(sim, 'millstone'), recipe: 'mill_flour', actor: party[0]! });
    run(host, 0.1);
    expect(countItems(sim, party, 'flour')).toBe(1);
    // Trade: Rook's shop opens at 9.
    dev(c, { op: 'advanceTime', minutes: 70 });
    run(host, 1);
    const rook = authored(sim, 'npc_rook');
    expect(until(host, () => sim.world.get(rook, 'actor')!.activity === 'work' && dist(sim, rook, authored(sim, 'guest_bed')) < 8, 120)).toBe(true);
    talkTo(host, c, 'npc_rook');
    c.cmd({ t: 'say', keyword: 'trade' });
    run(host, 0.1);
    const shop = c.last('shop')!;
    expect(shop.open).toBe(true);
    const gold = goldOf(sim, party);
    const price = shop.stock.find((s) => s.item === 'rope')!.price;
    c.cmd({ t: 'buy', shop: 'rook_tavern', item: 'rope', qty: 1, actor: party[0]! });
    run(host, 0.1);
    expect(goldOf(sim, party)).toBe(gold - price);
    expect(countItems(sim, party, 'rope')).toBe(1);
  });

  it('a merchant waits at the counter while the shop is open, then goes back to the routine (DESIGN.md §11.7)', () => {
    const host = makeHost();
    const c = join(host, 'a');
    const sim = host.sim;
    dev(c, { op: 'advanceTime', minutes: 70 });
    run(host, 1);
    const rook = authored(sim, 'npc_rook');
    expect(until(host, () => sim.world.get(rook, 'actor')!.activity === 'work' && dist(sim, rook, authored(sim, 'guest_bed')) < 8, 120)).toBe(true);
    talkTo(host, c, 'npc_rook');
    c.cmd({ t: 'say', keyword: 'trade' });
    run(host, 0.1);
    expect(c.last('shop')!.open).toBe(true);
    c.cmd({ t: 'say', keyword: 'bye' });
    run(host, 0.1);
    expect(sim.world.get(rook, 'actor')!.talkingTo).toBeNull();
    // At work he roams behind the bar, but not with a customer at the counter.
    const at = { ...sim.world.get(rook, 'transform')! };
    const moved = (): number => {
      const q = sim.world.get(rook, 'transform')!;
      return Math.hypot(q.x - at.x, q.z - at.z);
    };
    run(host, 90);
    expect(moved()).toBeLessThan(0.3);
    const party = sim.partyOf(c.playerId);
    c.cmd({ t: 'buy', shop: 'rook_tavern', item: 'rope', qty: 1, actor: party[0]! });
    run(host, 0.1);
    expect(countItems(sim, party, 'rope')).toBe(1);
    // At two the shop shuts and he goes out to the yard, customer or not.
    dev(c, { op: 'advanceTime', minutes: Math.max(1, 14 * 60 + 5 - (sim.minutes % (24 * 60))) });
    expect(until(host, () => moved() > 1, 60)).toBe(true);
  });

  it('rests in a bed when no enemies are near', () => {
    const host = makeHost();
    const c = join(host, 'a');
    dev(c, { op: 'teleport', region: 'oljaer', x: 127.5, z: 152.5 });
    run(host, 0.1);
    const before = host.sim.minutes;
    c.cmd({ t: 'rest', at: authored(host.sim, 'guest_bed') });
    expect(until(host, () => host.sim.minutes > before + 400, 15)).toBe(true);
  });

  it('travels through the locked barrow portal with the key', () => {
    const host = makeHost();
    const c = join(host, 'a');
    dev(c, { op: 'give', item: 'barrow_key', qty: 1 });
    dev(c, { op: 'teleport', region: 'oljaer', x: 150.5, z: 41.5 });
    run(host, 0.2);
    const a = leader(host, c);
    c.cmd({ t: 'use', id: a, target: authored(host.sim, 'barrow_entrance') });
    run(host, 2);
    c.cmd({ t: 'use', id: a, target: authored(host.sim, 'barrow_entrance') });
    expect(until(host, () => host.sim.posOf(a)!.region === 'crypt', 10)).toBe(true);
    expect(host.sim.flags.barrow_entered).toBe(true);
    expect(host.sim.partyOf(c.playerId).every((e) => host.sim.posOf(e)!.region === 'crypt')).toBe(true);
  });
});

describe('combat', () => {
  it('the party kills a wolf and earns experience', () => {
    const host = makeHost();
    const c = join(host, 'a');
    c.cmd({ t: 'options', autoPause: { sighted: false, lowHp: false, spellDone: false, roundEnd: false } });
    dev(c, { op: 'teleport', region: 'oljaer', x: 160, z: 100 });
    run(host, 0.1);
    dev(c, { op: 'spawn', kind: 'creature', def: 'wolf', x: 166, z: 100 });
    run(host, 0.1);
    expect(until(host, () => (host.sim.kills.wolf ?? 0) >= 1, 90)).toBe(true);
    const xp = host.sim.partyOf(c.playerId).map((e) => host.sim.world.get(e, 'stats')!.xp);
    expect(Math.max(...xp)).toBeGreaterThan(0);
  });

  it('auto-pauses when enemies come into view (solo)', () => {
    const host = makeHost();
    const c = join(host, 'a');
    dev(c, { op: 'teleport', region: 'oljaer', x: 160, z: 100 });
    run(host, 0.1);
    dev(c, { op: 'spawn', kind: 'creature', def: 'bandit', x: 168, z: 100 });
    expect(until(host, () => host.sim.paused, 10)).toBe(true);
    expect(c.last('snap')!.paused).toBe(true);
  });

  it('fights in rounds with initiative, and pauses at round end and on low HP when asked (§11.2)', () => {
    const host = makeHost();
    const c = join(host, 'a');
    c.cmd({ t: 'options', autoPause: { sighted: false, lowHp: false, spellDone: false, roundEnd: true } });
    dev(c, { op: 'teleport', region: 'oljaer', x: 160, z: 100 });
    run(host, 0.1);
    dev(c, { op: 'spawn', kind: 'creature', def: 'hollow_warden', x: 166, z: 100 });
    const sim = host.sim;
    // Combat starts; the next round boundary pauses the game.
    expect(until(host, () => sim.paused, 20)).toBe(true);
    const fighters = sim.partyOf(c.playerId).map((e) => sim.world.get(e, 'combatant')!).filter((x) => x.initiative !== undefined);
    expect(fighters.length).toBeGreaterThan(0);
    for (const f of fighters) {
      expect(f.initiative).toBeGreaterThanOrEqual(0);
      expect(f.initiative).toBeLessThanOrEqual(9);
    }
    const rounds = c.msgs.flatMap((m) => (m.t === 'snap' ? m.ev : [])).filter((e) => e.k === 'round');
    expect(rounds.length).toBe(1);
    // Low HP: switch triggers, unpause, hurt a member past 30 %.
    c.cmd({ t: 'options', autoPause: { roundEnd: false, lowHp: true } });
    c.cmd({ t: 'pause', paused: false });
    run(host, 0.1);
    expect(sim.paused).toBe(false);
    const victim = sim.partyOf(c.playerId)[1]!;
    const st = sim.world.get(victim, 'stats')!;
    damage(sim, victim, st.hp - Math.max(1, Math.floor(st.maxHp * 0.2)), null, false);
    run(host, 0.1);
    expect(sim.paused).toBe(true);
  });

  it('casts abilities with mana and cooldown', () => {
    const host = makeHost();
    const c = join(host, 'a');
    c.cmd({ t: 'options', autoPause: { sighted: false, lowHp: false, spellDone: false, roundEnd: false } });
    dev(c, { op: 'teleport', region: 'oljaer', x: 160, z: 100 });
    run(host, 0.1);
    dev(c, { op: 'spawn', kind: 'creature', def: 'skeleton', x: 170, z: 100 });
    run(host, 0.1);
    const sim = host.sim;
    const selka = sim.partyOf(c.playerId).find((e) => sim.world.get(e, 'stats')!.cls === 'mage')!;
    const skel = [...sim.world.store('actor')].find(([e, a]) => a.def === 'skeleton' && sim.posOf(e)!.region === 'oljaer')![0];
    const mp = sim.world.get(selka, 'stats')!.mp;
    c.cmd({ t: 'cast', id: selka, ability: 'firebolt', target: skel });
    expect(until(host, () => sim.world.get(selka, 'stats')!.mp < mp, 10)).toBe(true);
    expect(sim.world.get(selka, 'stats')!.cooldowns.firebolt).toBeGreaterThan(sim.time);
  });
});

describe('formations', () => {
  it('a group move keeps formation: everyone walks at the slowest member\'s pace', () => {
    const host = makeHost();
    const c = join(host, 'a');
    const party = host.sim.partyOf(c.playerId);
    const slow = party[party.length - 1]!;
    host.sim.world.get(slow, 'actor')!.speed = 2;
    const pos = (e: Entity) => ({ ...host.sim.world.get(e, 'transform')! });
    const d2 = (a: { x: number; z: number }, b: { x: number; z: number }): number => Math.hypot(a.x - b.x, a.z - b.z);
    const start = party.map(pos);
    c.cmd({ t: 'move', ids: party, x: 150, z: 125 });
    run(host, 2);
    // Nobody outran the slowest member's 2 m/s (≤ 4 m in 2 s, plus separation pushes).
    party.forEach((e, i) => expect(d2(pos(e), start[i]!)).toBeLessThan(4.6));
    expect(d2(pos(party[0]!), start[0]!)).toBeGreaterThan(2.5);
    // A single-member order afterwards walks at full speed again.
    const fast = party[0]!;
    c.cmd({ t: 'move', ids: [fast], x: 90, z: 125 });
    run(host, 0.2);
    expect(host.sim.world.get(fast, 'mover')!.speedCap).toBeUndefined();
  });
});

describe('persistence, replay and networking (DESIGN.md §5, §7.1, §7.2)', () => {
  it('hosts 2–6 players, each with a party, and turns a seventh away (DESIGN.md §1, §2)', () => {
    const host = makeHost();
    const cs = [1, 2, 3, 4, 5, 6].map((i) => join(host, `p${i}`, `P${i}`));
    run(host, 0.2);
    for (const c of cs) expect(host.sim.partyOf(c.playerId).length).toBeGreaterThan(0);
    expect(new Set(cs.map((c) => c.playerId)).size).toBe(6);
    const seventh: ServerMsg[] = [];
    host.connect('p7', { send: (m) => seventh.push(m) });
    host.receive('p7', { t: 'hello', protocol: PROTOCOL_VERSION, name: 'P7' });
    expect(seventh.some((m) => m.t === 'error' && /full/.test(m.message))).toBe(true);
    expect(seventh.some((m) => m.t === 'welcome')).toBe(false);
    // A slot that frees up can be taken again.
    host.disconnect('p6');
    const again = join(host, 'p8', 'P8');
    run(host, 0.2);
    expect(again.msgs.some((m) => m.t === 'welcome')).toBe(true);
  });

  it('round-trips a save to an identical state hash', () => {
    const host = makeHost();
    const c = join(host, 'a');
    dev(c, { op: 'give', item: 'healing_potion', qty: 3 });
    dev(c, { op: 'quest', id: 'q_wolves', stage: 10 });
    c.cmd({ t: 'move', ids: host.sim.partyOf(c.playerId), x: 120, z: 120 });
    run(host, 5);
    c.cmd({ t: 'save' });
    run(host, 0.05);
    const save = JSON.parse(c.last('save')!.data);
    const loaded = makeHost({ save });
    // The save is taken before that tick's step; one update brings the copy level.
    loaded.update();
    expect(loaded.sim.stateHash()).toBe(host.sim.stateHash());
    run(host, 3);
    run(loaded, 3);
    expect(loaded.sim.stateHash()).toBe(host.sim.stateHash());
  });

  it('replays a recorded session to the same state hash', () => {
    const host = makeHost();
    const c = join(host, 'a');
    c.cmd({ t: 'move', ids: host.sim.partyOf(c.playerId), x: 110, z: 125 });
    run(host, 4);
    c.cmd({ t: 'talk', id: leader(host, c), target: authored(host.sim, 'npc_tam') });
    run(host, 6);
    c.cmd({ t: 'say', keyword: 'wolves' });
    run(host, 3);
    const replayed = GameHost.replay({ ...host.opts }, host.log, host.netTick);
    expect(replayed.sim.stateHash()).toBe(host.sim.stateHash());
  });

  it('sends deltas and respects interest radius', () => {
    const host = makeHost();
    const c = join(host, 'a');
    const full = c.msgs.find((m) => m.t === 'snap' && m.full) as Extract<ServerMsg, { t: 'snap' }>;
    const ids = new Set(full.ents.map((e) => e.id));
    // The wolf den is far away: not replicated.
    expect(ids.has(authored(host.sim, 'skel1'))).toBe(false); // other region
    expect(ids.has(authored(host.sim, 'well'))).toBe(true);
    run(host, 1);
    const later = c.last('snap')!;
    expect(later.full).toBe(false);
    expect(later.ents.length).toBeLessThan(full.ents.length);
    for (const e of later.ents) expect(Object.keys(e).length).toBeLessThan(12);
    // Binary codec is lossless at protocol precision and smaller than JSON.
    const bin = encode(full);
    expect(decode(bin)).toEqual(JSON.parse(JSON.stringify(full)));
    expect(bin.byteLength).toBeLessThan(JSON.stringify(full).length);
  });

  it('runs co-op with two parties, pause votes and stored parties', () => {
    const host = makeHost({ persistent: true, auth: (token, name) => ({ playerId: token ?? `id-${name}`, token: token ?? `id-${name}` }) });
    const a = join(host, 'a', 'Ann');
    const b = join(host, 'b', 'Bob');
    expect(host.sim.partyOf(a.playerId).length).toBe(4);
    expect(host.sim.partyOf(b.playerId).length).toBe(4);
    expect(c(a).players).toBe(2);
    a.cmd({ t: 'pause', paused: true });
    run(host, 0.1);
    expect(host.sim.paused).toBe(false);
    b.cmd({ t: 'pause', paused: true });
    run(host, 0.1);
    expect(host.sim.paused).toBe(true);
    a.cmd({ t: 'pause', paused: false });
    run(host, 0.1);
    expect(host.sim.paused).toBe(false);
    // Bob leaves: his party is stored, then restored on rejoin.
    const bobLeader = host.sim.partyOf(b.playerId)[0]!;
    const name = host.sim.world.get(bobLeader, 'actor')!.name;
    host.disconnect('b');
    expect(host.sim.partyOf(b.playerId).length).toBe(0);
    host.connect('b2', { send: () => {} });
    host.receive('b2', { t: 'hello', protocol: 2, name: 'Bob', token: b.playerId });
    const back = host.sim.partyOf(b.playerId);
    expect(back.length).toBe(4);
    expect(host.sim.world.get(back[0]!, 'actor')!.name).toBe(name);
    function c(x: TestClient) {
      run(host, 0.05);
      return x.last('snap')!;
    }
  });

  it('rejects dev commands when not in dev mode', () => {
    const host = makeHost({ dev: false });
    const c = join(host, 'a');
    dev(c, { op: 'give', item: 'gold', qty: 500 });
    run(host, 0.1);
    expect(goldOf(host.sim, host.sim.partyOf(c.playerId))).toBe(25);
  });
});
