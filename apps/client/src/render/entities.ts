import * as THREE from 'three/webgpu';
import { cameraPosition, modelWorldMatrixInverse, positionLocal, vec4 } from 'three/tsl';
import { cameraFar, cameraNear, positionView, viewZToPerspectiveDepth } from 'three/tsl';
import type { StaticWorld } from '@world/shared';
import { db } from '../content';
import type { ClientEntity, ClientWorld, Pose } from '../state/clientWorld';
import { mergeStatic } from './merge';
import { getModel } from './assets';
import { makeSkyship, type Skyship } from './skyship';
import { applyFootIk, armourMesh, buildRig, playOnce, setBase, shieldMesh, tintTorso, undoFootIk, weaponMesh, type Rig } from './characters';

const RING_GEO = new THREE.RingGeometry(0.55, 0.68, 32).rotateX(-Math.PI / 2);
const SEL_MAT = new THREE.MeshBasicMaterial({ color: 0x5dff8a, transparent: true, opacity: 0.9, depthWrite: false });
const HOSTILE_MAT = new THREE.MeshBasicMaterial({ color: 0xff4a3a, transparent: true, opacity: 0.8, depthWrite: false });
const HOVER_MAT = new THREE.MeshBasicMaterial({ color: 0xffe08a, transparent: true, opacity: 0.6, depthWrite: false });
const BAR_BG = new THREE.MeshBasicMaterial({ color: 0x220a08, depthTest: false, transparent: true, opacity: 0.8 });
const BAR_FG = new THREE.MeshBasicMaterial({ color: 0xe0503a, depthTest: false });
const BAR_ALLY = new THREE.MeshBasicMaterial({ color: 0x5ad06a, depthTest: false });
const PROXY_MAT = new THREE.MeshBasicMaterial({ visible: false });
/**
 * Status auras (ROADMAP 4): a soft ring under a character in the colour of its most
 * telling effect, so poison, fire, stun or fear read at the tactical camera.
 */
export const STATUS_COLORS: Record<string, number> = {
  stun: 0xffe060, fear: 0x9a50d0, taunt: 0xff4040, poison: 0x6cd04a, burn: 0xff7a2a, bleed: 0xc02020,
  snare: 0xb08a4a, frost: 0x9ad8ff, glow_gold: 0xffd870, glow_blue: 0x7ab8ff, glow_red: 0xff6050,
};
/** Which visual shows when several effects are active: control first, then damage, then buffs. */
const STATUS_ORDER = ['stun', 'fear', 'taunt', 'burn', 'poison', 'bleed', 'snare', 'frost', 'glow_red', 'glow_gold', 'glow_blue'];
const statusMats = new Map<number, THREE.MeshBasicMaterial>();
const STATUS_GEO = new THREE.RingGeometry(0.3, 0.62, 32).rotateX(-Math.PI / 2);

/** The aura visual for a list of effect ids, or null for none. */
export function statusVisual(effects: readonly string[]): string | null {
  let best: string | null = null;
  for (const id of effects) {
    const v = db.effects.get(id)?.visual;
    if (!v || !(v in STATUS_COLORS)) continue;
    if (best === null || STATUS_ORDER.indexOf(v) < STATUS_ORDER.indexOf(best)) best = v;
  }
  return best;
}

function statusMat(color: number): THREE.MeshBasicMaterial {
  let m = statusMats.get(color);
  if (!m) statusMats.set(color, (m = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.55, depthWrite: false, blending: THREE.AdditiveBlending })));
  return m;
}
/**
 * Party members behind walls and roofs show as a flat silhouette (DESIGN.md §10.6): a
 * second draw of the same skinned body that only passes where something is in front.
 */
const SILHOUETTE_MAT = (() => {
  const m = new THREE.MeshBasicNodeMaterial({ color: 0x7ab8ff, transparent: true, opacity: 0.45, depthWrite: false, depthFunc: THREE.GreaterDepth });
  // Pulled 0.6 m towards the camera: a limb hidden by its own body never counts as
  // occluded, only a wall or roof well in front of the character does.
  const camLocal = modelWorldMatrixInverse.mul(vec4(cameraPosition, 1)).xyz;
  m.positionNode = positionLocal.add(camLocal.sub(positionLocal).normalize().mul(0.6));
  return m;
})();
/**
 * Distant characters animate at a reduced rate (DESIGN.md §10.5): every 2nd frame past
 * 30 m, every 4th past 60 m. The quality preset passes its own (§10.7).
 */
const ANIM_LOD: [number, number][] = [[60, 4], [30, 2]];
/**
 * Hide bone subtrees with nothing drawn in them. Every render pass walks the scene graph,
 * and a character is mostly bones. Skinning reads bone world matrices, which update
 * whether or not a bone is visible, so hidden bones still animate the body
 * (DESIGN.md §20 main-thread budget). Bones that hold gear stay visible.
 */
function pruneBones(root: THREE.Object3D): boolean {
  let drawn = (root as THREE.Mesh).isMesh === true;
  for (const c of root.children) if (pruneBones(c)) drawn = true;
  if ((root as THREE.Bone).isBone) root.visible = drawn;
  return drawn;
}

/** Foot IK runs for characters this close to the camera focus (m). */
const IK_RANGE = 25;

export interface View {
  id: number;
  e: ClientEntity;
  obj: THREE.Group;
  proxy: THREE.Object3D;
  rig?: Rig;
  /** Animation time not yet applied (reduced-rate animation for distant characters). */
  animDt?: number;
  ring?: THREE.Mesh;
  hover?: THREE.Mesh;
  status?: THREE.Mesh;
  bar?: THREE.Group;
  barFill?: THREE.Mesh;
  equipKey?: string;
  actionSeq?: number;
  pose: Pose;
  /** Smoothed ground speed of the rendered pose (m/s), for the walk's playback rate. */
  gait?: { x: number; z: number; v: number };
  /** Usable animation (door swing, lid) 0..1. */
  openT: number;
  anim?: THREE.Object3D;
  ghost?: THREE.Group;
  sparkle?: THREE.Mesh;
}

/** Whether the shards' crystals have been made whole (set from the journal's flags). */
export const crystals = { restored: false };

/** Ground speed (m/s) at which each rig's walk cycle plays at its authored rate. */
export const STRIDE_SPEED: Record<string, number> = { biped: 3.8, wolf: 3.6 };
/** Ground speed where walking turns into running, and the speed the run clip matches at 1×. */
export const RUN_FROM = 4.6;
export const RUN_STRIDE_SPEED = 6;

