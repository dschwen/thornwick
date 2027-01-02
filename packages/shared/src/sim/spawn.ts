import { navOf } from './space';
import type { PartyMemberDef, Placement } from '../content/schema';
import type { LeaderBuild } from '../rules/build';
import type { Entity } from '../ecs';
import { DOOR_CLOSED, DOOR_LOCKED, DOOR_OPEN } from '../world/navgrid';
import { levelUp } from './combat';
import { equipmentOf, giveItem, moveItem, spawnItem } from './items';
import { baseDefense, carryCapacity, maxHpFor, maxMpFor } from '../rules/rules';
import type { Simulation } from './simulation';

const doorKey = (region: string, x: number, z: number): string => `${region}:${Math.floor(x)}:${Math.floor(z)}`;

function addCommon(sim: Simulation, e: Entity, region: string, x: number, z: number, yaw: number, level = 0): void {
  const nav = navOf(sim, { region, level });
  const p = nav.walkable(x, z) ? { x, z } : nav.nearestWalkable(x, z) ?? { x, z };
  sim.world.add(e, 'transform', { region, x: p.x, z: p.z, yaw, ...(level ? { level } : {}) });
  sim.world.add(e, 'mover', { path: [], index: 0, pending: null });
  sim.world.add(e, 'effects', { list: [] });
}

export function spawnCreature(sim: Simulation, defId: string, region: string, x: number, z: number, yaw = 0, level = 0): Entity {
  const def = sim.db.creature(defId);
  const e = sim.world.create();
  addCommon(sim, e, region, x, z, yaw, level);
  sim.world.add(e, 'actor', {
    name: defId,
    kind: def.kind,
    def: defId,
    model: def.model,
    color: def.color,
    faction: def.faction,
    speed: def.speed,
    radius: def.radius ?? (def.model === 'wolf' || def.model === 'crawler' ? 0.45 : def.model === 'rat' ? 0.25 : 0.35),
    activity: 'idle',
    action: '',
    actionSeq: 0,
    dead: false,
    talkingTo: null,
  });
  sim.world.add(e, 'stats', {
    level: def.level,
    xp: 0,
    cls: null,
    attrs: { ...def.attrs },
    skills: { ...def.skills },
    hp: def.hp,
    maxHp: def.hp,
    mp: def.mp,
    maxMp: def.mp,
    defense: def.defense,
    abilities: [...def.abilities],
    cooldowns: {},
    natural: def.attack ?? null,
  });
  sim.world.add(e, 'container', { maxWeight: carryCapacity(def.attrs), maxBulk: 30 });
  sim.world.add(e, 'combatant', {
    readyAt: 0,
    ai: def.kind === 'monster' ? 'aggressive' : 'passive',
    aggro: def.aggroRadius,
    home: { x, z },
    lastAttacker: null,
    manualUntil: 0,
    xp: def.xp,
    loot: def.loot ?? null,
    downedAt: 0,
  });
  if (def.schedule.length) {
    sim.world.add(e, 'schedule', { entries: [...def.schedule].sort((a, b) => a.hour - b.hour), active: -1, anchor: null, roamCooldown: 0 });
  }
  if (def.dialogue || def.shop || Object.keys(def.barks).length) {
    sim.world.add(e, 'talker', { story: def.dialogue ?? null, inkState: null, shop: def.shop ?? null, barks: def.barks, nextBark: 0 });
  }
  for (const g of def.gear) {
    const item = giveItem(sim, e, g.item, g.qty);
    const d = sim.db.item(g.item);
    if (g.equip && d.slot) moveItem(sim, item, { equip: { owner: e, slot: d.slot } });
  }
  sim.markDirty(e);
  return e;
}

export function spawnPartyMember(sim: Simulation, def: PartyMemberDef, playerId: string, region: string, x: number, z: number): Entity {
  const cls = sim.db.classes.get(def.cls);
  const e = sim.world.create();
  addCommon(sim, e, region, x, z, 0);
  sim.world.add(e, 'actor', {
    name: def.name,
    kind: 'pc',
    def: def.id,
    model: 'human',
    color: def.color,
    faction: 'player',
    speed: 4.2,
    radius: 0.35,
    activity: 'idle',
    action: '',
    actionSeq: 0,
    dead: false,
    talkingTo: null,
  });
  const maxHp = maxHpFor(cls, 1, def.attrs);
  const maxMp = maxMpFor(cls, 1, def.attrs);
  sim.world.add(e, 'stats', {
    level: 1,
    xp: 0,
    cls: def.cls,
    attrs: { ...def.attrs },
    skills: { ...def.skills },
    hp: maxHp,
    maxHp,
    mp: maxMp,
    maxMp,
    defense: baseDefense(def.attrs),
    abilities: cls ? cls.abilities.filter((a) => a.level <= 1).map((a) => a.ability) : [],
    cooldowns: {},
    natural: null,
  });
  sim.world.add(e, 'owner', { playerId, joined: nextJoin(sim, playerId) });
  sim.world.add(e, 'container', { maxWeight: carryCapacity(def.attrs), maxBulk: 30 });
  sim.world.add(e, 'combatant', {
    readyAt: 0,
    ai: cls?.defaultAi ?? 'defend',
    aggro: 12,
    home: { x, z },
    lastAttacker: null,
    manualUntil: 0,
    xp: 0,
    loot: null,
    downedAt: 0,
  });
  for (const g of def.gear) {
    const item = giveItem(sim, e, g.item, g.qty);
    const d = sim.db.item(g.item);
    if (g.equip && d.slot && !equipmentOf(sim, e).has(d.slot)) moveItem(sim, item, { equip: { owner: e, slot: d.slot } });
  }
  sim.markDirty(e);
  return e;
}

