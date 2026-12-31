import { describe, expect, it } from 'vitest';
import { join, makeHost, run } from './helpers';

/**
 * Server tick budget (DESIGN.md §17): at 20 Hz a tick has 50 ms; one world should
 * use a small fraction so a single Node process can host many co-op worlds.
 */
describe('simulation performance', () => {
  it('ticks a 4-player world well inside the budget', () => {
    const host = makeHost();
    const clients = [1, 2, 3, 4].map((i) => join(host, `c${i}`, `P${i}`));
    run(host, 5); // warm up (JIT, schedules settle)
    // Keep every party moving so pathfinding and replication are exercised.
    for (const [i, c] of clients.entries()) {
      const party = host.sim.partyOf(c.playerId);
      c.cmd({ t: 'move', ids: party, x: 100 + i * 20, z: 140, formation: 'v' });
    }
    const ticks = 400;
    const t0 = performance.now();
    run(host, ticks / 20);
    const ms = (performance.now() - t0) / ticks;
    console.log(`[perf] ${ms.toFixed(2)} ms/tick · ${host.sim.world.entities.size} entities · 4 players`);
    expect(ms).toBeLessThan(10);
  });
});
