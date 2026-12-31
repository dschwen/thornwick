import * as THREE from 'three/webgpu';
import { abs, attribute, cameraPosition, cameraViewMatrix, clamp, cos, cross, float, floor, max, normalize, positionGeometry, sin, texture, varying, vec2, vec3, vec4 } from 'three/tsl';
import type { ModelPart } from './assets';

/**
 * Octahedral impostors for far trees (DESIGN.md §10.4). Each tree prototype is
 * rendered from GRID × GRID directions over the upper hemisphere into two atlases:
 * unlit albedo with alpha, and the local-space normal. Directions use hemi-octahedral
 * mapping. A far tree is then one camera-facing quad. Its vertex shader finds the
 * atlas cell whose direction is nearest the camera (in the tree's own yawed frame)
 * and orients the quad exactly as that view was baked. The fragment shader lights
 * the baked albedo with the baked normal, so impostors follow the day cycle.
 */

const GRID = 8;
const CELL = 128;

export interface Impostor {
  albedo: THREE.Texture;
  normal: THREE.Texture;
  /** Bake frame: centre height above the base, and half-extent of the square view. */
  centerY: number;
  radius: number;
  material: THREE.MeshStandardNodeMaterial;
}

const cache = new Map<string, Impostor>();

/** Direction (local, y up) of atlas cell (i, j): hemi-octahedral decode of its centre. */
export function cellDirection(i: number, j: number): THREE.Vector3 {
  const u = ((i + 0.5) / GRID) * 2 - 1;
  const v = ((j + 0.5) / GRID) * 2 - 1;
  const px = (u + v) / 2;
  const pz = (u - v) / 2;
  return new THREE.Vector3(px, 1 - Math.abs(px) - Math.abs(pz), pz).normalize();
}

/** Atlas cell for a local direction (inverse of cellDirection, nearest cell). */
export function cellOf(d: THREE.Vector3): [number, number] {
  const y = Math.max(d.y, 0.02);
  const sum = Math.abs(d.x) + y + Math.abs(d.z);
  const px = d.x / sum;
  const pz = d.z / sum;
  const cell = (t: number): number => Math.min(GRID - 1, Math.max(0, Math.floor((t * 0.5 + 0.5) * GRID)));
  return [cell(px + pz), cell(px - pz)];
}

/** Bake (once per key) and return the impostor for a set of model parts. */
export function impostorFor(key: string, parts: ModelPart[], renderer: THREE.WebGPURenderer): Impostor {
  const hit = cache.get(key);
  if (hit) return hit;
  const box = new THREE.Box3();
  for (const p of parts) {
    p.geometry.computeBoundingBox();
    box.union(p.geometry.boundingBox!);
  }
  const center = new THREE.Vector3(0, (box.min.y + box.max.y) / 2, 0);
  let radius = 0;
  for (const p of parts) {
    const pos = p.geometry.getAttribute('position');
    for (let i = 0; i < pos.count; i++) radius = Math.max(radius, Math.hypot(pos.getX(i), pos.getY(i) - center.y, pos.getZ(i)));
  }
  radius *= 1.04;

  const scene = new THREE.Scene();
  const albedoMats = parts.map((p) => {
    const src = p.material as THREE.MeshStandardMaterial;
    return new THREE.MeshBasicMaterial({ color: src.color, map: src.map ?? null, vertexColors: src.vertexColors });
  });
  const normalMat = new THREE.MeshBasicNodeMaterial();
  normalMat.colorNode = vec4(normalize(attribute('normal', 'vec3')).mul(0.5).add(0.5), 1);
  const meshes = parts.map((p, i) => new THREE.Mesh<THREE.BufferGeometry, THREE.Material>(p.geometry, albedoMats[i]));
  scene.add(...meshes);

  const size = GRID * CELL;
  const target = (): THREE.RenderTarget => {
    const rt = new THREE.RenderTarget(size, size, { generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, depthBuffer: true });
    rt.texture.colorSpace = THREE.NoColorSpace;
    return rt;
  };
  const albedoRT = target();
  const normalRT = target();
  const cam = new THREE.OrthographicCamera(-radius, radius, radius, -radius, 0.01, radius * 6);

  const prevClear = renderer.getClearColor(new THREE.Color());
  const prevAlpha = renderer.getClearAlpha();
  const prevAuto = renderer.autoClear;
  const prevTarget = renderer.getRenderTarget();
  renderer.setClearColor(0x000000, 0);
  renderer.autoClear = false;
  for (const [rt, normals] of [[albedoRT, false], [normalRT, true]] as const) {
    for (const m of meshes) m.material = normals ? normalMat : albedoMats[meshes.indexOf(m)]!;
    renderer.setRenderTarget(rt);
    rt.scissorTest = false;
    rt.viewport.set(0, 0, size, size);
    renderer.clear();
    rt.scissorTest = true;
    for (let j = 0; j < GRID; j++)
      for (let i = 0; i < GRID; i++) {
        const d = cellDirection(i, j);
        cam.position.copy(center).addScaledVector(d, radius * 3);
        cam.up.set(0, 1, 0);
        cam.lookAt(center);
        cam.updateMatrixWorld();
        rt.viewport.set(i * CELL, j * CELL, CELL, CELL);
        rt.scissor.set(i * CELL, j * CELL, CELL, CELL);
        renderer.clearDepth();
        renderer.render(scene, cam);
      }
    rt.scissorTest = false;
    rt.viewport.set(0, 0, size, size);
  }
  renderer.setRenderTarget(prevTarget);
  renderer.setClearColor(prevClear, prevAlpha);
  renderer.autoClear = prevAuto;
  for (const m of albedoMats) m.dispose();
  normalMat.dispose();

  const imp: Impostor = { albedo: albedoRT.texture, normal: normalRT.texture, centerY: center.y, radius, material: impostorMaterial(albedoRT.texture, normalRT.texture, center.y, radius) };
  cache.set(key, imp);
  return imp;
}

