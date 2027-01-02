import { describe, expect, it } from 'vitest';
import { BUILD_POINTS, GameHost, approve, LEADER_COLORS, PROTOCOL_VERSION, buildCost, buildError, defaultBuild, serializeSave, setRegionState, type LeaderBuild, type ServerMsg } from '@world/shared';
import { authored, join, makeHost, run, until, type TestClient } from './helpers';

/**
 * The player's own leader and the companions found in the world (ROADMAP 5): a new
 * player starts alone with the leader they built; Brenna, Aldric, Corin and Selka are
 * NPCs met on the way, recruited in dialogue, dismissed, and lost if they disapprove.
 */
const MAGE: LeaderBuild = { name: 'Isolde', cls: 'mage', color: LEADER_COLORS[3], attrs: { might: 8, finesse: 12, vigor: 12, intellect: 17, spirit: 12, presence: 10 } };

function joinWith(host: GameHost, conn: string, build?: unknown, name = 'Tester'): TestClient {
  const msgs: ServerMsg[] = [];
  host.connect(conn, { send: (m) => msgs.push(m) });
  host.receive(conn, { t: 'hello', protocol: PROTOCOL_VERSION, name, ...(build ? { build: build as LeaderBuild } : {}) });
  const welcome = msgs.find((m) => m.t === 'welcome') as Extract<ServerMsg, { t: 'welcome' }>;
  return { conn, msgs, playerId: welcome.playerId, cmd: (c) => host.receive(conn, { t: 'cmd', cmd: c }), last: (t) => [...msgs].reverse().find((m) => m.t === t) as never };
}

/** Walk the leader up to an NPC and ask about a keyword. */
function ask(host: GameHost, c: TestClient, npc: number, keyword: string): void {
  const sim = host.sim;
  const p = sim.posOf(npc)!;
  c.cmd({ t: 'dev', op: { op: 'teleport', region: p.region, x: p.x + 1.2, z: p.z + 1.2 } } as never);
  run(host, 0.2);
  c.cmd({ t: 'talk', id: sim.leaderOf(c.playerId)!, target: npc });
  expect(until(host, () => !!sim.player(c.playerId)!.dialogue, 20)).toBe(true);
  c.cmd({ t: 'say', keyword });
  run(host, 0.3);
  c.cmd({ t: 'say', bye: true });
  run(host, 0.2);
}

const defOf = (host: GameHost, e: number): string => host.sim.world.get(e, 'actor')!.def;

describe('point-buy (ROADMAP 5, §7.7)', () => {
  it('prices attributes, and refuses builds over budget or out of range', () => {
    const classes = new Set(['warrior', 'mage']);
    expect(buildCost(MAGE.attrs)).toBeLessThanOrEqual(BUILD_POINTS);
    expect(buildError(MAGE, classes)).toBeNull();
    expect(buildError({ ...MAGE, attrs: { ...MAGE.attrs, might: 17, vigor: 17 } }, classes)).toBe('points');
    expect(buildError({ ...MAGE, attrs: { ...MAGE.attrs, might: 7 } }, classes)).toBe('attr might');
    expect(buildError({ ...MAGE, attrs: { ...MAGE.attrs, might: 9.5 } }, classes)).toBe('attr might');
    expect(buildError({ ...MAGE, cls: 'dragon' }, classes)).toBe('class');
    expect(buildError({ ...MAGE, color: 0x123456 }, classes)).toBe('color');
    expect(buildError({ ...MAGE, name: ' ' }, classes)).toBe('name');
    expect(buildError({ ...MAGE, attrs: { ...MAGE.attrs, luck: 18 } }, classes)).toBe('attrs');
    expect(buildError(null, classes)).toBe('not a build');
    // The written companions cost about what a leader may spend.
    const d = defaultBuild('X', 'priest', { might: 12, finesse: 10, vigor: 13, intellect: 11, spirit: 16, presence: 13 });
    expect(buildCost(d.attrs)).toBeLessThanOrEqual(BUILD_POINTS);
    expect(buildError(d, new Set(['priest']))).toBeNull();
  });
});

