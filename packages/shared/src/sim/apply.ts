import type { AiPreset } from '../components';
import { revealRegion } from './fog';
import { treeAt } from '../world/felling';
import { SLOTS } from '../content/schema';
import type { Entity } from '../ecs';
import { alive, awardXp, clearIntent, heal, kill, learnTalent, trainSkill } from './combat';
import type { Command, DevOp } from './commands';
import { dialogueChoose, dialogueKeyword, dialogueVote, endDialogue, stopWatching } from './dialogue';
import { closeContainer, consumeItem, setIntent } from './interact';
import { REACH, giveItem, isWithin, moveItem, playerCanReach, reachDistance, rootOf, spawnItem } from './items';
import { moveGroup, stopMoving } from './movement';
import { setQuestStage } from './quests';
import { setRegionState } from './story';
import { exportParty, serializeSave } from './save';
import type { Simulation } from './simulation';
import { blockUsable, dismiss, spawnCreature } from './spawn';
import { craft, buy, repair, sell } from './trade';

const AI: AiPreset[] = ['passive', 'defend', 'ranged', 'healer', 'aggressive'];
const finite = (...n: unknown[]): boolean => n.every((v) => typeof v === 'number' && Number.isFinite(v));

export interface ApplyOptions {
  /** False in co-op with several players (pause becomes a vote, see host). */
  soloTime: boolean;
}

/**
 * Validate and apply one command. Invalid input is ignored, never thrown:
 * a malicious or buggy client must not be able to crash the host.
 */
