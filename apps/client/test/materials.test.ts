import { describe, expect, it } from 'vitest';
import { partMaterial } from '../src/render/entities';

/** Shared material library (DESIGN.md §10.3): one material per look, so instances batch. */
describe('shared material library (DESIGN.md §10.3)', () => {
  it('hands out one material per look and distinct ones for different looks', () => {
    const a = partMaterial(0x6a4a2c, { metalness: 0.8 });
    expect(partMaterial(0x6a4a2c, { metalness: 0.8 })).toBe(a);
    expect(partMaterial(0x6a4a2c)).not.toBe(a);
    expect(partMaterial(0x6a4a2d, { metalness: 0.8 })).not.toBe(a);
    expect(a.metalness).toBe(0.8);
    expect(a.roughness).toBe(0.8);
  });
});
