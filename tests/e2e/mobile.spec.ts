import { expect, test, type Page } from '@playwright/test';
import { waitForParty, watchErrors, type TestGame } from './helpers';

/**
 * The smoke run on a phone (ROADMAP 7), in the `mobile` project: a Pixel-class screen
 * held sideways, touch only. Starts a game, checks the phone HUD and the low preset, and
 * drags an item between party members with a finger.
 */
type G = TestGame & { engine: { quality: string } };
const game = <T,>(page: Page, fn: (g: G) => T) => page.evaluate(`(${fn.toString()})(window.__game())`) as Promise<T>;

test('plays on a phone: HUD, preset, touch drag and drop', async ({ page }) => {
  test.setTimeout(300_000);
  const errors = watchErrors(page);
  // No quality in the URL: the first launch on a phone picks low by itself.
  await page.goto('/?webgl&start=company');
  await page.getByRole('button', { name: 'New Game' }).tap();
  await page.locator('.create .field input').fill('Pocket');
  await page.getByRole('button', { name: 'Begin' }).tap();
  await waitForParty(page, errors, 4);
  expect(['low', 'medium']).toContain(await game(page, (g) => g.engine.quality));
  expect(await page.evaluate(() => localStorage.getItem('autoQuality'))).not.toBe('high');

  // 44 px targets, the log folded away, the party row at the bottom left, no rotate hint.
  for (const b of await page.locator('.hud-buttons button').all()) {
    const box = (await b.boundingBox())!;
    expect(box.width).toBeGreaterThanOrEqual(44);
    expect(box.height).toBeGreaterThanOrEqual(44);
  }
  await expect(page.locator('.ui-panel.log')).toHaveClass(/collapsed/);
  await expect(page.locator('.rotate-hint')).toBeHidden();
  const bar = (await page.locator('.party-bar').boundingBox())!;
  const vp = page.viewportSize()!;
  expect(bar.x).toBeLessThan(vp.width / 4);
  expect(bar.y + bar.height).toBeGreaterThan(vp.height - 20);
  // The party row scrolls sideways when it does not fit.
  expect(await page.locator('.party-bar').evaluate((e) => getComputedStyle(e).overflowX)).toBe('auto');

  // Give the leader a loaf, open the inventory, and drag it with a finger onto the second
  // member's tab.
  await game(page, (g) => g.send({ t: 'dev', op: { op: 'give', item: 'bread', qty: 1 } }));
  await page.keyboard.press('KeyI');
  const inv = page.locator('.ui-panel.inventory');
  await expect(inv).toBeVisible();
  const loaf = inv.locator('.pack .item').first();
  await expect(loaf).toBeVisible({ timeout: 20_000 });
  const count = () => inv.locator('.pack .item').count();
  const n0 = await count();
  const from = (await loaf.boundingBox())!;
  const tab = inv.locator('.party-tabs button, .tabs button[data-drop]').nth(1);
  const to = (await tab.boundingBox())!;
  const [x0, y0] = [from.x + from.width / 2, from.y + from.height / 2];
  const [x1, y1] = [to.x + to.width / 2, to.y + to.height / 2];
  // A finger drag as the page's own pointer events, sent in one go. Under SwiftShader, CDP
  // touches reach the page about a second apart, long enough to count as a hold that
  // opens the item menu (the long-press tests in camera-follow.spec.ts do the same).
  await loaf.evaluate(
    (el, [x0, y0, x1, y1]) => {
      const ev = (type: string, x: number, y: number) =>
        new PointerEvent(type, { pointerId: 7, pointerType: 'touch', isPrimary: true, clientX: x, clientY: y, bubbles: true, cancelable: true });
      el.dispatchEvent(ev('pointerdown', x0, y0));
      for (let i = 1; i <= 8; i++) window.dispatchEvent(ev('pointermove', x0 + ((x1 - x0) * i) / 8, y0 + ((y1 - y0) * i) / 8));
      window.dispatchEvent(ev('pointerup', x1, y1));
    },
    [x0, y0, x1, y1] as const,
  );
  await expect.poll(count, { timeout: 20_000 }).toBeLessThan(n0);
  await expect(page.locator('.drag-ghost')).toHaveCount(0);
  expect(errors.filter((e) => !e.includes('favicon'))).toEqual([]);
});
