import { hashOf, navOf, sameSpace } from './space';
import { felledFlag, fellTree, treeAt } from '../world/felling';
import type { Intent } from '../components';
import type { Entity } from '../ecs';
import { check, roll } from '../rules/rules';
import { alive, applyEffectTo, clearIntent, heal, isHostile, performAbility, performAttack, weaponOf } from './combat';
import { startDialogue } from './dialogue';
import { REACH, contentsOf, countItems, defOf, moveItem, rootOf, spawnItem, takeItems } from './items';
import { isMoving, openDoor, requestMove, stopMoving } from './movement';
import { settleSchedules } from './schedule';
import type { Simulation } from './simulation';
import { blockUsable, setDoorNav } from './spawn';
import { openCraft } from './trade';

export function setIntent(sim: Simulation, e: Entity, intent: Partial<Intent> & Pick<Intent, 'type'>): void {
  sim.world.add(e, 'intent', { target: null, point: null, ability: null, item: null, player: null, manual: true, repathAt: 0, ...intent });
  const c = sim.world.get(e, 'combatant');
  if (c && intent.manual !== false) c.manualUntil = sim.time + 1;
}

function rangeFor(sim: Simulation, e: Entity, intent: Intent): number {
  const ar = sim.world.get(e, 'actor')!.radius;
  const root = intent.target !== null ? rootOf(sim, intent.target) : null;
  // Large usables (a monument, a wide gate) are reached at their edge.
  const tr = root !== null ? sim.world.get(root, 'actor')?.radius ?? Math.max(0.3, sim.world.get(root, 'usable')?.radius ?? 0) : 0;
  switch (intent.type) {
    case 'attack':
      return weaponOf(sim, e).range + ar + tr;
    case 'cast': {
      const ab = sim.db.abilities.get(intent.ability ?? '');
      return (ab?.range ?? 1) + ar + tr;
    }
    case 'talk':
      return 3;
    case 'follow':
      return 3;
    case 'chop':
      return REACH + 0.5;
    default:
      return REACH + tr;
  }
}

/** Movement brings actors into range of their intent's target; then they act. */
export function intentSystem(sim: Simulation, active: Set<string>): void {
  for (const e of sim.world.query('intent', 'transform', 'actor')) {
    const t = sim.world.get(e, 'transform');
    // An earlier iteration's script may have destroyed this entity.
    if (!t || !active.has(t.region)) continue;
    const a = sim.world.get(e, 'actor')!;
    // An earlier iteration may have cleared this intent (e.g. its target died).
    const intent = sim.world.get(e, 'intent');
    if (!intent) continue;
    if (a.dead) {
      clearIntent(sim, e);
      continue;
    }
    let tp: { x: number; z: number; region: string } | null = null;
    if (intent.target !== null) {
      if (!sim.world.alive(intent.target)) {
        clearIntent(sim, e);
        continue;
      }
      const root = rootOf(sim, intent.target);
      tp = sim.posOf(root);
      if ((intent.type === 'attack' || (intent.type === 'cast' && sim.db.abilities.get(intent.ability ?? '')?.target === 'enemy')) && !alive(sim, intent.target)) {
        clearIntent(sim, e);
        continue;
      }
    } else if (intent.point) tp = { ...intent.point, region: t.region, ...(t.level ? { level: t.level } : {}) };
    if (!tp || !sameSpace(tp, t)) {
      clearIntent(sim, e);
      continue;
    }
    const d = Math.hypot(tp.x - t.x, tp.z - t.z);
    const range = rangeFor(sim, e, intent);
    const needsLos = intent.type === 'attack' || intent.type === 'cast';
    const nav = navOf(sim, t);
    const inRange = d <= range && (!needsLos || d < 1.5 || nav.lineWalkable(t, tp));
    if (!inRange) {
      if (intent.type === 'follow' && d < range + 2) continue;
      if (sim.time >= intent.repathAt || !isMoving(sim, e)) {
        intent.repathAt = sim.time + 0.7;
        requestMove(sim, e, tp);
      }
      continue;
    }
    if (intent.type === 'follow') {
      if (isMoving(sim, e)) stopMoving(sim, e);
      continue;
    }
    if (isMoving(sim, e)) stopMoving(sim, e);
    const c = sim.world.get(e, 'combatant');
    const player = intent.player ?? sim.world.get(e, 'owner')?.playerId ?? null;
    switch (intent.type) {
      case 'attack':
        if (c && sim.time >= c.readyAt) performAttack(sim, e, intent.target!);
        break;
      case 'cast':
        if (c && sim.time >= c.readyAt) {
          if (!performAbility(sim, e, intent.ability!, intent.target, intent.point) && player) sim.message(player, 'msg.cannot_cast');
          clearIntent(sim, e);
        }
        break;
      case 'use':
        clearIntent(sim, e);
        if (player) doUse(sim, e, intent.target!, player);
        break;
      case 'take':
        clearIntent(sim, e);
        if (player) doTake(sim, e, intent.target!, player);
        break;
      case 'talk':
        clearIntent(sim, e);
        if (player) startDialogue(sim, player, intent.target!, e);
        break;
      case 'useWith':
        clearIntent(sim, e);
        if (player) doUseWith(sim, e, intent.item!, intent.target!, player);
        break;
      case 'pick':
        clearIntent(sim, e);
        if (player) doPick(sim, e, intent.target!, player);
        break;
      case 'push':
        clearIntent(sim, e);
        if (player) doPush(sim, e, intent.target!, player);
        break;
      case 'chop':
        clearIntent(sim, e);
        if (player && intent.point) doChop(sim, e, intent.point, player);
        break;
    }
  }
}

