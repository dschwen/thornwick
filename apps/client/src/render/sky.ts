import * as THREE from 'three/webgpu';
import { attribute, cameraPosition, color, dot, float, floor, hash, max, mix, normalWorld, normalize, positionWorld, pow, smoothstep, step, uniform, vec3 } from 'three/tsl';
import type { ContentBundle, Cosmos, M3, V3 } from '@world/shared';
import { proxyGeometry } from './shardMesh';

/**
 * The open sky of the shattered world (DESIGN.md §10.8): a dome that is blue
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
  /** The shard's base proxy, and the one for the state its region is in now. */
  base: THREE.BufferGeometry;
  state?: string;
  /** Pieces of a shard that shattered in an impact, and the dust it threw up. */
  fragments?: THREE.Mesh[];
  dust?: THREE.Mesh[];
}

/** Dust puffs of an impact cloud: offset (in cloud radii) and size. */
const DUST_PUFFS: [number, number, number, number][] = [
  [0, 0, 0, 0.75],
  [0.45, 0.15, 0.1, 0.55],
  [-0.4, 0.1, -0.2, 0.6],
  [0.1, -0.35, 0.4, 0.5],
  [-0.15, 0.4, -0.45, 0.45],
  [0.3, -0.2, -0.5, 0.5],
  [-0.5, -0.25, 0.35, 0.45],
];

