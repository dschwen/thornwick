import * as THREE from 'three/webgpu';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { clone as cloneSkinned } from 'three/addons/utils/SkeletonUtils.js';
import { attribute, mix, step, uniform, vec3, vertexColor } from 'three/tsl';
import type { ItemDef } from '@world/shared';
import { getModel } from './assets';

/**
 * Procedural character rigs (human, skeleton, wolf). Joints are named Object3Ds and
 * animation clips are real THREE.AnimationClips played through an AnimationMixer,
 * using the same clip names a skinned glTF from the Blender pipeline would carry
 * (idle, walk, attack, cast, hit, die, sleep, work) — DESIGN.md §9.4.
 *
 * Joints are THREE.Bones and all body parts are merged into one rigidly weighted
 * SkinnedMesh (vertex colours, one material), so a character costs one draw call
 * per pass instead of ~15. Parts that need their own material (glowing eyes) stay
 * separate meshes.
 *
 * When the asset library holds `character_<model>.glb` (tools/blender/build_assets.py)
 * the rig is that smooth, weighted skinned mesh instead. Its bones carry the same
 * names and rest positions with identity rest rotations, so the same clips, joint
 * attachments and equipment work unchanged; clips inside the GLB override by name.
 */

type Euler3 = [number, number, number];
type Keys = Record<string, Euler3[]>;

const q = new THREE.Quaternion();
const e = new THREE.Euler();

function clip(name: string, duration: number, keys: Keys, times?: number[]): THREE.AnimationClip {
  const tracks: THREE.KeyframeTrack[] = [];
  for (const [joint, frames] of Object.entries(keys)) {
    const ts = times ?? frames.map((_, i) => (i / (frames.length - 1)) * duration);
    const values: number[] = [];
    for (const f of frames) {
      q.setFromEuler(e.set(f[0], f[1], f[2]));
      values.push(q.x, q.y, q.z, q.w);
    }
    tracks.push(new THREE.QuaternionKeyframeTrack(`${joint}.quaternion`, ts, values));
  }
  return new THREE.AnimationClip(name, duration, tracks);
}

const Z: Euler3 = [0, 0, 0];

function bipedClips(): THREE.AnimationClip[] {
  const s = 0.7;
  return [
    clip('idle', 2.4, {
      spine: [Z, [0.04, 0, 0], Z],
      armL: [[0, 0, 0.12], [0.05, 0, 0.16], [0, 0, 0.12]],
      armR: [[0, 0, -0.12], [0.05, 0, -0.16], [0, 0, -0.12]],
      head: [Z, [0, 0.12, 0], [0, -0.1, 0], Z],
    }),
    clip('walk', 0.8, {
      legL: [[s, 0, 0], [-s, 0, 0], [s, 0, 0]],
      legR: [[-s, 0, 0], [s, 0, 0], [-s, 0, 0]],
      kneeL: [[0.1, 0, 0], [0.9, 0, 0], [0.1, 0, 0]],
      kneeR: [[0.9, 0, 0], [0.1, 0, 0], [0.9, 0, 0]],
      armL: [[-s * 0.8, 0, 0.1], [s * 0.8, 0, 0.1], [-s * 0.8, 0, 0.1]],
      armR: [[s * 0.8, 0, -0.1], [-s * 0.8, 0, -0.1], [s * 0.8, 0, -0.1]],
      spine: [[0.06, 0.08, 0], [0.06, -0.08, 0], [0.06, 0.08, 0]],
    }),
    clip('attack', 0.6, {
      armR: [[0, 0, -0.1], [-2.6, 0, -0.3], [0.6, 0, -0.1], [0, 0, -0.1]],
      elbowR: [Z, [-0.6, 0, 0], [0, 0, 0], Z],
      spine: [Z, [0, 0.4, 0], [0.2, -0.5, 0], Z],
      legL: [Z, [0.3, 0, 0], [0.3, 0, 0], Z],
    }, [0, 0.2, 0.36, 0.6]),
    clip('cast', 0.9, {
      armR: [[0, 0, -0.1], [-1.9, 0, -0.5], [-1.6, 0, -0.2], [0, 0, -0.1]],
      armL: [[0, 0, 0.1], [-1.9, 0, 0.5], [-1.6, 0, 0.2], [0, 0, 0.1]],
      head: [Z, [-0.25, 0, 0], [-0.1, 0, 0], Z],
      spine: [Z, [-0.15, 0, 0], [0.1, 0, 0], Z],
    }, [0, 0.3, 0.6, 0.9]),
    clip('hit', 0.35, { spine: [Z, [-0.35, 0, 0.1], Z], head: [Z, [-0.3, 0, 0], Z] }),
    clip('die', 0.9, {
      root: [Z, [-0.6, 0, 0], [-1.55, 0, 0]],
      legL: [Z, [0.5, 0, 0], [0.1, 0, 0]],
      armL: [[0, 0, 0.1], [0, 0, 1.2], [0, 0, 1.4]],
      armR: [[0, 0, -0.1], [0, 0, -1.2], [0, 0, -1.4]],
    }),
    clip('sleep', 1, { root: [[-1.5, 0, 0], [-1.5, 0, 0]], armL: [[0, 0, 0.3], [0, 0, 0.3]], armR: [[0, 0, -0.3], [0, 0, -0.3]] }),
    clip('work', 1.1, {
      armR: [[-0.4, 0, -0.1], [-1.7, 0, -0.2], [-0.4, 0, -0.1]],
      armL: [[-0.6, 0, 0.2], [-0.9, 0, 0.2], [-0.6, 0, 0.2]],
      spine: [[0.25, 0, 0], [0.4, 0, 0], [0.25, 0, 0]],
    }),
    clip('pray', 2, { spine: [[0.2, 0, 0], [0.25, 0, 0], [0.2, 0, 0]], head: [[0.4, 0, 0], [0.45, 0, 0], [0.4, 0, 0]], armL: [[-1.1, 0, -0.5], [-1.1, 0, -0.5]], armR: [[-1.1, 0, 0.5], [-1.1, 0, 0.5]] }),
  ];
}

