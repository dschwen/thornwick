import type { Simulation } from './simulation';
import { goldOf, takeItems } from './items';
import { clearIntent } from './combat';
import { stopMoving } from './movement';
import { settleSchedules } from './schedule';

/**
 * Skyship ferries between shards (DESIGN.md §8.5): the player's party pays the
 * fare, the crossing takes `route.hours` of game time, and the party steps off
 * at the destination dock. The client flies the camera across the sky while it
 * loads the destination shard.
 */
export type VoyageResult = 'sailed' | 'no_route' | 'no_fare' | 'not_here' | 'in_combat';

export function sail(sim: Simulation, player: string, routeId: string): VoyageResult {
  const route = sim.db.routes.get(routeId);
  if (!route || !sim.regions.has(route.to.region)) return 'no_route';
  if (sim.player(player)?.inCombat) return 'in_combat';
  const party = sim.partyOf(player);
  // Everyone who is aboard: party members on the dock's shard near the dock.
  const aboard = party.filter((e) => {
    const t = sim.world.get(e, 'transform')!;
    return t.region === route.from.region && Math.hypot(t.x - route.from.x, t.z - route.from.z) < 40;
  });
  if (!aboard.length) return 'not_here';
  if (goldOf(sim, party) < route.fee) return 'no_fare';
  if (route.fee > 0) takeItems(sim, party, 'gold', route.fee);
  const nav = sim.region(route.to.region).nav;
  const departed = sim.minutes;
  aboard.forEach((e, i) => {
    const t = sim.world.get(e, 'transform')!;
    const p = nav.nearestWalkable(route.to.x + (i % 2) * 1.2, route.to.z + Math.floor(i / 2) * 1.2) ?? route.to;
    stopMoving(sim, e);
    clearIntent(sim, e);
    t.region = route.to.region;
    t.x = p.x;
    t.z = p.z;
    sim.markDirty(e);
  });
  sim.player(player)?.open.clear();
  sim.minutes += route.hours * 60;
  settleSchedules(sim);
  sim.emit({ k: 'voyage', player, route: route.id, from: route.from.region, to: route.to.region, departed, arrived: sim.minutes });
  sim.message(player, 'msg.voyage', { hours: route.hours });
  return 'sailed';
}
