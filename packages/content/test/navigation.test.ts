import { describe, expect, it } from 'vitest';
import { doorFootprint, formationSlot, navAt, openDoor, type Entity, type Formation } from '@world/shared';
import { authored, join, makeHost, run, until } from './helpers';

// DESIGN.md §9.2 and §9.3, checked by behaviour.
describe('navigation (DESIGN.md §9)', () => {
  it('blockers sit on the dynamic layer: stacked counts, moved crates free their old cell', () => {
    const host = makeHost();
    const c = join(host, 'a');
    const sim = host.sim;
    const nav = navAt(sim.region('aumen'), undefined);
    const crate = authored(sim, 'dock_crate1');
    const t = sim.world.get(crate, 'transform')!;
    const [x0, z0] = [t.x, t.z];
    expect(nav.walkable(x0, z0)).toBe(false);
    expect(nav.staticWalkable(x0, z0)).toBe(true); // the static layer knows nothing of blockers
    // Two blockers on one cell: lifting one still leaves it blocked.
    nav.addDynamic(x0, z0, 1);
    nav.addDynamic(x0, z0, -1);
    expect(nav.walkable(x0, z0)).toBe(false);
    // A path across the cell routes around it.
    const path = nav.findPath({ x: x0 - 3, z: z0 }, { x: x0 + 3, z: z0 })!;
    expect(path).toBeTruthy();
    for (const p of path) expect(Math.floor(p.x) === Math.floor(x0) && Math.floor(p.z) === Math.floor(z0)).toBe(false);
    // Moving the crate (the editor's move, same as a push) carries its block along.
    c.cmd({ t: 'dev', op: { op: 'moveEntity', id: crate, x: x0 - 2, z: z0 } } as never);
    run(host, 0.1);
    expect(nav.walkable(x0, z0)).toBe(true);
    expect(nav.walkable(x0 - 2, z0)).toBe(false);
  });

  it('a door will not close on someone standing in it; a wide gate seals its whole opening', () => {
    const host = makeHost();
    const c = join(host, 'a');
    const sim = host.sim;
    const door = authored(sim, 'tavern.door');
    const dt = sim.world.get(door, 'transform')!;
    expect(openDoor(sim, door, true)).toBe(true);
    const lead = sim.partyOf(c.playerId)[0]!;
    c.cmd({ t: 'dev', op: { op: 'teleport', region: 'oljaer', x: dt.x, z: dt.z } } as never);
    run(host, 0.2);
    const here = sim.partyOf(c.playerId).find((e) => Math.hypot(sim.world.get(e, 'transform')!.x - dt.x, sim.world.get(e, 'transform')!.z - dt.z) < 1);
    expect(here ?? lead).toBeTruthy();
    expect(openDoor(sim, door, false)).toBe(false);
    expect(sim.world.get(door, 'usable')!.open).toBe(true);
    c.cmd({ t: 'dev', op: { op: 'teleport', region: 'oljaer', x: dt.x, z: dt.z - 8 } } as never);
    run(host, 0.2);
    expect(openDoor(sim, door, false)).toBe(true);

    // The crypt gate (radius 1.2) blocks every cell of its footprint, not only its centre.
    const gate = authored(sim, 'crypt_gate');
    const gt = sim.world.get(gate, 'transform')!;
    const gnav = navAt(sim.region(gt.region), gt.level);
    const cells = doorFootprint(gt.x, gt.z, sim.world.get(gate, 'usable')!.radius);
    expect(cells.length).toBeGreaterThan(1);
    for (const p of cells) expect(gnav.walkable(p.x, p.z)).toBe(false);
  });

  it('each formation has its shape and faces the travel or drag direction', () => {
    const host = makeHost();
    const c = join(host, 'a');
    const sim = host.sim;
    const party = sim.partyOf(c.playerId);
    const at = (e: Entity) => sim.world.get(e, 'transform')!;
    const arrived = () => party.every((e) => { const m = sim.world.get(e, 'mover')!; return m.index >= m.path.length && m.pending === null; });
    // Offsets of each member from the leader, in the formation's (right, back) frame.
    const frame = (facing: number) => {
      const fx = Math.sin(facing);
      const fz = Math.cos(facing);
      const l = at(party[0]!);
      return party.map((e) => {
        const dx = at(e).x - l.x;
        const dz = at(e).z - l.z;
        return [dx * fz - dz * fx, -(dx * fx + dz * fz)] as [number, number];
      });
    };
    let x = 150;
    for (const [f, facing] of [['v', 0], ['line', Math.PI / 2], ['column', 0], ['wedge', Math.PI], ['loose', 0]] as [Formation, number][]) {
      x = x === 150 ? 158 : 150;
      c.cmd({ t: 'move', ids: party, x, z: 125, formation: f, facing });
      run(host, 0.2);
      expect(until(host, arrived, 30), f).toBe(true);
      run(host, 0.5);
      const got = frame(facing);
      party.forEach((_, i) => {
        const [side, back] = formationSlot(f, i);
        expect(Math.abs(got[i]![0] - side), `${f} #${i} side`).toBeLessThan(0.7);
        expect(Math.abs(got[i]![1] - back), `${f} #${i} back`).toBeLessThan(0.7);
      });
    }
    // The chosen formation sticks for later moves.
    expect(sim.player(c.playerId)!.formation).toBe('loose');
    // Line: everyone abreast; column: everyone behind the leader.
    expect(new Set([1, 2, 3].map((i) => formationSlot('line', i)[1])).size).toBe(1);
    expect([1, 2, 3].every((i) => formationSlot('column', i)[0] === 0)).toBe(true);
  });

  it('crowds separate: actors dropped on one spot spread to their radii', () => {
    const host = makeHost();
    const c = join(host, 'a');
    const sim = host.sim;
    const party = sim.partyOf(c.playerId);
    for (const e of party) Object.assign(sim.world.get(e, 'transform')!, { x: 150, z: 125 });
    run(host, 1);
    for (let i = 0; i < party.length; i++) {
      for (let j = i + 1; j < party.length; j++) {
        const a = sim.world.get(party[i]!, 'transform')!;
        const b = sim.world.get(party[j]!, 'transform')!;
        const r = sim.world.get(party[i]!, 'actor')!.radius + sim.world.get(party[j]!, 'actor')!.radius;
        expect(Math.hypot(a.x - b.x, a.z - b.z)).toBeGreaterThan(r * 0.8);
      }
    }
  });
});