/**
 * Fell a tree (DESIGN.md §8.1) with an axe someone in the party carries: the tree
 * becomes a stump (flag `felled:<region>:<i>`, saved and replicated), its nav cells
 * open, and two logs drop beside it.
 */
function doChop(sim: Simulation, e: Entity, at: { x: number; z: number }, player: string): void {
  const t = sim.world.get(e, 'transform')!;
  const w = sim.region(t.region);
  const i = treeAt(w, at.x, at.z, 0.5);
  if (i === null) return;
  const axe = [...sim.world.store('item')].some(([it, item]) => sim.db.items.get(item.def)?.tool === 'axe' && partyHolders(sim, player).includes(rootOf(sim, it)));
  if (!axe) {
    sim.message(player, 'msg.need_axe');
    return;
  }
  const p = w.props[i]!;
  fellTree(w, i);
  sim.flags[felledFlag(t.region, i)] = Math.floor(sim.minutes);
  for (let k = 0; k < 2; k++) {
    const spot = navOf(sim, t).nearestWalkable(p.x + (k ? 1.2 : -1.2), p.z + 0.4) ?? { x: p.x, z: p.z };
    spawnItem(sim, 'log', 1, { region: t.region, x: spot.x, z: spot.z });
  }
  sim.emit({ k: 'sound', region: t.region, s: 'chop', x: p.x, z: p.z });
  sim.message(player, 'msg.felled', { name: sim.world.get(e, 'actor')!.name });
}

function partyHolders(sim: Simulation, player: string): Entity[] {
  return sim.partyOf(player);
}

function tryKey(sim: Simulation, player: string, keyId: string | null): boolean {
  if (!keyId) return false;
  for (const [e, it] of sim.world.store('item')) {
    const d = sim.db.items.get(it.def);
    if (d?.keyId === keyId && partyHolders(sim, player).includes(rootOf(sim, e))) return true;
  }
  return false;
}

