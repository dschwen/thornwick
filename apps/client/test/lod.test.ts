import * as THREE from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import { buildRegion, VOID_HEIGHT } from '@world/shared';
import { buildBundle } from '../../../packages/content/src/build';
import { cellDirection, cellOf } from '../src/render/impostor';
import { NODE_GRID, TerrainView } from '../src/render/terrain';

describe('octahedral impostor atlas (DESIGN.md §10.4)', () => {
  it('maps every cell direction back to its own cell, covering the upper hemisphere', () => {
    for (let j = 0; j < 8; j++)
      for (let i = 0; i < 8; i++) {
        const d = cellDirection(i, j);
        expect(d.y).toBeGreaterThanOrEqual(0);
        expect(d.length()).toBeCloseTo(1, 6);
        expect(cellOf(d)).toEqual([i, j]);
      }
    // Any view from above lands in a cell whose direction is close to it.
    for (let k = 0; k < 500; k++) {
      const v = new THREE.Vector3(Math.cos(k * 1.7), 0.05 + (k % 19) / 19, Math.sin(k * 1.7)).normalize();
      const [i, j] = cellOf(v);
      expect(cellDirection(i, j).angleTo(v)).toBeLessThan(0.45);
    }
  });
});

describe('terrain quadtree (DESIGN.md §10.4)', () => {
  const bundle = buildBundle();
  const def = bundle.regions.find((d) => d.id === 'oljaer')!;
  const world = buildRegion(def, 1337, bundle.manifests);

  const visible = (t: TerrainView): THREE.Mesh[] => t.children.filter((c): c is THREE.Mesh => c.name.startsWith('terrain_') && c.visible);
  const sizeOf = (m: THREE.Mesh): [number, number, number] => m.name.split('_').slice(1).map(Number) as [number, number, number];

  it('covers the region exactly once, fine near the focus and coarse far away', () => {
    const t = new TerrainView(world);
    t.update(new THREE.Vector3(20, 0, 20));
    const nodes = visible(t).map(sizeOf);
    const covered = nodes.reduce((a, [s, x, z]) => a + Math.min(s, world.terrain.size - x) * Math.min(s, world.terrain.size - z), 0);
    expect(covered).toBe(world.terrain.size ** 2);
    const at = (px: number, pz: number): number => nodes.find(([s, x, z]) => px >= x && px < x + s && pz >= z && pz < z + s)![0];
    expect(at(20, 20)).toBe(NODE_GRID);
    expect(at(240, 240)).toBeGreaterThan(NODE_GRID);
    expect(t.visibleNodes).toBe(nodes.length);
    expect(nodes.length).toBeLessThan((world.terrain.size / NODE_GRID) ** 2);
  });

  it('every node has skirts hanging below its edges and matches the heightfield on its grid', () => {
    const t = new TerrainView(world);
    for (const m of t.children.filter((c): c is THREE.Mesh => c.name.startsWith('terrain_'))) {
      const [s, x0, z0] = sizeOf(m);
      const pos = m.geometry.getAttribute('position');
      const n = NODE_GRID + 1;
      const step = s / NODE_GRID;
      expect(pos.count).toBe(n * n + 4 * n);
      for (const k of [0, n * n - 1, (n * n) >> 1]) {
        const x = Math.min(x0 + (k % n) * step, world.terrain.size);
        const z = Math.min(z0 + Math.floor(k / n) * step, world.terrain.size);
        // Samples off the shard's edge are pulled onto the rim instead (terrain.ts).
        if (world.terrain.vertex(x, z) > VOID_HEIGHT + 1) expect(pos.getY(k)).toBeCloseTo(world.terrain.vertex(x, z), 5);
        else expect(pos.getY(k)).toBeGreaterThan(VOID_HEIGHT + 10);
      }
      // Skirt vertex under the first corner.
      expect(pos.getY(n * n)).toBeLessThan(pos.getY(0) - step);
    }
  });
});
