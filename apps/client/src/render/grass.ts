import * as THREE from 'three/webgpu';
import {
  attribute,
  cameraViewMatrix,
  clamp,
  float,
  floor,
  Fn,
  hash,
  instancedArray,
  instanceIndex,
  int,
  ivec2,
  mix,
  positionLocal,
  sin,
  smoothstep,
  step,
  textureLoad,
  time,
  uniform,
  varying,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import { pathSegments, type StaticWorld } from '@world/shared';
import { Grass, groundInfo } from './terrain';

/**
 * Grass generated on the GPU around the camera (DESIGN.md §10.4). The blades live on a
 * toroidal grid that follows the focus: a compute pass gives each grid slot the world
 * cell it covers now, with a jitter, turn and height hashed from that cell, its ground
 * height from the terrain and whether grass grows there from a density map. Slots that
 * wrap to the far side as the camera moves pick up their new cell, so the field never
 * ends and no blade is stored for the whole island. Wind sways it in the vertex stage.
 *
 * Same interface as the CPU `Grass` (merged blade cards per chunk), which WebGL2 and
 * low settings keep.
 */
export class ComputeGrass {
  readonly group = new THREE.Group();
  readonly wind = uniform(1);
  private readonly focus = uniform(new THREE.Vector2(-1e4, -1e4));
  private compute: THREE.ComputeNode | null = null;
  private placed = new THREE.Vector2(-1e4, -1e4);
  private readonly spacing: number;
  private readonly textures: THREE.DataTexture[] = [];
  readonly count: number;

  constructor(
    world: StaticWorld,
    density: number,
    private readonly renderer: THREE.WebGPURenderer,
  ) {
    this.group.name = 'grass';
    this.spacing = 0.45 / Math.sqrt(Math.max(0.25, density));
    const tile = 72;
    const K = Math.round(tile / this.spacing);
    this.count = density > 0 && world.def.kind !== 'dungeon' ? K * K : 0;
    if (!this.count) return;
    const { terrain, nav } = world;
    const res = terrain.size + 1;
    // Ground height per terrain vertex, and per vertex the ground colour plus grass density.
    const heights = new THREE.DataTexture(terrain.heights.slice(), res, res, THREE.RedFormat, THREE.FloatType);
    const ground = new Uint8Array(res * res * 4);
    const segs = pathSegments(world);
    for (let z = 0; z < res; z++)
      for (let x = 0; x < res; x++) {
        const info = groundInfo(world, x, z, segs);
        const i = (z * res + x) * 4;
        ground[i] = info.color.r * 255;
        ground[i + 1] = info.color.g * 255;
        ground[i + 2] = info.color.b * 255;
        const open = nav.staticWalkable(Math.min(x, terrain.size - 1), Math.min(z, terrain.size - 1)) && terrain.onShard(x, z, 1.5);
        ground[i + 3] = open ? Math.round(info.grass * 255) : 0;
      }
    const groundTex = new THREE.DataTexture(ground, res, res, THREE.RGBAFormat);
    for (const t of [heights, groundTex]) {
      t.magFilter = t.minFilter = THREE.NearestFilter;
      t.needsUpdate = true;
      this.textures.push(t);
    }
    const blades = instancedArray(this.count, 'vec4');
    const sp = float(this.spacing);
    const k = float(K);
    const fade = float(tile / 2);

    const place = Fn(() => {
      const gx = instanceIndex.mod(K).toFloat();
      const gz = instanceIndex.div(K).toFloat();
      // The world cell this slot covers: the copy of its column/row nearest the focus.
      const base = this.focus.div(sp);
      const cx = gx.add(floor(base.x.sub(gx).div(k).add(0.5)).mul(k));
      const cz = gz.add(floor(base.y.sub(gz).div(k).add(0.5)).mul(k));
      const seed = cx.mul(12.9898).add(cz.mul(78.233));
      const r1 = hash(seed);
      const r2 = hash(seed.add(1.7));
      const r3 = hash(seed.add(3.1));
      const px = cx.add(r1).mul(sp);
      const pz = cz.add(r2).mul(sp);
      // Bilinear ground height from the four surrounding terrain vertices.
      const fx = clamp(px, 0, terrain.size - 1.001);
      const fz = clamp(pz, 0, terrain.size - 1.001);
      const ix = int(floor(fx));
      const iz = int(floor(fz));
      const tx = fx.sub(floor(fx));
      const tz = fz.sub(floor(fz));
      const h00 = textureLoad(heights, ivec2(ix, iz)).r;
      const h10 = textureLoad(heights, ivec2(ix.add(1), iz)).r;
      const h01 = textureLoad(heights, ivec2(ix, iz.add(1))).r;
      const h11 = textureLoad(heights, ivec2(ix.add(1), iz.add(1))).r;
      const y = mix(mix(h00, h10, tx), mix(h01, h11, tx), tz);
      const dens = textureLoad(groundTex, ivec2(int(fx.add(0.5)), int(fz.add(0.5)))).a;
      const inside = step(0, px).mul(step(px, float(terrain.size))).mul(step(0, pz)).mul(step(pz, float(terrain.size)));
      // Grass grows where the map says (≥ 0.35), thinning with it; slots fade out at the tile's edge.
      const grows = step(0.35, dens).mul(step(r3, dens));
      const far = vec2(px, pz).sub(this.focus).length();
      const edge = float(1).sub(smoothstep(fade.sub(10), fade.sub(1), far));
      const height = float(0.25).add(r3.mul(0.45)).mul(grows).mul(inside).mul(edge);
      blades.element(instanceIndex).assign(vec4(px, y, pz, height));
    });
    this.compute = place().compute(this.count);

    // One blade: a thin triangle, 1 m tall before scaling.
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute([-0.06, 0, 0, 0.06, 0, 0, 0.03, 1, 0.05], 3));
    geo.setAttribute('bladeH', new THREE.Float32BufferAttribute([0, 0, 1], 1));
    const mat = new THREE.MeshStandardNodeMaterial({ side: THREE.DoubleSide, roughness: 0.9 });
    const b = blades.element(instanceIndex);
    const hb = attribute('bladeH', 'float');
    const turn = hash(b.x.mul(3.7).add(b.z.mul(5.3))).mul(Math.PI * 2);
    const cs = turn.cos();
    const sn = turn.sin();
    const lp = positionLocal;
    const local = vec3(lp.x.mul(cs).sub(lp.z.mul(sn)), lp.y.mul(b.w), lp.x.mul(sn).add(lp.z.mul(cs)));
    const sway = sin(time.mul(1.8).add(b.x.mul(0.35)).add(b.z.mul(0.21))).mul(0.18).add(sin(time.mul(3.1).add(b.x)).mul(0.05));
    const bend = sway.mul(hb).mul(b.w).mul(this.wind);
    mat.positionNode = b.xyz.add(local).add(vec3(bend, 0, bend.mul(0.6)));
    const tint = varying(textureLoad(groundTex, ivec2(int(clamp(b.x, 0, terrain.size)), int(clamp(b.z, 0, terrain.size)))).rgb.mul(vec3(0.8, 0.9, 0.7)));
    const shade = varying(hb.mul(0.55).add(0.6));
    mat.colorNode = tint.mul(shade);
    mat.normalNode = cameraViewMatrix.mul(vec4(0, 1, 0, 0)).xyz.normalize();
    const mesh = new THREE.InstancedMesh(geo, mat, this.count);
    mesh.frustumCulled = false;
    mesh.receiveShadow = true;
    mesh.name = 'grass-gpu';
    this.group.add(mesh);
  }

  /** Re-place the blades when the focus has moved a slot or more. */
  update(focus: THREE.Vector3, _range?: number): void {
    if (!this.compute || this.placed.distanceTo(new THREE.Vector2(focus.x, focus.z)) < this.spacing) return;
    this.placed.set(focus.x, focus.z);
    this.focus.value.set(focus.x, focus.z);
    void this.renderer.compute(this.compute);
  }

  dispose(): void {
    for (const t of this.textures) t.dispose();
  }
}

/** Either grass implementation: both expose `group`, `wind` and `update(focus)`. */
export type GrassField = Grass | ComputeGrass;

/**
 * Compute-pass grass on the WebGPU backend, merged blade cards on WebGL2 (DESIGN.md
 * §10.4). `?grass=gpu` or `?grass=cards` overrides the choice (three also runs compute
 * on WebGL2, through transform feedback).
 */
export function makeGrass(world: StaticWorld, density: number, renderer: THREE.WebGPURenderer): GrassField {
  const pick = new URLSearchParams(location.search).get('grass');
  const webgpu = (renderer.backend as { isWebGPUBackend?: boolean }).isWebGPUBackend === true;
  if (pick === 'gpu' || (pick !== 'cards' && webgpu)) {
    try {
      return new ComputeGrass(world, density, renderer);
    } catch (err) {
      console.warn('[grass] compute grass unavailable', err);
    }
  }
  return new Grass(world, density);
}