function wolfClips(): THREE.AnimationClip[] {
  const s = 0.6;
  return [
    clip('idle', 2, { head: [Z, [0.1, 0.2, 0], [0, -0.2, 0], Z], tail: [[0.3, 0.2, 0], [0.3, -0.2, 0], [0.3, 0.2, 0]] }),
    clip('walk', 0.5, {
      legFL: [[s, 0, 0], [-s, 0, 0], [s, 0, 0]],
      legBR: [[s, 0, 0], [-s, 0, 0], [s, 0, 0]],
      legFR: [[-s, 0, 0], [s, 0, 0], [-s, 0, 0]],
      legBL: [[-s, 0, 0], [s, 0, 0], [-s, 0, 0]],
      tail: [[0.5, 0.3, 0], [0.5, -0.3, 0], [0.5, 0.3, 0]],
    }),
    clip('attack', 0.5, { head: [Z, [-0.5, 0, 0], [0.4, 0, 0], Z], body: [Z, [-0.2, 0, 0], [0.15, 0, 0], Z] }, [0, 0.15, 0.3, 0.5]),
    clip('cast', 0.5, { head: [Z, [-0.6, 0, 0], Z] }),
    clip('hit', 0.3, { body: [Z, [0, 0, 0.3], Z] }),
    clip('die', 0.8, { root: [Z, [0, 0, 0.8], [0, 0, 1.55]] }),
    clip('sleep', 1, { head: [[0.5, 0, 0], [0.5, 0, 0]], legFL: [[-1.2, 0, 0], [-1.2, 0, 0]], legFR: [[-1.2, 0, 0], [-1.2, 0, 0]] }),
    clip('work', 1, { head: [[0.4, 0, 0], [0.6, 0, 0], [0.4, 0, 0]] }),
    clip('pray', 1, { head: [[0.4, 0, 0], [0.4, 0, 0]] }),
  ];
}

const CLIPS = { biped: bipedClips(), wolf: wolfClips() };

export interface Rig {
  root: THREE.Object3D;
  /** Joint lookup for attaching equipment. */
  joints: Record<string, THREE.Object3D>;
  mixer: THREE.AnimationMixer;
  actions: Record<string, THREE.AnimationAction>;
  meshes: THREE.Mesh[];
  /** The merged body; `torso` is its vertex range for armour recolouring. */
  body?: THREE.SkinnedMesh;
  torso?: { start: number; count: number; color: THREE.Color };
  /** Authored rigs recolour through shader uniforms (tint mask attribute) instead. */
  tint?: { torso: ReturnType<typeof uniform>; base: THREE.Color };
  height: number;
  kind: 'biped' | 'wolf';
  base: string;
  /** Upper-body halves of the base clips (`upper[name]`), see `layeredActions`. */
  upper: Record<string, THREE.AnimationAction>;
  /** The upper-body one-shot playing now (attack, cast), if any. */
  shot: THREE.AnimationAction | null;
}

/** Joints driven by the lower-body layer; everything else is upper body. */
const LOWER = /^(root|hips|leg|knee|foot)/;
const ONE_SHOTS = new Set(['attack', 'cast', 'hit']);

function splitClip(c: THREE.AnimationClip, upper: boolean): THREE.AnimationClip {
  const tracks = c.tracks.filter((t) => LOWER.test(t.name.split('.')[0]!) !== upper);
  return new THREE.AnimationClip(`${c.name}${upper ? '^' : '_'}`, c.duration, tracks);
}

/**
 * The animation graph (DESIGN.md §10.5). Base clips (idle, walk, work...) are split into a
 * lower-body and an upper-body action, so the locomotion keeps the legs while an
 * attack or cast takes over the arms, spine and head (upper-body layer). The hit
 * reaction is additive on top of whatever plays. Later clips replace earlier ones by
 * name (authored GLB clips override the built-in ones).
 */
function layeredActions(mixer: THREE.AnimationMixer, clips: THREE.AnimationClip[]): Pick<Rig, 'actions' | 'upper'> {
  const byName = new Map(clips.map((c) => [c.name, c]));
  const actions: Record<string, THREE.AnimationAction> = {};
  const upper: Record<string, THREE.AnimationAction> = {};
  for (const [name, c] of byName) {
    if (name === 'hit') {
      const add = THREE.AnimationUtils.makeClipAdditive(c.clone());
      actions[name] = mixer.clipAction(add, undefined, THREE.AdditiveAnimationBlendMode);
    } else if (ONE_SHOTS.has(name)) actions[name] = mixer.clipAction(splitClip(c, true));
    else {
      actions[name] = mixer.clipAction(splitClip(c, false));
      upper[name] = mixer.clipAction(splitClip(c, true));
    }
  }
  return { actions, upper };
}

function part(geo: THREE.BufferGeometry, mat: THREE.Material, parent: THREE.Object3D, x = 0, y = 0, z = 0, meshes?: THREE.Mesh[]): THREE.Mesh {
  const m = new THREE.Mesh(geo, mat);
  m.position.set(x, y, z);
  m.castShadow = true;
  parent.add(m);
  meshes?.push(m);
  return m;
}

function joint(name: string, parent: THREE.Object3D, x: number, y: number, z: number, joints: Record<string, THREE.Object3D>): THREE.Object3D {
  const j = new THREE.Bone();
  j.name = name;
  j.position.set(x, y, z);
  parent.add(j);
  joints[name] = j;
  return j;
}

