import { signal } from '@preact/signals';
import type { LocText } from '@world/shared';
import { bundle } from './content';

/** Current UI language; every component that calls t() re-renders when it changes. */
export const locale = signal(localStorage.getItem('locale') ?? (navigator.language.startsWith('de') ? 'de' : 'en'));
export const LOCALES = Object.keys(bundle.locale);

export function setLocale(l: string): void {
  locale.value = l;
  localStorage.setItem('locale', l);
  document.documentElement.lang = l;
}

/** Look up a localised string with {param} substitution; falls back to English, then the key. */
export function t(key: string, params?: Record<string, string | number>): string {
  const table = bundle.locale[locale.value] ?? {};
  let s = table[key] ?? bundle.locale.en?.[key];
  if (s === undefined) return params ? `${key} ${JSON.stringify(params)}` : key;
  if (params) s = s.replace(/\{(\w+)\}/g, (_, k: string) => (params[k] !== undefined ? String(params[k]) : `{${k}}`));
  return s;
}

export const has = (key: string): boolean => (bundle.locale[locale.value]?.[key] ?? bundle.locale.en?.[key]) !== undefined;

/** Display name of an item def (falls back to the id). */
export const itemName = (def: string): string => (has(`item.${def}`) ? t(`item.${def}`) : def.replace(/_/g, ' '));

/** Simulation messages carry ids; resolve them to localised names before substituting. */
export function tl(text: LocText): string {
  const p: Record<string, string | number> = {};
  for (const [k, v] of Object.entries(text.p ?? {})) {
    if (typeof v !== 'string') p[k] = v;
    else if (k === 'item') p[k] = itemName(v);
    else if (k === 'quest') p[k] = t(`quest.${v}`);
    else if (k === 'recipe') p[k] = t(`recipe.${v}`);
    else if (k === 'skill') p[k] = t(`skill.${v}`);
    else if (k === 'creature') p[k] = t(`creature.${v}`);
    else if (k === 'talent') p[k] = t(`talent.${v}`);
    else p[k] = v;
  }
  return t(text.key, p);
}

export function clock(minutes: number): string {
  const day = Math.floor(minutes / 1440) + 1;
  const m = Math.floor(minutes % 1440);
  const h = Math.floor(m / 60);
  const part = h < 5 ? 'night' : h < 7 ? 'dawn' : h < 11 ? 'morning' : h < 14 ? 'midday' : h < 18 ? 'afternoon' : h < 21 ? 'evening' : 'night';
  return `${t('time.day', { day })} · ${String(h).padStart(2, '0')}:${String(m % 60).padStart(2, '0')} · ${t(`time.${part}`)}`;
}
