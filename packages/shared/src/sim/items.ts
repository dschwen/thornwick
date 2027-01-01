import { navOf, sameSpace } from './space';
import type { ItemDef, Slot } from '../content/schema';
import type { Entity } from '../ecs';
import type { Simulation } from './simulation';
import { carryCapacity } from '../rules/rules';

/**
 * Items are entities (DESIGN.md §8.4). An item is exactly one of: lying in the
 * world (transform), inside a container (contained), or worn (equipped).
 */

export type ItemLocation = { container: Entity } | { region: string; x: number; z: number } | { equip: { owner: Entity; slot: Slot } };

export const REACH = 2.2;

export function defOf(sim: Simulation, item: Entity): ItemDef | null {
  const it = sim.world.get(item, 'item');
  return it ? sim.db.items.get(it.def) ?? null : null;
}

/** Top-most holder: the world object or actor that ultimately carries `e`. */
export function rootOf(sim: Simulation, e: Entity): Entity {
  let cur = e;
  for (let guard = 0; guard < 32; guard++) {
    const c = sim.world.get(cur, 'contained');
    if (c) {
      cur = c.parent;
      continue;
    }
    const q = sim.world.get(cur, 'equipped');
    if (q) {
      cur = q.owner;
      continue;
    }
    break;
  }
  return cur;
}

/** True if `ancestor` is `e` or holds it at any depth (prevents putting a bag inside itself). */
export function isWithin(sim: Simulation, e: Entity, ancestor: Entity): boolean {
  let cur: Entity | undefined = e;
  for (let guard = 0; guard < 32 && cur !== undefined; guard++) {
    if (cur === ancestor) return true;
    cur = sim.world.get(cur, 'contained')?.parent ?? sim.world.get(cur, 'equipped')?.owner;
  }
  return false;
}

export function contentsOf(sim: Simulation, container: Entity): Entity[] {
  const out: Entity[] = [];
  for (const [e, c] of sim.world.store('contained')) if (c.parent === container) out.push(e);
  return out.sort((a, b) => a - b);
}

export function equipmentOf(sim: Simulation, actor: Entity): Map<Slot, Entity> {
  const out = new Map<Slot, Entity>();
  for (const [e, q] of sim.world.store('equipped')) if (q.owner === actor) out.set(q.slot, e);
  return out;
}

/** Total weight/bulk of an item including everything inside it. */
export function itemLoad(sim: Simulation, item: Entity): { weight: number; bulk: number } {
  const def = defOf(sim, item);
  const qty = sim.world.get(item, 'item')?.qty ?? 1;
  let weight = (def?.weight ?? 0) * qty;
  const bulk = (def?.bulk ?? 0) * qty;
  for (const child of contentsOf(sim, item)) weight += itemLoad(sim, child).weight;
  return { weight, bulk };
}

/** Load directly inside a container (and, for actors, what they wear). */
export function containerLoad(sim: Simulation, holder: Entity): { weight: number; bulk: number } {
  let weight = 0;
  let bulk = 0;
  for (const child of contentsOf(sim, holder)) {
    const l = itemLoad(sim, child);
    weight += l.weight;
    bulk += l.bulk;
  }
  if (sim.world.has(holder, 'actor')) for (const e of equipmentOf(sim, holder).values()) weight += itemLoad(sim, e).weight;
  return { weight, bulk };
}

/**
 * How much a holder carries before it is burdened. For a character that is its current
 * Might (`carryCapacity`: 20 + 3 × Might), so a level-up or a Might effect counts at
 * once; other containers have their own fixed limit.
 */
export function carryLimit(sim: Simulation, holder: Entity): number {
  const st = sim.world.get(holder, 'stats');
  if (st && sim.world.has(holder, 'actor')) return carryCapacity({ ...st.attrs, might: st.attrs.might + effectMight(sim, holder) });
  return sim.world.get(holder, 'container')?.maxWeight ?? 0;
}

/** Past this multiple of the carry limit a character cannot take on more at all. */
export const OVERLOAD = 1.5;

export type Encumbrance = 'none' | 'burdened' | 'overloaded';

/** Burdened over the carry limit (slower), overloaded at the hard limit (barely moves). */
export function encumbrance(sim: Simulation, e: Entity): Encumbrance {
  if (!sim.world.has(e, 'actor')) return 'none';
  const w = containerLoad(sim, e).weight;
  const lim = carryLimit(sim, e);
  return w > lim * OVERLOAD + 1e-6 ? 'overloaded' : w > lim + 1e-6 ? 'burdened' : 'none';
}

/** Might granted by active effects (an ox draught). */
export function effectMight(sim: Simulation, e: Entity): number {
  let n = 0;
  for (const fx of sim.world.get(e, 'effects')?.list ?? []) n += sim.db.effects.get(fx.id)?.might ?? 0;
  return n;
}

