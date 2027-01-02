import type { AutoPause } from './simulation';
import type { AiPreset } from '../components';
import type { Slot } from '../content/schema';

export type Formation = 'v' | 'line' | 'column' | 'wedge' | 'loose';

/**
 * Commands are the ONLY way players affect the simulation. The UI builds them, the
 * transport carries them, the host validates and applies them on a tick boundary.
 * This one rule is what makes single-player, co-op, replays and AI share a code path.
 */
export type Command =
  // movement & party
  | { t: 'move'; ids: number[]; x: number; z: number; facing?: number; formation?: Formation; queue?: boolean }
  | { t: 'stop'; ids: number[] }
  | { t: 'setAi'; ids: number[]; ai: AiPreset }
  | { t: 'setLeader'; id: number }
  /** A recruited companion leaves the party and waits where they stand (ROADMAP 5). */
  | { t: 'dismiss'; id: number }
  /** Fill a pending talent choice, or spend a skill point (ROADMAP 5). */
  | { t: 'learnTalent'; id: number; talent: string }
  | { t: 'trainSkill'; id: number; skill: string }
  // actions
  | { t: 'attack'; ids: number[]; target: number }
  | { t: 'cast'; id: number; ability: string; target?: number; x?: number; z?: number }
  | { t: 'use'; id: number; target: number }
  | { t: 'useWith'; id: number; item: number; target: number }
  | { t: 'take'; id: number; item: number }
  | { t: 'talk'; id: number; target: number }
  | { t: 'pick'; id: number; target: number }
  | { t: 'push'; id: number; target: number }
  /** Fell the tree standing at (x, z) with an axe (DESIGN.md §8.1). */
  | { t: 'chop'; id: number; x: number; z: number }
  // inventory
  | { t: 'moveItem'; item: number; to: { container: number } | { equip: Slot; actor: number } | { ground: number }; qty?: number }
  | { t: 'consume'; id: number; item: number }
  | { t: 'closeContainer'; container: number }
  // dialogue, trade, craft
  | { t: 'say'; choice?: number; keyword?: string; bye?: boolean; vote?: number }
  | { t: 'buy'; shop: string; item: string; qty: number; actor: number }
  | { t: 'sell'; shop: string; item: number; actor: number }
  | { t: 'repair'; shop: string; item: number; actor: number }
  | { t: 'craft'; station: number; recipe: string; actor: number }
  | { t: 'rest'; at: number }
  // time
  | { t: 'pause'; paused: boolean }
  | { t: 'tactical'; on: boolean }
  /** `true`/`false` set the enemy-sighted trigger only (older clients). */
  | { t: 'options'; autoPause: boolean | Partial<AutoPause> }
  // persistence
  | { t: 'save' }
  | { t: 'exportParty' }
  // developer / editor (rejected unless the host runs in dev mode)
  | { t: 'dev'; op: DevOp };

export type DevOp =
  | { op: 'advanceTime'; minutes: number }
  | { op: 'spawn'; kind: 'creature' | 'item'; def: string; x: number; z: number; region?: string; qty?: number }
  | { op: 'moveEntity'; id: number; x: number; z: number }
  | { op: 'delete'; id: number }
  | { op: 'teleport'; region: string; x: number; z: number }
  | { op: 'revealMap'; region?: string }
  | { op: 'regionState'; region: string; state: string }
  | { op: 'xp'; amount: number }
  | { op: 'give'; item: string; qty: number }
  | { op: 'flag'; name: string; value: number | string | boolean }
  | { op: 'quest'; id: string; stage: number }
  | { op: 'heal' }
  | { op: 'kill'; id: number }
  | { op: 'god'; on: boolean }
  | { op: 'setSchedule'; id: number; entries: { hour: number; place: string; activity: string; roam: number }[] }
  | { op: 'navPaint'; region: string; x: number; z: number; block: boolean }
  | { op: 'exportRegion'; region: string };
