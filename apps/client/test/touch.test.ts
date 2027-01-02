import { describe, expect, it } from 'vitest';
import { groundPerPixel, twoFingerStep, dropTargetOf, isTwoFingerTap, LONG_PRESS_MS, LONG_PRESS_SLOP, longPressDue } from '../src/input/touch';
import { qualityCeiling, startingQuality } from '../src/mobile';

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

describe('phone gestures (ROADMAP 7)', () => {
  it('turns a still finger into a long press after 450 ms, and a moving one never', () => {
    expect(longPressDue(1000, 1449, 0)).toBe(false);
    expect(longPressDue(1000, 1450, 0)).toBe(true);
    expect(longPressDue(1000, 1450, 9)).toBe(true);
    expect(longPressDue(1000, 3000, LONG_PRESS_SLOP)).toBe(false);
    expect(LONG_PRESS_MS).toBe(450);
  });

  it('tells a two-finger tap from a pinch or a pan', () => {
    expect(isTwoFingerTap(150, 4, 1.01)).toBe(true);
    expect(isTwoFingerTap(600, 4, 1)).toBe(false);
    expect(isTwoFingerTap(150, 40, 1)).toBe(false);
    expect(isTwoFingerTap(150, 4, 1.3)).toBe(false);
    expect(isTwoFingerTap(150, 4, 0.75)).toBe(false);
  });

  it('finds the drop target of a touch drag from the nearest marked ancestor', () => {
    const el = (drop: string | null, parent: Element | null = null) =>
      ({ closest: (sel: string) => (sel === '[data-drop]' ? (drop !== null ? { dataset: { drop } } : parent ? (parent as { closest(s: string): unknown }).closest(sel) : null) : null) }) as unknown as Element;
    expect(dropTargetOf(el('{"container":7}'))).toEqual({ container: 7 });
    expect(dropTargetOf(el(null, el('{"equip":"head","actor":3}')))).toEqual({ equip: 'head', actor: 3 });
    expect(dropTargetOf(el(null))).toBeNull();
    expect(dropTargetOf(el('not json'))).toBeNull();
    expect(dropTargetOf(null)).toBeNull();
  });

  it('starts a phone on the low preset and caps it at medium', () => {
    expect(startingQuality('WebGPU', true)).toBe('low');
    expect(startingQuality('WebGL2', true)).toBe('low');
    expect(startingQuality('WebGPU', false)).toBe('high');
    expect(startingQuality('WebGL2', false)).toBe('medium');
    expect(qualityCeiling(true)).toBe('medium');
    expect(qualityCeiling(false)).toBe('ultra');
  });
});