/**
 * Walk-cycle playback rate for a ground speed, so feet keep pace with the ground instead
 * of sliding (DESIGN.md §13.3: root motion is not used, animation speed matches velocity).
 */
export function walkRate(kind: string, speed: number): number {
  return Math.min(2.2, Math.max(0.35, speed / (STRIDE_SPEED[kind] ?? STRIDE_SPEED.biped!)));
}

/**
 * Shared material library (DESIGN.md §10.3): parts with the same look share one
 * material, so every chest lid or crystal in the world is drawn with the same pipeline
 * and state. Nothing edits these per instance; fades and highlights swap materials.
 */
const partMats = new Map<string, THREE.MeshStandardMaterial>();
export function partMaterial(color: number, opts: THREE.MeshStandardMaterialParameters = {}): THREE.MeshStandardMaterial {
  const key = `${color}|${JSON.stringify(opts)}`;
  let m = partMats.get(key);
  if (!m) partMats.set(key, (m = new THREE.MeshStandardMaterial({ color, roughness: 0.8, ...opts })));
  return m;
}

function mesh(geo: THREE.BufferGeometry, color: number, parent: THREE.Object3D, x = 0, y = 0, z = 0, opts: THREE.MeshStandardMaterialParameters = {}): THREE.Mesh {
  const m = new THREE.Mesh(geo, partMaterial(color, opts));
  m.position.set(x, y, z);
  m.castShadow = true;
  m.receiveShadow = true;
  parent.add(m);
  return m;
}

/** Procedural meshes for usables by def id. Returns the root and an optional animated part. */
/** An authored prop model (`prop_<def>.glb`, ROADMAP 8) in place of the procedural one. */
function authoredProp(def: string): THREE.Group | null {
  const gltf = getModel(`prop_${def}`);
  if (!gltf) return null;
  const g = new THREE.Group();
  const scene = gltf.scene.clone();
  scene.traverse((o) => {
    if ((o as THREE.Mesh).isMesh) o.castShadow = o.receiveShadow = true;
  });
  g.add(scene);
  return g;
}