/** Natural hair shades: black, browns, auburn, blond, grey. */
const HAIR = [0x1c1410, 0x2e1d12, 0x4a2f1c, 0x5c3a22, 0x6e3018, 0x9c7a48, 0x7d7670];

/** A stable hair colour per character colour (an integer hash picks the shade). */
export function hairColor(color: number): number {
  let h = Math.imul(color ^ 0x9e3779b9, 0x85ebca6b);
  h ^= h >>> 13;
  return HAIR[(h >>> 0) % HAIR.length]!;
}

const BIPED_JOINTS = ['hips', 'spine', 'head', 'armL', 'elbowL', 'handL', 'armR', 'elbowR', 'handR', 'legL', 'kneeL', 'footL', 'legR', 'kneeR', 'footR'];

/** A rig from an authored skinned GLB, or null when none is loaded or it does not fit. */
function authoredRig(model: string, color: number): Rig | null {
  const gltf = getModel(`character_${model}`);
  if (!gltf) return null;
  const scene = cloneSkinned(gltf.scene);
  const root = new THREE.Object3D();
  root.name = 'root';
  const joints: Record<string, THREE.Object3D> = { root };
  let body: THREE.SkinnedMesh | undefined;
  scene.traverse((o) => {
    if ((o as THREE.Bone).isBone) joints[o.name] = o;
    else if ((o as THREE.SkinnedMesh).isSkinnedMesh) body = o as THREE.SkinnedMesh;
    else if (o.name === 'root') o.name = 'armature'; // the clips' `root` tracks mean our wrapper
  });
  if (!body || !BIPED_JOINTS.every((n) => joints[n])) {
    console.warn(`[rig] character_${model}.glb lacks the biped joints; using procedural rig`);
    return null;
  }
  root.add(scene);
  const base = new THREE.Color(color);
  const torso = uniform(base.clone());
  const legs = uniform(base.clone());
  const t = attribute('_tint', 'float');
  const shirt = step(0.75, t);
  const pants = step(0.25, t).sub(shirt);
  const vc = vertexColor();
  const mat = new THREE.MeshStandardNodeMaterial({ roughness: 0.8 });
  mat.colorNode = vc.rgb.mul(mix(vec3(1), torso, shirt)).mul(mix(vec3(1), legs, pants));
  // Glowing eyes: the only strongly green-over-red vertex colour.
  mat.emissiveNode = vc.rgb.mul(step(0.3, vc.g.sub(vc.r))).mul(2.5);
  body.material = mat;
  body.castShadow = true;
  body.computeBoundingSphere();
  body.boundingSphere!.radius *= 1.6;
  const mixer = new THREE.AnimationMixer(root);
  return finishRig({ root, joints, mixer, ...layeredActions(mixer, [...CLIPS.biped, ...gltf.animations]), meshes: [body], body, tint: { torso, base }, height: 1.8, kind: 'biped', base: '', shot: null });
}

