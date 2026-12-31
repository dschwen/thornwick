import { signal } from '@preact/signals';
import type { LogEntry } from '@world/shared';
import { Game } from './game';
import { t } from './i18n';
import { socketTransport, workerTransport } from './net/transport';
import { preloadAssets } from './render/assets';
import { Engine } from './render/engine';
import { readSave } from './saves';
import { log, ui } from './state/store';

/** The running session (null in the main menu). */
export const game = signal<Game | null>(null);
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

export function newGame(name: string): Promise<void> {
  return begin((e) => new Game(e, workerTransport({ t: 'init', mode: 'new', dev: DEV, seed: SEED }), { name, saveName: name }));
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
    return new Game(e, tr, { name, token: localStorage.getItem(`token:${world}`) ?? undefined });
  });
}

export function playReplay(text: string): Promise<void> {
  const r = JSON.parse(text) as { seed: number; ticks: number; log: LogEntry[] };
  return begin((e) => {
    const g = new Game(e, workerTransport({ t: 'init', mode: 'replay', log: r.log, ticks: r.ticks, dev: false, seed: r.seed, speed: ui.replaySpeed.value }), { name: 'Replay' });
    log(t('ui.replay'), 'system');
    return g;
  });
}

export function quitToMenu(): void {
  reset();
  ui.phase.value = 'menu';
}

export const isDev = DEV;