function usableMesh(def: string, kind: string): { root: THREE.Group; anim?: THREE.Object3D } {
  const authored = authoredProp(def);
  if (authored) return { root: authored };
  const root = new THREE.Group();
  let anim: THREE.Object3D | undefined;
  switch (def) {
    case 'door': {
      const hinge = new THREE.Group();
      hinge.position.set(-0.6, 0, 0);
      mesh(new THREE.BoxGeometry(1.2, 2.2, 0.08), 0x6a4426, hinge, 0.6, 1.1, 0);
      mesh(new THREE.SphereGeometry(0.05, 6, 4), 0xc8a050, hinge, 1.05, 1.05, 0.06, { metalness: 0.8 });
      root.add(hinge);
      anim = hinge;
      break;
    }
    case 'gate': {
      const bars = new THREE.Group();
      for (let i = 0; i < 9; i++) mesh(new THREE.CylinderGeometry(0.04, 0.04, 3, 5), 0x3a3c40, bars, -1.6 + i * 0.4, 1.5, 0, { metalness: 0.9, roughness: 0.4 });
      mesh(new THREE.BoxGeometry(3.6, 0.1, 0.1), 0x3a3c40, bars, 0, 2.6, 0, { metalness: 0.9 });
      mesh(new THREE.BoxGeometry(3.6, 0.1, 0.1), 0x3a3c40, bars, 0, 0.4, 0, { metalness: 0.9 });
      root.add(bars);
      anim = bars;
      break;
    }
    case 'chest': {
      mesh(new THREE.BoxGeometry(0.9, 0.5, 0.55), 0x7a4e26, root, 0, 0.25, 0);
      const lid = new THREE.Group();
      lid.position.set(0, 0.5, -0.27);
      mesh(new THREE.BoxGeometry(0.92, 0.16, 0.57), 0x8a5a2e, lid, 0, 0.08, 0.27);
      mesh(new THREE.BoxGeometry(0.12, 0.14, 0.04), 0xc8a050, lid, 0, 0, 0.56, { metalness: 0.8 });
      root.add(lid);
      anim = lid;
      break;
    }
    case 'barrel':
      mesh(new THREE.CylinderGeometry(0.36, 0.32, 0.95, 12), 0x7a5230, root, 0, 0.48, 0);
      mesh(new THREE.TorusGeometry(0.36, 0.02, 4, 16).rotateX(Math.PI / 2), 0x444444, root, 0, 0.75, 0);
      mesh(new THREE.TorusGeometry(0.34, 0.02, 4, 16).rotateX(Math.PI / 2), 0x444444, root, 0, 0.2, 0);
      break;
    case 'crate':
      mesh(new THREE.BoxGeometry(0.8, 0.8, 0.8), 0x9a7a4a, root, 0, 0.4, 0);
      break;
    case 'bed':
      mesh(new THREE.BoxGeometry(1.0, 0.35, 2.0), 0x6a4426, root, 0, 0.18, 0);
      mesh(new THREE.BoxGeometry(0.9, 0.12, 1.9), 0xd8d0c0, root, 0, 0.4, 0);
      mesh(new THREE.BoxGeometry(0.92, 0.1, 1.2), 0x8a3a3a, root, 0, 0.47, 0.35);
      mesh(new THREE.BoxGeometry(0.6, 0.12, 0.35), 0xf0ece0, root, 0, 0.5, -0.72);
      break;
    case 'table':
      mesh(new THREE.BoxGeometry(1.4, 0.08, 0.8), 0x7a5230, root, 0, 0.78, 0);
      for (const [x, z] of [[-0.6, -0.32], [0.6, -0.32], [-0.6, 0.32], [0.6, 0.32]]) mesh(new THREE.BoxGeometry(0.08, 0.76, 0.08), 0x5a3a20, root, x, 0.38, z);
      mesh(new THREE.CylinderGeometry(0.06, 0.05, 0.14, 8), 0xa87a2a, root, 0.2, 0.89, 0.1);
      break;
    case 'well':
      mesh(new THREE.CylinderGeometry(1.0, 1.05, 0.8, 16, 1, true), 0x8a847c, root, 0, 0.4, 0, { side: THREE.DoubleSide });
      mesh(new THREE.CylinderGeometry(0.95, 0.95, 0.05, 16), 0x1d3a4a, root, 0, 0.15, 0, { roughness: 0.1 });
      mesh(new THREE.BoxGeometry(0.1, 1.8, 0.1), 0x5a3a20, root, 0.95, 1.2, 0);
      mesh(new THREE.BoxGeometry(0.1, 1.8, 0.1), 0x5a3a20, root, -0.95, 1.2, 0);
      mesh(new THREE.ConeGeometry(1.4, 0.7, 4).rotateY(Math.PI / 4), 0x7a3a22, root, 0, 2.4, 0);
      mesh(new THREE.CylinderGeometry(0.08, 0.08, 1.9, 6).rotateZ(Math.PI / 2), 0x6a4a2a, root, 0, 1.8, 0);
      break;
    case 'millstone':
      mesh(new THREE.CylinderGeometry(0.8, 0.85, 0.3, 16), 0x9a948c, root, 0, 0.15, 0);
      anim = mesh(new THREE.CylinderGeometry(0.6, 0.6, 0.25, 16), 0xaaa49c, root, 0, 0.43, 0);
      mesh(new THREE.BoxGeometry(1.6, 0.08, 0.08), 0x6a4a2a, anim, 0, 0.15, 0);
      break;
    case 'forge':
      mesh(new THREE.BoxGeometry(1.2, 0.9, 0.9), 0x5a5450, root, 0, 0.45, 0);
      mesh(new THREE.BoxGeometry(0.9, 0.1, 0.6), 0x000000, root, 0, 0.92, 0, { emissive: new THREE.Color(0xff5a1a), emissiveIntensity: 2 });
      mesh(new THREE.BoxGeometry(0.5, 0.35, 0.25), 0x3a3c40, root, 0.9, 0.55, 0, { metalness: 0.9 });
      break;
    case 'oven':
      mesh(new THREE.SphereGeometry(0.75, 12, 8, 0, Math.PI * 2, 0, Math.PI / 2), 0xa8604a, root, 0, 0.3, 0);
      mesh(new THREE.BoxGeometry(1.5, 0.3, 1.5), 0x8a7a6a, root, 0, 0.15, 0);
      mesh(new THREE.CircleGeometry(0.25, 10), 0x000000, root, 0, 0.55, 0.74, { emissive: new THREE.Color(0xff7a2a), emissiveIntensity: 1.5 });
      break;
    case 'altar':
    case 'shrine':
      mesh(new THREE.BoxGeometry(1.4, 0.9, 0.7), def === 'shrine' ? 0x5a6a68 : 0xe8e4dc, root, 0, 0.45, 0);
      mesh(new THREE.BoxGeometry(1.6, 0.08, 0.8), 0xc8b890, root, 0, 0.92, 0);
      mesh(new THREE.OctahedronGeometry(0.16, 0), 0x000000, root, 0, 1.2, 0, { emissive: new THREE.Color(def === 'shrine' ? 0x5affc8 : 0xffe8a0), emissiveIntensity: 2.2 });
      break;
    case 'loom':
      mesh(new THREE.BoxGeometry(1.3, 1.4, 0.1), 0x6a4a2a, root, 0, 0.9, -0.3);
      mesh(new THREE.BoxGeometry(1.1, 1.0, 0.02), 0x9b6bb5, root, 0, 0.95, -0.24);
      mesh(new THREE.BoxGeometry(1.3, 0.1, 0.7), 0x6a4a2a, root, 0, 0.5, 0);
      break;
    case 'sign':
      mesh(new THREE.BoxGeometry(0.1, 1.6, 0.1), 0x5a3a20, root, 0, 0.8, 0);
      mesh(new THREE.BoxGeometry(0.9, 0.45, 0.06), 0x8a6a3a, root, 0, 1.45, 0.05);
      break;
    case 'bell':
      mesh(new THREE.BoxGeometry(0.12, 2.4, 0.12), 0x5a3a20, root, -0.7, 1.2, 0);
      mesh(new THREE.BoxGeometry(0.12, 2.4, 0.12), 0x5a3a20, root, 0.7, 1.2, 0);
      mesh(new THREE.BoxGeometry(1.6, 0.14, 0.14), 0x5a3a20, root, 0, 2.4, 0);
      anim = mesh(new THREE.CylinderGeometry(0.18, 0.38, 0.55, 12, 1, true), 0xb8903a, root, 0, 2.05, 0, { metalness: 0.9, roughness: 0.35, side: THREE.DoubleSide });
      break;
    case 'campfire':
      for (let i = 0; i < 8; i++) {
        const a = (i / 8) * Math.PI * 2;
        mesh(new THREE.DodecahedronGeometry(0.16, 0), 0x6a645c, root, Math.cos(a) * 0.55, 0.08, Math.sin(a) * 0.55);
      }
      break;
    case 'barrow_door':
      mesh(new THREE.BoxGeometry(3.4, 3.0, 1.2), 0x6a6a62, root, 0, 1.5, 0.3);
      mesh(new THREE.BoxGeometry(1.6, 2.2, 0.2), 0x1a1a18, root, 0, 1.1, -0.3);
      anim = mesh(new THREE.BoxGeometry(1.5, 2.1, 0.15), 0x5a6a60, root, 0, 1.05, -0.38, { metalness: 0.6 });
      mesh(new THREE.ConeGeometry(2.6, 1.2, 4).rotateY(Math.PI / 4), 0x4a6a3a, root, 0, 3.5, 0.3);
      break;
    case 'stairs':
      for (let i = 0; i < 4; i++) mesh(new THREE.BoxGeometry(1.4, 0.2, 0.5), 0x6a645c, root, 0, 0.1 + i * 0.22, -i * 0.45);
      break;
    case 'stairs_up':
      // A steep wooden flight up to the next level (3 m), rising along +z.
      for (let i = 0; i < 10; i++) mesh(new THREE.BoxGeometry(0.9, 0.08, 0.3), 0x7a5a36, root, 0, 0.3 + i * 0.3, i * 0.25);
      for (const x of [-0.48, 0.48]) mesh(new THREE.BoxGeometry(0.08, 0.12, 3.2), 0x5a3b22, root, x, 1.6, 1.1, {}).rotation.x = -Math.atan2(3, 2.5);
      break;
    case 'high_window': {
      // An upper window standing open (DESIGN.md §1). The house leaves the opening
      // empty here (props.ts); this draws the shutters swung out against the wall and
      // a rope tied off at the sill. Sill height matches the upper window row.
      const sill = 3.52;
      for (const sx of [-1, 1]) mesh(new THREE.BoxGeometry(0.04, 0.9, 0.44), 0x6a4a2a, root, sx * 0.47, sill + 0.45, -0.18);
      mesh(new THREE.CylinderGeometry(0.02, 0.02, 1.2, 4), 0xb8a070, root, 0.3, sill - 0.6, -0.36);
      break;
    }
    case 'trapdoor':
      // A plank hatch flush with the floor, with an iron ring to lift it by.
      mesh(new THREE.BoxGeometry(1.1, 0.05, 1.1), 0x6a4a2a, root, 0, 0.03, 0);
      for (const x of [-0.36, 0, 0.36]) mesh(new THREE.BoxGeometry(0.02, 0.055, 1.08), 0x3a2616, root, x + 0.18, 0.031, 0);
      for (const z of [-0.4, 0.4]) mesh(new THREE.BoxGeometry(1.0, 0.06, 0.08), 0x2a2420, root, 0, 0.035, z, { metalness: 0.6 });
      mesh(new THREE.TorusGeometry(0.08, 0.015, 6, 12).rotateX(Math.PI / 2), 0x3a3632, root, 0, 0.07, 0.2, { metalness: 0.7 });
      break;
    case 'rock_crack': {
      // A jagged split in the rock with a pale crystal glow deep inside.
      for (let i = 0; i < 5; i++) mesh(new THREE.DodecahedronGeometry(0.35 + (i % 2) * 0.15, 0), 0x4a4640, root, (i - 2) * 0.35, 0.25 + (i % 3) * 0.2, -0.2 + (i % 2) * 0.15);
      mesh(new THREE.BoxGeometry(0.12, 1.0, 0.1), 0x000000, root, 0, 0.6, 0.15, { emissive: 0x5affc8, emissiveIntensity: 1.6 }).rotation.z = 0.25;
      break;
    }
    case 'sack':
      for (const [x, z, r] of [[-0.3, 0, 0.32], [0.25, 0.1, 0.3], [0, -0.35, 0.27]] as const) mesh(new THREE.SphereGeometry(r, 8, 6), 0xc8b088, root, x, r * 0.8, z).scale.y = 1.25;
      break;
    case 'stairs_down':
      // The top of the flight: an opening in the floor with a dark drop.
      mesh(new THREE.BoxGeometry(0.9, 0.02, 0.9), 0x1a1410, root, 0, 0.01, 0);
      break;
    case 'pier': {
      // Planks out over the edge on two posts; the far end hangs over the void.
      mesh(new THREE.BoxGeometry(2.4, 0.18, 16), 0x7a5a36, root, 0, 0.35, 4);
      for (const z of [-3, 1.5, 6, 10.5]) for (const x of [-1.15, 1.15]) mesh(new THREE.CylinderGeometry(0.09, 0.09, 1.3, 6), 0x5a3a20, root, x, 0.9, z);
      mesh(new THREE.BoxGeometry(0.08, 0.08, 15), 0x5a3a20, root, -1.15, 1.5, 4);
      mesh(new THREE.BoxGeometry(0.08, 0.08, 15), 0x5a3a20, root, 1.15, 1.5, 4);
      mesh(new THREE.BoxGeometry(0.35, 6, 0.35), 0x5a3a20, root, -1.3, -2.6, 0.2);
      mesh(new THREE.BoxGeometry(0.35, 6, 0.35), 0x5a3a20, root, 1.3, -2.6, 0.2);
      break;
    }
    case 'skyship': {
      // Moored alongside the pier, hanging over the void.
      const ship = makeSkyship();
      ship.group.position.set(3.6, -0.4, 5.5);
      ship.group.userData.ship = ship;
      root.add(ship.group);
      anim = ship.group;
      break;
    }
    case 'lantern_tower': {
      // The wizards' lighthouse-observatory: a tapering stone tower, a lens cage on top.
      mesh(new THREE.CylinderGeometry(2.4, 3.0, 1.2, 10), 0x8a8478, root, 0, 0.6, 0);
      mesh(new THREE.CylinderGeometry(1.8, 2.4, 12, 10), 0xc8c0b0, root, 0, 7.2, 0);
      for (const y of [4, 8.5]) mesh(new THREE.CylinderGeometry(2.25 - y * 0.035, 2.3 - y * 0.035, 0.3, 10), 0x8a8478, root, 0, y, 0);
      mesh(new THREE.BoxGeometry(0.7, 1.4, 0.15), 0x3a2a1a, root, 0, 1.9, 2.55);
      mesh(new THREE.CylinderGeometry(2.2, 2.0, 0.4, 10), 0x6a6458, root, 0, 13.4, 0);
      for (let k = 0; k < 6; k++) {
        const a = (k / 6) * Math.PI * 2;
        mesh(new THREE.BoxGeometry(0.12, 1.8, 0.12), 0x4a4038, root, Math.cos(a) * 1.5, 14.5, Math.sin(a) * 1.5);
      }
      mesh(new THREE.SphereGeometry(0.9, 12, 8), 0xa0c8ff, root, 0, 14.5, 0, { emissive: new THREE.Color(0x7aa8ff), emissiveIntensity: 1.2, roughness: 0.05 });
      mesh(new THREE.ConeGeometry(2.3, 1.6, 10), 0x4a5a7a, root, 0, 16.2, 0);
      break;
    }
    case 'urn':
      mesh(new THREE.CylinderGeometry(0.22, 0.3, 0.2, 10), 0x6a5a4a, root, 0, 0.1, 0);
      mesh(new THREE.SphereGeometry(0.32, 12, 8).scale(1, 1.25, 1), 0x8a6a4a, root, 0, 0.55, 0);
      mesh(new THREE.CylinderGeometry(0.16, 0.2, 0.18, 10), 0x7a5a3a, root, 0, 0.98, 0);
      break;
    case 'crystal_small':
    case 'crystal_large': {
      // A shard's heart-stone: a cluster of hexagonal spars. Drained: a faint violet pulse.
      const big = def === 'crystal_large';
      const k = big ? 2.6 : 0.8;
      if (big) {
        mesh(new THREE.CylinderGeometry(3.4, 3.8, 0.9, 12), 0xb8b0a0, root, 0, 0.45, 0);
        mesh(new THREE.CylinderGeometry(2.6, 3.0, 0.6, 12), 0x9a9284, root, 0, 1.2, 0);
      } else mesh(new THREE.DodecahedronGeometry(0.9, 0), 0x5a544c, root, 0, 0.2, 0);
      const heart = new THREE.Group();
      heart.position.y = big ? 1.5 : 0.4;
      const glow = { color: 0x4a4658, emissive: new THREE.Color(0x5a3a8a), emissiveIntensity: 0.4, roughness: 0.12, metalness: 0.2, transparent: true, opacity: 0.9 };
      mesh(new THREE.CylinderGeometry(0.45 * k, 0.55 * k, 3.2 * k, 6).translate(0, 1.6 * k, 0), 0x3a3048, heart, 0, 0, 0, glow);
      mesh(new THREE.ConeGeometry(0.45 * k, 0.9 * k, 6).translate(0, 3.65 * k, 0), 0x3a3048, heart, 0, 0, 0, glow);
      for (const [x, z, h, tilt] of [[0.55, 0.2, 1.6, 0.35], [-0.5, 0.3, 1.2, -0.4], [0.1, -0.6, 1.9, 0.25]] as const) {
        const spar = mesh(new THREE.CylinderGeometry(0.2 * k, 0.26 * k, h * k, 6).translate(0, (h * k) / 2, 0), 0x3a3048, heart, x * k, 0, z * k, glow);
        spar.rotation.set(z * tilt, 0, -x * tilt);
      }
      root.add(heart);
      anim = heart;
      break;
    }
    case 'lever': {
      mesh(new THREE.BoxGeometry(0.4, 0.3, 0.3), 0x3a3c40, root, 0, 0.15, 0, { metalness: 0.8 });
      const h = new THREE.Group();
      h.position.y = 0.3;
      mesh(new THREE.CylinderGeometry(0.03, 0.03, 0.7, 5), 0x6a4a2a, h, 0, 0.35, 0);
      mesh(new THREE.SphereGeometry(0.07, 6, 4), 0xa83a2a, h, 0, 0.72, 0);
      root.add(h);
      anim = h;
      break;
    }
    case 'ice_wall':
      // A conjured wall cell (ROADMAP 4): a block of clear blue ice.
      mesh(new THREE.BoxGeometry(1, 2.1, 0.8), 0x9ad8ff, root, 0, 1.05, 0, { roughness: 0.15, metalness: 0.1, transparent: true, opacity: 0.75 });
      break;
    // Stand-ins for the authored mine and camp props (ROADMAP 8), when no GLB is loaded.
    case 'mine_cart':
      mesh(new THREE.BoxGeometry(0.7, 0.45, 1.1), 0x5c4c40, root, 0, 0.55, 0);
      mesh(new THREE.BoxGeometry(0.55, 0.12, 0.9), 0x333034, root, 0, 0.82, 0);
      break;
    case 'rails':
      mesh(new THREE.BoxGeometry(0.06, 0.06, 4), 0x4a4c50, root, 0.38, 0.06, 0, { metalness: 0.7 });
      mesh(new THREE.BoxGeometry(0.06, 0.06, 4), 0x4a4c50, root, -0.38, 0.06, 0, { metalness: 0.7 });
      break;
    case 'ore':
      mesh(new THREE.DodecahedronGeometry(0.3), 0x3a3434, root, 0, 0.2, 0);
      break;
    case 'tent':
      mesh(new THREE.ConeGeometry(1.5, 1.7, 4).rotateY(Math.PI / 4), 0xb8a888, root, 0, 0.85, 0);
      break;
    // Side-quest props (ROADMAP 3).
    case 'rubble_heap':
      for (let i = 0; i < 7; i++) {
        const a = i * 2.4;
        mesh(new THREE.DodecahedronGeometry(0.28 + (i % 3) * 0.1), i % 2 ? 0x8a8278 : 0x6e665c, root, Math.cos(a) * 0.45 * (i % 3), 0.2 + (i % 2) * 0.15, Math.sin(a) * 0.45 * (i % 3));
      }
      mesh(new THREE.BoxGeometry(1.6, 0.12, 0.14).rotateY(0.6).rotateZ(0.25), 0x5a4026, root, 0, 0.45, 0);
      break;
    case 'lamp_post':
      mesh(new THREE.CylinderGeometry(0.05, 0.07, 2.4, 6), 0x2e2e32, root, 0, 1.2, 0, { metalness: 0.7 });
      mesh(new THREE.BoxGeometry(0.26, 0.32, 0.26), 0xf0d890, root, 0, 2.5, 0, { emissive: new THREE.Color(0xffd070), emissiveIntensity: 0.6 });
      mesh(new THREE.ConeGeometry(0.22, 0.16, 4).rotateY(Math.PI / 4), 0x2e2e32, root, 0, 2.74, 0, { metalness: 0.7 });
      break;
    case 'fishing_spot':
      mesh(new THREE.BoxGeometry(1.2, 0.08, 0.7), 0x7a5a36, root, 0, 0.15, 0);
      mesh(new THREE.CylinderGeometry(0.05, 0.05, 0.5, 5), 0x5a4026, root, 0.5, 0.1, 0.3);
      mesh(new THREE.CylinderGeometry(0.05, 0.05, 0.5, 5), 0x5a4026, root, -0.5, 0.1, 0.3);
      break;
    default:
      mesh(new THREE.BoxGeometry(0.6, 0.6, 0.6), kind === 'station' ? 0x7a6a5a : 0x8a7a6a, root, 0, 0.3, 0);
  }
  mergeStatic(root, anim);
  if (anim && !(anim as THREE.Mesh).isMesh && def !== 'skyship' && !def.startsWith('crystal')) mergeStatic(anim);
  return { root, anim };
}