export function doUse(sim: Simulation, actor: Entity, target: Entity, player: string): void {
  const u = sim.world.get(target, 'usable');
  const ta = sim.world.get(target, 'actor');
  sim.world.get(actor, 'actor')!.action = 'use';
  sim.world.get(actor, 'actor')!.actionSeq++;
  sim.markDirty(actor);
  if (ta && !ta.dead) {
    startDialogue(sim, player, target, actor);
    return;
  }
  // Loot a corpse.
  if (ta?.dead && sim.world.has(target, 'container')) {
    openContainer(sim, player, target);
    return;
  }
  if (!u) {
    const def = defOf(sim, target);
    if (def?.use) sim.runScript(def.use, { player, actor, item: target });
    else if (sim.world.has(target, 'container')) openContainer(sim, player, target);
    return;
  }
  if (u.locked) {
    if (tryKey(sim, player, u.keyId)) {
      u.locked = false;
      if (u.kind === 'door') setDoorNav(sim, target);
      sim.markDirty(target);
      sim.message(player, 'msg.unlocked');
    } else {
      sim.message(player, 'msg.locked');
      return;
    }
  }
  if (u.reach) {
    // Out of reach (a high window): someone has to climb a stack of crates beside it.
    const t = sim.world.get(target, 'transform')!;
    if (stackHeightNear(sim, t, t.x, t.z, REACH_STACK_M) < u.reach) {
      sim.message(player, 'msg.too_high', { n: u.reach });
      return;
    }
  }
  if (u.script && sim.runScript(u.script, { player, actor, target })) return;
  switch (u.kind) {
    case 'door':
      if (!openDoor(sim, target, !u.open)) sim.message(player, 'msg.blocked');
      break;
    case 'chest':
    case 'barrel':
      openContainer(sim, player, target);
      break;
    case 'bed':
    case 'campfire':
      rest(sim, player, target);
      break;
    case 'station':
      openCraft(sim, player, target);
      break;
    case 'portal':
      travel(sim, player, target);
      break;
    case 'sign':
      if (u.text) sim.message(player, u.text);
      break;
    default:
      if (sim.world.has(target, 'container')) openContainer(sim, player, target);
      else sim.message(player, 'msg.nothing_happens');
  }
}

export function openContainer(sim: Simulation, player: string, container: Entity): void {
  const p = sim.player(player);
  if (!p) return;
  p.open.add(container);
  const u = sim.world.get(container, 'usable');
  if (u && !u.open) {
    u.open = true;
    sim.markDirty(container);
  }
  sim.send(player, { t: 'opened', container });
  // Replicate contents now.
  for (const c of contentsOf(sim, container)) sim.markDirty(c);
}

export function closeContainer(sim: Simulation, player: string, container: Entity): void {
  const p = sim.player(player);
  if (!p || !p.open.delete(container)) return;
  const u = sim.world.get(container, 'usable');
  const stillOpen = [...sim.players.values()].some((o) => o.open.has(container));
  if (u && u.kind !== 'door' && !stillOpen) {
    u.open = false;
    sim.markDirty(container);
  }
}

export function doTake(sim: Simulation, actor: Entity, item: Entity, player: string): void {
  if (!sim.world.has(item, 'item')) return;
  const err = moveItem(sim, item, { container: actor });
  if (err) sim.message(player, err);
  else sim.emit({ k: 'sound', region: sim.world.get(actor, 'transform')!.region, s: 'pickup', x: 0, z: 0 });
}

export function doUseWith(sim: Simulation, actor: Entity, item: Entity, target: Entity, player: string): void {
  const def = defOf(sim, item);
  const u = sim.world.get(target, 'usable');
  if (def?.kind === 'key' && u && u.keyId && def.keyId === u.keyId) {
    u.locked = !u.locked;
    if (u.locked && u.kind === 'door') u.open = false;
    if (u.kind === 'door') setDoorNav(sim, target);
    sim.markDirty(target);
    sim.message(player, u.locked ? 'msg.locked_it' : 'msg.unlocked');
    return;
  }
  if (u?.script && sim.runScript(u.script, { player, actor, target, item })) return;
  if (def?.use && sim.runScript(def.use, { player, actor, target, item })) return;
  sim.message(player, 'msg.nothing_happens');
}

