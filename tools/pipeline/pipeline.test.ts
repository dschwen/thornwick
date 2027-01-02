import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Document } from '@gltf-transform/core';
import { PNG } from 'pngjs';
import { describe, expect, it } from 'vitest';
import { buildBundle } from '../../packages/content/src/build';
import { bakeManifest, buildRegion, groundWeights, proceduralWeights, RegionManifest } from '@world/shared';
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

describe('asset pipeline (DESIGN.md §13.2)', () => {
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
    const def = bundle.regions.find((d) => d.id === 'oljaer')!;
    const proc = buildRegion(def, 1337);
    const manifest = RegionManifest.parse(JSON.parse(JSON.stringify(bakeManifest(proc))));
    const baked = buildRegion({ ...def, generator: 'manifest', manifest: 'oljaer.manifest.json' }, 1337, { 'oljaer.manifest.json': manifest });
    expect(baked.terrain.heights).toEqual(proc.terrain.heights);
    expect(baked.props.length).toBe(proc.props.length);
    expect(Buffer.from(baked.nav.blocked).equals(Buffer.from(proc.nav.blocked))).toBe(true);
    expect(baked.nav.staticWalkable(def.spawn.x, def.spawn.z)).toBe(true);
  }, 30_000);

  it('a baked splat map reproduces the procedural ground layers, and painting overrides them', () => {
    const bundle = buildBundle();
    const def = bundle.regions.find((d) => d.id === 'oljaer')!;
    const proc = buildRegion(def, 1337);
    expect(proc.splat).toBeUndefined();
    const manifest = RegionManifest.parse(JSON.parse(JSON.stringify(bakeManifest(proc, { splat: true }))));
    const mdef = { ...def, generator: 'manifest' as const, manifest: 'm' };
    const baked = buildRegion(mdef, 1337, { m: manifest });
    const res = proc.terrain.size + 1;
    expect(baked.splat!.length).toBe(res * res * 4);
    // Visual-only: painting must not change the world hash (no desync between peers).
    expect(baked.hash).toBe(buildRegion(mdef, 1337, { m: { ...manifest, splat: undefined } }).hash);
    let maxErr = 0;
    for (let z = 0; z < res; z += 7)
      for (let x = 0; x < res; x += 7) {
        const a = proceduralWeights(proc, x, z);
        const b = groundWeights(baked, x, z);
        for (const k of ['path', 'sand', 'rock', 'snow'] as const) maxErr = Math.max(maxErr, Math.abs(a[k] - b[k]));
      }
    expect(maxErr).toBeLessThanOrEqual(0.5 / 255 + 1e-9);
    baked.splat!.set([255, 0, 0, 0], (50 * res + 60) * 4);
    expect(groundWeights(baked, 60, 50)).toEqual({ path: 1, sand: 0, rock: 0, snow: 0 });
  }, 30_000);
});

describe('authored assets: per-kind budgets, LODs and clips (DESIGN.md §13.4, ROADMAP 8)', () => {
  it('holds characters, creatures and props to their own budgets', async () => {
    const { budgetFor, overBudget, BUDGET, LOD1_MAX_RATIO } = await import('./optimize');
    expect(budgetFor('character_warden').triangles).toBe(12_000);
    expect(budgetFor('creature_wolf').triangles).toBe(8_000);
    expect(budgetFor('prop_tent').triangles).toBe(4_000);
    expect(budgetFor('oak')).toEqual(BUDGET);
    expect(overBudget('prop_tent', 3_000, 50_000, 1_000)).toBe(false);
    expect(overBudget('prop_tent', 5_000, 50_000, 1_000)).toBe(true);
    expect(overBudget('character_human', 9_000, 500_000, 3_000)).toBe(true);
    // A LOD1 that keeps most of the triangles fails; tiny models are exempt.
    expect(overBudget('creature_rat', 6_000, 100_000, 6_000 * LOD1_MAX_RATIO + 1)).toBe(true);
    expect(overBudget('prop_ore', 300, 10_000, 300)).toBe(false);
  });

  it('keeps every authored model within budget, with a LOD1 and, for rigs, the clips', async () => {
    const { readFileSync } = await import('node:fs');
    const { budgetFor, LOD1_MAX_RATIO } = await import('./optimize');
    const idx = JSON.parse(readFileSync(join(__dirname, '../../apps/client/public/assets/index.json'), 'utf8')) as {
      models: Record<string, { file: string; lod1?: string; triangles: number; bytes: number; clips?: string[] }>;
    };
    const names = Object.keys(idx.models);
    for (const want of ['character_human', 'character_warden', 'character_shade', 'creature_wolf', 'creature_rat', 'creature_crawler', 'prop_mine_cart', 'prop_rails', 'prop_ore', 'prop_lens_gear', 'prop_tent']) expect(names, want).toContain(want);
    for (const [name, m] of Object.entries(idx.models)) {
      const b = budgetFor(name);
      expect(m.triangles, name).toBeLessThanOrEqual(b.triangles);
      expect(m.bytes, name).toBeLessThanOrEqual(b.bytes);
      expect(m.lod1, name).toBe(`${name}.lod1.glb`);
      if (name.startsWith('character_') || name.startsWith('creature_')) {
        for (const c of ['idle', 'walk', 'run', 'attack', 'cast', 'hit', 'die', 'sleep', 'work', 'pray']) expect(m.clips ?? [], `${name} ${c}`).toContain(c);
      }
    }
    // The LOD1s really are simpler (read from the files).
    const { triangles, io } = await import('./optimize');
    const nio = await io();
    for (const [name, m] of Object.entries(idx.models)) {
      if (m.triangles <= 500) continue;
      const lod = await nio.read(join(__dirname, '../../apps/client/public/assets', m.lod1!));
      expect(triangles(lod), name).toBeLessThanOrEqual(m.triangles * LOD1_MAX_RATIO);
    }
  });

  it('bakes the engine clips it was given (clips.json matches clipdata.ts)', async () => {
    const { readFileSync } = await import('node:fs');
    const { clipsJson } = await import('../blender/export_clips');
    expect(readFileSync(join(__dirname, '../blender/clips.json'), 'utf8')).toBe(clipsJson());
  });
});