export function buildRig(model: string, color: number): Rig {
  if (model !== 'wolf' && model !== 'rat') {
    const authored = authoredRig(model, color);
    if (authored) return authored;
  }
  const joints: Record<string, THREE.Object3D> = {};
  const meshes: THREE.Mesh[] = [];
  const root = new THREE.Object3D();
  root.name = 'root';
  joints.root = root;
  if (model === 'wolf') {
    const fur = new THREE.MeshStandardMaterial({ color, roughness: 0.95, flatShading: true });
    const dark = new THREE.MeshStandardMaterial({ color: new THREE.Color(color).multiplyScalar(0.6), roughness: 0.95, flatShading: true });
    const body = joint('body', root, 0, 0.62, 0, joints);
    part(new THREE.BoxGeometry(0.42, 0.42, 1.05), fur, body, 0, 0, 0, meshes);
    const head = joint('head', body, 0, 0.12, 0.55, joints);
    part(new THREE.BoxGeometry(0.32, 0.3, 0.36), fur, head, 0, 0.05, 0.12, meshes);
    part(new THREE.BoxGeometry(0.18, 0.16, 0.26), dark, head, 0, -0.02, 0.38, meshes);
    part(new THREE.ConeGeometry(0.06, 0.16, 4), dark, head, 0.1, 0.27, 0.05, meshes);
    part(new THREE.ConeGeometry(0.06, 0.16, 4), dark, head, -0.1, 0.27, 0.05, meshes);
    const tail = joint('tail', body, 0, 0.1, -0.52, joints);
    part(new THREE.BoxGeometry(0.1, 0.1, 0.45), fur, tail, 0, 0, -0.22, meshes).rotation.x = 0.3;
    for (const [n, x, z] of [['legFL', 0.14, 0.38], ['legFR', -0.14, 0.38], ['legBL', 0.14, -0.38], ['legBR', -0.14, -0.38]] as const) {
      const l = joint(n, body, x, -0.15, z, joints);
      part(new THREE.BoxGeometry(0.11, 0.5, 0.11), dark, l, 0, -0.24, 0, meshes);
    }
    const mixer = new THREE.AnimationMixer(root);
    return finishRig({ root, joints, mixer, ...layeredActions(mixer, CLIPS.wolf), meshes, height: 0.9, kind: 'wolf', base: '', shot: null });
  }
  if (model === 'rat') {
    // Built at wolf scale on the same joints (so the quadruped clips drive it) and shrunk by
    // the creature's `size`: a fat low body, pointed snout, round pink ears, a long bare tail.
    const fur = new THREE.MeshStandardMaterial({ color, roughness: 0.95, flatShading: true });
    const pink = new THREE.MeshStandardMaterial({ color: 0xc88a84, roughness: 0.7, flatShading: true });
    const eye = new THREE.MeshStandardMaterial({ color: 0x000000, emissive: new THREE.Color(0xff3020), emissiveIntensity: 1.2 });
    const body = joint('body', root, 0, 0.42, 0, joints);
    const belly = part(new THREE.SphereGeometry(0.4, 10, 7), fur, body, 0, 0, -0.05, meshes);
    belly.scale.set(0.95, 0.8, 1.45);
    const head = joint('head', body, 0, 0.05, 0.52, joints);
    const skull = part(new THREE.ConeGeometry(0.24, 0.62, 8), fur, head, 0, 0, 0.2, meshes);
    skull.rotation.x = Math.PI / 2;
    part(new THREE.SphereGeometry(0.05, 6, 4), pink, head, 0, 0, 0.52, meshes);
    for (const sx of [1, -1]) {
      const ear = part(new THREE.CylinderGeometry(0.11, 0.11, 0.03, 10), pink, head, sx * 0.14, 0.2, 0.02, meshes);
      ear.rotation.x = Math.PI / 2;
      part(new THREE.SphereGeometry(0.035, 6, 4), eye, head, sx * 0.1, 0.09, 0.22, meshes);
    }
    const tail = joint('tail', body, 0, -0.05, -0.62, joints);
    const t = part(new THREE.CylinderGeometry(0.018, 0.045, 0.95, 6), pink, tail, 0, -0.08, -0.45, meshes);
    t.rotation.x = Math.PI / 2 - 0.2;
    for (const [n, x, z] of [['legFL', 0.2, 0.3], ['legFR', -0.2, 0.3], ['legBL', 0.22, -0.32], ['legBR', -0.22, -0.32]] as const) {
      const l = joint(n, body, x, -0.2, z, joints);
      part(new THREE.BoxGeometry(0.09, 0.24, 0.12), pink, l, 0, -0.1, 0.02, meshes);
    }
    const mixer = new THREE.AnimationMixer(root);
    return finishRig({ root, joints, mixer, ...layeredActions(mixer, CLIPS.wolf), meshes, height: 0.6, kind: 'wolf', base: '', shot: null });
  }
  const skeleton = model === 'skeleton';
  const skin = new THREE.MeshStandardMaterial({ color: skeleton ? 0xd8d0b8 : 0xe0b48e, roughness: 0.8 });
  const cloth = new THREE.MeshStandardMaterial({ color: skeleton ? 0x3a3a34 : color, roughness: 0.85 });
  const pants = new THREE.MeshStandardMaterial({ color: skeleton ? 0xd8d0b8 : new THREE.Color(color).multiplyScalar(0.45), roughness: 0.9 });
  const limb = skeleton ? 0.06 : 0.1;
  const hips = joint('hips', root, 0, 0.92, 0, joints);
  const spine = joint('spine', hips, 0, 0.05, 0, joints);
  const torso = part(skeleton ? new THREE.BoxGeometry(0.34, 0.5, 0.18) : new THREE.BoxGeometry(0.44, 0.56, 0.26), cloth, spine, 0, 0.3, 0, meshes);
  torso.name = 'torso';
  if (skeleton) for (let i = 0; i < 3; i++) part(new THREE.BoxGeometry(0.4, 0.04, 0.22), skin, spine, 0, 0.15 + i * 0.13, 0, meshes);
  const head = joint('head', spine, 0, 0.62, 0, joints);
  part(new THREE.SphereGeometry(skeleton ? 0.15 : 0.16, 10, 8), skin, head, 0, 0.12, 0, meshes);
  if (skeleton) {
    const eyes = new THREE.MeshStandardMaterial({ color: 0x000000, emissive: new THREE.Color(0x60ffd0), emissiveIntensity: 2.5 });
    part(new THREE.SphereGeometry(0.03, 6, 4), eyes, head, 0.05, 0.14, 0.13, meshes);
    part(new THREE.SphereGeometry(0.03, 6, 4), eyes, head, -0.05, 0.14, 0.13, meshes);
  } else {
    const hair = new THREE.MeshStandardMaterial({ color: hairColor(color), roughness: 0.95 });
    part(new THREE.SphereGeometry(0.165, 10, 6, 0, Math.PI * 2, 0, Math.PI / 2), hair, head, 0, 0.14, -0.01, meshes);
  }
  for (const side of ['L', 'R'] as const) {
    const sx = side === 'L' ? 1 : -1;
    const arm = joint(`arm${side}`, spine, sx * 0.29, 0.54, 0, joints);
    part(new THREE.CylinderGeometry(limb, limb * 0.9, 0.32, 6), skeleton ? skin : cloth, arm, 0, -0.16, 0, meshes);
    const elbow = joint(`elbow${side}`, arm, 0, -0.32, 0, joints);
    part(new THREE.CylinderGeometry(limb * 0.9, limb * 0.8, 0.28, 6), skin, elbow, 0, -0.14, 0, meshes);
    joint(`hand${side}`, elbow, 0, -0.3, 0.02, joints);
    const leg = joint(`leg${side}`, hips, sx * 0.12, 0, 0, joints);
    part(new THREE.CylinderGeometry(limb * 1.2, limb, 0.44, 6), pants, leg, 0, -0.22, 0, meshes);
    const knee = joint(`knee${side}`, leg, 0, -0.44, 0, joints);
    part(new THREE.CylinderGeometry(limb, limb * 0.85, 0.42, 6), pants, knee, 0, -0.21, 0, meshes);
    const foot = joint(`foot${side}`, knee, 0, -0.44, 0.05, joints);
    part(new THREE.BoxGeometry(0.12, 0.08, 0.24), new THREE.MeshStandardMaterial({ color: 0x3a2618 }), foot, 0, 0.02, 0.02, meshes).name = 'boot';
  }
  const mixer = new THREE.AnimationMixer(root);
  return finishRig({ root, joints, mixer, ...layeredActions(mixer, CLIPS.biped), meshes, height: 1.8, kind: 'biped', base: '', shot: null });
}

/**
 * Merge every single-material part into one SkinnedMesh weighted 100 % to the
 * joint it hangs from. Emissive parts are left alone.
 */
