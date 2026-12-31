import { clamp, detAtan2, detLen, detSinCos, fbm2, lerp, smoothstep } from '../math';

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
/** Heights at or below this are open sky (off the edge of a shard). */
export const VOID_HEIGHT = -60;
/** Samples in an island outline. */
export const OUTLINE_SAMPLES = 256;

export interface IslandShape {
  cx: number;
  cz: number;
  /** Edge radius at OUTLINE_SAMPLES evenly spaced angles (angle = atan2(z − cz, x − cx)). */
  outline: Float32Array;
}

export interface ShardConfig {
  seed: number;
  size: number;
  radius: number;
  wobble: number;
  relief: number;
  plateau: number;
  plateauHeight: number;
}

export class Terrain {
  /** Vertices per edge (size + 1). */
  readonly res: number;

  constructor(readonly size: number, readonly waterLevel: number, readonly heights: Float32Array, readonly island: IslandShape | null = null) {
    this.res = size + 1;
    if (heights.length !== this.res * this.res) throw new Error(`Heightmap must have ${this.res * this.res} samples`);
  }

  /**
   * A floating shard: wobbly outline, rolling relief, a flat plateau at the
   * centre and a sheer drop at the edge. Everything outside is VOID_HEIGHT.
   */
  static shard(cfg: ShardConfig): Terrain {
    const res = cfg.size + 1;
    const c = cfg.size / 2;
    const island = islandShape(cfg);
    const h = new Float32Array(res * res);
    for (let z = 0; z < res; z++) {
      for (let x = 0; x < res; x++) {
        const dx = x - c;
        const dz = z - c;
        const d = Math.sqrt(dx * dx + dz * dz);
        const edge = edgeRadius(island, x, z);
        if (d > edge) {
          h[z * res + x] = VOID_HEIGHT;
          continue;
        }
        let v = (fbm2(x * 0.014, z * 0.014, cfg.seed, 5) - 0.5) * cfg.relief * 2;
        v += (fbm2(x * 0.06, z * 0.06, cfg.seed + 77, 3) - 0.5) * 2.2;
        // Ground rises a little towards the rim, then breaks off: a lip, not a slope into the void.
        v += smoothstep(edge * 0.55, edge * 0.95, d) * cfg.relief * 0.35;
        if (cfg.plateau > 0) v = lerp(v, cfg.plateauHeight, 1 - smoothstep(cfg.plateau * 0.75, cfg.plateau * 1.2, d));
        h[z * res + x] = v;
      }
    }
    return new Terrain(cfg.size, -1000, h, island);
  }

  /** Inside the shard's outline (always true for regions that are not islands). */
  onShard(x: number, z: number, margin = 0): boolean {
    if (!this.island) return true;
    const dx = x - this.island.cx;
    const dz = z - this.island.cz;
    return Math.sqrt(dx * dx + dz * dz) < edgeRadius(this.island, x, z) - margin;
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

  /** Distance from (x, z) to the shard edge, positive inside (Infinity when not an island). */
  edgeDistance(x: number, z: number): number {
    if (!this.island) return Infinity;
    return edgeRadius(this.island, x, z) - detLen(x - this.island.cx, z - this.island.cz);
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

/** The outline of a shard island (deterministic from seed, radius and wobble). */
export function islandShape(cfg: Pick<ShardConfig, 'seed' | 'size' | 'radius' | 'wobble'>): IslandShape {
  const outline = new Float32Array(OUTLINE_SAMPLES);
  for (let i = 0; i < OUTLINE_SAMPLES; i++) {
    const a = (i / OUTLINE_SAMPLES) * Math.PI * 2;
    const [sa, ca] = detSinCos(a);
    const n = fbm2(ca * 1.7 + 11, sa * 1.7 + 5, cfg.seed + 909, 4) - 0.5;
    outline[i] = cfg.radius * (1 + cfg.wobble * 2.4 * n);
  }
  return { cx: cfg.size / 2, cz: cfg.size / 2, outline };
}

/** Outline radius in the direction of (x, z), interpolated between samples. */
export function edgeRadius(island: IslandShape, x: number, z: number): number {
  const a = detAtan2(z - island.cz, x - island.cx);
  const f = (((a / (Math.PI * 2)) % 1) + 1) % 1 * OUTLINE_SAMPLES;
  const i = Math.floor(f);
  const t = f - i;
  const o = island.outline;
  return o[i % OUTLINE_SAMPLES]! * (1 - t) + o[(i + 1) % OUTLINE_SAMPLES]! * t;
}
