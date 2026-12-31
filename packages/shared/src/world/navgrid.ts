import type { Vec2 } from '../math';
import type { Terrain } from './terrain';

const SQRT2 = Math.SQRT2;
const DIRS: ReadonlyArray<readonly [number, number, number]> = [
  [1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1],
  [1, 1, SQRT2], [1, -1, SQRT2], [-1, 1, SQRT2], [-1, -1, SQRT2],
];

/**
 * Walkability grid (1 m cells) with A* + string-pulling.
 *
 * A grid (rather than a Recast navmesh) is deliberate for the simulation layer:
 * it is deterministic, trivially serialisable, cheap to patch at runtime (doors,
 * barricades, dropped crates) and identical on server and client. See DESIGN.md §8.
 */
export const DOOR_NONE = 0;
export const DOOR_CLOSED = 1;
export const DOOR_LOCKED = 2;
export const DOOR_OPEN = 3;

export class NavGrid {
  /** Static obstacles (terrain, walls, trees). */
  readonly blocked: Uint8Array;
  /** Dynamic obstacle counters (closed doors, crates, solid furniture). */
  readonly dyn: Uint8Array;
  /** Door state per cell (DOOR_*). Closed-unlocked doors are pathable: agents open them. */
  readonly door: Uint8Array;
  // Reusable A* buffers (generation-stamped so we never clear them).
  private readonly g: Float32Array;
  private readonly came: Int32Array;
  private readonly stamp: Uint32Array;
  private readonly closed: Uint32Array;
  private gen = 0;

  constructor(readonly width: number, readonly height: number) {
    const n = width * height;
    this.blocked = new Uint8Array(n);
    this.dyn = new Uint8Array(n);
    this.door = new Uint8Array(n);
    this.g = new Float32Array(n);
    this.came = new Int32Array(n);
    this.stamp = new Uint32Array(n);
    this.closed = new Uint32Array(n);
  }

  static fromTerrain(terrain: Terrain, maxStep = 0.9): NavGrid {
    const grid = new NavGrid(terrain.size, terrain.size);
    for (let z = 0; z < terrain.size; z++) {
      for (let x = 0; x < terrain.size; x++) {
        const a = terrain.vertex(x, z);
        const b = terrain.vertex(x + 1, z);
        const c = terrain.vertex(x, z + 1);
        const d = terrain.vertex(x + 1, z + 1);
        const lo = Math.min(a, b, c, d);
        const hi = Math.max(a, b, c, d);
        if (lo < terrain.waterLevel + 0.15 || hi - lo > maxStep) grid.blocked[z * grid.width + x] = 1;
      }
    }
    return grid;
  }

  inside(cx: number, cz: number): boolean {
    return cx >= 0 && cz >= 0 && cx < this.width && cz < this.height;
  }

  walkableCell(cx: number, cz: number, doors = false): boolean {
    if (!this.inside(cx, cz)) return false;
    const i = cz * this.width + cx;
    if (this.blocked[i] !== 0) return false;
    if (this.dyn[i] === 0) return true;
    return doors && this.door[i] === DOOR_CLOSED;
  }

  walkable(x: number, z: number, doors = false): boolean {
    return this.walkableCell(Math.floor(x), Math.floor(z), doors);
  }

  /** Static-only walkability (ignores doors and dynamic blockers). */
  staticWalkable(x: number, z: number): boolean {
    const cx = Math.floor(x);
    const cz = Math.floor(z);
    return this.inside(cx, cz) && this.blocked[cz * this.width + cx] === 0;
  }

  addDynamic(x: number, z: number, delta: number): void {
    const cx = Math.floor(x);
    const cz = Math.floor(z);
    if (!this.inside(cx, cz)) return;
    const i = cz * this.width + cx;
    this.dyn[i] = Math.max(0, this.dyn[i]! + delta);
  }

