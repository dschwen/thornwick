import type { Attr, ClassDef, EffectDef, Skill } from '../content/schema';
import type { ActiveEffect } from '../components';
import type { Rng } from '../math';

/**
 * "Hearth & Steel" — the engine's original reference ruleset (DESIGN.md §11.3).
 * Pure functions over plain data so the module can be swapped per game.
 */

export type Attrs = Record<Attr, number>;

/** Attribute modifier: 10 is average, every 2 points is ±1. */
export const mod = (score: number): number => Math.floor((score - 10) / 2);

export interface Dice {
  n: number;
  sides: number;
  bonus: number;
}

export function parseDice(s: string): Dice {
  const m = /^(\d+)d(\d+)([+-]\d+)?$/.exec(s);
  if (!m) return { n: 0, sides: 0, bonus: Number(s) || 0 };
  return { n: Number(m[1]), sides: Number(m[2]), bonus: Number(m[3] ?? 0) };
}

export function roll(rng: Rng, dice: string | Dice): number {
  const d = typeof dice === 'string' ? parseDice(dice) : dice;
  let total = d.bonus;
  for (let i = 0; i < d.n; i++) total += rng.int(1, d.sides);
  return total;
}

export function averageDice(dice: string): number {
  const d = parseDice(dice);
  return d.n * ((d.sides + 1) / 2) + d.bonus;
}

export interface CheckResult {
  roll: number;
  total: number;
  dc: number;
  success: boolean;
}

/** What the rules need to know about a creature: plain data, no entity. */
export interface RulesActor {
  level: number;
  attrs: Attrs;
  skills: Partial<Record<Skill | string, number>>;
}

/** The attribute each skill rolls with. */
export const SKILL_ATTR: Record<Skill, Attr> = {
  melee: 'might',
  ranged: 'finesse',
  arcana: 'intellect',
  faith: 'spirit',
  lockpicking: 'finesse',
  persuasion: 'presence',
  lore: 'intellect',
  survival: 'spirit',
};

/**
 * A skill check (DESIGN.md §11.3): `check(actor, skill, difficulty, rng)` rolls d20 +
 * the skill's attribute modifier + skill rank against the difficulty. The low-level form
 * `check(rng, attrScore, skillRank, dc)` is the same roll on bare numbers.
 */
export function check(actor: RulesActor, skill: Skill | string, difficulty: number, rng: Rng): CheckResult;
export function check(rng: Rng, attr: number, skill: number, dc: number): CheckResult;
export function check(a: RulesActor | Rng, b: Skill | string | number, c: number, d: Rng | number): CheckResult {
  if (typeof b === 'number') return rollCheck(a as Rng, b, c, d as number);
  const actor = a as RulesActor;
  const attr = SKILL_ATTR[b as Skill] ?? 'spirit';
  return rollCheck(d as Rng, actor.attrs[attr], actor.skills[b] ?? 0, c);
}

function rollCheck(rng: Rng, attr: number, skill: number, dc: number): CheckResult {
  const r = rng.int(1, 20);
  const total = r + mod(attr) + skill;
  return { roll: r, total, dc, success: r === 20 || (r !== 1 && total >= dc) };
}

export interface AttackResult {
  roll: number;
  hit: boolean;
  crit: boolean;
  damage: number;
}

/** A weapon as the rules see it. */
export interface RulesWeapon {
  attr: Attr;
  skill: Skill | string;
  damage: string;
  /** To-hit adjustment (condition, circumstance). */
  attackMod?: number;
  /** Added to damage (strength, effects). */
  damageBonus?: number;
}

/**
 * An attack (DESIGN.md §11.3): `attack(attacker, defender, weapon, rng)`. d20 + level/2 +
 * attribute modifier + skill rank + the weapon's to-hit against the defender's defense;
 * a natural 20 always hits and doubles the damage dice, a natural 1 always misses.
 */
