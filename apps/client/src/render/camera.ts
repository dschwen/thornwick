import * as THREE from 'three/webgpu';
import { clamp, lerp, type StaticWorld } from '@world/shared';
import { CameraCollision } from './camcollide';

/** Steepest view the collision may lift the camera to (near straight down). */
const MAX_PITCH = 1.45;

const collide = typeof location === 'undefined' || new URLSearchParams(location.search).get('camcollide') !== '0';

/**
 * Baldur's Gate–style overhead camera: orbits a ground focus point, zooms between
 * a close cinematic angle and a high tactical view, and follows the terrain.
 */
export class TacticalCamera {
  readonly focus = new THREE.Vector3();
  yaw = Math.PI * 0.25;
  distance = 30;
  readonly minDistance = 9;
  readonly maxDistance = 75;
  /** Extra upward tilt in radians (middle-drag): 0 = tactical, up to looking just above the horizon. */
  tiltAmount = 0;
  private targetTilt = 0;
  private targetYaw = this.yaw;
  private targetDistance = this.distance;
  private readonly targetFocus = new THREE.Vector3();
  private readonly tmp = new THREE.Vector3();

  /** Floor height when the party is on an upper level (DESIGN.md §8.6); null = the ground. */
  floorY: number | null = null;
  /** Rapier camera collision for the current region (null with `?camcollide=0`). */
  collision: CameraCollision | null;
  /** Current pulled-in distance (eases back out after an obstacle). */
  private reach = Infinity;
  private readonly origin = new THREE.Vector3();
  /** Extra pitch the collision has lifted the view by (eases back down). */
  private lift = 0;

  /** Unit vector from the focus towards the eye at `pitch` (and the current yaw). */
  private eyeDir(pitch: number): THREE.Vector3 {
    const c = Math.cos(pitch);
    return this.tmp.set(Math.sin(this.yaw) * c, Math.sin(pitch), Math.cos(this.yaw) * c);
  }

  constructor(private world: StaticWorld) {
    this.collision = collide ? new CameraCollision(world) : null;
  }

  setWorld(world: StaticWorld): void {
    if (world === this.world) return;
    this.world = world;
    this.collision?.dispose();
    this.collision = collide ? new CameraCollision(world) : null;
  }

  /**
   * Following a character (set by a move order or recenter, cleared by any pan): the game
   * feeds its position to `track` every frame while this is on.
   */
  tracking = false;
  /**
   * Where the player may look (the fog of war's leash, DESIGN.md §15.1): pans and glides
   * stop at its edge. Following a character is never held back.
   */
  allowed: ((x: number, z: number) => boolean) | null = null;

  jumpTo(x: number, z: number): void {
    this.targetFocus.set(x, 0, z);
    this.focus.set(x, surfaceAt(this.world, x, z), z);
  }

  /** Glide the view to a point the player picked (stops following). */
  glideTo(x: number, z: number): void {
    this.tracking = false;
    if (this.allowed && !this.allowed(x, z)) return;
    this.targetFocus.set(x, 0, z);
  }

  /** Keep gliding towards the followed character (does not stop following). */
  track(x: number, z: number): void {
    this.targetFocus.set(x, 0, z);
  }

  /** Pan in camera-relative axes (right, forward) in metres. Stops following. */
  pan(right: number, forward: number): void {
    this.tracking = false;
    const sin = Math.sin(this.yaw);
    const cos = Math.cos(this.yaw);
    const fx = this.targetFocus.x;
    const fz = this.targetFocus.z;
    const dx = right * cos - forward * sin;
    const dz = -right * sin - forward * cos;
    this.targetFocus.x += dx;
    this.targetFocus.z += dz;
    // The leash: slide along its edge if one axis is still free, else stay put. A view
    // already outside it (the fog arrived late) is not held.
    const ok = this.allowed;
    if (ok && ok(fx, fz) && !ok(this.targetFocus.x, this.targetFocus.z)) {
      if (ok(fx + dx, fz)) this.targetFocus.set(fx + dx, 0, fz);
      else if (ok(fx, fz + dz)) this.targetFocus.set(fx, 0, fz + dz);
      else this.targetFocus.set(fx, 0, fz);
    }
    const size = this.world.terrain.size;
    this.targetFocus.x = clamp(this.targetFocus.x, 0, size);
    this.targetFocus.z = clamp(this.targetFocus.z, 0, size);
    // On a shard the view may lean out over the edge, but not wander off into the sky.
    const island = this.world.terrain.island;
    if (island) {
      const dx = this.targetFocus.x - island.cx;
      const dz = this.targetFocus.z - island.cz;
      const d = Math.hypot(dx, dz);
      const max = this.world.terrain.edgeDistance(this.targetFocus.x, this.targetFocus.z) + d + 12;
      if (d > max) {
        this.targetFocus.x = island.cx + (dx / d) * max;
        this.targetFocus.z = island.cz + (dz / d) * max;
      }
    }
  }

