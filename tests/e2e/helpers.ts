import { expect, type Page } from '@playwright/test';

export const URL = '/?webgl&quality=low';

/** Minimal view of the client's Game object exposed as window.__game for tests. */
export interface TestGame {
  cw: { entities: Map<number, { id: number; s: Record<string, unknown> }>; party(): { id: number; s: Record<string, unknown> }[]; playerId: string };
  send(cmd: unknown): void;
}

export async function startNewGame(page: Page, name = 'Tester'): Promise<void> {
  await page.goto(URL);
  await page.locator('.field input').fill(name);
  await page.getByRole('button', { name: 'New Game' }).click();
  await expect(page.locator('.party-bar .portrait')).toHaveCount(4, { timeout: 150_000 });
}

export async function joinOnline(page: Page, name: string): Promise<void> {
  await page.goto(URL);
  await page.locator('.field input').fill(name);
  await page.getByRole('button', { name: 'Join Online World' }).click();
  await page.locator('.save-list button.grow').first().click();
  await expect(page.locator('.party-bar .portrait')).toHaveCount(4, { timeout: 150_000 });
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