export function applyCommand(sim: Simulation, cmd: Command, player: string, opts: ApplyOptions): void {
  const p = sim.player(player);
  if (!p || typeof cmd !== 'object' || cmd === null) return;
  const mine = (id: unknown): id is Entity => typeof id === 'number' && sim.world.alive(id) && sim.ownedBy(id, player);
  const myAlive = (id: unknown): id is Entity => mine(id) && alive(sim, id);
  const ids = (list: unknown): Entity[] => (Array.isArray(list) ? list.filter(myAlive).slice(0, 12) : []);
  const exists = (id: unknown): id is Entity => typeof id === 'number' && sim.world.alive(id) && !sim.world.has(id, 'hidden');

  switch (cmd.t) {
    case 'move': {
      const list = ids(cmd.ids);
      if (!list.length || !finite(cmd.x, cmd.z)) return;
      const queue = cmd.queue === true;
      for (const e of list) {
        if (!queue) clearIntent(sim, e);
        const c = sim.world.get(e, 'combatant');
        if (c) c.manualUntil = sim.time + 3;
      }
      moveGroup(sim, list, { x: cmd.x, z: cmd.z }, cmd.formation ?? p.formation, finite(cmd.facing) ? cmd.facing : undefined, queue);
      if (cmd.formation && ['v', 'line', 'column', 'wedge', 'loose'].includes(cmd.formation)) p.formation = cmd.formation;
      return;
    }
    case 'stop':
      for (const e of ids(cmd.ids)) {
        clearIntent(sim, e);
        stopMoving(sim, e);
      }
      return;
    case 'setAi':
      if (!AI.includes(cmd.ai)) return;
      for (const e of Array.isArray(cmd.ids) ? cmd.ids.filter(mine) : []) {
        const c = sim.world.get(e, 'combatant');
        if (c) c.ai = cmd.ai;
        sim.markDirty(e);
      }
      return;
    case 'setLeader':
      return; // leader = first living member; ordering is a client concern
    case 'dismiss':
      if (mine(cmd.id)) dismiss(sim, player, cmd.id);
      return;
    case 'learnTalent':
      if (mine(cmd.id) && typeof cmd.talent === 'string') learnTalent(sim, cmd.id, cmd.talent);
      return;
    case 'trainSkill':
      if (mine(cmd.id) && typeof cmd.skill === 'string') trainSkill(sim, cmd.id, cmd.skill);
      return;
    case 'attack': {
      if (!exists(cmd.target) || !sim.world.has(cmd.target, 'actor') || !alive(sim, cmd.target)) return;
      for (const e of ids(cmd.ids)) if (sim.hostile(e, cmd.target) || sim.world.get(cmd.target, 'actor')!.kind === 'monster') setIntent(sim, e, { type: 'attack', target: cmd.target });
      return;
    }
    case 'cast': {
      if (!myAlive(cmd.id) || typeof cmd.ability !== 'string') return;
      const ab = sim.db.abilities.get(cmd.ability);
      if (!ab) return;
      if (ab.target === 'point') {
        if (!finite(cmd.x, cmd.z)) return;
        setIntent(sim, cmd.id, { type: 'cast', ability: ab.id, point: { x: cmd.x!, z: cmd.z! } });
      } else {
        const target = ab.target === 'self' ? cmd.id : cmd.target;
        if (!exists(target)) return;
        setIntent(sim, cmd.id, { type: 'cast', ability: ab.id, target });
      }
      return;
    }
    case 'use':
    case 'talk':
    case 'pick':
    case 'push':
      if (!myAlive(cmd.id) || !exists(cmd.target)) return;
      setIntent(sim, cmd.id, { type: cmd.t, target: cmd.target, player });
      return;
    case 'chop': {
      if (!myAlive(cmd.id) || !finite(cmd.x, cmd.z)) return;
      const t = sim.world.get(cmd.id, 'transform')!;
      if (t.level) return; // trees grow on the ground
      const i = treeAt(sim.region(t.region), cmd.x, cmd.z);
      if (i === null) return;
      const p = sim.region(t.region).props[i]!;
      setIntent(sim, cmd.id, { type: 'chop', point: { x: p.x, z: p.z }, player });
      return;
    }
    case 'take':
      if (!myAlive(cmd.id) || !exists(cmd.item) || !sim.world.has(cmd.item, 'item')) return;
      // Only from the world or from containers this player has open / carries.
      if (sim.world.has(cmd.item, 'transform')) setIntent(sim, cmd.id, { type: 'take', target: cmd.item, player });
      else if (canAccess(sim, player, cmd.item)) {
        const err = moveItem(sim, cmd.item, { container: cmd.id });
        if (err) sim.message(player, err);
      }
      return;
    case 'useWith':
      if (!myAlive(cmd.id) || !exists(cmd.target) || !exists(cmd.item) || !canAccess(sim, player, cmd.item)) return;
      setIntent(sim, cmd.id, { type: 'useWith', target: cmd.target, item: cmd.item, player });
      return;
    case 'moveItem': {
      const item = cmd.item;
      if (!exists(item) || !sim.world.has(item, 'item') || !canAccess(sim, player, item)) return;
      const qty = finite(cmd.qty) && cmd.qty! > 0 ? Math.floor(cmd.qty!) : undefined;
      const to = cmd.to;
      if ('container' in to) {
        if (!exists(to.container) || !canAccess(sim, player, to.container, true)) return;
        const err = moveItem(sim, item, { container: to.container }, qty);
        if (err) sim.message(player, err);
      } else if ('equip' in to) {
        if (!myAlive(to.actor) || !SLOTS.includes(to.equip)) return;
        const err = moveItem(sim, item, { equip: { owner: to.actor, slot: to.equip } });
        if (err) sim.message(player, err);
      } else if ('ground' in to) {
        if (!myAlive(to.ground)) return;
        const t = sim.world.get(to.ground, 'transform')!;
        moveItem(sim, item, { region: t.region, x: t.x + (sim.rng.next() - 0.5) * 0.6, z: t.z + (sim.rng.next() - 0.5) * 0.6 }, qty);
      }
      return;
    }
    case 'consume':
      if (!myAlive(cmd.id) || !exists(cmd.item) || !canAccess(sim, player, cmd.item)) return;
      consumeItem(sim, cmd.id, cmd.item, player);
      return;
    case 'closeContainer':
      if (typeof cmd.container === 'number') closeContainer(sim, player, cmd.container);
      return;
    case 'say':
      if (finite(cmd.vote)) dialogueVote(sim, player, cmd.vote!);
      else if (cmd.bye && !sim.player(player)?.dialogue) stopWatching(sim, player);
      else if (cmd.bye) endDialogue(sim, player);
      else if (typeof cmd.keyword === 'string' && cmd.keyword.length < 40) dialogueKeyword(sim, player, cmd.keyword);
      else if (finite(cmd.choice)) dialogueChoose(sim, player, cmd.choice!);
      return;
    case 'buy':
      if (typeof cmd.shop === 'string' && typeof cmd.item === 'string' && finite(cmd.qty) && myAlive(cmd.actor)) buy(sim, player, cmd.shop, cmd.item, cmd.qty, cmd.actor);
      return;
    case 'sell':
      if (typeof cmd.shop === 'string' && exists(cmd.item) && myAlive(cmd.actor)) sell(sim, player, cmd.shop, cmd.item, cmd.actor);
      return;
    case 'repair':
      if (typeof cmd.shop === 'string' && exists(cmd.item) && myAlive(cmd.actor)) repair(sim, player, cmd.shop, cmd.item, cmd.actor);
      return;
    case 'craft':
      if (exists(cmd.station) && typeof cmd.recipe === 'string' && myAlive(cmd.actor)) craft(sim, player, cmd.station, cmd.recipe, cmd.actor);
      return;
    case 'rest':
      if (exists(cmd.at) && sim.world.get(cmd.at, 'usable')) {
        const pc = sim.partyOf(player).find((e) => alive(sim, e) && reachDistance(sim, e, cmd.at) <= REACH * 2);
        if (pc !== undefined) setIntent(sim, pc, { type: 'use', target: cmd.at, player });
      }
      return;
    case 'options':
      if (typeof cmd.autoPause === 'boolean') p.autoPause.sighted = cmd.autoPause;
      else if (cmd.autoPause && typeof cmd.autoPause === 'object')
        for (const k of ['sighted', 'lowHp', 'spellDone', 'roundEnd'] as const) if (typeof cmd.autoPause[k] === 'boolean') p.autoPause[k] = cmd.autoPause[k]!;
      return;
    case 'pause':
    case 'tactical':
      return; // handled by the host (votes / slow motion)
    case 'exportParty':
      sim.send(player, { t: 'partyFile', data: JSON.stringify(exportParty(sim, player)) });
      return;
    case 'save':
      if (opts.soloTime) sim.send(player, { t: 'save', data: JSON.stringify(serializeSave(sim)) });
      return;
    case 'dev':
      if (sim.dev && cmd.op && typeof cmd.op === 'object' && typeof (cmd.op as { op?: unknown }).op === 'string') applyDev(sim, cmd.op, player);
      return;
  }
}

