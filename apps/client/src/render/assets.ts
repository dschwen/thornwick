import * as THREE from 'three/webgpu';
import { GLTFLoader, type GLTF } from 'three/addons/loaders/GLTFLoader.js';
import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';

/**
 * Authored-asset library (DESIGN.md §13). `npm run pipeline` writes optimized GLBs
 * (meshopt geometry, KTX2 textures) plus `/assets/index.json`; the client preloads
 * the library once and render code swaps procedural stand-ins for authored models
 * whenever one exists. Missing index or failed loads simply keep the procedural look.
 */

interface IndexEntry {
  file: string;
  lod1?: string;
  triangles: number;
  bytes: number;
}

const models = new Map<string, GLTF>();
let loader: GLTFLoader | null = null;
let ready: Promise<void> | null = null;

/** ?assets=off disables authored assets (procedural comparison / debugging). */
const disabled = typeof location !== 'undefined' && new URLSearchParams(location.search).get('assets') === 'off';

/**
 * Whether WebGPU has a vertex format for this attribute. It has 8- and 16-bit formats only
 * in 2 and 4 components (and no single-component ones in three.js), while quantized glTF
 * (KHR_mesh_quantization, meshopt) stores positions and normals as 16-bit × 3 and colours
 * as 8-bit × 3. WebGL2 takes all of them.
 */
export function hasWebGPUFormat(a: THREE.BufferAttribute | THREE.InterleavedBufferAttribute): boolean {
  const bytes = (a.array as { BYTES_PER_ELEMENT?: number }).BYTES_PER_ELEMENT ?? 4;
  return bytes >= 4 || a.itemSize === 2 || a.itemSize === 4;
}

/**
 * Rewrite attributes WebGPU cannot read as 32-bit floats (denormalized), in place. Without
 * this a quantized model fails to build its render pipeline under WebGPU and is not drawn
 * at all (found on the first real-GPU run, DESIGN.md §20). Returns how many it converted.
 */
export function webgpuSafeGeometry(geo: THREE.BufferGeometry): number {
  let n = 0;
  for (const [name, a] of Object.entries(geo.attributes)) {
    if (hasWebGPUFormat(a)) continue;
    const out = new Float32Array(a.count * a.itemSize);
    for (let i = 0; i < a.count; i++) for (let k = 0; k < a.itemSize; k++) out[i * a.itemSize + k] = a.getComponent(i, k);
    geo.setAttribute(name, new THREE.BufferAttribute(out, a.itemSize, false));
    n++;
  }
  for (const [name, list] of Object.entries(geo.morphAttributes)) {
    (geo.morphAttributes as Record<string, (THREE.BufferAttribute | THREE.InterleavedBufferAttribute)[]>)[name] = list.map((a) => {
      if (hasWebGPUFormat(a)) return a;
      const out = new Float32Array(a.count * a.itemSize);
      for (let i = 0; i < a.count; i++) for (let k = 0; k < a.itemSize; k++) out[i * a.itemSize + k] = a.getComponent(i, k);
      n++;
      return new THREE.BufferAttribute(out, a.itemSize, false);
    });
  }
  return n;
}

export function gltfLoader(renderer?: THREE.WebGPURenderer): GLTFLoader {
  if (loader) return loader;
  loader = new GLTFLoader();
  loader.setMeshoptDecoder(MeshoptDecoder);
  // Every loaded model, character or prop: make its vertex formats WebGPU-safe.
  loader.register(() => ({
    name: 'thornwick_webgpu_formats',
    afterRoot: async (gltf: GLTF) => {
      const seen = new Set<THREE.BufferGeometry>();
      gltf.scene.traverse((o) => {
        const geo = (o as THREE.Mesh).geometry;
        if (geo && !seen.has(geo)) {
          seen.add(geo);
          webgpuSafeGeometry(geo);
        }
      });
    },
  }));
  if (renderer) {
    const ktx2 = new KTX2Loader().setTranscoderPath('/basis/');
    ktx2.detectSupport(renderer);
    loader.setKTX2Loader(ktx2);
  }
  return loader;
}

/** Fetch the index and load every listed model (once; later calls share the promise). */
export function preloadAssets(renderer: THREE.WebGPURenderer): Promise<void> {
  if (ready) return ready;
  ready = (async () => {
    if (disabled) return;
    let index: Record<string, IndexEntry> = {};
    try {
      const res = await fetch('/assets/index.json');
      if (!res.ok) return;
      index = ((await res.json()) as { models: Record<string, IndexEntry> }).models ?? {};
    } catch {
      return;
    }
    const l = gltfLoader(renderer);
    await Promise.all(
      Object.entries(index).map(async ([name, e]) => {
        try {
          const [hi, lo] = await Promise.all([l.loadAsync(`/assets/${e.file}`), e.lod1 ? l.loadAsync(`/assets/${e.lod1}`) : null]);
          models.set(name, hi);
          if (lo) models.set(`${name}.lod1`, lo);
        } catch (err) {
          console.warn('[assets] failed', e.file, err);
        }
      }),
    );
    console.info(`[assets] authored models: ${[...models.keys()].filter((k) => !k.endsWith('.lod1')).join(', ')}`);
  })();
  return ready;
}

export function getModel(name: string): GLTF | undefined {
  return models.get(name);
}

export interface ModelPart {
  geometry: THREE.BufferGeometry;
  material: THREE.Material;
}

/**
 * Flatten a static model into world-space parts (one per mesh), with float
 * attributes (meshopt quantization undone) so they can be instanced and transformed.
 * `height` rescales the model so its bounding box is that tall, base at y = 0.
 */
export function modelParts(name: string, height?: number): ModelPart[] | null {
  const gltf = models.get(name);
  if (!gltf) return null;
  gltf.scene.updateMatrixWorld(true);
  const parts: ModelPart[] = [];
  gltf.scene.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    const g = new THREE.BufferGeometry();
    for (const [k, a] of Object.entries(m.geometry.attributes)) g.setAttribute(k, toFloat(a as THREE.BufferAttribute));
    if (m.geometry.index) g.setIndex(m.geometry.index.clone());
    g.applyMatrix4(m.matrixWorld);
    const mat = (m.material as THREE.Material).clone();
    parts.push({ geometry: g, material: mat });
  });
  if (!parts.length) return null;
  const box = new THREE.Box3();
  for (const p of parts) {
    p.geometry.computeBoundingBox();
    box.union(p.geometry.boundingBox!);
  }
  const k = height ? height / Math.max(box.max.y - box.min.y, 1e-3) : 1;
  for (const p of parts) {
    p.geometry.translate(0, -box.min.y, 0).scale(k, k, k);
    p.geometry.computeBoundingSphere();
  }
  return parts;
}

function toFloat(a: THREE.BufferAttribute | THREE.InterleavedBufferAttribute): THREE.BufferAttribute {
  const n = a.count;
  const size = a.itemSize;
  const out = new Float32Array(n * size);
  const get = [a.getX, a.getY, a.getZ, a.getW];
  for (let i = 0; i < n; i++) for (let c = 0; c < size; c++) out[i * size + c] = get[c]!.call(a, i);
  return new THREE.BufferAttribute(out, size);
}
