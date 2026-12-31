import { expect, test } from '@playwright/test';
import { joinOnline } from './helpers';

// These tests open their own contexts, which Playwright does not close: left open, their
// game pages keep rendering on the CPU through every later test.
test.afterEach(async ({ browser }) => {
  for (const c of browser.contexts()) await c.close();
});

test('co-op: two players share a world and vote to pause', async ({ browser }) => {
  const a = await (await browser.newContext()).newPage();
  const b = await (await browser.newContext()).newPage();
  await joinOnline(a, 'Alpha');
  await joinOnline(b, 'Beta');
  await expect(a.locator('.hud-top')).toContainText('2 players');
  await expect(b.locator('.hud-top')).toContainText('2 players');
  // Each player sees both parties (8 adventurers) in the replicated world.
  const owned = (p: typeof a) =>
    p.evaluate(() => {
      const g = (window as unknown as { __game(): { cw: { entities: Map<number, { s: { owner?: string; t?: string } }> } } }).__game();
      return [...g.cw.entities.values()].filter((e) => e.s.t === 'actor' && e.s.owner).length;
    });
  await expect.poll(() => owned(a)).toBe(8);
  await a.keyboard.press('Space');
  await expect(b.locator('.hud-top')).toContainText('1/2');
  await b.keyboard.press('Space');
  await expect(a.locator('.paused')).toBeVisible();
  await expect(b.locator('.paused')).toBeVisible();
  await a.keyboard.press('Space');
  await b.keyboard.press('Space');
  await expect(a.locator('.paused')).toBeHidden();
});
