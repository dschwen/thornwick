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

/**
 * DESIGN.md §16: recorded effects ship as Opus in Ogg. Chromium and Firefox decode them;
 * where an engine cannot (the client checks `canPlayType` and decoding), the live synth
 * plays instead, so WebKit is reported, not required.
 */
for (const [name, engine] of [['chromium', chromium], ['firefox', firefox], ['webkit', webkit]] as [string, BrowserType][]) {
  test(`${name} decodes the recorded Opus effects (or falls back)`, async () => {
    const browser = await engine.launch({ args: [] });
    try {
      const page = await browser.newPage();
      await page.goto(`${BASE}/hashcheck.html?seed=1`);
      const r = await page.evaluate(async () => {
        const idx = (await (await fetch('/assets/audio/index.json')).json()) as { sounds: { name: string; file: string; type: string; seconds: number }[] };
        const ctx = new OfflineAudioContext(1, 48000, 48000);
        const can = document.createElement('audio').canPlayType(idx.sounds[0]!.type);
        const out: Record<string, number> = {};
        for (const s of idx.sounds) {
          const buf = await ctx.decodeAudioData(await (await fetch(`/assets/audio/${s.file}`)).arrayBuffer()).catch(() => null);
          out[s.name] = buf ? Math.abs(buf.duration - s.seconds) : -1;
        }
        return { can, out, n: idx.sounds.length };
      });
      console.log(`[audio] ${name}: canPlayType=${JSON.stringify(r.can)} ${JSON.stringify(r.out)}`);
      expect(r.n).toBeGreaterThanOrEqual(6);
      if (name !== 'webkit') {
        expect(r.can).not.toBe('');
        // Decoded lengths match the source to within a frame (resampling aside).
        for (const d of Object.values(r.out)) {
          expect(d).toBeGreaterThanOrEqual(0);
          expect(d).toBeLessThan(0.03);
        }
      }
    } finally {
      await browser.close();
    }
  });
}
