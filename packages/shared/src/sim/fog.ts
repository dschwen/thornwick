import { fogBits, fogHas, fogSet, fogSpec, seenCells } from '../world/fog';
import type { Simulation } from './simulation';

/**
 * Fog of war (DESIGN.md §15.1), twice a second on the host's network clock (so also
 * while paused): every living party member reveals what it
 * sees, for every player in the world (co-op players share what they explore). New cells
 * collect in `fogNew` for the host to send; the grids are saved with the players.
 */
export function fogSystem(sim: Simulation): void {
  if (!sim.players.size) return;
  const viewers = new Map<string, { x: number; z: number }[]>();
  for (const [e] of sim.world.store('owner')) {
    const a = sim.world.get(e, 'actor');
    const t = sim.world.get(e, 'transform');
    if (!a || a.dead || !t || !sim.regions.has(t.region)) continue;
    let list = viewers.get(t.region);
    if (!list) viewers.set(t.region, (list = []));
    list.push({ x: t.x, z: t.z });
  }
  const players = [...sim.players.values()];
  for (const [region, list] of viewers) {
    const w = sim.region(region);
    const spec = fogSpec(w);
    const grids = players.map((p) => (p.explored[region] ??= fogBits(spec)));
    const known = (i: number): boolean => grids.every((g) => fogHas(g, i));
    for (const v of list) {
      seenCells(w, spec, v.x, v.z, (i) => {
        grids.forEach((g, k) => {
          if (fogSet(g, i)) (players[k]!.fogNew[region] ??= []).push(i);
        });
      }, known);
    }
  }
}

/** Reveal a whole region for one player (dev, and tests). */
export function revealRegion(sim: Simulation, playerId: string, region: string): void {
  const p = sim.player(playerId);
  if (!p || !sim.regions.has(region)) return;
  const spec = fogSpec(sim.region(region));
  const bits = (p.explored[region] ??= fogBits(spec));
  for (let i = 0; i < spec.n * spec.n; i++) fogSet(bits, i);
  p.fogResend = true;
}
