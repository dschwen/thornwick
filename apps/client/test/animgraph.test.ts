import { describe, expect, it } from 'vitest';
import * as THREE from 'three/webgpu';
import { buildRig, playOnce, setBase } from '../src/render/characters';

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
});
