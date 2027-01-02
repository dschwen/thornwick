import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { buildRegion, groundWeights } from '@world/shared';
import { bundle, db } from '../src/content';
import { ambienceMix, BOSS_MOTIFS, chordHz, FOOTSTEP, STINGERS, strideSeconds, surfaceAt, SYNTH_SOUNDS, themeFor } from '../src/audio/themes';

/** The audio pass (ROADMAP 6): footsteps by surface, region themes, and every sound having a source. */
const region = (id: string) => buildRegion(db.regions.get(id)!, 1337, bundle.manifests);
const root = join(__dirname, '..', '..', '..');

function sources(dir: string, out: string[] = []): string[] {
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) sources(p, out);
    else if (/\.tsx?$/.test(f)) out.push(p);
  }
  return out;
}

describe('footsteps by surface (ROADMAP 6)', () => {
  it('maps the ground under a step to a surface and a sound', () => {
    const olj = region('oljaer');
    const house = olj.buildings.find((b) => b.id === 'house_weaver')!;
    expect(surfaceAt(olj, house.x, house.z)).toBe('wood');
    const pond = olj.ponds[0]!;
    expect(surfaceAt(olj, pond.x, pond.z)).toBe('water');
    const river = olj.rivers![0]!.samples[3]!;
    expect(surfaceAt(olj, river[0], river[1])).toBe('water');
    // Open meadow away from paths is grass; a well-trodden path is stone.
    let meadow: [number, number] | null = null;
    let path: [number, number] | null = null;
    for (let x = 90; x < 170 && (!meadow || !path); x += 1)
      for (let z = 90; z < 170; z += 1) {
        const w = groundWeights(olj, x, z);
        if (!meadow && w.path < 0.05 && w.rock < 0.1 && olj.buildings.every((b) => Math.hypot(b.x - x, b.z - z) > 8) && olj.ponds.every((p) => Math.hypot(p.x - x, p.z - z) > p.r + 2)) meadow = [x, z];
        if (!path && w.path > 0.8) path = [x, z];
      }
    expect(surfaceAt(olj, ...meadow!)).toBe('grass');
    expect(surfaceAt(olj, ...path!)).toBe('stone');
    // Vesk Tor: snow underfoot, and its ponds are ice.
    const vesk = region('vesk_tor');
    expect(surfaceAt(vesk, 120, 220)).toBe('snow');
    expect(surfaceAt(vesk, vesk.ponds[0]!.x, vesk.ponds[0]!.z)).toBe('stone');
    // Underground it is stone throughout.
    expect(surfaceAt(region('crypt'), 20, 20)).toBe('stone');
    expect(Object.values(FOOTSTEP).sort()).toEqual(['step_grass', 'step_snow', 'step_stone', 'step_water', 'step_wood']);
  });

  it('paces steps to the walking speed', () => {
    expect(strideSeconds(0)).toBe(Infinity);
    expect(strideSeconds(1.5)).toBeCloseTo(0.5);
    expect(strideSeconds(3)).toBeLessThan(strideSeconds(1.5));
    expect(strideSeconds(20)).toBe(0.24);
  });
});