/** Party size limit per player (DESIGN.md §11.1, ROADMAP 5): the leader and three more. */
export const MAX_PARTY = 4;

/**
 * An NPC joins a player's party as a member of `clsId` (DESIGN.md §11.1): they keep their
 * name, look, attributes and gear, take the party's average level, and leave their
 * schedule and conversation behind.
 */
export function recruit(sim: Simulation, playerId: string, npc: Entity, clsId: string): 'joined' | 'full' | 'invalid' {
  const actor = sim.world.get(npc, 'actor');
  const st = sim.world.get(npc, 'stats');
  const cls = sim.db.classes.get(clsId);
  if (!actor || !st || !cls || actor.dead || sim.world.has(npc, 'owner')) return 'invalid';
  const party = sim.partyOf(playerId);
  if (party.length >= MAX_PARTY) return 'full';
  const levels = party.map((e) => sim.world.get(e, 'stats')!.level);
  const level = Math.max(1, Math.round(levels.reduce((a, b) => a + b, 0) / Math.max(1, levels.length)));
  // Party members carry a plain name like the starting four (the creature's English name).
  actor.name = sim.db.bundle.locale.en?.[`creature.${actor.def}`]?.split(' the ')[0] ?? actor.name;
  actor.kind = 'pc';
  actor.faction = 'player';
  actor.speed = 4.2;
  actor.activity = 'idle';
  actor.talkingTo = null;
  st.cls = clsId;
  st.level = 1;
  st.xp = 0;
  st.natural = null;
  st.defense = baseDefense(st.attrs);
  st.abilities = cls.abilities.filter((a) => a.level <= 1).map((a) => a.ability);
  st.talents = [];
  st.maxHp = maxHpFor(cls, 1, st.attrs);
  st.maxMp = maxMpFor(cls, 1, st.attrs);
  sim.world.add(npc, 'owner', { playerId, joined: nextJoin(sim, playerId) });
  sim.world.remove(npc, 'schedule');
  sim.world.remove(npc, 'talker');
  sim.world.remove(npc, 'authored');
  sim.setPlayerFlag(playerId, `joined_${actor.def}`, true);
  const c = sim.world.get(npc, 'combatant');
  if (c) {
    c.ai = cls.defaultAi;
    c.aggro = 12;
    c.xp = 0;
    c.loot = null;
  }
  while (st.level < level) levelUp(sim, npc);
  st.xp = Math.max(...party.map((e) => sim.world.get(e, 'stats')!.xp), 0);
  st.hp = st.maxHp;
  st.mp = st.maxMp;
  sim.markDirty(npc);
  return 'joined';
}

/**
 * A party member leaves (ROADMAP 5). They wait where they stand as a townsperson again,
 * with their own conversation back, so the party can ask them to rejoin. The leader
 * never leaves, and a party never drops to nobody.
 */
export function dismiss(sim: Simulation, playerId: string, e: Entity): boolean {
  const actor = sim.world.get(e, 'actor');
  const party = sim.partyOf(playerId);
  // The leader is the one built by the player, or the first of a written company.
  if (!actor || actor.def === LEADER_DEF || party[0] === e || !party.includes(e) || party.length < 2) return false;
  const def = sim.db.creatures.get(actor.def);
  stopAll(sim, e);
  sim.world.remove(e, 'owner');
  actor.kind = 'npc';
  actor.faction = def?.faction ?? 'villager';
  actor.activity = 'idle';
  actor.talkingTo = null;
  sim.world.add(e, 'talker', { story: def?.dialogue ?? null, inkState: null, shop: null, barks: def?.barks ?? {}, nextBark: 0 });
  const c = sim.world.get(e, 'combatant');
  if (c) {
    c.ai = 'passive';
    const t = sim.world.get(e, 'transform')!;
    c.home = { x: t.x, z: t.z };
  }
  sim.setPlayerFlag(playerId, `joined_${actor.def}`, false);
  sim.touched.add(e);
  sim.markDirty(e);
  sim.message(playerId, 'msg.left_party', { name: actor.name });
  return true;
}