function skin(r: Rig, flat: boolean): void {
  const bones = Object.values(r.joints).filter((j): j is THREE.Bone => (j as THREE.Bone).isBone === true);
  r.root.updateMatrixWorld(true);
  const geos: THREE.BufferGeometry[] = [];
  const keep: THREE.Mesh[] = [];
  let vertices = 0;
  for (const m of r.meshes) {
    const mat = m.material as THREE.MeshStandardMaterial;
    const bone = bones.indexOf(m.parent as THREE.Bone);
    if (bone < 0 || mat.emissive.getHex() !== 0) {
      keep.push(m);
      continue;
    }
    const g = (m.geometry.index ? m.geometry.toNonIndexed() : m.geometry.clone()).applyMatrix4(m.matrixWorld);
    g.deleteAttribute('uv');
    const n = g.getAttribute('position').count;
    const col = new Float32Array(n * 3);
    const idx = new Uint16Array(n * 4);
    const w = new Float32Array(n * 4);
    for (let i = 0; i < n; i++) {
      col[i * 3] = mat.color.r;
      col[i * 3 + 1] = mat.color.g;
      col[i * 3 + 2] = mat.color.b;
      idx[i * 4] = bone;
      w[i * 4] = 1;
    }
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    g.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(idx, 4));
    g.setAttribute('skinWeight', new THREE.BufferAttribute(w, 4));
    if (m.name === 'torso') r.torso = { start: vertices, count: n, color: mat.color.clone() };
    vertices += n;
    geos.push(g);
    m.parent!.remove(m);
  }
  const merged = geos.length ? mergeGeometries(geos, false) : null;
  if (!merged) return;
  merged.computeBoundingSphere();
  // Bind-pose bounds; widen them so lying/attacking poses are not culled early.
  merged.boundingSphere!.radius *= 1.6;
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85, flatShading: flat });
  const body = new THREE.SkinnedMesh(merged, mat);
  body.name = 'body';
  body.castShadow = true;
  r.root.add(body);
  body.bind(new THREE.Skeleton(bones));
  r.body = body;
  r.meshes = [body, ...keep];
}

/** Recolour the torso vertices (armour / robe tint); no colour restores the original. */
export function tintTorso(r: Rig, color?: number): void {
  if (r.tint) {
    (r.tint.torso.value as THREE.Color).set(color === undefined ? r.tint.base : new THREE.Color(color));
    return;
  }
  if (!r.body || !r.torso) return;
  const c = color === undefined ? r.torso.color : new THREE.Color(color);
  const attr = r.body.geometry.getAttribute('color') as THREE.BufferAttribute;
  for (let i = r.torso.start; i < r.torso.start + r.torso.count; i++) attr.setXYZ(i, c.r, c.g, c.b);
  attr.needsUpdate = true;
}

function finishRig(r: Rig): Rig {
  skin(r, r.kind === 'wolf');
  for (const name of ['attack', 'cast', 'hit']) {
    const a = r.actions[name]!;
    a.setLoop(THREE.LoopOnce, 1);
    a.clampWhenFinished = false;
  }
  for (const die of [r.actions.die!, r.upper.die!]) {
    die.setLoop(THREE.LoopOnce, 1);
    die.clampWhenFinished = true;
  }
  r.actions.idle!.play();
  r.upper.idle!.play();
  r.base = 'idle';
  // When an upper-body one-shot ends, the base clip's upper half eases back in.
  r.mixer.addEventListener('finished', (ev) => {
    if (ev.action !== r.shot) return;
    r.shot = null;
    const u = r.upper[r.base];
    if (u) {
      u.enabled = true;
      u.setEffectiveWeight(1);
      u.time = r.actions[r.base]!.time; // arms swing in step with the legs again
      u.play();
      u.fadeIn(0.15);
    }
  });
  return r;
}

/** Cross-fade the looping base animation. */
export function setBase(rig: Rig, name: string, timeScale = 1): void {
  if (!rig.actions[name]) name = 'idle';
  const next = rig.actions[name]!;
  const nextU = rig.upper[name]!;
  next.timeScale = nextU.timeScale = timeScale;
  if (rig.base === name) return;
  const fade = name === 'die' ? 0.1 : 0.25;
  const prev = rig.actions[rig.base];
  const prevU = rig.upper[rig.base];
  next.reset();
  next.enabled = true;
  next.setEffectiveWeight(1);
  next.play();
  if (prev) next.crossFadeFrom(prev, fade, false);
  nextU.reset();
  nextU.enabled = true;
  nextU.play();
  if (rig.shot && name !== 'die') {
    // The arms are busy: the new upper half waits for the one-shot to end.
    nextU.setEffectiveWeight(0);
    prevU?.stop();
  } else {
    nextU.setEffectiveWeight(1);
    if (prevU) nextU.crossFadeFrom(prevU, fade, false);
    if (rig.shot && name === 'die') {
      rig.shot.fadeOut(fade);
      rig.shot = null;
    }
  }
  rig.base = name;
}

/** Play a one-shot over the base (attack, cast, hit). */
export function playOnce(rig: Rig, name: string): void {
  const a = rig.actions[name];
  if (!a) return;
  a.reset();
  a.setEffectiveWeight(1);
  a.fadeIn(0.06);
  a.play();
  if (name === 'hit') return; // additive: lies on top of everything else
  // Upper-body layer: the base clip's upper half fades out while the shot plays.
  if (rig.shot && rig.shot !== a) rig.shot.stop();
  if (!rig.shot) rig.upper[rig.base]?.fadeOut(0.06);
  rig.shot = a;
}

// ---------------------------------------------------------------------------
// Visible equipment

const metal = new THREE.MeshStandardMaterial({ color: 0xc0c4cc, metalness: 0.8, roughness: 0.35 });
const wood = new THREE.MeshStandardMaterial({ color: 0x6a4a2a, roughness: 0.8 });

