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
  // Browsers announce a pad on its first button press.
  await page.evaluate(() => dispatchEvent(new Event('gamepadconnected')));
  const focus = () => page.evaluate(() => { const f = (window as unknown as Win).__game().cam.focus; return { x: f.x, z: f.z }; });
  const before = await focus();
  // Hold the stick until the view has moved (slow CI frames make this take a while).
  await page.evaluate(() => ((window as unknown as Win).__pad.axes = [0.9, 0, 0, 0]));
  await expect.poll(async () => { const f = await focus(); return Math.hypot(f.x - before.x, f.z - before.z); }, { timeout: 60_000 }).toBeGreaterThan(2);
  await page.evaluate(() => ((window as unknown as Win).__pad.axes = [0, 0, 0, 0]));

  // Hold a button until its effect shows: a CPU-rendered frame can outlast a short tap.
  const press = async (i: number, until: () => Promise<void>): Promise<void> => {
    await page.evaluate((i) => ((window as unknown as Win).__pad.buttons[i] = true), i);
    await until();
    await page.evaluate((i) => ((window as unknown as Win).__pad.buttons[i] = false), i);
  };
  await press(3, () => expect(page.locator('.inventory')).toBeVisible({ timeout: 30_000 })); // Y
  // Let the release be seen before the next press.
  await page.waitForTimeout(3000);
  await press(1, () => expect(page.locator('.inventory')).toHaveCount(0, { timeout: 30_000 })); // B
});