/** Fragments a shattered shard breaks into, and how far they drift from the impact. */
const FRAGMENTS = 9;
const FRAGMENT_DIRS: THREE.Vector3[] = Array.from({ length: FRAGMENTS }, (_, k) => {
  const a = k * 2.399963;
  const y = 1 - (2 * (k + 0.5)) / FRAGMENTS;
  const r = Math.sqrt(1 - y * y);
  return new THREE.Vector3(Math.cos(a) * r, y * 0.6, Math.sin(a) * r);
});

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
      const geo = proxyGeometry(proxy, s.kind, s.seed);
      const mesh = new THREE.Mesh(geo, mat);
      mesh.name = `shard:${s.id}`;
      mesh.matrixAutoUpdate = false;
      this.group.add(mesh);
      this.views.set(s.id, { id: s.id, mesh, sun, haze, base: geo });
    }
    this.bundle = bundle;
  }

  private readonly bundle: ContentBundle;
  /** Region states by region id (flags `region_<id>`), for the proxies of changed shards. */
  states: Record<string, string> = {};
  private readonly tm = new THREE.Matrix4();
  private readonly tq = new THREE.Quaternion();
  private readonly tv = new THREE.Vector3();

  /** Swap a shard's proxy for its region's current state (a ruined city, say). */
  private applyState(view: ProxyView, minutes: number): void {
    const def = this.cosmos.shards.get(view.id);
    let state = def?.region ? this.states[def.region] : undefined;
    // Before the impact that changed it, the sky still shows it whole (cutscene time-lapse).
    if (state)
      for (const id of this.impactors(view.id)) {
        const im = this.cosmos.impactOf(id, minutes);
        if (!im || im.u < 1) state = undefined;
      }
    if (state === view.state) return;
    view.state = state;
    const proxy = state ? this.bundle.proxies[`${view.id}@${state}`] : undefined;
    view.mesh.geometry = proxy && def ? proxyGeometry(proxy, def.kind, def.seed) : view.base;
  }

  /** Shards that story events drive into `target`. */
  private impactors(target: string): string[] {
    const out: string[] = [];
    for (const ev of this.bundle.events) for (const a of ev.actions) if ('collide' in a && a.collide === target) out.push(a.orbit);
    return out;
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
      this.applyState(view, minutes);
      const im = this.cosmos.impactOf(s.id, minutes);
      const shattered = !!im && im.u >= 1;
      view.mesh.visible = !hidden.has(s.id) && !shattered;
      this.showFragments(view, shattered && !hidden.has(s.id) ? minutes - im!.at : null, s.pos, s.rot, s.sun, centre, camera);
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

  /**
   * A shattered shard: its pieces burst from the point of impact, slow, and hang there
   * tumbling, a debris cloud on the struck shard's flank. `since` is minutes since impact.
   */
  private showFragments(view: ProxyView, since: number | null, pos: V3, rot: M3, sun: V3, centre: THREE.Vector3, camera: THREE.Camera): void {
    if (since === null) {
      for (const f of view.fragments ?? []) f.visible = false;
      for (const d of view.dust ?? []) d.visible = false;
      return;
    }
    if (!view.dust) {
      // Overlapping translucent puffs read as a cloud where one sphere reads as a ball.
      const mat = new THREE.MeshBasicMaterial({ color: 0xc2b49a, transparent: true, depthWrite: false, fog: false });
      const geo = new THREE.IcosahedronGeometry(1, 2);
      view.dust = DUST_PUFFS.map((_, k) => {
        const d = new THREE.Mesh(geo, mat);
        d.name = `dust:${view.id}:${k}`;
        d.matrixAutoUpdate = false;
        d.renderOrder = 2;
        this.group.add(d);
        return d;
      });
    }
    if (!view.fragments) {
      view.fragments = FRAGMENT_DIRS.map((_, k) => {
        const f = new THREE.Mesh(view.base, view.mesh.material);
        f.name = `fragment:${view.id}:${k}`;
        f.matrixAutoUpdate = false;
        this.group.add(f);
        return f;
      });
    }
    const r = this.cosmos.sizeOf(view.id);
    // Out fast, then easing to a stop over about three hours.
    const spread = r * (0.6 + 2.4 * (1 - Math.exp(-Math.max(0, since) / 60)));
    // A dust cloud: blooms in the first minutes, thins out over half a day.
    const t = Math.max(0, since);
    const cloud = r * (1.2 + 3.5 * (1 - Math.exp(-t / 25)));
    (view.dust[0]!.material as THREE.MeshBasicMaterial).opacity = 0.22 * Math.exp(-t / 160) * Math.min(1, t / 2 + 0.3);
    view.dust.forEach((d, k) => {
      const [ox, oy, oz, sz] = DUST_PUFFS[k]!;
      d.visible = t < 720;
      const c = cloud * sz;
      this.placeMesh(d, [pos[0] + ox * cloud, pos[1] + oy * cloud, pos[2] + oz * cloud], [c, 0, 0, 0, c * 0.85, 0, 0, 0, c], centre, camera);
    });
    view.fragments.forEach((f, k) => {
      f.visible = true;
      const d = FRAGMENT_DIRS[k]!;
      const off = this.tv.set(d.x * spread, d.y * spread, d.z * spread);
      const p: V3 = [pos[0] + off.x, pos[1] + off.y, pos[2] + off.z];
      // Each piece tumbles about its own axis.
      this.tq.setFromAxisAngle(d, since * 0.004 * (1 + k * 0.3));
      this.tm.makeRotationFromQuaternion(this.tq);
      const e = this.tm.elements;
      const s = 0.3 + 0.2 * ((k * 37) % 5) / 4;
      // rot · tumble, scaled
      const m: M3 = [0, 0, 0, 0, 0, 0, 0, 0, 0];
      for (let i = 0; i < 3; i++)
        for (let j = 0; j < 3; j++) m[i * 3 + j] = s * (rot[i * 3] * e[j * 4]! + rot[i * 3 + 1] * e[j * 4 + 1]! + rot[i * 3 + 2] * e[j * 4 + 2]!);
      this.placeMesh(f, p, m, centre, camera);
    });
    view.sun.value.set(sun[0], sun[1], sun[2]);
  }

  private placeMesh(mesh: THREE.Mesh, pos: V3, rot: M3, centre: THREE.Vector3, camera: THREE.Camera): void {
    const p = this.v.set(centre.x + pos[0], centre.y + pos[1], centre.z + pos[2]);
    const d = p.distanceTo(camera.position);
    const k = d > MAX_PROXY_DIST ? MAX_PROXY_DIST / d : 1;
    if (k < 1) p.sub(camera.position).multiplyScalar(k).add(camera.position);
    this.m.set(rot[0] * k, rot[1] * k, rot[2] * k, p.x, rot[3] * k, rot[4] * k, rot[5] * k, p.y, rot[6] * k, rot[7] * k, rot[8] * k, p.z, 0, 0, 0, 1);
    mesh.matrix.copy(this.m);
    mesh.matrixWorldNeedsUpdate = true;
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

