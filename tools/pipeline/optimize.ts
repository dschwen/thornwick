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
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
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

/**
 * Per-kind budgets (DESIGN.md §20, ROADMAP 8), by name prefix: a character is drawn many
 * times a frame, a prop more often still. LOD1 must cut at least 30 % of the triangles of
 * anything big enough to matter.
 */
export const KIND_BUDGETS: [string, { triangles: number; bytes: number }][] = [
  ['character_', { triangles: 12_000, bytes: 400_000 }],
  ['creature_', { triangles: 8_000, bytes: 300_000 }],
  ['prop_', { triangles: 4_000, bytes: 200_000 }],
  ['kit_', { triangles: 3_000, bytes: 150_000 }],
];
export const LOD1_MAX_RATIO = 0.7;

export function budgetFor(name: string): { triangles: number; bytes: number } {
  return KIND_BUDGETS.find(([p]) => name.startsWith(p))?.[1] ?? BUDGET;
}

/** Whether a model breaks its budget: triangles, bytes, or a LOD1 that barely simplifies. */
export function overBudget(name: string, tris: number, bytes: number, lod1Tris: number): boolean {
  const b = budgetFor(name);
  return tris > b.triangles || bytes > b.bytes || (tris > 500 && lod1Tris > tris * LOD1_MAX_RATIO);
}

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
  /** Animation clips carried in the GLB (ROADMAP 8). */
  clips: string[];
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
  const clips = doc.getRoot().listAnimations().map((a) => a.getName()).sort();
  return { file, out, trianglesIn, triangles: tris, lod1Triangles, bytes, textures, clips, overBudget: overBudget(name, tris, bytes, lod1Triangles) };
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
  const index: Record<string, { file: string; lod1: string; triangles: number; bytes: number; clips?: string[] }> = {};
  for (const f of list) {
    const r = await optimizeFile(f);
    if (r.overBudget) bad++;
    const name = basename(r.out, '.glb');
    index[name] = { file: `${name}.glb`, lod1: `${name}.lod1.glb`, triangles: r.triangles, bytes: r.bytes, ...(r.clips.length ? { clips: r.clips } : {}) };
    console.log(
      `[pipeline] ${relative(ROOT, f)} → ${relative(ROOT, r.out)}: ${r.trianglesIn}→${r.triangles} tris (LOD1 ${r.lod1Triangles}), ${r.textures} KTX2 texture(s), ${(r.bytes / 1024).toFixed(1)} KB${r.clips.length ? `, ${r.clips.length} clips` : ''}${r.overBudget ? '  ⚠ over budget' : ''}`,
    );
  }
  if (!files.length) {
    // Class portraits rendered in Blender (ROADMAP 8) are copied as they are.
    const portraits = join(SRC, 'models', 'portraits');
    if (existsSync(portraits)) {
      mkdirSync(join(OUT, 'portraits'), { recursive: true });
      // Bytes only: copyFileSync also copies the mode, which fails on a file another user owns.
      for (const f of readdirSync(portraits).filter((f) => f.endsWith('.png'))) writeFileSync(join(OUT, 'portraits', f), readFileSync(join(portraits, f)));
    }
    writeFileSync(join(OUT, 'index.json'), JSON.stringify({ version: 1, models: index }, null, 2) + '\n');
    console.log(`[pipeline] ${relative(ROOT, join(OUT, 'index.json'))}: ${Object.keys(index).length} models`);
  }
  if (check && bad) {
    console.error(`[pipeline] ${bad} model(s) over budget (see KIND_BUDGETS; LOD1 at most ${LOD1_MAX_RATIO * 100} % of LOD0)`);
    process.exit(1);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) void main();
