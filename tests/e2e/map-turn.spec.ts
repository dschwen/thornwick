import { expect, test, type Page } from '@playwright/test';
import { startNewGame, type TestGame } from './helpers';

/**
 * The map turns (DESIGN.md §15.1): a shard has no north. Turning it is saved, a click on
 * the turned map lands where it shows, and "turn with the view" keeps the view up.
 */
type Game = TestGame & {
  cam: { focus: { x: number; z: number }; yaw: number };
  world: { region: string } | null;
  regions: Map<string, { terrain: { size: number } }>;
};
const game = <T>(page: Page, f: (g: Game) => T): Promise<T> => page.evaluate(`(${f.toString()})(window.__game())`) as Promise<T>;

test('the map turns, and clicks follow the turn', async ({ page }) => {
  test.setTimeout(180_000);
  await startNewGame(page);
  await page.keyboard.press('m');
  const panel = page.locator('.ui-panel.map-panel');
  await expect(panel).toBeVisible();
  // Two steps right: a quarter turn, kept in the settings.
  await panel.getByRole('button', { name: 'Turn the map right' }).click();
  await panel.getByRole('button', { name: 'Turn the map right' }).click();
  const turn = await page.evaluate(() => JSON.parse(localStorage.getItem('settings') ?? '{}').mapTurn as number);
  expect(turn).toBeCloseTo(Math.PI / 2, 6);
  await panel.screenshot({ path: '.data/e2e-results/map-turned.png' });

  // Shift+click right of centre on a quarter-turned map: the world point there is back
  // along −z from the centre (x stays in the middle).
  const canvas = panel.locator('canvas');
  const box = (await canvas.boundingBox())!;
  await canvas.click({ position: { x: box.width * 0.55, y: box.height * 0.5 }, modifiers: ['Shift'] });
  const size = await game(page, (g) => g.regions.get(g.world!.region)!.terrain.size);
  await expect.poll(() => game(page, (g) => ({ ...g.cam.focus })), { timeout: 20_000 }).toMatchObject({
    x: expect.closeTo(size * 0.5, 0),
    z: expect.closeTo(size * 0.45, 0),
  });

  // Turn with the view: the step buttons give way to the camera.
  await panel.getByRole('button', { name: 'Turn with the view' }).click();
  await expect(panel.getByRole('button', { name: 'Turn the map right' })).toBeDisabled();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('settings') ?? '{}').mapFollow)).toBe(true);
  await panel.getByRole('button', { name: 'Turn with the view' }).click();
});