  /** Tilt the view up towards the horizon (positive) or back down. */
  tilt(delta: number): void {
    this.targetTilt = clamp(this.targetTilt + delta, 0, 1.2);
  }

  rotate(delta: number): void {
    this.targetYaw += delta;
  }

  /** Dialogue close-up (DESIGN.md §10.1): ease in on a point, and back out when cleared. */
  closeUp(point: { x: number; z: number } | null): void {
    this.close = point;
  }

  private close: { x: number; z: number } | null = null;

  zoom(factor: number): void {
    this.targetDistance = clamp(this.targetDistance * factor, this.minDistance, this.maxDistance);
  }

  /** Pan speed scales with zoom so it feels the same at every height. */
  get panSpeed(): number {
    return this.distance * 0.9;
  }

  update(dt: number, camera: THREE.PerspectiveCamera): void {
    const k = 1 - Math.exp(-dt * 10);
    this.yaw = lerp(this.yaw, this.targetYaw, k);
    const c = this.close;
    const kc = c ? 1 - Math.exp(-dt * 3) : k;
    this.distance = lerp(this.distance, c ? Math.min(this.targetDistance, 9) : this.targetDistance, kc);
    this.tiltAmount = lerp(this.tiltAmount, c ? 0 : this.targetTilt, k);
    this.focus.x = lerp(this.focus.x, c ? c.x : this.targetFocus.x, kc);
    this.focus.z = lerp(this.focus.z, c ? c.z : this.targetFocus.z, kc);
    const ground = this.floorY ?? Math.max(surfaceAt(this.world, this.focus.x, this.focus.z), this.world.terrain.waterLevel);
    this.focus.y = lerp(this.focus.y, ground, 1 - Math.exp(-dt * 4));

    // Lower pitch when zoomed in (see faces), steeper when zoomed out (tactical).
    const zt = (this.distance - this.minDistance) / (this.maxDistance - this.minDistance);
    const basePitch = Math.max(0.04, lerp(0.62, 1.08, Math.sqrt(zt)) - this.tiltAmount);
    this.origin.set(this.focus.x, this.focus.y + 1.2, this.focus.z);
    // Collision (Rapier): a wall or hillside between the party and the eye first lifts
    // the camera over it (no ceilings overhead); only if it is still in the way does the
    // camera stop short of it. Both snap in at once and ease back out.
    let pitch = basePitch;
    let free = Infinity;
    if (this.collision?.ready) {
      for (let p = basePitch; ; p = Math.min(MAX_PITCH, p + 0.12)) {
        free = this.collision.cast(this.origin, this.eyeDir(p), this.distance) - 0.4;
        pitch = p;
        if (free >= this.distance - 0.4 || free >= 6 || p >= MAX_PITCH) break;
      }
    }
    this.lift = pitch > this.lift + basePitch ? pitch - basePitch : lerp(this.lift, pitch - basePitch, 1 - Math.exp(-dt * 2.5));
    pitch = Math.min(MAX_PITCH, basePitch + this.lift);
    const dir = this.eyeDir(pitch);
    if (this.collision?.ready) free = this.collision.cast(this.origin, dir, this.distance) - 0.4;
    const target = Math.max(0.6, Math.min(this.distance, free));
    this.reach = target < this.reach ? target : lerp(this.reach, target, 1 - Math.exp(-dt * 3));
    const reach = Math.min(this.distance, this.reach);
    // The eye sits on the ray from 1.2 m above the focus.
    camera.position.copy(this.origin).addScaledVector(dir, reach);
    // Never dip below the terrain.
    const minY = this.world.terrain.heightAt(camera.position.x, camera.position.z) + 2;
    if (camera.position.y < minY) camera.position.y = minY;
    // Tilted up, look past the focus towards the horizon.
    camera.lookAt(this.focus.x, this.focus.y + 1 + this.tiltAmount * this.distance * 0.35, this.focus.z);
  }
}

/** Ground height, or the rim height when (x, z) is out over a shard's edge. */
export function surfaceAt(world: StaticWorld, x: number, z: number): number {
  const t = world.terrain;
  const island = t.island;
  if (!island || t.onShard(x, z, 1.6)) return t.heightAt(x, z);
  const a = Math.atan2(z - island.cz, x - island.cx);
  const r = t.edgeDistance(x, z) + Math.hypot(x - island.cx, z - island.cz) - 1.6;
  return t.heightAt(island.cx + Math.cos(a) * r, island.cz + Math.sin(a) * r);
}
