import { expect, test, type Page } from '@playwright/test';
import { startNewGame } from './helpers';

type Ent = { id: number; s: { t?: string; owner?: string | null; x?: number; z?: number; region?: string; dead?: boolean } };
type G = {
  cam: { focus: { x: number; z: number }; tracking: boolean };
  fog: { active: boolean; spec: { cell: number; n: number }; texture: { image: { data: Uint8Array } }; explored(x: number, z: number): boolean; visible(x: number, z: number): boolean; nearExplored(x: number, z: number, m: number): boolean };
  cw: { party(): Ent[]; entities: Map<number, Ent> };
  views: { views: Map<number, { obj: { visible: boolean } }> };
  world: { region: string };
  send(c: unknown): void;
};
const game = <T,>(page: Page, f: (g: G) => T): Promise<T> => page.evaluate(`(${f.toString()})(window.__game())`) as Promise<T>;

/** The shroud texel under a point: 0 never seen, 140 seen before, 255 in sight. */
const texel = (page: Page, x: number, z: number) =>
  game(page, (g) => ({ n: g.fog.spec.n, cell: g.fog.spec.cell, data: [...g.fog.texture.image.data] })).then(({ n, cell, data }) => data[Math.floor(z / cell) * n + Math.floor(x / cell)]);

test('fog of war: shroud, hidden creatures, the camera leash and a reveal (DESIGN.md §15.1)', async ({ page }) => {
  await startNewGame(page, 'Fog');
  await expect.poll(() => game(page, (g) => g.fog.active), { timeout: 30_000 }).toBe(true);
  const lead = await game(page, (g) => { const s = g.cw.party()[0]!.s; return { x: s.x!, z: s.z! }; });
  await expect.poll(() => texel(page, lead.x, lead.z)).toBe(255);

  // Something far from the party: dark, and whatever lives there is not drawn.
  const far = await game(page, (g) => {
    const party = g.cw.party().map((p) => p.s);
    // Out of sight (well past 24 m) but near enough to be drawn at this zoom.
    const gap = (e: Ent) => Math.min(...party.map((p) => Math.hypot(e.s.x! - p.x!, e.s.z! - p.z!)));
    const nearestAway = (ok: (e: Ent) => boolean) =>
      [...g.cw.entities.values()].filter((e) => ok(e) && e.s.region === g.world.region && e.s.x !== undefined && gap(e) > 45).sort((a, b) => gap(a) - gap(b))[0];
    const actor = nearestAway((e) => e.s.t === 'actor' && !e.s.owner && !e.s.dead);
    const thing = nearestAway((e) => e.s.t !== 'actor');
    return { actor: actor && { id: actor.id, x: actor.s.x!, z: actor.s.z! }, thing: thing && { id: thing.id, x: thing.s.x!, z: thing.s.z! } };
  });
  expect(far.actor, 'a villager or creature far from the party').toBeTruthy();
  expect(far.thing, 'an item or usable far from the party').toBeTruthy();
  // (Polled: software rendering can take most of a second per frame to refresh the fog.)
  await expect.poll(() => texel(page, far.actor!.x, far.actor!.z), { timeout: 20_000 }).toBe(0);
  expect(await texel(page, lead.x, lead.z)).toBe(255);
  await expect.poll(() => page.evaluate(`window.__game().views.views.get(${far.actor!.id})?.obj.visible ?? false`)).toBe(false);
  await expect.poll(() => page.evaluate(`window.__game().views.views.get(${far.thing!.id})?.obj.visible ?? false`)).toBe(false);

  // The leash: holding a pan key, the view stops near explored ground.
  await page.mouse.move(800, 300);
  await page.keyboard.down('KeyD');
  await page.waitForTimeout(4000);
  await page.keyboard.up('KeyD');
  const stopped = await game(page, (g) => ({ ...g.cam.focus, near: g.fog.nearExplored(g.cam.focus.x, g.cam.focus.z, 12) }));
  expect(stopped.near).toBe(true);
  const heldAt = Math.hypot(stopped.x - lead.x, stopped.z - lead.z);
  expect(heldAt).toBeLessThan(70);

  // Reveal the region (dev): far ground is remembered (dim), things there show, creatures
  // out of sight still do not, and the view may now go further.
  await game(page, (g) => g.send({ t: 'dev', op: { op: 'revealMap' } }));
  await expect.poll(() => texel(page, far.actor!.x, far.actor!.z)).toBe(140);
  await expect.poll(() => page.evaluate(`window.__game().views.views.get(${far.thing!.id})?.obj.visible ?? false`)).toBe(true);
  expect(await page.evaluate(`window.__game().views.views.get(${far.actor!.id})?.obj.visible ?? false`)).toBe(false);
  await page.keyboard.down('KeyD');
  await expect.poll(() => game(page, (g) => ({ ...g.cam.focus })).then((f) => Math.hypot(f.x - lead.x, f.z - lead.z)), { timeout: 20_000 }).toBeGreaterThan(heldAt + 15);
  await page.keyboard.up('KeyD');
});
