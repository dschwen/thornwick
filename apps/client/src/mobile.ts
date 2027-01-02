import type { Quality } from './settings';

/**
 * Phones and tablets (ROADMAP 7). A touch-first device has a coarse primary pointer and
 * touch points; a laptop with a touch screen keeps a fine pointer and stays "desktop".
 */
export function isMobile(): boolean {
  if (typeof matchMedia === 'undefined' || typeof navigator === 'undefined') return false;
  return matchMedia('(pointer: coarse)').matches && (navigator.maxTouchPoints ?? 0) > 0;
}

/**
 * The preset before the first-launch benchmark has run: low on a mobile GPU, high with
 * WebGPU, medium on WebGL2. The benchmark may step a mobile device up to medium, no further.
 */
export function startingQuality(backend: string, mobile: boolean): Quality {
  if (mobile) return 'low';
  return backend === 'WebGPU' ? 'high' : 'medium';
}

export function qualityCeiling(mobile: boolean): Quality {
  return mobile ? 'medium' : 'ultra';
}
