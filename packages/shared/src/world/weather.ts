import { mulberry32 } from '../math';

/**
 * Weather (DESIGN.md §10.2, §16). A pure function of the world seed and the game
 * clock, so the authoritative host, single-player worker and every co-op client
 * agree without replicating anything. Weather changes in 3-hour slots and blends
 * over the first 40 minutes of each slot. Dungeons have no weather.
 */
export type WeatherKind = 'clear' | 'cloudy' | 'rain' | 'storm' | 'fog';

export interface Weather {
  kind: WeatherKind;
  /** 0..1 cloud cover (dims the sun). */
  cloud: number;
  /** 0..1 rain intensity. */
  rain: number;
  /** 0..1 fog density (shortens sight). */
  fog: number;
  /** 0..1 wind strength (grass sway, rain slant, wind ambience). */
  wind: number;
}

export const WEATHER_SLOT_MINUTES = 180;
const BLEND_MINUTES = 40;

const PARAMS: Record<WeatherKind, Omit<Weather, 'kind'>> = {
  clear: { cloud: 0.1, rain: 0, fog: 0, wind: 0.2 },
  cloudy: { cloud: 0.6, rain: 0, fog: 0.05, wind: 0.45 },
  rain: { cloud: 0.85, rain: 0.65, fog: 0.2, wind: 0.55 },
  storm: { cloud: 1, rain: 1, fog: 0.3, wind: 1 },
  fog: { cloud: 0.5, rain: 0, fog: 0.9, wind: 0.05 },
};

export const CLEAR: Weather = { kind: 'clear', ...PARAMS.clear };

/** Weather type of one 3-hour slot. */
export function slotWeather(seed: number, slot: number): WeatherKind {
  // The first day's morning is always fair, so a new game starts in sunshine.
  if (slot <= 3) return 'clear';
  const r = mulberry32((Math.imul(seed | 0, 73856093) ^ Math.imul(slot, 19349663)) | 0)();
  const hour = ((slot * WEATHER_SLOT_MINUTES) / 60) % 24;
  if (r < 0.44) return 'clear';
  if (r < 0.68) return 'cloudy';
  if (r < 0.84) return 'rain';
  if (r < 0.9) return 'storm';
  // Fog only gathers at night and in the early morning.
  return hour < 9 || hour >= 21 ? 'fog' : 'cloudy';
}

const smooth = (t: number): number => t * t * (3 - 2 * t);

export function weatherAt(seed: number, minutes: number, outdoor = true): Weather {
  if (!outdoor) return { ...CLEAR, cloud: 0, wind: 0 };
  const slot = Math.floor(minutes / WEATHER_SLOT_MINUTES);
  const kind = slotWeather(seed, slot);
  const prev = slotWeather(seed, slot - 1);
  const into = minutes - slot * WEATHER_SLOT_MINUTES;
  const t = prev === kind ? 1 : smooth(Math.min(1, into / BLEND_MINUTES));
  const a = PARAMS[prev];
  const b = PARAMS[kind];
  const mix = (k: keyof typeof a): number => a[k] + (b[k] - a[k]) * t;
  return { kind: t < 0.5 ? prev : kind, cloud: mix('cloud'), rain: mix('rain'), fog: mix('fog'), wind: mix('wind') };
}

/** To-hit penalty for bows and other missiles in rain and wind. */
export function rangedPenalty(w: Weather): number {
  return Math.round(w.rain * 2 + w.wind * 1);
}

/** Multiplier for how far creatures notice enemies (fog, heavy rain). */
export function sightFactor(w: Weather): number {
  return 1 - 0.5 * w.fog - 0.15 * w.rain;
}
