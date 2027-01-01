// Example mod pack (DESIGN.md §12.3). Copy a pack like this into MODS_DIR.
// Packs run in a QuickJS sandbox with the same narrow API as the built-in scripts.

// Wrap the village well: now and then a coin lies on the rim.
register('well_use', (ctx, args) => {
  if (args.player && args.item === undefined && !ctx.flag('mod_well_coin') && ctx.rng() < 0.5) {
    ctx.setFlag('mod_well_coin', true);
    ctx.give(ctx.party(args.player)[0], 'gold', 1);
    ctx.message(args.player, 'msg.well_look');
    return true;
  }
  return ctx.base(args); // the original behaviour
});