export function weaponMesh(def: ItemDef): THREE.Object3D {
  const g = new THREE.Group();
  const c = new THREE.MeshStandardMaterial({ color: def.look.color, metalness: def.look.shape === 'bow' || def.look.shape === 'staff' ? 0 : 0.7, roughness: 0.4 });
  switch (def.look.shape) {
    case 'sword':
    case 'dagger': {
      const len = def.look.shape === 'dagger' ? 0.35 : 0.85;
      part(new THREE.BoxGeometry(0.06, len, 0.015), c, g, 0, len / 2 + 0.08, 0);
      part(new THREE.BoxGeometry(0.22, 0.04, 0.05), wood, g, 0, 0.07, 0);
      part(new THREE.CylinderGeometry(0.025, 0.025, 0.14, 5), wood, g, 0, -0.01, 0);
      break;
    }
    case 'axe':
      part(new THREE.CylinderGeometry(0.03, 0.03, 0.9, 5), wood, g, 0, 0.35, 0);
      part(new THREE.BoxGeometry(0.28, 0.2, 0.03), c, g, 0.12, 0.72, 0);
      break;
    case 'mace':
      part(new THREE.CylinderGeometry(0.03, 0.03, 0.7, 5), wood, g, 0, 0.3, 0);
      part(new THREE.DodecahedronGeometry(0.1, 0), c, g, 0, 0.68, 0);
      break;
    case 'staff':
      part(new THREE.CylinderGeometry(0.03, 0.035, 1.7, 6), c, g, 0, 0.45, 0);
      part(new THREE.IcosahedronGeometry(0.07, 0), new THREE.MeshStandardMaterial({ color: 0x9070ff, emissive: new THREE.Color(0x6040ff), emissiveIntensity: 1.5 }), g, 0, 1.32, 0);
      break;
    case 'bow': {
      const arc = new THREE.Mesh(new THREE.TorusGeometry(0.55, 0.025, 4, 12, Math.PI * 0.9), c);
      arc.rotation.set(0, Math.PI / 2, Math.PI / 2 + Math.PI * 0.05);
      arc.castShadow = true;
      g.add(arc);
      break;
    }
    default:
      part(new THREE.BoxGeometry(0.06, 0.4, 0.06), metal, g, 0, 0.2, 0);
  }
  g.rotation.x = Math.PI / 2;
  return g;
}

export function shieldMesh(def: ItemDef): THREE.Object3D {
  const g = new THREE.Group();
  const m = part(new THREE.CylinderGeometry(0.3, 0.3, 0.05, 12), new THREE.MeshStandardMaterial({ color: def.look.color, roughness: 0.7 }), g);
  m.rotation.z = Math.PI / 2;
  part(new THREE.SphereGeometry(0.07, 8, 6), metal, g, -0.03, 0, 0);
  g.position.set(0.05, 0.05, 0.05);
  return g;
}

/** One armour part: geometry in a bone's frame, optionally blended into other bones. */
interface ArmourPart {
  bone: string;
  geo: THREE.BufferGeometry;
  at?: [number, number, number];
  /** Bone weights for a vertex (in the part bone's frame); default: all on `bone`. */
  blend?: (p: THREE.Vector3) => [string, number][];
}

/**
 * Each bone's share of the body in its own frame: the box around the body vertices it
 * carries most. Armour is fitted to these, so it sits on any body (procedural or
 * authored) instead of inside it.
 */
const boxCache = new WeakMap<THREE.SkinnedMesh, Map<string, THREE.Box3>>();
function boneBoxes(body: THREE.SkinnedMesh): Map<string, THREE.Box3> {
  let out = boxCache.get(body);
  if (out) return out;
  out = new Map();
  const sk = body.skeleton;
  const pos = body.geometry.getAttribute('position');
  const si = body.geometry.getAttribute('skinIndex');
  const sw = body.geometry.getAttribute('skinWeight');
  const toBone = sk.boneInverses.map((inv) => inv.clone().multiply(body.bindMatrix));
  const v = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    let best = 0;
    for (let k = 1; k < 4; k++) if (sw.getComponent(i, k) > sw.getComponent(i, best)) best = k;
    const bi = si.getComponent(i, best);
    const name = sk.bones[bi]!.name;
    v.fromBufferAttribute(pos, i).applyMatrix4(toBone[bi]!);
    let b = out.get(name);
    if (!b) out.set(name, (b = new THREE.Box3()));
    b.expandByPoint(v);
  }
  boxCache.set(body, out);
  return out;
}

