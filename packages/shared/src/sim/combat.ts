import { hashOf, navOf } from './space';
import { rangedPenalty, sightFactor } from '../world/weather';
import type { Combatant, Intent } from '../components';
import { SKILLS, type AbilityDef } from '../content/schema';
import type { Entity } from '../ecs';
import {
  ROUND_SECONDS,
  SEGMENT_SECONDS,
  initiative,
  levelForXp,
  maxHpFor,
  maxMpFor,
  mod,
  applyEffect,
  attack,
  effectModifiers,
  roll,
  type Attrs,
} from '../rules/rules';
import { ARMOUR_WEAR, effectMight, equipmentOf, spawnItem, WEAPON_WEAR, wearItem, WORN } from './items';
import { requestMove, stopMoving } from './movement';
import type { Simulation } from './simulation';

export interface Weapon {
  /** The wielded item, if any (it wears with every hit). */
  item?: Entity;
  /** To-hit adjustment from the weapon's condition. */
  attackMod?: number;
  damage: string;
  speed: number;
  range: number;
  ranged: boolean;
  skill: string;
  attr: keyof Attrs;
  fx: string;
}

const UNARMED: Weapon = { damage: '1d3', speed: 4, range: 1.2, ranged: false, skill: 'melee', attr: 'might', fx: 'punch' };

export function isHostile(sim: Simulation, a: Entity, b: Entity): boolean {
  const fa = sim.world.get(a, 'actor')?.faction;
  const fb = sim.world.get(b, 'actor')?.faction;
  if (!fa || !fb) return false;
  return sim.db.hostile(fa, fb);
}

export function effectMods(sim: Simulation, e: Entity): { attack: number; defense: number; damage: number; speedMul: number } {
  const out = { attack: 0, defense: 0, damage: 0, speedMul: 1 };
  for (const id of sim.world.get(e, 'stats')?.talents ?? []) {
    const t = sim.db.talents.get(id);
    if (!t) continue;
    out.attack += t.attack;
    out.defense += t.defense;
    out.damage += t.damage;
  }
  const fx = effectModifiers(sim.world.get(e, 'effects')?.list ?? [], (id) => sim.db.effects.get(id));
  out.attack += fx.attack;
  out.defense += fx.defense;
  out.damage += fx.damage;
  out.speedMul *= fx.speedMul;
  return out;
}

export function weaponOf(sim: Simulation, e: Entity): Weapon {
  const main = equipmentOf(sim, e).get('mainhand');
  if (main !== undefined) {
    const it = sim.world.get(main, 'item')!;
    const def = sim.db.items.get(it.def);
    // A broken weapon is no better than a fist (DESIGN.md §8.4).
    if (def?.weapon && (it.cond ?? 1) > 0) {
      const w = def.weapon;
      return { item: main, attackMod: (it.cond ?? 1) < WORN ? -1 : 0, damage: w.damage, speed: w.speed, range: w.range, ranged: w.ranged, skill: w.skill, attr: w.attr, fx: w.ranged ? 'arrow' : 'slash' };
    }
  }
  const nat = sim.world.get(e, 'stats')?.natural;
  if (nat) return { damage: nat.damage, speed: nat.speed, range: nat.range, ranged: nat.range > 3, skill: 'melee', attr: 'might', fx: nat.range > 3 ? 'arrow' : 'bite' };
  return UNARMED;
}

export function defenseOf(sim: Simulation, e: Entity): number {
  const st = sim.world.get(e, 'stats');
  if (!st) return 10;
  let d = st.defense;
  for (const item of equipmentOf(sim, e).values()) {
    const it = sim.world.get(item, 'item')!;
    const base = sim.db.items.get(it.def)?.armor?.defense ?? 0;
    const cond = it.cond ?? 1;
    // Broken armour gives nothing; worn armour one point less.
    d += cond <= 0 ? 0 : cond < WORN ? Math.max(0, base - 1) : base;
  }
  return d + effectMods(sim, e).defense;
}

export function alive(sim: Simulation, e: Entity): boolean {
  const a = sim.world.get(e, 'actor');
  return !!a && !a.dead && !sim.world.has(e, 'hidden');
}

function setIntent(sim: Simulation, e: Entity, intent: Partial<Intent> & Pick<Intent, 'type'>): void {
  sim.world.add(e, 'intent', { target: null, point: null, ability: null, item: null, player: null, manual: false, repathAt: 0, ...intent });
}

