import { afterEach, describe, expect, it, vi } from 'vitest';
import { GAME_MINUTES_PER_SECOND, TICK_RATE } from '@world/shared';
import { join, makeHost, run } from './helpers';

afterEach(() => vi.useRealTimers());

describe('tick and time (DESIGN.md §6.1, §6.5)', () => {
  it('ticks at 20 Hz; the net tick keeps going through a pause, the sim tick and clock do not', () => {
    expect(TICK_RATE).toBe(20);
    const host = makeHost();
    const c = join(host, 'c1');
    const sim = host.sim;
    run(host, 1);
    const net0 = host.netTick;
    const sim0 = sim.tick;
    const min0 = sim.minutes;
    // One real second is one game minute.
    run(host, 10);
    expect(host.netTick - net0).toBe(200);
    expect(sim.tick - sim0).toBe(200);
    expect(sim.minutes - min0).toBeCloseTo(10 * GAME_MINUTES_PER_SECOND, 5);
    // Paused: the network clock advances, the simulation and the game clock stand still.
    c.cmd({ t: 'pause', paused: true });
    run(host, 2);
    const simP = sim.tick;
    const minP = sim.minutes;
    const netP = host.netTick;
    run(host, 3);
    expect(host.netTick - netP).toBe(60);
    expect(sim.tick).toBe(simP);
    expect(sim.minutes).toBe(minP);
    // The clock is replicated in every snapshot.
    const snap = c.last('snap')!;
    expect(snap.minutes).toBeCloseTo(minP, 1);
    expect(snap.paused).toBe(true);
  });

  it('catches up after a stall by at most five ticks (no spiral of death)', () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    let now = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const host = makeHost();
    join(host, 'c1');
    let updates = 0;
    const update = host.update.bind(host);
    host.update = () => {
      updates++;
      update();
    };
    host.start();
    // Normal running: one tick per 50 ms.
    for (let i = 0; i < 40; i++) {
      now += 25;
      vi.advanceTimersToNextTimer();
    }
    expect(updates).toBe(20);
    // A two-second stall: only five ticks are made up.
    updates = 0;
    now += 2000;
    vi.advanceTimersToNextTimer();
    expect(updates).toBe(5);
    host.stop();
  });
});

describe('off-screen life (DESIGN.md §8.5)', () => {
  it('a dormant region’s NPC arrives once the walk would be over, not the moment the hour turns', () => {
    const host = makeHost();
    const c = join(host, 'c1');
    const sim = host.sim;
    c.cmd({ t: 'options', autoPause: { sighted: false, lowHp: false, spellDone: false, roundEnd: false } });
    run(host, 1);
    const here = sim.activeRegions();
    // Someone with a schedule on a shard nobody is on.
    const npcs = sim.world.query('schedule', 'actor', 'transform').filter((e) => !here.has(sim.world.get(e, 'transform')!.region));
    expect(npcs.length).toBeGreaterThan(0);
    let checked = 0;
    for (let hour = 0; hour < 48 && checked === 0; hour++) {
      const before = new Map(npcs.map((e) => [e, sim.world.get(e, 'schedule')!.active]));
      c.cmd({ t: 'dev', op: { op: 'advanceTime', minutes: 30 } } as never);
      run(host, 0.6);
      for (const e of npcs) {
        const s = sim.world.get(e, 'schedule')!;
        if (s.active === before.get(e) || s.arriveAt === undefined || !s.anchor) continue;
        const t = sim.world.get(e, 'transform')!;
        const away = Math.hypot(s.anchor.x - t.x, s.anchor.z - t.z);
        if (away < 3) continue;
        // On its way: not there yet, and due at walking pace.
        const speed = sim.world.get(e, 'actor')!.speed;
        expect(s.arriveAt - sim.time).toBeGreaterThan(away / Math.max(0.5, speed) - 1);
        run(host, s.arriveAt - sim.time + 1);
        expect(sim.world.get(e, 'schedule')!.arriveAt).toBeUndefined();
        expect(Math.hypot(s.anchor.x - t.x, s.anchor.z - t.z)).toBeLessThan(0.01);
        checked++;
        break;
      }
    }
    expect(checked).toBe(1);
  });
});
