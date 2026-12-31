import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Document } from '@gltf-transform/core';
import { describe, expect, it } from 'vitest';
import { buildBundle } from '../../packages/content/src/build';
import { bakeManifest, buildRegion, RegionManifest } from '@world/shared';
import { io, optimizeFile, triangles } from './optimize';

/** A subdivided plane: enough triangles for the simplifier to have work to do. */
function grid(doc: Document, n: number): void {
  const pos: number[] = [];
  const idx: number[] = [];
  for (let z = 0; z <= n; z++) for (let x = 0; x <= n; x++) pos.push(x / n, Math.sin(x * 0.3) * 0.05, z / n);
  for (let z = 0; z < n; z++)
    for (let x = 0; x < n; x++) {
      const a = z * (n + 1) + x;
      idx.push(a, a + n + 1, a + 1, a + 1, a + n + 1, a + n + 2);
    }
  const buf = doc.createBuffer();
  const prim = doc
    .createPrimitive()
    .setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(new Float32Array(pos)).setBuffer(buf))
    .setIndices(doc.createAccessor().setType('SCALAR').setArray(new Uint32Array(idx)).setBuffer(buf))
    .setMaterial(doc.createMaterial('stone').setBaseColorFactor([0.5, 0.5, 0.5, 1]));
  const mesh = doc.createMesh('plane').addPrimitive(prim);
  doc.createScene().addChild(doc.createNode('plane').setMesh(mesh));
}

describe('asset pipeline', () => {
  it('optimizes a model with meshopt compression and a simplified LOD', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pipe-'));
    const doc = new Document();
    grid(doc, 40);
    const src = join(dir, 'plane.glb');
    writeFileSync(src, await (await io()).writeBinary(doc));
    const r = await optimizeFile(src, join(dir, 'out'));
    expect(r.trianglesIn).toBe(3200);
    expect(r.triangles).toBeGreaterThan(0);
    expect(r.lod1Triangles).toBeLessThan(r.triangles);
    expect(r.overBudget).toBe(false);
    const back = await (await io()).read(r.out);
    expect(back.getRoot().listExtensionsUsed().map((e) => e.extensionName)).toContain('EXT_meshopt_compression');
    expect(triangles(back)).toBe(r.triangles);
  });

  it('a baked procedural region rebuilds identically through the manifest loader', () => {
    const bundle = buildBundle();
    const def = bundle.regions.find((d) => d.id === 'valley')!;
    const proc = buildRegion(def, 1337);
    const manifest = RegionManifest.parse(JSON.parse(JSON.stringify(bakeManifest(proc))));
    const baked = buildRegion({ ...def, generator: 'manifest', manifest: 'valley.manifest.json' }, 1337, { 'valley.manifest.json': manifest });
    expect(baked.terrain.heights).toEqual(proc.terrain.heights);
    expect(baked.props.length).toBe(proc.props.length);
    expect(Buffer.from(baked.nav.blocked).equals(Buffer.from(proc.nav.blocked))).toBe(true);
    expect(baked.nav.staticWalkable(def.spawn.x, def.spawn.z)).toBe(true);
  });
});
