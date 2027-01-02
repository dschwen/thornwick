import type { WeatherKind } from '@world/shared';
import { signal } from '@preact/signals';
import type { PlayerMsg } from '@world/shared';

type Msg<T extends PlayerMsg['t']> = Extract<PlayerMsg, { t: T }>;

export type Panel = 'inventory' | 'journal' | 'map' | 'abilities' | 'options' | 'menu' | 'console' | 'editor' | 'help' | 'saves' | 'keys';

export interface LogLine {
  id: number;
  text: string;
  kind: 'info' | 'combat' | 'quest' | 'say' | 'system' | 'loot';
  at: number;
}

export interface ContextAction {
  label: string;
  run: () => void;
  disabled?: boolean;
}

/** Target selection modes for abilities and "use with". */
export type Targeting =
  | { kind: 'ability'; caster: number; ability: string; target: 'enemy' | 'ally' | 'self' | 'point'; radius: number }
  | { kind: 'useWith'; actor: number; item: number };

/**
 * All UI state as signals. The game loop writes; Preact components read. Nothing
 * here is authoritative — it mirrors what the host replicated.
 */
export const ui = {
  phase: signal<'menu' | 'loading' | 'game'>('menu'),
  loadingText: signal(''),
  error: signal<string | null>(null),
  mode: signal<'local' | 'remote' | 'replay'>('local'),
  world: signal(''),
  dev: signal(false),
  backend: signal(''),
  quality: signal(''),
  fps: signal(0),

  minutes: signal(480),
  paused: signal(false),
  speed: signal(1),
  combat: signal(false),
  players: signal(1),
  pauseVotes: signal(0),
  region: signal('oljaer'),

  /** Bumped when replicated entities change (party, items, containers). */
  version: signal(0),
  selection: signal<number[]>([]),
  leader: signal<number | null>(null),

  /** The ending screen (ROADMAP 1), once the story has ended one of its three ways. */
  ending: signal<'help' | 'confront' | 'fallen' | null>(null),
  /** A playing cutscene's overlay (captions, fades); set to null to skip it. */
  cutscene: signal<{ text: string | null; speaker: string | null; black: number; flash: number; skippable: boolean } | null>(null),
  dialogue: signal<Msg<'dialogue'> | null>(null),
  dialogueHistory: signal<{ who: 'npc' | 'pc'; text: string }[]>([]),
  shop: signal<Msg<'shop'> | null>(null),
  craft: signal<Msg<'craft'> | null>(null),
  journal: signal<Msg<'journal'>>({ t: 'journal', quests: [], keywords: [], flags: {} }),
  openContainers: signal<number[]>([]),
  panels: signal<Set<Panel>>(new Set()),
  inventoryActor: signal<number | null>(null),
  /** Which inventory tab opens (ROADMAP 5: the level-up badge opens the character tab). */
  inventoryTab: signal<'pack' | 'stats'>('pack'),

  log: signal<LogLine[]>([]),
  toast: signal<{ text: string; at: number } | null>(null),
  targeting: signal<Targeting | null>(null),
  hover: signal<{ text: string; sub?: string; x: number; y: number; hostile?: boolean } | null>(null),
  context: signal<{ x: number; y: number; title: string; actions: ContextAction[] } | null>(null),
  /** Map fog of war: explored cells per region (16 m cells), bumped by the renderer. */
  explored: signal(0),
  exportData: signal<{ region: string; data: string } | null>(null),
  replaySpeed: signal(1),
  weather: signal<WeatherKind>('clear'),
  /** F1 editor: active tool and the entity being edited. */
  editTool: signal<EditTool | null>(null),
  editSelected: signal<number | null>(null),
};

export type EditTool =
  | { kind: 'place'; type: 'creature' | 'item'; def: string }
  | { kind: 'move'; id: number }
  | { kind: 'paint'; block: boolean }
  | { kind: 'select' };

let logId = 0;
export function log(text: string, kind: LogLine['kind'] = 'info'): void {
  const next = [...ui.log.value, { id: ++logId, text, kind, at: performance.now() }];
  ui.log.value = next.length > 200 ? next.slice(-200) : next;
}

export function toast(text: string): void {
  ui.toast.value = { text, at: performance.now() };
}

export function togglePanel(p: Panel, on?: boolean): void {
  const s = new Set(ui.panels.value);
  const want = on ?? !s.has(p);
  if (want) s.add(p);
  else s.delete(p);
  ui.panels.value = s;
}

export const isOpen = (p: Panel): boolean => ui.panels.value.has(p);
