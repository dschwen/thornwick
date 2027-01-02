import { ATTRS, type Attr } from '../content/schema';

/**
 * The player's own leader (ROADMAP 5, DESIGN.md §11.1): a name, a class, a colour and
 * attributes bought with points. The server validates a build; it never trusts the
 * client's numbers (§7.7).
 *
 * Point-buy: every attribute starts at 10 and may go from 8 to 17. Raising one costs a
 * point a step up to 14 and two points a step above; lowering one below 10 gives a point
 * back a step. A build may spend up to BUILD_POINTS, which puts the leader on a par with
 * the written companions (they come to 14–17 points).
 */
export const ATTR_MIN = 8;
export const ATTR_MAX = 17;
export const ATTR_BASE = 10;
export const BUILD_POINTS = 16;
/** Party colours a leader may pick (the portrait ring, the selection ring, the hair tint). */
export const LEADER_COLORS = [0x3d7bd9, 0xd9a03d, 0x4fb06a, 0xc24fd0, 0xd94f4f, 0x4fc2c2, 0xe0e0e0, 0x8a6bd9] as const;

export type Attrs6 = Record<Attr, number>;

export interface LeaderBuild {
  name: string;
  cls: string;
  color: number;
  attrs: Attrs6;
}

/** Points an attribute value costs (negative below the base). */
export function attrCost(v: number): number {
  if (v <= 14) return v - ATTR_BASE;
  return 14 - ATTR_BASE + 2 * (v - 14);
}

export function buildCost(attrs: Attrs6): number {
  return ATTRS.reduce((n, a) => n + attrCost(attrs[a]), 0);
}

/** Null when the build is legal, else the reason. `classes` are the playable class ids. */
export function buildError(b: unknown, classes: ReadonlySet<string>): string | null {
  if (!b || typeof b !== 'object') return 'not a build';
  const o = b as Partial<LeaderBuild>;
  if (typeof o.name !== 'string' || !o.name.trim() || o.name.length > 24) return 'name';
  if (typeof o.cls !== 'string' || !classes.has(o.cls)) return 'class';
  if (typeof o.color !== 'number' || !(LEADER_COLORS as readonly number[]).includes(o.color)) return 'color';
  const at = o.attrs as Record<string, unknown> | undefined;
  if (!at || typeof at !== 'object' || Object.keys(at).length !== ATTRS.length) return 'attrs';
  for (const a of ATTRS) {
    const v = at[a];
    if (typeof v !== 'number' || !Number.isInteger(v) || v < ATTR_MIN || v > ATTR_MAX) return `attr ${a}`;
  }
  if (buildCost(at as Attrs6) > BUILD_POINTS) return 'points';
  return null;
}

/** A sensible build for a class: its suggested attributes, clamped to what point-buy allows. */
export function defaultBuild(name: string, cls: string, suggested: Partial<Attrs6> | undefined, color: number = LEADER_COLORS[0]): LeaderBuild {
  const attrs = Object.fromEntries(ATTRS.map((a) => [a, ATTR_BASE])) as Attrs6;
  for (const a of ATTRS) if (suggested?.[a] !== undefined) attrs[a] = Math.max(ATTR_MIN, Math.min(ATTR_MAX, suggested[a]!));
  // Trim the highest attributes until the build is affordable.
  while (buildCost(attrs) > BUILD_POINTS) {
    const top = [...ATTRS].sort((x, y) => attrs[y] - attrs[x])[0]!;
    attrs[top]--;
  }
  return { name: name.trim().slice(0, 24) || 'Wanderer', cls, color, attrs };
}
