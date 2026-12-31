import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Document } from '@gltf-transform/core';
import { PNG } from 'pngjs';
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

  it('compresses textures to KTX2 (ETC1S colour, UASTC normal map) with mipmaps', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pipe-'));
    const doc = new Document();
    grid(doc, 8);
    const png = (f: (x: number, y: number) => [number, number, number]): Uint8Array => {
      const img = new PNG({ width: 64, height: 64 });
      for (let y = 0; y < 64; y++)
        for (let x = 0; x < 64; x++) {
          const [r, g, b] = f(x, y);
          img.data.set([r, g, b, 255], (y * 64 + x) * 4);
        }
      return new Uint8Array(PNG.sync.write(img));
    };
    const prim = doc.getRoot().listMeshes()[0]!.listPrimitives()[0]!;
    const n = prim.getAttribute('POSITION')!.getCount();
    const uv = new Float32Array(n * 2).map((_, i) => (i % 7) / 7);
    prim.setAttribute('TEXCOORD_0', doc.createAccessor().setType('VEC2').setArray(uv).setBuffer(doc.getRoot().listBuffers()[0]!));
    const mat = prim.getMaterial()!;
    mat.setBaseColorTexture(doc.createTexture('albedo').setMimeType('image/png').setImage(png((x, y) => [x * 4, y * 4, 128])));
    mat.setNormalTexture(doc.createTexture('normal').setMimeType('image/png').setImage(png((x, y) => [128 + ((x * 5) % 40), 128 + ((y * 3) % 40), 240])));
    const src = join(dir, 'tex.glb');
    writeFileSync(src, await (await io()).writeBinary(doc));
    const r = await optimizeFile(src, join(dir, 'out'));
    expect(r.textures).toBe(2);
    const back = await (await io()).read(r.out);
    expect(back.getRoot().listExtensionsUsed().map((e) => e.extensionName)).toContain('KHR_texture_basisu');
    for (const t of back.getRoot().listTextures()) {
      expect(t.getMimeType()).toBe('image/ktx2');
      const img = t.getImage()!;
      // KTX2 identifier «KTX 20»; level count at byte 40 (64×64 → 7 mips).
      expect(Buffer.from(img.subarray(1, 7)).toString('latin1')).toBe('KTX 20');
      expect(new DataView(img.buffer, img.byteOffset).getUint32(40, true)).toBe(7);
    }
  }, 60_000);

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
