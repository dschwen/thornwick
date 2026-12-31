/**
 * Asset pipeline (DESIGN.md §13.2): Blender-exported glTF → web-ready GLB.
 *
 *   npm run pipeline                       # assets/**\/*.{glb,gltf} → apps/client/public/assets/
 *   npm run pipeline -- path/to/model.glb  # one file
 *   npm run pipeline -- --check            # fail (exit 1) if any output breaks its budget
 *
 * Per model: dedup → instance → flatten → join → weld → simplify (LOD0 keeps ~all
 * detail, LOD1 = 25 %) → resample animations → prune → meshopt (reorder + quantize +
 * EXT_meshopt_compression). Textures become KTX2 / Basis Universal (KHR_texture_basisu):
 * UASTC for normal maps, ETC1S for colour. The client's GLTFLoader decodes with
 * MeshoptDecoder and KTX2Loader. An `index.json` lists every optimized model so the
 * client knows which procedural stand-ins it can replace.
 */
import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type Document, Logger, NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { dedup, flatten, instance, join as joinMeshes, meshopt, prune, resample, simplify, weld } from '@gltf-transform/functions';
import { ktx2 } from 'ktx2-encoder/gltf-transform';
import { MeshoptDecoder, MeshoptEncoder, MeshoptSimplifier } from 'meshoptimizer';
import { PNG } from 'pngjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
export const SRC = join(ROOT, 'assets');
export const OUT = join(ROOT, 'apps/client/public/assets');

/** Budgets per model (§13.2): props stay small so a region streams in < 2 s. */
export const BUDGET = { triangles: 20_000, bytes: 1_500_000 };

/** PNG → RGBA for the Basis encoder (Blender bakes are PNG). */
async function decodePng(buf: Uint8Array): Promise<{ width: number; height: number; data: Uint8Array }> {
  const png = PNG.sync.read(Buffer.from(buf));
  return { width: png.width, height: png.height, data: new Uint8Array(png.data.buffer, png.data.byteOffset, png.data.byteLength) };
}

export interface Report {
  file: string;
  out: string;
  trianglesIn: number;
  triangles: number;
  lod1Triangles: number;
  bytes: number;
  textures: number;
  overBudget: boolean;
}

let ready: Promise<NodeIO> | null = null;
export function io(): Promise<NodeIO> {
  ready ??= Promise.all([MeshoptEncoder.ready, MeshoptDecoder.ready, MeshoptSimplifier.ready]).then(() =>
    new NodeIO().setLogger(new Logger(Logger.Verbosity.WARN)).registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.encoder': MeshoptEncoder, 'meshopt.decoder': MeshoptDecoder }),
  );
  return ready;
}

export function triangles(doc: Document): number {
  let n = 0;
  for (const mesh of doc.getRoot().listMeshes()) {
    for (const prim of mesh.listPrimitives()) {
      if (prim.getMode() !== 4) continue; // TRIANGLES
      const idx = prim.getIndices();
      n += (idx ? idx.getCount() : (prim.getAttribute('POSITION')?.getCount() ?? 0)) / 3;
    }
  }
  return Math.round(n);
}

async function optimizeDoc(doc: Document, ratio: number, textures = true): Promise<void> {
  const skinned = doc.getRoot().listSkins().length > 0;
  await doc.transform(
    dedup(),
    // Skinned characters keep their node hierarchy (joints are animated by name).
    ...(skinned ? [] : [instance({ min: 3 }), flatten(), joinMeshes()]),
    weld(),
    simplify({ simplifier: MeshoptSimplifier, ratio, error: ratio >= 1 ? 0.0001 : 0.01 }),
    resample(),
    prune(),
    ...(textures
      ? [
          ktx2({ slots: /normalTexture/, isUASTC: true, isNormalMap: true, enableRDO: true, rdoQualityLevel: 2, isPerceptual: false, isSetKTX2SRGBTransferFunc: false, generateMipmap: true, needSupercompression: true, imageDecoder: decodePng }),
          ktx2({ slots: /baseColorTexture|emissiveTexture/, isUASTC: false, qualityLevel: 192, compressionLevel: 2, isPerceptual: true, isSetKTX2SRGBTransferFunc: true, generateMipmap: true, imageDecoder: decodePng }),
        ]
      : []),
    meshopt({ encoder: MeshoptEncoder, level: 'medium' }),
  );
}

/** Optimize one source model into `<out>/<name>.glb` and `<name>.lod1.glb`. */
export async function optimizeFile(file: string, outDir = OUT): Promise<Report> {
  const nio = await io();
  const name = basename(file, extname(file));
  mkdirSync(outDir, { recursive: true });
  const out = join(outDir, `${name}.glb`);

  const doc = await nio.read(file);
  const trianglesIn = triangles(doc);
  await optimizeDoc(doc, 1);
  const tris = triangles(doc);
  await nio.write(out, doc);

  // A hand-made twin from Blender's LOD1 collection (`<name>.lod1.glb` beside the
  // source, DESIGN.md §13.1) is used as is; otherwise LOD1 is simplified to 25 %.
  const twin = join(dirname(file), `${name}.lod1${extname(file)}`);
  const handMade = existsSync(twin);
  const lod = await nio.read(handMade ? twin : file);
  await optimizeDoc(lod, handMade ? 1 : 0.25);
  const lod1Triangles = triangles(lod);
  await nio.write(join(outDir, `${name}.lod1.glb`), lod);

  const bytes = statSync(out).size;
  const textures = doc.getRoot().listTextures().filter((t) => t.getMimeType() === 'image/ktx2').length;
  return { file, out, trianglesIn, triangles: tris, lod1Triangles, bytes, textures, overBudget: tris > BUDGET.triangles || bytes > BUDGET.bytes };
}

function sources(dir: string): string[] {
  const out: string[] = [];
  for (const f of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, f.name);
    if (f.isDirectory()) out.push(...sources(p));
    else if (/\.(glb|gltf)$/i.test(f.name) && !/\.lod1\.(glb|gltf)$/i.test(f.name)) out.push(p);
  }
  return out;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const check = args.includes('--check');
  const files = args.filter((a) => !a.startsWith('--'));
  const list = files.length ? files.map((f) => resolve(f)) : sources(SRC);
  if (!list.length) {
    console.log(`[pipeline] no models in ${relative(ROOT, SRC)}/ — export .glb files there from Blender.`);
    return;
  }
  let bad = 0;
  const index: Record<string, { file: string; lod1: string; triangles: number; bytes: number }> = {};
  for (const f of list) {
    const r = await optimizeFile(f);
    if (r.overBudget) bad++;
    const name = basename(r.out, '.glb');
    index[name] = { file: `${name}.glb`, lod1: `${name}.lod1.glb`, triangles: r.triangles, bytes: r.bytes };
    console.log(
      `[pipeline] ${relative(ROOT, f)} → ${relative(ROOT, r.out)}: ${r.trianglesIn}→${r.triangles} tris (LOD1 ${r.lod1Triangles}), ${r.textures} KTX2 texture(s), ${(r.bytes / 1024).toFixed(1)} KB${r.overBudget ? '  ⚠ over budget' : ''}`,
    );
  }
  if (!files.length) {
    writeFileSync(join(OUT, 'index.json'), JSON.stringify({ version: 1, models: index }, null, 2) + '\n');
    console.log(`[pipeline] ${relative(ROOT, join(OUT, 'index.json'))}: ${Object.keys(index).length} models`);
  }
  if (check && bad) {
    console.error(`[pipeline] ${bad} model(s) over budget (${BUDGET.triangles} tris / ${BUDGET.bytes} bytes)`);
    process.exit(1);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) void main();