/** Why an item would not fit, as an error locale key, or null if it fits. */
export function fitError(sim: Simulation, container: Entity, item: Entity, qty?: number): string | null {
  const cap = sim.world.get(container, 'container');
  if (!cap) return 'err.not_container';
  const full = itemLoad(sim, item);
  const have = sim.world.get(item, 'item')?.qty ?? 1;
  const f = (qty ?? have) / have;
  const cur = containerLoad(sim, container);
  if (cur.bulk + full.bulk * f > cap.maxBulk + 1e-6) return 'err.no_room';
  // On a character, weight over the carry limit slows them down (burdened); up to the
  // hard limit (OVERLOAD × the limit) they can still pick things up.
  const limit = sim.world.has(container, 'actor') ? carryLimit(sim, container) * OVERLOAD : cap.maxWeight;
  // Something already inside (re-stacking within the same holder) adds no weight.
  const inside = sim.world.get(item, 'contained')?.parent === container;
  if (!inside && full.weight * f > 0 && cur.weight + full.weight * f > limit + 1e-6) return sim.world.has(container, 'actor') ? 'err.too_heavy' : 'err.no_room';
  return null;
}

export function canFit(sim: Simulation, container: Entity, item: Entity, qty?: number): boolean {
  return fitError(sim, container, item, qty) === null;
}


function clearLocation(sim: Simulation, item: Entity): void {
  sim.world.remove(item, 'contained');
  sim.world.remove(item, 'equipped');
  sim.world.remove(item, 'transform');
}

function place(sim: Simulation, item: Entity, loc: ItemLocation): void {
  clearLocation(sim, item);
  if ('container' in loc) sim.world.add(item, 'contained', { parent: loc.container });
  else if ('equip' in loc) sim.world.add(item, 'equipped', { owner: loc.equip.owner, slot: loc.equip.slot });
  else sim.world.add(item, 'transform', { region: loc.region, x: loc.x, z: loc.z, yaw: 0 });
  sim.markDirty(item);
  const root = rootOf(sim, item);
  sim.markDirty(root);
}

/** Merge into an existing stack in `container` if possible. Returns the surviving entity. */
function mergeInto(sim: Simulation, container: Entity, item: Entity): Entity {
  const it = sim.world.get(item, 'item')!;
  const def = sim.db.items.get(it.def);
  if (!def?.stackable) return item;
  for (const other of contentsOf(sim, container)) {
    if (other === item) continue;
    const o = sim.world.get(other, 'item');
    if (o && o.def === it.def && o.cond === it.cond) {
      o.qty += it.qty;
      sim.markDirty(other);
      sim.destroy(item);
      return other;
    }
  }
  return item;
}

/** Below this condition a weapon or armour piece is worn (−1 to hit, −1 defence). */
export const WORN = 0.5;
/** Condition a weapon loses per hit it lands, and armour per hit its wearer takes. */
export const WEAPON_WEAR = 0.004;
export const ARMOUR_WEAR = 0.003;

/** An item's condition, 0..1 (1 when it does not wear or is as new). */
export function conditionOf(sim: Simulation, item: Entity): number {
  return sim.world.get(item, 'item')?.cond ?? 1;
}

/** Whether a def wears with use: weapons and armour do. */
export function wears(def: ItemDef | null | undefined): boolean {
  return !!def && (!!def.weapon || !!def.armor);
}

/**
 * Wear an item down (DESIGN.md §8.4). Returns true when this wear broke it, so the
 * caller can tell the owner.
 */
export function wearItem(sim: Simulation, item: Entity, amount: number): boolean {
  const it = sim.world.get(item, 'item');
  if (!it || !wears(sim.db.items.get(it.def))) return false;
  const before = it.cond ?? 1;
  if (before <= 0) return false;
  it.cond = Math.max(0, Math.round((before - amount) * 1000) / 1000);
  sim.markDirty(item);
  return it.cond === 0;
}

export function spawnItem(sim: Simulation, def: string, qty: number, loc: ItemLocation): Entity {
  sim.db.item(def);
  const e = sim.world.create();
  sim.world.add(e, 'item', { def, qty });
  const d = sim.db.item(def);
  if (d.container) sim.world.add(e, 'container', { maxWeight: d.container.maxWeight, maxBulk: d.container.maxBulk });
  place(sim, e, loc);
  return 'container' in loc ? mergeInto(sim, loc.container, e) : e;
}

/** Split `qty` off a stack into a new entity at the same location. */
function split(sim: Simulation, item: Entity, qty: number): Entity {
  const it = sim.world.get(item, 'item')!;
  if (qty >= it.qty) return item;
  it.qty -= qty;
  sim.markDirty(item);
  const e = sim.world.create();
  sim.world.add(e, 'item', it.cond === undefined ? { def: it.def, qty } : { def: it.def, qty, cond: it.cond });
  const c = sim.world.get(item, 'contained');
  const t = sim.world.get(item, 'transform');
  if (c) sim.world.add(e, 'contained', { parent: c.parent });
  else if (t) sim.world.add(e, 'transform', { ...t });
  sim.markDirty(e);
  return e;
}

