import type { Vec2 } from '../math';
import { Hierarchy } from './hpa';
import type { Terrain } from './terrain';

const SQRT2 = Math.SQRT2;
/** Paths longer than this (octile cells) use the cluster hierarchy (DESIGN.md §9.2). */
export const HPA_MIN_DISTANCE = 48;
/** Clearance is stored up to this many cells. */
const CLEARANCE_CAP = 8;
export const DIRS: ReadonlyArray<readonly [number, number, number]> = [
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
  /**
   * Cells that block sight: building and dungeon walls. Trees, rocks, counters and water
   * block walking but not reaching across. Not part of the world hash (derived from the
   * same walls the hash covers).
   */
  readonly opaque: Uint8Array;
  // Reusable A* buffers (generation-stamped so we never clear them).
  private readonly g: Float32Array;
  private readonly came: Int32Array;
  private readonly stamp: Uint32Array;
  private readonly closed: Uint32Array;
  private gen = 0;
  /** Chebyshev distance (cells) to the nearest static obstacle or map edge; lazy. */
  private clr: Uint8Array | null = null;
  private hier: Hierarchy | null = null;
  /** Bumped whenever static or dynamic walkability changes (for callers' caches). */
  version = 0;
  /** Octile distance above which `findPath` uses the hierarchy (Infinity = always flat A*). */
  hpaMinDistance = HPA_MIN_DISTANCE;

  constructor(readonly width: number, readonly height: number) {
    const n = width * height;
    this.blocked = new Uint8Array(n);
    this.dyn = new Uint8Array(n);
    this.door = new Uint8Array(n);
    this.opaque = new Uint8Array(n);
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
        // Keep a step back from a shard's edge: nobody walks off into the sky.
        else if (terrain.island && !terrain.onShard(x + 0.5, z + 0.5, 1.5)) grid.blocked[z * grid.width + x] = 1;
      }
    }
    return grid;
  }

  /**
   * Cells of margin a creature of `radius` metres needs around its centre cell:
   * 0 for anything up to a normal person, 1 for ogre-sized creatures (3×3 cells), …
   */
  static needFor(radius: number): number {
    return Math.max(0, Math.ceil(radius - 0.5 - 1e-6));
  }

  /** Set or clear a static obstacle cell. Use this rather than writing `blocked` directly. */
  setBlocked(cx: number, cz: number, block: boolean): void {
    if (!this.inside(cx, cz)) return;
    const i = cz * this.width + cx;
    const v = block ? 1 : 0;
    if (this.blocked[i] === v) return;
    this.blocked[i] = v;
    this.staticChanged(cx, cz);
  }

  /** Invalidate caches after static edits (also call after bulk writes to `blocked`). */
  staticChanged(cx?: number, cz?: number): void {
    this.clr = null;
    this.version++;
    if (cx === undefined || cz === undefined) this.hier = null;
    else this.hier?.markDirty(cx, cz);
  }

  private dynamicChanged(cx: number, cz: number): void {
    this.version++;
    this.hier?.markDirty(cx, cz);
  }

  /** Static clearance of a cell: 0 = blocked, 1 = next to an obstacle, … */
  clearance(cx: number, cz: number): number {
    if (!this.inside(cx, cz)) return 0;
    return this.clearanceField()[cz * this.width + cx]!;
  }

  private clearanceField(): Uint8Array {
    if (this.clr) return this.clr;
    const w = this.width;
    const h = this.height;
    const c = new Uint8Array(w * h);
    // Two-pass chamfer transform with the Chebyshev metric; the map edge counts as an obstacle.
    for (let z = 0; z < h; z++) {
      for (let x = 0; x < w; x++) {
        const i = z * w + x;
        if (this.blocked[i]) continue;
        let v = Math.min(x + 1, z + 1, w - x, h - z, CLEARANCE_CAP);
        if (x > 0) v = Math.min(v, c[i - 1]! + 1);
        if (z > 0) {
          v = Math.min(v, c[i - w]! + 1);
          if (x > 0) v = Math.min(v, c[i - w - 1]! + 1);
          if (x < w - 1) v = Math.min(v, c[i - w + 1]! + 1);
        }
        c[i] = v;
      }
    }
    for (let z = h - 1; z >= 0; z--) {
      for (let x = w - 1; x >= 0; x--) {
        const i = z * w + x;
        if (!c[i]) continue;
        let v = c[i]!;
        if (x < w - 1) v = Math.min(v, c[i + 1]! + 1);
        if (z < h - 1) {
          v = Math.min(v, c[i + w]! + 1);
          if (x < w - 1) v = Math.min(v, c[i + w + 1]! + 1);
          if (x > 0) v = Math.min(v, c[i + w - 1]! + 1);
        }
        c[i] = v;
      }
    }
    this.clr = c;
    return c;
  }

  inside(cx: number, cz: number): boolean {
    return cx >= 0 && cz >= 0 && cx < this.width && cz < this.height;
  }

  walkableCell(cx: number, cz: number, doors = false, need = 0): boolean {
    if (!this.inside(cx, cz)) return false;
    const i = cz * this.width + cx;
    if (this.blocked[i] !== 0) return false;
    if (need > 0 && this.clearanceField()[i]! <= need) return false;
    if (this.dyn[i] === 0) return true;
    return doors && this.door[i] === DOOR_CLOSED;
  }

  walkable(x: number, z: number, doors = false, need = 0): boolean {
    return this.walkableCell(Math.floor(x), Math.floor(z), doors, need);
  }

  /** Static-only walkability (ignores doors and dynamic blockers). */
  staticWalkable(x: number, z: number): boolean {
    const cx = Math.floor(x);
    const cz = Math.floor(z);
    return this.inside(cx, cz) && this.blocked[cz * this.width + cx] === 0;
  }

  setOpaque(cx: number, cz: number, on = true): void {
    if (this.inside(cx, cz)) this.opaque[cz * this.width + cx] = on ? 1 : 0;
  }

  /**
   * Line of sight from `a` to `b` (DESIGN.md §7.7): no wall and no closed door in
   * between. The ends are skipped: the viewer's own cell, and `endRadius` around the
   * target, which may stand in a wall line itself (a door, a shop window).
   */
  sightClear(a: Vec2, b: Vec2, endRadius = 0): boolean {
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const len = Math.sqrt(dx * dx + dz * dz);
    const steps = Math.ceil(len / 0.25);
    const ax = Math.floor(a.x);
    const az = Math.floor(a.z);
    const bx = Math.floor(b.x);
    const bz = Math.floor(b.z);
    for (let s = 1; s < steps; s++) {
      const t = s / steps;
      if ((1 - t) * len < endRadius) continue;
      const cx = Math.floor(a.x + dx * t);
      const cz = Math.floor(a.z + dz * t);
      if ((cx === ax && cz === az) || (cx === bx && cz === bz)) continue;
      if (!this.inside(cx, cz)) return false;
      const i = cz * this.width + cx;
      if (this.opaque[i] !== 0) return false;
      const door = this.door[i];
      if (door === DOOR_CLOSED || door === DOOR_LOCKED) return false;
    }
    return true;
  }

  addDynamic(x: number, z: number, delta: number): void {
    const cx = Math.floor(x);
    const cz = Math.floor(z);
    if (!this.inside(cx, cz)) return;
    const i = cz * this.width + cx;
    const before = this.dyn[i]!;
    this.dyn[i] = Math.max(0, before + delta);
    if ((before === 0) !== (this.dyn[i] === 0)) this.dynamicChanged(cx, cz);
  }

  setDoor(x: number, z: number, state: number): void {
    const cx = Math.floor(x);
    const cz = Math.floor(z);
    if (!this.inside(cx, cz)) return;
    const i = cz * this.width + cx;
    const wasBlocking = this.door[i] === DOOR_CLOSED || this.door[i] === DOOR_LOCKED;
    const blocking = state === DOOR_CLOSED || state === DOOR_LOCKED;
    if (wasBlocking !== blocking) this.dyn[i] = Math.max(0, this.dyn[i]! + (blocking ? 1 : -1));
    if (this.door[i] !== state) this.dynamicChanged(cx, cz);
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
        if (dx * dx + dz * dz <= r * r) this.setBlocked(cx, cz, true);
      }
    }
  }

  /** Block an axis-aligned rectangle given by centre and half extents. */
  blockRect(cx: number, cz: number, hx: number, hz: number): void {
    for (let z = Math.floor(cz - hz); z < Math.ceil(cz + hz); z++) {
      for (let x = Math.floor(cx - hx); x < Math.ceil(cx + hx); x++) {
        this.setBlocked(x, z, true);
      }
    }
  }

  /** Nearest walkable cell centre within `maxR` cells, searching rings outward. */
  nearestWalkable(x: number, z: number, maxR = 12, need = 0): Vec2 | null {
    const cx = Math.floor(x);
    const cz = Math.floor(z);
    if (this.walkableCell(cx, cz, false, need)) return { x, z };
    for (let r = 1; r <= maxR; r++) {
      let best: Vec2 | null = null;
      let bestD = Infinity;
      for (let dz = -r; dz <= r; dz++) {
        for (let dx = -r; dx <= r; dx++) {
          if (Math.max(Math.abs(dx), Math.abs(dz)) !== r) continue;
          if (!this.walkableCell(cx + dx, cz + dz, false, need)) continue;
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
  lineWalkable(a: Vec2, b: Vec2, doors = false, need = 0): boolean {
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
      if (!this.walkableCell(cx, cz, doors, need)) return false;
      // Diagonal step: both orthogonal neighbours must be open (no corner cutting).
      if (cx !== pcx && cz !== pcz && (!this.walkableCell(pcx, cz, doors, need) || !this.walkableCell(cx, pcz, doors, need))) return false;
      pcx = cx;
      pcz = cz;
    }
    return true;
  }

  /** The cluster hierarchy (built lazily, patched as doors and blockers change). */
  hierarchy(): Hierarchy {
    this.hier ??= new Hierarchy(this);
    return this.hier;
  }

  /**
   * Path from `start` to `goal` (world coordinates). Returns smoothed waypoints
   * excluding the start, or null when unreachable. `need` is the clearance margin
   * (see `needFor`); creatures that need clearance keep away from walls and cannot
   * squeeze through doorways narrower than themselves. Long paths for normal-sized
   * agents go through the cluster hierarchy (HPA*); `maxNodes` bounds flat A*.
   */
  findPath(start: Vec2, goal: Vec2, maxNodes = 40000, need = 0): Vec2[] | null {
    const sx = Math.floor(start.x);
    const sz = Math.floor(start.z);
    let gx = Math.floor(goal.x);
    let gz = Math.floor(goal.z);
    if (!this.inside(sx, sz)) return null;
    if (need > 0 && !this.walkableCell(gx, gz, true, need)) {
      // A large creature cannot stand there; walk to the closest spot it fits.
      const alt = this.nearestWalkable(goal.x, goal.z, need + 2, need);
      if (!alt) return null;
      goal = alt;
      gx = Math.floor(alt.x);
      gz = Math.floor(alt.z);
    }
    if (!this.walkableCell(gx, gz, true, need)) return null;
    if (sx === gx && sz === gz) return [{ x: goal.x, z: goal.z }];
    if (this.lineWalkable(start, goal, true, need)) return [{ x: goal.x, z: goal.z }];
    const ax = Math.abs(sx - gx);
    const az = Math.abs(sz - gz);
    if (need === 0 && Math.max(ax, az) + (SQRT2 - 1) * Math.min(ax, az) > this.hpaMinDistance) {
      const cells = this.hierarchy().findCells(sx, sz, gx, gz);
      if (!cells) return null;
      const pts = cells.map((i) => ({ x: (i % this.width) + 0.5, z: Math.floor(i / this.width) + 0.5 }));
      pts[pts.length - 1] = { x: goal.x, z: goal.z };
      return this.smooth(start, pts, 0);
    }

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
        if (!this.walkableCell(nx, nz, true, need)) continue;
        if (dx !== 0 && dz !== 0 && (!this.walkableCell(cx + dx, cz, false, need) || !this.walkableCell(cx, cz + dz, false, need))) continue;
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
    return this.smooth(start, cells, need);
  }

  /** Greedy string pulling: skip waypoints that have line of sight. */
  private smooth(start: Vec2, cells: Vec2[], need: number): Vec2[] {
    const out: Vec2[] = [];
    let anchor = start;
    let i = 0;
    while (i < cells.length) {
      let far = i;
      for (let j = cells.length - 1; j > i; j--) {
        if (this.lineWalkable(anchor, cells[j]!, true, need)) {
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
export class MinHeap {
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