  setDoor(x: number, z: number, state: number): void {
    const cx = Math.floor(x);
    const cz = Math.floor(z);
    if (!this.inside(cx, cz)) return;
    const i = cz * this.width + cx;
    const wasBlocking = this.door[i] === DOOR_CLOSED || this.door[i] === DOOR_LOCKED;
    const blocking = state === DOOR_CLOSED || state === DOOR_LOCKED;
    if (wasBlocking !== blocking) this.dyn[i] = Math.max(0, this.dyn[i]! + (blocking ? 1 : -1));
    this.door[i] = state;
  }

  doorAt(x: number, z: number): number {
    const cx = Math.floor(x);
    const cz = Math.floor(z);
    return this.inside(cx, cz) ? this.door[cz * this.width + cx]! : DOOR_NONE;
  }

  blockCircle(x: number, z: number, r: number): void {
    const x0 = Math.floor(x - r);
    const x1 = Math.floor(x + r);
    const z0 = Math.floor(z - r);
    const z1 = Math.floor(z + r);
    for (let cz = z0; cz <= z1; cz++) {
      for (let cx = x0; cx <= x1; cx++) {
        if (!this.inside(cx, cz)) continue;
        const dx = cx + 0.5 - x;
        const dz = cz + 0.5 - z;
        if (dx * dx + dz * dz <= r * r) this.blocked[cz * this.width + cx] = 1;
      }
    }
  }

  /** Block an axis-aligned rectangle given by centre and half extents. */
  blockRect(cx: number, cz: number, hx: number, hz: number): void {
    for (let z = Math.floor(cz - hz); z < Math.ceil(cz + hz); z++) {
      for (let x = Math.floor(cx - hx); x < Math.ceil(cx + hx); x++) {
        if (this.inside(x, z)) this.blocked[z * this.width + x] = 1;
      }
    }
  }

  /** Nearest walkable cell centre within `maxR` cells, searching rings outward. */
  nearestWalkable(x: number, z: number, maxR = 12): Vec2 | null {
    const cx = Math.floor(x);
    const cz = Math.floor(z);
    if (this.walkableCell(cx, cz)) return { x, z };
    for (let r = 1; r <= maxR; r++) {
      let best: Vec2 | null = null;
      let bestD = Infinity;
      for (let dz = -r; dz <= r; dz++) {
        for (let dx = -r; dx <= r; dx++) {
          if (Math.max(Math.abs(dx), Math.abs(dz)) !== r) continue;
          if (!this.walkableCell(cx + dx, cz + dz)) continue;
          const px = cx + dx + 0.5;
          const pz = cz + dz + 0.5;
          const d = (px - x) * (px - x) + (pz - z) * (pz - z);
          if (d < bestD) {
            bestD = d;
            best = { x: px, z: pz };
          }
        }
      }
      if (best) return best;
    }
    return null;
  }

