import { expect, test, type Page } from '@playwright/test';
import { startNewGame } from './helpers';

test.use({ hasTouch: true });

type Cam = { focus: { x: number; z: number }; distance: number; tracking: boolean };
type G = {
  cam: Cam;
  lastMoved: number | null;
  cw: { party(): { id: number; s: { x: number; z: number } }[]; get(id: number): { s: { x: number; z: number } } | undefined };
  world: { nav: { findPath(a: { x: number; z: number }, b: { x: number; z: number }): unknown[] | null } };
  select(ids: number[]): void;
  moveSelection(x: number, z: number): void;
};
const game = <T,>(page: Page, f: (g: G) => T): Promise<T> => page.evaluate(`(${f.toString()})(window.__game())`) as Promise<T>;

/** How far the view's focus is from the character the view should follow. */
const offFollowed = (page: Page): Promise<number> =>
  game(page, (g) => {
    const e = g.cw.get(g.lastMoved ?? g.cw.party()[0]!.id)!;
    return Math.hypot(g.cam.focus.x - e.s.x, g.cam.focus.z - e.s.z);
  });

test('the view follows the last character moved, recentres, and takes pinch and two-finger drag (§15)', async ({ page }) => {
  await startNewGame(page, 'Camera');
  // Move the second member somewhere it can walk to: the view follows that member.
  const moved = await game(page, (g) => {
    const m = g.cw.party()[1]!;
    g.select([m.id]);
    for (const [dx, dz] of [[10, 0], [-10, 0], [0, 10], [0, -10], [8, 8], [-8, -8]] as const) {
      const to = { x: m.s.x + dx, z: m.s.z + dz };
      if (g.world.nav.findPath(m.s, to)) {
        g.moveSelection(to.x, to.z);
        return { id: m.id, x: m.s.x, z: m.s.z };
      }
    }
    return null;
  });
  expect(moved).not.toBeNull();
  expect(await game(page, (g) => [g.lastMoved, g.cam.tracking])).toEqual([moved!.id, true]);
  // It walks off, and the view keeps it in the middle.
  await expect
    .poll(() => game(page, (g) => ({ ...g.cw.get(g.lastMoved!)!.s })).then((s) => Math.hypot(s.x - moved!.x, s.z - moved!.z)), { timeout: 30_000 })
    .toBeGreaterThan(3);
  await expect.poll(() => offFollowed(page), { timeout: 10_000 }).toBeLessThan(1.5);

  // Panning with the keys lets go of it.
  await page.mouse.move(640, 300);
  // (Held until the pan registers: software rendering can take most of a second per frame.)
  await page.keyboard.down('KeyD');
  await expect.poll(() => game(page, (g) => g.cam.tracking)).toBe(false);
  await expect.poll(() => offFollowed(page)).toBeGreaterThan(3);
  await page.keyboard.up('KeyD');

  // Recentre (C) goes back to it.
  await page.keyboard.press('KeyC');
  expect(await game(page, (g) => g.cam.tracking)).toBe(true);
  await expect.poll(() => offFollowed(page), { timeout: 10_000 }).toBeLessThan(1.5);

  // Touch: spreading two fingers zooms in, and zooming keeps following.
  const cdp = await page.context().newCDPSession(page);
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', pts: [number, number][]) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([x, y], id) => ({ x, y, id })) });
  const before = await game(page, (g) => g.cam.distance);
  await touch('touchStart', [[590, 330], [690, 330]]);
  for (let i = 1; i <= 8; i++) await touch('touchMove', [[590 - i * 20, 330], [690 + i * 20, 330]]);
  await touch('touchEnd', []);
  await expect.poll(() => game(page, (g) => g.cam.distance)).toBeLessThan(before * 0.7);
  expect(await game(page, (g) => g.cam.tracking)).toBe(true);

  // Pinching them together zooms back out.
  const zoomedIn = await game(page, (g) => g.cam.distance);
  await touch('touchStart', [[430, 330], [850, 330]]);
  for (let i = 1; i <= 8; i++) await touch('touchMove', [[430 + i * 20, 330], [850 - i * 20, 330]]);
  await touch('touchEnd', []);
  await expect.poll(() => game(page, (g) => g.cam.distance)).toBeGreaterThan(zoomedIn * 1.3);

  // Two fingers dragged together pan the map: no selection box, no move order, no tap.
  const selected = () => page.locator('.party-bar .portrait').evaluateAll((els) => els.map((e) => e.classList.contains('selected')));
  const sel = await selected();
  const f0 = await game(page, (g) => ({ ...g.cam.focus }));
  await touch('touchStart', [[540, 330], [640, 330]]);
  for (let i = 1; i <= 10; i++) await touch('touchMove', [[540 + i * 25, 330 + i * 10], [640 + i * 25, 330 + i * 10]]);
  await touch('touchEnd', []);
  expect(await game(page, (g) => g.cam.tracking)).toBe(false);
  await expect.poll(() => game(page, (g) => ({ ...g.cam.focus })).then((f) => Math.hypot(f.x - f0.x, f.z - f0.z))).toBeGreaterThan(3);
  await expect(page.locator('.select-box')).toBeHidden();
  expect(await selected()).toEqual(sel);

  // The HUD button recentres too (the way back on a phone).
  await page.locator('.hud-buttons .recenter').click();
  expect(await game(page, (g) => g.cam.tracking)).toBe(true);
  await expect.poll(() => offFollowed(page), { timeout: 10_000 }).toBeLessThan(1.5);
});