/** The parts each armour look is made of, fitted to the bone boxes (with defaults for a missing box). */
function armourParts(def: ItemDef, boxes: Map<string, THREE.Box3>): ArmourPart[] {
  const box = (bone: string, fallback: [number, number, number, number, number, number]): THREE.Box3 =>
    boxes.get(bone) ?? new THREE.Box3(new THREE.Vector3(fallback[0], fallback[1], fallback[2]), new THREE.Vector3(fallback[3], fallback[4], fallback[5]));
  const c = new THREE.Vector3();
  const sz = new THREE.Vector3();
  const round = (b: THREE.Box3, grow: number): number => {
    b.getSize(sz);
    return (Math.max(sz.x, sz.z) / 2) * grow + 0.012;
  };
  switch (def.look.shape) {
    case 'armor': {
      const torso = box('spine', [-0.22, 0.02, -0.13, 0.22, 0.58, 0.13]);
      torso.getCenter(c);
      torso.getSize(sz);
      const top = torso.max.y;
      const h = sz.y * 0.62;
      const parts: ArmourPart[] = [{ bone: 'spine', geo: new THREE.BoxGeometry(sz.x * 1.1 + 0.03, h, sz.z * 1.14 + 0.03), at: [c.x, top - h / 2 - sz.y * 0.04, c.z] }];
      const hips = box('hips', [-0.2, -0.12, -0.12, 0.2, 0.06, 0.12]);
      const hr = round(hips, 1.08);
      hips.getCenter(c);
      parts.push({
        bone: 'hips',
        geo: new THREE.CylinderGeometry(hr, hr * 1.12, 0.24, 14, 2, true),
        at: [c.x, hips.max.y - 0.1, c.z],
        blend: (p) => {
          const t = THREE.MathUtils.clamp((hips.max.y - 0.02 - p.y) / 0.24, 0, 1) * 0.6;
          return [['hips', 1 - t], [p.x >= 0 ? 'legL' : 'legR', t]];
        },
      });
      for (const side of ['L', 'R'] as const) {
        const arm = box(`arm${side}`, [-0.1, -0.32, -0.1, 0.1, 0, 0.1]);
        const r = round(arm, 1.15);
        arm.getCenter(c);
        parts.push({ bone: `arm${side}`, geo: new THREE.SphereGeometry(r * 1.25, 10, 6, 0, Math.PI * 2, 0, Math.PI / 2), at: [c.x, arm.max.y - r * 0.6, c.z] });
        parts.push({ bone: `arm${side}`, geo: new THREE.CylinderGeometry(r, r * 0.95, (arm.max.y - arm.min.y) * 0.55, 10, 1, true), at: [c.x, arm.max.y - (arm.max.y - arm.min.y) * 0.34, c.z] });
      }
      return parts;
    }
    case 'robe': {
      const hips = box('hips', [-0.2, -0.12, -0.12, 0.2, 0.06, 0.12]);
      const legL = box('legL', [-0.12, -0.44, -0.12, 0.12, 0, 0.12]);
      const knee = box('kneeL', [-0.1, -0.44, -0.1, 0.1, 0, 0.1]);
      const top = round(hips, 1.08);
      const len = (legL.max.y - legL.min.y) + (knee.max.y - knee.min.y) * 0.75;
      const spread = Math.max(0.3, top * 1.6);
      hips.getCenter(c);
      const y0 = hips.max.y - 0.02;
      return [
        {
          bone: 'hips',
          geo: new THREE.CylinderGeometry(top, spread, len, 16, 6, true),
          at: [c.x, y0 - len / 2, c.z],
          blend: (p) => {
            const t = THREE.MathUtils.clamp((y0 - p.y) / len, 0, 1);
            const side = THREE.MathUtils.smoothstep(p.x, -0.12, 0.12);
            const leg = 0.8 * t;
            return [['hips', 1 - leg], ['legL', leg * side], ['legR', leg * (1 - side)]];
          },
        },
      ];
    }
    case 'helm': {
      const head = box('head', [-0.16, -0.04, -0.16, 0.16, 0.3, 0.16]);
      head.getCenter(c);
      head.getSize(sz);
      const r = (Math.max(sz.x, sz.z) / 2) * 1.12 + 0.015;
      const base = head.min.y + sz.y * 0.5;
      return [
        { bone: 'head', geo: new THREE.SphereGeometry(r, 12, 7, 0, Math.PI * 2, 0, Math.PI / 1.9), at: [c.x, base, c.z] },
        { bone: 'head', geo: new THREE.BoxGeometry(0.03, sz.y * 0.35, 0.05), at: [c.x, base - sz.y * 0.1, head.max.z + 0.02] },
      ];
    }
    case 'boots':
      return (['L', 'R'] as const).flatMap((side) => {
        const shin = box(`knee${side}`, [-0.1, -0.44, -0.1, 0.1, 0, 0.1]);
        const foot = box(`foot${side}`, [-0.06, -0.02, -0.1, 0.06, 0.06, 0.14]);
        const r = round(shin, 1.12);
        shin.getCenter(c);
        const h = (shin.max.y - shin.min.y) * 0.45;
        const fc = foot.getCenter(new THREE.Vector3());
        const fs = foot.getSize(new THREE.Vector3());
        return [
          { bone: `knee${side}`, geo: new THREE.CylinderGeometry(r, r * 0.95, h, 10, 1, true), at: [c.x, shin.min.y + h / 2, c.z] as [number, number, number] },
          { bone: `foot${side}`, geo: new THREE.BoxGeometry(fs.x * 1.15 + 0.02, fs.y * 1.15 + 0.02, fs.z * 1.1 + 0.02), at: [fc.x, fc.y, fc.z] as [number, number, number] },
        ];
      });
    default:
      return [];
  }
}

/**
 * Visible armour as a skinned mesh on the character's own skeleton (DESIGN.md §10.5):
 * each part is modelled in its bone's frame, moved into the body's bind space through
 * that bone's inverse bind matrix, and weighted (rigidly, or blended, like the robe's
 * skirt over the legs), so it deforms with every clip, foot IK included. Built when
 * gear changes and bound to the same `Skeleton` as the body; one draw per piece.
 */
