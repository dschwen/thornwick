import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { applyEffect, attack, attackBonus, check, contentsOf, effectModifiers, giveItem, levelForXp, resolveAttack, Rng, SKILL_ATTR, xpForLevel, type ActiveEffect, type Command, type EffectDef, type Entity, type SnapshotMsg } from '@world/shared';
import { join as joinHost, makeHost, run } from './helpers';

const ROOT = join(__dirname, '..', '..', '..');
const read = (p: string): string => readFileSync(join(ROOT, p), 'utf8');
function files(dir: string, ext = /\.tsx?$/): string[] {
  const out: string[] = [];
  for (const f of readdirSync(join(ROOT, dir))) {
    const p = join(dir, f);
    if (statSync(join(ROOT, p)).isDirectory()) out.push(...files(p, ext));
    else if (ext.test(f)) out.push(p);
  }
  return out;
}

describe('repository layout and dependency rule (DESIGN.md §4)', () => {
  it('shared imports neither client nor server nor DOM or Node APIs; client and server never import each other', () => {
    for (const f of files('packages/shared/src')) {
      const src = read(f);
      expect(src, f).not.toMatch(/from '(@world\/(client|server)|node:)/);
      expect(src, f).not.toMatch(/\b(document|window|localStorage)\./);
    }
    for (const f of files('apps/client/src')) expect(read(f), f).not.toMatch(/from '(@world\/server|\.\.\/.*apps\/server)/);
    for (const f of files('apps/server/src')) expect(read(f), f).not.toMatch(/from '(@world\/client|\.\.\/.*apps\/client)/);
  });
});

describe('simulation core (DESIGN.md §6.2, §6.4)', () => {
  it('components are plain JSON; only dirty entities ride in a delta', () => {
    const host = makeHost();
    const c = joinHost(host, 'a');
    const sim = host.sim;
    const lead = sim.partyOf(c.playerId)[0]!;
    for (const name of ['transform', 'actor', 'mover', 'owner'] as const) {
      const comp = sim.world.get(lead, name);
      expect(JSON.parse(JSON.stringify(comp)), name).toEqual(comp);
    }
    run(host, 1);
    // A quiet tick after everyone has settled: the delta carries only what changed.
    const snaps = () => c.msgs.filter((m): m is SnapshotMsg => m.t === 'snap' && !m.full);
    const n = snaps().length;
    run(host, 0.05);
    const quiet = snaps().slice(n);
    const total = [...sim.world.query('transform')].length;
    for (const s of quiet) expect(s.ents.length).toBeLessThan(total / 4);
    const m = snaps().length;
    c.cmd({ t: 'move', ids: [lead], x: 150, z: 130 });
    run(host, 0.3);
    expect(snaps().slice(m).some((s) => s.ents.some((e) => e.id === lead))).toBe(true);
  });

  it('the host drops bad commands and never crashes on them', () => {
    const host = makeHost();
    const c = joinHost(host, 'a');
    const sim = host.sim;
    const party = sim.partyOf(c.playerId);
    const other = joinHost(host, 'b');
    const theirs = sim.partyOf(other.playerId)[0]!;
    const before = sim.world.get(theirs, 'transform')!;
    const start = { x: before.x, z: before.z };
    const rng = new Rng(7);
    const junk: unknown[] = [NaN, Infinity, -1, 1e12, 'x', null, undefined, {}, [], [1, 2], party[0], theirs, 999999];
    const pick = () => junk[Math.floor(rng.next() * junk.length)];
    const kinds = ['move', 'stop', 'attack', 'cast', 'use', 'useWith', 'take', 'talk', 'pick', 'push', 'chop', 'moveItem', 'consume', 'say', 'buy', 'sell', 'repair', 'craft', 'rest', 'pause', 'setAi', 'setLeader', 'tactical', 'options', 'save', 'exportParty', 'dev', 'nonsense'];
    for (let i = 0; i < 600; i++) {
      const cmd: Record<string, unknown> = { t: kinds[i % kinds.length] };
      for (const k of ['id', 'ids', 'target', 'item', 'x', 'z', 'qty', 'to', 'keyword', 'ability', 'paused', 'op', 'vote']) if (rng.next() < 0.5) cmd[k] = pick();
      expect(() => c.cmd(cmd as unknown as Command)).not.toThrow();
      if (i % 20 === 0) expect(() => run(host, 0.05)).not.toThrow();
    }
    // Ownership: a flood of moves at another player's character does nothing.
    for (let i = 0; i < 50; i++) c.cmd({ t: 'move', ids: [theirs], x: 10, z: 10 });
    run(host, 1);
    const after = sim.world.get(theirs, 'transform')!;
    expect(Math.hypot(after.x - start.x, after.z - start.z)).toBeLessThan(1.5);
    expect(sim.partyOf(c.playerId).length).toBe(party.length);
  });
});

describe('active and dormant regions (DESIGN.md §8.2)', () => {
  it('regions with a party tick in full; the rest are dormant', () => {
    const host = makeHost();
    const c = joinHost(host, 'a');
    const sim = host.sim;
    expect([...sim.activeRegions()]).toEqual(['oljaer']);
    c.cmd({ t: 'dev', op: { op: 'teleport', region: 'aumen', x: 224, z: 230 } } as never);
    run(host, 0.2);
    expect(sim.activeRegions().has('aumen')).toBe(true);
    expect(sim.activeRegions().has('oljaer')).toBe(false);
    // Creatures left behind do not take a step while nobody is there (the coarse schedule
    // of §8.5 only moves scheduled NPCs when their trip would be over).
    const idle = [...sim.world.query('actor', 'transform')].filter((e) => {
      const t = sim.world.get(e, 'transform')!;
      return t.region === 'oljaer' && !sim.world.get(e, 'schedule') && !sim.world.get(e, 'owner') && !sim.world.get(e, 'actor')!.dead;
    });
    expect(idle.length).toBeGreaterThan(0);
    const at = idle.map((e) => ({ ...sim.world.get(e, 'transform')! }));
    run(host, 5);
    idle.forEach((e, i) => {
      const t = sim.world.get(e, 'transform')!;
      expect(Math.hypot(t.x - at[i]!.x, t.z - at[i]!.z)).toBe(0);
    });
  });
});

describe('rules module (DESIGN.md §11.3)', () => {
  it('is pure: no simulation, DOM or Node imports, and the same seed gives the same result', () => {
    const src = read('packages/shared/src/rules/rules.ts');
    for (const line of src.split('\n').filter((l) => l.startsWith('import'))) expect(line).not.toMatch(/\/sim\/|\/net\/|node:|three/);
    const a = resolveAttack(new Rng(3), 4, 12, '1d8', 2);
    const b = resolveAttack(new Rng(3), 4, 12, '1d8', 2);
    expect(a).toEqual(b);
  });

  it('checks and attacks follow the odds; levels follow xp', () => {
    const rng = new Rng(11);
    let easy = 0;
    let hard = 0;
    for (let i = 0; i < 2000; i++) {
      if (check(rng, 14, 2, 8).success) easy++;
      if (check(rng, 10, 0, 20).success) hard++;
    }
    expect(easy / 2000).toBeGreaterThan(0.8);
    expect(hard / 2000).toBeLessThan(0.15);
    let hits = 0;
    for (let i = 0; i < 2000; i++) {
      const r = resolveAttack(rng, 5, 12, '1d6', 1);
      if (r.hit) {
        hits++;
        expect(r.damage).toBeGreaterThanOrEqual(1);
        expect(r.damage).toBeLessThanOrEqual(13); // a crit doubles the dice: 2d6 + 1 at most
      } else expect(r.damage).toBe(0);
    }
    expect(hits / 2000).toBeGreaterThan(0.55);
    expect(hits / 2000).toBeLessThan(0.85);
    for (const lv of [1, 2, 5, 10]) expect(levelForXp(xpForLevel(lv))).toBe(lv);
  });

  it('offers the design’s calls: check(actor, skill, difficulty), attack(attacker, defender, weapon), applyEffect(target, effect)', () => {
    const hero = { level: 3, attrs: { might: 16, finesse: 14, vigor: 12, intellect: 10, spirit: 8, presence: 13 }, skills: { melee: 2, lockpicking: 3, persuasion: 1 } };
    // check: the skill's own attribute and rank, the same roll as the bare-number form.
    for (const skill of ['lockpicking', 'persuasion', 'melee'] as const) {
      const a = check(hero, skill, 14, new Rng(5));
      const b = check(new Rng(5), hero.attrs[SKILL_ATTR[skill]], hero.skills[skill], 14);
      expect(a).toEqual(b);
    }
    // attack: level, attribute, skill and weapon against the defender's defense.
    const sword = { attr: 'might' as const, skill: 'melee', damage: '1d8', attackMod: -1, damageBonus: 3 };
    const a = attack(hero, { defense: 13 }, sword, new Rng(9));
    const b = resolveAttack(new Rng(9), attackBonus(3, 16, 2) - 1, 13, '1d8', 3);
    expect(a).toEqual(b);
    // applyEffect: effects are data; the same effect refreshes instead of stacking.
    const bless: EffectDef = { id: 'bless', duration: 30, attack: 1, defense: 0, damage: 0, speedMul: 1, might: 2, regen: 0, stun: false, fear: false, taunt: false, harmful: false };
    const fx: { list: ActiveEffect[] } = { list: [] };
    applyEffect(fx, bless, 10);
    applyEffect(fx, bless, 25);
    expect(fx.list).toHaveLength(1);
    expect(fx.list[0]!.until).toBe(55);
    const mods = effectModifiers(fx.list, (id) => (id === 'bless' ? bless : undefined));
    expect(mods).toMatchObject({ attack: 1, might: 2, speedMul: 1 });
  });
});

describe('interaction verbs (DESIGN.md §11.6)', () => {
  it('drop and give move items through the same validated command', () => {
    const host = makeHost();
    const c = joinHost(host, 'a');
    const sim = host.sim;
    const [a, b] = sim.partyOf(c.playerId) as [Entity, Entity];
    const bread = giveItem(sim, a, 'bread', 1);
    // give: into a companion's pack
    c.cmd({ t: 'moveItem', item: bread, to: { container: b } });
    run(host, 0.1);
    expect(contentsOf(sim, b)).toContain(bread);
    // drop: onto the ground at the actor's feet
    c.cmd({ t: 'moveItem', item: bread, to: { ground: b } });
    run(host, 0.1);
    expect(contentsOf(sim, b)).not.toContain(bread);
    const t = sim.world.get(bread, 'transform')!;
    const bt = sim.world.get(b, 'transform')!;
    expect(Math.hypot(t.x - bt.x, t.z - bt.z)).toBeLessThan(0.5);
    // take: back up again
    c.cmd({ t: 'take', id: a, item: bread });
    run(host, 2);
    expect(contentsOf(sim, a).includes(bread) || contentsOf(sim, b).includes(bread)).toBe(true);
  });
});

describe('docker, build and deployment (DESIGN.md §18)', () => {
  it('one Dockerfile with dev, build and prod targets; compose services and profiles as described', () => {
    const df = read('Dockerfile');
    for (const t of ['dev', 'build', 'prod']) expect(df).toMatch(new RegExp(`^FROM .* AS ${t}$`, 'm'));
    const build = df.slice(df.indexOf('AS build'), df.indexOf('AS prod'));
    expect(build).toMatch(/npm run content && npm run typecheck && npm test && npm run build/);
    const prod = df.slice(df.indexOf('AS prod'));
    expect(prod).toMatch(/HEALTHCHECK .*\/healthz/);
    expect(prod).toMatch(/emscripten-module\.wasm/);
    expect(prod).toMatch(/USER node/);
    const dev = df.slice(df.indexOf('AS dev'), df.indexOf('AS build'));
    expect(dev).toMatch(/USER node/);
    const compose = read('docker-compose.yml');
    for (const s of ['content', 'server', 'client', 'game', 'e2e']) expect(compose).toMatch(new RegExp(`^  ${s}:`, 'm'));
    expect(compose).toMatch(/\$\{CLIENT_PORT:-5173\}/);
    expect(compose).toMatch(/\$\{SERVER_PORT:-8787\}/);
    expect(compose).toMatch(/profiles: \[("?)prod\1\]/);
    expect(compose).toMatch(/profiles: \[("?)e2e\1\]/);
    expect(compose).toMatch(/node_modules/);
    const make = read('Makefile');
    for (const t of ['test', 'typecheck', 'build', 'sh', 'install', 'prod']) expect(make).toMatch(new RegExp(`^${t}:`, 'm'));
    const vite = read('apps/client/vite.config.ts');
    expect(vite).toMatch(/'\/ws'/);
    expect(relative(ROOT, join(ROOT, '.github/workflows/ci.yml'))).toBe('.github/workflows/ci.yml');
    expect(read('.github/workflows/ci.yml')).toMatch(/healthz/);
  });
});

/**
 * Traceability: every numbered section of DESIGN.md is cited by at least one test that
 * exercises it. A top-level section counts when its subsections are covered. Exempt,
 * with the reason, are the sections that describe the project rather than the game.
 */
describe('design traceability (every section of DESIGN.md has a behaviour test)', () => {
  const EXEMPT: Record<string, string> = {
    '19': 'testing strategy: this suite is its subject',
    '21': 'roadmap: milestones, each made of the sections below it',
    '22': 'risks & open questions',
    '23': 'decision log',
  };
  it('cites every section', () => {
    const doc = read('docs/DESIGN.md');
    const heads = [...doc.matchAll(/^#{2,3} (\d+(?:\.\d+)?)\.? /gm)].map((m) => m[1]!);
    const sources = [
      ...files('packages/shared/test'), ...files('packages/content/test'), ...files('apps/client/test'), ...files('apps/server/test'),
      ...files('tests/e2e'), ...files('tools/pipeline').filter((f) => f.endsWith('.test.ts')),
      ...files('tools/blender', /^test_.*\.(sh|py)$/),
    ].map(read).join('\n');
    const cited = (n: string): boolean => new RegExp(`§\\s?${n.replace('.', '\\.')}(?![\\d]|\\.\\d)`).test(sources);
    const missing = heads.filter((n) => {
      if (EXEMPT[n] || cited(n)) return false;
      if (!n.includes('.')) {
        const subs = heads.filter((h) => h.startsWith(`${n}.`));
        return subs.length === 0 || !subs.every((h) => EXEMPT[h] || cited(h));
      }
      return true;
    });
    expect(missing).toEqual([]);
  });
});
