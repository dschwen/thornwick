import { hashOf, levelOfSpace, navOf, regionOfSpace, sameSpace, spaceOf } from './space';
import type { Entity } from '../ecs';
import { angleLerp, type Vec2 } from '../math';
import { DOOR_CLOSED, DOOR_LOCKED, NavGrid } from '../world/navgrid';
import { effectMods } from './combat';
import { encumbrance } from './items';
import type { Formation } from './commands';
import type { Simulation } from './simulation';
import { doorAtCell, setDoorNav } from './spawn';

/** Queue a path request; it is computed within the per-tick A* budget. */
export function requestMove(sim: Simulation, e: Entity, goal: Vec2, speedCap?: number, queue = false): void {
  const m = sim.world.get(e, 'mover');
  if (!m) return;
  const busy = m.index < m.path.length || m.pending !== null;
  if (queue && busy) {
    if ((m.queue ??= []).length < 16) m.queue.push({ x: goal.x, z: goal.z, ...(speedCap !== undefined ? { cap: speedCap } : {}) });
    return;
  }
  if (!queue) delete m.queue;
  if (m.pending === null) sim.pathQueue.push(e);
  m.pending = { x: goal.x, z: goal.z };
  if (speedCap !== undefined) m.speedCap = speedCap;
  else delete m.speedCap;
}

export function stopMoving(sim: Simulation, e: Entity): void {
  const m = sim.world.get(e, 'mover');
  if (!m) return;
  const wasMoving = m.index < m.path.length || m.pending !== null;
  m.path = [];
  m.index = 0;
  m.pending = null;
  delete m.queue;
  if (wasMoving) sim.markDirty(e);
}

export function isMoving(sim: Simulation, e: Entity): boolean {
  const m = sim.world.get(e, 'mover');
  return !!m && (m.index < m.path.length || m.pending !== null);
}

export function processPathQueue(sim: Simulation, budget: number): void {
  let n = 0;
  while (n < budget && sim.pathQueue.length) {
    const e = sim.pathQueue.shift()!;
    const m = sim.world.get(e, 'mover');
    const t = sim.world.get(e, 'transform');
    if (!m || !t || !m.pending) continue;
    const nav = navOf(sim, t);
    // Big creatures keep their clearance from walls and cannot use narrow gaps.
    const need = NavGrid.needFor(sim.world.get(e, 'actor')?.radius ?? 0);
    const goal = nav.walkable(m.pending.x, m.pending.z, true, need) ? m.pending : nav.nearestWalkable(m.pending.x, m.pending.z, 6 + need, need);
    m.pending = null;
    n++;
    const path = goal ? nav.findPath(t, goal, undefined, need) : null;
    m.path = path ?? [];
    m.index = 0;
    if (!path) {
      const owner = sim.world.get(e, 'owner');
      if (owner && sim.world.get(e, 'intent')?.manual) sim.message(owner.playerId, 'msg.no_path', { name: sim.world.get(e, 'actor')!.name });
    }
    sim.markDirty(e);
  }
}

export function effectiveSpeed(sim: Simulation, e: Entity): number {
  const a = sim.world.get(e, 'actor')!;
  if (a.dead) return 0;
  let s = a.speed * effectMods(sim, e).speedMul;
  // Carrying too much (DESIGN.md §8.4): burdened characters slow down, overloaded ones crawl.
  if (a.kind === 'pc') {
    const enc = encumbrance(sim, e);
    if (enc === 'burdened') s *= 0.55;
    else if (enc === 'overloaded') s *= 0.2;
  }
  return s;
}

export function movementSystem(sim: Simulation, dt: number, active: Set<string>): void {
  for (const e of sim.world.query('mover', 'transform', 'actor')) {
    const m = sim.world.get(e, 'mover')!;
    if (m.index >= m.path.length) continue;
    const t = sim.world.get(e, 'transform')!;
    if (!active.has(t.region)) continue;
    const nav = navOf(sim, t);
    let budget = Math.min(effectiveSpeed(sim, e), m.speedCap ?? Infinity) * dt;
    let desiredYaw = t.yaw;
    while (budget > 0 && m.index < m.path.length) {
      const wp = m.path[m.index]!;
      const dx = wp.x - t.x;
      const dz = wp.z - t.z;
      const d = Math.sqrt(dx * dx + dz * dz);
      if (d > 1e-4) desiredYaw = Math.atan2(dx, dz);
      const stepLen = Math.min(d, budget);
      const nx = d > 1e-6 ? t.x + (dx / d) * stepLen : wp.x;
      const nz = d > 1e-6 ? t.z + (dz / d) * stepLen : wp.z;
      // Doors on the way are opened automatically; locked ones stop the walker.
      const ahead = { x: t.x + (d > 1e-6 ? (dx / d) * Math.min(d, 0.8) : 0), z: t.z + (d > 1e-6 ? (dz / d) * Math.min(d, 0.8) : 0) };
      const doorState = nav.doorAt(ahead.x, ahead.z);
      if (doorState === DOOR_CLOSED) {
        const door = doorAtCell(sim, t.region, ahead.x, ahead.z);
        if (door !== undefined) openDoor(sim, door, true);
      } else if (doorState === DOOR_LOCKED) {
        stopMoving(sim, e);
        const owner = sim.world.get(e, 'owner');
        if (owner) sim.message(owner.playerId, 'msg.locked');
        break;
      }
      t.x = nx;
      t.z = nz;
      budget -= stepLen;
      if (stepLen >= d - 1e-6) m.index++;
    }
    t.yaw = angleLerp(t.yaw, desiredYaw, 0.35);
    if (m.index >= m.path.length) {
      m.path = [];
      m.index = 0;
      // Arrived: walk on to the next queued waypoint, if any.
      const next = m.queue?.shift();
      if (next) {
        if (!m.queue!.length) delete m.queue;
        const rest = m.queue;
        requestMove(sim, e, next, next.cap, true);
        m.queue = rest;
      }
    }
    sim.markDirty(e);
  }
}

