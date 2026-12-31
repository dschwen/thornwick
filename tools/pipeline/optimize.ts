/**
 * Asset pipeline (DESIGN.md §13.2): Blender-exported glTF → web-ready GLB.
 *
 *   npm run pipeline                       # assets/**\/*.{glb,gltf} → apps/client/public/assets/
 *   npm run pipeline -- path/to/model.glb  # one file
 *   npm run pipeline -- --check            # fail (exit 1) if any output breaks its budget
 *
 * Per model: dedup → instance → flatten → join → weld → simplify (LOD0 keeps ~all
 * detail, LOD1 = 25 %) → resample animations → prune → meshopt (reorder + quantize +
 * EXT_meshopt_compression). The client's GLTFLoader decodes with MeshoptDecoder.
 */
import { mkdirSync, readdirSync, statSync } from 'node:fs';
import { basename, dirname, extname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type Document, Logger, NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { dedup, flatten, instance, join as joinMeshes, meshopt, prune, resample, simplify, weld } from '@gltf-transform/functions';
import { MeshoptDecoder, MeshoptEncoder, MeshoptSimplifier } from 'meshoptimizer';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
export const SRC = join(ROOT, 'assets');
export const OUT = join(ROOT, 'apps/client/public/assets');

/** Budgets per model (§13.2): props stay small so a region streams in < 2 s. */
export const BUDGET = { triangles: 20_000, bytes: 1_500_000 };

export interface Report {
  file: string;
  out: string;
  trianglesIn: number;
  triangles: number;
  lod1Triangles: number;
  bytes: number;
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

async function optimizeDoc(doc: Document, ratio: number): Promise<void> {
  await doc.transform(
    dedup(),
    instance({ min: 3 }),
    flatten(),
    joinMeshes(),
    weld(),
    simplify({ simplifier: MeshoptSimplifier, ratio, error: ratio >= 1 ? 0.0001 : 0.01 }),
    resample(),
    prune(),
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

  const lod = await nio.read(file);
  await optimizeDoc(lod, 0.25);
  const lod1Triangles = triangles(lod);
  await nio.write(join(outDir, `${name}.lod1.glb`), lod);

  const bytes = statSync(out).size;
  return { file, out, trianglesIn, triangles: tris, lod1Triangles, bytes, overBudget: tris > BUDGET.triangles || bytes > BUDGET.bytes };
}

function sources(dir: string): string[] {
  const out: string[] = [];
  for (const f of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, f.name);
    if (f.isDirectory()) out.push(...sources(p));
    else if (/\.(glb|gltf)$/i.test(f.name)) out.push(p);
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
  for (const f of list) {
    const r = await optimizeFile(f);
    if (r.overBudget) bad++;
    console.log(
      `[pipeline] ${relative(ROOT, f)} → ${relative(ROOT, r.out)}: ${r.trianglesIn}→${r.triangles} tris (LOD1 ${r.lod1Triangles}), ${(r.bytes / 1024).toFixed(1)} KB${r.overBudget ? '  ⚠ over budget' : ''}`,
    );
  }
  if (check && bad) {
    console.error(`[pipeline] ${bad} model(s) over budget (${BUDGET.triangles} tris / ${BUDGET.bytes} bytes)`);
    process.exit(1);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) void main();
