import { expect, test } from '@playwright/test';
import { URL } from './helpers';

test('main menu renders and switches language', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(URL);
  await expect(page.locator('.menu h1')).toHaveText('Thornwick');
  await expect(page.getByRole('button', { name: 'New Game' })).toBeVisible();
  await page.locator('.lang button', { hasText: 'DE' }).click();
  await expect(page.getByRole('button', { name: 'Neues Spiel' })).toBeVisible();
  await page.locator('.lang button', { hasText: 'EN' }).click();
  expect(errors).toEqual([]);
});
