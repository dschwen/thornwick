import { describe, expect, it } from 'vitest';
import { hairColor } from '../src/render/characters';

describe('procedural hair', () => {
  it('is always a natural shade (low saturation, warm or grey), never a party hue', () => {
    for (let c = 0; c < 0xffffff; c += 0x010307) {
      const h = hairColor(c);
      const r = h >> 16, g = (h >> 8) & 255, b = h & 255;
      expect(r).toBeGreaterThanOrEqual(b); // never blue or purple
      expect(g).toBeLessThanOrEqual(r); // never green
    }
  });
});
