import { expect, test } from '@playwright/test';
import { joinOnline } from './helpers';

// These tests open their own contexts, which Playwright does not close: left open, their
// game pages keep rendering on the CPU through every later test.
test.afterEach(async ({ browser }) => {
  for (const c of browser.contexts()) await c.close();
});

test('co-op: two players share a world and vote to pause (DESIGN.md §7.1, §7.6)', async ({ browser }) => {
  const a = await (await browser.newContext()).newPage();
  const b = await (await browser.newContext()).newPage();
  await joinOnline(a, 'Alpha');
  await joinOnline(b, 'Beta');
  await expect(a.locator('.hud-top')).toContainText('2 players');
  await expect(b.locator('.hud-top')).toContainText('2 players');
  // Each player sees both parties (a leader each, ROADMAP 5) in the replicated world.
  // Count only these two players' parties: a long-lived dev world may hold others.
  type G = { cw: { playerId: string; entities: Map<number, { s: { owner?: string; t?: string } }> } };
  const ids = await Promise.all([a, b].map((p) => p.evaluate(() => (window as unknown as { __game(): G }).__game().cw.playerId)));
  const owned = (p: typeof a) =>
    p.evaluate((ids) => {
      const g = (window as unknown as { __game(): G }).__game();
      return [...g.cw.entities.values()].filter((e) => e.s.t === 'actor' && e.s.owner && ids.includes(e.s.owner)).length;
    }, ids);
  await expect.poll(() => owned(a)).toBe(2);
  await a.keyboard.press('Space');
  await expect(b.locator('.hud-top')).toContainText('1/2');
  await b.keyboard.press('Space');
  await expect(a.locator('.paused')).toBeVisible();
  await expect(b.locator('.paused')).toBeVisible();
  await a.keyboard.press('Space');
  await b.keyboard.press('Space');
  await expect(a.locator('.paused')).toBeHidden();
});