test('a long press opens the context menu and a two-finger tap pauses (ROADMAP 7)', async ({ page }) => {
  await startNewGame(page, 'Thumb');
  const cdp = await page.context().newCDPSession(page);
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', pts: [number, number][]) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([x, y], id) => ({ x, y, id })) });
  // Where the leader stands on screen: project its chest through the camera.
  const leaderOnScreen = () =>
    page.evaluate(() => {
      type M = { elements: number[] };
      const g = (window as unknown as {
        __game(): { cw: { party(): { s: { x: number; z: number } }[] }; world: { terrain: { heightAt(x: number, z: number): number } }; engine: { camera: { matrixWorldInverse: M; projectionMatrix: M } } };
      }).__game();
      const s = g.cw.party()[0]!.s;
      const v = [s.x, g.world.terrain.heightAt(s.x, s.z) + 1.1, s.z, 1];
      const mul = (m: number[], p: number[]) => [0, 1, 2, 3].map((r) => m[r]! * p[0]! + m[4 + r]! * p[1]! + m[8 + r]! * p[2]! + m[12 + r]! * p[3]!);
      const c = mul(g.engine.camera.projectionMatrix.elements, mul(g.engine.camera.matrixWorldInverse.elements, v));
      const canvas = document.querySelector('canvas')!.getBoundingClientRect();
      return [canvas.left + ((c[0]! / c[3]! + 1) / 2) * canvas.width, canvas.top + ((1 - c[1]! / c[3]!) / 2) * canvas.height] as [number, number];
    });
  // A short tap does not open the menu.
  await expect(page.locator('.ctx-menu')).toHaveCount(0);
  // (Synthetic events: a CDP touchEnd lands a second late under software rendering.)
  let at = await leaderOnScreen();
  await page.evaluate(([x, y]) => {
    const canvas = document.querySelector('canvas')!;
    const ev = (type: string) => new PointerEvent(type, { pointerId: 21, pointerType: 'touch', isPrimary: true, clientX: x, clientY: y, bubbles: true, button: 0 });
    canvas.dispatchEvent(ev('pointerdown'));
    setTimeout(() => canvas.dispatchEvent(ev('pointerup')), 100);
  }, at);
  await page.waitForTimeout(900);
  await expect(page.locator('.ctx-menu')).toHaveCount(0);
  // Held still, it does, and lifting the finger leaves it open.
  at = await leaderOnScreen();
  await touch('touchStart', [at]);
  await expect(page.locator('.ctx-menu')).toBeVisible({ timeout: 5_000 });
  await touch('touchEnd', []);
  await page.waitForTimeout(400);
  await expect(page.locator('.ctx-menu')).toBeVisible();
  await page.keyboard.press('Escape');

  // Two fingers tapped together pause the game, and again resume it.
  const pausedNow = async () => (await page.locator('.hud-top .paused').count()) > 0;
  // (Synthetic pointer events: under software rendering a CDP touchEnd arrives a second
  // after its touchStart, which is no longer a tap.)
  const twoFingerTap = () =>
    page.evaluate(() => {
      const canvas = document.querySelector('canvas')!;
      const ev = (type: string, id: number, x: number) =>
        new PointerEvent(type, { pointerId: id, pointerType: 'touch', isPrimary: id === 11, clientX: x, clientY: 420, bubbles: true, button: 0 });
      canvas.dispatchEvent(ev('pointerdown', 11, 560));
      canvas.dispatchEvent(ev('pointerdown', 12, 700));
      canvas.dispatchEvent(ev('pointerup', 11, 560));
      canvas.dispatchEvent(ev('pointerup', 12, 700));
    });
  const before = await pausedNow();
  await twoFingerTap();
  await expect.poll(pausedNow, { timeout: 10_000 }).toBe(!before);
  await twoFingerTap();
  await expect.poll(pausedNow, { timeout: 10_000 }).toBe(before);
});
