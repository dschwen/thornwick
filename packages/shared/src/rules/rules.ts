import type { Attr, ClassDef, Skill } from '../content/schema';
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

/** d20 + attribute modifier + skill rank vs difficulty class. */
export function check(rng: Rng, attr: number, skill: number, dc: number): CheckResult {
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

export const xpForLevel = (level: number): number => 100 * level * (level - 1);

export const levelForXp = (xp: number): number => {
  let l = 1;
  while (xpForLevel(l + 1) <= xp) l++;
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
