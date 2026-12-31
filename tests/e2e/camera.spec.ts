import { expect, test } from '@playwright/test';
import { startNewGame } from './helpers';

// Camera collision (DESIGN.md §3, §10.1): with the view tilted down to the horizon in the
// crypt, the eye must never sit inside or behind a wall, whichever way it faces.
test('camera stays out of walls (Rapier collision)', async ({ page }) => {
  test.setTimeout(240_000);
  page.on('console', (m) => m.text().startsWith('[cam]') && console.log(m.text()));
  await startNewGame(page, 'Cam');
  await page.evaluate(() => (window as unknown as { __game(): { send(c: unknown): void } }).__game().send({ t: 'dev', op: { op: 'teleport', region: 'crypt', x: 33, z: 24 } }));
  // In the crypt, with its collision world built.
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const g = (window as unknown as { __game(): { cam: { collision: { colliders: number } | null }; world: { region: string } } }).__game();
          return g.world.region === 'crypt' ? (g.cam.collision?.colliders ?? 0) : 0;
        }),
      { timeout: 60_000 },
    )
    .toBeGreaterThan(10);
  const result = await page.evaluate(async () => {
    type G = {
      cam: { tilt(d: number): void; rotate(d: number): void; zoom(f: number): void; focus: { x: number; y: number; z: number } };
      engine: { camera: { position: { x: number; y: number; z: number } } };
      world: { nav: { width: number; opaque: Uint8Array }; region: string };
    };
    const g = (window as unknown as { __game(): G }).__game();
    const frame = (): Promise<void> => new Promise((r) => requestAnimationFrame(() => r()));
    g.cam.zoom(1.6);
    g.cam.tilt(1.2);
    let pulled = 0;
    let inside = 0;
    for (let i = 0; i < 12; i++) {
      g.cam.rotate(Math.PI / 6);
      for (let f = 0; f < 40; f++) await frame();
      const o = { x: g.cam.focus.x, y: g.cam.focus.y + 1.2, z: g.cam.focus.z };
      const p = g.engine.camera.position;
      const d = Math.hypot(p.x - o.x, p.y - o.y, p.z - o.z);
      // Walk the sight line: no sample below wall height may be in a wall cell.
      for (let s = 0.5; s < d; s += 0.2) {
        const x = o.x + ((p.x - o.x) * s) / d;
        const y = o.y + ((p.y - o.y) * s) / d;
        const z = o.z + ((p.z - o.z) * s) / d;
        if (y < 3.1 && g.world.nav.opaque[Math.floor(z) * g.world.nav.width + Math.floor(x)]) {
          inside++;
          const c = (g.cam as unknown as { collision: { cast(o: unknown, d: unknown, m: number): number } }).collision;
          const dir = { x: (p.x - o.x) / d, y: (p.y - o.y) / d, z: (p.z - o.z) / d };
          console.log(`[cam] i=${i} d=${d.toFixed(2)} wallAt=${s.toFixed(2)} cast=${c.cast(o, dir, d).toFixed(2)} o=${o.x.toFixed(1)},${o.y.toFixed(1)},${o.z.toFixed(1)} p=${p.x.toFixed(1)},${p.y.toFixed(1)},${p.z.toFixed(1)}`);
          break;
        }
      }
      if (d < 20) pulled++;
    }
    return { region: g.world.region, pulled, inside };
  });
  expect(result.region).toBe('crypt');
  expect(result.inside).toBe(0);
  // The crypt's corridors are narrow: some directions must have pulled the camera in.
  expect(result.pulled).toBeGreaterThan(0);
});