export function clearIntent(sim: Simulation, e: Entity): void {
  sim.world.remove(e, 'intent');
}

function nearestHostile(sim: Simulation, e: Entity, radius: number, filter?: (o: Entity) => boolean): Entity | null {
  const t = sim.world.get(e, 'transform')!;
  const nav = navOf(sim, t);
  let best: Entity | null = null;
  let bestD = Infinity;
  for (const o of hashOf(sim, t)?.query(t.x, t.z, radius) ?? []) {
    if (o === e || !alive(sim, o) || !isHostile(sim, e, o)) continue;
    if (filter && !filter(o)) continue;
    const ot = sim.world.get(o, 'transform')!;
    const d = Math.hypot(ot.x - t.x, ot.z - t.z);
    if (d < bestD && nav.lineWalkable(t, ot)) {
      bestD = d;
      best = o;
    }
  }
  return best;
}

function abilityReady(sim: Simulation, e: Entity, ab: AbilityDef): boolean {
  const st = sim.world.get(e, 'stats')!;
  return st.mp >= ab.cost && (st.cooldowns[ab.id] ?? 0) <= sim.time;
}

/** AI decisions (monsters and party presets) plus downed/wipe handling. */
export function combatSystem(sim: Simulation, active: Set<string>): void {
  const engagedPlayers = new Set<string>();
  // Rounds (DESIGN.md §11.2): every ROUND_SECONDS each fighter rolls initiative, and its
  // next action waits for that segment of the round.
  const round = Math.floor(sim.time / ROUND_SECONDS);
  const newRound = round !== Math.floor(sim.prevTime / ROUND_SECONDS);
  for (const e of sim.world.query('combatant', 'actor', 'transform')) {
    if (!sim.world.alive(e)) continue;
    const t = sim.world.get(e, 'transform')!;
    if (!active.has(t.region)) continue;
    const a = sim.world.get(e, 'actor')!;
    const c = sim.world.get(e, 'combatant')!;
    const intent = sim.world.get(e, 'intent');
    if (a.dead) {
      if (a.kind === 'pc') reviveCheck(sim, e, c);
      continue;
    }
    if (intent?.type === 'attack' && intent.target !== null) {
      const owner = sim.world.get(intent.target, 'owner')?.playerId;
      if (owner) engagedPlayers.add(owner);
      const mine = sim.world.get(e, 'owner')?.playerId;
      if (mine) engagedPlayers.add(mine);
    }
    const fighting = intent?.type === 'attack' || intent?.type === 'cast';
    if (newRound && fighting) {
      const st = sim.world.get(e, 'stats');
      c.initiative = initiative(sim.rng, st?.attrs.finesse ?? 10, weaponOf(sim, e).speed);
      c.readyAt = Math.max(c.readyAt, round * ROUND_SECONDS + c.initiative * SEGMENT_SECONDS);
    } else if (!fighting && c.initiative !== undefined) delete c.initiative;
    // Think twice a second, staggered by entity id. Derived from the clock alone so
    // untouched authored creatures need no saved AI timer.
    const phase = (e % 10) * 0.1;
    if (Math.floor(sim.time * 2 + phase) === Math.floor(sim.prevTime * 2 + phase)) continue;
    if (a.kind === 'monster') monsterThink(sim, e, c);
    else if (a.kind === 'pc' && c.manualUntil <= sim.time && !(intent?.manual)) partyThink(sim, e, c);
  }
  for (const p of sim.players.values()) {
    const was = p.inCombat;
    p.inCombat = engagedPlayers.has(p.id);
    if (p.inCombat && !was) sim.emit({ k: 'sighted', to: p.id });
    else if (p.inCombat && newRound) sim.emit({ k: 'round', to: p.id, round });
  }
}

