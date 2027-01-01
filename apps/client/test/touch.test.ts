import { describe, expect, it } from 'vitest';
import { groundPerPixel, twoFingerStep } from '../src/input/touch';

describe('touch gestures', () => {
  it('spreading two fingers zooms in; pinching them zooms out', () => {
    const out = twoFingerStep({ x: 100, y: 100 }, { x: 200, y: 100 }, { x: 50, y: 100 }, { x: 250, y: 100 });
    expect(out.zoom).toBeCloseTo(0.5); // distance halves: closer
    expect(out.dx).toBe(0);
    expect(out.dy).toBe(0);
    expect(twoFingerStep({ x: 0, y: 0 }, { x: 200, y: 0 }, { x: 50, y: 0 }, { x: 150, y: 0 }).zoom).toBeCloseTo(2);
  });

  it('moving both fingers together is a pan by the midpoint, with no zoom', () => {
    const s = twoFingerStep({ x: 100, y: 100 }, { x: 200, y: 140 }, { x: 130, y: 80 }, { x: 230, y: 120 });
    expect(s.zoom).toBeCloseTo(1);
    expect(s.dx).toBe(30);
    expect(s.dy).toBe(-20);
  });

  it('fingers on top of each other give no zoom', () => {
    expect(twoFingerStep({ x: 0, y: 0 }, { x: 2, y: 0 }, { x: 0, y: 0 }, { x: 60, y: 0 }).zoom).toBe(1);
  });

  it('ground per pixel grows with zoom-out and is longer into the screen', () => {
    const near = groundPerPixel(10, 50, 800, 0.8);
    const far = groundPerPixel(40, 50, 800, 0.8);
    expect(far.across).toBeCloseTo(near.across * 4);
    expect(near.into).toBeGreaterThan(near.across);
    // 50° vertical fov at 10 m: the screen height spans 2·10·tan 25° ≈ 9.33 m.
    expect(near.across * 800).toBeCloseTo(9.326, 2);
  });
});
