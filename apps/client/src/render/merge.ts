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

/**
 * Merge a container's plain parts (opaque, front-sided, non-metal, non-emissive)
 * into one vertex-coloured mesh: one draw per pass instead of one per part. The
 * `skip` subtree (an animated lid, door leaf or lever) is left alone and merged
 * on its own, so it still moves.
 */
export function mergeStatic(container: THREE.Object3D, skip?: THREE.Object3D): void {
  container.updateMatrixWorld(true);
  const inv = container.matrixWorld.clone().invert();
  const parts: THREE.Mesh[] = [];
  const visit = (o: THREE.Object3D): void => {
    for (const c of o.children) {
      if (c === skip) continue;
      const m = c as THREE.Mesh;
      const mat = m.material as THREE.MeshStandardMaterial | undefined;
      const plain = m.isMesh && mat && !Array.isArray(mat) && mat.color && !mat.transparent && mat.side === THREE.FrontSide && (mat.metalness ?? 0) < 0.5 && (mat.roughness ?? 1) >= 0.3 && (mat.emissive?.getHex() ?? 0) === 0;
      if (plain && c.children.length === 0) parts.push(m);
      if (c.children.length && c !== skip) visit(c);
    }
  };
  visit(container);
  if (parts.length < 2) return;
  const geos = parts.map((m) => {
    const g = m.geometry.index ? m.geometry.toNonIndexed() : m.geometry.clone();
    g.applyMatrix4(inv.clone().multiply(m.matrixWorld));
    for (const k of Object.keys(g.attributes)) if (k !== 'position' && k !== 'normal') g.deleteAttribute(k);
    const c = (m.material as THREE.MeshStandardMaterial).color;
    const n = g.getAttribute('position').count;
    const col = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) col.set([c.r, c.g, c.b], i * 3);
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    return g;
  });
  const merged = mergeGeometries(geos, false);
  if (!merged) return;
  for (const m of parts) m.parent!.remove(m);
  const out = new THREE.Mesh(merged, MERGED_MAT);
  out.name = 'merged';
  out.castShadow = true;
  out.receiveShadow = true;
  container.add(out);
}
