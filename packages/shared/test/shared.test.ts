import { describe, expect, it } from 'vitest';
import {
  MAX_LEVEL,
  averageDice, decode, DOOR_CLOSED, DOOR_LOCKED, DOOR_OPEN, encode, Hasher, levelForXp, mod, NavGrid, parseDice,
  resolveAttack, Rng, roll, SpatialHash, Terrain, World, xpForLevel,
} from '../src/index';

describe('deterministic math', () => {
  it('Rng is reproducible and resumable from its state', () => {
    const a = new Rng(42);
    const seq = Array.from({ length: 5 }, () => a.next());
    const b = new Rng(42);
    expect(Array.from({ length: 5 }, () => b.next())).toEqual(seq);
    const c = new Rng(1);
    c.state = a.state;
    expect(c.next()).toBe(a.next());
    for (let i = 0; i < 1000; i++) {
      const v = a.int(3, 7);
      expect(v).toBeGreaterThanOrEqual(3);
      expect(v).toBeLessThanOrEqual(7);
    }
  });
  it('Hasher is stable', () => {
    expect(new Hasher().str('thornwick').hex()).toBe(new Hasher().str('thornwick').hex());
    expect(new Hasher().str('a').hex()).not.toBe(new Hasher().str('b').hex());
  });
  it('valley terrain is deterministic per seed', () => {
    const a = Terrain.valley({ seed: 7, size: 64, waterLevel: 0 });
    const b = Terrain.valley({ seed: 7, size: 64, waterLevel: 0 });
    const c = Terrain.valley({ seed: 8, size: 64, waterLevel: 0 });
    expect(a.heightAt(10.3, 20.7)).toBe(b.heightAt(10.3, 20.7));
    expect(a.heights).toEqual(b.heights);
    expect(a.heights).not.toEqual(c.heights);
  });
});

describe('rules', () => {
  it('modifiers and dice', () => {
    expect(mod(10)).toBe(0);
    expect(mod(17)).toBe(3);
    expect(mod(7)).toBe(-2);
    expect(parseDice('2d6+3')).toEqual({ n: 2, sides: 6, bonus: 3 });
    expect(parseDice('1d6-1')).toEqual({ n: 1, sides: 6, bonus: -1 });
    expect(parseDice('4')).toEqual({ n: 0, sides: 0, bonus: 4 });
    expect(averageDice('2d6+3')).toBe(10);
    const rng = new Rng(3);
    for (let i = 0; i < 500; i++) {
      const r = roll(rng, '2d6+3');
      expect(r).toBeGreaterThanOrEqual(5);
      expect(r).toBeLessThanOrEqual(15);
    }
  });
  it('xp curve is monotonic and invertible', () => {
    expect(xpForLevel(1)).toBe(0);
    expect(xpForLevel(2)).toBe(80);
    expect(xpForLevel(8)).toBe(2240);
    for (let l = 1; l < MAX_LEVEL; l++) {
      expect(levelForXp(xpForLevel(l))).toBe(l);
      expect(levelForXp(xpForLevel(l + 1) - 1)).toBe(l);
    }
    // The cap (ROADMAP 5): no level past MAX_LEVEL however much XP.
    expect(levelForXp(xpForLevel(MAX_LEVEL))).toBe(MAX_LEVEL);
    expect(levelForXp(xpForLevel(MAX_LEVEL + 5))).toBe(MAX_LEVEL);
  });
  it('attacks: natural 1 misses, natural 20 crits', () => {
    const rng = new Rng(11);
    let crits = 0;
    let fumbles = 0;
    for (let i = 0; i < 4000; i++) {
      const r = resolveAttack(rng, 0, 10, '1d8', 0);
      if (r.roll === 20) {
        expect(r.hit && r.crit).toBe(true);
        crits++;
      }
      if (r.roll === 1) {
        expect(r.hit).toBe(false);
        fumbles++;
      }
      if (r.hit) expect(r.damage).toBeGreaterThanOrEqual(1);
    }
    expect(crits).toBeGreaterThan(100);
    expect(fumbles).toBeGreaterThan(100);
  });
});

describe('navigation', () => {
  const grid = (): NavGrid => {
    const n = new NavGrid(20, 20);
    for (let z = 0; z < 20; z++) n.setBlocked(10, z, true);
    return n;
  };
  it('finds paths around obstacles and fails when sealed', () => {
    const n = grid();
    expect(n.findPath({ x: 2.5, z: 2.5 }, { x: 17.5, z: 2.5 })).toBeNull();
    n.setBlocked(10, 15, false);
    const p = n.findPath({ x: 2.5, z: 2.5 }, { x: 17.5, z: 2.5 })!;
    expect(p).not.toBeNull();
    expect(p.at(-1)).toEqual({ x: 17.5, z: 2.5 });
  });
  it('treats closed doors as pathable and locked doors as walls', () => {
    const n = grid();
    n.setBlocked(10, 15, false);
    n.setDoor(10.5, 15.5, DOOR_CLOSED);
    expect(n.findPath({ x: 2.5, z: 15.5 }, { x: 17.5, z: 15.5 })).not.toBeNull();
    expect(n.walkable(10.5, 15.5)).toBe(false); // movement must open it first
    n.setDoor(10.5, 15.5, DOOR_LOCKED);
    expect(n.findPath({ x: 2.5, z: 15.5 }, { x: 17.5, z: 15.5 })).toBeNull();
    n.setDoor(10.5, 15.5, DOOR_OPEN);
    expect(n.walkable(10.5, 15.5)).toBe(true);
  });
  it('dynamic blockers stack', () => {
    const n = new NavGrid(8, 8);
    n.addDynamic(3.5, 3.5, 1);
    n.addDynamic(3.5, 3.5, 1);
    n.addDynamic(3.5, 3.5, -1);
    expect(n.walkable(3.5, 3.5)).toBe(false);
    n.addDynamic(3.5, 3.5, -1);
    expect(n.walkable(3.5, 3.5)).toBe(true);
  });
  it('spatial hash queries are sorted and radius-bounded', () => {
    const h = new SpatialHash(4);
    h.insert(5, 1, 1);
    h.insert(2, 2, 1);
    h.insert(9, 30, 30);
    expect(h.query(1.5, 1, 2)).toEqual([2, 5]);
  });
});

describe('ecs', () => {
  it('creates, queries and destroys', () => {
    const w = new World<{ a: number; b: string }>();
    const e1 = w.create();
    const e2 = w.create();
    w.add(e1, 'a', 1);
    w.add(e2, 'a', 2);
    w.add(e2, 'b', 'x');
    expect(w.query('a', 'b')).toEqual([e2]);
    w.destroy(e2);
    expect(w.alive(e2)).toBe(false);
    expect(w.query('a')).toEqual([e1]);
    w.nextEntityId = 100;
    expect(w.create()).toBe(100);
  });
});

describe('binary codec (DESIGN.md §7.2)', () => {
  it('round-trips nested values and quantised numbers', () => {
    const v = { t: 'snap', tick: 123456, x: 12.34, neg: -0.5, big: 2 ** 40, s: 'héllo ✓', arr: [1, null, true, false, 'a', { y: 3.14 }], nested: { deep: [[1.5]] } };
    expect(decode(encode(v))).toEqual(v);
  });
  it('rejects malformed input', () => {
    expect(() => decode(new Uint8Array([0xdd, 0xff, 0xff, 0xff, 0xff]))).toThrow();
  });
});
