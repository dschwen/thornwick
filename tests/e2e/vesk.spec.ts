import { expect, test, type Page } from '@playwright/test';
import { startNewGame, watchErrors } from './helpers';

type Ent = { id: number; s: { t?: string; def?: string; x?: number; z?: number; region?: string } };
type G = {
  fog: { active: boolean; spec: { cell: number; n: number }; texture: { image: { data: Uint8Array } } };
  cw: { party(): Ent[]; entities: Map<number, Ent> };
  world: { region: string; def: { climate?: string } };
  send(c: unknown): void;
};
const game = <T,>(page: Page, f: (g: G) => T): Promise<T> => page.evaluate(`(${f.toString()})(window.__game())`) as Promise<T>;
const texel = (page: Page, x: number, z: number) =>
  game(page, (g) => ({ n: g.fog.spec.n, cell: g.fog.spec.cell, data: [...g.fog.texture.image.data] })).then(({ n, cell, data }) => data[Math.floor(z / cell) * n + Math.floor(x / cell)]);

/** Vesk Tor (ROADMAP 2): the cold shard loads, has its own fog grid, and its mine leads down. */
test('boots into Vesk Tor: fog grid, the cold, and the Deep Cut', async ({ page }) => {
  test.setTimeout(300_000);
  const errors = watchErrors(page);
  await startNewGame(page, 'Sorrel');
  await page.evaluate(() => (window as unknown as { __game(): G }).__game().send({ t: 'dev', op: { op: 'teleport', region: 'vesk_tor', x: 160, z: 270 } }));
  await expect.poll(() => game(page, (g) => g.world.region), { timeout: 90_000 }).toBe('vesk_tor');
  expect(await game(page, (g) => g.world.def.climate)).toBe('cold');
  // Vesk Tor's own shroud: 320 m at the fog cell size, lit around the party, dark at the quarry.
  await expect.poll(() => game(page, (g) => g.fog.active), { timeout: 30_000 }).toBe(true);
  const spec = await game(page, (g) => g.fog.spec);
  expect(spec.n * spec.cell).toBeGreaterThanOrEqual(320);
  await expect.poll(() => texel(page, 160, 270), { timeout: 30_000 }).toBe(255);
  await expect.poll(() => texel(page, 156, 76), { timeout: 30_000 }).toBe(0);
  // The mine mouth takes the party down into the Deep Cut.
  await page.evaluate(() => {
    const g = (window as unknown as { __game(): G }).__game();
    g.send({ t: 'dev', op: { op: 'teleport', region: 'vesk_tor', x: 157.5, z: 75 } });
  });
  await expect.poll(() => game(page, (g) => [...g.cw.entities.values()].some((e) => e.s.def === 'stairs_down' && Math.hypot(e.s.x! - 156, e.s.z! - 73) < 1)), { timeout: 60_000 }).toBe(true);
  await page.evaluate(() => {
    const g = (window as unknown as { __game(): G }).__game();
    const mouth = [...g.cw.entities.values()].find((e) => e.s.def === 'stairs_down' && Math.hypot(e.s.x! - 156, e.s.z! - 73) < 1)!;
    g.send({ t: 'use', id: g.cw.party()[0]!.id, target: mouth.id });
  });
  await expect.poll(() => game(page, (g) => g.world.region), { timeout: 90_000 }).toBe('vesk_deep_cut');
  expect(errors.filter((e) => !e.includes('favicon'))).toEqual([]);
});
