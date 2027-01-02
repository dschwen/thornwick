import { expect, test } from '@playwright/test';
import { startNewGame, URL } from './helpers';

// These tests open their own contexts, which Playwright does not close: left open, their
// game pages keep rendering on the CPU through every later test.
test.afterEach(async ({ browser }) => {
  for (const c of browser.contexts()) await c.close();
});

test('single-player opens to co-op: the same party continues online, a friend joins', async ({ browser }) => {
  // Two browsers each build the world from seed: on hosted CI's shared CPUs that alone
  // takes minutes, so this test gets more than the default budget.
  test.setTimeout(540_000);
  const a = await (await browser.newContext()).newPage();
  await startNewGame(a, 'Solveig');
  const before = await a.evaluate(() => (window as unknown as { __game(): { cw: { party(): { s: { name?: string } }[] } } }).__game().cw.party().map((p) => p.s.name));
  await a.keyboard.press('Escape');
  await a.getByRole('button', { name: 'Open to co-op' }).click();
  await expect(a.locator('.party-bar .portrait')).toHaveCount(before.length, { timeout: 150_000 });
  await expect.poll(() => a.evaluate(() => (window as unknown as { __game(): { cw: { party(): unknown[] } } }).__game().cw.party().length), { timeout: 60_000 }).toBe(before.length);
  const after = await a.evaluate(() => (window as unknown as { __game(): { cw: { party(): { s: { name?: string } }[] } } }).__game().cw.party().map((p) => p.s.name));
  expect(after).toEqual(before);

  const b = await (await browser.newContext()).newPage();
  await b.goto(URL);
  await b.locator('.field input').fill('Friend');
  await b.getByRole('button', { name: 'Join Online World' }).click();
  await b.locator('.save-list button.grow', { hasText: "Solveig's world" }).click();
  // The friend is new to the world: they start with their own leader (ROADMAP 5).
  await expect(b.locator('.party-bar .portrait')).toHaveCount(1, { timeout: 150_000 });
  await expect(a.locator('.hud-top')).toContainText('2 players', { timeout: 60_000 });

  // Leave the dev server as we found it.
  const worlds = (await (await a.request.get('/api/worlds')).json()) as { worlds: { id: string; name: string }[] };
  for (const w of worlds.worlds.filter((w) => w.name === "Solveig's world")) await a.request.delete(`/api/worlds/${w.id}`);
});
