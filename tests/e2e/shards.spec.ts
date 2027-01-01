import { expect, test } from '@playwright/test';
import { joinOnline, type TestGame } from './helpers';

test.afterEach(async ({ browser }) => {
  for (const c of browser.contexts()) await c.close();
});

// Region shards (DESIGN.md §7.8): runs when the server splits worlds (REGION_SHARDS).
test('region shards: a party crossing into another shard keeps playing there (DESIGN.md §7.8)', async ({ browser, request }) => {
  const info = (await (await request.get('/api/worlds')).json()) as { shards: string[][] | null };
  test.skip(!info.shards?.some((g) => g.includes('aumen')) || info.shards[0]!.includes('aumen'), 'server does not split Aumen into its own shard');
  const page = await (await browser.newContext()).newPage();
  await joinOnline(page, 'Shardwalker');
  type G = TestGame & { cw: TestGame['cw'] & { party(): { s: { region?: string } }[] } };
  const game = () => (window as unknown as { __game(): G }).__game();
  const region = () => page.evaluate(() => (window as unknown as { __game(): { cw: { party(): { s: { region?: string } }[] } } }).__game().cw.party()[0]?.s.region);
  const me = await page.evaluate(() => (window as unknown as { __game(): TestGame }).__game().cw.playerId);
  expect(await region()).not.toBe('aumen');
  await page.evaluate(() => (window as unknown as { __game(): TestGame }).__game().send({ t: 'dev', op: { op: 'teleport', region: 'aumen', x: 224, z: 230 } }));
  // The other shard's full snapshot arrives: the same player, the whole party, in Aumen.
  await expect.poll(region, { timeout: 60_000 }).toBe('aumen');
  await expect(page.locator('.party-bar .portrait')).toHaveCount(4);
  expect(await page.evaluate(() => (window as unknown as { __game(): TestGame }).__game().cw.playerId)).toBe(me);
  // And it plays on there: a move order walks the leader.
  const pos = () => page.evaluate(() => { const p = (window as unknown as { __game(): TestGame }).__game().cw.party()[0]!; return [p.s.x as number, p.s.z as number]; });
  const [x0, z0] = await pos();
  await page.evaluate(({ x, z }) => { const g = (window as unknown as { __game(): TestGame }).__game(); g.send({ t: 'move', ids: [g.cw.party()[0]!.id], x: x + 6, z }); }, { x: x0!, z: z0! });
  await expect.poll(async () => Math.hypot((await pos())[0]! - x0!, (await pos())[1]! - z0!), { timeout: 20_000 }).toBeGreaterThan(2);
  void game;
});