export function doPick(sim: Simulation, actor: Entity, target: Entity, player: string): void {
  const u = sim.world.get(target, 'usable');
  if (!u?.locked) {
    sim.message(player, 'msg.not_locked');
    return;
  }
  const party = [actor];
  if (countItems(sim, party, 'lockpick') < 1) {
    sim.message(player, 'msg.need_lockpick');
    return;
  }
  const st = sim.world.get(actor, 'stats')!;
  const r = check(st, 'lockpicking', u.lockDC, sim.rng);
  if (r.success) {
    u.locked = false;
    if (u.kind === 'door') setDoorNav(sim, target);
    sim.markDirty(target);
    sim.message(player, 'msg.pick_ok', { roll: r.total, dc: r.dc });
  } else {
    sim.message(player, 'msg.pick_fail', { roll: r.total, dc: r.dc });
    if (sim.rng.next() < 0.4) {
      takeItems(sim, party, 'lockpick', 1);
      sim.message(player, 'msg.pick_broke');
    }
  }
}

/** A stack of crates must stand this close to a high window to reach it. */
const REACH_STACK_M = 1.8;

/** Crates stack at most this high (DESIGN.md §1). */
const MAX_STACK = 3;

const stackable = (u: { pushable: boolean; def: string }): boolean => u.pushable && u.def === 'crate';

/** The crates in the cell at (x, z) in t's space. */
function stackAt(sim: Simulation, t: { region: string; level?: number }, x: number, z: number): Entity[] {
  const out: Entity[] = [];
  for (const e of sim.world.query('usable', 'transform')) {
    const u = sim.world.get(e, 'usable')!;
    const o = sim.world.get(e, 'transform')!;
    if (stackable(u) && sameSpace(o, t) && Math.floor(o.x) === Math.floor(x) && Math.floor(o.z) === Math.floor(z)) out.push(e);
  }
  return out;
}

/** The highest stack of crates within `r` metres of a point: the crate count. */
export function stackHeightNear(sim: Simulation, t: { region: string; level?: number }, x: number, z: number, r: number): number {
  let best = 0;
  for (const e of sim.world.query('usable', 'transform')) {
    const u = sim.world.get(e, 'usable')!;
    const o = sim.world.get(e, 'transform')!;
    if (stackable(u) && sameSpace(o, t) && Math.hypot(o.x - x, o.z - z) <= r) best = Math.max(best, (u.stack ?? 0) + 1);
  }
  return best;
}

export function doPush(sim: Simulation, actor: Entity, target: Entity, player: string): void {
  const u = sim.world.get(target, 'usable');
  const t = sim.world.get(target, 'transform');
  const a = sim.world.get(actor, 'transform')!;
  if (!u?.pushable || !t) {
    sim.message(player, 'msg.wont_budge');
    return;
  }
  const dx = t.x - a.x;
  const dz = t.z - a.z;
  // Pushes go one cell along the main axis away from the pusher, so crates line up
  // on the grid and stack predictably.
  let nx = t.x + (Math.abs(dx) >= Math.abs(dz) ? Math.sign(dx) || 1 : 0);
  let nz = t.z + (Math.abs(dx) >= Math.abs(dz) ? 0 : Math.sign(dz));
  const nav = navOf(sim, t);
  const sameCell = Math.floor(nx) === Math.floor(t.x) && Math.floor(nz) === Math.floor(t.z);
  // Nothing may sit on a crate that moves.
  if (stackAt(sim, t, t.x, t.z).some((o) => o !== target && (sim.world.get(o, 'usable')!.stack ?? 0) > (u.stack ?? 0))) {
    sim.message(player, 'msg.wont_budge');
    return;
  }
  // Pushed against another crate, a crate climbs onto it (DESIGN.md §1: a crate stacked
  // on another crate to reach a window).
  const under = sameCell ? [] : stackAt(sim, t, nx, nz).filter((o) => o !== target);
  let stack = 0;
  if (stackable(u) && under.length) {
    const top = Math.max(...under.map((o) => sim.world.get(o, 'usable')!.stack ?? 0));
    if (top + 1 >= MAX_STACK) {
      sim.message(player, 'msg.wont_budge');
      return;
    }
    const base = sim.world.get(under[0]!, 'transform')!;
    nx = base.x;
    nz = base.z;
    stack = top + 1;
  } else if (!sameCell && !nav.walkable(nx, nz)) {
    sim.message(player, 'msg.wont_budge');
    return;
  }
  if (u.blocks) blockUsable(sim, target, -1);
  t.x = nx;
  t.z = nz;
  if (stack) u.stack = stack;
  else delete u.stack;
  if (u.blocks) blockUsable(sim, target, 1);
  sim.emit({ k: 'sound', region: t.region, s: 'push', x: t.x, z: t.z });
  sim.markDirty(target);
}

