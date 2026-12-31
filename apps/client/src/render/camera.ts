import * as THREE from 'three/webgpu';
import { clamp, lerp, type StaticWorld } from '@world/shared';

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
  private targetYaw = this.yaw;
  private targetDistance = this.distance;
  private readonly targetFocus = new THREE.Vector3();
  private readonly tmp = new THREE.Vector3();

  constructor(private world: StaticWorld) {}

  setWorld(world: StaticWorld): void {
    this.world = world;
  }

  jumpTo(x: number, z: number): void {
    this.targetFocus.set(x, 0, z);
    this.focus.set(x, this.world.terrain.heightAt(x, z), z);
  }

  glideTo(x: number, z: number): void {
    this.targetFocus.set(x, 0, z);
  }

  /** Pan in camera-relative axes (right, forward) in metres. */
  pan(right: number, forward: number): void {
    const sin = Math.sin(this.yaw);
    const cos = Math.cos(this.yaw);
    this.targetFocus.x += right * cos - forward * sin;
    this.targetFocus.z += -right * sin - forward * cos;
    const size = this.world.terrain.size;
    this.targetFocus.x = clamp(this.targetFocus.x, 0, size);
    this.targetFocus.z = clamp(this.targetFocus.z, 0, size);
  }

  rotate(delta: number): void {
    this.targetYaw += delta;
  }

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
    this.distance = lerp(this.distance, this.targetDistance, k);
    this.focus.x = lerp(this.focus.x, this.targetFocus.x, k);
    this.focus.z = lerp(this.focus.z, this.targetFocus.z, k);
    const ground = Math.max(this.world.terrain.heightAt(this.focus.x, this.focus.z), this.world.terrain.waterLevel);
    this.focus.y = lerp(this.focus.y, ground, 1 - Math.exp(-dt * 4));

    // Lower pitch when zoomed in (see faces), steeper when zoomed out (tactical).
    const zt = (this.distance - this.minDistance) / (this.maxDistance - this.minDistance);
    const pitch = lerp(0.62, 1.08, Math.sqrt(zt));
    const horiz = Math.cos(pitch) * this.distance;
    this.tmp.set(Math.sin(this.yaw) * horiz, Math.sin(pitch) * this.distance, Math.cos(this.yaw) * horiz);
    camera.position.copy(this.focus).add(this.tmp);
    // Never dip below the terrain.
    const minY = this.world.terrain.heightAt(camera.position.x, camera.position.z) + 2;
    if (camera.position.y < minY) camera.position.y = minY;
    camera.lookAt(this.focus.x, this.focus.y + 1, this.focus.z);
  }
}
