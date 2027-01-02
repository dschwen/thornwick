import { describe, expect, it } from 'vitest';
import { mapFromWorld, mapToWorld, viewUpTurn } from '../src/ui/mapTurn';

describe('a map that turns (DESIGN.md §15.1)', () => {
  it('unturned, the map is the world scaled down', () => {
    expect(mapFromWorld(64, 192, 256, 0)).toEqual({ fx: 0.25, fy: 0.75 });
  });

  it('a click lands where the turned map shows it', () => {
    for (const angle of [0, Math.PI / 4, Math.PI / 2, -2.3, 7]) {
      for (const [x, z] of [[10, 20], [128, 128], [250, 3]] as const) {
        const { fx, fy } = mapFromWorld(x, z, 256, angle);
        const back = mapToWorld(fx, fy, 256, angle);
        expect(back.x).toBeCloseTo(x, 9);
        expect(back.z).toBeCloseTo(z, 9);
      }
    }
  });

  it('turned with the view, what the camera looks at is at the top', () => {
    for (const yaw of [0, Math.PI * 0.25, 1.9, -2.6]) {
      // A point ahead of the camera focus (the map centre) along the view direction.
      const ahead = mapFromWorld(128 - Math.sin(yaw) * 40, 128 - Math.cos(yaw) * 40, 256, viewUpTurn(yaw));
      expect(ahead.fx).toBeCloseTo(0.5, 9);
      expect(ahead.fy).toBeLessThan(0.5);
    }
  });
});