function itemMesh(def: string): THREE.Group {
  const authored = authoredProp(def);
  if (authored) return authored;
  const d = db.items.get(def);
  const g = new THREE.Group();
  const color = d?.look.color ?? 0xcccccc;
  const shape = d?.look.shape ?? 'box';
  if (d && (d.kind === 'weapon' || d.look.shape === 'axe')) {
    const w = weaponMesh(d);
    w.rotation.set(0, 0, Math.PI / 2);
    w.position.y = 0.05;
    g.add(w);
    return g;
  }
  const geo =
    shape === 'coins' ? new THREE.CylinderGeometry(0.12, 0.12, 0.06, 10)
    : shape === 'potion' || shape === 'flask' ? new THREE.SphereGeometry(0.1, 8, 6)
    : shape === 'flower' ? new THREE.IcosahedronGeometry(0.12, 0)
    : shape === 'book' || shape === 'ledger' ? new THREE.BoxGeometry(0.28, 0.06, 0.2)
    : shape === 'key' ? new THREE.TorusGeometry(0.06, 0.02, 4, 8)
    : shape === 'ore' ? new THREE.DodecahedronGeometry(0.14, 0)
    : shape === 'sheaf' ? new THREE.CylinderGeometry(0.06, 0.1, 0.45, 6)
    : shape === 'log' ? new THREE.CylinderGeometry(0.16, 0.18, 1.1, 8).rotateZ(Math.PI / 2)
    : new THREE.BoxGeometry(0.25, 0.18, 0.25);
  const emissive = shape === 'flower' ? new THREE.Color(color) : new THREE.Color(0);
  mesh(geo, color, g, 0, 0.1, 0, { emissive, emissiveIntensity: shape === 'flower' ? 1.4 : 0, metalness: shape === 'coins' || shape === 'key' ? 0.8 : 0 });
  return g;
}

