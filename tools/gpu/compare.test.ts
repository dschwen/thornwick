import { describe, expect, it } from 'vitest';
import { compare, type BenchRow } from './compare';

const row = (o: Partial<BenchRow>): BenchRow => ({ mode: 'uncapped', scene: 'village', backend: 'webgpu', quality: 'low', fps: 100, median: 10, p95: 12, ...o });

describe('bench comparison (ROADMAP 9)', () => {
  it('flags a row more than 10 % slower, on median or p95', () => {
    const res = compare([row({})], [row({ median: 11.5, p95: 12.5 })]);
    expect(res.compared).toBe(1);
    expect(res.regressions.map((r) => r.metric)).toEqual(['median']);
    expect(res.regressions[0]!.ratio).toBeCloseTo(1.15);
  });
  it('ignores noise under the tolerance and faster runs', () => {
    expect(compare([row({})], [row({ median: 10.9, p95: 9 })]).regressions).toEqual([]);
  });
  it('compares capped rows on the median only (vsync steps)', () => {
    const res = compare([row({ mode: 'capped', median: 16.7, p95: 16.7 })], [row({ mode: 'capped', median: 16.7, p95: 33.3 })]);
    expect(res.regressions).toEqual([]);
  });
  it('matches rows by scene and lists rows with no baseline', () => {
    const res = compare([row({ scene: 'crypt' })], [row({ scene: 'crypt', median: 20 }), row({ scene: 'aumen-ruin' })]);
    expect(res.regressions.map((r) => r.key)).toEqual(['uncapped/crypt/webgpu/low']);
    expect(res.missing).toEqual(['uncapped/aumen-ruin/webgpu/low']);
  });
  it('treats rows without a scene as the village (older runs)', () => {
    const old = { ...row({}) } as BenchRow;
    delete old.scene;
    expect(compare([old], [row({ median: 10 })]).compared).toBe(1);
  });
});
