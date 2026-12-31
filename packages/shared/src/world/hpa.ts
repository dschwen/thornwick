import { DIRS, DOOR_CLOSED, MinHeap, type NavGrid } from './navgrid';

/** Cluster edge length in cells (DESIGN.md §9.2). */
export const CLUSTER = 16;
const SQRT2 = Math.SQRT2;

/** Reusable, generation-stamped search buffers. */
class Buffers {
  readonly g: Float32Array;
  readonly came: Int32Array;
  readonly stamp: Uint32Array;
  readonly closed: Uint32Array;
  gen = 0;
  constructor(n: number) {
    this.g = new Float32Array(n);
    this.came = new Int32Array(n);
    this.stamp = new Uint32Array(n);
    this.closed = new Uint32Array(n);
  }
}

interface Cluster {
  /** Border cells that are abstract nodes (sorted, deterministic). */
  nodes: number[];
  /** node → [(other node in this cluster, cost)] */
  intra: Map<number, [number, number][]>;
  /** node → neighbouring-cluster nodes (inter-cluster edges, cost 1). */
  inter: Map<number, number[]>;
}

/**
 * Hierarchical path-finding A* (Botea et al., "Near Optimal Hierarchical
 * Path-Finding") over the nav grid. The grid is cut into 16×16 clusters; each
 * maximal walkable run along a shared border gets one transition (a pair of cells,
 * one per side). Intra-cluster edges are exact path costs within the cluster.
 * A query searches the small abstract graph and refines each hop with a bounded
 * search, so long paths cost a few thousand node expansions instead of tens of
 * thousands. Doors and dynamic blockers mark their cluster dirty; dirty clusters
 * are rebuilt lazily on the next query.
 *
 * Paths follow the same movement rules as `NavGrid.findPath` (closed doors are
 * passable at extra cost, no corner cutting) and are at most a few per cent longer.
 */
export class Hierarchy {
  readonly cw: number;
  readonly ch: number;
  private readonly clusters: (Cluster | null)[];
  private readonly dirty = new Set<number>();
  private readonly a: Buffers;
  private readonly b: Buffers;
  private readonly c: Buffers;
  /** Expansions in the last query, for budgeting and tests. */
  lastExpanded = 0;

  constructor(private readonly nav: NavGrid) {
    this.cw = Math.ceil(nav.width / CLUSTER);
    this.ch = Math.ceil(nav.height / CLUSTER);
    this.clusters = new Array<Cluster | null>(this.cw * this.ch).fill(null);
    const n = nav.width * nav.height;
    this.a = new Buffers(n);
    this.b = new Buffers(n);
    this.c = new Buffers(n);
  }

  clusterOf(cell: number): number {
    const x = cell % this.nav.width;
    const z = (cell - x) / this.nav.width;
    return Math.floor(z / CLUSTER) * this.cw + Math.floor(x / CLUSTER);
  }

  /** A cell changed: its cluster and the neighbours sharing its borders must be rebuilt. */
  markDirty(cx: number, cz: number): void {
    const k = Math.floor(cz / CLUSTER) * this.cw + Math.floor(cx / CLUSTER);
    if (this.clusters[k]) this.dirty.add(k);
  }

  private bounds(k: number): [number, number, number, number] {
    const x0 = (k % this.cw) * CLUSTER;
    const z0 = Math.floor(k / this.cw) * CLUSTER;
    return [x0, z0, Math.min(x0 + CLUSTER, this.nav.width) - 1, Math.min(z0 + CLUSTER, this.nav.height) - 1];
  }

  private walk(cell: number): boolean {
    const w = this.nav.width;
    const x = cell % w;
    return this.nav.walkableCell(x, (cell - x) / w, true);
  }

  /** Transitions on the border between cluster k and its east (dir 0) or south (dir 1) neighbour. */
  private transitions(k: number, dir: 0 | 1): [number, number][] {
    const kx = k % this.cw;
    const kz = Math.floor(k / this.cw);
    if ((dir === 0 && kx + 1 >= this.cw) || (dir === 1 && kz + 1 >= this.ch)) return [];
    const w = this.nav.width;
    const [x0, z0, x1, z1] = this.bounds(k);
    const out: [number, number][] = [];
    const len = dir === 0 ? z1 - z0 + 1 : x1 - x0 + 1;
    let runStart = -1;
    const pair = (i: number): [number, number] => (dir === 0 ? [(z0 + i) * w + x1, (z0 + i) * w + x1 + 1] : [z1 * w + x0 + i, (z1 + 1) * w + x0 + i]);
    for (let i = 0; i <= len; i++) {
      const open = i < len && this.walk(pair(i)[0]) && this.walk(pair(i)[1]);
      if (open && runStart < 0) runStart = i;
      if (!open && runStart >= 0) {
        out.push(pair((runStart + i - 1) >> 1));
        runStart = -1;
      }
    }
    return out;
  }

