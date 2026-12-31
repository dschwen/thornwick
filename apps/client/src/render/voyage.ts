import * as THREE from 'three/webgpu';
import type { Cosmos, RouteDef, V3 } from '@world/shared';
import { makeSkyship, type Skyship } from './skyship';

/**
 * The crossing between shards (DESIGN.md §10.5). The ship leaves the origin
 * dock on a curve drawn in the origin shard's frame, and at the midpoint the
 * whole scene switches exactly into the destination shard's frame (cosmos
 * transfer), so the sky stays continuous while the shard underfoot changes.
 * Game time runs from departure to arrival as a time-lapse: the sun and the
 * other shards wheel past. The destination loads during the first part; the
 * flight holds short of the dock until it is ready.
 */

const v3 = (a: V3): THREE.Vector3 => new THREE.Vector3(a[0], a[1], a[2]);
const ease = (t: number): number => t * t * (3 - 2 * t);

function bezier(p: THREE.Vector3[], t: number, out: THREE.Vector3): THREE.Vector3 {
  const u = 1 - t;
  return out
    .copy(p[0]!).multiplyScalar(u * u * u)
    .addScaledVector(p[1]!, 3 * u * u * t)
    .addScaledVector(p[2]!, 3 * u * t * t)
    .addScaledVector(p[3]!, t * t * t);
}

export interface VoyageEnds {
  route: RouteDef;
  fromShard: string;
  toShard: string;
  /** Region centres in scene coordinates (= each region's own coordinates). */
  fromCentre: THREE.Vector3;
  toCentre: THREE.Vector3;
  /** Ground height at each dock. */
  fromGround: number;
  toGround: number;
  departed: number;
  arrived: number;
}

export class VoyageFlight {
  readonly ship: Skyship = makeSkyship();
  /** Progress 0 → 1. */
  t = 0;
  /** True once the destination scene is ready; the flight waits at HOLD until then. */
  ready = false;
  static readonly DURATION = 16;
  static readonly HOLD = 0.8;
  private readonly a: THREE.Vector3[];
  private readonly b: THREE.Vector3[];
  private readonly pos = new THREE.Vector3();
  private readonly ahead = new THREE.Vector3();
  private readonly tmp = new THREE.Vector3();
  private readonly look = new THREE.Vector3();
  private readonly startPos = new THREE.Vector3();
  private readonly startQuat = new THREE.Quaternion();
  // A camera, so lookAt points its −Z (view direction) at the target.
  private readonly chase = new THREE.PerspectiveCamera();

  constructor(readonly ends: VoyageEnds, cosmos: Cosmos) {
    const { route, fromShard, toShard, fromCentre, toCentre } = ends;
    const mid = this.minutesAt(0.5);
    // Where the destination's centre is, seen from the origin at the midpoint.
    const rel = v3(cosmos.sky(fromShard, mid).find((s) => s.id === toShard)!.pos);
    const half = rel.clone().multiplyScalar(0.5);
    const dir = rel.clone().normalize();
    const fromDock = new THREE.Vector3(route.from.x, ends.fromGround + 0.8, route.from.z);
    const toDock = new THREE.Vector3(route.to.x, ends.toGround + 0.8, route.to.z);
    const outFrom = fromDock.clone().sub(fromCentre).setY(0).normalize();
    const outTo = toDock.clone().sub(toCentre).setY(0).normalize();
    const reach = Math.min(500, rel.length() * 0.3);
    const midA = fromCentre.clone().add(half);
    this.a = [fromDock, fromDock.clone().addScaledVector(outFrom, 90).add(new THREE.Vector3(0, 30, 0)), midA.clone().addScaledVector(dir, -reach), midA];
    // The same midpoint and heading, in the destination's frame.
    const midB = toCentre.clone().add(v3(cosmos.transfer(fromShard, toShard, mid, [half.x, half.y, half.z])));
    const r = cosmos.transferRot(fromShard, toShard, mid);
    const dirB = v3([r[0] * dir.x + r[1] * dir.y + r[2] * dir.z, r[3] * dir.x + r[4] * dir.y + r[5] * dir.z, r[6] * dir.x + r[7] * dir.y + r[8] * dir.z]);
    this.b = [midB, midB.clone().addScaledVector(dirB, reach), toDock.clone().addScaledVector(outTo, 110).add(new THREE.Vector3(0, 35, 0)), toDock];
    this.ship.group.position.copy(fromDock);
  }

  /** Remember where the tactical camera was, to ease out of it. */
  begin(camera: THREE.Camera): void {
    this.startPos.copy(camera.position);
    this.startQuat.copy(camera.quaternion);
  }

  /** Game minutes shown at progress t (departure → arrival). */
  minutesAt(t: number): number {
    return this.ends.departed + (this.ends.arrived - this.ends.departed) * ease(t);
  }

  get minutes(): number {
    return this.minutesAt(this.t);
  }

  /** Which shard's frame the scene is in right now. */
  get inDestination(): boolean {
    return this.t >= 0.5;
  }

  get done(): boolean {
    return this.t >= 1;
  }

  /** Advance the flight, place the ship, and fly the camera behind it. */
  update(dt: number, camera: THREE.PerspectiveCamera, arrival?: THREE.Camera): void {
    const step = dt / VoyageFlight.DURATION;
    this.t = Math.min(1, this.ready ? this.t + step : Math.min(VoyageFlight.HOLD, this.t + step));
    const [path, u] = this.t < 0.5 ? [this.a, this.t * 2] : [this.b, (this.t - 0.5) * 2];
    // Slow off the dock and into the next one; fast across the open sky.
    const s = u < 0.5 ? (this.t < 0.5 ? ease(u) : u) : this.t >= 0.5 ? ease(u) : u;
    bezier(path, s, this.pos);
    bezier(path, Math.min(1, s + 0.02), this.ahead);
    if (this.ahead.distanceToSquared(this.pos) < 1e-6) this.ahead.copy(this.pos).add(this.tmp.set(0, 0, 1));
    const g = this.ship.group;
    g.position.copy(this.pos);
    g.lookAt(this.ahead);
    // Bank into turns a little.
    g.rotateZ(Math.sin(this.t * Math.PI * 4) * 0.06);
    const flying = Math.min(1, Math.min(this.t, 1 - this.t) * 12);
    this.ship.update(dt, 0.15 + 0.85 * flying);
    // Chase camera: behind, above and a little to the side, looking past the ship.
    const fwd = this.tmp.copy(this.ahead).sub(this.pos).normalize();
    const side = new THREE.Vector3().crossVectors(fwd, THREE.Object3D.DEFAULT_UP).normalize();
    const c = this.chase;
    c.position.copy(this.pos).addScaledVector(fwd, -34).addScaledVector(side, 10).add(new THREE.Vector3(0, 13, 0));
    this.look.copy(this.pos).addScaledVector(fwd, 18).add(new THREE.Vector3(0, 2, 0));
    c.lookAt(this.look);
    // Ease out of the tactical view at the start and back into it at the dock.
    const out = ease(Math.min(1, this.t / 0.1));
    camera.position.lerpVectors(this.startPos, c.position, out);
    camera.quaternion.slerpQuaternions(this.startQuat, c.quaternion, out);
    if (arrival && this.t > 0.88) {
      const k = ease(Math.min(1, (this.t - 0.88) / 0.12));
      camera.position.lerp(arrival.position, k);
      camera.quaternion.slerp(arrival.quaternion, k);
    }
  }

  get position(): THREE.Vector3 {
    return this.pos;
  }
}
