import { expect, test } from '@playwright/test';
import { startNewGame, talkTo } from './helpers';

test('single-player: HUD, dialogue keywords, inventory, save and load', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await startNewGame(page);
  await expect(page.locator('.hud-top')).toContainText('Oljaer');
  await expect(page.locator('.log-lines')).toContainText('Oljaer');

  // Conversation: asking about the job teaches new keywords.
  await talkTo(page, 'edda');
  await page.locator('.dlg-topics button', { hasText: 'job' }).click();
  await expect(page.locator('.dlg-topics button', { hasText: 'wheat' })).toBeVisible();
  await page.locator('.dlg-topics button.bye').click();
  await expect(page.locator('.dialogue')).toBeHidden({ timeout: 10_000 });

  // Inventory: paper doll shows the warrior's equipment.
  await page.keyboard.press('KeyI');
  await expect(page.locator('.inventory .slot-mainhand .item')).toHaveCount(1);
  await page.keyboard.press('KeyI');
  await expect(page.locator('.inventory')).toBeHidden();

  // Save from the game menu, return to the main menu, load it again.
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.locator('.toast')).toBeVisible();
  // Chromium has OPFS: the compressed save is a file there, not an IndexedDB blob (§17).
  await expect
    .poll(() =>
      page.evaluate(async () => {
        const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('saves', { create: true });
        const names: string[] = [];
        for await (const [name] of dir as unknown as AsyncIterable<[string, unknown]>) names.push(name);
        return names.filter((n) => n.endsWith('.json.gz')).length;
      }),
    )
    .toBeGreaterThan(0);
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Main Menu' }).click();
  await page.getByRole('button', { name: 'Load Game' }).click();
  await expect(page.locator('.save-row')).not.toHaveCount(0);
  await page.locator('.save-row button.grow').first().click();
  await expect(page.locator('.party-bar .portrait')).toHaveCount(4, { timeout: 60_000 });
  await page.keyboard.press('KeyJ');
  await expect(page.locator('.journal')).toBeVisible();
  await page.locator('.journal .tabs button').nth(2).click();
  await expect(page.locator('.journal .topics')).toContainText('wheat');
  expect(errors).toEqual([]);
});
