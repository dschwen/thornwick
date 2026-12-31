import type { PropInstance, StaticWorld } from './worldgen';

/**
 * Felling trees (DESIGN.md §8.1): static scenery that becomes dynamic. A felled tree is
 * a flag `felled:<region>:<prop index>` (the minute it fell), so it is saved, replicated
 * through the journal and re-applied whenever the region's static world is built: the
 * trunk's nav cells open and the client draws a stump.
 */
export const felledFlag = (region: string, index: number): string => `felled:${region}:${index}`;

export const isTree = (p: PropInstance): boolean => p.kind === 'oak' || p.kind === 'pine';

/** Nav footprint of a tree trunk (as valley and shard generators block it). */
const TRUNK = 0.45;

/** Fell prop `index`; false if it is not a standing tree. */
export function fellTree(w: StaticWorld, index: number): boolean {
  const p = w.props[index];
  if (!p || !isTree(p) || p.felled) return false;
  p.felled = true;
  const r = TRUNK;
  for (let cz = Math.floor(p.z - r); cz <= Math.floor(p.z + r); cz++)
    for (let cx = Math.floor(p.x - r); cx <= Math.floor(p.x + r); cx++) {
      const dx = cx + 0.5 - p.x;
      const dz = cz + 0.5 - p.z;
      if (dx * dx + dz * dz <= r * r && w.nav.inside(cx, cz)) w.nav.setBlocked(cx, cz, false);
    }
  return true;
}

/** Apply every `felled:` flag for this region; returns the indices newly felled. */
export function applyFelled(w: StaticWorld, flags: Record<string, unknown>): number[] {
  const prefix = `felled:${w.region}:`;
  const out: number[] = [];
  for (const k of Object.keys(flags)) {
    if (!k.startsWith(prefix) || flags[k] === undefined || flags[k] === false) continue;
    const i = Number(k.slice(prefix.length));
    if (Number.isInteger(i) && fellTree(w, i)) out.push(i);
  }
  return out;
}

/** The standing tree nearest (x, z) within `within` metres, as a prop index. */
export function treeAt(w: StaticWorld, x: number, z: number, within = 1.5): number | null {
  let best: number | null = null;
  let bd = within * within;
  w.props.forEach((p, i) => {
    if (!isTree(p) || p.felled) return;
    const d = (p.x - x) ** 2 + (p.z - z) ** 2;
    if (d <= bd) {
      bd = d;
      best = i;
    }
  });
  return best;
}