function monsterThink(sim: Simulation, e: Entity, c: Combatant): void {
  const t = sim.world.get(e, 'transform')!;
  const intent = sim.world.get(e, 'intent');
  const homeD = Math.hypot(t.x - c.home.x, t.z - c.home.z);
  // Leash: too far from home → go back and recover.
  if (homeD > c.aggro * 2.5) {
    clearIntent(sim, e);
    const st = sim.world.get(e, 'stats')!;
    st.hp = st.maxHp;
    sim.markDirty(e);
    requestMove(sim, e, c.home);
    return;
  }
  if (intent?.type === 'attack' && intent.target !== null && alive(sim, intent.target)) {
    maybeUseAbility(sim, e, intent.target);
    return;
  }
  const target = (c.lastAttacker !== null && alive(sim, c.lastAttacker) ? c.lastAttacker : null) ?? nearestHostile(sim, e, c.aggro * sightFactor(sim.weather(sim.world.get(e, 'transform')!.region)));
  if (target !== null) {
    setIntent(sim, e, { type: 'attack', target });
    sim.world.get(e, 'actor')!.activity = 'fighting';
    sim.markDirty(e);
  } else if (intent) {
    clearIntent(sim, e);
  }
}

function maybeUseAbility(sim: Simulation, e: Entity, target: Entity): void {
  const st = sim.world.get(e, 'stats')!;
  for (const id of st.abilities) {
    const ab = sim.db.abilities.get(id);
    if (!ab || !abilityReady(sim, e, ab) || sim.rng.next() > 0.35) continue;
    if (ab.target === 'enemy' || ab.target === 'point') {
      setIntent(sim, e, { type: 'cast', target, ability: id });
      return;
    }
    if (ab.target === 'self') {
      setIntent(sim, e, { type: 'cast', target: e, ability: id });
      return;
    }
  }
}

function partyThink(sim: Simulation, e: Entity, c: Combatant): void {
  const owner = sim.world.get(e, 'owner')!.playerId;
  const party = sim.partyOf(owner).filter((p) => alive(sim, p));
  const intent = sim.world.get(e, 'intent');
  if (intent?.type === 'attack' && intent.target !== null && alive(sim, intent.target)) return;
  if (intent?.type === 'cast') return;
  if (c.ai === 'passive') return;
  const st = sim.world.get(e, 'stats')!;

  if (c.ai === 'healer') {
    const healId = st.abilities.find((id) => sim.db.abilities.get(id)?.heal && sim.db.abilities.get(id)!.target === 'ally');
    const ab = healId ? sim.db.abilities.get(healId) : undefined;
    if (ab && abilityReady(sim, e, ab)) {
      const hurt = party
        .map((p) => ({ p, s: sim.world.get(p, 'stats')! }))
        .filter(({ s }) => s.hp / s.maxHp < 0.4)
        .sort((x, y) => x.s.hp / x.s.maxHp - y.s.hp / y.s.maxHp)[0];
      if (hurt) {
        setIntent(sim, e, { type: 'cast', target: hurt.p, ability: ab.id });
        return;
      }
    }
  }
  const threatensParty = (o: Entity): boolean => {
    const oi = sim.world.get(o, 'intent');
    return oi?.type === 'attack' && oi.target !== null && party.includes(oi.target);
  };
  const radius = c.ai === 'aggressive' ? 14 : 10;
  const target = nearestHostile(sim, e, radius, c.ai === 'aggressive' ? undefined : threatensParty);
  if (target !== null) setIntent(sim, e, { type: 'attack', target });
  else if (intent?.type === 'attack') clearIntent(sim, e);
}

function reviveCheck(sim: Simulation, e: Entity, c: Combatant): void {
  const t = sim.world.get(e, 'transform')!;
  const owner = sim.world.get(e, 'owner')!.playerId;
  const party = sim.partyOf(owner);
  if (party.every((p) => sim.world.get(p, 'actor')!.dead)) {
    // Total party defeat: wake at the chapel, battered but alive.
    const region = sim.startRegion;
    const spot = sim.region(region).sites.find((s) => s.id === 'altar') ?? sim.region(region).spawn;
    party.forEach((p, i) => {
      const pa = sim.world.get(p, 'actor')!;
      const pt = sim.world.get(p, 'transform')!;
      const ps = sim.world.get(p, 'stats')!;
      pa.dead = false;
      ps.hp = Math.max(1, Math.floor(ps.maxHp / 4));
      pt.region = region;
      pt.x = spot.x + (i % 2) * 1.2;
      pt.z = spot.z + Math.floor(i / 2) * 1.2;
      clearIntent(sim, p);
      stopMoving(sim, p);
      sim.markDirty(p);
    });
    sim.message(owner, 'msg.party_defeated');
    return;
  }
  // Downed members get back up once no enemy is near for 10 s.
  const threat = hashOf(sim, t)?.query(t.x, t.z, 20).some((o) => alive(sim, o) && isHostile(sim, e, o));
  if (threat) {
    c.downedAt = sim.time;
    return;
  }
  if (sim.time - c.downedAt > 10) {
    const a = sim.world.get(e, 'actor')!;
    const st = sim.world.get(e, 'stats')!;
    a.dead = false;
    st.hp = 1;
    a.activity = 'idle';
    sim.markDirty(e);
    sim.message(owner, 'msg.revived', { name: a.name });
  }
}

