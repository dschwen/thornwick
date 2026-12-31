# Instructions

- Following Playwright test failed.
- Explain why, be concise, respect Playwright best practices.
- Provide a snippet of code with the fix, if possible.

# Test info

- Name: tests/e2e/gamepad.spec.ts >> gamepad: the stick pans, Y opens the inventory, B backs out
- Location: tests/e2e/gamepad.spec.ts:7:1

# Error details

```
Error: page.goto: Protocol error (Page.navigate): Cannot navigate to invalid URL
Call log:
  - navigating to "/?webgl&quality=low", waiting until "load"

```

# Test source

```ts
  1  | import { expect, type Page } from '@playwright/test';
  2  | 
  3  | export const URL = '/?webgl&quality=low';
  4  | 
  5  | /** Minimal view of the client's Game object exposed as window.__game for tests. */
  6  | export interface TestGame {
  7  |   cw: { entities: Map<number, { id: number; s: Record<string, unknown> }>; party(): { id: number; s: Record<string, unknown> }[]; playerId: string };
  8  |   send(cmd: unknown): void;
  9  | }
  10 | 
  11 | export async function startNewGame(page: Page, name = 'Tester'): Promise<void> {
> 12 |   await page.goto(URL);
     |              ^ Error: page.goto: Protocol error (Page.navigate): Cannot navigate to invalid URL
  13 |   await page.locator('.field input').fill(name);
  14 |   await page.getByRole('button', { name: 'New Game' }).click();
  15 |   await expect(page.locator('.party-bar .portrait')).toHaveCount(4, { timeout: 150_000 });
  16 | }
  17 | 
  18 | export async function joinOnline(page: Page, name: string): Promise<void> {
  19 |   await page.goto(URL);
  20 |   await page.locator('.field input').fill(name);
  21 |   await page.getByRole('button', { name: 'Join Online World' }).click();
  22 |   await page.locator('.save-list button.grow').first().click();
  23 |   await expect(page.locator('.party-bar .portrait')).toHaveCount(4, { timeout: 150_000 });
  24 | }
  25 | 
  26 | /** Order the party leader to talk to the NPC with creature def `def`. */
  27 | export async function talkTo(page: Page, def: string): Promise<void> {
  28 |   await page.evaluate((def) => {
  29 |     const g = (window as unknown as { __game(): TestGame }).__game();
  30 |     const npc = [...g.cw.entities.values()].find((e) => e.s.def === def)!;
  31 |     g.send({ t: 'talk', id: g.cw.party()[0]!.id, target: npc.id });
  32 |   }, def);
  33 |   await expect(page.locator('.dialogue')).toBeVisible({ timeout: 60_000 });
  34 | }
  35 | 
```