import * as THREE from 'three/webgpu';
import { attribute, color, float, mix, mx_noise_float, normalWorld, positionLocal, positionWorld, sin, time, uniform, vec2, vec3 } from 'three/tsl';
import { fbm2, hash2i, smoothstep, type StaticWorld } from '@world/shared';

export const CHUNK_SIZE = 64;

const GRASS_A = new THREE.Color(0x5a8a3a);
const GRASS_B = new THREE.Color(0x7d9a45);
const DIRT = new THREE.Color(0x8a6e4b);
const SAND = new THREE.Color(0xc8b483);
const ROCK = new THREE.Color(0x77716a);
const SNOW = new THREE.Color(0xe8edf2);
const STONE_A = new THREE.Color(0x4a4640);
const STONE_B = new THREE.Color(0x5e5850);

/** Distance from p to segment ab. */
function segDist(px: number, pz: number, ax: number, az: number, bx: number, bz: number): number {
  const dx = bx - ax;
  const dz = bz - az;
  const l2 = dx * dx + dz * dz || 1;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / l2));
  return Math.hypot(px - (ax + dx * t), pz - (az + dz * t));
}

/** Dirt paths from every building door to the village well (or region centre). */
function pathSegments(world: StaticWorld): [number, number, number, number][] {
  const hub = world.sites.find((s) => s.id === 'well') ?? { x: world.terrain.size / 2, z: world.terrain.size / 2 };
  return world.buildings.map((b) => [b.outside.x, b.outside.z, hub.x, hub.z]);
}

/** Per-vertex ground colour; also used by grass to decide where it grows. */
export function groundInfo(world: StaticWorld, x: number, z: number, segs = pathSegments(world)): { color: THREE.Color; grass: number } {
  const { terrain } = world;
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
  const h = terrain.vertex(x, z);
  const [, ny] = terrain.normalAt(x, z);
  const variation = fbm2(x * 0.08, z * 0.08, 991, 3);
  out.copy(GRASS_A).lerp(GRASS_B, variation);
  let path = 0;
  for (const s of segs) path = Math.max(path, 1 - smoothstep(0.8, 2.0, segDist(x, z, s[0], s[1], s[2], s[3])));
  const hub = world.sites.find((s) => s.id === 'well');
  if (hub) path = Math.max(path, 1 - smoothstep(4, 8, Math.hypot(x - hub.x, z - hub.z)));
  out.lerp(DIRT, path * (0.75 + 0.25 * variation));
  const sand = 1 - smoothstep(terrain.waterLevel + 0.2, terrain.waterLevel + 1.4, h);
  out.lerp(SAND, sand);
  const rock = smoothstep(0.86, 0.7, ny);
  out.lerp(ROCK, rock);
  const snow = smoothstep(22, 27, h) * smoothstep(0.7, 0.85, ny);
  out.lerp(SNOW, snow);
  return { color: out, grass: Math.max(0, 1 - path * 1.5 - sand * 2 - rock * 2 - snow * 2) };
}

/**
 * Terrain as 64 m chunk meshes (the unit of culling). Base colour is baked per
 * vertex (grass/dirt/sand/rock/snow splat); a TSL noise layer adds close-up detail.
 */
export function buildTerrain(world: StaticWorld): THREE.Group {
  const { terrain } = world;
  const group = new THREE.Group();
  group.name = 'terrain';
  const material = new THREE.MeshStandardNodeMaterial({ roughness: 0.95, metalness: 0 });
  const detail = mx_noise_float(positionWorld.xz.mul(1.7)).mul(0.08).add(mx_noise_float(positionWorld.xz.mul(0.31)).mul(0.07)).add(1);
  material.colorNode = attribute('color', 'vec3').mul(detail);
  const segs = pathSegments(world);

  for (let cz = 0; cz < terrain.size; cz += CHUNK_SIZE) {
    for (let cx = 0; cx < terrain.size; cx += CHUNK_SIZE) {
      const n = CHUNK_SIZE + 1;
      const pos = new Float32Array(n * n * 3);
      const nor = new Float32Array(n * n * 3);
      const col = new Float32Array(n * n * 3);
      for (let j = 0; j < n; j++) {
        for (let i = 0; i < n; i++) {
          const x = cx + i;
          const z = cz + j;
          const k = (j * n + i) * 3;
          pos[k] = x;
          pos[k + 1] = terrain.vertex(x, z);
          pos[k + 2] = z;
          const [nx, ny, nz] = terrain.normalAt(x, z);
          nor[k] = nx;
          nor[k + 1] = ny;
          nor[k + 2] = nz;
          const c = groundInfo(world, x, z, segs).color;
          col[k] = c.r;
          col[k + 1] = c.g;
          col[k + 2] = c.b;
        }
      }
      const idx: number[] = [];
      for (let j = 0; j < CHUNK_SIZE; j++) {
        for (let i = 0; i < CHUNK_SIZE; i++) {
          const a = j * n + i;
          idx.push(a, a + n, a + 1, a + 1, a + n, a + n + 1);
        }
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      geo.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
      geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
      geo.setIndex(idx);
      geo.computeBoundingSphere();
      const mesh = new THREE.Mesh(geo, material);
      mesh.name = `chunk_${cx / CHUNK_SIZE}_${cz / CHUNK_SIZE}`;
      mesh.receiveShadow = true;
      group.add(mesh);
    }
  }
  if (world.def.kind !== 'dungeon') group.add(buildWater(world));
  return group;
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
      return terrain.inBounds(p.x, p.z) ? p : null;
    }
    prevT = t;
  }
  return null;
}
