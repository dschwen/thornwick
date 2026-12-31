import * as THREE from 'three/webgpu';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { hash2i, type ShardProxy } from '@world/shared';

/**
 * Shard geometry (DESIGN.md §10.5): the rocky underside every island hangs
 * from, and the one-draw proxy used for shards seen across the sky. Both are
 * built from an outline (edge radius at evenly spaced angles, angle = atan2(z, x)).
 */

const EARTH = new THREE.Color(0x6a5034);
const ROCK_HI = new THREE.Color(0x7d7468);
const ROCK_LO = new THREE.Color(0x4a443e);
const GRASS = new THREE.Color(0x5f8a3a);
const MOSS = new THREE.Color(0x4c6a34);
const BARE = new THREE.Color(0x8a8070);

const rand = (a: number, b: number, s: number): number => (hash2i(a, b, s) % 10000) / 10000;

export interface Outline {
  /** Edge radius per angle. */
  radii: ArrayLike<number>;
  /** Ground height at the edge per angle. */
  heights: ArrayLike<number>;
}

/**
 * The underside: a lip just under the turf at the edge, a sheer cliff, then a
 * lumpy cone of rock tapering to a point `depth` below. Vertex coloured,
 * flat shaded. Centred on (0, 0); y is absolute height.
 */
export function undersideGeometry(o: Outline, depth: number, seed: number, angles = 96): THREE.BufferGeometry {
  const n = o.radii.length;
  const at = (arr: ArrayLike<number>, a: number): number => {
    const f = (a / (Math.PI * 2)) * n;
    const i = Math.floor(f);
    const t = f - i;
    return arr[((i % n) + n) % n]! * (1 - t) + arr[(((i + 1) % n) + n) % n]! * t;
  };
  // [radius fraction, depth below the edge (fraction of depth; negative = metres)]
  const rings: [number, number][] = [
    [-2.6, -0.25],
    [1.003, -0.05],
    [0.995, -2.2],
    [0.97, -5],
    [0.88, 0.16],
    [0.7, 0.38],
    [0.46, 0.62],
    [0.22, 0.84],
  ];
  const pos: number[] = [];
  const col: number[] = [];
  const vert = (k: number, j: number): [number, number, number, THREE.Color] => {
    const a = (j / angles) * Math.PI * 2;
    const r = at(o.radii, a);
    const h = at(o.heights, a);
    const [fr, fd] = rings[k]!;
    const jitter = k >= 3 ? 1 + (rand(j, k, seed) - 0.5) * 0.22 : 1;
    const rad = (fr < 0 ? r + fr : r * fr) * jitter;
    const y = fd < 0 ? h + fd : h - 5 - depth * fd * (1 + (rand(j, k + 9, seed) - 0.5) * 0.25);
    const c = k === 0 || k === 1 ? GRASS.clone().lerp(EARTH, k * 0.6) : k === 2 ? EARTH.clone() : ROCK_HI.clone().lerp(ROCK_LO, Math.min(1, (k - 3) / 4));
    c.multiplyScalar(0.85 + rand(j, k + 3, seed) * 0.3);
    return [Math.cos(a) * rad, y, Math.sin(a) * rad, c];
  };
  const grid: [number, number, number, THREE.Color][][] = [];
  for (let k = 0; k < rings.length; k++) {
    grid.push([]);
    for (let j = 0; j < angles; j++) grid[k]!.push(vert(k, j));
  }
  const tip: [number, number, number, THREE.Color] = [0, Math.min(...Array.from(o.heights)) - 5 - depth, 0, ROCK_LO.clone().multiplyScalar(0.8)];
  const tri = (a: [number, number, number, THREE.Color], b: [number, number, number, THREE.Color], c: [number, number, number, THREE.Color]): void => {
    pos.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
    // One colour per face: flat, faceted rock.
    const m = a[3].clone().add(b[3]).add(c[3]).multiplyScalar(1 / 3);
    for (let i = 0; i < 3; i++) col.push(m.r, m.g, m.b);
  };
  for (let k = 0; k < rings.length - 1; k++) {
    for (let j = 0; j < angles; j++) {
      const a = grid[k]![j]!;
      const b = grid[k]![(j + 1) % angles]!;
      const c = grid[k + 1]![j]!;
      const d = grid[k + 1]![(j + 1) % angles]!;
      // Outward-facing (counter-clockwise seen from outside).
      tri(a, b, c);
      tri(b, d, c);
    }
  }
  const last = grid[rings.length - 1]!;
  for (let j = 0; j < angles; j++) tri(last[j]!, last[(j + 1) % angles]!, tip);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  geo.computeVertexNormals();
  return geo;
}