function stopAll(sim: Simulation, e: Entity): void {
  sim.world.remove(e, 'intent');
  const m = sim.world.get(e, 'mover');
  if (m) Object.assign(m, { path: [], index: 0, pending: null });
}

/** The next join sequence number in a player's party. */
function nextJoin(sim: Simulation, playerId: string): number {
  let n = 0;
  for (const e of sim.partyOf(playerId)) n = Math.max(n, sim.world.get(e, 'owner')!.joined ?? 0);
  return n + 1;
}

/** `actor.def` of a player's own leader (ROADMAP 5). */
export const LEADER_DEF = 'leader';

/**
 * The player's own leader (ROADMAP 5): built from a validated LeaderBuild, the class's
 * starting kit and skills. The caller validates the build (`buildError`).
 */
export function spawnLeader(sim: Simulation, playerId: string, build: LeaderBuild, slot: number): Entity[] {
  const region = sim.startRegion;
  const base = sim.region(region).spawn;
  const cls = sim.db.classes.get(build.cls)!;
  const def: PartyMemberDef = { id: LEADER_DEF, name: build.name.trim(), cls: build.cls, color: build.color, attrs: { ...build.attrs }, skills: { ...cls.skills }, gear: cls.kit };
  return [spawnPartyMember(sim, def, playerId, region, base.x + (slot % 3) * 4 - 4, base.z + Math.floor(slot / 3) * 4)];
}

/**
 * Spawn the written company for a player around the start region's spawn point: the
 * four of party.yaml (tests, old saves, a `start: 'company'` world). Their placements
 * in the world are taken away, so nobody meets a second Brenna.
 */
export function spawnParty(sim: Simulation, playerId: string, slot: number): Entity[] {
  const region = sim.startRegion;
  const base = sim.region(region).spawn;
  const ox = (slot % 3) * 4 - 4;
  const oz = Math.floor(slot / 3) * 4;
  const members = sim.db.bundle.party.map((m, i) => spawnPartyMember(sim, m, playerId, region, base.x + ox + (i % 2) * 1.2, base.z + oz + Math.floor(i / 2) * 1.2));
  for (const m of sim.db.bundle.party) {
    const npc = [...sim.world.query('actor')].find((e) => !sim.world.has(e, 'owner') && sim.world.get(e, 'actor')!.def === m.id && sim.db.creatures.get(m.id)?.companion);
    if (npc !== undefined) sim.destroy(npc);
    sim.setPlayerFlag(playerId, `joined_${m.id}`, true);
  }
  return members;
}

/** Nav cells a door occupies: its own cell, or every cell centre within `radius` (wide gates). */
export function doorFootprint(x: number, z: number, radius: number): { x: number; z: number }[] {
  if (radius <= 0) return [{ x, z }];
  const out: { x: number; z: number }[] = [];
  const r = Math.ceil(radius);
  for (let cz = Math.floor(z - r); cz <= Math.floor(z + r); cz++) {
    for (let cx = Math.floor(x - r); cx <= Math.floor(x + r); cx++) {
      if (Math.hypot(cx + 0.5 - x, cz + 0.5 - z) <= radius) out.push({ x: cx + 0.5, z: cz + 0.5 });
    }
  }
  return out.length ? out : [{ x, z }];
}

export function setDoorNav(sim: Simulation, door: Entity): void {
  const u = sim.world.get(door, 'usable')!;
  const t = sim.world.get(door, 'transform')!;
  const nav = navOf(sim, t);
  const state = u.open ? DOOR_OPEN : u.locked ? DOOR_LOCKED : DOOR_CLOSED;
  for (const c of doorFootprint(t.x, t.z, u.radius)) nav.setDoor(c.x, c.z, state);
}

/** Recompute dynamic nav (doors, blocking furniture) for every region — after loading a save. */
export function rebuildDynamicNav(sim: Simulation): void {
  for (const r of sim.regions.values()) {
    for (const nav of [r.nav, ...r.levels.map((l) => l.nav)]) {
      nav.dyn.fill(0);
      nav.door.fill(0);
    }
  }
  // Door cells too: doors restored from a save may never have been spawned here.
  sim.doorCells.clear();
  for (const [e, u] of sim.world.store('usable')) {
    const t = sim.world.get(e, 'transform');
    if (!t || u.kind !== 'door') continue;
    for (const c of doorFootprint(t.x, t.z, u.radius)) sim.doorCells.set(doorKey(t.region, c.x, c.z), e);
  }
  for (const [e, u] of sim.world.store('usable')) {
    const t = sim.world.get(e, 'transform');
    if (!t) continue;
    if (u.kind === 'door') setDoorNav(sim, e);
    else if (u.blocks) blockUsable(sim, e, 1);
  }
}

