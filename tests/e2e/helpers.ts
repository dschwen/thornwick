import { expect, type Page } from '@playwright/test';

export const URL = '/?webgl&quality=low';

/** Minimal view of the client's Game object exposed as window.__game for tests. */
export interface TestGame {
  cw: { entities: Map<number, { id: number; s: Record<string, unknown> }>; party(): { id: number; s: Record<string, unknown> }[]; playerId: string };
  send(cmd: unknown): void;
}

export async function startNewGame(page: Page, name = 'Tester'): Promise<void> {
  const errors = watchErrors(page);
  await page.goto(URL);
  await page.locator('.field input').fill(name);
  await page.getByRole('button', { name: 'New Game' }).click();
  await waitForParty(page, errors);
}

/** Page errors and console errors, for a failure message that says what went wrong. */
export function watchErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => m.type() === 'error' && errors.push(`console: ${m.text().slice(0, 300)}`));
  return errors;
}

export async function waitForParty(page: Page, errors: string[]): Promise<void> {
  try {
    await expect(page.locator('.party-bar .portrait')).toHaveCount(4, { timeout: 150_000 });
  } catch (e) {
    const screen = await page.locator('body').innerText().catch(() => '?');
    throw new Error(`party never appeared. Screen: ${screen.slice(0, 300).replace(/\s+/g, ' ')}. Errors: ${errors.slice(0, 8).join(' | ') || 'none'}\n${(e as Error).message}`);
  }
}

export async function joinOnline(page: Page, name: string): Promise<void> {
  const errors = watchErrors(page);
  await page.goto(URL);
  await page.locator('.field input').fill(name);
  await page.getByRole('button', { name: 'Join Online World' }).click();
  await page.locator('.save-list button.grow').first().click();
  await waitForParty(page, errors);
}

/** Order the party leader to talk to the NPC with creature def `def`. */
export async function talkTo(page: Page, def: string): Promise<void> {
  await page.evaluate((def) => {
    const g = (window as unknown as { __game(): TestGame }).__game();
    const npc = [...g.cw.entities.values()].find((e) => e.s.def === def)!;
    g.send({ t: 'talk', id: g.cw.party()[0]!.id, target: npc.id });
  }, def);
  await expect(page.locator('.dialogue')).toBeVisible({ timeout: 60_000 });
}
