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
 * A shard's heart-stone (DESIGN.md §12.4): every one the player reaches has just
 * been drained. Examining it starts or advances the hunt for whoever did it.
 */
const crystal =
  (shard: string, stage: number): ScriptFn =>
  (ctx, { player, target }) => {
    if (!player) return false;
    const seen = `crystal_${shard}_seen`;
    const restored = ctx.flag(`crystal_${shard}_restored`) !== undefined;
    ctx.message(player, restored ? 'msg.crystal_restored' : ctx.flag(seen) ? `msg.crystal_${shard}_again` : `msg.crystal_${shard}`);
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

/** Down into the Deeps under ruined Aumen (falls through to the portal). */
const enterDeeps: ScriptFn = (ctx, { player }) => {
  if (player && !ctx.flag('visited_deeps')) {
    ctx.setFlag('visited_deeps', true);
    ctx.message(player, 'msg.deeps_enter');
  }
  return false;
};

/** The stair down to the Founders' Temple (falls through to the portal). */
const enterTemple: ScriptFn = (ctx, { player }) => {
  if (player && !ctx.flag('temple_found')) {
    ctx.setFlag('temple_found', true);
    ctx.message(player, 'msg.temple_enter');
  }
  return false;
};

/** The founders' tablet: what the wizards did, and what it costs to undo. */
const foundersTablet: ScriptFn = (ctx, { player, target }) => {
  if (!player) return false;
  ctx.message(player, 'msg.founders_tablet');
  if (!ctx.flag('founders_read')) {
    ctx.setFlag('founders_read', true);
    ctx.learn(player, 'founders');
    const pos = target !== undefined ? ctx.position(target) : null;
    if (pos) ctx.fx(pos.region, 'heal', pos.x, pos.z, 2);
  }
  return true;
};

/** The Lantern's lens: starglass dew forms on it only in Far Lantern's dead of night. */
const lensUse: ScriptFn = (ctx, { player, actor, target }) => {
  if (!player || actor === undefined) return false;
  const pos = target !== undefined ? ctx.position(target) : null;
  const h = ctx.hourIn(pos?.region ?? 'far_lantern');
  if (ctx.quest('q_cure') < 10) {
    ctx.message(player, 'msg.lens_look');
    return true;
  }
  if (ctx.has(player, 'starglass_dew')) {
    ctx.message(player, 'msg.lens_have');
    return true;
  }
  if (!(h >= 22 || h < 4)) {
    ctx.message(player, 'msg.lens_day');
    return true;
  }
  ctx.give(actor, 'starglass_dew', 1);
  ctx.message(player, 'msg.lens_dew');
  if (pos) ctx.fx(pos.region, 'dust', pos.x, pos.z, 1);
  return true;
};

/** The Warden's urn gives up its ash once he has been laid to rest. */
const urnUse: ScriptFn = (ctx, { player, actor }) => {
  if (!player || actor === undefined) return false;
  if (ctx.quest('q_barrow') < 40) {
    ctx.message(player, 'msg.urn_guarded');
    return true;
  }
  if (ctx.flag('warden_ash_taken')) {
    ctx.message(player, 'msg.urn_empty');
    return true;
  }
  if (ctx.quest('q_cure') < 10) {
    ctx.message(player, 'msg.urn_look');
    return true;
  }
  ctx.setFlag('warden_ash_taken', true);
  ctx.give(actor, 'warden_ash', 1);
  ctx.message(player, 'msg.urn_ash');
  return true;
};

/**
 * The cure works (DESIGN.md §12.4): Corvin's thread is cut, and Sefa puts the stolen
 * light back. The crystals are whole again and their shards' orbits settle (Cosmos.restore).
 */
const healCorvin: ScriptFn = (ctx, { player, target }) => {
  ctx.setFlag('cure_brewed', true);
  for (const shard of ['far_lantern', 'oljaer', 'aumen']) ctx.setFlag(`crystal_${shard}_restored`, ctx.minutes);
  ctx.setQuest('q_cure', 100);
  ctx.setQuest('q_shadow', 100);
  if (player) ctx.message(player, 'msg.cure');
  const pos = target !== undefined ? ctx.position(target) : null;
  if (pos) ctx.fx(pos.region, 'dust', pos.x, pos.z, 2);
  return true;
};

/**
 * The split in the rock under the tavern cellar (q_rats): warm air and a crystal's glow.
 * Oljaer's heart-stone is being drained (q_shadow), and the shard is starting to crack.
 */
const cellarCrack: ScriptFn = (ctx, { player }) => {
  if (!player) return false;
  ctx.message(player, 'msg.cellar_crack');
  ctx.setFlag('cellar_crack_seen', true);
  ctx.learn(player, 'crack');
  return true;
};

export const handlers: Record<string, ScriptFn> = {
  cellar_crack: cellarCrack,
  crystal_far_lantern: crystal('far_lantern', 50),
  lens_use: lensUse,
  urn_use: urnUse,
  heal_corvin: healCorvin,
  crystal_oljaer: crystal('oljaer', 20),
  crystal_aumen: crystal('aumen', 30),
  read,
  well_use: wellUse,
  bell_use: bellUse,
  barrow_door: barrowDoor,
  enter_deeps: enterDeeps,
  enter_temple: enterTemple,
  founders_tablet: foundersTablet,
  crypt_lever: cryptLever,
  shrine,
};
