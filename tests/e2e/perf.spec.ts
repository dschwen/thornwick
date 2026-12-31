import { expect, test } from '@playwright/test';
import { joinOnline, startNewGame } from './helpers';

/**
 * Frame budget smoke test (DESIGN.md §17). SwiftShader is a CPU rasterizer, so the
 * threshold is only a regression tripwire; the numbers are printed for tracking.
 */
test('renders the village within the draw-call budget', async ({ page }) => {
  // Hosted runners rasterize on the CPU at 1–3 s a frame, and the first frame takes ~90 s.
  test.setTimeout(600_000);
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
        if (frames.length < 30) requestAnimationFrame(tick);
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
    const g = (window as unknown as { __game(): { frameCpu: { avg: number; firstFrameAt: number } } }).__game();
    const mem = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory;
    return { median: frames[15]!, p95: frames[28]!, drawCalls, triangles, cpu: g.frameCpu.avg, firstFrame: g.frameCpu.firstFrameAt, heapMB: mem ? mem.usedJSHeapSize / 2 ** 20 : -1 };
  });
  console.log(
    `[perf] median ${stats.median.toFixed(1)} ms · p95 ${stats.p95.toFixed(1)} ms · ${stats.drawCalls} draws · ${stats.triangles} tris · ` +
      `main-thread ${stats.cpu.toFixed(2)} ms/frame · first frame at ${(stats.firstFrame / 1000).toFixed(1)} s · JS heap ${stats.heapMB.toFixed(0)} MB`,
  );
  expect(stats.drawCalls).toBeGreaterThan(0);
  expect(stats.drawCalls).toBeLessThan(500);
  // Regression tripwire for CPU rasterization; hosted CI runners are ~2× slower.
  expect(stats.median).toBeLessThan(Number(process.env.PERF_MAX_FRAME_MS ?? 1000));
});

test('co-op network traffic stays within the per-client budget', async ({ page }) => {
  // Count every byte the server sends over the game socket.
  await page.addInitScript(() => {
    const w = window as unknown as { __wsBytes: number };
    w.__wsBytes = 0;
    const Orig = WebSocket;
    class Counting extends Orig {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(url, protocols);
        this.addEventListener('message', (e: MessageEvent) => {
          const d = e.data as ArrayBuffer | Blob | string;
          w.__wsBytes += typeof d === 'string' ? d.length : d instanceof Blob ? d.size : d.byteLength;
        });
      }
    }
    (window as unknown as { WebSocket: typeof WebSocket }).WebSocket = Counting;
  });
  await joinOnline(page, 'NetProbe');
  // Steady state: walk the party around the village for 20 s.
  const start = await page.evaluate(() => (window as unknown as { __wsBytes: number }).__wsBytes);
  for (let i = 0; i < 4; i++) {
    await page.evaluate((i) => {
      const g = (window as unknown as { __game(): { send(c: unknown): void; cw: { party(): { id: number }[] } } }).__game();
      g.send({ t: 'move', ids: g.cw.party().map((p) => p.id), x: 120 + (i % 2) * 14, z: 118 + (i >> 1) * 10 });
    }, i);
    await page.waitForTimeout(5000);
  }
  const bytes = (await page.evaluate(() => (window as unknown as { __wsBytes: number }).__wsBytes)) - start;
  const kbps = bytes / 1024 / 20;
  console.log(`[perf] network ${kbps.toFixed(2)} KB/s per client (steady state, party moving)`);
  expect(bytes).toBeGreaterThan(0);
  expect(kbps).toBeLessThan(10);
});
