import { groundWeights, type StaticWorld } from '@world/shared';

/**
 * What the audio says about place and state (ROADMAP 6): the ground under a footstep, each
 * region's musical theme, boss motifs, story stingers and the extra ambience layers. Pure
 * data and functions, so it is unit-tested without an AudioContext.
 */

export type Surface = 'grass' | 'stone' | 'wood' | 'snow' | 'water';

/** The footstep sound for each surface. */
export const FOOTSTEP: Record<Surface, string> = {
  grass: 'step_grass',
  stone: 'step_stone',
  wood: 'step_wood',
  snow: 'step_snow',
  water: 'step_water',
};

/**
 * The surface at a point: stone underground, wood inside a building, water in a pond or
 * brook (ice on a cold shard counts as stone), else whatever the ground splat shows most.
 */
export function surfaceAt(world: StaticWorld, x: number, z: number): Surface {
  if (world.def.kind === 'dungeon') return 'stone';
  for (const b of world.buildings) if (Math.abs(x - b.x) < b.hx - 0.2 && Math.abs(z - b.z) < b.hz - 0.2) return 'wood';
  const cold = world.def.climate === 'cold';
  for (const p of world.ponds) if (Math.hypot(x - p.x, z - p.z) < p.r - 0.5) return cold ? 'stone' : 'water';
  for (const r of world.rivers ?? []) for (const [sx, sz] of r.samples) if (Math.hypot(x - sx, z - sz) < r.width * 0.5) return 'water';
  const w = groundWeights(world, x, z);
  if (w.snow > 0.5) return 'snow';
  if (w.rock > 0.45 || w.path > 0.5) return 'stone';
  return 'grass';
}

/** Seconds between footsteps at a walking speed (a stride is about 0.75 m). */
export function strideSeconds(speed: number): number {
  return speed <= 0.1 ? Infinity : Math.max(0.24, 0.75 / speed);
}

// ---------------------------------------------------------------- music

/** Modes as semitones above the root. */
const MODES = {
  ionian: [0, 2, 4, 5, 7, 9, 11],
  dorian: [0, 2, 3, 5, 7, 9, 10],
  phrygian: [0, 1, 3, 5, 7, 8, 10],
  lydian: [0, 2, 4, 6, 7, 9, 11],
  mixolydian: [0, 2, 4, 5, 7, 9, 10],
  aeolian: [0, 2, 3, 5, 7, 8, 10],
} as const;

export interface Theme {
  id: string;
  mode: keyof typeof MODES;
  /** Root of the pad chords, in Hz. */
  root: number;
  /** Seconds per step (eight steps a bar). */
  step: number;
  /** Chord roots as scale degrees, one per bar. */
  progression: number[];
  pad: OscillatorType;
  lead: OscillatorType;
  /** Chance of a melody note per step. */
  density: number;
  /** Drum stem level in the explore and town mixes, 0..1. */
  drums: number;
}

const THEMES: Record<string, Theme> = {
  // Oljaer: pastoral, a major key, unhurried.
  pastoral: { id: 'pastoral', mode: 'ionian', root: 146.8, step: 0.34, progression: [0, 5, 3, 4], pad: 'triangle', lead: 'sine', density: 0.4, drums: 0 },
  // Aumen: a lively market town.
  lively: { id: 'lively', mode: 'mixolydian', root: 130.8, step: 0.26, progression: [0, 6, 3, 0], pad: 'triangle', lead: 'triangle', density: 0.55, drums: 0.35 },
  // Aumen after the fall: slow, minor, thin.
  mournful: { id: 'mournful', mode: 'aeolian', root: 110, step: 0.44, progression: [0, 5, 2, 6], pad: 'sine', lead: 'sine', density: 0.22, drums: 0 },
  // Far Lantern: airy, the raised fourth, high and open.
  airy: { id: 'airy', mode: 'lydian', root: 174.6, step: 0.36, progression: [0, 1, 0, 4], pad: 'sine', lead: 'sine', density: 0.3, drums: 0 },
  // Vesk Tor: sparse and cold, a low root and long gaps.
  cold: { id: 'cold', mode: 'aeolian', root: 82.4, step: 0.46, progression: [0, 0, 5, 6], pad: 'sine', lead: 'triangle', density: 0.16, drums: 0 },
  // Crypts, deeps and mines.
  deep: { id: 'deep', mode: 'phrygian', root: 73.4, step: 0.4, progression: [0, 1, 0, 6], pad: 'sawtooth', lead: 'sine', density: 0.14, drums: 0 },
  // Anywhere else: the original D dorian.
  wander: { id: 'wander', mode: 'dorian', root: 146.8, step: 0.32, progression: [0, 6, 3, 4], pad: 'triangle', lead: 'sine', density: 0.4, drums: 0 },
};

