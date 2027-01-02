import { FAR_CASTER_LAYER } from './layers';
import * as THREE from 'three/webgpu';
import { attribute, color, float, mix, mx_noise_float, normalWorld, positionLocal, positionWorld, sin, smoothstep as smoothstepNode, time, uniform, vec2, vec3 } from 'three/tsl';
import { edgeRadius, fbm2, groundWeights, hash2i, pathSegments, VOID_HEIGHT, type River, type Segment, type StaticWorld } from '@world/shared';
import { undersideGeometry } from './shardMesh';


const GRASS_A = new THREE.Color(0x5a8a3a);
const GRASS_B = new THREE.Color(0x7d9a45);
const DIRT = new THREE.Color(0x8a6e4b);
const SAND = new THREE.Color(0xc8b483);
const ROCK = new THREE.Color(0x77716a);
const SNOW = new THREE.Color(0xe8edf2);
const STONE_A = new THREE.Color(0x4a4640);
const STONE_B = new THREE.Color(0x5e5850);

/** Per-vertex ground colour; also used by grass to decide where it grows. */
export function groundInfo(world: StaticWorld, x: number, z: number, segs: Segment[] = pathSegments(world)): { color: THREE.Color; grass: number } {
  const out = new THREE.Color();
  if (world.def.kind === 'dungeon') {
    const cell = world.def.cell;
    const tile = hash2i(Math.floor(x / cell), Math.floor(z / cell), 77) % 1000 / 1000;
    out.copy(STONE_A).lerp(STONE_B, tile);
    const gx = (x % cell) / cell;
    const gz = (z % cell) / cell;
    const seam = Math.min(gx, 1 - gx, gz, 1 - gz) < 0.04 ? 0.65 : 1;
    out.multiplyScalar(seam);
    return { color: out, grass: 0 };
  }
  // Layer weights: painted splat map from the manifest, else procedural rules.
  const w = groundWeights(world, x, z, segs);
  const variation = fbm2(x * 0.08, z * 0.08, 991, 3);
  out.copy(GRASS_A).lerp(GRASS_B, variation);
  out.lerp(DIRT, w.path * (0.75 + 0.25 * variation));
  out.lerp(SAND, w.sand);
  out.lerp(ROCK, w.rock);
  out.lerp(SNOW, w.snow);
  return { color: out, grass: Math.max(0, 1 - w.path * 1.5 - w.sand * 2 - w.rock * 2 - w.snow * 2) };
}

/** Cells per quadtree node edge; a node of size S has vertex spacing S / NODE_GRID. */
export const NODE_GRID = 32;

interface QNode {
  x: number;
  z: number;
  size: number;
  mesh: THREE.Mesh;
  children: QNode[] | null;
}

/**
 * Terrain as a quadtree of 32×32-cell meshes (DESIGN.md §10.4). Leaves are 32 m at
 * full 1 m resolution, and each level up doubles the spacing. Every frame the tree is
 * refined around the camera focus. A node splits while the focus is within
 * `lodScale × size` of it. Skirts hang from every node edge to hide cracks where
 * levels meet. Colour is baked per vertex from the ground layers (grass base plus
 * dirt, sand, rock and snow weights, painted or procedural; @world/shared
 * ground.ts), and a TSL noise layer adds close-up detail. Dungeons always use leaves:
 * their tile seams need the 1 m grid.
 */
export class TerrainView extends THREE.Group {
  private readonly root: QNode | null;
  private readonly fullDetail: boolean;
  /** Nodes drawn after the last update (for tests and the perf overlay). */
  visibleNodes = 0;

