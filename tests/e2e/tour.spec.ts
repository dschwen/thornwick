import { expect, test, type Page } from '@playwright/test';
import { startNewGame, waitForParty, watchErrors, type TestGame } from './helpers';

/**
 * A walk through the UI, tools and presentation features no other spec drives
 * (DESIGN.md §10.2, §10.6, §10.7, §14, §15): every panel by its key, the dev console's
 * commands, the nav overlay, the interactable highlight, quality presets and the light
 * pool, the interior light probe, the replay download, and first-launch auto quality.
 */
type Game = TestGame & {
  highlight: boolean;
  overlays: { nav: unknown };
  engine: { quality: string; lightBudget: number; interior: number; profile: { viewScale: number; animLod: [number, number][] } };
  cw: TestGame['cw'] & { minutes: number; partyCount(d: string): number };
};
const game = <T>(page: Page, f: (g: Game) => T): Promise<T> => page.evaluate(`(${f.toString()})(window.__game())`) as Promise<T>;

async function consoleCmd(page: Page, text: string): Promise<void> {
  const input = page.locator('.ui-panel.console input');
  await input.fill(text);
  await input.press('Enter');
}

test('tour: panels, dev console, overlays, quality, probes and replay', async ({ page }) => {
  test.setTimeout(300_000);
  await startNewGame(page);
  await game(page, (g) => g.send({ t: 'options', autoPause: false }));
  const canvas = page.locator('canvas').first();
  await canvas.click({ position: { x: 20, y: 200 } });

  // §15: every screen opens from its key and closes again.
  for (const [key, panel] of [['i', 'inventory'], ['j', 'journal'], ['m', 'map-panel'], ['k', 'abilities-panel'], ['h', 'help']] as const) {
    await page.keyboard.press(key);
    await expect(page.locator(`.ui-panel.${panel}`)).toBeVisible();
    await page.keyboard.press(key);
    await expect(page.locator(`.ui-panel.${panel}`)).toHaveCount(0);
  }

  // §14.2: the dev console's commands act on the world.
  await page.keyboard.press('Backquote');
  await expect(page.locator('.ui-panel.console')).toBeVisible();
  const apples = await game(page, (g) => g.cw.partyCount('apple'));
  await consoleCmd(page, 'give apple 3');
  await expect.poll(() => game(page, (g) => g.cw.partyCount('apple'))).toBe(apples + 3);
  const minutes = await game(page, (g) => g.cw.minutes);
  await consoleCmd(page, 'time 120');
  await expect.poll(() => game(page, (g) => g.cw.minutes)).toBeGreaterThan(minutes + 100);
  await consoleCmd(page, 'nav');
  await expect.poll(() => game(page, (g) => !!g.overlays.nav)).toBe(true);
  // §10.7 / §10.2: presets change the light pool, view distance and animation LOD.
  const low = await game(page, (g) => ({ q: g.engine.quality, lights: g.engine.lightBudget, view: g.engine.profile.viewScale }));
  expect(low.q).toBe('low');
  await consoleCmd(page, 'quality medium');
  await expect.poll(() => game(page, (g) => g.engine.quality)).toBe('medium');
  const med = await game(page, (g) => ({ lights: g.engine.lightBudget, view: g.engine.profile.viewScale, lod: g.engine.profile.animLod[0]![0] }));
  // A game started at low keeps plain forward lights (§10.2): a pool of 3, then 6 at medium
  // (a game started at medium or above uses clustered lighting and pools 24 / 48 / 64).
  expect(low.lights).toBe(3);
  expect(med.lights).toBe(6);
  expect(med.view).toBeGreaterThan(low.view);
  await consoleCmd(page, 'quality low');
  await expect.poll(() => game(page, (g) => g.engine.quality)).toBe('low');
  await page.keyboard.press('Backquote');

  // §10.6: Tab highlights interactables.
  await canvas.click({ position: { x: 20, y: 200 } });
  await page.keyboard.press('Tab');
  await expect.poll(() => game(page, (g) => g.highlight)).toBe(true);
  await page.keyboard.press('Tab');

  // §14.3: the editor opens and exports the region.
  await page.keyboard.press('F1');
  await expect(page.locator('.ui-panel.editor')).toBeVisible();
  await page.getByRole('button', { name: 'Export region' }).click();
  await expect(page.locator('.ui-panel.editor textarea')).toHaveValue(/npc_edda/);
  await page.keyboard.press('F1');

  // §10.6: a building on the line from the camera to the party fades its roof to 35 %
  // and dithers its walls; with a clear view it does not.
  const fade = await page.evaluate(() => {
    const g = (window as unknown as { __game(): { scene: { props: { buildings: { b: { id: string }; target: number; walls: { material: unknown } | null; wallMat: unknown }[]; update(...a: unknown[]): void } } } }).__game();
    const props = g.scene.props;
    const tavern = props.buildings.find((v) => v.b.id === 'tavern')!;
    const V = (x: number, y: number, z: number) => ({ x, y, z, clone() { return V(x, y, z); } });
    const run = (eye: unknown, focus: unknown) => {
      props.update(0.016, focus, 45, 1, () => false, new Set(), eye);
      return { target: tavern.target, dithered: tavern.walls ? tavern.walls.material !== tavern.wallMat : null };
    };
    // The tavern stands at (128, 152): look across it from the south at the yard north of it.
    const across = run(V(128, 20, 175), V(128, 0, 140));
    const clear = run(V(160, 20, 120), V(150, 0, 130));
    return { across, clear };
  });
  expect(fade.across).toEqual({ target: 0.35, dithered: true });
  expect(fade.clear).toEqual({ target: 1, dithered: false });

  // §10.2: inside a building the interior light probe takes over the ambient.
  await game(page, (g) => g.send({ t: 'dev', op: { op: 'teleport', region: 'oljaer', x: 128, z: 152 } }));
  await expect.poll(() => game(page, (g) => g.engine.interior), { timeout: 60_000 }).toBeGreaterThan(0.5);

  // §14.4: the Esc menu downloads a replay of the session.
  // Esc backs out one layer at a time (§15), then opens the menu.
  await canvas.click({ position: { x: 20, y: 200 } });
  await expect(async () => {
    if (!(await page.locator('.ui-panel.game-menu').count())) await page.keyboard.press('Escape');
    await expect(page.locator('.ui-panel.game-menu')).toBeVisible({ timeout: 1000 });
  }).toPass({ timeout: 15_000 });
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: /Replay ⤓/ }).click()]);
  expect(dl.suggestedFilename()).toMatch(/^replay-\d+\.json$/);
});

test('first launch picks a quality tier from a short benchmark (§10.7)', async ({ page }) => {
  test.setTimeout(240_000);
  const errors = watchErrors(page);
  await page.goto('/?webgl');
  await page.evaluate(() => localStorage.removeItem('autoQuality'));
  await page.reload();
  await page.getByRole('button', { name: 'New Game' }).click();
  await page.getByRole('button', { name: 'Begin' }).click();
  await waitForParty(page, errors, 1);
  // About 3 s of frames (180) later, the tier is chosen and remembered.
  await expect.poll(() => page.evaluate(() => localStorage.getItem('autoQuality')), { timeout: 180_000 }).toMatch(/^(low|medium|high|ultra)$/);
});
