import { expect, test } from '@playwright/test';
import { startNewGame, watchErrors, type TestGame } from './helpers';

/**
 * The journal's Story and Side quests tabs (ROADMAP 3): a side quest is listed under Side,
 * not Story, and once finished it folds to its title under Completed until clicked.
 */
test('the journal sorts side quests and folds finished ones', async ({ page }) => {
  test.setTimeout(240_000);
  const errors = watchErrors(page);
  await startNewGame(page, 'Vesna');
  const send = (cmd: unknown) => page.evaluate((cmd) => (window as unknown as { __game(): TestGame }).__game().send(cmd), cmd);
  await send({ t: 'dev', op: { op: 'quest', id: 'q_lamb', stage: 10 } });
  await send({ t: 'dev', op: { op: 'quest', id: 'q_wheel', stage: 100 } });
  await page.keyboard.press('j');
  const journal = page.locator('.journal');
  await expect(journal).toBeVisible();
  await expect(journal.locator('[data-quest="q_lamb"]')).toHaveCount(0);
  await page.getByTestId('journal-side').click();
  await expect(journal.locator('[data-quest="q_lamb"]')).toBeVisible({ timeout: 30_000 });
  await expect(journal.locator('[data-quest="q_lamb"] p.current')).toHaveCount(1);
  await journal.locator('.tabs button').nth(2).click();
  const wheel = journal.locator('[data-quest="q_wheel"]');
  await expect(wheel).toHaveClass(/folded/);
  await expect(wheel.locator('p')).toHaveCount(0);
  await wheel.locator('h3').click();
  await expect(wheel).not.toHaveClass(/folded/);
  await expect(wheel.locator('p').first()).toBeVisible();
  expect(errors.filter((e) => !e.includes('favicon'))).toEqual([]);
});
