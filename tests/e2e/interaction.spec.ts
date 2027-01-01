import { expect, test, type Page } from '@playwright/test';
import { startNewGame, talkTo, type TestGame } from './helpers';

/**
 * World interaction through the real UI (DESIGN.md §8.4, §12.5): click objects to take and
 * use them, loot a chest through its window, buy and sell in a shop, and see the carried
 * weight against the character's Might-based limit.
 */
type Game = TestGame & { controller: { defaultAction(e: unknown, shift: boolean): void } };

/** Click an entity the way a left-click in the world does: the best action for it. */
async function clickEntity(page: Page, pick: string): Promise<void> {
  await page.evaluate((pick) => {
    const g = (window as unknown as { __game(): Game }).__game();
    const e = [...g.cw.entities.values()].find(new Function('e', `return ${pick}`) as (e: unknown) => boolean);
    if (!e) throw new Error(`nothing matches ${pick}`);
    g.controller.defaultAction(e, false);
  }, pick);
}

const partyCount = (page: Page, def: string) =>
  page.evaluate((def) => {
    const g = (window as unknown as { __game(): TestGame & { cw: { partyCount(d: string): number } } }).__game();
    return g.cw.partyCount(def);
  }, def);

const dev = (page: Page, op: Record<string, unknown>) =>
  page.evaluate((op) => (window as unknown as { __game(): TestGame }).__game().send({ t: 'dev', op }), op);

test('world interaction: take, use, loot a chest, trade, and carry weight', async ({ page }) => {
  test.setTimeout(240_000);
  await startNewGame(page);
  await page.evaluate(() => (window as unknown as { __game(): TestGame }).__game().send({ t: 'options', autoPause: false }));

  // Take: something lying on the ground goes into the pack.
  await dev(page, { op: 'teleport', region: 'oljaer', x: 131, z: 134 });
  await page.waitForTimeout(500);
  await dev(page, { op: 'spawn', kind: 'item', def: 'apple', qty: 2, x: 132.5, z: 134 });
  const apples = await partyCount(page, 'apple');
  await page.waitForFunction(() => [...(window as unknown as { __game(): TestGame }).__game().cw.entities.values()].some((e) => e.s.def === 'apple' && e.s.x !== undefined && !e.s.parent));
  await clickEntity(page, "e.s.def === 'apple' && e.s.t === 'item' && !e.s.parent && e.s.x > 132");
  await expect.poll(() => partyCount(page, 'apple'), { timeout: 20_000 }).toBe(apples + 2);

  // Use: the village well answers with a line in the log.
  await clickEntity(page, "e.s.def === 'well'");
  await expect(page.locator('.log-lines')).toContainText('glints far down', { timeout: 20_000 });

  // Loot: the miller's chest opens a window; Take all moves its contents to the party.
  await clickEntity(page, "e.s.def === 'chest' && Math.abs(e.s.x - 130.5) < 0.6 && Math.abs(e.s.z - 108.5) < 0.6");
  const win = page.locator('.container-win');
  await expect(win).toBeVisible({ timeout: 40_000 });
  const flour = await partyCount(page, 'flour');
  await win.getByRole('button', { name: 'Take all' }).click();
  await expect.poll(() => partyCount(page, 'flour'), { timeout: 10_000 }).toBe(flour + 2);
  await win.locator('.close').click();

  // Trade: Rook's shop (open from nine). Buy a rope, then sell it back.
  await dev(page, { op: 'advanceTime', minutes: 75 });
  await dev(page, { op: 'teleport', region: 'oljaer', x: 129.5, z: 150.5 });
  await page.waitForTimeout(1500);
  await talkTo(page, 'rook');
  // Asking about his job teaches the 'trade' keyword.
  await page.locator('.dlg-topics button', { hasText: 'job' }).click();
  await page.locator('.dlg-topics button', { hasText: 'trade' }).click();
  const shop = page.locator('.shop');
  await expect(shop).toBeVisible({ timeout: 10_000 });
  await expect(shop.locator('.warn')).toHaveCount(0); // open for business
  const gold = await partyCount(page, 'gold');
  await shop.locator('.shop-row', { hasText: 'rope' }).first().getByRole('button', { name: 'Buy' }).click();
  await expect.poll(() => partyCount(page, 'rope')).toBe(1);
  const paid = gold - (await partyCount(page, 'gold'));
  expect(paid).toBeGreaterThan(0);
  await shop.locator('.cols > div').nth(1).locator('.shop-row', { hasText: 'rope' }).getByRole('button', { name: 'Sell' }).click();
  await expect.poll(() => partyCount(page, 'rope')).toBe(0);
  const back = (await partyCount(page, 'gold')) - (gold - paid);
  expect(back).toBeGreaterThan(0);
  expect(back).toBeLessThan(paid); // merchants buy for less than they sell
  await shop.locator('.close').click();
  await page.locator('.dlg-topics button.bye').click();

  // Weight: the paper doll shows the load against the Might-based limit (20 + 3 × Might),
  // and a heavy load marks the character burdened.
  await page.keyboard.press('KeyI');
  const stats = page.locator('.inventory .doll-stats');
  await expect(stats).toContainText(/Carrying: [\d.]+ \/ 68/); // Aldric, Might 16
  // Five mail shirts: 70 weight in 25 bulk, past his limit but under the hard one.
  await dev(page, { op: 'give', item: 'chainmail', qty: 5 });
  await expect(stats).toContainText('burdened', { timeout: 10_000 });
});
