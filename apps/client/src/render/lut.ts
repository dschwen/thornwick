import * as THREE from 'three/webgpu';
import type { GradeDef, GradeParams } from '@world/shared';

/** LUT edge length: 17³ entries, enough for smooth grades (DESIGN.md §10.1). */
export const LUT_SIZE = 17;

/** The grade applied to one display-referred colour (0–1); also used by the tests. */
export function gradeColor(p: GradeParams, r: number, g: number, b: number): [number, number, number] {
  const c = [r, g, b].map((v, i) => Math.pow(Math.max(0, v * p.gain[i]! + p.lift[i]!), 1 / p.gamma[i]!));
  for (let i = 0; i < 3; i++) c[i] = (c[i]! - 0.5) * p.contrast + 0.5;
  const lum = 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;
  const l = Math.min(1, Math.max(0, lum));
  for (let i = 0; i < 3; i++) {
    c[i] = lum + (c[i]! - lum) * p.saturation;
    c[i] = c[i]! + p.shadows[i]! * (1 - l) * (1 - l) + p.highlights[i]! * l * l;
  }
  return c.map((v) => Math.min(1, Math.max(0, v))) as [number, number, number];
}

/** Bake a grade into a 3D LUT texture (RGBA8, linear filtering). */
export function bakeLut(p: GradeParams, size = LUT_SIZE): THREE.Data3DTexture {
  const data = new Uint8Array(size * size * size * 4);
  let o = 0;
  for (let bz = 0; bz < size; bz++)
    for (let gy = 0; gy < size; gy++)
      for (let rx = 0; rx < size; rx++) {
        const [r, g, b] = gradeColor(p, rx / (size - 1), gy / (size - 1), bz / (size - 1));
        data[o++] = Math.round(r * 255);
        data[o++] = Math.round(g * 255);
        data[o++] = Math.round(b * 255);
        data[o++] = 255;
      }
  const tex = new THREE.Data3DTexture(data, size, size, size);
  tex.format = THREE.RGBAFormat;
  tex.type = THREE.UnsignedByteType;
  tex.minFilter = tex.magFilter = THREE.LinearFilter;
  tex.wrapS = tex.wrapT = tex.wrapR = THREE.ClampToEdgeWrapping;
  tex.unpackAlignment = 1;
  tex.needsUpdate = true;
  return tex;
}

const IDENTITY: GradeParams = { lift: [0, 0, 0], gamma: [1, 1, 1], gain: [1, 1, 1], contrast: 1, saturation: 1, shadows: [0, 0, 0], highlights: [0, 0, 0] };

export interface LutSet {
  id: string;
  day: THREE.Data3DTexture;
  golden: THREE.Data3DTexture;
  night: THREE.Data3DTexture;
}

const cache = new Map<string, LutSet>();

/** The three LUTs of a look, baked once and kept. */
export function lutsFor(g: GradeDef | undefined): LutSet {
  const id = g?.id ?? 'identity';
  let s = cache.get(id);
  if (!s) {
    s = { id, day: bakeLut(g?.day ?? IDENTITY), golden: bakeLut(g?.golden ?? IDENTITY), night: bakeLut(g?.night ?? IDENTITY) };
    cache.set(id, s);
  }
  return s;
}
