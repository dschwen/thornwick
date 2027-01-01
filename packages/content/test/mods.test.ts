import { describe, expect, it } from 'vitest';
import { loadMods } from '@world/shared';
import { createContent, handlers } from '../src/index';
import { join, makeHost } from './helpers';

/** Sandboxed mod scripts (DESIGN.md §12.3). */
describe('mod packs', () => {
  const world = async (source: string, budget?: number) => {
    const mods = await loadMods([{ id: 'test_pack', source }], handlers, { budget });
    const { scripts } = createContent(undefined, mods.handlers);
    const host = makeHost({ scripts });
    const player = join(host, 'c1').playerId;
    return { sim: host.sim, mods, player };
  };

  it('runs registered handlers with the narrow API, and can wrap a built-in through ctx.base', async () => {
    const { sim, mods, player } = await world(`
      register('mod_gift', (ctx, a) => {
        const hero = ctx.party(a.player)[0];
        ctx.give(hero, 'apple', 2);
        ctx.setFlag('mod_ran', ctx.hour >= 0 && typeof ctx.rng() === 'number');
        ctx.setPlayerFlag(a.player, 'mod_seen', 3);
      });
      register('read', (ctx, a) => { ctx.setFlag('read_wrapped', true); return ctx.base(a); });
    `);
    expect(mods.failed).toEqual([]);
    expect(mods.registered.test_pack).toEqual(['mod_gift', 'read']);
    expect(sim.runScript('mod_gift', { player })).toBe(true);
    expect(sim.flags.mod_ran).toBe(true);
    expect(sim.players.get(player)!.flags.mod_seen).toBe(3);
    expect(sim.scripts.context(sim).has(player, 'apple', 2)).toBe(true);
    // The built-in `read` still runs underneath.
    expect(sim.runScript('read', { player, item: sim.scripts.context(sim).party(player)[0] })).toBe(true);
    expect(sim.flags.read_wrapped).toBe(true);
    mods.dispose();
  });

  it('is sandboxed: no clock, no Math.random, no host globals, runaway loops stopped', async () => {
    const { sim, mods, player } = await world(
      `
      register('probe', (ctx) => {
        ctx.setFlag('globals', [typeof Date, typeof process, typeof require, typeof fetch, typeof __host, typeof globalThis.window].join(','));
        try { Math.random(); ctx.setFlag('random', 'yes'); } catch { ctx.setFlag('random', 'blocked'); }
      });
      register('spin', () => { for (;;) {} });
      register('boom', () => { throw new Error('nope'); });
    `,
      200,
    );
    sim.runScript('probe', { player });
    expect(sim.flags.globals).toBe('undefined,undefined,undefined,undefined,undefined,undefined');
    expect(sim.flags.random).toBe('blocked');
    // A loop that never ends is interrupted; the call falls through (no built-in: false).
    expect(sim.runScript('spin', { player })).toBe(false);
    expect(sim.runScript('boom', { player })).toBe(false);
    // The sandbox still works afterwards.
    sim.runScript('probe', { player });
    expect(sim.flags.random).toBe('blocked');
    mods.dispose();
  });

  it('reports a pack that does not load, and is deterministic through ctx.rng', async () => {
    const bad = await loadMods([{ id: 'broken', source: 'register(' }], handlers);
    expect(bad.failed.map((f) => f.id)).toEqual(['broken']);
    const rolls = async () => {
      const { sim, mods, player } = await world(`register('roll', (ctx) => { ctx.setFlag('roll', Math.floor(ctx.rng() * 1e6)); });`);
      sim.runScript('roll', { player });
      mods.dispose();
      return sim.flags.roll;
    };
    expect(await rolls()).toBe(await rolls());
  });
});