/** Returns an error locale key, or null on success. */
export function moveItem(sim: Simulation, item: Entity, loc: ItemLocation, qty?: number): string | null {
  const it = sim.world.get(item, 'item');
  if (!it) return 'err.not_item';
  if ('container' in loc) {
    if (isWithin(sim, loc.container, item)) return 'err.inside_itself';
    if (!sim.world.has(loc.container, 'container')) return 'err.not_container';
    const err = fitError(sim, loc.container, item, qty);
    if (err) return err;
  }
  if ('equip' in loc) {
    const def = sim.db.items.get(it.def);
    if (!def?.slot || def.slot !== loc.equip.slot) return 'err.wrong_slot';
    const current = equipmentOf(sim, loc.equip.owner).get(loc.equip.slot);
    if (current !== undefined && current !== item) {
      // Swap the old piece into the wearer's pack (or drop it if the pack is full).
      if (canFit(sim, loc.equip.owner, current)) place(sim, current, { container: loc.equip.owner });
      else {
        const t = sim.world.get(loc.equip.owner, 'transform')!;
        place(sim, current, { region: t.region, x: t.x, z: t.z });
      }
    }
    qty = 1;
  }
  const moving = qty !== undefined && qty < it.qty ? split(sim, item, qty) : item;
  const oldRoot = rootOf(sim, moving);
  place(sim, moving, loc);
  sim.markDirty(oldRoot);
  if ('container' in loc) mergeInto(sim, loc.container, moving);
  return null;
}

/** Count items of a def held anywhere inside the given holders. */
export function countItems(sim: Simulation, holders: Entity[], def: string): number {
  let n = 0;
  for (const [e, it] of sim.world.store('item')) {
    if (it.def !== def) continue;
    if (holders.some((h) => h !== e && isWithin(sim, e, h))) n += it.qty;
  }
  return n;
}

/** Remove `qty` items of a def from holders. All-or-nothing. */
export function takeItems(sim: Simulation, holders: Entity[], def: string, qty: number): boolean {
  if (countItems(sim, holders, def) < qty) return false;
  let left = qty;
  const found: Entity[] = [];
  for (const [e, it] of sim.world.store('item')) if (it.def === def && holders.some((h) => h !== e && isWithin(sim, e, h))) found.push(e);
  found.sort((a, b) => a - b);
  for (const e of found) {
    if (left <= 0) break;
    const it = sim.world.get(e, 'item')!;
    const take = Math.min(it.qty, left);
    left -= take;
    const root = rootOf(sim, e);
    if (take === it.qty) sim.destroy(e);
    else {
      it.qty -= take;
      sim.markDirty(e);
    }
    sim.markDirty(root);
  }
  return true;
}

/** Give items to an actor: into their pack, or onto the ground at their feet if full. */
export function giveItem(sim: Simulation, actor: Entity, def: string, qty: number): Entity {
  const t = sim.world.get(actor, 'transform')!;
  const e = spawnItem(sim, def, qty, { region: t.region, x: t.x, z: t.z });
  if (canFit(sim, actor, e)) return spawnItemMoveInto(sim, e, actor);
  sim.message(sim.world.get(actor, 'owner')?.playerId ?? null, 'msg.dropped_full', { item: def });
  return e;
}

function spawnItemMoveInto(sim: Simulation, e: Entity, container: Entity): Entity {
  place(sim, e, { container });
  return mergeInto(sim, container, e);
}

export function goldOf(sim: Simulation, holders: Entity[]): number {
  return countItems(sim, holders, 'gold');
}

/** Distance from actor to wherever `target` physically is (its root's position). */
export function reachDistance(sim: Simulation, actor: Entity, target: Entity): number {
  const a = sim.world.get(actor, 'transform');
  const root = rootOf(sim, target);
  const t = sim.world.get(root, 'transform');
  if (!a || !t || !sameSpace(a, t)) return Infinity;
  // Large usables (a city's monument, a wide gate) are reached at their edge, not their centre.
  const r = root === actor ? 0 : sim.world.get(root, 'actor')?.radius ?? Math.max(0.3, sim.world.get(root, 'usable')?.radius ?? 0);
  // No reaching or talking through walls and closed doors (DESIGN.md §7.7, §8.4).
  if (root !== actor && !navOf(sim, a).sightClear(a, t, r)) return Infinity;
  return Math.max(0, Math.hypot(a.x - t.x, a.z - t.z) - r);
}

/** Can this player's party currently access the item (carried or within reach)? */
export function playerCanReach(sim: Simulation, playerId: string, target: Entity): Entity | null {
  const root = rootOf(sim, target);
  const party = sim.partyOf(playerId).filter((e) => !sim.world.get(e, 'actor')!.dead);
  if (party.includes(root)) return root;
  for (const pc of party) if (reachDistance(sim, pc, target) <= REACH) return pc;
  return null;
}
