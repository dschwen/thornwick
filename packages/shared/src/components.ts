import type { BarkLine, Condition, Slot } from './content/schema';
import type { Entity } from './ecs';
import type { Vec2 } from './math';
import type { Attrs } from './rules/rules';

/** Ground-plane position inside a region; height comes from terrain at render time. */
export interface Transform {
  region: string;
  x: number;
  z: number;
  yaw: number;
  /** Nav layer (DESIGN.md §8.6): absent or 0 = ground, 1 = first floor… */
  level?: number;
}

export type ActorKind = 'pc' | 'npc' | 'monster';
export type AiPreset = 'passive' | 'defend' | 'ranged' | 'healer' | 'aggressive';

export interface Actor {
  name: string;
  kind: ActorKind;
  /** Creature or party-member definition id. */
  def: string;
  model: string;
  color: number;
  faction: string;
  /** Metres per second before modifiers. */
  speed: number;
  radius: number;
  /** Schedule/AI label ("work", "sleep", "fighting", ...). */
  activity: string;
  /** One-shot animation (attack, cast, use, hit) — `actionSeq` increments to retrigger. */
  action: string;
  actionSeq: number;
  dead: boolean;
  /** Player currently in conversation with this NPC. */
  talkingTo: string | null;
}

export interface Stats {
  level: number;
  xp: number;
  cls: string | null;
  attrs: Attrs;
  skills: Record<string, number>;
  hp: number;
  maxHp: number;
  mp: number;
  maxMp: number;
  /** Defense before armour and effects. */
  defense: number;
  abilities: string[];
  /** Permanent class perks (DESIGN.md §11.3); absent in saves from before talents. */
  talents?: string[];
  /** Levels whose talent choice is still open (ROADMAP 5); absent = none. */
  picks?: number[];
  /** Skill points not yet spent (one per level after the first). */
  points?: number;
  /** ability id → sim time when ready again. */
  cooldowns: Record<string, number>;
  natural: { damage: string; speed: number; range: number } | null;
}

/** Which player controls this entity (stable player key, not a connection id). */
export interface Owner {
  playerId: string;
  /**
   * When the member joined, as a sequence (ROADMAP 5): the party is ordered by it, so
   * the leader stays first and recruits follow in the order they came. Absent in old
   * saves (counts as 0, then the entity id decides).
   */
  joined?: number;
}

export interface Mover {
  path: Vec2[];
  index: number;
  /** Destination awaiting a (budgeted) path computation. */
  pending: Vec2 | null;
  /** Group moves: speed limit (m/s) so the party keeps formation at the slowest pace. */
  speedCap?: number;
  /** Queued waypoints (Shift-click), walked in order after the current move (DESIGN.md §11.2). */
  queue?: { x: number; z: number; cap?: number }[];
}

export interface ScheduleEntry {
  hour: number;
  place: string;
  activity: string;
  roam: number;
  /** Only while this holds (ROADMAP 3). */
  when?: Condition;
}

export interface Schedule {
  entries: ScheduleEntry[];
  active: number;
  anchor: Vec2 | null;
  roamCooldown: number;
  /**
   * In a dormant region, the sim time the walk to `anchor` would be over (DESIGN.md
   * §8.5): the NPC appears there then, not the moment the schedule changes.
   */
  arriveAt?: number;
}

export type IntentType = 'attack' | 'cast' | 'use' | 'take' | 'talk' | 'useWith' | 'pick' | 'push' | 'follow' | 'chop';

/** What an actor is trying to do; movement brings it into range, then it acts. */
export interface Intent {
  type: IntentType;
  target: Entity | null;
  point: Vec2 | null;
  ability: string | null;
  item: Entity | null;
  player: string | null;
  /** Explicit player order (AI won't override it). */
  manual: boolean;
  repathAt: number;
}

export interface Combatant {
  /** Sim time when the next action may start. */
  readyAt: number;
  ai: AiPreset;
  aggro: number;
  home: Vec2;
  lastAttacker: Entity | null;
  /** AI decisions are spread out; next decision time. */
  /** Player orders suppress AI until this time. */
  manualUntil: number;
  xp: number;
  loot: string | null;
  downedAt: number;
  /** This round's initiative segment (0–9), while fighting (DESIGN.md §11.2). */
  initiative?: number;
  /** A skirmisher running from a fight comes back after this time (ROADMAP 4). */
  fleeUntil?: number;
  /** Set when a story fighter has yielded (CreatureDef.yieldAt, ROADMAP 1). */
  yielded?: boolean;
}

export interface ActiveEffect {
  id: string;
  until: number;
  nextTick: number;
  /** Who put it there (ROADMAP 4): what a feared actor runs from, what a taunted one must attack. */
  src?: number;
}

export interface Effects {
  list: ActiveEffect[];
}

export interface Item {
  def: string;
  qty: number;
  /**
   * Condition of a weapon or armour piece, 0..1 (DESIGN.md §8.4); absent means as new.
   * It wears with use: below WORN it is *worn* (−1), at 0 *broken* (no benefit).
   */
  cond?: number;
}

export interface Contained {
  parent: Entity;
}

export interface Equipped {
  owner: Entity;
  slot: Slot;
}

export interface Container {
  maxWeight: number;
  maxBulk: number;
}

export interface Usable {
  kind: string;
  /** Visual/definition id (chest, bed, oven, door, ...). */
  def: string;
  open: boolean;
  locked: boolean;
  keyId: string | null;
  lockDC: number;
  station: string | null;
  portal: { region: string; x: number; z: number; level?: number } | null;
  /** Locale key for signs / look text. */
  text: string | null;
  script: string | null;
  blocks: boolean;
  /** Blocking radius (0 = the single cell under it). */
  radius: number;
  pushable: boolean;
  /** Stacked crates (DESIGN.md §1): how many crates this one sits on (absent = on the ground). */
  stack?: number;
  /** Out of reach until someone stands on a stack this many crates high nearby (a high window). */
  reach?: number;
  /** A conjured obstacle (ice wall, ROADMAP 4) melts away at this sim time. */
  expires?: number;
}

/** Entity created from content placements; saves only store it if it changed. */
export interface Authored {
  id: string;
  hours: [number, number] | null;
}

export interface Talker {
  story: string | null;
  /** Serialised Ink state (visit counts, variables). */
  inkState: string | null;
  shop: string | null;
  barks: Record<string, BarkLine[]>;
  nextBark: number;
}

export interface Corpse {
  despawnAt: number;
}

/** Map from component name to type. Add new components here. */
export interface Components {
  transform: Transform;
  actor: Actor;
  stats: Stats;
  owner: Owner;
  mover: Mover;
  schedule: Schedule;
  intent: Intent;
  combatant: Combatant;
  effects: Effects;
  item: Item;
  contained: Contained;
  equipped: Equipped;
  container: Container;
  usable: Usable;
  authored: Authored;
  talker: Talker;
  corpse: Corpse;
  hidden: true;
}

export const COMPONENT_NAMES: (keyof Components)[] = [
  'transform', 'actor', 'stats', 'owner', 'mover', 'schedule', 'intent', 'combatant', 'effects',
  'item', 'contained', 'equipped', 'container', 'usable', 'authored', 'talker', 'corpse', 'hidden',
];
