import { expect, test } from '@playwright/test';
import { URL, talkTo, waitForParty, watchErrors, type TestGame } from './helpers';

/**
 * The player's own leader (ROADMAP 5): the creation screen builds one, the game starts
 * with nobody else, a companion met in the world joins in dialogue, and a level-up opens
 * a talent choice.
 */
test('create a leader, recruit Brenna, choose a talent, part ways', async ({ page }) => {
  test.setTimeout(300_000);
  const errors = watchErrors(page);
  await page.goto(URL);
  await page.getByRole('button', { name: 'New Game' }).click();
  await page.locator('.create .field input').fill('Isolde');
  await page.getByRole('radio', { name: 'Mage' }).click();
  // Point-buy: raising an attribute spends points; at zero, + is disabled.
  const left = page.getByTestId('points-left');
  const before = Number(await left.innerText());
  await page.getByRole('button', { name: 'Vigor +' }).click();
  await expect(left).toHaveText(String(before - 1));
  for (let i = 0; i < 20 && Number(await left.innerText()) > 0; i++) {
    const plus = page.getByRole('button', { name: 'Presence +' });
    if (await plus.isDisabled()) break;
    await plus.click();
  }
  await page.getByRole('button', { name: 'Vigor −' }).click();
  await page.locator('.create .swatch').nth(3).click();
  await page.getByRole('button', { name: 'Begin' }).click();
  await waitForParty(page, errors, 1);
  type G = TestGame & { cw: TestGame['cw'] & { party(): { id: number; s: Record<string, unknown> }[] } };
  const game = <T,>(fn: (g: G) => T) => page.evaluate(`(${fn.toString()})(window.__game())`) as Promise<T>;
  expect(await game((g) => g.cw.party()[0]!.s.name)).toBe('Isolde');
  expect(await game((g) => g.cw.party()[0]!.s.cls)).toBe('mage');

  // Brenna waits on the path to the wolf woods; asked to join, she does.
  await page.evaluate(() => {
    const g = (window as unknown as { __game(): G }).__game();
    const b = [...g.cw.entities.values()].find((e) => e.s.def === 'brenna');
    g.send({ t: 'dev', op: { op: 'teleport', region: 'oljaer', x: 159.5, z: 109.5 } });
    return b?.id;
  });
  await expect.poll(() => game((g) => [...g.cw.entities.values()].some((e) => e.s.def === 'brenna')), { timeout: 60_000 }).toBe(true);
  await talkTo(page, 'brenna');
  await page.locator('.dialogue input').fill('join');
  await page.locator('.dialogue input').press('Enter');
  await waitForParty(page, errors, 2);
  expect(await game((g) => g.cw.party().map((p) => p.s.name))).toEqual(['Isolde', 'Brenna']);
  await page.keyboard.press('Escape');

  // A level-up: the badge opens the character tab with the talent choice.
  await page.evaluate(() => (window as unknown as { __game(): G }).__game().send({ t: 'dev', op: { op: 'xp', amount: 200 } }));
  const badge = page.getByRole('button', { name: 'Level up: Isolde' });
  await expect(badge).toBeVisible({ timeout: 60_000 });
  await badge.click();
  await expect(page.getByTestId('levelup')).toBeVisible();
  await page.locator('.talent-option', { hasText: 'Arcane Focus' }).click();
  await expect(page.locator('.stats .talents')).toContainText('Arcane Focus', { timeout: 30_000 });
  await page.getByRole('button', { name: 'Train Arcana' }).click();
  await expect.poll(() => game((g) => (g.cw.party()[0]!.s.skills as Record<string, number>).arcana), { timeout: 30_000 }).toBe(3);

  // Brenna's tab has "Part ways"; she stays behind.
  await page.locator('.inventory .panel-head .tabs button', { hasText: 'Brenna' }).click();
  await page.getByRole('button', { name: 'Part ways' }).click();
  await waitForParty(page, errors, 1);
  expect(errors.filter((e) => !e.includes('favicon'))).toEqual([]);
});
