import type { StaticWorld } from '@world/shared';

type Rapier = typeof import('@dimforge/rapier3d-compat');
type RWorld = InstanceType<Rapier['World']>;

let rapier: Promise<Rapier> | null = null;

/** Rapier is loaded on demand (DESIGN.md §3: "when needed"): its WASM stays off the start-up path. */
function loadRapier(): Promise<Rapier> {
  rapier ??= import('@dimforge/rapier3d-compat').then(async (m) => {
    const R = ((m as unknown as { default?: Rapier }).default ?? m) as Rapier;
    await R.init();
    return R;
  });
  return rapier;
}

/** Height of the collision boxes over wall cells (dungeon walls render 3.2 m tall). */
const WALL_H = 3.2;

/**
 * Camera collision (DESIGN.md §3, §10.1): a static Rapier world per region with the
 * terrain as a triangle mesh, every sight-blocking nav cell (dungeon walls, building
 * walls, Blender `COL` boxes) as merged boxes, and the `COL` boxes at their true
 * height. The tactical camera casts a ray from the party to where it wants to be and
 * stops short of the first hit, so a tilted-up or low view never ends up inside a
 * wall or behind a hill. Client-only: the simulation does not use it.
 */
export class CameraCollision {
  private world: RWorld | null = null;
  private R: Rapier | null = null;
  private disposed = false;
  /** Colliders built, for tests and the debug overlay. */
  colliders = 0;

  constructor(world: StaticWorld) {
    loadRapier()
      .then((R) => {
        if (!this.disposed) this.build(R, world);
      })
      .catch((err) => console.warn('[camera] collision unavailable:', err));
  }

  get ready(): boolean {
    return this.world !== null;
  }

  private build(R: Rapier, w: StaticWorld): void {
    const world = new R.World({ x: 0, y: 0, z: 0 });
    const t = w.terrain;
    const size = t.size;
    // Terrain: a 1 m triangle grid (2 m on big shards).
    const step = size > 320 ? 2 : 1;
    const n = Math.floor(size / step) + 1;
    const verts = new Float32Array(n * n * 3);
    for (let j = 0; j < n; j++)
      for (let i = 0; i < n; i++) {
        const k = (j * n + i) * 3;
        verts[k] = i * step;
        verts[k + 1] = t.heightAt(i * step, j * step);
        verts[k + 2] = j * step;
      }
    const idx = new Uint32Array((n - 1) * (n - 1) * 6);
    let q = 0;
    for (let j = 0; j < n - 1; j++)
      for (let i = 0; i < n - 1; i++) {
        const a = j * n + i;
        idx.set([a, a + n, a + 1, a + 1, a + n, a + n + 1], q);
        q += 6;
      }
    world.createCollider(R.ColliderDesc.trimesh(verts, idx));
    let count = 1;
    // Sight-blocking cells, merged into runs along x.
    const nav = w.nav;
    for (let z = 0; z < nav.height; z++) {
      let x = 0;
      while (x < nav.width) {
        if (!nav.opaque[z * nav.width + x]) {
          x++;
          continue;
        }
        const x0 = x;
        let base = Infinity;
        while (x < nav.width && nav.opaque[z * nav.width + x]) base = Math.min(base, t.heightAt(x++ + 0.5, z + 0.5));
        const hx = (x - x0) / 2;
        world.createCollider(R.ColliderDesc.cuboid(hx, WALL_H / 2, 0.5).setTranslation(x0 + hx, base + WALL_H / 2, z + 0.5));
        count++;
      }
    }
    for (const c of w.colliders ?? []) {
      world.createCollider(R.ColliderDesc.cuboid(c.hx, c.hy, c.hz).setTranslation(c.x, c.y, c.z));
      count++;
    }
    world.step();
    this.R = R;
    this.world = world;
    this.colliders = count;
  }

  /**
   * Distance along the unit direction `dir` from `origin` to the first collider, or
   * `max` when nothing is hit (or Rapier is still loading).
   */
  cast(origin: { x: number; y: number; z: number }, dir: { x: number; y: number; z: number }, max: number): number {
    if (!this.world || !this.R) return max;
    const hit = this.world.castRay(new this.R.Ray(origin, dir), max, true);
    if (!hit) return max;
    const toi = (hit as unknown as { timeOfImpact?: number; toi?: number }).timeOfImpact ?? (hit as unknown as { toi: number }).toi;
    return Math.min(max, toi);
  }

  dispose(): void {
    this.disposed = true;
    this.world?.free();
    this.world = null;
  }
}
