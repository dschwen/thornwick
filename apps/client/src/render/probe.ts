import * as THREE from 'three/webgpu';
import { LightProbeGrid } from 'three/addons/lighting/LightProbeGrid.js';
import type { Building } from '@world/shared';

/**
 * Interior light probes (DESIGN.md §10.2). One grid of 3×2×3 L2 spherical-harmonic
 * irradiance probes moves to the building the party is in and is baked there: lamp and
 * hearth light, daylight through the door, the colour of the walls. Inside, it takes
 * over from the flat sky ambient, so interiors get light that comes from somewhere.
 * It is baked again each game hour while the party stays, as the light outside changes.
 * The grid only lights fragments inside its box, so one is enough for any town.
 */
export class InteriorProbe {
  private grid: LightProbeGrid | null = null;
  private key = '';
  private bakedHour = -1;
  /** 0 outdoors … 1 inside a baked building (eased). */
  weight = 0;

  constructor(private readonly scene: THREE.Scene) {}

  update(renderer: THREE.WebGPURenderer, building: (Building & { y: number }) | null, hour: number, dt: number): number {
    const key = building ? `${building.id}:${building.x}:${building.z}` : '';
    if (building && (key !== this.key || Math.floor(hour) !== this.bakedHour)) {
      try {
        this.bake(renderer, building);
        this.key = key;
        this.bakedHour = Math.floor(hour);
      } catch (err) {
        console.warn('[probe] bake failed', err);
        this.key = key;
        this.bakedHour = Math.floor(hour);
      }
    }
    const target = building && key === this.key && this.grid?.texture ? 1 : 0;
    this.weight += (target - this.weight) * (1 - Math.exp(-dt * 3));
    if (this.grid) this.grid.intensity = this.weight;
    return this.weight;
  }

  private bake(renderer: THREE.WebGPURenderer, b: Building & { y: number }): void {
    const w = b.hx * 2;
    const d = b.hz * 2;
    const h = b.height;
    if (!this.grid) this.grid = new LightProbeGrid(w, h, d, 3, 2, 3);
    const g = this.grid;
    g.width = w;
    g.height = h;
    g.depth = d;
    g.position.set(b.x, b.y + h / 2, b.z);
    g.updateMatrixWorld();
    g.updateBoundingBox();
    // The grid must not light its own capture.
    g.intensity = 0;
    if (g.parent) this.scene.remove(g);
    g.bake(renderer, this.scene, { cubemapSize: 8, near: 0.05, far: Math.max(w, d) + 8 });
    this.scene.add(g);
  }

  dispose(): void {
    if (this.grid) {
      this.scene.remove(this.grid);
      this.grid.dispose();
    }
  }
}