/**
 * Scene objects for replicated entities: rigs for actors, meshes for items and
 * usables, plus selection rings, health bars, see-through silhouettes and pick proxies.
 */
export class EntityViews {
  readonly group = new THREE.Group();
  readonly views = new Map<number, View>();
  readonly proxies: THREE.Object3D[] = [];
  selected = new Set<number>();
  hovered: number | null = null;
  /** Views the fog of war keeps out of sight (DESIGN.md §15.1): not drawn, not picked. */
  hide: ((e: ClientEntity) => boolean) | null = null;
  private readonly tmp = new THREE.Vector3();

  constructor(private readonly cw: ClientWorld, private world: StaticWorld) {
    this.group.name = 'entities';
  }

  setWorld(world: StaticWorld): void {
    this.world = world;
  }

  /** Only entities in the current region and in the world (not in containers) get a view. */
  sync(): void {
    for (const e of this.cw.entities.values()) {
      const visible = e.s.region === this.world.region && e.s.x !== undefined;
      const v = this.views.get(e.id);
      if (visible && !v) this.add(e);
      else if (!visible && v) this.remove(e.id);
    }
    for (const id of [...this.views.keys()]) if (!this.cw.entities.has(id)) this.remove(id);
  }

  private add(e: ClientEntity): void {
    const obj = new THREE.Group();
    obj.name = `ent:${e.id}`;
    let proxy: THREE.Object3D;
    const view: View = { id: e.id, e, obj, proxy: obj, pose: { x: 0, z: 0, yaw: 0 }, openT: e.s.open ? 1 : 0 };
    if (e.s.t === 'actor') {
      const rig = buildRig(e.s.model ?? 'human', e.s.color ?? 0x888888);
      const size = db.creatures.get(e.s.def ?? '')?.size ?? 1;
      if (size !== 1) {
        rig.root.scale.setScalar(size);
        rig.height *= size;
      }
      obj.add(rig.root);
      pruneBones(rig.root);
      view.rig = rig;
      if (e.s.owner && rig.body) {
        const sil = new THREE.SkinnedMesh(rig.body.geometry, SILHOUETTE_MAT);
        sil.bind(rig.body.skeleton, rig.body.bindMatrix);
        sil.name = 'silhouette';
        sil.renderOrder = 6;
        sil.frustumCulled = false;
        rig.body.parent!.add(sil);
      }
      proxy = new THREE.Mesh(new THREE.CylinderGeometry(0.45, 0.45, rig.height, 8), PROXY_MAT);
      proxy.position.y = rig.height / 2;
      const ring = new THREE.Mesh(RING_GEO, SEL_MAT);
      ring.position.y = 0.05;
      ring.visible = false;
      ring.renderOrder = 2;
      obj.add(ring);
      view.ring = ring;
      const hover = new THREE.Mesh(RING_GEO, HOVER_MAT);
      hover.position.y = 0.04;
      hover.scale.setScalar(1.1);
      hover.visible = false;
      obj.add(hover);
      view.hover = hover;
      const status = new THREE.Mesh(STATUS_GEO, statusMat(0xffffff));
      status.position.y = 0.03;
      status.visible = false;
      status.renderOrder = 1;
      obj.add(status);
      view.status = status;
      const bar = new THREE.Group();
      const bg = new THREE.Mesh(new THREE.PlaneGeometry(0.9, 0.09), BAR_BG);
      const fill = new THREE.Mesh(new THREE.PlaneGeometry(0.86, 0.06), e.s.owner ? BAR_ALLY : BAR_FG);
      fill.position.z = 0.001;
      bg.renderOrder = 10;
      fill.renderOrder = 11;
      bar.add(bg, fill);
      bar.position.y = rig.height + 0.35;
      bar.visible = false;
      obj.add(bar);
      view.bar = bar;
      view.barFill = fill;
      if (e.s.owner) {
        // Silhouette: drawn only where the character is hidden behind something.
        const ghost = new THREE.Group();
        const gm = new THREE.MeshBasicNodeMaterial({ color: e.s.color ?? 0x5dff8a, transparent: true, opacity: 0.45, depthWrite: false, depthFunc: THREE.GreaterDepth });
        // Test depth 0.7 m nearer than the surface, so the character's own limbs (an arm
        // behind the torso) never count as occluders, only walls, roofs and trees do.
        gm.depthNode = viewZToPerspectiveDepth(positionView.z.add(0.7), cameraNear, cameraFar);
        for (const m of rig.meshes) {
          let gmesh: THREE.Mesh;
          if ((m as THREE.SkinnedMesh).isSkinnedMesh) {
            const sk = m as THREE.SkinnedMesh;
            const gs = new THREE.SkinnedMesh(sk.geometry, gm);
            sk.parent!.add(gs);
            gs.bind(sk.skeleton, sk.bindMatrix);
            gmesh = gs;
          } else {
            gmesh = new THREE.Mesh(m.geometry, gm);
            m.add(gmesh);
          }
          gmesh.renderOrder = 5;
        }
        view.ghost = ghost;
      }
    } else if (e.s.t === 'usable') {
      const { root, anim } = usableMesh(e.s.def ?? '', e.s.usable ?? '');
      obj.add(root);
      view.anim = anim;
      proxy = root;
    } else {
      const mesh = itemMesh(e.s.def ?? '');
      // Small things on the ground (an apple, a coin purse) cast no shadow worth a draw.
      mesh.traverse((m) => {
        const g = (m as THREE.Mesh).geometry;
        if (!g) return;
        g.boundingSphere ?? g.computeBoundingSphere();
        if (g.boundingSphere!.radius < 0.3) m.castShadow = false;
      });
      obj.add(mesh);
      proxy = new THREE.Mesh(new THREE.SphereGeometry(0.4, 6, 4), PROXY_MAT);
      proxy.position.y = 0.2;
    }
    if (proxy !== obj && !proxy.parent) obj.add(proxy);
    proxy.userData.entity = e.id;
    proxy.traverse((o) => (o.userData.entity = e.id));
    view.proxy = proxy;
    this.proxies.push(proxy);
    this.views.set(e.id, view);
    this.group.add(obj);
    this.place(view, true);
  }