describe('region themes, motifs and ambience (ROADMAP 6)', () => {
  it('gives each settlement its own theme, and Aumen a mournful one after the fall', () => {
    const ids = ['oljaer', 'aumen', 'far_lantern', 'vesk_tor'].map((r) => themeFor(db.regions.get(r)!).id);
    expect(new Set(ids).size).toBe(4);
    expect(ids).toEqual(['pastoral', 'lively', 'airy', 'cold']);
    const ruin = bundle.regionStates.find((s) => s.replaces === 'aumen' && s.state === 'ruin')!;
    expect(themeFor({ id: ruin.id }, ruin.state).id).toBe('mournful');
    expect(themeFor(db.regions.get('crypt')!).id).toBe('deep');
    // Chords are triads in the theme's key.
    const [a, b, c] = chordHz(themeFor(db.regions.get('oljaer')!), 0);
    expect(b / a).toBeCloseTo(2 ** (4 / 12));
    expect(c / a).toBeCloseTo(2 ** (7 / 12));
    const cold = themeFor(db.regions.get('vesk_tor')!);
    const past = themeFor(db.regions.get('oljaer')!);
    expect(cold.density).toBeLessThan(past.density);
    expect(cold.step).toBeGreaterThan(themeFor(db.regions.get('aumen')!).step);
  });

  it('has a boss motif for the Warden and for Sefa', () => {
    for (const id of Object.keys(BOSS_MOTIFS)) expect(db.creatures.has(id), id).toBe(true);
    expect(BOSS_MOTIFS.hollow_warden).toBeDefined();
    expect(BOSS_MOTIFS.sefa_fury).toBeDefined();
  });

  it('layers harbour, forge, crowd and ice wind by place', () => {
    const base = { outdoor: true, town: false, ruined: false, dock: Infinity, forge: Infinity, night: false, wind: 0.2 };
    expect(ambienceMix(base)).toEqual({ harbour: 0, forge: 0, crowd: 0, icewind: 0 });
    expect(ambienceMix({ ...base, dock: 5 }).harbour).toBeGreaterThan(0.4);
    expect(ambienceMix({ ...base, forge: 3 }).forge).toBeGreaterThan(0.4);
    expect(ambienceMix({ ...base, town: true }).crowd).toBeGreaterThan(0);
    expect(ambienceMix({ ...base, town: true, ruined: true }).crowd).toBe(0);
    expect(ambienceMix({ ...base, town: true, night: true }).crowd).toBeLessThan(ambienceMix({ ...base, town: true }).crowd);
    expect(ambienceMix({ ...base, climate: 'cold' }).icewind).toBeGreaterThan(0);
    expect(ambienceMix({ ...base, climate: 'cold', outdoor: false }).icewind).toBe(0);
  });
});

describe('every sound has a source (ROADMAP 6)', () => {
  const synth = new Set<string>(SYNTH_SOUNDS);
  const index = JSON.parse(readFileSync(join(root, 'apps/client/public/assets/audio/index.json'), 'utf8')) as { sounds: { name: string }[] };
  const recorded = new Set(index.sounds.map((s) => s.name));

  it('has a synth case for each listed sound, and lists each case', () => {
    const src = readFileSync(join(root, 'apps/client/src/audio/audio.ts'), 'utf8');
    const cases = new Set([...src.matchAll(/case '([a-z_]+)':/g)].map((m) => m[1]!));
    for (const s of synth) expect(cases.has(s), s).toBe(true);
    for (const c of cases) expect(synth.has(c), c).toBe(true);
    // Recorded effects fall back to the synth in browsers that cannot decode Opus.
    for (const r of recorded) expect(synth.has(r), r).toBe(true);
  });

  it('can play every name the game asks for', () => {
    const wanted = new Set<string>();
    for (const f of sources(join(root, 'apps/client/src'))) for (const m of readFileSync(f, 'utf8').matchAll(/audio\.play\('([a-z_]+)'/g)) wanted.add(m[1]!);
    for (const f of sources(join(root, 'packages/shared/src'))) for (const m of readFileSync(f, 'utf8').matchAll(/k: 'sound'[^}]*?s: (?:[^,}]*?\? )?'([a-z_]+)'(?: : '([a-z_]+)')?/g)) [m[1], m[2]].forEach((x) => x && wanted.add(x));
    for (const v of [...Object.values(FOOTSTEP), ...Object.values(STINGERS)]) wanted.add(v);
    for (const a of bundle.abilities) if (a.sound) wanted.add(a.sound);
    for (const c of bundle.cutscenes) for (const s of c.shots) if (s.sound) wanted.add(s.sound);
    expect(wanted.size).toBeGreaterThan(30);
    for (const w of wanted) expect(synth.has(w) || recorded.has(w), w).toBe(true);
  });
});
