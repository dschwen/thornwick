/** A finger on the screen, in CSS pixels. */
export interface Point {
  x: number;
  y: number;
}

/**
 * One step of a two-finger gesture, from the fingers' previous to their current positions:
 * `zoom` multiplies the camera distance (spreading the fingers gives < 1, closer),
 * `dx`/`dy` is how far the point between the fingers moved.
 */
export function twoFingerStep(a0: Point, b0: Point, a1: Point, b1: Point): { zoom: number; dx: number; dy: number } {
  const d0 = Math.hypot(b0.x - a0.x, b0.y - a0.y);
  const d1 = Math.hypot(b1.x - a1.x, b1.y - a1.y);
  // Fingers almost on top of each other give no usable scale.
  const zoom = d0 > 8 && d1 > 8 ? d0 / d1 : 1;
  return { zoom, dx: (a1.x + b1.x - a0.x - b0.x) / 2, dy: (a1.y + b1.y - a0.y - b0.y) / 2 };
}

/**
 * Metres of ground per screen pixel at the camera's focus, for dragging the map with the
 * fingers: across the screen, and into it (foreshortened by the view's pitch).
 */
export function groundPerPixel(distance: number, fovDeg: number, viewportHeight: number, lookDownSin: number): { across: number; into: number } {
  const across = (2 * distance * Math.tan((fovDeg * Math.PI) / 360)) / Math.max(1, viewportHeight);
  return { across, into: across / Math.max(0.3, lookDownSin) };
}

/** A finger held this long without travelling opens the context menu (ROADMAP 7). */
export const LONG_PRESS_MS = 450;
/** Travel, in CSS pixels, that turns a press into a drag. */
export const LONG_PRESS_SLOP = 10;

/** Whether a finger held since `downAt` and moved `travel` px has become a long press. */
export function longPressDue(downAt: number, now: number, travel: number): boolean {
  return travel < LONG_PRESS_SLOP && now - downAt >= LONG_PRESS_MS;
}

/** A two-finger tap pauses and resumes (ROADMAP 7): short, still, and no pinch. */
export const TWO_TAP_MS = 320;

export function isTwoFingerTap(ms: number, travel: number, zoom: number): boolean {
  return ms <= TWO_TAP_MS && travel < 20 && Math.abs(Math.log(zoom)) < 0.08;
}

/** Where a touch drag of an item lands (ROADMAP 7): the nearest `data-drop` ancestor's target. */
export type DropTarget = { container: number } | { equip: string; actor: number } | { ground: number };

export function dropTargetOf(el: Element | null): DropTarget | null {
  const host = el?.closest<HTMLElement>('[data-drop]');
  if (!host) return null;
  try {
    return JSON.parse(host.dataset.drop!) as DropTarget;
  } catch {
    return null;
  }
}
