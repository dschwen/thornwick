import type { Entity } from '../ecs';
import { canFit, conditionOf, defOf, giveItem, goldOf, playerCanReach, rootOf, takeItems, countItems, wears } from './items';
import type { Simulation } from './simulation';
import { conditionHolds } from './story';

/** Key in a shop's stock record holding the game day it last restocked. */
const RESTOCK_KEY = '~day';

/**
 * A shop's current stock (DESIGN.md §11.7). Every new game day the merchant restocks
 * each line back up to its listed quantity; whatever the party sold them stays.
 */
function stockOf(sim: Simulation, shopId: string): Record<string, number> {
  const day = Math.floor(sim.minutes / (24 * 60));
  let s = sim.shopStock[shopId];
  if (!s) {
    s = { [RESTOCK_KEY]: day };
    for (const it of sim.db.shops.get(shopId)?.stock ?? []) if (conditionHolds(sim, it.when)) s[it.item] = it.qty;
    sim.shopStock[shopId] = s;
  } else if ((s[RESTOCK_KEY] ?? -1) < day) {
    for (const it of sim.db.shops.get(shopId)?.stock ?? []) if (conditionHolds(sim, it.when)) s[it.item] = Math.max(s[it.item] ?? 0, it.qty);
    s[RESTOCK_KEY] = day;
  }
  // A line whose condition (ROADMAP 3) holds for the first time appears at once.
  for (const it of sim.db.shops.get(shopId)?.stock ?? []) if (it.when && s[it.item] === undefined && conditionHolds(sim, it.when)) s[it.item] = it.qty;
  return s;
}

function shopIsOpen(sim: Simulation, merchant: Entity, shopId: string): boolean {
  const def = sim.db.shops.get(shopId);
  const a = sim.world.get(merchant, 'actor');
  if (!def || !a || a.dead) return false;
  const sched = sim.world.get(merchant, 'schedule');
  const current = sched && sched.active >= 0 ? sched.entries[sched.active]!.activity : a.activity;
  return current === def.openActivity;
}

export function priceOf(sim: Simulation, shopId: string, item: string, buying: boolean): number {
  const def = sim.db.shops.get(shopId)!;
  const v = sim.db.item(item).value;
  return Math.max(1, Math.round(v * (buying ? def.buyMul : def.sellMul)));
}

/**
 * What a merchant pays for one of an item: the shop's sell price scaled by the item's
 * condition (a broken sword still fetches a tenth, for the iron). Shared with the
 * client so the shop window shows the price the server will pay.
 */
export function salePrice(value: number, sellMul: number, cond = 1): number {
  return Math.max(1, Math.round(value * sellMul * Math.max(0.1, cond)));
}

/** A smith's fee to mend an item back to new: half the value of the wear. */
export function repairCost(value: number, cond: number): number {
  return cond >= 1 ? 0 : Math.max(1, Math.ceil(value * (1 - cond) * 0.5));
}

export function openShop(sim: Simulation, player: string, merchant: Entity, shopId: string): void {
  const def = sim.db.shops.get(shopId);
  if (!def) return;
  const open = shopIsOpen(sim, merchant, shopId);
  const stock = stockOf(sim, shopId);
  sim.send(player, {
    t: 'shop',
    shop: shopId,
    merchant,
    open,
    sellMul: def.sellMul,
    repairs: def.repairs,
    stock: Object.entries(stock).filter(([item]) => item !== RESTOCK_KEY).map(([item, qty]) => ({ item, qty, price: priceOf(sim, shopId, item, true) })),
  });
  if (!open) sim.message(player, 'msg.shop_closed');
  // The merchant waits at the counter while the party is in reach (schedule.ts).
  const p = sim.player(player);
  if (p && open) p.trade = { merchant, shop: shopId, until: sim.time + SHOP_WAIT };
}

/** Sim seconds a merchant waits for a customer with the shop open. */
export const SHOP_WAIT = 180;
/** A customer this close (m) is still at the counter; farther, the merchant goes back to work. */
export const SHOP_STAY = 6;

function customerNear(sim: Simulation, player: string, merchant: Entity): boolean {
  const m = sim.posOf(merchant);
  if (!m) return false;
  return sim.partyOf(player).some((e) => {
    const q = sim.posOf(e);
    return !!q && q.region === m.region && Math.hypot(q.x - m.x, q.z - m.z) <= SHOP_STAY;
  });
}

/**
 * Whether a player is trading with this merchant, given the activity the hour calls for.
 * It ends when the party walks off, the shop's hours end, or the wait runs out.
 */
export function busyTrading(sim: Simulation, merchant: Entity, activityNow: string): boolean {
  let busy = false;
  for (const [id, p] of sim.players) {
    const t = p.trade;
    if (t?.merchant !== merchant) continue;
    const open = activityNow === sim.db.shops.get(t.shop)?.openActivity;
    if (sim.time > t.until || !open || !customerNear(sim, id, merchant)) p.trade = undefined;
    else busy = true;
  }
  return busy;
}

