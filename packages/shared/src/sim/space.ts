import type { Transform } from '../components';
import { navAt } from '../world/worldgen';
import type { NavGrid } from '../world/navgrid';
import type { Simulation } from './simulation';
import type { SpatialHash } from './spatial';

/**
 * Spaces (DESIGN.md §8.6): a region's ground or one of its upper nav layers. Things
 * meet, see, path and collide only within one space; `region#level` keys the space.
 */
export const spaceOf = (t: Pick<Transform, 'region' | 'level'>): string => (t.level ? `${t.region}#${t.level}` : t.region);

export const sameSpace = (a: Pick<Transform, 'region' | 'level'>, b: Pick<Transform, 'region' | 'level'>): boolean => a.region === b.region && (a.level ?? 0) === (b.level ?? 0);

/** Region id of a space key. */
export const regionOfSpace = (key: string): string => key.split('#', 1)[0]!;

export const levelOfSpace = (key: string): number => Number(key.split('#')[1] ?? 0);

export function navOf(sim: Simulation, t: Pick<Transform, 'region' | 'level'>): NavGrid {
  return navAt(sim.region(t.region), t.level);
}

export function hashOf(sim: Simulation, t: Pick<Transform, 'region' | 'level'>): SpatialHash | undefined {
  return sim.hashes.get(spaceOf(t));
}
