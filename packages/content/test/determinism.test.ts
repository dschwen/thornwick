import { describe, expect, it } from 'vitest';
import { buildRegion, ContentDB, detAtan2, detSinCos } from '@world/shared';
import { buildBundle } from '../src/build';

const bundle = buildBundle();
const db = new ContentDB(bundle);

describe('bit-exact static world (DESIGN.md §6.3)', () => {
  it('has trig made of exactly rounded operations, accurate enough for shapes', () => {
    for (let k = -400; k <= 400; k++) {
      const a = k * 0.0371;
      const [s, c] = detSinCos(a);
      expect(Math.abs(s - Math.sin(a))).toBeLessThan(5e-12);
      expect(Math.abs(c - Math.cos(a))).toBeLessThan(5e-12);
      for (const r of [0.3, 1, 7]) expect(Math.abs(detAtan2(Math.sin(a) * r, Math.cos(a) * r) - Math.atan2(Math.sin(a), Math.cos(a)))).toBeLessThan(1e-7);
    }
    expect(detAtan2(0, 0)).toBe(0);
    expect(detAtan2(0, -1)).toBeCloseTo(Math.PI, 12);
  });

  it('pins every region’s static-world hash (a change here changes every save and client)', () => {
    const hashes = Object.fromEntries(bundle.regions.map((r) => [r.id, buildRegion(db.regions.get(r.id)!, 1337, bundle.manifests).hash]));
    expect(hashes).toEqual(GOLDEN);
  });
});

// Seed 1337. Regenerate deliberately (and say why in the commit) when content or
// generation changes; the cross-engine e2e (crossengine.spec.ts) checks Firefox and
// WebKit build the same worlds as Node.
const GOLDEN: Record<string, string> = { aumen: '18bfca1d', crypt: '37f9a9da', far_lantern: 'ae510eb1', oljaer: '6e177d70', aumen_deeps: 'bb71e844', aumen_temple: '54bb8181', tavern_cellar: '1a290b45', vesk_tor: '5f0f4a1a', vesk_deep_cut: 'e6e731f5', vesk_vault: '253ffa6f' };