// ---------------------------------------------------------------- resolution

function face(sim: Simulation, e: Entity, target: { x: number; z: number }): void {
  const t = sim.world.get(e, 'transform')!;
  t.yaw = Math.atan2(target.x - t.x, target.z - t.z);
}

function playAction(sim: Simulation, e: Entity, action: string): void {
  const a = sim.world.get(e, 'actor')!;
  a.action = action;
  a.actionSeq++;
  sim.markDirty(e);
}

export function performAttack(sim: Simulation, e: Entity, target: Entity): void {
  const st = sim.world.get(e, 'stats')!;
  const c = sim.world.get(e, 'combatant')!;
  const w = weaponOf(sim, e);
  const at = sim.world.get(e, 'transform')!;
  const tt = sim.world.get(target, 'transform')!;
  face(sim, e, tt);
  playAction(sim, e, w.ranged ? 'shoot' : 'attack');
  const mods = effectMods(sim, e);
  const might = st.attrs.might + effectMight(sim, e);
  // The rules resolve it (DESIGN.md §11.3); the sim supplies effects, strength and weather.
  const r = attack(
    { level: st.level, attrs: { ...st.attrs, might }, skills: st.skills },
    { defense: defenseOf(sim, target) },
    {
      attr: w.attr,
      skill: w.skill,
      damage: w.damage,
      attackMod: mods.attack + (w.attackMod ?? 0) - (w.ranged ? rangedPenalty(sim.weather(at.region)) : 0),
      damageBonus: (w.ranged ? 0 : mod(might)) + mods.damage,
    },
    sim.rng,
  );
  if (w.ranged) sim.emit({ k: 'fx', region: at.region, fx: w.fx, from: [at.x, at.z], to: [tt.x, tt.z], radius: 0 });
  c.readyAt = sim.time + w.speed * SEGMENT_SECONDS;
  if (r.hit) {
    wearOnHit(sim, e, w, target);
    damage(sim, target, r.damage, e, r.crit);
  } else sim.emit({ k: 'miss', region: at.region, src: e, dst: target });
  sim.emit({ k: 'sound', region: at.region, s: r.hit ? (w.ranged ? 'arrow_hit' : 'hit') : 'swing', x: tt.x, z: tt.z });
}

/** A landed weapon hit wears the weapon and every piece of the target's armour (§8.4). */
function wearOnHit(sim: Simulation, attacker: Entity, w: Weapon, target: Entity): void {
  if (w.item !== undefined && wearItem(sim, w.item, WEAPON_WEAR)) brokeMessage(sim, attacker, w.item);
  for (const piece of equipmentOf(sim, target).values()) {
    if (sim.db.items.get(sim.world.get(piece, 'item')!.def)?.armor && wearItem(sim, piece, ARMOUR_WEAR)) brokeMessage(sim, target, piece);
  }
}

function brokeMessage(sim: Simulation, owner: Entity, item: Entity): void {
  const player = sim.world.get(owner, 'owner')?.playerId;
  if (player) sim.message(player, 'msg.item_broke', { item: sim.world.get(item, 'item')!.def });
}