/** Items the player's party carries, or that sit in a container the player has open nearby. */
function canAccess(sim: Simulation, player: string, e: Entity, asDestination = false): boolean {
  const root = rootOf(sim, e);
  if (sim.partyOf(player).includes(root)) return true;
  const p = sim.player(player)!;
  for (const c of p.open) if (isWithin(sim, e, c) && playerCanReach(sim, player, c) !== null) return true;
  if (asDestination && sim.world.has(e, 'container') && playerCanReach(sim, player, e) !== null) return true;
  return false;
}

function applyDev(sim: Simulation, op: DevOp, player: string): void {
  const leader = sim.leaderOf(player);
  const lt = leader !== null ? sim.world.get(leader, 'transform')! : null;
  switch (op.op) {
    case 'advanceTime':
      if (finite(op.minutes)) sim.minutes += Math.max(0, Math.min(op.minutes, 24 * 60 * 7));
      return;
    case 'spawn': {
      const region = op.region ?? lt?.region ?? sim.startRegion;
      if (!finite(op.x, op.z) || !sim.regions.has(region)) return;
      let e: Entity | null = null;
      if (op.kind === 'creature' && sim.db.creatures.has(op.def)) e = spawnCreature(sim, op.def, region, op.x, op.z);
      else if (op.kind === 'item' && sim.db.items.has(op.def)) e = spawnItem(sim, op.def, Math.max(1, op.qty ?? 1), { region, x: op.x, z: op.z });
      if (e !== null) {
        // Editor placements get an authored id so "export region" writes them back to content.
        let n = 1;
        while (sim.authoredIndex.has(`ed_${op.def}_${n}`)) n++;
        const id = `ed_${op.def}_${n}`;
        sim.world.add(e, 'authored', { id, hours: null });
        sim.authoredIndex.set(id, e);
        sim.touched.add(e);
      }
      return;
    }
    case 'moveEntity': {
      const t = sim.world.get(op.id, 'transform');
      if (t && finite(op.x, op.z)) {
        const u = sim.world.get(op.id, 'usable');
        if (u?.blocks) blockUsable(sim, op.id, -1);
        t.x = op.x;
        t.z = op.z;
        if (u?.blocks) blockUsable(sim, op.id, 1);
        stopMoving(sim, op.id);
        const c = sim.world.get(op.id, 'combatant');
        if (c) c.home = { x: op.x, z: op.z };
        sim.markDirty(op.id);
      }
      return;
    }
    case 'delete':
      if (sim.world.alive(op.id) && !sim.world.has(op.id, 'owner')) sim.destroy(op.id);
      return;
    case 'revealMap': {
      // Dev: lift the fog of war over a region (default: where the party is).
      const lead = sim.partyOf(player)[0];
      const here = lead !== undefined ? sim.world.get(lead, 'transform')?.region : undefined;
      const region = typeof op.region === 'string' ? op.region : here;
      if (region) revealRegion(sim, player, region);
      return;
    }
    case 'regionState':
      // Dev: put a region into a story state (DESIGN.md §12.5), e.g. Aumen's ruin.
      if (typeof op.region === 'string' && typeof op.state === 'string') setRegionState(sim, op.region, op.state);
      return;
    case 'xp':
      // Dev: experience for the whole party, shared as a fight's would be.
      if (finite(op.amount)) awardXp(sim, player, Math.max(0, Math.min(op.amount, 1e6)));
      return;
    case 'teleport':
      if (!sim.regions.has(op.region) || !finite(op.x, op.z)) return;
      for (const [i, e] of sim.partyOf(player).entries()) {
        const t = sim.world.get(e, 'transform')!;
        const nav = sim.region(op.region).nav;
        const p = nav.nearestWalkable(op.x + (i % 2), op.z + Math.floor(i / 2)) ?? { x: op.x, z: op.z };
        stopMoving(sim, e);
        t.region = op.region;
        delete t.level;
        t.x = p.x;
        t.z = p.z;
        sim.markDirty(e);
      }
      return;
    case 'give':
      if (leader !== null && sim.db.items.has(op.item)) giveItem(sim, leader, op.item, Math.max(1, Math.min(999, op.qty | 0)));
      return;
    case 'flag':
      sim.setFlag(op.name, op.value);
      return;
    case 'quest':
      setQuestStage(sim, op.id, op.stage);
      return;
    case 'heal':
      for (const e of sim.partyOf(player)) heal(sim, e, 9999);
      return;
    case 'kill':
      if (sim.world.has(op.id, 'actor') && alive(sim, op.id)) kill(sim, op.id, leader);
      return;
    case 'god': {
      const p = sim.player(player);
      if (p) p.god = !!op.on;
      return;
    }
    case 'setSchedule': {
      const s = sim.world.get(op.id, 'schedule');
      if (!s || !Array.isArray(op.entries)) return;
      s.entries = op.entries.filter((x) => finite(x.hour, x.roam) && typeof x.place === 'string').sort((a, b) => a.hour - b.hour);
      s.active = -1;
      sim.markDirty(op.id);
      return;
    }
    case 'navPaint': {
      if (!sim.regions.has(op.region) || !finite(op.x, op.z)) return;
      const r = sim.region(op.region);
      const cx = Math.floor(op.x);
      const cz = Math.floor(op.z);
      if (!r.nav.inside(cx, cz)) return;
      r.nav.setBlocked(cx, cz, op.block);
      r.def.navOverrides = r.def.navOverrides.filter((o) => o.x !== cx || o.z !== cz);
      r.def.navOverrides.push({ x: cx, z: cz, block: op.block });
      return;
    }
    case 'exportRegion': {
      if (!sim.regions.has(op.region)) return;
      sim.send(player, { t: 'export', region: op.region, data: exportRegion(sim, op.region) });
      return;
    }
  }
}

