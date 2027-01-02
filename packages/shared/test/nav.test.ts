import { describe, expect, it } from 'vitest';
import { mulberry32, type Vec2 } from '../src/math';
import { DOOR_LOCKED, DOOR_OPEN, NavGrid } from '../src/world/navgrid';

/** Rooms-and-corridors maze with scattered obstacles; deterministic per seed. */
function maze(size: number, seed: number): NavGrid {
  const n = new NavGrid(size, size);
  const rng = mulberry32(seed);
  for (let z = 0; z < size; z++) for (let x = 0; x < size; x++) if (rng() < 0.1) n.setBlocked(x, z, true);
  for (let k = 0; k < size / 20; k++) {
    const vertical = rng() < 0.5;
    const at = Math.floor(rng() * size);
    const gap = Math.floor(rng() * size);
    for (let i = 0; i < size; i++) if (Math.abs(i - gap) > 2 && Math.abs(i - ((gap + size / 2) % size)) > 2) vertical ? n.setBlocked(at, i, true) : n.setBlocked(i, at, true);
  }
  return n;
}

function length(start: Vec2, path: Vec2[]): number {
  let d = 0;
  let p = start;
  for (const q of path) {
    d += Math.hypot(q.x - p.x, q.z - p.z);
    p = q;
  }
  return d;
}

function randomCell(n: NavGrid, rng: () => number): Vec2 {
  for (;;) {
    const x = Math.floor(rng() * n.width);
    const z = Math.floor(rng() * n.height);
    if (n.walkableCell(x, z)) return { x: x + 0.5, z: z + 0.5 };
  }
}

describe('hierarchical path-finding (DESIGN.md §9.1, §9.2)', () => {
  it('agrees with flat A* on reachability and stays near-optimal', () => {
    const hpa = maze(160, 7);
    const flat = maze(160, 7);
    flat.hpaMinDistance = Infinity;
    const rng = mulberry32(99);
    let compared = 0;
    let worst = 1;
    for (let i = 0; i < 150; i++) {
      const a = randomCell(hpa, rng);
      const b = randomCell(hpa, rng);
      const ph = hpa.findPath(a, b);
      const pf = flat.findPath(a, b, 1e7);
      expect(!!ph, `reachability ${JSON.stringify([a, b])}`).toBe(!!pf);
      if (!ph || !pf) continue;
      // Every leg of the smoothed path must be walkable.
      let p = a;
      for (const q of ph) {
        expect(hpa.lineWalkable(p, q, true)).toBe(true);
        p = q;
      }
      expect(ph[ph.length - 1]).toEqual(b);
      const ratio = length(a, ph) / Math.max(1, length(a, pf));
      worst = Math.max(worst, ratio);
      compared++;
    }
    expect(compared).toBeGreaterThan(50);
    expect(worst).toBeLessThan(1.3);
  });

  it('is cheaper than flat A* on long paths', () => {
    const n = maze(256, 3);
    const h = n.hierarchy();
    const flat = maze(256, 3);
    flat.hpaMinDistance = Infinity;
    const rng = mulberry32(5);
    let a = randomCell(n, rng);
    let b = randomCell(n, rng);
    // A long, reachable pair.
    while (Math.hypot(a.x - b.x, a.z - b.z) < 180 || !flat.findPath(a, b, 1e7)) {
      a = randomCell(n, rng);
      b = randomCell(n, rng);
    }
    n.findPath(a, b); // builds clusters
    h.lastExpanded = 0;
    expect(n.findPath(a, b)).not.toBeNull();
    expect(h.lastExpanded).toBeGreaterThan(0);
    expect(h.lastExpanded).toBeLessThan(20000);
  });

  it('reacts to doors locking and opening', () => {
    // Two halves joined only through a door at (60, 40).
    const n = new NavGrid(120, 80);
    for (let z = 0; z < 80; z++) if (z !== 40) n.setBlocked(60, z, true);
    const a = { x: 5.5, z: 5.5 };
    const b = { x: 115.5, z: 75.5 };
    expect(n.findPath(a, b)).not.toBeNull();
    n.setDoor(60, 40, DOOR_LOCKED);
    expect(n.findPath(a, b)).toBeNull();
    n.setDoor(60, 40, DOOR_OPEN);
    expect(n.findPath(a, b)).not.toBeNull();
    n.setBlocked(60, 40, true);
    expect(n.findPath(a, b)).toBeNull();
  });
});

describe('clearance', () => {
  it('measures distance to obstacles and map edges', () => {
    const n = new NavGrid(20, 20);
    n.setBlocked(10, 10, true);
    expect(n.clearance(10, 10)).toBe(0);
    expect(n.clearance(11, 10)).toBe(1);
    expect(n.clearance(12, 12)).toBe(2);
    expect(n.clearance(0, 5)).toBe(1);
    expect(n.clearance(5, 5)).toBe(5);
    n.setBlocked(10, 10, false);
    expect(n.clearance(11, 10)).toBeGreaterThan(1);
  });

  it('keeps large creatures out of gaps narrower than themselves', () => {
    // Wall at x=30 with a 1-cell gap at z=10 and a 3-cell gap at z=30..32.
    const n = new NavGrid(60, 50);
    for (let z = 0; z < 50; z++) if (z !== 10 && (z < 30 || z > 32)) n.setBlocked(30, z, true);
    const a = { x: 10.5, z: 10.5 };
    const b = { x: 50.5, z: 10.5 };
    const need = NavGrid.needFor(0.9);
    expect(need).toBe(1);
    expect(NavGrid.needFor(0.35)).toBe(0);
    const small = n.findPath(a, b)!;
    const big = n.findPath(a, b, 40000, need)!;
    expect(small).not.toBeNull();
    expect(big).not.toBeNull();
    expect(length(a, big)).toBeGreaterThan(length(a, small) + 15); // detour through the wide gap
    let p = a;
    for (const q of big) {
      expect(n.lineWalkable(p, q, true, need)).toBe(true);
      p = q;
    }
    // Close the wide gap: the big creature has no way through, the small one still does.
    n.setBlocked(30, 31, true);
    expect(n.findPath(a, b, 40000, need)).toBeNull();
    expect(n.findPath(a, b)).not.toBeNull();
  });
});

describe('weather', () => {
  it('is deterministic, starts fair, varies and blends between slots', async () => {
    const { weatherAt, slotWeather, WEATHER_SLOT_MINUTES, rangedPenalty, sightFactor } = await import('../src/world/weather');
    expect(weatherAt(1337, 8 * 60).kind).toBe('clear');
    expect(weatherAt(1337, 5000)).toEqual(weatherAt(1337, 5000));
    const kinds = new Set<string>();
    for (let s = 4; s < 400; s++) kinds.add(slotWeather(1337, s));
    expect([...kinds].sort()).toEqual(['clear', 'cloudy', 'fog', 'rain', 'storm']);
    // Blending: parameters never jump by more than a small step per game minute.
    for (let m = 0; m < 20 * WEATHER_SLOT_MINUTES; m++) {
      const a = weatherAt(42, m);
      const b = weatherAt(42, m + 1);
      expect(Math.abs(a.rain - b.rain)).toBeLessThan(0.05);
      expect(Math.abs(a.fog - b.fog)).toBeLessThan(0.05);
    }
    expect(weatherAt(42, 9999, false).rain).toBe(0);
    const storm = { kind: 'storm' as const, cloud: 1, rain: 1, snow: 0, fog: 0.3, wind: 1 };
    expect(rangedPenalty(storm)).toBe(3);
    expect(sightFactor(storm)).toBeLessThan(0.8);
  });
});
