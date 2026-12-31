import { expect, test } from '@playwright/test';
import { startNewGame } from './helpers';

type Pad = { axes: number[]; buttons: boolean[] };
type Win = Window & { __pad: Pad; __game(): { cam: { focus: { x: number; z: number } } } };

test('gamepad: the stick pans, Y opens the inventory, B backs out', async ({ page }) => {
  test.setTimeout(300_000);
  // A fake standard-mapping pad the page polls through navigator.getGamepads().
  await page.addInitScript(() => {
    const w = window as unknown as Win;
    w.__pad = { axes: [0, 0, 0, 0], buttons: Array(17).fill(false) };
    navigator.getGamepads = () =>
      [{ id: 'fake', index: 0, connected: true, mapping: 'standard', timestamp: performance.now(), axes: w.__pad.axes, buttons: w.__pad.buttons.map((p) => ({ pressed: p, touched: p, value: p ? 1 : 0 })), vibrationActuator: null, hapticActuators: [] }] as unknown as (Gamepad | null)[];
  });
  await startNewGame(page, 'Pad');
  const focus = () => page.evaluate(() => { const f = (window as unknown as Win).__game().cam.focus; return { x: f.x, z: f.z }; });
  const before = await focus();
  await page.evaluate(() => ((window as unknown as Win).__pad.axes = [0.9, 0, 0, 0]));
  await page.waitForTimeout(1500);
  await page.evaluate(() => ((window as unknown as Win).__pad.axes = [0, 0, 0, 0]));
  const after = await focus();
  expect(Math.hypot(after.x - before.x, after.z - before.z)).toBeGreaterThan(2);

  const tap = async (i: number): Promise<void> => {
    await page.evaluate((i) => ((window as unknown as Win).__pad.buttons[i] = true), i);
    await page.waitForTimeout(400);
    await page.evaluate((i) => ((window as unknown as Win).__pad.buttons[i] = false), i);
    await page.waitForTimeout(400);
  };
  await tap(3); // Y
  await expect(page.locator('.inventory')).toBeVisible({ timeout: 20_000 });
  await tap(1); // B
  await expect(page.locator('.inventory')).toHaveCount(0, { timeout: 20_000 });
});