  private build(k: number): Cluster {
    const kx = k % this.cw;
    const kz = Math.floor(k / this.cw);
    const inter = new Map<number, number[]>();
    const link = (from: number, to: number): void => {
      const l = inter.get(from);
      if (l) l.push(to);
      else inter.set(from, [to]);
    };
    for (const [p, q] of this.transitions(k, 0)) link(p, q);
    for (const [p, q] of this.transitions(k, 1)) link(p, q);
    if (kx > 0) for (const [p, q] of this.transitions(k - 1, 0)) link(q, p);
    if (kz > 0) for (const [p, q] of this.transitions(k - this.cw, 1)) link(q, p);
    const nodes = [...inter.keys()].sort((x, y) => x - y);
    const intra = new Map<number, [number, number][]>();
    const bounds = this.bounds(k);
    for (const n of nodes) {
      this.search(this.a, bounds, n, -1);
      const edges: [number, number][] = [];
      for (const m of nodes) if (m !== n && this.a.closed[m] === this.a.gen) edges.push([m, this.a.g[m]!]);
      intra.set(n, edges);
    }
    return { nodes, intra, inter };
  }

  private cluster(k: number): Cluster {
    let c = this.clusters[k];
    if (!c) {
      c = this.build(k);
      this.clusters[k] = c;
    }
    return c;
  }

  /** Rebuild dirty clusters and the neighbours whose shared borders may have changed. */
  private refresh(): void {
    if (!this.dirty.size) return;
    const redo = new Set<number>();
    for (const k of this.dirty) {
      redo.add(k);
      const kx = k % this.cw;
      if (kx > 0) redo.add(k - 1);
      if (kx + 1 < this.cw) redo.add(k + 1);
      if (k >= this.cw) redo.add(k - this.cw);
      if (k + this.cw < this.clusters.length) redo.add(k + this.cw);
    }
    this.dirty.clear();
    for (const k of redo) this.clusters[k] = null;
  }

  /**
   * Dijkstra (target < 0) or A* (target ≥ 0) inside `bounds`, with the same
   * neighbour rules as NavGrid.findPath. The source may be an unwalkable cell.
   */
  private search(buf: Buffers, bounds: readonly [number, number, number, number], src: number, target: number): boolean {
    const nav = this.nav;
    const w = nav.width;
    const [x0, z0, x1, z1] = bounds;
    const gen = ++buf.gen;
    const heap = new MinHeap();
    const tx = target >= 0 ? target % w : 0;
    const tz = target >= 0 ? (target - tx) / w : 0;
    const h = (x: number, z: number): number => {
      if (target < 0) return 0;
      const ax = Math.abs(x - tx);
      const az = Math.abs(z - tz);
      return Math.max(ax, az) + (SQRT2 - 1) * Math.min(ax, az);
    };
    buf.stamp[src] = gen;
    buf.g[src] = 0;
    buf.came[src] = -1;
    heap.push(src, 0);
    while (heap.size > 0) {
      const cur = heap.pop();
      if (buf.closed[cur] === gen) continue;
      buf.closed[cur] = gen;
      this.lastExpanded++;
      if (cur === target) return true;
      const cx = cur % w;
      const cz = (cur - cx) / w;
      const cg = buf.g[cur]!;
      for (const [dx, dz, cost] of DIRS) {
        const nx = cx + dx;
        const nz = cz + dz;
        if (nx < x0 || nx > x1 || nz < z0 || nz > z1) continue;
        if (!nav.walkableCell(nx, nz, true)) continue;
        if (dx !== 0 && dz !== 0 && (!nav.walkableCell(cx + dx, cz) || !nav.walkableCell(cx, cz + dz))) continue;
        const ni = nz * w + nx;
        if (buf.closed[ni] === gen) continue;
        const ng = cg + cost + (nav.door[ni] === DOOR_CLOSED ? 2 : 0);
        if (buf.stamp[ni] !== gen || ng < buf.g[ni]!) {
          buf.stamp[ni] = gen;
          buf.g[ni] = ng;
          buf.came[ni] = cur;
          heap.push(ni, ng + h(nx, nz));
        }
      }
    }
    return target < 0;
  }