export function openDoor(sim: Simulation, door: Entity, open: boolean): boolean {
  const u = sim.world.get(door, 'usable');
  if (!u || u.kind !== 'door') return false;
  if (u.locked && open) return false;
  if (u.open === open) return true;
  // Don't close a door on someone standing in it.
  const t = sim.world.get(door, 'transform')!;
  if (!open) {
    for (const e of hashOf(sim, t)?.query(t.x, t.z, 0.9 + u.radius) ?? []) if (!sim.world.get(e, 'actor')?.dead) return false;
  }
  u.open = open;
  setDoorNav(sim, door);
  sim.emit({ k: 'sound', region: t.region, s: open ? 'door_open' : 'door_close', x: t.x, z: t.z });
  sim.markDirty(door);
  return true;
}

/** Agent separation using the per-region spatial hash. */
export function separationSystem(sim: Simulation, active: Set<string>): void {
  for (const [space, hash] of sim.hashes) {
    if (!active.has(regionOfSpace(space))) continue;
    const nav = navOf(sim, { region: regionOfSpace(space), level: levelOfSpace(space) });
    for (const e of sim.world.query('actor', 'transform')) {
      const a = sim.world.get(e, 'transform')!;
      if (spaceOf(a) !== space) continue;
      const aa = sim.world.get(e, 'actor')!;
      if (aa.dead) continue;
      for (const o of hash.query(a.x, a.z, 1.2)) {
        if (o <= e) continue;
        const oa = sim.world.get(o, 'actor')!;
        if (oa.dead) continue;
        const b = sim.world.get(o, 'transform')!;
        const minD = aa.radius + oa.radius;
        const dx = b.x - a.x;
        const dz = b.z - a.z;
        const d2 = dx * dx + dz * dz;
        if (d2 >= minD * minD) continue;
        const d = Math.sqrt(d2);
        const nx = d > 1e-6 ? dx / d : 1;
        const nz = d > 1e-6 ? dz / d : 0;
        const push = (minD - d) * 0.5;
        if (nav.walkable(a.x - nx * push, a.z - nz * push, true)) {
          a.x -= nx * push;
          a.z -= nz * push;
          sim.markDirty(e);
        }
        if (nav.walkable(b.x + nx * push, b.z + nz * push, true)) {
          b.x += nx * push;
          b.z += nz * push;
          sim.markDirty(o);
        }
      }
    }
  }
}

/** Formation slot offsets (right, back) in metres for member i. */
export function formationSlot(f: Formation, i: number): [number, number] {
  if (i === 0) return [0, 0];
  switch (f) {
    case 'line':
      return [(i % 2 === 1 ? -1 : 1) * Math.ceil(i / 2) * 1.3, 0];
    case 'column':
      return [0, i * 1.3];
    case 'wedge':
      return [(i % 2 === 1 ? -1 : 1) * Math.ceil(i / 2) * 1.1, Math.ceil(i / 2) * 1.1];
    case 'loose':
      return [((i * 37) % 7) / 2 - 1.5, 1 + ((i * 53) % 5) * 0.6];
    case 'v':
    default: {
      const row = Math.floor((i + 1) / 2);
      return [(i % 2 === 1 ? -1 : 1) * 1.2, row * 1.4];
    }
  }
}

/** Move several actors to a target in formation. `facing` overrides travel direction (right-drag). */
export function moveGroup(sim: Simulation, ids: Entity[], target: Vec2, formation: Formation, facing?: number, queue = false): void {
  if (!ids.length) return;
  const t0 = sim.world.get(ids[0]!, 'transform')!;
  // Only those in the leader's space walk together (others are on another floor).
  ids = ids.filter((id) => sameSpace(sim.world.get(id, 'transform')!, t0));
  let cx = 0;
  let cz = 0;
  for (const id of ids) {
    const t = sim.world.get(id, 'transform')!;
    cx += t.x;
    cz += t.z;
  }
  cx /= ids.length;
  cz /= ids.length;
  let fx: number;
  let fz: number;
  if (facing !== undefined && Number.isFinite(facing)) {
    fx = Math.sin(facing);
    fz = Math.cos(facing);
  } else {
    fx = target.x - cx;
    fz = target.z - cz;
    const fl = Math.sqrt(fx * fx + fz * fz);
    if (fl < 1e-3) {
      fx = 0;
      fz = 1;
    } else {
      fx /= fl;
      fz /= fl;
    }
  }
  const rx = fz;
  const rz = -fx;
  const nav = navOf(sim, t0);
  // Keep formation: everyone walks at the pace of the slowest living member.
  let cap = Infinity;
  if (ids.length > 1) for (const id of ids) if (sim.world.get(id, 'actor') && !sim.world.get(id, 'actor')!.dead) cap = Math.min(cap, effectiveSpeed(sim, id));
  ids.forEach((id, i) => {
    const [side, back] = formationSlot(formation, i);
    const px = target.x + rx * side - fx * back;
    const pz = target.z + rz * side - fz * back;
    const slot = (nav.walkable(px, pz) ? { x: px, z: pz } : null) ?? nav.nearestWalkable(px, pz) ?? nav.nearestWalkable(target.x, target.z);
    if (slot) requestMove(sim, id, slot, Number.isFinite(cap) && cap > 0 ? cap : undefined, queue);
  });
}
