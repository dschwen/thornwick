import type { ScriptFn } from '@world/shared';

/**
 * Content scripts for the Oljaer reference setting (DESIGN.md §12.3).
 * Each handler receives the narrow ScriptContext API and returns `false` to fall
 * through to the engine's default behaviour for that interaction.
 */

/** Read a book: its text lives in locale under item.<def>.text. */
const read: ScriptFn = (ctx, { player, item }) => {
  if (!player || item === undefined) return false;
  ctx.message(player, `item.${ctx.itemDef(item)}.text`);
  return true;
};

/** The village well: fill flasks, or fish out what glints at the bottom with a rope. */
const wellUse: ScriptFn = (ctx, { player, actor, item }) => {
  if (!player || actor === undefined) return false;
  const def = item !== undefined ? ctx.itemDef(item) : null;
  if (def === 'empty_flask') {
    if (ctx.take(player, 'empty_flask', 1)) {
      ctx.give(actor, 'water_flask', 1);
      ctx.message(player, 'msg.filled_flask');
    }
    return true;
  }
  if (def === 'rope') {
    if (ctx.flag('well_key_found')) {
      ctx.message(player, 'msg.well_empty');
      return true;
    }
    ctx.setFlag('well_key_found', true);
    ctx.give(actor, 'old_key', 1);
    ctx.learn(player, 'key');
    ctx.message(player, 'msg.well_key');
    if (ctx.quest('q_well') === 0) ctx.setQuest('q_well', 10);
    return true;
  }
  ctx.message(player, ctx.flag('well_key_found') ? 'msg.well_look' : 'msg.well_glint');
  return true;
};

/** The chapel bell: broken rope until fixed, then it rings out over the shard. */
const bellUse: ScriptFn = (ctx, { player, item, target }) => {
  if (!player) return false;
  const def = item !== undefined ? ctx.itemDef(item) : null;
  if (!ctx.flag('bell_fixed')) {
    if (def === 'rope' && ctx.take(player, 'rope', 1)) {
      ctx.setFlag('bell_fixed', true);
      ctx.message(player, 'msg.bell_fixed');
      return true;
    }
    ctx.message(player, 'msg.bell_broken');
    return true;
  }
  const pos = target !== undefined ? ctx.position(target) : null;
  if (pos) ctx.fx(pos.region, 'bell', pos.x, pos.z, 0);
  ctx.message(null, 'msg.bell_rings');
  return true;
};

/** Entering the barrow marks the main quest; returning false lets the portal carry the party. */
const barrowDoor: ScriptFn = (ctx) => {
  if (!ctx.flag('barrow_entered')) ctx.setFlag('barrow_entered', true);
  return false;
};

/** Crypt lever: opens the iron gate to the Warden's hall. */
const cryptLever: ScriptFn = (ctx, { player, target }) => {
  const gate = ctx.authored('crypt_gate');
  if (gate === null) return true;
  ctx.setLocked(gate, false);
  ctx.setOpen(gate, true);
  ctx.setFlag('crypt_gate_open', true);
  if (target !== undefined) ctx.setOpen(target, true);
  if (player) ctx.message(player, 'msg.lever');
  const pos = ctx.position(gate);
  if (pos) ctx.fx(pos.region, 'dust', pos.x, pos.z, 1.5);
  return true;
};

/** The shrine in the barrow restores the party once. */
const shrine: ScriptFn = (ctx, { player }) => {
  if (!player) return false;
  if (ctx.flag('shrine_used')) {
    ctx.message(player, 'msg.shrine_spent');
    return true;
  }
  ctx.setFlag('shrine_used', true);
  for (const e of ctx.party(player)) {
    ctx.heal(e, 999);
    ctx.effect(e, 'blessed');
  }
  ctx.message(player, 'msg.shrine');
  return true;
};

/**
 * A shard's heart-stone (DESIGN.md §12.5): every one the player reaches has just
 * been drained. Examining it starts or advances the hunt for whoever did it.
 */
const crystal =
  (shard: string, stage: number): ScriptFn =>
  (ctx, { player, target }) => {
    if (!player) return false;
    const seen = `crystal_${shard}_seen`;
    ctx.message(player, ctx.flag(seen) ? `msg.crystal_${shard}_again` : `msg.crystal_${shard}`);
    if (!ctx.flag(seen)) {
      ctx.setFlag(seen, true);
      ctx.learn(player, 'stranger');
      ctx.learn(player, 'crystal');
      if (ctx.quest('q_shadow') < stage) ctx.setQuest('q_shadow', stage);
      const pos = target !== undefined ? ctx.position(target) : null;
      if (pos) ctx.fx(pos.region, 'dust', pos.x, pos.z, 1.2);
    }
    return true;
  };

export const handlers: Record<string, ScriptFn> = {
  crystal_oljaer: crystal('oljaer', 20),
  crystal_aumen: crystal('aumen', 30),
  read,
  well_use: wellUse,
  bell_use: bellUse,
  barrow_door: barrowDoor,
  crypt_lever: cryptLever,
  shrine,
};
