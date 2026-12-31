import { expect, test } from '@playwright/test';
import { startNewGame } from './helpers';

/**
 * Frame budget smoke test (DESIGN.md §17). SwiftShader is a CPU rasterizer, so the
 * threshold is only a regression tripwire; the numbers are printed for tracking.
 */
test('renders the village within the draw-call budget', async ({ page }) => {
  await startNewGame(page);
  await page.waitForTimeout(4000);
  const stats = await page.evaluate(async () => {
    type Info = { autoReset: boolean; reset(): void; render: { drawCalls: number; triangles: number } };
    const info = (window as unknown as { __game(): { engine: { renderer: { info: Info } } } }).__game().engine.renderer.info;
    const frames: number[] = [];
    let last = performance.now();
    await new Promise<void>((done) => {
      const tick = (): void => {
        const now = performance.now();
        frames.push(now - last);
        last = now;
        if (frames.length < 60) requestAnimationFrame(tick);
        else done();
      };
      requestAnimationFrame(tick);
    });
    frames.sort((x, y) => x - y);
    // Count one whole frame (all passes, shadows included), not just the last pass.
    info.autoReset = false;
    info.reset();
    await new Promise((r) => requestAnimationFrame(r)); // exactly one game frame
    const { drawCalls, triangles } = info.render;
    info.autoReset = true;
    return { median: frames[30]!, p95: frames[57]!, drawCalls, triangles };
  });
  console.log(`[perf] median ${stats.median.toFixed(1)} ms · p95 ${stats.p95.toFixed(1)} ms · ${stats.drawCalls} draws · ${stats.triangles} tris`);
  expect(stats.drawCalls).toBeGreaterThan(0);
  expect(stats.drawCalls).toBeLessThan(500);
  expect(stats.median).toBeLessThan(1000);
});