/** Returns false if the ability could not be used (no mana, cooldown...). */
export function performAbility(sim: Simulation, e: Entity, abilityId: string, target: Entity | null, point: { x: number; z: number } | null): boolean {
  const ab = sim.db.abilities.get(abilityId);
  const st = sim.world.get(e, 'stats')!;
  const c = sim.world.get(e, 'combatant')!;
  if (!ab || !st.abilities.includes(abilityId) || !abilityReady(sim, e, ab)) return false;
  const at = sim.world.get(e, 'transform')!;
  const tp = target !== null ? sim.world.get(target, 'transform')! : point ?? at;
  face(sim, e, tp);
  playAction(sim, e, ab.kind === 'spell' ? 'cast' : 'attack');
  st.mp -= ab.cost;
  st.cooldowns[ab.id] = sim.time + ab.cooldown;
  c.readyAt = sim.time + ab.segments * SEGMENT_SECONDS;
  const caster = sim.world.get(e, 'owner')?.playerId;
  if (caster) sim.emit({ k: 'spelldone', to: caster, id: e });
  sim.emit({ k: 'fx', region: at.region, fx: ab.fx, from: [at.x, at.z], to: [tp.x, tp.z], radius: ab.radius });
  sim.emit({ k: 'sound', region: at.region, s: ab.kind === 'spell' ? 'spell' : 'swing', x: at.x, z: at.z });

  // Who is affected?
  let victims: Entity[];
  const friendly = ab.target === 'ally' || ab.target === 'self';
  if (ab.radius > 0) {
    victims = (hashOf(sim, at)?.query(tp.x, tp.z, ab.radius) ?? []).filter((o) => alive(sim, o) && (friendly ? !isHostile(sim, e, o) : isHostile(sim, e, o)));
  } else victims = target !== null ? [target] : [];

  const power = mod(st.attrs[ab.attr]) + (st.skills[ab.skill] ?? 0);
  for (const v of victims) {
    if (ab.damage || ab.weapon) {
      if (ab.kind === 'martial') {
        const w = weaponOf(sim, e);
        const damageBonus = power + (ab.damage ? roll(sim.rng, ab.damage) : 0);
        const r = attack(st, { defense: defenseOf(sim, v) }, { attr: w.attr, skill: w.skill, damage: w.damage, attackMod: 2 + (w.attackMod ?? 0), damageBonus }, sim.rng);
        if (r.hit) {
          wearOnHit(sim, e, w, v);
          damage(sim, v, r.damage, e, r.crit);
        }
        else sim.emit({ k: 'miss', region: at.region, src: e, dst: v });
      } else damage(sim, v, Math.max(1, roll(sim.rng, ab.damage!) + power), e, false);
    }
    if (ab.heal) heal(sim, v, Math.max(1, roll(sim.rng, ab.heal) + power));
    if (ab.effect && alive(sim, v)) applyEffectTo(sim, v, ab.effect);
  }
  return true;
}

export function damage(sim: Simulation, target: Entity, amount: number, src: Entity | null, crit: boolean): void {
  const st = sim.world.get(target, 'stats');
  const a = sim.world.get(target, 'actor');
  if (!st || !a || a.dead) return;
  const owner = sim.world.get(target, 'owner')?.playerId;
  if (owner && sim.players.get(owner)?.god) amount = 0;
  const before = st.hp;
  st.hp = Math.max(0, st.hp - amount);
  const t = sim.world.get(target, 'transform')!;
  if (owner && st.hp > 0 && before >= st.maxHp * 0.3 && st.hp < st.maxHp * 0.3) sim.emit({ k: 'lowhp', to: owner, id: target });
  sim.emit({ k: 'hit', region: t.region, src: src ?? 0, dst: target, dmg: amount, crit });
  const c = sim.world.get(target, 'combatant');
  if (c && src !== null) c.lastAttacker = src;
  if (a.kind !== 'pc' && src !== null && !sim.world.get(target, 'intent')) {
    // Retaliate (or, for villagers, flee towards home).
    if (a.kind === 'monster') sim.world.add(target, 'intent', { type: 'attack', target: src, point: null, ability: null, item: null, player: null, manual: false, repathAt: 0 });
  }
  if (amount > 0) playAction(sim, target, 'hit');
  sim.markDirty(target);
  if (st.hp <= 0) kill(sim, target, src);
}

export function heal(sim: Simulation, target: Entity, amount: number): void {
  const st = sim.world.get(target, 'stats');
  const a = sim.world.get(target, 'actor');
  if (!st || !a) return;
  if (a.dead && a.kind === 'pc') {
    a.dead = false;
    a.activity = 'idle';
  }
  const before = st.hp;
  st.hp = Math.min(st.maxHp, st.hp + amount);
  const t = sim.world.get(target, 'transform')!;
  sim.emit({ k: 'heal', region: t.region, dst: target, amt: st.hp - before });
  sim.markDirty(target);
}