  constructor(readonly world: StaticWorld) {
    super();
    this.name = 'terrain';
    const material = new THREE.MeshStandardNodeMaterial({ roughness: 0.95, metalness: 0 });
    // Triplanar detail (DESIGN.md §10.3): noise projected along all three axes and blended
    // by the normal, so cliffs and shard rims get texture instead of top-down smears.
    const w = normalWorld.abs().pow(vec3(4)).toVar();
    const wn = w.div(w.x.add(w.y).add(w.z));
    const p = positionWorld;
    const tri = (k: number) =>
      mx_noise_float(p.yz.mul(k)).mul(wn.x).add(mx_noise_float(p.xz.mul(k)).mul(wn.y)).add(mx_noise_float(p.xy.mul(k)).mul(wn.z));
    const detail = tri(1.7).mul(0.08).add(tri(0.31).mul(0.07)).add(1);
    // Steep faces turn to banded rock: strata follow height, broken up by noise.
    const steep = float(1).sub(smoothstepNode(0.5, 0.78, normalWorld.y));
    const strata = sin(p.y.mul(2.3).add(tri(0.4).mul(3))).mul(0.08).add(0.92);
    const rock = color(0x7d7264).mul(strata).mul(detail);
    material.colorNode = mix(attribute('color', 'vec3').mul(detail), rock, steep.mul(0.75));
    const segs = pathSegments(world);
    let size = NODE_GRID;
    while (size < world.terrain.size) size *= 2;
    this.fullDetail = world.def.kind === 'dungeon';
    const build = (x: number, z: number, s: number): QNode | null => {
      if (x >= world.terrain.size || z >= world.terrain.size) return null;
      const mesh = new THREE.Mesh(nodeGeometry(world, x, z, s, segs), material);
      mesh.name = `terrain_${s}_${x}_${z}`;
      mesh.receiveShadow = true;
      mesh.visible = false;
      this.add(mesh);
      const h = s / 2;
      const children = s > NODE_GRID ? [build(x, z, h), build(x + h, z, h), build(x, z + h, h), build(x + h, z + h, h)].filter((c): c is QNode => c !== null) : null;
      return { x, z, size: s, mesh, children };
    };
    this.root = build(0, 0, size);
    this.update(new THREE.Vector3(world.terrain.size / 2, 0, world.terrain.size / 2));
    if (!this.fullDetail && world.terrain.waterLevel > -100) this.add(buildWater(world));
    for (const p of world.ponds ?? []) this.add(world.def.climate === 'cold' ? buildIce(p) : buildPond(p));
    for (const r of world.rivers ?? []) for (const m of buildRiver(r)) this.add(m);
    if (world.terrain.island) this.add(buildUnderside(world));
  }

  /** Choose the visible nodes for the current focus. */
  update(focus: THREE.Vector3, lodScale = 1.5): void {
    this.visibleNodes = 0;
    const visit = (n: QNode): void => {
      const cx = n.x + n.size / 2;
      const cz = n.z + n.size / 2;
      // Distance from focus to the node's square (0 inside it).
      const dx = Math.max(Math.abs(focus.x - cx) - n.size / 2, 0);
      const dz = Math.max(Math.abs(focus.z - cz) - n.size / 2, 0);
      const split = n.children !== null && (this.fullDetail || Math.hypot(dx, dz) < lodScale * n.size);
      n.mesh.visible = !split;
      if (split) for (const c of n.children!) visit(c);
      else {
        this.visibleNodes++;
        hide(n.children);
      }
    };
    const hide = (cs: QNode[] | null): void => {
      if (!cs) return;
      for (const c of cs) {
        c.mesh.visible = false;
        hide(c.children);
      }
    };
    if (this.root) visit(this.root);
  }

  dispose(): void {
    this.traverse((o) => (o as THREE.Mesh).geometry?.dispose());
  }
}

/** The rock a shard hangs from, joined to the terrain at its rim. */
function buildUnderside(world: StaticWorld): THREE.Mesh {
  const island = world.terrain.island!;
  const n = 128;
  const radii: number[] = [];
  const heights: number[] = [];
  for (let j = 0; j < n; j++) {
    const a = (j / n) * Math.PI * 2;
    const r = edgeRadius(island, island.cx + Math.cos(a), island.cz + Math.sin(a));
    radii.push(r);
    heights.push(world.terrain.heightAt(island.cx + Math.cos(a) * (r - 1.6), island.cz + Math.sin(a) * (r - 1.6)));
  }
  const mean = radii.reduce((a, b) => a + b, 0) / n;
  const geo = undersideGeometry({ radii, heights }, mean * 0.8, world.def.seed + 7, 128);
  geo.translate(island.cx, 0, island.cz);
  const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, flatShading: true }));
  mesh.name = 'underside';
  mesh.castShadow = true;
  mesh.layers.enable(FAR_CASTER_LAYER);
  mesh.receiveShadow = true;
  return mesh;
}