function merchantOf(sim: Simulation, shopId: string): Entity | null {
  for (const [e, t] of sim.world.store('talker')) if (t.shop === shopId) return e;
  return null;
}

export function buy(sim: Simulation, player: string, shopId: string, item: string, qty: number, actor: Entity): void {
  const merchant = merchantOf(sim, shopId);
  if (merchant === null || !shopIsOpen(sim, merchant, shopId) || playerCanReach(sim, player, merchant) === null) return;
  if (!sim.ownedBy(actor, player) || !Number.isInteger(qty) || qty < 1 || qty > 99) return;
  const stock = stockOf(sim, shopId);
  if ((stock[item] ?? 0) < qty) {
    sim.message(player, 'msg.out_of_stock');
    return;
  }
  const cost = priceOf(sim, shopId, item, true) * qty;
  const party = sim.partyOf(player);
  if (goldOf(sim, party) < cost) {
    sim.message(player, 'msg.no_gold');
    return;
  }
  takeItems(sim, party, 'gold', cost);
  stock[item]! -= qty;
  giveItem(sim, actor, item, qty);
  sim.message(player, 'msg.bought', { item, qty, cost });
  openShop(sim, player, merchant, shopId);
}

export function sell(sim: Simulation, player: string, shopId: string, item: Entity, actor: Entity): void {
  const merchant = merchantOf(sim, shopId);
  if (merchant === null || !shopIsOpen(sim, merchant, shopId) || playerCanReach(sim, player, merchant) === null) return;
  if (!sim.partyOf(player).includes(rootOf(sim, item)) || !sim.ownedBy(actor, player)) return;
  const def = defOf(sim, item);
  if (!def || def.kind === 'gold' || def.kind === 'quest') {
    sim.message(player, 'msg.wont_buy');
    return;
  }
  const qty = sim.world.get(item, 'item')!.qty;
  const price = salePrice(def.value, sim.db.shops.get(shopId)!.sellMul, conditionOf(sim, item)) * qty;
  const stock = stockOf(sim, shopId);
  stock[def.id] = (stock[def.id] ?? 0) + qty;
  sim.destroy(item);
  giveItem(sim, actor, 'gold', price);
  sim.message(player, 'msg.sold', { item: def.id, qty, price });
  openShop(sim, player, merchant, shopId);
}

/** Mend a worn weapon or armour piece at a smith's (DESIGN.md §8.4). */
export function repair(sim: Simulation, player: string, shopId: string, item: Entity, actor: Entity): void {
  const merchant = merchantOf(sim, shopId);
  if (merchant === null || !sim.db.shops.get(shopId)?.repairs || !shopIsOpen(sim, merchant, shopId) || playerCanReach(sim, player, merchant) === null) return;
  if (!sim.partyOf(player).includes(rootOf(sim, item)) || !sim.ownedBy(actor, player)) return;
  const def = defOf(sim, item);
  const it = sim.world.get(item, 'item');
  if (!def || !it || !wears(def) || (it.cond ?? 1) >= 1) {
    sim.message(player, 'msg.no_repair_needed');
    return;
  }
  const cost = repairCost(def.value, it.cond ?? 1);
  const party = sim.partyOf(player);
  if (goldOf(sim, party) < cost) {
    sim.message(player, 'msg.no_gold');
    return;
  }
  takeItems(sim, party, 'gold', cost);
  delete it.cond;
  sim.markDirty(item);
  sim.message(player, 'msg.repaired', { item: def.id, cost });
  openShop(sim, player, merchant, shopId);
}

export function openCraft(sim: Simulation, player: string, station: Entity): void {
  const u = sim.world.get(station, 'usable');
  if (!u?.station) return;
  const recipes = [...sim.db.recipes.values()].filter((r) => r.station === u.station).map((r) => r.id);
  sim.send(player, { t: 'craft', station, kind: u.station, recipes });
}

export function craft(sim: Simulation, player: string, station: Entity, recipeId: string, actor: Entity): void {
  const recipe = sim.db.recipes.get(recipeId);
  const u = sim.world.get(station, 'usable');
  if (!recipe || !u || u.station !== recipe.station || !sim.ownedBy(actor, player)) return;
  if (playerCanReach(sim, player, station) === null) {
    sim.message(player, 'msg.too_far');
    return;
  }
  const party = sim.partyOf(player);
  for (const i of recipe.inputs) {
    if (countItems(sim, party, i.item) < i.qty) {
      sim.message(player, 'msg.missing_ingredients');
      return;
    }
  }
  for (const i of recipe.inputs) takeItems(sim, party, i.item, i.qty);
  for (const o of recipe.outputs) {
    const e = giveItem(sim, actor, o.item, o.qty);
    if (!canFit(sim, actor, e)) sim.message(player, 'msg.dropped_full', { item: o.item });
  }
  const a = sim.world.get(actor, 'actor')!;
  a.action = 'use';
  a.actionSeq++;
  sim.markDirty(actor);
  sim.message(player, 'msg.crafted', { recipe: recipeId });
}