function colored(geo: THREE.BufferGeometry, c: THREE.Color): THREE.BufferGeometry {
  const g = geo.index ? geo.toNonIndexed() : geo;
  for (const k of Object.keys(g.attributes)) if (k !== 'position' && k !== 'normal') g.deleteAttribute(k);
  const n = g.getAttribute('position').count;
  const col = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) col.set([c.r, c.g, c.b], i * 3);
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return g;
}

/** A whole shard as one vertex-coloured mesh: top surface, underside, houses and tree clumps. */
export function proxyGeometry(p: ShardProxy, kind: string, seed: number): THREE.BufferGeometry {
  const A = p.outline.length;
  const parts: THREE.BufferGeometry[] = [];
  // Top: rings of heights from the centre out to the edge.
  const pos: number[] = [];
  const col: number[] = [];
  const top = kind === 'barren' || kind === 'debris' ? BARE : GRASS;
  const pt = (k: number, j: number): [number, number, number] => {
    const a = (j / A) * Math.PI * 2;
    const r = (k / p.rings) * p.outline[j % A]!;
    return [Math.cos(a) * r, p.heights[k * A + (j % A)]!, Math.sin(a) * r];
  };
  for (let k = 0; k < p.rings; k++) {
    for (let j = 0; j < A; j++) {
      const q = [pt(k, j), pt(k, j + 1), pt(k + 1, j), pt(k + 1, j + 1)];
      // Counter-clockwise seen from above (angles run from +X towards +Z).
      for (const [a, b, c] of [[0, 1, 2], [1, 3, 2]] as const) {
        pos.push(...q[a]!, ...q[b]!, ...q[c]!);
        const t = top.clone().lerp(kind === 'barren' || kind === 'debris' ? ROCK_HI : MOSS, rand(k, j, seed));
        for (let i = 0; i < 3; i++) col.push(t.r, t.g, t.b);
      }
    }
  }
  const surface = new THREE.BufferGeometry();
  surface.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  surface.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  surface.computeVertexNormals();
  parts.push(surface);
  const edgeH = Array.from({ length: A }, (_, j) => p.heights[p.rings * A + j]!);
  parts.push(undersideGeometry({ radii: p.outline, heights: edgeH }, p.depth, seed, Math.max(24, Math.min(64, Math.round(p.radius / 3)))));
  const groundAt = (x: number, z: number): number => {
    const r = Math.hypot(x, z);
    const a = ((Math.atan2(z, x) / (Math.PI * 2)) % 1 + 1) % 1;
    const j = Math.round(a * A) % A;
    const k = Math.min(p.rings, Math.round((r / p.outline[j]!) * p.rings));
    return p.heights[k * A + j]!;
  };
  for (const [x, z, hx, hz, h, wall, roof] of p.houses) {
    const y = groundAt(x, z);
    parts.push(colored(new THREE.BoxGeometry(hx * 2, h, hz * 2).translate(x, y + h / 2, z), new THREE.Color(wall)));
    const cone = new THREE.ConeGeometry(Math.hypot(hx, hz) * 1.05, Math.min(hx, hz) * 1.1, 4).rotateY(Math.PI / 4);
    cone.scale(hx / Math.hypot(hx, hz) * Math.SQRT2, 1, hz / Math.hypot(hx, hz) * Math.SQRT2);
    parts.push(colored(cone.translate(x, y + h + Math.min(hx, hz) * 0.55, z), new THREE.Color(roof)));
  }
  for (const [x, z, s, k] of p.trees) {
    const y = groundAt(x, z);
    const g = k === 1 ? new THREE.ConeGeometry(2.2 * s, 6.5 * s, 5).translate(x, y + 3.6 * s, z) : new THREE.IcosahedronGeometry(2.6 * s, 0).scale(1, 0.9, 1).translate(x, y + 3.4 * s, z);
    parts.push(colored(g, new THREE.Color(k === 1 ? 0x2f5a34 : 0x4a7a30).multiplyScalar(0.8 + rand(Math.round(x), Math.round(z), seed) * 0.4)));
  }
  const merged = mergeGeometries(parts.map((g) => (g.index ? g.toNonIndexed() : g)), false)!;
  merged.computeBoundingSphere();
  return merged;
}
