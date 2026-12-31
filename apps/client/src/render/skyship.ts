import * as THREE from 'three/webgpu';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

/**
 * A skyship ferry (DESIGN.md §8.5): an oak sailing hull with a drake's wings
 * grafted at the beam. Bow points along +Z; the keel sits at y = 0. The wings
 * beat slowly at the mooring and hard in flight (`flap`).
 */
export interface Skyship {
  group: THREE.Group;
  /** Advance the wing beat; `rate` ≈ 0.25 moored, 1 in flight. */
  update(dt: number, rate: number): void;
}

const tinted = (geo: THREE.BufferGeometry, c: number): THREE.BufferGeometry => {
  const g = geo.index ? geo.toNonIndexed() : geo;
  for (const k of Object.keys(g.attributes)) if (k !== 'position' && k !== 'normal') g.deleteAttribute(k);
  const col = new THREE.Color(c);
  const n = g.getAttribute('position').count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) a.set([col.r, col.g, col.b], i * 3);
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
};

let hullGeo: THREE.BufferGeometry | null = null;
let wingGeo: THREE.BufferGeometry | null = null;

function hull(): THREE.BufferGeometry {
  if (hullGeo) return hullGeo;
  const parts: THREE.BufferGeometry[] = [];
  // Hull: the lower half of a stretched sphere, flat on the deck.
  const body = new THREE.SphereGeometry(1, 18, 10, 0, Math.PI * 2, Math.PI / 2, Math.PI / 2).scale(2.3, 1.7, 7.2).translate(0, 1.7, 0);
  parts.push(tinted(body, 0x6a4426));
  // Rubbing strake and deck.
  parts.push(tinted(new THREE.TorusGeometry(1, 0.07, 4, 32).rotateX(Math.PI / 2).scale(2.32, 1, 7.25).translate(0, 1.66, 0), 0x3a2414));
  parts.push(tinted(new THREE.CylinderGeometry(1, 1, 0.12, 24).scale(2.2, 1, 6.9).translate(0, 1.72, 0), 0x9a7a4a));
  // Stern castle and rail.
  parts.push(tinted(new THREE.BoxGeometry(3.4, 1.2, 2.4).translate(0, 2.35, -5), 0x7a5230));
  parts.push(tinted(new THREE.BoxGeometry(3.6, 0.15, 2.6).translate(0, 3.0, -5), 0x3a2414));
  // Mast, yard and a full sail.
  parts.push(tinted(new THREE.CylinderGeometry(0.16, 0.2, 10, 8).translate(0, 6.6, 0.8), 0x4a3220));
  parts.push(tinted(new THREE.CylinderGeometry(0.09, 0.09, 6.4, 6).rotateZ(Math.PI / 2).translate(0, 10.4, 0.9), 0x4a3220));
  const sail = new THREE.PlaneGeometry(6, 6.2, 6, 6);
  const sp = sail.getAttribute('position') as THREE.BufferAttribute;
  for (let i = 0; i < sp.count; i++) sp.setZ(i, (1 - (sp.getX(i) / 3) ** 2) * 0.9);
  sail.computeVertexNormals();
  parts.push(tinted(sail.translate(0, 7.2, 1.1), 0xe8dcc0));
  parts.push(tinted(sail.clone().rotateY(Math.PI), 0xe0d4b8));
  // Dragon-head prow.
  parts.push(tinted(new THREE.CylinderGeometry(0.22, 0.4, 2.4, 6).rotateX(-Math.PI / 3).translate(0, 2.6, 7.4), 0x5a3a20));
  parts.push(tinted(new THREE.ConeGeometry(0.42, 1.3, 6).rotateX(Math.PI / 2).translate(0, 3.3, 8.6), 0x8a3a22));
  parts.push(tinted(new THREE.ConeGeometry(0.08, 0.6, 4).rotateX(-0.6).translate(0.22, 3.7, 8.0), 0xe8e0c8));
  parts.push(tinted(new THREE.ConeGeometry(0.08, 0.6, 4).rotateX(-0.6).translate(-0.22, 3.7, 8.0), 0xe8e0c8));
  // Lanterns fore and aft.
  parts.push(tinted(new THREE.BoxGeometry(0.3, 0.4, 0.3).translate(0, 3.4, -6.2), 0xffc070));
  hullGeo = mergeGeometries(parts, false)!;
  return hullGeo;
}

/** One wing, spreading along +X from the shoulder at the origin: three fingers and a membrane. */
function wing(): THREE.BufferGeometry {
  if (wingGeo) return wingGeo;
  const parts: THREE.BufferGeometry[] = [];
  const bone = (len: number, angle: number): THREE.BufferGeometry =>
    tinted(new THREE.CylinderGeometry(0.06, 0.14, len, 5).translate(0, len / 2, 0).rotateZ(-Math.PI / 2 + angle).translate(0, 0.1, 0), 0x3a2a22);
  const fingers: [number, number][] = [[9, 0.35], [8, -0.05], [6.5, -0.5]];
  for (const [l, a] of fingers) parts.push(bone(l, a));
  // Membrane: triangles between the shoulder and successive finger tips, scalloped in between.
  const tips = fingers.map(([l, a]) => new THREE.Vector3(Math.cos(a) * l, Math.sin(a) * l + 0.1, 0));
  const pos: number[] = [];
  const o = new THREE.Vector3(0, 0, 0);
  const back = new THREE.Vector3(1.2, -1.6, 0);
  const pts = [...tips, back];
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i]!;
    const b = pts[i + 1]!;
    const mid = a.clone().add(b).multiplyScalar(0.5).multiplyScalar(0.78);
    for (const [p, q, r] of [[o, a, mid], [o, mid, b]] as const) pos.push(p.x, p.y, p.z, q.x, q.y, q.z, r.x, r.y, r.z);
  }
  // Both faces, so the membrane shows from above and below without a double-sided material.
  const n = pos.length;
  for (let i = 0; i < n; i += 9) pos.push(pos[i]!, pos[i + 1]!, pos[i + 2]!, pos[i + 6]!, pos[i + 7]!, pos[i + 8]!, pos[i + 3]!, pos[i + 4]!, pos[i + 5]!);
  const mem = new THREE.BufferGeometry();
  mem.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  mem.computeVertexNormals();
  parts.push(tinted(mem, 0x7a2e22));
  wingGeo = mergeGeometries(parts, false)!.rotateX(Math.PI / 2);
  return wingGeo;
}

const MAT = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8 });

export function makeSkyship(): Skyship {
  const group = new THREE.Group();
  group.name = 'skyship';
  const body = new THREE.Mesh(hull(), MAT);
  body.castShadow = true;
  group.add(body);
  const wings: THREE.Object3D[] = [];
  for (const side of [1, -1]) {
    const pivot = new THREE.Group();
    pivot.position.set(side * 2.0, 2.3, 1.2);
    const m = new THREE.Mesh(wing(), MAT);
    m.castShadow = true;
    // Mirror for the port wing; sweep the wings back a little.
    m.scale.set(side, 1, 1);
    m.rotation.y = side * -0.25;
    pivot.add(m);
    group.add(pivot);
    wings.push(pivot);
  }
  let phase = Math.random() * 6;
  return {
    group,
    update(dt: number, rate: number) {
      phase += dt * (1.2 + rate * 2.4);
      // Moored: wings half folded, slow breathing; in flight: full strokes.
      const fold = 0.9 * (1 - rate);
      const beat = Math.sin(phase) * (0.12 + 0.55 * rate);
      wings[0]!.rotation.z = fold + beat;
      wings[1]!.rotation.z = -(fold + beat);
    },
  };
}
