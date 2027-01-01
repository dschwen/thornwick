import type { ClientMsg, GlobalState, Handoff, ServerMsg } from '@world/shared';

/**
 * Matchmaker ↔ world process messages (DESIGN.md §7.8: one Node process per world
 * instance, a matchmaker maps worldId → process). The matchmaker keeps the sockets, the
 * store and the accounts; a world process runs one GameHost and nothing else.
 */
export type ToWorld =
  /** `regions`: the regions this process owns when the world is split into shards. */
  | { t: 'init'; world: string; seed: number; save: Record<string, unknown> | null; dev: boolean; regions?: string[] }
  | { t: 'handoff'; h: Handoff }
  | { t: 'global'; g: GlobalState }
  | { t: 'globalFull' }
  | { t: 'connect'; conn: string }
  /** `auth` rides with a hello: the identity the matchmaker resolved from its token. */
  | { t: 'msg'; conn: string; msg: ClientMsg; auth?: { playerId: string; token: string } }
  | { t: 'disconnect'; conn: string }
  | { t: 'hashes'; req: number }
  | { t: 'stop' };

export type FromWorld =
  | { t: 'ready'; pid: number }
  | { t: 'send'; conn: string; msg: ServerMsg }
  | { t: 'close'; conn: string; reason: string }
  | { t: 'autosave'; data: { minutes: number } & Record<string, unknown> }
  | { t: 'info'; players: number; names: string[]; minutes: number }
  | { t: 'hashes'; req: number; seed: number; hashes: Record<string, string> }
  | { t: 'handoff'; h: Handoff }
  | { t: 'global'; g: GlobalState; full?: boolean }
  | { t: 'stopped' };