describe('own leader, companions in the world (ROADMAP 5)', () => {
  it('starts a new player alone, with the leader they built and the class kit', () => {
    const host = makeHost({ start: 'leader' });
    const c = joinWith(host, 'c1', MAGE);
    const sim = host.sim;
    const party = sim.partyOf(c.playerId);
    expect(party).toHaveLength(1);
    const st = sim.world.get(party[0]!, 'stats')!;
    expect(sim.world.get(party[0]!, 'actor')!.name).toBe('Isolde');
    expect(defOf(host, party[0]!)).toBe('leader');
    expect(st.cls).toBe('mage');
    expect(st.attrs).toEqual(MAGE.attrs);
    expect(st.abilities).toContain('firebolt');
    expect(st.skills.arcana).toBe(2);
    expect(sim.world.get(party[0]!, 'actor')!.color).toBe(LEADER_COLORS[3]);
    // The companions stand in the world, waiting to be met.
    for (const id of ['npc_brenna', 'npc_aldric', 'npc_corin', 'npc_selka']) expect(sim.world.has(authored(sim, id), 'owner')).toBe(false);
  });

  it('replaces an illegal build with a default one under the player name', () => {
    const host = makeHost({ start: 'leader' });
    const c = joinWith(host, 'c1', { ...MAGE, attrs: { ...MAGE.attrs, might: 17, vigor: 17, spirit: 17 } }, 'Cheater');
    const lead = host.sim.partyOf(c.playerId)[0]!;
    const st = host.sim.world.get(lead, 'stats')!;
    expect(host.sim.world.get(lead, 'actor')!.name).toBe('Cheater');
    expect(st.cls).toBe('mage'); // the class they asked for, with legal attributes
    expect(buildCost(st.attrs as LeaderBuild['attrs'])).toBeLessThanOrEqual(BUILD_POINTS);
    // No build at all: still a leader.
    const d = joinWith(host, 'c2', undefined, 'Plain');
    expect(host.sim.partyOf(d.playerId)).toHaveLength(1);
  });

  it('Brenna joins for the asking; Aldric only after the cellar; the leader stays first', () => {
    const host = makeHost({ start: 'leader' });
    const c = joinWith(host, 'c1', MAGE);
    const sim = host.sim;
    const lead = sim.partyOf(c.playerId)[0]!;
    const brenna = authored(sim, 'npc_brenna');
    ask(host, c, brenna, 'join');
    expect(sim.partyOf(c.playerId)).toEqual([lead, brenna]);
    expect(sim.world.get(brenna, 'stats')!.cls).toBe('ranger');
    expect(sim.world.get(brenna, 'actor')!.name).toBe('Brenna');
    expect(sim.players.get(c.playerId)!.flags.joined_brenna).toBe(true);
    // Aldric wants to see the rats dealt with first.
    const aldric = authored(sim, 'npc_aldric');
    ask(host, c, aldric, 'join');
    expect(sim.partyOf(c.playerId)).toHaveLength(2);
    c.cmd({ t: 'dev', op: { op: 'quest', id: 'q_rats', stage: 100 } } as never);
    run(host, 0.1);
    ask(host, c, aldric, 'join');
    expect(sim.partyOf(c.playerId)).toEqual([lead, brenna, aldric]);
    expect(sim.leaderOf(c.playerId)).toBe(lead);
    // The client is told the order and the open choices of its own members.
    const snap = [...c.msgs].reverse().find((m) => m.t === 'snap' && m.ents.some((e) => e.id === aldric && e.joined !== undefined)) as Extract<ServerMsg, { t: 'snap' }>;
    expect(snap.ents.find((e) => e.id === aldric)!.joined).toBe(3);
  });

  it('a dismissed companion waits where they stand and can be asked back', () => {
    const host = makeHost({ start: 'leader' });
    const c = joinWith(host, 'c1', MAGE);
    const sim = host.sim;
    const brenna = authored(sim, 'npc_brenna');
    ask(host, c, brenna, 'join');
    expect(sim.partyOf(c.playerId)).toHaveLength(2);
    // The leader can't be dismissed, and a stranger can't dismiss my companion.
    const other = joinWith(host, 'c2', undefined, 'Other');
    other.cmd({ t: 'dismiss', id: brenna });
    c.cmd({ t: 'dismiss', id: sim.partyOf(c.playerId)[0]! });
    run(host, 0.1);
    expect(sim.partyOf(c.playerId)).toHaveLength(2);
    c.cmd({ t: 'dismiss', id: brenna });
    run(host, 0.1);
    expect(sim.partyOf(c.playerId)).toHaveLength(1);
    expect(sim.world.get(brenna, 'actor')!.kind).toBe('npc');
    expect(sim.world.get(brenna, 'talker')!.story).toBe('brenna');
    // She kept her level and her gear, and comes back when asked.
    ask(host, c, brenna, 'join');
    expect(sim.partyOf(c.playerId)).toHaveLength(2);
  });

  it('a companion who disapproves enough leaves and will not rejoin', () => {
    const host = makeHost({ start: 'leader' });
    const c = joinWith(host, 'c1', MAGE);
    const sim = host.sim;
    const brenna = authored(sim, 'npc_brenna');
    ask(host, c, brenna, 'join');
    // Story dialogue calls approve(); here it is called as Ink would.
    approve(sim, c.playerId, 'brenna', -3);
    expect(sim.partyOf(c.playerId)).toHaveLength(2);
    approve(sim, c.playerId, 'brenna', -3);
    expect(sim.partyOf(c.playerId)).toHaveLength(1);
    expect(sim.players.get(c.playerId)!.flags.left_brenna).toBe(true);
    ask(host, c, brenna, 'join');
    expect(sim.partyOf(c.playerId)).toHaveLength(1);
  });

  it('a recruited companion is not placed twice when a region changes state', () => {
    const host = makeHost({ start: 'leader' });
    const c = joinWith(host, 'c1', MAGE);
    const sim = host.sim;
    sim.setFlag('crystal_aumen_seen', true);
    const corin = authored(sim, 'npc_corin');
    ask(host, c, corin, 'join');
    expect(sim.partyOf(c.playerId).map((e) => defOf(host, e))).toEqual(['leader', 'corin']);
    c.cmd({ t: 'dev', op: { op: 'teleport', region: 'oljaer', x: 131, z: 134 } } as never);
    run(host, 0.2);
    setRegionState(sim, 'aumen', 'ruin');
    const corins = [...sim.world.query('actor')].filter((e) => defOf(host, e) === 'corin');
    expect(corins).toEqual([corin]);
    expect(sim.authoredIndex.has('npc_corin_camp')).toBe(false);
  });

  it('keeps the leader, the recruits and their order through a save', () => {
    const host = makeHost({ start: 'leader' });
    const c = joinWith(host, 'c1', MAGE);
    const sim = host.sim;
    ask(host, c, authored(sim, 'npc_brenna'), 'join');
    const before = sim.partyOf(c.playerId).map((e) => defOf(host, e));
    const again = makeHost({ start: 'leader', save: JSON.parse(JSON.stringify(serializeSave(sim))) });
    expect(again.sim.partyOf(c.playerId).map((e) => again.sim.world.get(e, 'actor')!.def)).toEqual(before);
    // Brenna is not standing on the path a second time.
    expect([...again.sim.world.query('actor')].filter((e) => again.sim.world.get(e, 'actor')!.def === 'brenna')).toHaveLength(1);
  });

  it('replays a leader game, build included, to the same state', () => {
    const host = makeHost({ start: 'leader' });
    const c = joinWith(host, 'c1', MAGE);
    ask(host, c, authored(host.sim, 'npc_brenna'), 'join');
    run(host, 1);
    const replayed = GameHost.replay({ ...host.opts }, host.log, host.netTick);
    expect(replayed.sim.stateHash()).toBe(host.sim.stateHash());
    expect(replayed.sim.world.get(replayed.sim.partyOf(c.playerId)[0]!, 'actor')!.name).toBe('Isolde');
  });

  it('the company start takes the written four, and nobody meets a second Brenna', () => {
    const host = makeHost();
    const c = join(host, 'c1');
    const sim = host.sim;
    expect(sim.partyOf(c.playerId).map((e) => defOf(host, e))).toEqual(['aldric', 'brenna', 'corin', 'selka']);
    expect([...sim.world.query('actor')].filter((e) => defOf(host, e) === 'brenna')).toHaveLength(1);
    expect(sim.authoredIndex.has('npc_brenna')).toBe(false);
  });
});
