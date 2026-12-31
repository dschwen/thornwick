import * as THREE from 'three/webgpu';
import { attribute, cameraPosition, color, dot, float, floor, hash, max, mix, normalWorld, normalize, positionWorld, pow, smoothstep, step, uniform, vec3 } from 'three/tsl';
import type { ContentBundle, Cosmos, M3, V3 } from '@world/shared';
import { proxyGeometry } from './shardMesh';

/**
 * The open sky of the shattered world (DESIGN.md §10.5): a dome that is blue
 * above and below the horizon (there is atmosphere all round), the small sun
 * where the cosmos puts it, stars at night, and every other shard as a one-draw
 * proxy at its true direction, orientation and lighting.
 */

export interface SkyColors {
  zenith: THREE.Color;
  horizon: THREE.Color;
  /** Below the horizon: the deep sky under the shards. */
  abyss: THREE.Color;
}

export const DOME_RADIUS = 4600;
/** Proxies farther than this are drawn at this distance, scaled down to the same angular size. */
const MAX_PROXY_DIST = 3800;

export class SkyDome {
  readonly mesh: THREE.Mesh;
  readonly zenith = uniform(new THREE.Color(0x3f7fd0));
  readonly horizon = uniform(new THREE.Color(0x9cc8ef));
  readonly abyss = uniform(new THREE.Color(0x6a9ad0));
  readonly sunDir = uniform(new THREE.Vector3(0, 1, 0));
  /** Angular radius of the sun disc, radians. */
  readonly sunSize = uniform(0.027);
  readonly night = uniform(0);
  readonly glow = uniform(1);

  constructor() {
    const mat = new THREE.MeshBasicNodeMaterial({ side: THREE.BackSide, depthWrite: false, fog: false });
    const dir = normalize(positionWorld.sub(cameraPosition));
    const y = dir.y;
    const up = pow(max(y, 0), 0.45);
    const down = pow(max(y.negate(), 0), 0.55);
    const base = mix(mix(this.horizon, this.zenith, up), this.abyss, down);
    const c = max(dot(dir, this.sunDir), 0);
    const halo = pow(c, 7).mul(0.35).add(pow(c, 90).mul(0.9)).mul(this.glow);
    const disc = smoothstep(this.sunSize.mul(1.15).cos(), this.sunSize.cos(), c).mul(28);
    const stars = step(0.9965, hash(floor(dir.mul(420)).dot(vec3(1, 157, 113)))).mul(this.night).mul(float(1).sub(halo.mul(3)).max(0)).mul(0.9);
    mat.colorNode = base.add(color(0xfff0d0).mul(halo.add(disc))).add(vec3(stars));
    this.mesh = new THREE.Mesh(new THREE.SphereGeometry(DOME_RADIUS, 48, 24), mat);
    this.mesh.name = 'sky';
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = -10;
    this.mesh.castShadow = false;
    this.mesh.receiveShadow = false;
  }

  update(camera: THREE.Camera): void {
    this.mesh.position.copy(camera.position);
  }

  set(colors: SkyColors, sun: THREE.Vector3, night: number, cloud: number): void {
    this.zenith.value.copy(colors.zenith);
    this.horizon.value.copy(colors.horizon);
    this.abyss.value.copy(colors.abyss);
    this.sunDir.value.copy(sun);
    this.night.value = night * (1 - cloud);
    this.glow.value = 1 - cloud * 0.85;
  }
}

interface ProxyView {
  id: string;
  mesh: THREE.Mesh;
  sun: { value: THREE.Vector3 };
  haze: { value: number };
}

/** All the other shards, positioned each frame from the cosmos. */
export class ShardSky {
  readonly group = new THREE.Group();
  private readonly views = new Map<string, ProxyView>();
  private readonly hazeColor = uniform(new THREE.Color(0x9cc8ef));
  private readonly m = new THREE.Matrix4();
  private readonly v = new THREE.Vector3();

  constructor(private readonly cosmos: Cosmos, bundle: ContentBundle) {
    this.group.name = 'shards';
    for (const s of bundle.cosmos.shards) {
      const proxy = bundle.proxies[s.id];
      if (!proxy) continue;
      const sun = uniform(new THREE.Vector3(0, 1, 0));
      const haze = uniform(0);
      const mat = new THREE.MeshBasicNodeMaterial({ fog: false });
      // Lambert lit by this shard's own sun direction, faded into the sky with distance.
      const lit = max(dot(normalize(normalWorld), sun), 0).mul(1.6).add(0.16);
      mat.colorNode = mix(attribute('color', 'vec3').mul(lit), this.hazeColor, haze);
      const mesh = new THREE.Mesh(proxyGeometry(proxy, s.kind, s.seed), mat);
      mesh.name = `shard:${s.id}`;
      mesh.matrixAutoUpdate = false;
      this.group.add(mesh);
      this.views.set(s.id, { id: s.id, mesh, sun, haze });
    }
  }

  /**
   * Place every shard as seen from `viewer` at game time `minutes`. `centre` is
   * where the viewer shard's centre sits in scene coordinates (its region centre).
   * Shards in `hidden` (the one you stand on, drawn in full) are not shown.
   */
  update(viewer: string, minutes: number, centre: THREE.Vector3, camera: THREE.Camera, horizon: THREE.Color, hidden: ReadonlySet<string>): void {
    this.hazeColor.value.copy(horizon);
    const sky = this.cosmos.sky(viewer, minutes);
    for (const s of sky) {
      const view = this.views.get(s.id);
      if (!view) continue;
      view.mesh.visible = !hidden.has(s.id);
      if (!view.mesh.visible) continue;
      this.place(view, s.pos, s.rot, s.sun, centre, camera);
    }
    const self = this.views.get(viewer);
    if (self) self.mesh.visible = !hidden.has(viewer);
    if (self?.mesh.visible) {
      const sun = this.cosmos.sunFrom(viewer, minutes).dir;
      this.place(self, [0, 0, 0], [1, 0, 0, 0, 1, 0, 0, 0, 1], sun, centre, camera);
    }
  }

  private place(view: ProxyView, pos: V3, rot: M3, sun: V3, centre: THREE.Vector3, camera: THREE.Camera): void {
    const p = this.v.set(centre.x + pos[0], centre.y + pos[1], centre.z + pos[2]);
    const d = p.distanceTo(camera.position);
    // Beyond the far plane: pull in along the view ray and shrink, same angular size.
    const k = d > MAX_PROXY_DIST ? MAX_PROXY_DIST / d : 1;
    if (k < 1) p.sub(camera.position).multiplyScalar(k).add(camera.position);
    this.m.set(rot[0] * k, rot[1] * k, rot[2] * k, p.x, rot[3] * k, rot[4] * k, rot[5] * k, p.y, rot[6] * k, rot[7] * k, rot[8] * k, p.z, 0, 0, 0, 1);
    view.mesh.matrix.copy(this.m);
    view.mesh.matrixWorldNeedsUpdate = true;
    view.sun.value.set(sun[0], sun[1], sun[2]);
    view.haze.value = Math.min(0.85, 1 - Math.exp(-d / 9000));
  }
}