/** Current authored placements of a region (after editor changes), for writing back to content. */
export function exportRegion(sim: Simulation, region: string): string {
  const r = sim.region(region);
  const round = (v: number): number => Math.round(v * 100) / 100;
  const placements: Record<string, unknown>[] = [];
  const known = new Set<string>();
  for (const p of r.def.placements) {
    known.add(p.id);
    if (sim.removedAuthored.has(p.id)) continue;
    const e = sim.authoredIndex.get(p.id);
    const t = e !== undefined ? sim.world.get(e, 'transform') : undefined;
    placements.push(t && t.region === region ? { ...p, x: round(t.x), z: round(t.z), ...(t.level ? { level: t.level } : { level: undefined }) } : { ...p });
  }
  // Entities placed with the editor during this session.
  for (const [id, e] of sim.authoredIndex) {
    if (known.has(id) || !id.startsWith('ed_') || !sim.world.alive(e)) continue;
    const t = sim.world.get(e, 'transform');
    if (!t || t.region !== region) continue;
    const actor = sim.world.get(e, 'actor');
    const item = sim.world.get(e, 'item');
    if (actor) placements.push({ id, type: 'creature', def: actor.def, x: round(t.x), z: round(t.z) });
    else if (item) placements.push({ id, type: 'item', def: item.def, x: round(t.x), z: round(t.z), ...(item.qty > 1 ? { qty: item.qty } : {}) });
  }
  const schedules: Record<string, unknown> = {};
  for (const p of r.def.placements) {
    const e = sim.authoredIndex.get(p.id);
    const s = e !== undefined ? sim.world.get(e, 'schedule') : undefined;
    if (s) schedules[p.def] = s.entries;
  }
  return JSON.stringify({ region, placements, navOverrides: r.def.navOverrides, schedules });
}
