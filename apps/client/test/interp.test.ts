import { describe, expect, it } from 'vitest';
import type { SnapshotMsg } from '@world/shared';
import { ClientWorld } from '../src/state/clientWorld';

const snap = (tick: number, ents: SnapshotMsg['ents'], full = false): SnapshotMsg =>
  ({ t: 'snap', tick, full, ents, gone: [], minutes: 480, paused: false }) as unknown as SnapshotMsg;

describe('client interpolation (DESIGN.md §7.4)', () => {
  it('renders 2.5 ticks behind, lerps positions and turns by the short way round', () => {
    const cw = new ClientWorld();
    const dt = 50;
    cw.apply(snap(10, [{ id: 1, t: 'actor', x: 0, z: 0, yaw: 3.0 } as never], true), 10 * dt);
    cw.apply(snap(11, [{ id: 1, x: 1, z: 2, yaw: -3.0 } as never]), 11 * dt);
    // At the wall-clock time of tick 13 we show tick 10.5.
    expect(cw.renderTick(13 * dt)).toBeCloseTo(10.5, 5);
    const e = cw.entities.get(1)!;
    const p = cw.pose(e, 10.5, { x: 0, z: 0, yaw: 0 });
    expect(p.x).toBeCloseTo(0.5, 5);
    expect(p.z).toBeCloseTo(1, 5);
    // 3.0 → −3.0 turns through π (0.28 rad), not back through 0 (6 rad).
    expect(Math.abs(Math.abs(p.yaw) - Math.PI)).toBeLessThan(0.01);
  });

  it('starts an idle entity’s move from one tick back, not from when it last moved', () => {
    const cw = new ClientWorld();
    cw.apply(snap(10, [{ id: 1, t: 'actor', x: 0, z: 0, yaw: 0 } as never], true), 500);
    // Idle for 30 ticks (nothing sent), then it moves.
    cw.apply(snap(40, [{ id: 1, x: 1 } as never]), 2000);
    const e = cw.entities.get(1)!;
    const p = cw.pose(e, 39.5, { x: 0, z: 0, yaw: 0 });
    expect(p.x).toBeCloseTo(0.5, 5); // spans ticks 39→40, not 10→40
    expect(cw.pose(e, 30, { x: 0, z: 0, yaw: 0 }).x).toBe(0);
  });

  it('follows the earliest arrival for the server clock, drifting slowly when packets come late', () => {
    const cw = new ClientWorld();
    cw.apply(snap(10, [], true), 500);
    cw.apply(snap(11, []), 560); // 10 ms late: the estimate barely moves
    expect(cw.renderTick(560)).toBeGreaterThan(11 - 2.5 - 0.2 - 0.01);
    expect(cw.renderTick(560)).toBeLessThanOrEqual(11 - 2.5 + 0.2);
    cw.apply(snap(12, []), 590); // early: the estimate jumps to it
    expect(cw.renderTick(590)).toBeCloseTo(12 - 2.5, 5);
  });
});

describe('no gameplay prediction (DESIGN.md §7.5)', () => {
  it('never moves an entity past the last server snapshot, however late the frame', () => {
    const cw = new ClientWorld();
    cw.apply(snap(10, [{ id: 1, t: 'actor', x: 0, z: 0, yaw: 0 } as never], true), 500);
    cw.apply(snap(11, [{ id: 1, x: 1, z: 0 } as never]), 550);
    const e = cw.entities.get(1)!;
    // Walking at 1 m per tick, but no newer snapshot: render time runs on, the body does not.
    for (const tick of [11, 12, 20, 100]) expect(cw.pose(e, tick, { x: 0, z: 0, yaw: 0 }).x).toBeCloseTo(1, 5);
  });
});
