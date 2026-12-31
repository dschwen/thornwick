import { clamp, fbm2, lerp, smoothstep } from '../math';

export interface TerrainConfig {
  seed: number;
  /** World edge length in metres. Heights are stored at 1 m spacing. */
  size: number;
  waterLevel: number;
}

/**
 * Heightfield terrain (1 m spacing). Built from a generator (valley noise, flat
 * dungeon floor) or from a Blender-exported heightmap; queries are identical.
 */
export class Terrain {
  /** Vertices per edge (size + 1). */
  readonly res: number;

  constructor(readonly size: number, readonly waterLevel: number, readonly heights: Float32Array) {
    this.res = size + 1;
    if (heights.length !== this.res * this.res) throw new Error(`Heightmap must have ${this.res * this.res} samples`);
  }

  /** Procedural valley: fBm hills, a mountain rim and a flattened village plateau. */
  static valley(cfg: TerrainConfig): Terrain {
    const res = cfg.size + 1;
    const h = new Float32Array(res * res);
    for (let z = 0; z < res; z++) for (let x = 0; x < res; x++) h[z * res + x] = Terrain.valleyHeight(x, z, cfg.seed, cfg.size);
    return new Terrain(cfg.size, cfg.waterLevel, h);
  }

  static flat(size: number, height = 0, waterLevel = -10): Terrain {
    return new Terrain(size, waterLevel, new Float32Array((size + 1) * (size + 1)).fill(height));
  }

  private static valleyHeight(x: number, z: number, seed: number, size: number): number {
    const c = size / 2;
    const dx = x - c;
    const dz = z - c;
    const d = Math.sqrt(dx * dx + dz * dz);
    let h = (fbm2(x * 0.012, z * 0.012, seed, 5) - 0.5) * 30;
    h += (fbm2(x * 0.06, z * 0.06, seed + 77, 3) - 0.5) * 2.5;
    // Mountain rim around the playable valley.
    h += smoothstep(size * 0.34, size * 0.5, d) * 26;
    // Flattened plateau for the starting village.
    h = lerp(h, 2.5, 1 - smoothstep(30, 48, d));
    return h;
  }

  /** Height at an integer vertex, clamped to the map. */
  vertex(ix: number, iz: number): number {
    const x = clamp(ix, 0, this.res - 1);
    const z = clamp(iz, 0, this.res - 1);
    return this.heights[z * this.res + x]!;
  }

  /** Bilinear height at world position. */
  heightAt(x: number, z: number): number {
    const fx = clamp(x, 0, this.size);
    const fz = clamp(z, 0, this.size);
    const ix = Math.min(Math.floor(fx), this.size - 1);
    const iz = Math.min(Math.floor(fz), this.size - 1);
    const tx = fx - ix;
    const tz = fz - iz;
    const h00 = this.vertex(ix, iz);
    const h10 = this.vertex(ix + 1, iz);
    const h01 = this.vertex(ix, iz + 1);
    const h11 = this.vertex(ix + 1, iz + 1);
    return lerp(lerp(h00, h10, tx), lerp(h01, h11, tx), tz);
  }

  /** Unnormalised normal via central differences (x, y, z). */
  normalAt(x: number, z: number): [number, number, number] {
    const e = 0.5;
    const nx = this.heightAt(x - e, z) - this.heightAt(x + e, z);
    const nz = this.heightAt(x, z - e) - this.heightAt(x, z + e);
    const ny = 2 * e;
    const len = Math.sqrt(nx * nx + ny * ny + nz * nz);
    return [nx / len, ny / len, nz / len];
  }

  inBounds(x: number, z: number): boolean {
    return x >= 0 && z >= 0 && x <= this.size && z <= this.size;
  }
}
