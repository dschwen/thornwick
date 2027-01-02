import { signal, effect } from '@preact/signals';

export type Quality = 'low' | 'medium' | 'high' | 'ultra';

export const ACTIONS = [
  'pause', 'inventory', 'journal', 'map', 'abilities', 'menu', 'console', 'editor', 'highlight', 'help',
  'rotateLeft', 'rotateRight', 'panUp', 'panDown', 'panLeft', 'panRight', 'selectAll', 'navDebug', 'tactical', 'recenter',
] as const;
export type Action = (typeof ACTIONS)[number];

export const DEFAULT_KEYS: Record<Action, string> = {
  pause: 'Space',
  inventory: 'KeyI',
  journal: 'KeyJ',
  map: 'KeyM',
  abilities: 'KeyK',
  menu: 'Escape',
  console: 'Backquote',
  editor: 'F1',
  highlight: 'Tab',
  help: 'KeyH',
  rotateLeft: 'KeyQ',
  rotateRight: 'KeyE',
  panUp: 'KeyW',
  panDown: 'KeyS',
  panLeft: 'KeyA',
  panRight: 'KeyD',
  selectAll: 'KeyA+Ctrl',
  navDebug: 'F3',
  tactical: 'KeyT',
  recenter: 'KeyC',
};

export interface Settings {
  quality: Quality | 'auto';
  master: number;
  music: number;
  ambience: number;
  sfx: number;
  /** Voice bus volume (DESIGN.md §16). */
  voice: number;
  uiScale: number;
  textSize: number;
  dyslexicFont: boolean;
  colorblind: boolean;
  reduceMotion: boolean;
  autoPause: boolean;
  /** More auto-pause triggers (DESIGN.md §11.2). */
  pauseLowHp: boolean;
  pauseSpell: boolean;
  pauseRound: boolean;
  showMarkers: boolean;
  /** Map rotation (radians), and whether the map turns with the camera so the view is up. */
  mapTurn: number;
  mapFollow: boolean;
  /** Tactical slow-motion while the key is held (true) or toggled per press (false). */
  tacticalHold: boolean;
  keys: Record<Action, string>;
}

const DEFAULTS: Settings = {
  quality: 'auto',
  master: 0.8,
  music: 0.5,
  ambience: 0.7,
  sfx: 0.8,
  voice: 0.8,
  uiScale: 1,
  textSize: 1,
  dyslexicFont: false,
  colorblind: false,
  reduceMotion: false,
  autoPause: true,
  pauseLowHp: true,
  pauseSpell: false,
  pauseRound: false,
  showMarkers: true,
  mapTurn: 0,
  mapFollow: false,
  tacticalHold: false,
  keys: { ...DEFAULT_KEYS },
};

function load(): Settings {
  try {
    const raw = JSON.parse(localStorage.getItem('settings') ?? '{}') as Partial<Settings>;
    return { ...DEFAULTS, ...raw, keys: { ...DEFAULT_KEYS, ...(raw.keys ?? {}) } };
  } catch {
    return { ...DEFAULTS, keys: { ...DEFAULT_KEYS } };
  }
}

export const settings = signal<Settings>(load());

export function updateSettings(patch: Partial<Settings>): void {
  settings.value = { ...settings.value, ...patch };
}

effect(() => {
  const s = settings.value;
  localStorage.setItem('settings', JSON.stringify(s));
  const root = document.documentElement;
  root.style.setProperty('--ui-scale', String(s.uiScale));
  root.style.setProperty('--text-scale', String(s.textSize));
  root.classList.toggle('dyslexic', s.dyslexicFont);
  root.classList.toggle('colorblind', s.colorblind);
  root.classList.toggle('reduce-motion', s.reduceMotion);
});

/** Turn a KeyboardEvent into the binding format used in settings ("KeyA+Ctrl"). */
export function keyOf(e: KeyboardEvent): string {
  return e.code + (e.ctrlKey || e.metaKey ? '+Ctrl' : '') + (e.altKey ? '+Alt' : '');
}

export function actionFor(e: KeyboardEvent): Action | null {
  const k = keyOf(e);
  for (const a of ACTIONS) if (settings.value.keys[a] === k) return a;
  return null;
}

export function keyLabel(k: string): string {
  return k.replace(/^Key/, '').replace(/^Digit/, '').replace('Backquote', '`').replace('+Ctrl', ' + Ctrl').replace('+Alt', ' + Alt');
}

/** The auto-pause triggers as the host's `options` command wants them. */
export function autoPauseOptions(): { sighted: boolean; lowHp: boolean; spellDone: boolean; roundEnd: boolean } {
  const s = settings.value;
  return { sighted: s.autoPause, lowHp: s.pauseLowHp, spellDone: s.pauseSpell, roundEnd: s.pauseRound };
}
