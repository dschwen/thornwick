import { hashOf } from './space';
import type { Entity } from '../ecs';
import type { Vec2 } from '../math';
import { isMoving, requestMove } from './movement';
import type { Simulation } from './simulation';
import { conditionHolds } from './story';
import { busyTrading } from './trade';

/**
 * Resolve a schedule place: a site id, a building id (its interior), a building
 * door ("<building>.door" → outside point) or an authored usable (e.g. a bed).
 */
export function resolvePlace(sim: Simulation, region: string, id: string): Vec2 | null {
  const r = sim.region(region);
  const site = r.sites.find((s) => s.id === id);
  if (site) return { x: site.x, z: site.z };
  const b = r.buildings.find((s) => s.id === id);
  if (b) return { ...b.inside };
  const door = r.buildings.find((s) => `${s.id}.door` === id);
  if (door) return { ...door.outside };
  const e = sim.authoredIndex.get(id);
  if (e !== undefined) {
    const t = sim.world.get(e, 'transform');
    if (t && t.region === region) return { x: t.x, z: t.z };
  }
  return null;
}

function inHours(hour: number, [from, to]: [number, number]): boolean {
  return from <= to ? hour >= from && hour < to : hour >= from || hour < to;
}

/** Runs every 10 ticks: daily routines, ambient barks, time-gated placements. */
export function scheduleSystem(sim: Simulation, active: Set<string>): void {
  // Every shard keeps its own solar time: a schedule follows the local hour.
  const hours = new Map<string, number>();
  const hourIn = (region: string): number => {
    let h = hours.get(region);
    if (h === undefined) hours.set(region, (h = sim.hourIn(region)));
    return h;
  };
  for (const e of sim.world.query('schedule', 'actor', 'transform')) {
    const s = sim.world.get(e, 'schedule')!;
    const actor = sim.world.get(e, 'actor')!;
    const t = sim.world.get(e, 'transform')!;
    if (actor.dead || actor.talkingTo) continue;
    const intent = sim.world.get(e, 'intent');
    if (intent?.type === 'attack' || intent?.type === 'follow') continue;
    // A trip begun while nobody watched (§8.5): arrive once it would be over, or, if
    // the region woke first, walk the rest of the way from where the NPC stands.
    if (s.arriveAt !== undefined && s.anchor) {
      if (active.has(t.region)) {
        delete s.arriveAt;
        requestMove(sim, e, s.anchor);
        sim.markDirty(e);
        continue;
      }
      if (sim.time >= s.arriveAt) {
        delete s.arriveAt;
        t.x = s.anchor.x;
        t.z = s.anchor.z;
        actor.activity = s.entries[s.active]?.activity ?? actor.activity;
        sim.markDirty(e);
      }
      continue;
    }
    const hour = hourIn(t.region);
    // Conditional entries (ROADMAP 3) replace the plain routine while any of them holds.
    const alt = s.entries.some((x) => x.when && conditionHolds(sim, x.when));
    const usable = (x: (typeof s.entries)[number]): boolean => (alt ? !!x.when && conditionHolds(sim, x.when) : !x.when);
    let idx = -1;
    let last = -1;
    for (let i = 0; i < s.entries.length; i++) {
      if (!usable(s.entries[i]!)) continue;
      last = i;
      if (s.entries[i]!.hour <= hour) idx = i;
    }
    if (idx < 0) idx = last;
    if (idx < 0) continue;
    const entry = s.entries[idx]!;
    // With a customer at the counter, a merchant keeps to the spot until the shop's hours end.
    if (busyTrading(sim, e, entry.activity)) continue;
    if (idx !== s.active) {
      s.active = idx;
      s.anchor = resolvePlace(sim, t.region, entry.place);
      s.roamCooldown = 0;
      actor.activity = 'walking';
      if (s.anchor) {
        if (active.has(t.region)) requestMove(sim, e, s.anchor);
        else {
          // Dormant region: no path following. The NPC is there once the trip would be
          // over, at walking pace in a straight line (DESIGN.md §8.5).
          const trip = Math.hypot(s.anchor.x - t.x, s.anchor.z - t.z) / Math.max(0.5, actor.speed);
          if (trip <= 0) actor.activity = entry.activity;
          else s.arriveAt = sim.time + trip;
        }
      }
      sim.markDirty(e);
      continue;
    }
    if (!active.has(t.region) || isMoving(sim, e)) continue;
    if (actor.activity !== entry.activity) {
      actor.activity = entry.activity;
      sim.markDirty(e);
    }
    if (entry.roam > 0 && s.anchor && --s.roamCooldown <= 0) {
      s.roamCooldown = 4 + Math.floor(sim.rng.next() * 10);
      const a = sim.rng.next() * Math.PI * 2;
      const r = sim.rng.next() * entry.roam;
      requestMove(sim, e, { x: s.anchor.x + Math.cos(a) * r, z: s.anchor.z + Math.sin(a) * r });
    }
  }

  // Ambient barks near players.
  for (const e of sim.world.query('talker', 'actor', 'transform')) {
    const tk = sim.world.get(e, 'talker')!;
    const actor = sim.world.get(e, 'actor')!;
    const t = sim.world.get(e, 'transform')!;
    if (actor.dead || actor.talkingTo || !active.has(t.region) || sim.time < tk.nextBark) continue;
    // Lines under a condition (ROADMAP 3) are said only while it holds; a held one is
    // preferred, so a deed the party did gets talked about.
    const all = tk.barks[actor.activity] ?? tk.barks.any;
    if (!all?.length) continue;
    const live = all.filter((l) => typeof l === 'string' || conditionHolds(sim, l.when));
    const deeds = live.filter((l) => typeof l !== 'string');
    const lines = (deeds.length && sim.rng.next() < 0.6 ? deeds : live).map((l) => (typeof l === 'string' ? l : l.text));
    if (!lines.length) continue;
    const nearPc = hashOf(sim, t)?.query(t.x, t.z, 9).some((o) => sim.world.get(o, 'actor')?.kind === 'pc');
    if (!nearPc) continue;
    tk.nextBark = sim.time + 25 + sim.rng.next() * 35;
    sim.emit({ k: 'say', region: t.region, id: e, text: sim.rng.pick(lines) });
  }

  // Time-gated placements (e.g. night-blooming flowers) appear and vanish.
  for (const [e, a] of sim.world.store('authored')) {
    const tr = sim.world.get(e, 'transform');
    if (!a.hours || !tr) continue;
    const visible = inHours(hourIn(tr.region), a.hours);
    const hidden = sim.world.has(e, 'hidden');
    if (visible && hidden) {
      sim.world.remove(e, 'hidden');
      sim.markDirty(e);
    } else if (!visible && !hidden) {
      sim.world.add(e, 'hidden', true);
      sim.markDirty(e);
    }
  }
}

/** After a time skip (rest), put every scheduled NPC where they should be now. */
export function settleSchedules(sim: Simulation): void {
  for (const e of sim.world.query('schedule')) {
    const s = sim.world.get(e, 'schedule')!;
    s.active = -1;
  }
  scheduleSystem(sim, new Set());
}

export function scheduledAt(sim: Simulation, e: Entity): string | null {
  const s = sim.world.get(e, 'schedule');
  return s && s.active >= 0 ? s.entries[s.active]!.activity : null;
}
