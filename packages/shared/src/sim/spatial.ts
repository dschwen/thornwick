import type { Entity } from '../ecs';

/** Uniform-grid spatial hash for neighbour queries (separation, targeting, interest). */
export class SpatialHash {
  private readonly cells = new Map<number, { e: Entity; x: number; z: number }[]>();

  constructor(readonly cell: number) {}

  private key(cx: number, cz: number): number {
    return (cx + 4096) * 8192 + (cz + 4096);
  }

  clear(): void {
    this.cells.clear();
  }

  insert(e: Entity, x: number, z: number): void {
    const k = this.key(Math.floor(x / this.cell), Math.floor(z / this.cell));
    let list = this.cells.get(k);
    if (!list) {
      list = [];
      this.cells.set(k, list);
    }
    list.push({ e, x, z });
  }

  /** Entities within radius r of (x, z), in deterministic insertion order. */
  query(x: number, z: number, r: number): Entity[] {
    const out: Entity[] = [];
    const c0x = Math.floor((x - r) / this.cell);
    const c1x = Math.floor((x + r) / this.cell);
    const c0z = Math.floor((z - r) / this.cell);
    const c1z = Math.floor((z + r) / this.cell);
    for (let cz = c0z; cz <= c1z; cz++) {
      for (let cx = c0x; cx <= c1x; cx++) {
        const list = this.cells.get(this.key(cx, cz));
        if (!list) continue;
        for (const it of list) {
          const dx = it.x - x;
          const dz = it.z - z;
          if (dx * dx + dz * dz <= r * r) out.push(it.e);
        }
      }
    }
    return out.sort((a, b) => a - b);
  }
}