export function kill(sim: Simulation, e: Entity, killer: Entity | null): void {
  const a = sim.world.get(e, 'actor')!;
  const t = sim.world.get(e, 'transform')!;
  a.dead = true;
  a.activity = 'dead';
  clearIntent(sim, e);
  stopMoving(sim, e);
  sim.emit({ k: 'death', region: t.region, id: e });
  // Anyone targeting the dead stops.
  for (const [o, i] of sim.world.store('intent')) if (i.target === e && (i.type === 'attack' || i.type === 'cast')) sim.world.remove(o, 'intent');
  sim.markDirty(e);
  if (a.kind === 'pc') {
    const c = sim.world.get(e, 'combatant')!;
    c.downedAt = sim.time;
    sim.message(sim.world.get(e, 'owner')!.playerId, 'msg.downed', { name: a.name });
    return;
  }
  sim.kills[a.def] = (sim.kills[a.def] ?? 0) + 1;
  const c = sim.world.get(e, 'combatant');
  if (c?.loot) rollLoot(sim, e, c.loot);
  sim.world.add(e, 'corpse', { despawnAt: sim.time + 900 });
  const killerOwner = killer !== null ? sim.world.get(killer, 'owner')?.playerId : undefined;
  if (killerOwner && c && c.xp > 0) awardXp(sim, killerOwner, c.xp);
}

function rollLoot(sim: Simulation, corpse: Entity, tableId: string): void {
  const table = sim.db.loot.get(tableId);
  if (!table) return;
  if (!sim.world.has(corpse, 'container')) sim.world.add(corpse, 'container', { maxWeight: 100, maxBulk: 40 });
  const total = table.entries.reduce((s, x) => s + x.weight, 0);
  for (let i = 0; i < table.rolls; i++) {
    let r = sim.rng.next() * total;
    for (const entry of table.entries) {
      r -= entry.weight;
      if (r <= 0) {
        if (entry.item !== 'nothing') spawnItem(sim, entry.item, Math.max(1, roll(sim.rng, entry.qty)), { container: corpse });
        break;
      }
    }
  }
  if (table.gold) {
    const g = roll(sim.rng, table.gold);
    if (g > 0) spawnItem(sim, 'gold', g, { container: corpse });
  }
}

export function awardXp(sim: Simulation, playerId: string, xp: number): void {
  const party = sim.partyOf(playerId).filter((p) => !sim.world.get(p, 'actor')!.dead);
  if (!party.length) return;
  const share = Math.max(1, Math.floor(xp / party.length));
  for (const p of party) {
    const st = sim.world.get(p, 'stats')!;
    st.xp += share;
    const newLevel = levelForXp(st.xp);
    while (st.level < newLevel) levelUp(sim, p);
    sim.markDirty(p);
  }
  sim.message(playerId, 'msg.xp', { xp: share });
}

export function levelUp(sim: Simulation, e: Entity): void {
  const st = sim.world.get(e, 'stats')!;
  const cls = st.cls ? sim.db.classes.get(st.cls) : undefined;
  st.level++;
  if (cls) {
    const attr = cls.growth[(st.level - 2) % cls.growth.length]!;
    st.attrs[attr]++;
    for (const a of cls.abilities) if (a.level === st.level && !st.abilities.includes(a.ability)) st.abilities.push(a.ability);
    for (const t of cls.talents) if (t.level === st.level) grantTalent(sim, e, t.talent);
    // A talent choice (ROADMAP 5) waits for the player; so does the level's skill point.
    if (cls.choices.some((c) => c.level === st.level)) (st.picks ??= []).push(st.level);
  }
  st.points = (st.points ?? 0) + 1;
  recomputeVitals(sim, e);
  const owner = sim.world.get(e, 'owner')?.playerId;
  if (owner) sim.emit({ k: 'level', to: owner, id: e, level: st.level });
  sim.markDirty(e);
}

/** Maximum HP and MP from class, level, attributes and talents; tops both up. */
function recomputeVitals(sim: Simulation, e: Entity): void {
  const st = sim.world.get(e, 'stats')!;
  const cls = st.cls ? sim.db.classes.get(st.cls) : undefined;
  st.maxHp = maxHpFor(cls, st.level, st.attrs) + (st.talents ?? []).reduce((n, id) => n + (sim.db.talents.get(id)?.hp ?? 0), 0);
  st.maxMp = maxMpFor(cls, st.level, st.attrs);
  st.hp = st.maxHp;
  st.mp = st.maxMp;
}

