import { signal } from '@preact/signals';
import type { LeaderBuild, LogEntry } from '@world/shared';
import { Game } from './game';
import { t } from './i18n';
import { socketTransport, workerTransport } from './net/transport';
import { preloadAssets } from './render/assets';
import { Engine } from './render/engine';
import { readSave } from './saves';
import { log, toast, ui } from './state/store';

/** The running session (null in the main menu). */
export const game = signal<Game | null>(null);

/**
 * The signed-in account (DESIGN.md §7.7): its name and session JWT. Signed in, the JWT
 * is the token for every world, so the same party comes back on any device. Signed
 * out, each world keeps its own anonymous token (`token:<world>`).
 */
export interface AccountSession {
  name: string;
  token: string;
}

const storedAccount = ((): AccountSession | null => {
  try {
    const a = JSON.parse(localStorage.getItem('account') ?? 'null') as AccountSession | null;
    return a && typeof a.token === 'string' && typeof a.name === 'string' ? a : null;
  } catch {
    return null;
  }
})();
export const account = signal<AccountSession | null>(storedAccount);

/** Sign in, or create the account first (`create`). Returns an error message, or null. */
export async function signIn(name: string, password: string, create: boolean): Promise<string | null> {
  const r = await fetch(create ? '/api/accounts' : '/api/sessions', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name, password }) }).catch(() => null);
  if (!r) return 'The game server is not reachable.';
  const body = (await r.json().catch(() => ({}))) as { token?: string; account?: { name: string }; error?: string };
  if (!r.ok || !body.token || !body.account) return body.error ?? `Sign-in failed (${r.status})`;
  account.value = { name: body.account.name, token: body.token };
  localStorage.setItem('account', JSON.stringify(account.value));
  return null;
}

export function signOut(): void {
  account.value = null;
  localStorage.removeItem('account');
}
let engine: Engine | null = null;

const DEV = import.meta.env.DEV || new URLSearchParams(location.search).has('dev');
const SEED = Number(new URLSearchParams(location.search).get('seed') ?? 1337);

async function ensureEngine(): Promise<Engine> {
  if (!engine) {
    engine = await Engine.create(document.getElementById('app')!);
    await preloadAssets(engine.renderer);
  }
  return engine;
}

function reset(): void {
  game.value?.destroy();
  game.value = null;
  ui.dialogue.value = null;
  ui.shop.value = null;
  ui.craft.value = null;
  ui.openContainers.value = [];
  ui.panels.value = new Set();
  ui.log.value = [];
  ui.selection.value = [];
  ui.error.value = null;
  ui.targeting.value = null;
}

async function begin(make: (e: Engine) => Game | Promise<Game>): Promise<void> {
  reset();
  ui.phase.value = 'loading';
  ui.loadingText.value = t('ui.connecting');
  try {
    const e = await ensureEngine();
    game.value = await make(e);
  } catch (err) {
    ui.error.value = (err as Error).message;
    ui.phase.value = 'menu';
  }
}

/** A new single-player game; `party` is a character file to start with (DESIGN.md §17). */
/**
 * A new single-player game. With a build (ROADMAP 5) the player starts alone as that
 * leader; `?start=company` (dev, tests) starts with the written company of four.
 */
export function newGame(name: string, party?: string, build?: LeaderBuild): Promise<void> {
  const start = new URLSearchParams(location.search).get('start') === 'company' ? 'company' : 'leader';
  if (build) localStorage.setItem('leaderBuild', JSON.stringify(build));
  return begin((e) => new Game(e, workerTransport({ t: 'init', mode: 'new', dev: DEV, seed: SEED, start, ...(party ? { party } : {}) }), { name, saveName: name, ...(build ? { build } : {}) }));
}

/** The leader this browser last built (ROADMAP 5): online worlds start a newcomer with it. */
export function lastBuild(): LeaderBuild | undefined {
  try {
    const b = JSON.parse(localStorage.getItem('leaderBuild') ?? 'null') as LeaderBuild | null;
    return b ?? undefined;
  } catch {
    return undefined;
  }
}

export async function loadGame(id: string, name: string): Promise<void> {
  const data = await readSave(id);
  if (!data) {
    ui.error.value = 'Save not found';
    return;
  }
  const seed = (JSON.parse(data) as { seed?: number }).seed ?? SEED;
  return begin((e) => new Game(e, workerTransport({ t: 'init', mode: 'load', save: data, dev: DEV, seed }), { name, saveId: id, saveName: name }));
}

export function joinWorld(world: string, name: string): Promise<void> {
  return begin(async (e) => {
    const tr = await socketTransport(world);
    const build = lastBuild();
    return new Game(e, tr, { name, token: account.value?.token ?? localStorage.getItem(`token:${world}`) ?? undefined, ...(build ? { build: { ...build, name } } : {}) });
  });
}

/**
 * Open the running single-player game to co-op: upload it to the server as a new world
 * and rejoin it there as the same party (DESIGN.md §22). Friends join from the lobby.
 */
export async function openToCoop(worldName: string, playerName: string): Promise<void> {
  const g = game.value;
  if (!g) return;
  const save = JSON.parse(await g.saveData()) as Record<string, unknown>;
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (account.value) headers.authorization = `Bearer ${account.value.token}`;
  const r = await fetch('/api/worlds', { method: 'POST', headers, body: JSON.stringify({ name: worldName, save }) });
  const body = (await r.json()) as { id?: string; token?: string; error?: string };
  if (!r.ok || !body.id || !body.token) {
    ui.error.value = body.error ?? `Could not open to co-op (${r.status})`;
    return;
  }
  if (!account.value) localStorage.setItem(`token:${body.id}`, body.token);
  await joinWorld(body.id, playerName);
  toast(t('ui.coop_opened', { world: worldName }));
}

export function playReplay(text: string): Promise<void> {
  const r = JSON.parse(text) as { seed: number; ticks: number; log: LogEntry[]; party?: string; start?: 'leader' | 'company' };
  return begin((e) => {
    const g = new Game(e, workerTransport({ t: 'init', mode: 'replay', log: r.log, ticks: r.ticks, dev: false, seed: r.seed, speed: ui.replaySpeed.value, ...(r.party ? { party: r.party } : {}), ...(r.start ? { start: r.start } : {}) }), { name: 'Replay' });
    log(t('ui.replay'), 'system');
    return g;
  });
}

export function quitToMenu(): void {
  reset();
  ui.phase.value = 'menu';
}

export const isDev = DEV;
