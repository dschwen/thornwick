import { describe, expect, it } from 'vitest';
import { GradeParams } from '@world/shared';
import { createContent } from '@world/content';
import { LUT_SIZE, bakeLut, gradeColor } from '../src/render/lut';

/** Colour grading LUTs (DESIGN.md §10.1). */
describe('grading LUTs', () => {
  const identity = GradeParams.parse({});
  it('an identity grade bakes an identity LUT', () => {
    const t = bakeLut(identity);
    const d = t.image.data as Uint8Array;
    expect(d.length).toBe(LUT_SIZE ** 3 * 4);
    const at = (r: number, g: number, b: number): number[] => {
      const o = ((b * LUT_SIZE + g) * LUT_SIZE + r) * 4;
      return [d[o]!, d[o + 1]!, d[o + 2]!];
    };
    expect(at(0, 0, 0)).toEqual([0, 0, 0]);
    expect(at(LUT_SIZE - 1, 0, 0)).toEqual([255, 0, 0]);
    expect(at(0, LUT_SIZE - 1, 0)).toEqual([0, 255, 0]);
    expect(at(0, 0, LUT_SIZE - 1)).toEqual([0, 0, 255]);
    expect(at(8, 8, 8)).toEqual([128, 128, 128]);
  });

  it('every look in the content warms golden hour and cools night where it says so', () => {
    const { db } = createContent();
    expect(db.bundle.grades.map((g) => g.id)).toEqual(expect.arrayContaining(['village', 'city', 'ruin', 'lantern', 'crypt', 'temple']));
    const village = db.bundle.grades.find((g) => g.id === 'village')!;
    const grey = 0.5;
    const [gr, , gb] = gradeColor(village.golden, grey, grey, grey);
    expect(gr).toBeGreaterThan(gb); // warm
    const [nr, , nb] = gradeColor(village.night, grey, grey, grey);
    expect(nb).toBeGreaterThan(nr); // cool
    // The ruin is drained of colour compared with the village by day.
    const sat = (c: number[]): number => Math.max(...c) - Math.min(...c);
    const ruin = db.bundle.grades.find((g) => g.id === 'ruin')!;
    expect(sat(gradeColor(ruin.day, 0.7, 0.4, 0.2))).toBeLessThan(sat(gradeColor(village.day, 0.7, 0.4, 0.2)));
    // Every region's grade exists.
    for (const r of db.bundle.regions) if (r.grade) expect(db.bundle.grades.some((g) => g.id === r.grade)).toBe(true);
  });
});