/** Give a talent for good: its skill ranks now, its other bonuses through the rules. */
function grantTalent(sim: Simulation, e: Entity, id: string): boolean {
  const st = sim.world.get(e, 'stats')!;
  const def = sim.db.talents.get(id);
  if (!def || st.talents?.includes(id)) return false;
  (st.talents ??= []).push(id);
  for (const [k, v] of Object.entries(def.skills)) st.skills[k] = (st.skills[k] ?? 0) + v;
  const owner = sim.world.get(e, 'owner')?.playerId;
  if (owner) sim.message(owner, 'msg.talent', { name: sim.world.get(e, 'actor')?.name ?? '', talent: id });
  return true;
}

/**
 * The player takes one of the options of a pending talent choice (ROADMAP 5). The
 * earliest open choice is filled first; anything not offered there is refused.
 */
export function learnTalent(sim: Simulation, e: Entity, talent: string): boolean {
  const st = sim.world.get(e, 'stats');
  const cls = st?.cls ? sim.db.classes.get(st.cls) : undefined;
  if (!st || !cls || !st.picks?.length) return false;
  const level = Math.min(...st.picks);
  const choice = cls.choices.find((c) => c.level === level);
  if (!choice?.options.includes(talent) || !grantTalent(sim, e, talent)) return false;
  st.picks = st.picks.filter((l) => l !== level);
  if (!st.picks.length) delete st.picks;
  const hp = st.hp;
  recomputeVitals(sim, e);
  st.hp = Math.min(st.maxHp, hp + (sim.db.talents.get(talent)?.hp ?? 0));
  sim.markDirty(e);
  return true;
}

/** Spend a skill point (ROADMAP 5): +1 rank, capped at level/2 + 2 ranks. */
export function trainSkill(sim: Simulation, e: Entity, skill: string): boolean {
  const st = sim.world.get(e, 'stats');
  if (!st || !(st.points ?? 0) || !(SKILLS as readonly string[]).includes(skill)) return false;
  const rank = st.skills[skill] ?? 0;
  if (rank >= skillCap(st.level)) return false;
  st.skills[skill] = rank + 1;
  st.points = st.points! - 1;
  if (!st.points) delete st.points;
  sim.markDirty(e);
  return true;
}

export const skillCap = (level: number): number => Math.floor(level / 2) + 2;

/** Put an effect on an entity: the rules decide duration and stacking (DESIGN.md §11.3). */
export function applyEffectTo(sim: Simulation, e: Entity, id: string): void {
  const def = sim.db.effects.get(id);
  const fx = sim.world.get(e, 'effects');
  if (!def || !fx) return;
  applyEffect(fx, def, sim.time);
  sim.markDirty(e);
}

/** Effect expiry, regeneration ticks, mana regen, corpse cleanup. */
export function effectsSystem(sim: Simulation, active: Set<string>): void {
  for (const e of sim.world.query('effects', 'transform')) {
    if (!sim.world.alive(e)) continue;
    if (!active.has(sim.world.get(e, 'transform')!.region)) continue;
    const fx = sim.world.get(e, 'effects')!;
    const a = sim.world.get(e, 'actor');
    if (a?.dead) continue;
    if (fx.list.length) {
      for (const x of fx.list) {
        const d = sim.db.effects.get(x.id);
        if (d?.regen && sim.time >= x.nextTick) {
          x.nextTick += 3;
          if (d.regen > 0) heal(sim, e, d.regen);
          else damage(sim, e, -d.regen, null, false);
        }
      }
      const before = fx.list.length;
      fx.list = fx.list.filter((x) => x.until > sim.time);
      if (fx.list.length !== before) sim.markDirty(e);
    }
    const st = sim.world.get(e, 'stats');
    if (st && st.mp < st.maxMp && sim.tick % 80 === e % 80) {
      st.mp++;
      sim.markDirty(e);
    }
  }
  if (sim.tick % 100 === 0) {
    for (const [e, c] of sim.world.store('corpse')) {
      if (sim.time < c.despawnAt) continue;
      const hasLoot = sim.childrenOf(e).length > 0;
      if (!hasLoot) sim.destroy(e);
    }
  }
}

