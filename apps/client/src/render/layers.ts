import * as THREE from 'three/webgpu';

/**
 * Render layers. Layer 0 is everything the main camera sees. Shadow cameras also see
 * SHADOW_PROXY_LAYER: cheap stand-ins that cast shadows for detailed meshes which do not
 * (near trees cast through their LOD1 mesh; DESIGN.md §20 triangle budget).
 */
export const SHADOW_PROXY_LAYER = 3;

/**
 * Casters big enough to matter at a distance: terrain, buildings, instanced trees and
 * rocks (one draw however many instances). The far shadow cascades (ultra) see only
 * this layer, so small props and characters cast only in the nearest cascade, around
 * the party (DESIGN.md §20 draw-call budget).
 */
export const FAR_CASTER_LAYER = 4;

/** Put a shadow caster on FAR_CASTER_LAYER if it is big or instanced. */
export function markFarCaster(o: THREE.Object3D): void {
  const m = o as THREE.Mesh;
  if (!m.isMesh || !m.castShadow) return;
  if ((m as THREE.InstancedMesh).isInstancedMesh) {
    o.layers.enable(FAR_CASTER_LAYER);
    return;
  }
  if (!m.geometry.boundingSphere) m.geometry.computeBoundingSphere();
  const s = o.getWorldScale(new THREE.Vector3());
  if (m.geometry.boundingSphere!.radius * Math.max(s.x, s.y, s.z) >= 1.5) o.layers.enable(FAR_CASTER_LAYER);
}