  private remove(id: number): void {
    const v = this.views.get(id);
    if (!v) return;
    this.group.remove(v.obj);
    v.rig?.mixer.stopAllAction();
    const i = this.proxies.indexOf(v.proxy);
    if (i >= 0) this.proxies.splice(i, 1);
    this.views.delete(id);
  }

  /** Floor height under an entity: the ground, or its level's floor (DESIGN.md §8.6). */
  private floorY(v: View, x: number, z: number): number {
    const lv = v.e.s.lv;
    return lv ? (this.world.levels.find((l) => l.id === lv)?.y ?? this.world.terrain.heightAt(x, z)) : this.world.terrain.heightAt(x, z);
  }

  /** Levels hidden this frame (the party is below them inside their building). */
  hiddenLevels: ReadonlySet<number> = new Set();

  private place(v: View, snap = false): void {
    const p = snap ? { x: v.e.s.x ?? 0, z: v.e.s.z ?? 0, yaw: v.e.s.yaw ?? 0 } : v.pose;
    // A crate on a stack sits on the ones beneath it (0.8 m each).
    v.obj.position.set(p.x, this.floorY(v, p.x, p.z) + (v.e.s.stack ?? 0) * 0.8, p.z);
    v.obj.rotation.y = p.yaw;
  }

  /** Rebuild visible equipment when the equip map changes. */
  private refreshEquipment(v: View): void {
    const eq = v.e.s.equip ?? {};
    const key = JSON.stringify(eq);
    if (key === v.equipKey || !v.rig || v.rig.kind !== 'biped') return;
    v.equipKey = key;
    const j = v.rig.joints;
    // Gear hangs on a model's sockets where it has them (ROADMAP 8), else on the joints.
    const at = (slot: string): THREE.Object3D => j[`socket_${slot}`] ?? j[slot]!;
    for (const slot of ['handR', 'handL', 'head', 'spine', 'hips']) {
      const holder = at(slot);
      for (const c of [...holder.children]) if (c.userData.equip) holder.remove(c);
    }
    // Skinned armour pieces hang beside the body on the rig (DESIGN.md §10.5).
    const skinHost = v.rig.body?.parent;
    for (const c of [...(skinHost?.children ?? [])]) {
      if (!c.userData.equip) continue;
      skinHost!.remove(c);
      const m = c as THREE.SkinnedMesh;
      m.geometry.dispose();
      (m.material as THREE.Material).dispose();
    }
    const add = (parent: THREE.Object3D, o: THREE.Object3D): void => {
      o.userData.equip = true;
      // A held weapon's or shield's shadow is a sliver inside its bearer's; skipping it
      // saves a draw per shadow pass for every armed character (DESIGN.md §20).
      if (parent === at('handR') || parent === at('handL')) o.traverse((m) => (m.castShadow = false));
      parent.add(o);
    };
    const main = eq.mainhand ? db.items.get(eq.mainhand) : undefined;
    if (main) add(at('handR'), weaponMesh(main));
    const off = eq.offhand ? db.items.get(eq.offhand) : undefined;
    if (off) add(at('handL'), shieldMesh(off));
    const body = eq.body ? db.items.get(eq.body) : undefined;
    tintTorso(v.rig, body?.look.color);
    for (const def of [body, eq.head ? db.items.get(eq.head) : undefined, eq.feet ? db.items.get(eq.feet) : undefined]) {
      const m = def ? armourMesh(v.rig, def) : null;
      if (m) m.userData.equip = true;
    }
    pruneBones(v.rig.root);
  }

