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
  // The ending (ROADMAP 1): however the party got here, this is the help ending.
  if (!ctx.flag('sefa_choice')) ctx.setFlag('sefa_choice', 'help');
  ctx.setFlag('ending_help', true);
  ctx.setQuest('q_epilogue', 10);
  for (const shard of ['far_lantern', 'oljaer', 'aumen', 'vesk_tor']) ctx.setFlag(`crystal_${shard}_restored`, ctx.minutes);
  ctx.setQuest('q_cure', 100);
  ctx.setQuest('q_shadow', 100);
  if (player) ctx.message(player, 'msg.cure');
  const pos = target !== undefined ? ctx.position(target) : null;
  if (pos) ctx.fx(pos.region, 'dust', pos.x, pos.z, 2);
  return true;
};

/** Where Sefa makes her stand: the green at the foot of the Lantern. */
const LANTERN_GREEN = { x: 128, z: 137 };

/**
 * The confront ending, part one (ROADMAP 1): Sefa runs from the house to the Lantern and
 * turns on the party with the stolen light. The villager leaves the world; the fighter
 * (creature sefa_fury) takes her place on the green.
 */
const sefaConfront: ScriptFn = (ctx, { target }) => {
  const npc = typeof target === 'number' ? target : ctx.authored('sefa');
  const at = npc !== null ? ctx.position(npc) : null;
  const region = at?.region ?? 'far_lantern';
  if (npc !== null) {
    if (at) ctx.fx(at.region, 'blink', at.x, at.z, 1);
    ctx.destroy(npc);
  }
  ctx.spawnCreature('sefa_fury', region, LANTERN_GREEN.x, LANTERN_GREEN.z);
  ctx.fx(region, 'blink', LANTERN_GREEN.x, LANTERN_GREEN.z, 1);
  ctx.setQuest('q_shadow', 85);
  ctx.message(null, 'msg.sefa_runs');
  return true;
};

/**
 * Part two: at 30 % (CreatureDef.yieldAt) Sefa breaks off, drops the satchel and is gone
 * into the drift. Without the light, her father dies in his bed.
 */
const sefaFlees: ScriptFn = (ctx, { actor }) => {
  const at = typeof actor === 'number' ? ctx.position(actor) : null;
  if (typeof actor === 'number') ctx.destroy(actor);
  if (at) {
    ctx.fx(at.region, 'blink', at.x, at.z, 1.5);
    ctx.spawnItem('sefa_satchel', 1, at.region, at.x, at.z);
  }
  const corvin = ctx.authored('corvin');
  if (corvin !== null) ctx.hurt(corvin, 999);
  ctx.setFlag('sefa_fled', true);
  ctx.setFlag('corvin_dead', true);
  ctx.message(null, 'msg.sefa_flees');
  return true;
};

/** Pour the satchel's light back (the confront ending): the crystals are whole again. */
const satchelUse: ScriptFn = (ctx, { player, item }) => {
  if (!player || !ctx.flag('sefa_fled') || ctx.flag('ending_confront')) return false;
  // From the pack, or straight off the ground where she dropped it.
  if (!ctx.take(player, 'sefa_satchel', 1)) {
    if (typeof item !== 'number' || ctx.itemDef(item) !== 'sefa_satchel') return false;
    ctx.destroy(item);
  }
  for (const shard of ['far_lantern', 'oljaer', 'aumen', 'vesk_tor']) ctx.setFlag(`crystal_${shard}_restored`, ctx.minutes);
  ctx.setQuest('q_shadow', 95);
  ctx.setFlag('ending_confront', true);
  ctx.setQuest('q_epilogue', 20);
  ctx.message(player, 'msg.satchel_poured');
  return true;
};

/** Vesk Tor's mine (ROADMAP 2): the first time down (falls through to the portal). */
const enterDeepCut: ScriptFn = (ctx, { player }) => {
  if (player && !ctx.flag('visited_deep_cut')) {
    ctx.setFlag('visited_deep_cut', true);
    ctx.message(player, 'msg.deep_cut_enter');
  }
  return false;
};

/**
 * The Guild Vault (ROADMAP 2): sealed until Ketter owns up. The first time in, if the
 * party has not yet met Sefa at her father's bedside, they are ahead of her for once:
 * she is at the heart-stone, mid-drain.
 */
const enterVault: ScriptFn = (ctx, { player }) => {
  if (!ctx.flag('vault_open')) {
    if (player) ctx.message(player, 'msg.vault_sealed');
    return true;
  }
  if (!ctx.flag('vault_entered')) {
    ctx.setFlag('vault_entered', true);
    if (!ctx.flag('met_sefa')) {
      ctx.spawnCreature('sefa_caught', 'vesk_vault', 16, 9);
      ctx.setFlag('sefa_in_vault', true);
      ctx.message(null, 'msg.sefa_in_vault');
    }
  }
  return false;
};

/** Sefa breaks off in the vault (yieldAt 0.8) and is gone, with most of the light. */
const sefaVaultEscape: ScriptFn = (ctx, { actor }) => {
  const at = typeof actor === 'number' ? ctx.position(actor) : null;
  if (typeof actor === 'number') ctx.destroy(actor);
  if (at) ctx.fx(at.region, 'blink', at.x, at.z, 1.5);
  ctx.setFlag('sefa_escaped_vault', true);
  ctx.message(null, 'msg.sefa_vault_escape');
  return true;
};

/** Vesk Tor's heart-stone: dark if she came first, half-drained if the party stopped her. */
const crystalVesk: ScriptFn = (ctx, { player, target }) => {
  if (!player) return false;
  const restored = ctx.flag('crystal_vesk_tor_restored') !== undefined;
  ctx.message(player, restored ? 'msg.crystal_restored' : ctx.flag('sefa_in_vault') ? 'msg.crystal_vesk_tor_half' : 'msg.crystal_vesk_tor');
  if (!ctx.flag('crystal_vesk_tor_seen')) {
    ctx.setFlag('crystal_vesk_tor_seen', true);
    ctx.learn(player, 'crystal');
    const pos = target !== undefined ? ctx.position(target) : null;
    if (pos) ctx.fx(pos.region, 'dust', pos.x, pos.z, 1.2);
  }
  return true;
};

/** The bad ending's last beat (story event sky_fails_3). */
const lanternFallen: ScriptFn = (ctx) => {
  ctx.setQuest('q_epilogue', 30);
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
  sefa_confront: sefaConfront,
  sefa_flees: sefaFlees,
  satchel_use: satchelUse,
  lantern_fallen: lanternFallen,
  enter_deep_cut: enterDeepCut,
  enter_vault: enterVault,
  sefa_vault_escape: sefaVaultEscape,
  crystal_vesk_tor: crystalVesk,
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
