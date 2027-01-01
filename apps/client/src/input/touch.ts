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