  /**
   * Per frame. Entities farther than `radius` from the camera focus are hidden and
   * skip animation (draw distance): they would be a few pixels, yet each costs bone
   * updates, culling and draws in every pass. Party members are always drawn.
   */
  private frame = 0;
  private readonly heightAt = (x: number, z: number): number => this.world.terrain.heightAt(x, z);

  update(dt: number, tick: number, camera: THREE.Camera, focus?: THREE.Vector3, radius = Infinity, animLod = ANIM_LOD): void {
    this.frame++;
    for (const v of this.views.values()) {
      const s = v.e.s;
      if ((s.lv && this.hiddenLevels.has(s.lv)) || this.hide?.(v.e)) {
        v.obj.visible = false;
        continue;
      }
      if (s.owner) v.obj.visible = true;
      if (focus && !s.owner) {
        const far = Math.hypot((s.x ?? 0) - focus.x, (s.z ?? 0) - focus.z) > radius;
        v.obj.visible = !far;
        if (far) continue;
      }
      if (s.t === 'actor' && v.rig) {
        this.cw.pose(v.e, tick, v.pose);
        // No root motion (DESIGN.md §13.3): the walk plays at the pace the body really moves.
        const g = (v.gait ??= { x: v.pose.x, z: v.pose.z, v: 0 });
        if (dt > 0) {
          const inst = Math.min(12, Math.hypot(v.pose.x - g.x, v.pose.z - g.z) / dt);
          g.v += (inst - g.v) * Math.min(1, dt * 8);
        }
        g.x = v.pose.x;
        g.z = v.pose.z;
        this.place(v);
        this.refreshEquipment(v);
        const rig = v.rig;
        if (s.dead) setBase(rig, 'die');
        else if (s.moving) {
          // Past a brisk walk the run clip takes over (ROADMAP 8), paced the same way.
          const sp = v.gait?.v ?? 0;
          if (sp > RUN_FROM && rig.actions.run) setBase(rig, 'run', Math.min(1.8, Math.max(0.6, sp / RUN_STRIDE_SPEED)));
          else setBase(rig, 'walk', walkRate(rig.kind, sp));
        }
        else if (s.activity === 'sleep') setBase(rig, 'sleep');
        else if (s.activity === 'work') setBase(rig, 'work');
        else if (s.activity === 'pray') setBase(rig, 'pray');
        else setBase(rig, 'idle');
        if (v.actionSeq === undefined) v.actionSeq = s.actionSeq;
        else if (s.actionSeq !== v.actionSeq) {
          v.actionSeq = s.actionSeq;
          if (!s.dead) playOnce(rig, s.action === 'cast' ? 'cast' : s.action === 'hit' ? 'hit' : 'attack');
        }
        // Reduced-rate animation far from the camera focus; time is banked, not lost.
        v.animDt = (v.animDt ?? 0) + dt;
        const d = focus ? Math.hypot((s.x ?? 0) - focus.x, (s.z ?? 0) - focus.z) : 0;
        const every = animLod.find(([r]) => d > r)?.[1] ?? 1;
        undoFootIk(rig);
        if ((this.frame + v.id) % every === 0) {
          rig.mixer.update(v.animDt);
          v.animDt = 0;
        }
        // Feet on the ground on slopes, for characters near the camera standing or walking.
        if (d < IK_RANGE && !s.dead && s.activity !== 'sleep') applyFootIk(rig, s.lv ? () => v.obj.position.y : this.heightAt, v.obj.position.y);
        // Sleeping actors lie on their bed; dead ones keep the die pose.
        v.ring!.visible = this.selected.has(v.id);
        v.ring!.material = s.hostile ? HOSTILE_MAT : SEL_MAT;
        if (s.hostile && !s.dead && this.hovered === v.id) v.ring!.visible = true;
        v.hover!.visible = this.hovered === v.id && !v.ring!.visible;
        const sv = s.dead ? null : statusVisual(s.effects ?? []);
        v.status!.visible = sv !== null;
        if (sv !== null) {
          v.status!.material = statusMat(STATUS_COLORS[sv]!);
          v.status!.scale.setScalar(1 + 0.08 * Math.sin(this.frame * 0.15));
        }
        const showBar = !s.dead && s.maxHp !== undefined && (s.owner !== null && s.owner !== undefined ? (s.hp ?? 0) < (s.maxHp ?? 1) : s.hostile && (s.hp ?? 0) < (s.maxHp ?? 1)) || (this.hovered === v.id && !s.dead);
        v.bar!.visible = !!showBar;
        if (showBar) {
          const f = Math.max(0, Math.min(1, (s.hp ?? 0) / (s.maxHp || 1)));
          v.barFill!.scale.x = Math.max(0.001, f);
          v.barFill!.position.x = -0.43 * (1 - f);
          v.bar!.quaternion.copy(camera.quaternion).premultiply(this.tmpQ.copy(v.obj.quaternion).invert());
        }
      } else if (s.t === 'usable') {
        this.place(v, true);
        const target = s.open ? 1 : 0;
        v.openT += (target - v.openT) * Math.min(1, dt * 6);
        if (v.anim) {
          if (s.def === 'door') v.anim.rotation.y = -v.openT * 1.6;
          else if (s.def === 'chest') v.anim.rotation.x = -v.openT * 1.2;
          else if (s.def === 'gate') v.anim.position.y = v.openT * 2.7;
          else if (s.def === 'lever') v.anim.rotation.x = v.openT * 1.2 - 0.6;
          else if (s.def === 'barrow_door') v.anim.position.x = v.openT * 1.4;
          else if (s.def === 'millstone') v.anim.rotation.y += dt * 0.6;
          else if (s.def === 'bell') v.anim.rotation.z = Math.sin(performance.now() / 300) * 0.05;
          else if (s.def === 'crystal_small' || s.def === 'crystal_large') {
            // The drained glow gutters, never steady.
            // Restored (the finale): a steady clear glow instead of a guttering violet.
            const t = performance.now() / 1000;
            const k = crystals.restored ? 1.6 + 0.1 * Math.sin(t * 0.8) : 0.22 + 0.14 * Math.sin(t * 1.3) + 0.08 * Math.sin(t * 7.1 + 2);
            v.anim.traverse((o) => {
              const m = (o as THREE.Mesh).material as THREE.MeshStandardMaterial | undefined;
              if (m?.emissive) {
                m.emissiveIntensity = k;
                if (crystals.restored) m.emissive.setHex(0x9ad8ff);
              }
            });
          } else if (s.def === 'skyship') {
            const t = performance.now() / 1000;
            v.anim.position.y = -0.4 + Math.sin(t * 0.7) * 0.25;
            v.anim.rotation.z = Math.sin(t * 0.5) * 0.02;
            (v.anim.userData.ship as Skyship).update(dt, 0.08);
          }
        }
      } else {
        this.place(v, true);
        v.obj.rotation.y += dt * 0.6;
        v.obj.position.y += 0.05 + Math.sin(performance.now() / 500 + v.id) * 0.04;
      }
    }
  }