  /** True if a straight segment stays on walkable cells (sampled every 0.25 m, with corner checks). */
  lineWalkable(a: Vec2, b: Vec2, doors = false): boolean {
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const len = Math.sqrt(dx * dx + dz * dz);
    const steps = Math.max(1, Math.ceil(len / 0.25));
    let pcx = Math.floor(a.x);
    let pcz = Math.floor(a.z);
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      const cx = Math.floor(a.x + dx * t);
      const cz = Math.floor(a.z + dz * t);
      if (!this.walkableCell(cx, cz, doors)) return false;
      // Diagonal step: both orthogonal neighbours must be open (no corner cutting).
      if (cx !== pcx && cz !== pcz && (!this.walkableCell(pcx, cz, doors) || !this.walkableCell(cx, pcz, doors))) return false;
      pcx = cx;
      pcz = cz;
    }
    return true;
  }

  /**
   * A* from `start` to `goal` (world coordinates). Returns smoothed waypoints
   * excluding the start, or null when unreachable. `maxNodes` bounds CPU per call.
   */
  findPath(start: Vec2, goal: Vec2, maxNodes = 40000): Vec2[] | null {
    const sx = Math.floor(start.x);
    const sz = Math.floor(start.z);
    const gx = Math.floor(goal.x);
    const gz = Math.floor(goal.z);
    if (!this.walkableCell(gx, gz, true)) return null;
    if (!this.inside(sx, sz)) return null;
    if (sx === gx && sz === gz) return [{ x: goal.x, z: goal.z }];
    if (this.lineWalkable(start, goal, true)) return [{ x: goal.x, z: goal.z }];

    const w = this.width;
    const gen = ++this.gen;
    const startIdx = sz * w + sx;
    const goalIdx = gz * w + gx;
    const heap = new MinHeap();
    const h = (x: number, z: number): number => {
      const ax = Math.abs(x - gx);
      const az = Math.abs(z - gz);
      return Math.max(ax, az) + (SQRT2 - 1) * Math.min(ax, az);
    };
    this.stamp[startIdx] = gen;
    this.g[startIdx] = 0;
    this.came[startIdx] = -1;
    heap.push(startIdx, h(sx, sz));
    let expanded = 0;
    let found = false;

    while (heap.size > 0) {
      const cur = heap.pop();
      if (this.closed[cur] === gen) continue;
      this.closed[cur] = gen;
      if (cur === goalIdx) {
        found = true;
        break;
      }
      if (++expanded > maxNodes) break;
      const cx = cur % w;
      const cz = (cur - cx) / w;
      const cg = this.g[cur]!;
      for (const [dx, dz, cost] of DIRS) {
        const nx = cx + dx;
        const nz = cz + dz;
        // Start cell may be blocked (agent got pushed); neighbours may not.
        if (!this.walkableCell(nx, nz, true)) continue;
        if (dx !== 0 && dz !== 0 && (!this.walkableCell(cx + dx, cz) || !this.walkableCell(cx, cz + dz))) continue;
        const ni = nz * w + nx;
        if (this.closed[ni] === gen) continue;
        const ng = cg + cost + (this.door[ni] === DOOR_CLOSED ? 2 : 0);
        if (this.stamp[ni] !== gen || ng < this.g[ni]!) {
          this.stamp[ni] = gen;
          this.g[ni] = ng;
          this.came[ni] = cur;
          heap.push(ni, ng + h(nx, nz));
        }
      }
    }
    if (!found) return null;

    const cells: Vec2[] = [];
    for (let i = goalIdx; i !== -1; i = this.came[i]!) {
      const x = i % w;
      cells.push({ x: x + 0.5, z: (i - x) / w + 0.5 });
    }
    cells.reverse();
    cells[cells.length - 1] = { x: goal.x, z: goal.z };
    return this.smooth(start, cells);
  }

  /** Greedy string pulling: skip waypoints that have line of sight. */
  private smooth(start: Vec2, cells: Vec2[]): Vec2[] {
    const out: Vec2[] = [];
    let anchor = start;
    let i = 0;
    while (i < cells.length) {
      let far = i;
      for (let j = cells.length - 1; j > i; j--) {
        if (this.lineWalkable(anchor, cells[j]!, true)) {
          far = j;
          break;
        }
      }
      out.push(cells[far]!);
      anchor = cells[far]!;
      i = far + 1;
    }
    return out;
  }
}

/** Binary min-heap of (node, priority). */
class MinHeap {
  private nodes: number[] = [];
  private prio: number[] = [];

  get size(): number {
    return this.nodes.length;
  }

  push(node: number, p: number): void {
    const n = this.nodes;
    const q = this.prio;
    let i = n.length;
    n.push(node);
    q.push(p);
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (q[parent]! <= p) break;
      n[i] = n[parent]!;
      q[i] = q[parent]!;
      i = parent;
    }
    n[i] = node;
    q[i] = p;
  }

  pop(): number {
    const n = this.nodes;
    const q = this.prio;
    const top = n[0]!;
    const lastN = n.pop()!;
    const lastP = q.pop()!;
    const len = n.length;
    if (len > 0) {
      let i = 0;
      for (;;) {
        const l = i * 2 + 1;
        if (l >= len) break;
        const r = l + 1;
        const c = r < len && q[r]! < q[l]! ? r : l;
        if (q[c]! >= lastP) break;
        n[i] = n[c]!;
        q[i] = q[c]!;
        i = c;
      }
      n[i] = lastN;
      q[i] = lastP;
    }
    return top;
  }
}