export function attack(attacker: RulesActor, defender: { defense: number }, weapon: RulesWeapon, rng: Rng): AttackResult {
  const bonus = attackBonus(attacker.level, attacker.attrs[weapon.attr], attacker.skills[weapon.skill] ?? 0) + (weapon.attackMod ?? 0);
  return resolveAttack(rng, bonus, defender.defense, weapon.damage, weapon.damageBonus ?? 0);
}

/**
 * Apply an effect (DESIGN.md §11.3): effects are data (duration, modifiers). The same
 * effect does not stack: applying it again refreshes its duration. Returns the entry.
 */
export function applyEffect(target: { list: ActiveEffect[] }, effect: EffectDef, now: number): ActiveEffect {
  const existing = target.list.find((x) => x.id === effect.id);
  if (existing) {
    existing.until = now + effect.duration;
    return existing;
  }
  const e: ActiveEffect = { id: effect.id, until: now + effect.duration, nextTick: now + 3 };
  target.list.push(e);
  return e;
}

/** The sum of an actor's active effect modifiers (what the effects are, as data). */
export function effectModifiers(list: readonly ActiveEffect[], defs: (id: string) => EffectDef | undefined): { attack: number; defense: number; damage: number; might: number; speedMul: number } {
  const m = { attack: 0, defense: 0, damage: 0, might: 0, speedMul: 1 };
  for (const x of list) {
    const d = defs(x.id);
    if (!d) continue;
    m.attack += d.attack;
    m.defense += d.defense;
    m.damage += d.damage;
    m.might += d.might;
    m.speedMul *= d.speedMul;
  }
  return m;
}

export function resolveAttack(rng: Rng, attackBonus: number, defense: number, damage: string, damageBonus: number): AttackResult {
  const r = rng.int(1, 20);
  const crit = r === 20;
  const hit = crit || (r !== 1 && r + attackBonus >= defense);
  let dmg = 0;
  if (hit) {
    dmg = Math.max(1, roll(rng, damage) + damageBonus);
    if (crit) dmg += roll(rng, damage);
  }
  return { roll: r, hit, crit, damage: dmg };
}

/**
 * XP to reach a level (ROADMAP 5): 40·n·(n−1), so level 2 is 80 XP and level 8 is
 * 2240. XP is shared among the party, so the story's few thousand per party of four
 * bring each member to about level 8 by the end.
 */
export const xpForLevel = (level: number): number => 40 * level * (level - 1);

/** The level cap (ROADMAP 5): the main story ends around level 8. */
export const MAX_LEVEL = 10;

export const levelForXp = (xp: number): number => {
  let l = 1;
  while (l < MAX_LEVEL && xpForLevel(l + 1) <= xp) l++;
  return l;
};

export function maxHpFor(cls: ClassDef | undefined, level: number, attrs: Attrs, base = 8): number {
  const per = cls?.hpPerLevel ?? 6;
  return base + Math.max(1, per + mod(attrs.vigor)) * level;
}

export function maxMpFor(cls: ClassDef | undefined, level: number, attrs: Attrs): number {
  const per = cls?.mpPerLevel ?? 0;
  if (per === 0) return 0;
  return (per + Math.max(0, mod(Math.max(attrs.intellect, attrs.spirit)))) * level;
}

export const carryCapacity = (attrs: Attrs): number => 20 + attrs.might * 3;

export const attackBonus = (level: number, attrScore: number, skill: number): number => Math.floor(level / 2) + mod(attrScore) + skill;

export const baseDefense = (attrs: Attrs): number => 10 + mod(attrs.finesse);

export function skillOf(skills: Partial<Record<Skill | string, number>>, s: string): number {
  return skills[s] ?? 0;
}

/** Combat timing: a round is 6 s, divided into 10 segments. */
export const SEGMENT_SECONDS = 0.6;
export const ROUND_SECONDS = 6;

/**
 * Initiative (DESIGN.md §11.2): the segment of the round (0–9) at which a combatant's
 * action may start. Lower is sooner: d6, plus slow weapons, minus quick hands.
 */
export function initiative(rng: Rng, finesse: number, weaponSpeed: number): number {
  return Math.max(0, Math.min(9, roll(rng, '1d6') + Math.floor(weaponSpeed / 3) - mod(finesse)));
}
