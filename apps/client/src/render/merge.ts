import * as THREE from 'three/webgpu';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

import { hash, screenCoordinate, step } from 'three/tsl';

const MERGED_MAT = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8 });

/**
 * The same look with a screen-door dither (DESIGN.md §10.6): a building standing
 * between the camera and the party swaps its merged walls to this, so the party shows
 * through while the walls stay readable.
 */
export const MERGED_FADED_MAT = (() => {
  const m = new THREE.MeshStandardNodeMaterial({ vertexColors: true, roughness: 0.8 });
  m.alphaTest = 0.5;
  m.opacityNode = step(hash(screenCoordinate.x.add(screenCoordinate.y.mul(4099))), 0.35);
  return m;
})();

/** Shared look for merged metal fittings (hinges, bands, bars): vertex colours, one draw. */
const MERGED_METAL_MAT = new THREE.MeshStandardMaterial({ vertexColors: true, metalness: 0.8, roughness: 0.6 });

type Part = THREE.Mesh & { material: THREE.MeshStandardMaterial };
const opaqueSolid = (mat: THREE.MeshStandardMaterial): boolean =>
  !!mat.color && !mat.transparent && mat.side === THREE.FrontSide && (mat.emissive?.getHex() ?? 0) === 0;
const isPlain = (mat: THREE.MeshStandardMaterial): boolean => opaqueSolid(mat) && (mat.metalness ?? 0) < 0.5 && (mat.roughness ?? 1) >= 0.3;
const isMetal = (mat: THREE.MeshStandardMaterial): boolean => opaqueSolid(mat) && (mat.metalness ?? 0) >= 0.5;

/**
 * Merge a container's plain parts (opaque, front-sided, non-metal, non-emissive)
 * into one vertex-coloured mesh: one draw per pass instead of one per part. Metal
 * fittings are merged the same way into a second mesh with a shared metal material.
 * The `skip` subtree (an animated lid, door leaf or lever) is left alone and merged
 * on its own, so it still moves.
 */
export function mergeStatic(container: THREE.Object3D, skip?: THREE.Object3D): void {
  container.updateMatrixWorld(true);
  const inv = container.matrixWorld.clone().invert();
  const plain: Part[] = [];
  const metal: Part[] = [];
  const visit = (o: THREE.Object3D): void => {
    for (const c of o.children) {
      if (c === skip) continue;
      const m = c as Part;
      const mat = m.material;
      if (m.isMesh && mat && !Array.isArray(mat) && c.children.length === 0) {
        if (isPlain(mat)) plain.push(m);
        else if (isMetal(mat)) metal.push(m);
      }
      if (c.children.length && c !== skip) visit(c);
    }
  };
  visit(container);
  mergeParts(container, inv, plain, MERGED_MAT, 'merged');
  mergeParts(container, inv, metal, MERGED_METAL_MAT, 'merged-metal');
}

function mergeParts(container: THREE.Object3D, inv: THREE.Matrix4, parts: Part[], material: THREE.Material, name: string): void {
  if (parts.length < 2) return;
  const geos = parts.map((m) => {
    const g = m.geometry.index ? m.geometry.toNonIndexed() : m.geometry.clone();
    g.applyMatrix4(inv.clone().multiply(m.matrixWorld));
    for (const k of Object.keys(g.attributes)) if (k !== 'position' && k !== 'normal') g.deleteAttribute(k);
    const c = m.material.color;
    const n = g.getAttribute('position').count;
    const col = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) col.set([c.r, c.g, c.b], i * 3);
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    return g;
  });
  const merged = mergeGeometries(geos, false);
  if (!merged) return;
  for (const m of parts) m.parent!.remove(m);
  const out = new THREE.Mesh(merged, material);
  out.name = name;
  out.castShadow = parts.some((m) => m.castShadow);
  out.receiveShadow = true;
  container.add(out);
}
