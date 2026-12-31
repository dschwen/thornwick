import { describe, expect, it } from 'vitest';
import * as THREE from 'three/webgpu';
import { applyFootIk, buildRig, undoFootIk } from '../src/render/characters';

/** Foot placement on slopes (DESIGN.md §10.5). */
describe('foot IK', () => {
  const footHeights = (rig: ReturnType<typeof buildRig>): [number, number] => {
    rig.root.updateWorldMatrix(true, true);
    const a = new THREE.Vector3();
    const b = new THREE.Vector3();
    rig.joints.footL!.getWorldPosition(a);
    rig.joints.footR!.getWorldPosition(b);
    return [a.y, b.y];
  };

  it('puts both feet on a slope and undoes itself exactly', () => {
    const rig = buildRig('human', 0x8844aa);
    rig.mixer.update(0);
    const [l0, r0] = footHeights(rig);
    expect(l0).toBeCloseTo(r0, 3);
    // Ground rising towards +x (the left foot), 0.5 m per metre.
    const ground = (x: number): number => x * 0.5;
    applyFootIk(rig, ground, 0);
    const [l1, r1] = footHeights(rig);
    const lx = new THREE.Vector3();
    const rx = new THREE.Vector3();
    rig.joints.footL!.getWorldPosition(lx);
    rig.joints.footR!.getWorldPosition(rx);
    // Each foot sits as far above its own ground as it sat above flat ground.
    expect(l1 - ground(lx.x)).toBeCloseTo(l0, 1);
    expect(r1 - ground(rx.x)).toBeCloseTo(r0, 1);
    expect(l1 - r1).toBeGreaterThan(0.05);
    undoFootIk(rig);
    const [l2, r2] = footHeights(rig);
    expect(l2).toBeCloseTo(l0, 5);
    expect(r2).toBeCloseTo(r0, 5);
  });

  it('leaves flat ground alone', () => {
    const rig = buildRig('human', 0x8844aa);
    rig.mixer.update(0);
    const before = footHeights(rig);
    applyFootIk(rig, () => 0, 0);
    expect(footHeights(rig)).toEqual(before);
  });
});
