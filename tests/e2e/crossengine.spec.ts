import { expect, test } from '@playwright/test';
import { chromium, firefox, webkit, type BrowserType } from 'playwright';

/**
 * DESIGN.md §6.3: static worlds are rebuilt on every machine, so Chrome (V8), Firefox
 * (SpiderMonkey) and Safari (JavaScriptCore) must build exactly what the Node server
 * built. hashcheck.html rebuilds every region in the page's engine (no GPU needed);
 * the hashes must equal the server's for the same world.
 */
const BASE = process.env.BASE_URL ?? 'http://localhost:5173';

for (const [name, engine] of [['chromium', chromium], ['firefox', firefox], ['webkit', webkit]] as [string, BrowserType][]) {
  test(`${name} builds the same static worlds as the server`, async ({ request }) => {
    const server = (await (await request.get(`${BASE}/api/worlds/thornwick/hashes`)).json()) as { seed: number; hashes: Record<string, string> };
    expect(Object.keys(server.hashes).length).toBeGreaterThanOrEqual(4);
    const browser = await engine.launch({ args: [] });
    try {
      const page = await browser.newPage();
      await page.goto(`${BASE}/hashcheck.html?seed=${server.seed}`);
      await expect(page.locator('#hashes')).toContainText('{', { timeout: 120_000 });
      const local = JSON.parse((await page.locator('#hashes').textContent())!) as Record<string, string>;
      expect(local).toEqual(server.hashes);
    } finally {
      await browser.close();
    }
  });
}