function impostorMaterial(albedo: THREE.Texture, normalTex: THREE.Texture, centerY: number, radius: number): THREE.MeshStandardNodeMaterial {
  const mat = new THREE.MeshStandardNodeMaterial({ roughness: 0.9, metalness: 0 });
  const q = positionGeometry.xy; // quad corners in [-1, 1]
  const iPos = attribute('iPos', 'vec3');
  const iYaw = attribute('iYaw', 'float');
  const iScale = attribute('iScale', 'float');
  const c = cos(iYaw);
  const s = sin(iYaw);
  const center = iPos.add(vec3(0, iScale.mul(centerY), 0));
  const toCam = normalize(cameraPosition.sub(center));
  // World → tree-local (rotate by −yaw about Y), then hemi-octahedral encode.
  const lx = toCam.x.mul(c).sub(toCam.z.mul(s));
  const lz = toCam.x.mul(s).add(toCam.z.mul(c));
  const ly = max(toCam.y, 0.02);
  const sum = abs(lx).add(ly).add(abs(lz));
  const px = lx.div(sum);
  const pz = lz.div(sum);
  const cell = clamp(floor(vec2(px.add(pz), px.sub(pz)).mul(0.5).add(0.5).mul(GRID)), 0, GRID - 1);
  // Exact baked direction of that cell, back to world space (rotate by +yaw).
  const cuv = cell.add(0.5).div(GRID).mul(2).sub(1);
  const dpx = cuv.x.add(cuv.y).mul(0.5);
  const dpz = cuv.x.sub(cuv.y).mul(0.5);
  const dL = normalize(vec3(dpx, float(1).sub(abs(dpx)).sub(abs(dpz)), dpz));
  const dW = vec3(dL.x.mul(c).add(dL.z.mul(s)), dL.y, dL.z.mul(c).sub(dL.x.mul(s)));
  // Same basis as the bake camera's lookAt (up = +Y).
  const right = normalize(cross(vec3(0, 1, 0), dW));
  const up = cross(dW, right);
  mat.positionNode = center.add(right.mul(q.x).add(up.mul(q.y)).mul(iScale.mul(radius)));
  // Render-target rows run top-down when sampled, hence the flipped V.
  const st = cell.add(q.mul(0.5).add(0.5)).div(GRID);
  const uv = varying(vec2(st.x, float(1).sub(st.y)));
  const a = texture(albedo, uv);
  mat.colorNode = a.rgb;
  mat.opacityNode = a.a;
  mat.alphaTest = 0.5;
  const nL = texture(normalTex, uv).xyz.mul(2).sub(1);
  const vc = varying(c);
  const vs = varying(s);
  const nW = vec3(nL.x.mul(vc).add(nL.z.mul(vs)), nL.y, nL.z.mul(vc).sub(nL.x.mul(vs)));
  mat.normalNode = normalize(cameraViewMatrix.mul(vec4(nW, 0)).xyz);
  return mat;
}

/** One draw for a set of far trees: instanced quads with position, yaw and scale. */
export function impostorMesh(imp: Impostor, trees: { x: number; y: number; z: number; yaw: number; scale: number }[]): THREE.Mesh {
  const geo = new THREE.InstancedBufferGeometry();
  const quad = new THREE.PlaneGeometry(2, 2);
  geo.index = quad.index;
  geo.setAttribute('position', quad.getAttribute('position'));
  geo.setAttribute('uv', quad.getAttribute('uv'));
  const pos = new Float32Array(trees.length * 3);
  const yaw = new Float32Array(trees.length);
  const scale = new Float32Array(trees.length);
  const box = new THREE.Box3();
  let maxScale = 0;
  trees.forEach((t, i) => {
    pos.set([t.x, t.y, t.z], i * 3);
    yaw[i] = t.yaw;
    scale[i] = t.scale;
    box.expandByPoint(new THREE.Vector3(t.x, t.y, t.z));
    maxScale = Math.max(maxScale, t.scale);
  });
  geo.setAttribute('iPos', new THREE.InstancedBufferAttribute(pos, 3));
  geo.setAttribute('iYaw', new THREE.InstancedBufferAttribute(yaw, 1));
  geo.setAttribute('iScale', new THREE.InstancedBufferAttribute(scale, 1));
  geo.instanceCount = trees.length;
  // The vertex shader moves the quads, so bounds come from the instances.
  const sphere = box.getBoundingSphere(new THREE.Sphere());
  sphere.radius += (imp.centerY + imp.radius) * maxScale;
  geo.boundingSphere = sphere;
  geo.boundingBox = box.expandByScalar((imp.centerY + imp.radius) * maxScale);
  const mesh = new THREE.Mesh(geo, imp.material);
  mesh.name = 'impostors';
  return mesh;
}
