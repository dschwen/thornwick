import { expect, test } from '@playwright/test';
import { startNewGame, talkTo, watchErrors, type TestGame } from './helpers';

/**
 * The confront ending (ROADMAP 1): told to give up the light, Sefa runs for the Lantern
 * and fights; at 30 % she flees, leaving her satchel. Played in the browser as far as her
 * flight.
 */
test('confront Sefa at the Lantern until she flees', async ({ page }) => {
  test.setTimeout(420_000);
  const errors = watchErrors(page);
  await startNewGame(page, 'Vesna');
  type G = TestGame & { flags: Record<string, unknown> };
  const game = <T,>(fn: (g: G) => T) => page.evaluate(`(${fn.toString()})(window.__game())`) as Promise<T>;
  const send = (cmd: unknown) => page.evaluate((cmd) => (window as unknown as { __game(): G }).__game().send(cmd), cmd);
  await send({ t: 'dev', op: { op: 'god', on: true } });
  await send({ t: 'options', autoPause: { sighted: false, lowHp: false, spellDone: false, roundEnd: false } });
  await send({ t: 'dev', op: { op: 'quest', id: 'q_shadow', stage: 70 } });
  await send({ t: 'dev', op: { op: 'teleport', region: 'far_lantern', x: 149, z: 121 } });
  await expect.poll(() => game((g) => [...g.cw.entities.values()].some((e) => e.s.def === 'sefa')), { timeout: 90_000 }).toBe(true);

  await talkTo(page, 'sefa');
  await page.locator('.dialogue input').fill('force');
  await page.locator('.dialogue input').press('Enter');
  await expect.poll(() => game((g) => [...g.cw.entities.values()].some((e) => e.s.def === 'sefa_fury')), { timeout: 60_000 }).toBe(true);
  await page.keyboard.press('Escape');
  await send({ t: 'dev', op: { op: 'teleport', region: 'far_lantern', x: 128, z: 141 } });
  // The whole party goes for her.
  await page.evaluate(() => {
    const g = (window as unknown as { __game(): G }).__game();
    const fury = [...g.cw.entities.values()].find((e) => e.s.def === 'sefa_fury')!;
    g.send({ t: 'attack', ids: g.cw.party().map((p) => p.id), target: fury.id });
  });
  await expect.poll(() => game((g) => !!g.flags.sefa_fled), { timeout: 300_000, intervals: [2000] }).toBe(true);
  // Gone, and her satchel is on the green.
  await expect.poll(() => game((g) => [...g.cw.entities.values()].some((e) => e.s.def === 'sefa_fury'))).toBe(false);
  await expect.poll(() => game((g) => [...g.cw.entities.values()].some((e) => e.s.def === 'sefa_satchel'))).toBe(true);
  expect(errors.filter((e) => !e.includes('favicon'))).toEqual([]);
});