  private readonly tmpQ = new THREE.Quaternion();

  /** World-space anchor above an entity (for bubbles and floating numbers). */
  anchor(id: number, out: THREE.Vector3): THREE.Vector3 | null {
    const v = this.views.get(id);
    if (!v) return null;
    out.copy(v.obj.position);
    out.y += v.rig ? v.rig.height + 0.5 : 1;
    return out;
  }

  pick(raycaster: THREE.Raycaster): number | null {
    const hits = raycaster.intersectObjects(this.proxies, true);
    for (const h of hits) {
      const id = h.object.userData.entity as number | undefined;
      if (id !== undefined && this.views.get(id)?.obj.visible) return id;
    }
    return null;
  }

  /** Screen-space box selection of own party members. */
  inRect(camera: THREE.Camera, x0: number, y0: number, x1: number, y1: number, w: number, h: number, filter: (e: ClientEntity) => boolean): number[] {
    const out: number[] = [];
    for (const v of this.views.values()) {
      if (!filter(v.e)) continue;
      this.tmp.copy(v.obj.position);
      this.tmp.y += 0.9;
      this.tmp.project(camera);
      const sx = ((this.tmp.x + 1) / 2) * w;
      const sy = ((1 - this.tmp.y) / 2) * h;
      if (sx >= Math.min(x0, x1) && sx <= Math.max(x0, x1) && sy >= Math.min(y0, y1) && sy <= Math.max(y0, y1)) out.push(v.id);
    }
    return out;
  }
}
