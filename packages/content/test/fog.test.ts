import { describe, expect, it } from 'vitest';
import { fogBits, fogDecode, fogEncode, fogHas, fogIndex, fogSet, fogSpec, seenCells, serializeSave, type GameHost, type ServerMsg } from '@world/shared';
import { join, makeHost, run, type TestClient } from './helpers';

const dev = (c: TestClient, op: Record<string, unknown>): void => c.cmd({ t: 'dev', op } as never);
const fogMsgs = (c: TestClient) => c.msgs.filter((m): m is Extract<ServerMsg, { t: 'fog' }> => m.t === 'fog');
const explored = (host: GameHost, c: TestClient, region: string, x: number, z: number): boolean => {
  const bits = host.sim.player(c.playerId)!.explored[region];
  return !!bits && fogHas(bits, fogIndex(fogSpec(host.sim.region(region)), x, z));
};

describe('fog of war (DESIGN.md §15.1)', () => {
  it('grids: one bit a cell, round-trip through base64, refused when the region changed size', () => {
    const spec = { cell: 8, n: 64, radius: 24, los: false };
    const bits = fogBits(spec);
    expect(bits.length).toBe(512);
    expect(fogSet(bits, 100)).toBe(true);
    expect(fogSet(bits, 100)).toBe(false);
    fogSet(bits, 4095);
    const back = fogDecode(spec, fogEncode(bits))!;
    expect(fogHas(back, 100) && fogHas(back, 4095) && !fogHas(back, 101)).toBe(true);
    expect(fogDecode({ ...spec, n: 32 }, fogEncode(bits))).toBeNull();
    expect(fogIndex(spec, -1, 5)).toBe(-1);
    expect(fogIndex(spec, 9, 17)).toBe(2 * 64 + 1);
  });

  it('sight: a radius outdoors; in a dungeon walls stop it', () => {
    const open = { sightClear: () => true };
    const spec = { cell: 4, n: 32, radius: 16, los: true };
    const all: number[] = [];
    seenCells({ nav: open } as never, spec, 64, 64, (i) => all.push(i));
    // A wall along x = 70: nothing east of it is seen, apart from the wall line itself.
    const walled: number[] = [];
    seenCells({ nav: { sightClear: (_a: unknown, b: { x: number }) => b.x < 71 } } as never, spec, 64, 64, (i) => walled.push(i));
    expect(walled.length).toBeLessThan(all.length);
    expect(walled.every((i) => (i % 32) * 4 < 71)).toBe(true);
    // Every seen cell is within the radius (plus half a cell), each once.
    expect(new Set(all).size).toBe(all.length);
    for (const i of all) expect(Math.hypot((i % 32) * 4 + 2 - 64, Math.floor(i / 32) * 4 + 2 - 64)).toBeLessThanOrEqual(18);
  });

  it('the party explores around itself, the host sends the new cells, and far ground stays dark', () => {
    const host = makeHost();
    const c = join(host, 'a');
    expect(fogMsgs(c)[0]?.full).toBeDefined(); // whole grids on join
    dev(c, { op: 'teleport', region: 'oljaer', x: 160, z: 100 });
    run(host, 1);
    expect(explored(host, c, 'oljaer', 160, 100)).toBe(true);
    expect(explored(host, c, 'oljaer', 160, 100 + 18)).toBe(true);
    expect(explored(host, c, 'oljaer', 160, 100 + 60)).toBe(false);
    const sent = new Set(fogMsgs(c).flatMap((m) => m.add?.oljaer ?? []));
    expect(sent.has(fogIndex(fogSpec(host.sim.region('oljaer')), 160, 100))).toBe(true);
    // Walking on reveals more, sent as it happens.
    const before = fogMsgs(c).length;
    dev(c, { op: 'teleport', region: 'oljaer', x: 160, z: 160 });
    run(host, 1);
    expect(explored(host, c, 'oljaer', 160, 160)).toBe(true);
    expect(fogMsgs(c).length).toBeGreaterThan(before);
  });

  it('in the crypt, walls hide what is behind them though it is within sight range', () => {
    const host = makeHost();
    const c = join(host, 'a');
    dev(c, { op: 'teleport', region: 'crypt', x: 33, z: 24 });
    run(host, 1);
    const w = host.sim.region('crypt');
    const spec = fogSpec(w);
    expect(spec.los).toBe(true);
    const lead = host.sim.posOf(host.sim.partyOf(c.playerId)[0]!)!;
    let inRange = 0;
    let seen = 0;
    for (let i = 0; i < spec.n * spec.n; i++) {
      const x = ((i % spec.n) + 0.5) * spec.cell;
      const z = (Math.floor(i / spec.n) + 0.5) * spec.cell;
      if (Math.hypot(x - lead.x, z - lead.z) > spec.radius - spec.cell) continue;
      inRange++;
      if (fogHas(host.sim.player(c.playerId)!.explored.crypt!, i)) seen++;
    }
    expect(seen).toBeGreaterThan(0);
    expect(seen).toBeLessThan(inRange);
  });

  it('co-op players share what either party explores', () => {
    const host = makeHost();
    const a = join(host, 'a');
    const b = join(host, 'b');
    dev(b, { op: 'teleport', region: 'oljaer', x: 60, z: 200 });
    run(host, 1);
    expect(explored(host, a, 'oljaer', 60, 200)).toBe(true);
    expect(fogMsgs(a).some((m) => (m.add?.oljaer ?? []).includes(fogIndex(fogSpec(host.sim.region('oljaer')), 60, 200)))).toBe(true);
  });

  it('is saved with the player, and kept for a player who leaves a persistent world and comes back', () => {
    const host = makeHost({ persistent: true });
    const c = join(host, 'a');
    dev(c, { op: 'teleport', region: 'oljaer', x: 160, z: 100 });
    run(host, 1);
    host.sim.player(c.playerId)!.keywords.add('mill');
    // Saved and loaded into a new world.
    const loaded = makeHost({ save: serializeSave(host.sim) as never });
    expect(fogHas(loaded.sim.player(c.playerId)!.explored.oljaer!, fogIndex(fogSpec(loaded.sim.region('oljaer')), 160, 100))).toBe(true);
    // Leave and come back: keywords and map are still there, and the map is sent whole.
    host.disconnect('a');
    expect(host.sim.player(c.playerId)).toBeDefined();
    const again = join(host, 'a');
    expect(again.playerId).toBe(c.playerId);
    expect(host.sim.player(c.playerId)!.keywords.has('mill')).toBe(true);
    const full = fogMsgs(again).find((m) => m.full)!.full!;
    const bits = fogDecode(fogSpec(host.sim.region('oljaer')), full.oljaer!)!;
    expect(fogHas(bits, fogIndex(fogSpec(host.sim.region('oljaer')), 160, 100))).toBe(true);
  });

  it('the dev reveal lifts the fog over a region and resends the grid', () => {
    const host = makeHost();
    const c = join(host, 'a');
    dev(c, { op: 'revealMap', region: 'oljaer' });
    run(host, 0.2);
    const full = fogMsgs(c).filter((m) => m.full).pop()!.full!;
    const spec = fogSpec(host.sim.region('oljaer'));
    const bits = fogDecode(spec, full.oljaer!)!;
    expect(fogHas(bits, 0) && fogHas(bits, spec.n * spec.n - 1)).toBe(true);
  });
});
