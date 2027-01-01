import { describe, expect, it } from 'vitest';
import * as THREE from 'three/webgpu';
import type { ItemDef } from '@world/shared';
import { armourMesh, buildRig, playOnce, setBase } from '../src/render/characters';

/** Animation graph layers (DESIGN.md §10.5). */
describe('animation graph', () => {
  const pose = (rig: ReturnType<typeof buildRig>, joint: string): THREE.Quaternion => rig.joints[joint]!.quaternion.clone();
  const step = (rig: ReturnType<typeof buildRig>, t: number): void => {
    for (let i = 0; i < Math.round(t / 0.02); i++) rig.mixer.update(0.02);
  };

  it('keeps the walk in the legs while the arms attack, then hands the arms back', () => {
    const walker = buildRig('human', 0x8844aa);
    const attacker = buildRig('human', 0x8844aa);
    for (const r of [walker, attacker]) {
      setBase(r, 'walk');
      step(r, 0.6);
    }
    playOnce(attacker, 'attack');
    step(walker, 0.2);
    step(attacker, 0.2);
    // Legs: identical to plain walking (the lower layer is untouched).
    expect(pose(attacker, 'legL').angleTo(pose(walker, 'legL'))).toBeLessThan(1e-4);
    expect(pose(attacker, 'kneeR').angleTo(pose(walker, 'kneeR'))).toBeLessThan(1e-4);
    // Sword arm: the attack's raised pose alone, not an average with the walk swing.
    const raised = new THREE.Quaternion().setFromEuler(new THREE.Euler(-2.6, 0, -0.3));
    expect(pose(attacker, 'armR').angleTo(raised)).toBeLessThan(0.15);
    expect(attacker.shot).not.toBeNull();
    // After the attack ends, the arms swing with the walk again.
    step(walker, 0.8);
    step(attacker, 0.8);
    expect(attacker.shot).toBeNull();
    expect(pose(attacker, 'armR').angleTo(pose(walker, 'armR'))).toBeLessThan(1e-3);
  });

  it('adds the hit reaction on top of the current pose', () => {
    const a = buildRig('human', 0x8844aa);
    const b = buildRig('human', 0x8844aa);
    for (const r of [a, b]) {
      setBase(r, 'walk');
      step(r, 0.4);
    }
    playOnce(a, 'hit');
    step(a, 0.18);
    step(b, 0.18);
    // The legs keep walking exactly; the spine bends away from the walking pose.
    expect(pose(a, 'legL').angleTo(pose(b, 'legL'))).toBeLessThan(1e-4);
    expect(pose(a, 'spine').angleTo(pose(b, 'spine'))).toBeGreaterThan(0.15);
    step(a, 0.5);
    step(b, 0.5);
    expect(pose(a, 'spine').angleTo(pose(b, 'spine'))).toBeLessThan(1e-3);
  });

  it('skins armour to the same skeleton: sleeves stay on the arm, the robe swings with the legs', () => {
    const rig = buildRig('human', 0x8844aa);
    rig.mixer.update(0);
    // Away from the origin and turned, as a character in the world is when gear changes.
    const holder = new THREE.Group();
    holder.position.set(120, 7, -45);
    holder.rotation.y = 1.1;
    holder.add(rig.root);
    holder.updateMatrixWorld(true);
    const chain = armourMesh(rig, { id: 'chainmail', weight: 14, look: { shape: 'armor', color: 0x9aa0aa } } as ItemDef)!;
    const robe = armourMesh(rig, { id: 'robe', weight: 2, look: { shape: 'robe', color: 0x5a4a8a } } as ItemDef)!;
    expect(chain.skeleton).toBe(rig.body!.skeleton);
    expect(robe.skeleton).toBe(rig.body!.skeleton);
    const bones = rig.body!.skeleton.bones.map((b) => b.name);
    const world = (m: THREE.SkinnedMesh, i: number): THREE.Vector3 => {
      m.updateMatrixWorld(true);
      return m.getVertexPosition(i, new THREE.Vector3()).applyMatrix4(m.matrixWorld);
    };
    const find = (m: THREE.SkinnedMesh, pred: (bone: string, w: number, p: THREE.Vector3) => boolean): number => {
      const si = m.geometry.getAttribute('skinIndex');
      const sw = m.geometry.getAttribute('skinWeight');
      const p = new THREE.Vector3();
      for (let i = 0; i < si.count; i++) if (pred(bones[si.getX(i)]!, sw.getX(i), p.fromBufferAttribute(m.geometry.getAttribute('position'), i))) return i;
      return -1;
    };
    // At rest the armour sits on the body: a sleeve vertex lies near the right arm.
    const sleeve = find(chain, (b, w) => b === 'armR' && w === 1);
    const arm = rig.joints.armR!;
    const armAt = (): THREE.Vector3 => arm.getWorldPosition(new THREE.Vector3());
    const d0 = world(chain, sleeve).distanceTo(armAt());
    expect(d0).toBeLessThan(0.35);
    // Raise the arm: the sleeve vertex moves with it and keeps its distance to the joint.
    const before = world(chain, sleeve);
    arm.rotation.x = -2;
    holder.updateMatrixWorld(true);
    expect(world(chain, sleeve).distanceTo(before)).toBeGreaterThan(0.1);
    expect(world(chain, sleeve).distanceTo(armAt())).toBeCloseTo(d0, 4);
    arm.rotation.x = 0;
    // The robe's hem on the left follows the left thigh; its belt stays with the hips.
    const hem = find(robe, (b, w, p) => b === 'hips' && w < 0.5 && p.x > 0.15);
    const belt = find(robe, (b, w) => b === 'hips' && w === 1);
    expect(hem).toBeGreaterThanOrEqual(0);
    const hem0 = world(robe, hem);
    const belt0 = world(robe, belt);
    rig.joints.legL!.rotation.x = -0.7;
    holder.updateMatrixWorld(true);
    expect(world(robe, hem).distanceTo(hem0)).toBeGreaterThan(0.12);
    expect(world(robe, belt).distanceTo(belt0)).toBeLessThan(1e-6);
  });
});

/** No root motion (DESIGN.md §13.3): the walk's rate follows the ground speed. */
describe('walk rate', () => {
  it('scales the walk cycle with speed, keeping the party pace as authored', async () => {
    const { walkRate } = await import('../src/render/entities');
    expect(walkRate('biped', 4.2)).toBeCloseTo(1.1, 1);
    expect(walkRate('biped', 2.1) / walkRate('biped', 4.2)).toBeCloseTo(0.5, 2);
    expect(walkRate('wolf', 5)).toBeCloseTo(1.39, 1);
    expect(walkRate('biped', 0)).toBeGreaterThan(0.3);
    expect(walkRate('biped', 50)).toBeLessThanOrEqual(2.2);
    // All the clips the design names are there for every biped.
    const { buildRig } = await import('../src/render/characters');
    const rig = buildRig('human', 0x8844aa);
    for (const c of ['idle', 'walk', 'attack', 'cast', 'hit', 'die', 'sleep', 'work', 'pray']) expect(rig.actions[c], c).toBeTruthy();
  });
});