const BY_REGION: Record<string, string> = {
  oljaer: 'pastoral',
  aumen: 'lively',
  far_lantern: 'airy',
  vesk_tor: 'cold',
};

/** The theme for a region, in a state (`ruin` turns Aumen mournful; a fallen Lantern too). */
export function themeFor(def: { id: string; kind?: string; ambience?: string; climate?: string }, state?: string | null): Theme {
  if (state === 'ruin' || state === 'fallen') return THEMES.mournful!;
  const named = BY_REGION[def.id];
  if (named) return THEMES[named]!;
  if (def.kind === 'dungeon' || def.ambience === 'crypt') return THEMES.deep!;
  if (def.climate === 'cold') return THEMES.cold!;
  return THEMES.wander!;
}

/** Frequencies of a scale degree (any integer; wraps into higher or lower octaves). */
export function degreeHz(theme: Theme, degree: number, octave = 0): number {
  const m = MODES[theme.mode];
  const o = Math.floor(degree / m.length);
  const i = ((degree % m.length) + m.length) % m.length;
  return theme.root * 2 ** (octave + o + m[i]! / 12);
}

/** The triad on a scale degree: root, third and fifth. */
export function chordHz(theme: Theme, degree: number): [number, number, number] {
  return [degreeHz(theme, degree), degreeHz(theme, degree + 2), degreeHz(theme, degree + 4)];
}

/** A boss motif: semitone offsets from the theme root's upper octave, one per step (null rests). */
export interface Motif {
  notes: (number | null)[];
  wave: OscillatorType;
}

/** Bosses with their own motif in combat (ROADMAP 6). */
export const BOSS_MOTIFS: Record<string, Motif> = {
  // The Hollow Warden: a heavy falling tritone, over and over.
  hollow_warden: { notes: [0, null, -6, null, 0, null, -6, -7], wave: 'sawtooth' },
  // Sefa: a rising line that never resolves.
  sefa_fury: { notes: [0, 3, 6, 10, null, 9, 6, 3], wave: 'triangle' },
  sefa_caught: { notes: [0, 3, 6, 10, null, 9, 6, 3], wave: 'triangle' },
};

/** The boss whose motif plays, if one is in the fight. */
export function bossIn(defs: Iterable<string>): string | null {
  for (const d of defs) if (BOSS_MOTIFS[d]) return d;
  return null;
}

// ---------------------------------------------------------------- stingers

/** Story stingers (ROADMAP 6): a short phrase over the music for a moment that matters. */
export const STINGERS = {
  questDone: 'stinger_quest',
  levelUp: 'level',
  reveal: 'stinger_reveal',
} as const;

// ---------------------------------------------------------------- ambience

export interface AmbienceInput {
  outdoor: boolean;
  climate?: string;
  /** Town: two or more houses stand near the focus. */
  town: boolean;
  /** The region is in a ruined state (nobody haggles in a ruin). */
  ruined: boolean;
  /** Metres to the nearest dock or pier, and to the nearest lit forge. */
  dock: number;
  forge: number;
  night: boolean;
  wind: number;
}

/** Gains for the extra ambience layers: harbour, forge, crowd murmur, wind in the ice. */
export function ambienceMix(a: AmbienceInput): { harbour: number; forge: number; crowd: number; icewind: number } {
  const near = (d: number, r: number): number => Math.max(0, 1 - d / r);
  return {
    harbour: a.outdoor ? 0.55 * near(a.dock, 45) : 0,
    forge: 0.6 * near(a.forge, 16),
    crowd: a.outdoor && a.town && !a.ruined ? (a.night ? 0.12 : 0.35) : 0,
    icewind: a.outdoor && a.climate === 'cold' ? 0.3 + 0.5 * a.wind : 0,
  };
}

// ---------------------------------------------------------------- the sound list

/** Every sound the live synth can make (audio.ts has a case for each; tests check both ways). */
export const SYNTH_SOUNDS = [
  'chop', 'murmur', 'swing', 'hit', 'arrow_hit', 'miss', 'spell', 'heal', 'door_open', 'door_close', 'pickup', 'coins',
  'bell', 'portal', 'push', 'death', 'level', 'quest', 'click', 'thunder', 'impact', 'alert',
  // ROADMAP 6: footsteps, stingers, ability sounds.
  'step_grass', 'step_stone', 'step_wood', 'step_snow', 'step_water',
  'stinger_quest', 'stinger_reveal',
  'frost', 'spark', 'blink', 'shout', 'bash', 'fire', 'venom', 'holy',
] as const;
