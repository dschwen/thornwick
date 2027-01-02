/**
 * The map's turn (DESIGN.md §15.1). Oljaer and its neighbours are shards adrift around a
 * sun: there is no north to keep at the top, so the map turns to suit the player. `angle`
 * is radians clockwise on screen; positions are fractions (0..1) of the map canvas.
 */

/** World position → canvas fraction on a map of `size` metres turned by `angle`. */
export function mapFromWorld(x: number, z: number, size: number, angle: number): { fx: number; fy: number } {
  const u = x / size - 0.5;
  const v = z / size - 0.5;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  return { fx: 0.5 + u * cos - v * sin, fy: 0.5 + u * sin + v * cos };
}

/** Canvas fraction → world position: the inverse of `mapFromWorld`. */
export function mapToWorld(fx: number, fy: number, size: number, angle: number): { x: number; z: number } {
  const u = fx - 0.5;
  const v = fy - 0.5;
  const cos = Math.cos(-angle);
  const sin = Math.sin(-angle);
  return { x: (0.5 + u * cos - v * sin) * size, z: (0.5 + u * sin + v * cos) * size };
}

/**
 * The turn that puts the camera's view at the top of the map. The camera sits at
 * (sin yaw, cos yaw) from its focus, so it looks along (−sin yaw, −cos yaw).
 */
export function viewUpTurn(yaw: number): number {
  return yaw;
}