/** Add (+1) or remove (-1) a usable's footprint from the dynamic nav layer. */
export function blockUsable(sim: Simulation, e: Entity, delta: number): void {
  const u = sim.world.get(e, 'usable')!;
  const t = sim.world.get(e, 'transform')!;
  const nav = navOf(sim, t);
  if (u.radius <= 0) {
    nav.addDynamic(t.x, t.z, delta);
    return;
  }
  const r = u.radius;
  for (let z = Math.floor(t.z - r); z <= Math.floor(t.z + r); z++) {
    for (let x = Math.floor(t.x - r); x <= Math.floor(t.x + r); x++) {
      if ((x + 0.5 - t.x) ** 2 + (z + 0.5 - t.z) ** 2 <= r * r) nav.addDynamic(x + 0.5, z + 0.5, delta);
    }
  }
}

export function spawnUsable(sim: Simulation, p: Placement, region: string): Entity {
  const e = sim.world.create();
  sim.world.add(e, 'transform', { region, x: p.x, z: p.z, yaw: p.yaw, ...(p.level ? { level: p.level } : {}) });
  const kind = p.usable ?? 'misc';
  sim.world.add(e, 'usable', {
    kind,
    def: p.def,
    open: false,
    locked: !!p.locked,
    keyId: p.keyId ?? null,
    lockDC: p.lockDC ?? 15,
    station: p.station ?? null,
    portal: p.portal ?? null,
    text: p.text ?? null,
    script: p.script ?? null,
    blocks: p.blocks ?? ['chest', 'bed', 'station', 'barrel', 'well'].includes(kind),
    radius: p.radius ?? 0,
    pushable: !!p.pushable,
    ...(p.reach ? { reach: p.reach } : {}),
  });
  if (kind === 'chest' || kind === 'barrel' || p.contents) {
    sim.world.add(e, 'container', { maxWeight: 200, maxBulk: 40 });
    for (const c of p.contents ?? []) spawnItem(sim, c.item, c.qty, { container: e });
  }
  sim.world.add(e, 'authored', { id: p.id, hours: p.hours ?? null });
  sim.authoredIndex.set(p.id, e);
  if (kind === 'door') {
    for (const c of doorFootprint(p.x, p.z, p.radius ?? 0)) sim.doorCells.set(doorKey(region, c.x, c.z), e);
    setDoorNav(sim, e);
  } else if (sim.world.get(e, 'usable')!.blocks) blockUsable(sim, e, 1);
  sim.markDirty(e);
  return e;
}

export function spawnPlacement(sim: Simulation, p: Placement, region: string): Entity {
  let e: Entity;
  if (p.type === 'creature') e = spawnCreature(sim, p.def, region, p.x, p.z, p.yaw, p.level ?? 0);
  else if (p.type === 'item') {
    e = spawnItem(sim, p.def, p.qty, { region, x: p.x, z: p.z });
    if (p.level) sim.world.get(e, 'transform')!.level = p.level;
  } else return spawnUsable(sim, p, region);
  sim.world.add(e, 'authored', { id: p.id, hours: p.hours ?? null });
  sim.authoredIndex.set(p.id, e);
  return e;
}

export function doorAtCell(sim: Simulation, region: string, x: number, z: number): Entity | undefined {
  return sim.doorCells.get(doorKey(region, x, z));
}

export function spawnRegionContent(sim: Simulation, region: string): void {
  const r = sim.region(region);
  for (const b of r.buildings) {
    if (b.ruined) continue; // shells have no door
    const yaw = b.door === 'n' || b.door === 's' ? 0 : Math.PI / 2;
    spawnUsable(sim, { id: `${b.id}.door`, type: 'usable', def: 'door', usable: 'door', x: b.doorCell.x, z: b.doorCell.z, yaw, qty: 1, locked: b.locked, keyId: b.keyId }, region);
  }
  for (const p of r.def.placements) {
    // A companion already travelling with someone is not placed a second time (ROADMAP 5).
    if (p.type === 'creature' && sim.db.creatures.get(p.def)?.companion && companionTaken(sim, p.def)) continue;
    spawnPlacement(sim, p, region);
  }
}

/** Whether a companion (creature id = party.yaml id) is in some player's party. */
function companionTaken(sim: Simulation, def: string): boolean {
  for (const e of sim.world.query('owner', 'actor')) if (sim.world.get(e, 'actor')!.def === def) return true;
  return false;
}
