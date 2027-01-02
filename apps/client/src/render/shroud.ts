import * as THREE from 'three/webgpu';
import { fogBits, fogDecode, fogHas, fogIndex, fogSet, fogSpec, seenCells, type FogSpec, type ServerMsg, type StaticWorld } from '@world/shared';

/** Texel values of the shroud texture: never seen, seen before, in sight now. */
export const SHROUD = { dark: 0, remembered: 140, seen: 255 } as const;

/**
 * The client's fog of war (DESIGN.md §15.1). The explored grids come from the server
 * (it decides what a player has seen); what is in sight *now* is worked out here from
 * every party in the region, with the same sight rules. The result is a byte per cell,
 * uploaded as a texture the shroud pass reads (see Engine), and queried by the camera
 * (where it may look) and the entity views (what is drawn).
 */
export class FogView {
  /** Explored bits by region, once that region's grid size is known. */
  private readonly grids = new Map<string, Uint8Array>();
  /** What arrived for regions not built yet (their grid size is not known before). */
  private readonly pendingFull = new Map<string, string>();
  private readonly pendingAdd = new Map<string, number[]>();
  private world: StaticWorld | null = null;
  spec: FogSpec | null = null;
  /** In sight now, a byte per cell of the current region. */
  private seen = new Uint8Array(0);
  /** The texture the shroud pass samples; replaced when the grid size changes. */
  texture = blank();
  /** Bumped whenever the explored or seen cells change (the map redraws on it). */
  version = 0;
  /** Whether the server has sent a grid for the current region (else nothing is hidden). */
  get active(): boolean {
    return !!this.world && this.grids.has(this.world.region);
  }

  constructor(private readonly onTexture: (t: THREE.DataTexture, extent: number) => void) {}

  receive(m: Extract<ServerMsg, { t: 'fog' }>): void {
    for (const [r, b64] of Object.entries(m.full ?? {})) {
      this.pendingFull.set(r, b64);
      this.pendingAdd.delete(r);
      this.grids.delete(r);
    }
    for (const [r, cells] of Object.entries(m.add ?? {})) {
      const g = this.grids.get(r);
      if (g) for (const i of cells) fogSet(g, i);
      else this.pendingAdd.set(r, [...(this.pendingAdd.get(r) ?? []), ...cells]);
    }
    if (this.world) this.adopt(this.world);
    this.version++;
  }

  /** The region the view is in now. */
  setWorld(world: StaticWorld): void {
    const spec = fogSpec(world);
    const resized = !this.spec || spec.n !== this.spec.n;
    this.world = world;
    this.spec = spec;
    this.adopt(world);
    if (resized) {
      this.texture.dispose();
      this.texture = new THREE.DataTexture(new Uint8Array(spec.n * spec.n), spec.n, spec.n, THREE.RedFormat, THREE.UnsignedByteType);
      this.texture.magFilter = THREE.LinearFilter;
      this.texture.minFilter = THREE.LinearFilter;
      this.texture.needsUpdate = true;
      this.seen = new Uint8Array(spec.n * spec.n);
    }
    this.onTexture(this.texture, spec.n * spec.cell);
    this.version++;
  }

  /** Decode what waited for this region's grid size. */
  private adopt(world: StaticWorld): void {
    const r = world.region;
    const spec = fogSpec(world);
    const full = this.pendingFull.get(r);
    if (full !== undefined) {
      this.grids.set(r, fogDecode(spec, full) ?? fogBits(spec));
      this.pendingFull.delete(r);
    }
    const add = this.pendingAdd.get(r);
    if (add) {
      const g = this.grids.get(r) ?? fogBits(spec);
      for (const i of add) fogSet(g, i);
      this.grids.set(r, g);
      this.pendingAdd.delete(r);
    }
  }

  /** Explored bits of a region (for the map), if known. */
  gridOf(region: string): Uint8Array | undefined {
    return this.grids.get(region);
  }

  explored(x: number, z: number): boolean {
    if (!this.active) return true;
    return fogHas(this.grids.get(this.world!.region)!, fogIndex(this.spec!, x, z));
  }

  visible(x: number, z: number): boolean {
    if (!this.active) return true;
    const i = fogIndex(this.spec!, x, z);
    return i >= 0 && this.seen[i] === 1;
  }

  /** Whether (x, z) is explored ground or within `margin` metres of it (the camera's leash). */
  nearExplored(x: number, z: number, margin: number): boolean {
    if (!this.active) return true;
    const { cell } = this.spec!;
    const g = this.grids.get(this.world!.region)!;
    const r = Math.ceil(margin / cell);
    for (let dz = -r; dz <= r; dz++) for (let dx = -r; dx <= r; dx++) {
      const px = x + dx * cell;
      const pz = z + dz * cell;
      if (Math.hypot(dx * cell, dz * cell) <= margin + cell * 0.5 && fogHas(g, fogIndex(this.spec!, px, pz))) return true;
    }
    return false;
  }

  /** Recompute what is in sight from the viewers and refresh the texture. */
  update(viewers: { x: number; z: number }[]): void {
    if (!this.world || !this.spec) return;
    const spec = this.spec;
    const next = new Uint8Array(spec.n * spec.n);
    for (const v of viewers) seenCells(this.world, spec, v.x, v.z, (i) => (next[i] = 1), (i) => next[i] === 1);
    const g = this.grids.get(this.world.region);
    const data = this.texture.image.data as Uint8Array;
    let changed = false;
    for (let i = 0; i < next.length; i++) {
      const val = !g ? SHROUD.seen : next[i] ? SHROUD.seen : fogHas(g, i) ? SHROUD.remembered : SHROUD.dark;
      if (data[i] !== val) {
        data[i] = val;
        changed = true;
      }
    }
    if (changed || next.some((v, i) => v !== this.seen[i])) {
      this.seen = next;
      this.texture.needsUpdate = true;
      this.version++;
    }
  }
}

function blank(): THREE.DataTexture {
  const t = new THREE.DataTexture(new Uint8Array([255]), 1, 1, THREE.RedFormat, THREE.UnsignedByteType);
  t.needsUpdate = true;
  return t;
}
