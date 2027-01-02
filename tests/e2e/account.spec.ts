import { expect, test, type Page } from '@playwright/test';
import { URL, waitForParty, watchErrors } from './helpers';

test.afterEach(async ({ browser }) => {
  for (const c of browser.contexts()) await c.close();
});

type G = { cw: { playerId: string; party(): { id: number; s: { name?: string } }[] } };

/** Sign in (or create the account) from the online tab, then join the first world. */
async function joinAs(page: Page, account: string, password: string, create: boolean): Promise<string> {
  const errors = watchErrors(page);
  await page.goto(URL);
  await page.getByRole('button', { name: 'Join Online World' }).click();
  await page.getByPlaceholder('Account').fill(account);
  await page.getByPlaceholder('Password').fill(password);
  await page.getByRole('button', { name: create ? 'Create account' : 'Sign in' }).click();
  await expect(page.locator('.account')).toContainText(`Signed in as ${account}`);
  await page.locator('.save-list button.grow').first().click();
  await waitForParty(page, errors, 1);
  return page.evaluate(() => (window as unknown as { __game(): G }).__game().cw.playerId);
}

test('accounts: sign up, play, sign in on another device and get the same party back (§7.7)', async ({ browser }) => {
  const name = `Tester ${Math.random().toString(36).slice(2, 8)}`;
  const first = await browser.newContext();
  const a = await first.newPage();
  const id = await joinAs(a, name, 'a long test password', true);
  expect(id).toMatch(/^a_[0-9a-f]{12}$/);
  const leader = await a.evaluate(() => (window as unknown as { __game(): G }).__game().cw.party()[0]!.s.name);
  await first.close();

  // A fresh browser profile: nothing in localStorage, only the account.
  const b = await (await browser.newContext()).newPage();
  // Wrong password first.
  await b.goto(URL);
  await b.getByRole('button', { name: 'Join Online World' }).click();
  await b.getByPlaceholder('Account').fill(name);
  await b.getByPlaceholder('Password').fill('not the password');
  await b.getByRole('button', { name: 'Sign in' }).click();
  await expect(b.locator('.account .error')).toContainText('Wrong name or password');
  expect(await joinAs(b, name, 'a long test password', false)).toBe(id);
  const again = await b.evaluate(() => (window as unknown as { __game(): G }).__game().cw.party()[0]!.s.name);
  expect(again).toBe(leader);
});