export function armourMesh(rig: Rig, def: ItemDef): THREE.SkinnedMesh | null {
  const body = rig.body;
  if (!body?.skeleton || rig.kind !== 'biped') return null;
  const sk = body.skeleton;
  const index = new Map(sk.bones.map((b, i) => [b.name, i]));
  const parts = armourParts(def, boneBoxes(body));
  const geos: THREE.BufferGeometry[] = [];
  const v = new THREE.Vector3();
  const bindInv = body.bindMatrix.clone().invert();
  for (const part of parts) {
    const bi = index.get(part.bone);
    if (bi === undefined) continue;
    const g = part.geo.index ? part.geo.toNonIndexed() : part.geo.clone();
    if (part.at) g.translate(...part.at);
    for (const k of Object.keys(g.attributes)) if (k !== 'position' && k !== 'normal') g.deleteAttribute(k);
    const pos = g.getAttribute('position');
    const idx = new Uint16Array(pos.count * 4);
    const w = new Float32Array(pos.count * 4);
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i);
      const ws = (part.blend ? part.blend(v) : [[part.bone, 1] as [string, number]]).filter(([n, x]) => x > 1e-4 && index.has(n)).slice(0, 4);
      const sum = ws.reduce((a, [, x]) => a + x, 0) || 1;
      ws.forEach(([n, x], j) => {
        idx[i * 4 + j] = index.get(n)!;
        w[i * 4 + j] = x / sum;
      });
      if (!ws.length) {
        idx[i * 4] = bi;
        w[i * 4] = 1;
      }
    }
    // Bone frame → bind space: the inverse of the bone's inverse bind matrix, then
    // into the body's own space.
    // (bindMatrix, not bindMatrixInverse: in attached mode three.js keeps the latter in
    // step with the mesh's current world matrix, i.e. wherever the character stands.)
    g.applyMatrix4(bindInv.clone().multiply(sk.boneInverses[bi]!.clone().invert()));
    g.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(idx, 4));
    g.setAttribute('skinWeight', new THREE.BufferAttribute(w, 4));
    geos.push(g);
  }
  if (!geos.length) return null;
  const merged = mergeGeometries(geos, false);
  if (!merged) return null;
  const heavy = (def.weight ?? 0) >= 10 || def.look.shape === 'helm';
  const mat = new THREE.MeshStandardMaterial({ color: def.look.color, metalness: heavy ? 0.65 : 0.05, roughness: heavy ? 0.42 : 0.85, side: def.look.shape === 'robe' || def.look.shape === 'armor' ? THREE.DoubleSide : THREE.FrontSide });
  const mesh = new THREE.SkinnedMesh(merged, mat);
  mesh.name = `armour:${def.id}`;
  mesh.castShadow = true;
  body.parent!.add(mesh);
  mesh.bind(sk, body.bindMatrix);
  mesh.boundingSphere = body.boundingSphere?.clone() ?? null;
  return mesh;
}



/** Foot IK state a rig carries between frames (what was applied, so it can be undone). */
interface FootIk {
  hip: number;
  legs: [number, number, number, number]; // thighL, kneeL, thighR, kneeR (radians about x)
}

const ikRot = new THREE.Quaternion();
const ikAxis = new THREE.Vector3(1, 0, 0);
const ikA = new THREE.Vector3();
const ikB = new THREE.Vector3();
const IK_BONES = ['legL', 'kneeL', 'legR', 'kneeR'] as const;

function rotateX(bone: THREE.Object3D, angle: number): void {
  if (angle !== 0) bone.quaternion.multiply(ikRot.setFromAxisAngle(ikAxis, angle));
}

/**
 * Take last frame's foot IK back out of the pose. Call before the mixer updates, so
 * bones the current clip doesn't animate return to their pose instead of drifting.
 */
export function undoFootIk(rig: Rig): void {
  const ik = (rig as Rig & { ik?: FootIk }).ik;
  if (!ik) return;
  rig.joints.hips!.position.y -= ik.hip;
  IK_BONES.forEach((n, i) => rotateX(rig.joints[n]!, -ik.legs[i]!));
  delete (rig as Rig & { ik?: FootIk }).ik;
}

/**
 * Foot placement on slopes (DESIGN.md §10.5): after the clip has posed the legs, the
 * hips drop to the lower foot's ground and each leg is re-solved as a two-bone chain
 * (law of cosines), shortening it by exactly how far its ground lies above, so both
 * feet meet the terrain. `ground` is the terrain height; `rootY` is where the
 * character stands. Bipeds only; lying poses are left alone.
 */
export function applyFootIk(rig: Rig, ground: (x: number, z: number) => number, rootY: number): void {
  if (rig.kind !== 'biped') return;
  const j = rig.joints;
  const footL = j.footL!;
  const footR = j.footR!;
  rig.root.updateWorldMatrix(true, true);
  footL.getWorldPosition(ikA);
  footR.getWorldPosition(ikB);
  const eL = ground(ikA.x, ikA.z) - rootY;
  const eR = ground(ikB.x, ikB.z) - rootY;
  if (Math.abs(eL) < 0.02 && Math.abs(eR) < 0.02) return;
  const hip = Math.max(-0.4, Math.min(0, eL, eR));
  const legs: FootIk['legs'] = [0, 0, 0, 0];
  ([['L', eL], ['R', eR]] as const).forEach(([side, e], k) => {
    const rise = Math.min(0.45, e - hip);
    if (rise < 0.01) return;
    const leg = j[`leg${side}`]!;
    const knee = j[`knee${side}`]!;
    const foot = j[`foot${side}`]!;
    const a = knee.position.length();
    const b = foot.position.length();
    leg.getWorldPosition(ikA);
    foot.getWorldPosition(ikB);
    const L = Math.min(a + b - 1e-4, ikA.distanceTo(ikB));
    const L2 = Math.max(0.4 * (a + b), L - rise);
    const flex = (len: number): number => Math.acos(Math.max(-1, Math.min(1, (len * len - a * a - b * b) / (2 * a * b))));
    const t1 = flex(L);
    const t2 = flex(L2);
    const alpha = (t: number, len: number): number => Math.asin(Math.max(-1, Math.min(1, (b * Math.sin(t)) / len)));
    // The knee bends further (shin back), the thigh swings forward to keep the foot below.
    legs[k * 2] = -(alpha(t2, L2) - alpha(t1, L));
    legs[k * 2 + 1] = t2 - t1;
  });
  j.hips!.position.y += hip;
  IK_BONES.forEach((n, i) => rotateX(j[n]!, legs[i]!));
  (rig as Rig & { ik?: FootIk }).ik = { hip, legs };
}