/** One node: (NODE_GRID+1)² samples at spacing size/NODE_GRID, plus edge skirts. */
function nodeGeometry(world: StaticWorld, x0: number, z0: number, size: number, segs: Segment[]): THREE.BufferGeometry {
  const { terrain } = world;
  const n = NODE_GRID + 1;
  const step = size / NODE_GRID;
  const skirt = 0.5 + step * 1.5;
  const total = n * n + 4 * n;
  const pos = new Float32Array(total * 3);
  const nor = new Float32Array(total * 3);
  const col = new Float32Array(total * 3);
  const island = terrain.island;
  const put = (v: number, x: number, z: number, drop: number): void => {
    let cx = Math.min(x, terrain.size);
    let cz = Math.min(z, terrain.size);
    const k = v * 3;
    let y = terrain.vertex(cx, cz);
    let gx = cx;
    let gz = cz;
    // Off a shard's edge: pull the vertex in onto the outline at the edge's
    // height, so every LOD ends in the same clean rim (the underside hangs below).
    if (island && y <= VOID_HEIGHT + 1) {
      const a = Math.atan2(cz - island.cz, cx - island.cx);
      const r = edgeRadius(island, cx, cz);
      cx = island.cx + Math.cos(a) * (r - 0.3);
      cz = island.cz + Math.sin(a) * (r - 0.3);
      y = terrain.heightAt(island.cx + Math.cos(a) * (r - 1.6), island.cz + Math.sin(a) * (r - 1.6));
      // Colour from the nearest solid vertex inside.
      gx = Math.round(island.cx + Math.cos(a) * (r - 2.2));
      gz = Math.round(island.cz + Math.sin(a) * (r - 2.2));
    }
    pos[k] = cx;
    pos[k + 1] = y - drop;
    pos[k + 2] = cz;
    const [nx, ny, nz] = terrain.normalAt(cx, cz);
    nor[k] = nx;
    nor[k + 1] = ny;
    nor[k + 2] = nz;
    const c = groundInfo(world, gx, gz, segs).color;
    col[k] = c.r;
    col[k + 1] = c.g;
    col[k + 2] = c.b;
  };
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) put(j * n + i, x0 + i * step, z0 + j * step, 0);
  const idx: number[] = [];
  for (let j = 0; j < NODE_GRID; j++)
    for (let i = 0; i < NODE_GRID; i++) {
      const a = j * n + i;
      idx.push(a, a + n, a + 1, a + 1, a + n, a + n + 1);
    }
  // Skirts: each edge's vertices repeated `skirt` metres lower, joined by quads
  // emitted with both windings (seen from either side, no double-sided material).
  const edges: number[][] = [
    Array.from({ length: n }, (_, i) => i),
    Array.from({ length: n }, (_, i) => NODE_GRID * n + i),
    Array.from({ length: n }, (_, j) => j * n),
    Array.from({ length: n }, (_, j) => j * n + NODE_GRID),
  ];
  let v = n * n;
  for (const edge of edges) {
    const base = v;
    for (const top of edge) {
      // A skirt vertex is its top vertex dropped straight down.
      for (let c = 0; c < 3; c++) {
        pos[v * 3 + c] = pos[top * 3 + c]!;
        nor[v * 3 + c] = nor[top * 3 + c]!;
        col[v * 3 + c] = col[top * 3 + c]!;
      }
      pos[v * 3 + 1] -= skirt;
      v++;
    }
    for (let i = 0; i < NODE_GRID; i++) {
      const a = edge[i]!;
      const b = edge[i + 1]!;
      const c = base + i;
      const d = base + i + 1;
      idx.push(a, c, b, b, c, d, a, b, c, b, d, c);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  geo.setIndex(idx);
  geo.computeBoundingSphere();
  return geo;
}

/**
 * An authored pond (DESIGN.md §10.3): the same scrolling-noise water, deeper towards the
 * middle, with animated shore foam where it meets the bank.
 */
function buildPond(p: { x: number; z: number; r: number; level: number }): THREE.Mesh {
  const mat = new THREE.MeshStandardNodeMaterial({ roughness: 0.08, metalness: 0.05, transparent: true });
  const uv = positionWorld.xz;
  const t = time.mul(0.25);
  const n1 = mx_noise_float(uv.mul(0.5).add(vec2(t, t.mul(0.7))));
  const n2 = mx_noise_float(uv.mul(1.3).sub(vec2(t.mul(0.6), t)));
  mat.normalNode = vec3(n1.mul(0.2), 1, n2.mul(0.2)).normalize();
  // 0 at the centre, 1 at the shore.
  const d = uv.sub(vec2(p.x, p.z)).length().div(p.r);
  const deep = mix(color(0x3d7e95), color(0x163a50), float(1).sub(d).clamp(0, 1));
  const foamEdge = d.add(mx_noise_float(uv.mul(2.2).add(vec2(t.mul(1.5), 0))).mul(0.06));
  const foam = smoothstepNode(0.8, 0.97, foamEdge).mul(mx_noise_float(uv.mul(6).add(vec2(0, t.mul(2)))).mul(0.5).add(0.6)).clamp(0, 1);
  mat.colorNode = mix(deep.add(n1.mul(0.04)), color(0xe8f2f0), foam);
  mat.opacityNode = mix(float(0.86), float(0.95), foam);
  mat.roughnessNode = mix(float(0.08), float(0.6), foam);
  const mesh = new THREE.Mesh(new THREE.CircleGeometry(p.r + 0.6, 48), mat);
  mesh.rotation.x = -Math.PI / 2;
  mesh.position.set(p.x, p.level, p.z);
  mesh.receiveShadow = true;
  mesh.name = 'pond';
  return mesh;
}

/** A frozen pond (cold climate, ROADMAP 2): a still, pale disc just over its flat bed. */
function buildIce(p: { x: number; z: number; r: number; level: number }): THREE.Mesh {
  const mat = new THREE.MeshStandardNodeMaterial({ roughness: 0.15, metalness: 0.02 });
  const uv = positionWorld.xz;
  const crack = smoothstepNode(0.46, 0.5, mx_noise_float(uv.mul(0.9)).abs().oneMinus()).mul(0.35);
  mat.colorNode = mix(color(0xcfe4ee), color(0x8fb4c8), mx_noise_float(uv.mul(0.35)).mul(0.5).add(0.5)).add(crack);
  mat.roughnessNode = mix(float(0.1), float(0.45), crack.mul(2));
  const mesh = new THREE.Mesh(new THREE.CircleGeometry(p.r + 0.6, 48), mat);
  mesh.rotation.x = -Math.PI / 2;
  mesh.position.set(p.x, p.level - 0.13, p.z);
  mesh.receiveShadow = true;
  mesh.name = 'ice';
  return mesh;
}

/**
 * A river (DESIGN.md §8.3): a ribbon along the centreline at the carved water level, with
 * noise scrolling downstream (faster where the bed drops) and foam along the banks. One
 * that runs off the rim continues as a curtain falling away under the shard.
 */
function buildRiver(r: River): THREE.Mesh[] {
  // The last sample lies past the rim: the ribbon stops at the lip, the fall takes over.
  const s = r.fall ? r.samples.slice(0, -1) : r.samples;
  const pos: number[] = [];
  const uvs: number[] = [];
  const idx: number[] = [];
  const half = r.width + 0.7;
  let along = 0;
  for (let i = 0; i < s.length; i++) {
    const [x, z, y] = s[i]!;
    const [ax, az] = s[Math.max(0, i - 1)]!;
    const [bx, bz] = s[Math.min(s.length - 1, i + 1)]!;
    const tl = Math.hypot(bx - ax, bz - az) || 1;
    const nx = -(bz - az) / tl;
    const nz = (bx - ax) / tl;
    if (i > 0) along += Math.hypot(x - s[i - 1]![0], z - s[i - 1]![1]);
    pos.push(x + nx * half, y, z + nz * half, x - nx * half, y, z - nz * half);
    uvs.push(0, along, 1, along);
    if (i > 0) {
      const a = (i - 1) * 2;
      idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  const mat = new THREE.MeshStandardNodeMaterial({ roughness: 0.1, metalness: 0.05, transparent: true, side: THREE.DoubleSide });
  const uv = attribute('uv', 'vec2');
  const flow = time.mul(1.4);
  const n1 = mx_noise_float(vec2(uv.x.mul(3), uv.y.mul(0.6).sub(flow)));
  const n2 = mx_noise_float(vec2(uv.x.mul(7).add(3), uv.y.mul(1.5).sub(flow.mul(1.6))));
  mat.normalNode = vec3(n1.mul(0.25), 1, n2.mul(0.25)).normalize();
  const edge = uv.x.sub(0.5).abs().mul(2);
  const foam = smoothstepNode(0.72, 0.95, edge.add(n2.mul(0.08))).mul(n1.mul(0.4).add(0.7)).clamp(0, 1);
  mat.colorNode = mix(mix(color(0x3f86a0), color(0x24586e), float(1).sub(edge)).add(n1.mul(0.05)), color(0xeaf3f1), foam);
  mat.opacityNode = mix(float(0.85), float(0.95), foam);
  mat.roughnessNode = mix(float(0.1), float(0.6), foam);
  const ribbon = new THREE.Mesh(geo, mat);
  ribbon.position.y = 0.02;
  ribbon.receiveShadow = true;
  ribbon.name = 'river';
  const out: THREE.Mesh[] = [ribbon];
  if (r.fall && s.length > 1) out.push(buildFall(s, half));
  return out;
}

/** Water pouring off the rim: a curved sheet that thins and fades into spray as it falls. */
function buildFall(s: River['samples'], half: number): THREE.Mesh {
  const [x, z, y] = s[s.length - 1]!;
  const [px, pz] = s[s.length - 2]!;
  const l = Math.hypot(x - px, z - pz) || 1;
  const dx = (x - px) / l;
  const dz = (z - pz) / l;
  const nx = -dz;
  const nz = dx;
  const pos: number[] = [];
  const uvs: number[] = [];
  const idx: number[] = [];
  const rows = 24;
  const drop = 70;
  for (let j = 0; j <= rows; j++) {
    const t = j / rows;
    // Leaves the lip at the river's speed and curves down (a parabola), spreading a little.
    const out = 2.2 * t * drop * 0.12;
    const down = drop * t * t + 0.4 * t;
    const w = half * (1 + t * 0.8);
    const cx = x + dx * out;
    const cz = z + dz * out;
    pos.push(cx + nx * w, y - down, cz + nz * w, cx - nx * w, y - down, cz - nz * w);
    uvs.push(0, t, 1, t);
    if (j > 0) {
      const a = (j - 1) * 2;
      idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  const mat = new THREE.MeshStandardNodeMaterial({ roughness: 0.4, transparent: true, side: THREE.DoubleSide, depthWrite: false });
  const uv = attribute('uv', 'vec2');
  const streak = mx_noise_float(vec2(uv.x.mul(14), uv.y.mul(6).sub(time.mul(2.6)))).mul(0.5).add(0.5);
  const spray = mx_noise_float(vec2(uv.x.mul(5), uv.y.mul(3).sub(time.mul(1.2)))).mul(0.5).add(0.5);
  mat.colorNode = mix(color(0x6fa9bb), color(0xf2f8f8), streak.mul(0.7).add(uv.y.mul(0.5)).clamp(0, 1));
  const sides = float(1).sub(smoothstepNode(0.75, 1, uv.x.sub(0.5).abs().mul(2)));
  mat.opacityNode = streak.mul(0.5).add(0.45).mul(float(1).sub(uv.y).pow(1.4)).mul(sides).mul(spray.mul(0.4).add(0.8)).clamp(0, 1);
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'waterfall';
  mesh.renderOrder = 2;
  return mesh;
}

/** Animated water: two scrolling noise fields perturb the normal; depth tints the colour. */
function buildWater(world: StaticWorld): THREE.Mesh {
  const { terrain } = world;
  const mat = new THREE.MeshStandardNodeMaterial({ roughness: 0.08, metalness: 0.05, transparent: true });
  const uv = positionWorld.xz;
  const t = time.mul(0.25);
  const n1 = mx_noise_float(uv.mul(0.35).add(vec2(t, t.mul(0.7))));
  const n2 = mx_noise_float(uv.mul(0.9).sub(vec2(t.mul(0.6), t)));
  mat.normalNode = vec3(n1.mul(0.25), 1, n2.mul(0.25)).normalize();
  const shimmer = n1.mul(0.5).add(0.5);
  mat.colorNode = mix(color(0x1d4a63), color(0x3d7e95), shimmer.mul(0.6));
  mat.opacityNode = float(0.84);
  const water = new THREE.Mesh(new THREE.PlaneGeometry(terrain.size * 3, terrain.size * 3, 1, 1), mat);
  water.rotation.x = -Math.PI / 2;
  water.position.set(terrain.size / 2, terrain.waterLevel - 0.05, terrain.size / 2);
  water.receiveShadow = true;
  water.name = 'water';
  return water;
}

/**
 * Grass: merged blade geometry per 32 m chunk with wind sway in the vertex shader.
 * Chunks far from the camera focus are hidden.
 */
export class Grass {
  readonly group = new THREE.Group();
  private readonly chunks: THREE.Mesh[] = [];
  readonly wind = uniform(1);

  constructor(world: StaticWorld, density: number) {
    this.group.name = 'grass';
    if (density <= 0 || world.def.kind === 'dungeon') return;
    const mat = new THREE.MeshStandardNodeMaterial({ side: THREE.DoubleSide, roughness: 0.9 });
    const h = attribute('bladeH', 'float');
    const sway = sin(time.mul(1.8).add(positionLocal.x.mul(0.35)).add(positionLocal.z.mul(0.21))).mul(0.18).add(sin(time.mul(3.1).add(positionLocal.x)).mul(0.05));
    mat.positionNode = positionLocal.add(vec3(sway.mul(h).mul(this.wind), 0, sway.mul(h).mul(this.wind).mul(0.6)));
    mat.colorNode = attribute('color', 'vec3').mul(h.mul(0.55).add(0.6));
    mat.normalNode = normalWorld;
    const segs = pathSegments(world);
    const { terrain, nav } = world;
    const C = 32;
    for (let cz = 0; cz < terrain.size; cz += C) {
      for (let cx = 0; cx < terrain.size; cx += C) {
        const pos: number[] = [];
        const col: number[] = [];
        const hh: number[] = [];
        const count = Math.floor(C * C * 1.4 * density);
        for (let i = 0; i < count; i++) {
          const r1 = (hash2i(cx * 31 + i, cz * 17 + i * 3, 5) % 10000) / 10000;
          const r2 = (hash2i(cx * 13 + i * 7, cz * 29 + i, 9) % 10000) / 10000;
          const r3 = (hash2i(i, cx + cz * 7, 13) % 10000) / 10000;
          const x = cx + r1 * C;
          const z = cz + r2 * C;
          if (!nav.staticWalkable(Math.floor(x), Math.floor(z))) continue;
          const info = groundInfo(world, x, z, segs);
          if (info.grass < 0.35 || r3 > info.grass) continue;
          const y = terrain.heightAt(x, z);
          const height = 0.25 + r3 * 0.45;
          const a = r1 * Math.PI * 2;
          const w = 0.06;
          const dx = Math.cos(a) * w;
          const dz = Math.sin(a) * w;
          pos.push(x - dx, y, z - dz, x + dx, y, z + dz, x + Math.cos(a + 1.3) * 0.08, y + height, z + Math.sin(a + 1.3) * 0.08);
          const c = info.color.clone().lerp(new THREE.Color(0x9ab050), r2 * 0.4);
          for (let k = 0; k < 3; k++) col.push(c.r * 0.8, c.g * 0.9, c.b * 0.7);
          hh.push(0, 0, 1);
        }
        if (!pos.length) continue;
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
        geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
        geo.setAttribute('bladeH', new THREE.Float32BufferAttribute(hh, 1));
        geo.computeVertexNormals();
        geo.computeBoundingSphere();
        const mesh = new THREE.Mesh(geo, mat);
        mesh.userData.cx = cx + C / 2;
        mesh.userData.cz = cz + C / 2;
        mesh.receiveShadow = true;
        this.chunks.push(mesh);
        this.group.add(mesh);
      }
    }
  }

  update(focus: THREE.Vector3, range: number): void {
    for (const m of this.chunks) m.visible = Math.hypot(m.userData.cx - focus.x, m.userData.cz - focus.z) < range;
  }
}

/** Ray vs heightfield by marching then bisecting. */
export function raycastTerrain(world: StaticWorld, ray: THREE.Ray, maxDist = 800): THREE.Vector3 | null {
  const { terrain } = world;
  const p = new THREE.Vector3();
  let prevT = 0;
  const step = 0.5;
  const ground = (x: number, z: number): number => Math.max(terrain.heightAt(x, z), terrain.waterLevel);
  for (let t = step; t < maxDist; t += step) {
    ray.at(t, p);
    if (p.y <= ground(p.x, p.z)) {
      let lo = prevT;
      let hi = t;
      for (let i = 0; i < 12; i++) {
        const mid = (lo + hi) / 2;
        ray.at(mid, p);
        if (p.y <= ground(p.x, p.z)) hi = mid;
        else lo = mid;
      }
      ray.at(hi, p);
      return terrain.inBounds(p.x, p.z) && terrain.onShard(p.x, p.z) ? p : null;
    }
    prevT = t;
  }
  return null;
}
