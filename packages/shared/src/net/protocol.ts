import type { ActorKind, AiPreset } from '../components';
import type { Command } from '../sim/commands';
import type { LeaderBuild } from '../rules/build';

/** Bump on any breaking change to messages or replicated state. */
export const PROTOCOL_VERSION = 2;

/**
 * Replicated view of an entity. Every field except `id` is optional: deltas only
 * carry fields that changed since the last message to that client.
 * Server-only state (paths, schedules, AI memory) is never sent.
 */
export interface EntityState {
  id: number;
  /** actor | item | usable */
  t?: 'actor' | 'item' | 'usable';
  def?: string;
  name?: string;
  region?: string | null;
  x?: number;
  z?: number;
  yaw?: number;
  /** Nav layer (DESIGN.md §8.6): 0 ground, 1 first floor… */
  lv?: number;
  // actor
  kind?: ActorKind;
  model?: string;
  color?: number;
  faction?: string;
  hostile?: boolean;
  hp?: number;
  maxHp?: number;
  dead?: boolean;
  moving?: boolean;
  activity?: string;
  action?: string;
  actionSeq?: number;
  equip?: Record<string, string>;
  effects?: string[];
  owner?: string | null;
  // owner-only actor detail
  level?: number;
  xp?: number;
  cls?: string | null;
  attrs?: number[];
  skills?: Record<string, number>;
  mp?: number;
  maxMp?: number;
  abilities?: string[];
  talents?: string[];
  /** Join order in the party (ROADMAP 5): the party bar sorts by it. */
  joined?: number;
  /** Levels with an open talent choice, and unspent skill points (ROADMAP 5). */
  picks?: number[];
  points?: number;
  cooldowns?: Record<string, number>;
  ai?: AiPreset;
  load?: number;
  capacity?: number;
  defense?: number;
  // item
  qty?: number;
  /** Condition 0..1 of a weapon or armour piece; absent = as new (§8.4). */
  cond?: number;
  parent?: number | null;
  slot?: string | null;
  // usable / container
  usable?: string;
  open?: boolean;
  /** Crates under this one (stacked crates, DESIGN.md §1). */
  stack?: number;
  locked?: boolean;
  container?: boolean;
  text?: string | null;
}

export interface LocText {
  key: string;
  p?: Record<string, string | number>;
}

export type GameEvent =
  | { k: 'hit'; region: string; src: number; dst: number; dmg: number; crit: boolean }
  | { k: 'miss'; region: string; src: number; dst: number }
  | { k: 'heal'; region: string; dst: number; amt: number }
  | { k: 'fx'; region: string; fx: string; from: [number, number]; to: [number, number]; radius: number }
  | { k: 'say'; region: string; id: number; text: string; raw?: boolean }
  | { k: 'death'; region: string; id: number }
  | { k: 'sound'; region: string; s: string; x: number; z: number }
  | { k: 'msg'; to: string | null; text: LocText }
  | { k: 'level'; to: string; id: number; level: number }
  | { k: 'sighted'; to: string }
  | { k: 'rested'; to: string | null }
  /** Auto-pause triggers (DESIGN.md §11.2): a member fell below 30 % HP, a spell or ability went off, a combat round ended. */
  | { k: 'lowhp'; to: string; id: number }
  | { k: 'spelldone'; to: string; id: number }
  | { k: 'round'; to: string; round: number }
  /** A party crossed the sky on a skyship ferry; `departed`/`arrived` are game minutes. */
  | { k: 'voyage'; player: string; route: string; from: string; to: string; departed: number; arrived: number };

export interface QuestStatus {
  id: string;
  stage: number;
  complete: boolean;
  /** Stage ids reached so far, in order (journal entries). */
  log: number[];
}

/** Player-private messages produced by the simulation. */
export type PlayerMsg =
  | {
      t: 'dialogue';
      npc: number;
      lines: string[];
      choices: string[];
      topics: string[];
      ended: boolean;
      /** Co-op: votes per choice from players watching (DESIGN.md §11.4). */
      votes?: number[];
      /** Set when this player only watches: the name of the player who is talking. */
      watching?: string;
      myVote?: number;
    }
  | { t: 'shop'; shop: string; merchant: number; stock: { item: string; qty: number; price: number }[]; sellMul: number; repairs: boolean; open: boolean }
  | { t: 'craft'; station: number; kind: string; recipes: string[] }
  /**
   * Fog of war (DESIGN.md §15.1), to its player only: `full` grids (base64 bitsets, on
   * join and after a reveal) or the cells explored since the last message.
   */
  | { t: 'fog'; full?: Record<string, string>; add?: Record<string, number[]> }
  | { t: 'journal'; quests: QuestStatus[]; keywords: string[]; flags: Record<string, number | string | boolean>; playerFlags?: Record<string, number | string | boolean> }
  | { t: 'save'; data: string }
  /** A portable character file of the player's party (DESIGN.md §17). */
  | { t: 'partyFile'; data: string }
  | { t: 'export'; region: string; data: string }
  | { t: 'opened'; container: number }
  /** Every player watches a cutscene (DESIGN.md §12.5); `at` is the game minute it began. */
  | { t: 'cutscene'; id: string; at: number };

export type ClientMsg =
  | { t: 'hello'; protocol: number; name: string; token?: string; locale?: string; binary?: boolean; /** The leader a new player built (ROADMAP 5); ignored once they have a party. */ build?: LeaderBuild }
  | { t: 'cmd'; cmd: Command };

export interface SnapshotMsg {
  t: 'snap';
  /** Network tick; advances even while the simulation is paused. */
  tick: number;
  /** Game clock in minutes since day 0, 00:00. */
  minutes: number;
  paused: boolean;
  /** 1 = normal, < 1 during co-op tactical slow motion. */
  speed: number;
  /** Full snapshots replace all client state; deltas patch it. */
  full: boolean;
  ents: EntityState[];
  gone: number[];
  ev: GameEvent[];
  players: number;
  pauseVotes: number;
  combat: boolean;
}

export type ServerMsg =
  | {
      t: 'welcome';
      protocol: number;
      playerId: string;
      token: string;
      seed: number;
      tickRate: number;
      contentHash: string;
      regionHashes: Record<string, string>;
      /** Regions in another state (region id → state), so clients build the same terrain. */
      regionStates?: Record<string, string>;
      dev: boolean;
      world: string;
    }
  | SnapshotMsg
  | PlayerMsg
  | { t: 'error'; message: string };