  /** Cell chain src→dst from a finished search tree rooted at src (dst included, src excluded). */
  private chain(buf: Buffers, dst: number): number[] {
    const out: number[] = [];
    for (let i = dst; buf.came[i] !== -1; i = buf.came[i]!) out.push(i);
    return out.reverse();
  }

  /** Grid cells from start to goal (goal included, start excluded), or null if unreachable. */
  findCells(sx: number, sz: number, gx: number, gz: number): number[] | null {
    this.refresh();
    this.lastExpanded = 0;
    const w = this.nav.width;
    const start = sz * w + sx;
    const goal = gz * w + gx;
    const sk = this.clusterOf(start);
    const gk = this.clusterOf(goal);
    const sc = this.cluster(sk);
    const gc = this.cluster(gk);

    // Start tree (buffer a) and reverse goal tree (buffer b) inside their clusters.
    this.search(this.a, this.bounds(sk), start, -1);
    const sameCluster = sk === gk && this.a.closed[goal] === this.a.gen;
    this.search(this.b, this.bounds(gk), goal, -1);
    const toGoal = new Map<number, number>();
    for (const n of gc.nodes) if (this.b.closed[n] === this.b.gen) toGoal.set(n, this.b.g[n]!);

    // Abstract A*: node ids are cells; GOAL is a virtual node.
    const GOAL = -2;
    const gScore = new Map<number, number>();
    const came = new Map<number, number>();
    const done = new Set<number>();
    const heap = new MinHeap();
    const hx = (cell: number): number => {
      const x = cell % w;
      const ax = Math.abs(x - gx);
      const az = Math.abs((cell - x) / w - gz);
      return Math.max(ax, az) + (SQRT2 - 1) * Math.min(ax, az);
    };
    const relax = (n: number, g: number, from: number): void => {
      if (done.has(n)) return;
      const old = gScore.get(n);
      if (old !== undefined && old <= g) return;
      gScore.set(n, g);
      came.set(n, from);
      heap.push(n, g + (n === GOAL ? 0 : hx(n)));
    };
    if (sameCluster) relax(GOAL, this.a.g[goal]!, -1);
    for (const n of sc.nodes) if (this.a.closed[n] === this.a.gen) relax(n, this.a.g[n]!, -1);
    let found = false;
    while (heap.size > 0) {
      const n = heap.pop();
      if (done.has(n)) continue;
      done.add(n);
      if (n === GOAL) {
        found = true;
        break;
      }
      const g = gScore.get(n)!;
      const c = this.cluster(this.clusterOf(n));
      const tg = toGoal.get(n);
      if (tg !== undefined && this.clusterOf(n) === gk) relax(GOAL, g + tg, n);
      for (const [m, cost] of c.intra.get(n) ?? []) relax(m, g + cost, n);
      for (const m of c.inter.get(n) ?? []) relax(m, g + 1 + (this.nav.door[m] === DOOR_CLOSED ? 2 : 0), n);
    }
    this.lastExpanded += done.size;
    if (!found) return null;

    // Abstract route: start → n1 … nk → goal.
    const route: number[] = [];
    for (let n = came.get(GOAL)!; n !== -1; n = came.get(n)!) route.push(n);
    route.reverse();
    if (!route.length) return this.chain(this.a, goal);

    const cells = this.chain(this.a, route[0]!);
    for (let i = 1; i < route.length; i++) {
      const p = route[i - 1]!;
      const q = route[i]!;
      const pk = this.clusterOf(p);
      if (pk !== this.clusterOf(q)) {
        cells.push(q); // inter-cluster step to the neighbouring cell
        continue;
      }
      if (!this.search(this.c, this.bounds(pk), p, q)) return null;
      cells.push(...this.chain(this.c, q));
    }
    // Last node → goal: walk the reverse goal tree.
    for (let i = this.b.came[route[route.length - 1]!]!; i !== -1; i = this.b.came[i]!) cells.push(i);
    if (cells[cells.length - 1] !== goal) cells.push(goal);
    return cells;
  }
}