export function consumeItem(sim: Simulation, actor: Entity, item: Entity, player: string): void {
  const def = defOf(sim, item);
  if (!def?.consumable) {
    sim.message(player, 'msg.cannot_consume');
    return;
  }
  const c = def.consumable;
  if (c.heal) heal(sim, actor, roll(sim.rng, c.heal));
  if (c.mana) {
    const st = sim.world.get(actor, 'stats')!;
    st.mp = Math.min(st.maxMp, st.mp + roll(sim.rng, c.mana));
  }
  if (c.effect) applyEffectTo(sim, actor, c.effect);
  takeItems(sim, [rootOf(sim, item)], def.id, 1);
  sim.message(player, 'msg.consumed', { name: sim.world.get(actor, 'actor')!.name, item: def.id });
  sim.markDirty(actor);
}

/** Rest at a bed or campfire: 8 hours pass, everyone heals (DESIGN.md §7.6). */
export function rest(sim: Simulation, player: string, at: Entity): void {
  const t = sim.world.get(at, 'transform')!;
  const danger = (hashOf(sim, t)?.query(t.x, t.z, 20) ?? []).some(
    (o) => alive(sim, o) && sim.world.get(o, 'actor')!.kind === 'monster' && sim.partyOf(player).some((p) => isHostile(sim, p, o)),
  );
  if (danger || sim.player(player)?.inCombat) {
    sim.message(player, 'msg.rest_danger');
    return;
  }
  // In co-op every party must gather at the resting place.
  for (const p of sim.players.values()) {
    const ok = sim.partyOf(p.id).filter((e) => alive(sim, e)).every((e) => {
      const et = sim.world.get(e, 'transform')!;
      return sameSpace(et, t) && Math.hypot(et.x - t.x, et.z - t.z) < 15;
    });
    if (!ok) {
      sim.message(player, 'msg.rest_wait');
      return;
    }
  }
  sim.minutes += 8 * 60;
  for (const p of sim.players.values()) {
    for (const e of sim.partyOf(p.id)) {
      const st = sim.world.get(e, 'stats')!;
      const a = sim.world.get(e, 'actor')!;
      a.dead = false;
      st.hp = st.maxHp;
      st.mp = st.maxMp;
      sim.markDirty(e);
    }
  }
  settleSchedules(sim);
  sim.emit({ k: 'rested', to: null });
  sim.message(null, 'msg.rested');
}

/** Take the player's nearby party through a portal (stairs, crypt entrance). */
export function travel(sim: Simulation, player: string, portal: Entity): void {
  const u = sim.world.get(portal, 'usable')!;
  const pt = sim.world.get(portal, 'transform')!;
  if (!u.portal || !sim.regions.has(u.portal.region)) return;
  const dest = u.portal;
  const nav = navOf(sim, dest);
  const members = sim.partyOf(player).filter((e) => {
    const t = sim.world.get(e, 'transform')!;
    return sameSpace(t, pt) && Math.hypot(t.x - pt.x, t.z - pt.z) < 14;
  });
  members.forEach((e, i) => {
    const t = sim.world.get(e, 'transform')!;
    const p = nav.nearestWalkable(dest.x + (i % 2) * 1.2, dest.z + Math.floor(i / 2) * 1.2) ?? dest;
    stopMoving(sim, e);
    clearIntent(sim, e);
    t.region = dest.region;
    if (dest.level) t.level = dest.level;
    else delete t.level;
    t.x = p.x;
    t.z = p.z;
    sim.markDirty(e);
  });
  sim.player(player)?.open.clear();
  sim.emit({ k: 'sound', region: dest.region, s: 'portal', x: dest.x, z: dest.z });
}
