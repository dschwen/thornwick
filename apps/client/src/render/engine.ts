import * as THREE from 'three/webgpu';
import { ClusteredLighting } from 'three/addons/lighting/ClusteredLighting.js';
import { CLEAR, type Weather } from '@world/shared';
import { dot, float, getViewPosition, mix, mrt, normalView, output, pass, renderOutput, screenUV, select, texture, texture3D, uniform, vec3, vec4 } from 'three/tsl';
import { lut3D } from 'three/addons/tsl/display/Lut3DNode.js';
import { ao } from 'three/addons/tsl/display/GTAONode.js';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import { fxaa } from 'three/addons/tsl/display/FXAANode.js';
import { dof } from 'three/addons/tsl/display/DepthOfFieldNode.js';
import { CSMShadowNode } from 'three/addons/csm/CSMShadowNode.js';
import { FAR_CASTER_LAYER, SHADOW_PROXY_LAYER } from './layers';
import type { GradeDef, LightSpot } from '@world/shared';
import { LUT_SIZE, lutsFor, type LutSet } from './lut';
import type { Quality } from '../settings';
import { SkyDome, type SkyColors } from './sky';

const SKY_DAY = new THREE.Color(0x9cc8ef);
const OVERCAST = new THREE.Color(0x8a929c);
const FOG_GREY = new THREE.Color(0xb4bcc4);
const SKY_DUSK = new THREE.Color(0xe39a6a);
const SKY_NIGHT = new THREE.Color(0x0a1022);
const ZENITH_DAY = new THREE.Color(0x3f7fd0);
const ZENITH_NIGHT = new THREE.Color(0x03060f);
const ABYSS_DAY = new THREE.Color(0x5f93cf);
const ABYSS_NIGHT = new THREE.Color(0x070d1e);
/** Night light: the sky glow and the sunlit shards overhead (there is no moon). */
const SHARDLIGHT = new THREE.Color(0x8ea8e0);
const SUN_DAY = new THREE.Color(0xfff1d6);
const SUN_DUSK = new THREE.Color(0xffa060);

export interface QualityProfile {
  pixelRatio: number;
  shadowSize: number;
  csm: boolean;
  post: boolean;
  ao: boolean;
  grass: number;
  pointLights: number;
  /** Nearest local lights that cast shadows (DESIGN.md §10.2: ≤ 4). */
  shadowLights: number;
  treeLodDistance: number;
  /** View distance: scales how far from the focus NPCs, creatures and items are drawn. */
  viewScale: number;
  /** Animation LOD (DESIGN.md §10.5): past each distance (m), animate every n-th frame. */
  animLod: [number, number][];
}

export const PROFILES: Record<Quality, QualityProfile> = {
  low: { pixelRatio: 0.75, shadowSize: 1024, csm: false, post: false, ao: false, grass: 0, pointLights: 3, shadowLights: 0, treeLodDistance: 40, viewScale: 0.8, animLod: [[40, 4], [20, 2]] },
  medium: { pixelRatio: 1, shadowSize: 2048, csm: false, post: true, ao: false, grass: 0.5, pointLights: 6, shadowLights: 1, treeLodDistance: 45, viewScale: 1, animLod: [[60, 4], [30, 2]] },
  high: { pixelRatio: 1.5, shadowSize: 2048, csm: false, post: true, ao: true, grass: 1, pointLights: 10, shadowLights: 2, treeLodDistance: 50, viewScale: 1.1, animLod: [[70, 4], [40, 2]] },
  ultra: { pixelRatio: 2, shadowSize: 4096, csm: true, post: true, ao: true, grass: 1.6, pointLights: 16, shadowLights: 4, treeLodDistance: 90, viewScale: 1.2, animLod: [[90, 4], [50, 2]] },
};

/** The saved quality setting, read without importing the settings store (no cycle). */
function settingsQuality(): string | null {
  try {
    return (JSON.parse(localStorage.getItem('settings') ?? '{}') as { quality?: string }).quality ?? null;
  } catch {
    return null;
  }
}

/** Local-light budget per tier with clustered shading (DESIGN.md §10.2: ≤ 64 visible). */
const CLUSTERED_LIGHTS: Record<Quality, number> = { low: 8 /* only with ?clustered=1 */, medium: 24, high: 48, ultra: 64 };

/**
 * Owns the renderer, scene, camera, global lighting, post-processing and the light
 * budget. WebGPU where available, WebGL2 otherwise (`?webgl` forces it).
 */

export class Engine {
  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;
  readonly sun = new THREE.DirectionalLight(0xffffff, 3);
  readonly hemi = new THREE.HemisphereLight(0xbfd8ff, 0x4a3b2a, 1.2);
  readonly fog: THREE.Fog;
  readonly dome = new SkyDome();
  /** Current sky colours (the shard proxies fade into the horizon colour). */
  readonly sky: SkyColors = { zenith: ZENITH_DAY.clone(), horizon: SKY_DAY.clone(), abyss: ABYSS_DAY.clone() };
  /** 0 = night, 1 = full day. */
  daylight = 1;
  indoor = false;
  /** 0..1: how far the party is inside a probe-lit building (render/probe.ts). */
  interior = 0;
  profile: QualityProfile = PROFILES.medium;
  quality: Quality = 'medium';
  private pipeline: THREE.RenderPipeline | null = null;
  /** The same pipeline with depth of field, used only while a dialogue close-up blurs. */
  private pipelineDof: THREE.RenderPipeline | null = null;
  private csm: CSMShadowNode | null = null;
  private readonly shadowFocus = new THREE.Vector3();
  private readonly pool: THREE.PointLight[] = [];
  private spots: LightSpot[] = [];
  private lightTimer = 0;
  private readonly vignette = uniform(0.35);
  /**
   * Fog of war shroud (DESIGN.md §15.1): a byte per cell (see FogView) over `fogExtent`
   * metres, darkening what was never seen and dimming what is out of sight. `fogOn` 0
   * shows everything (cutscenes, voyages, `?fog=0`).
   */
  private fogMap: THREE.Texture = new THREE.DataTexture(new Uint8Array([255]), 1, 1, THREE.RedFormat, THREE.UnsignedByteType);
  private readonly fogExtent = uniform(1);
  readonly fogOn = uniform(0);
  /** The shroud's texture nodes in the current pipelines (each samples at its own uv). */
  private fogNodes: { value: THREE.Texture }[] = [];

  setFogMap(map: THREE.Texture, extent: number): void {
    this.fogMap = map;
    this.fogExtent.value = extent;
    for (const n of this.fogNodes) n.value = map;
  }

  /**
   * The shroud over a lit scene colour: each pixel's ground position from the depth
   * buffer, looked up in the fog texture. Never seen: black; seen before: dim and grey;
   * in sight: untouched. The sky, and anything off the region's grid, is left alone.
   */
  private shroud(color: THREE.Node, depth: THREE.Node): THREE.Node {
    const d = (depth as unknown as ReturnType<typeof float>).x;
    const view = getViewPosition(screenUV, d, uniform(this.camera.projectionMatrixInverse));
    const world = uniform(this.camera.matrixWorld).mul(vec4(view, 1));
    const uv = world.xz.div(this.fogExtent);
    const node = texture(this.fogMap, uv);
    this.fogNodes.push(node as unknown as { value: THREE.Texture });
    const onGrid = uv.x.greaterThanEqual(0).and(uv.x.lessThanEqual(1)).and(uv.y.greaterThanEqual(0)).and(uv.y.lessThanEqual(1)).and(d.lessThan(0.99999));
    const v = mix(float(1), select(onGrid, node.r, float(1)), this.fogOn);
    const c = color as unknown as ReturnType<typeof vec4>;
    const grey = vec3(dot(c.rgb, vec3(0.2126, 0.7152, 0.0722)));
    return vec4(mix(grey, c.rgb, v.mul(v)).mul(v), c.a) as unknown as THREE.Node;
  }
  /**
   * Colour grade (DESIGN.md §10.1): the region's look as three 3D LUTs (day, golden hour,
   * night), blended by these weights from the sun's height.
   */
  private luts: LutSet = lutsFor(undefined);
  private readonly lutDay = texture3D(this.luts.day);
  private readonly lutGolden = texture3D(this.luts.golden);
  private readonly lutNight = texture3D(this.luts.night);
  private readonly lutWeights = uniform(new THREE.Vector3(1, 0, 0));
  private readonly lutTarget = new THREE.Vector3(1, 0, 0);
  /** Dialogue depth of field (high/ultra): focus distance and how much of it to blend in. */
  private readonly focusDistance = uniform(10);
  private readonly dofAmount = uniform(0);

  private constructor(readonly renderer: THREE.WebGPURenderer) {
    // Far enough for the shards across the sky (sky.ts keeps them inside it).
    this.camera = new THREE.PerspectiveCamera(40, innerWidth / innerHeight, 0.5, 5000);
    this.fog = new THREE.Fog(SKY_DAY.clone(), 90, 260);
    this.scene.fog = this.fog;
    this.scene.background = SKY_DAY.clone();
    this.sun.castShadow = true;
    const s = this.sun.shadow.camera;
    s.left = -45;
    s.right = 45;
    s.top = 45;
    s.bottom = -45;
    s.near = 1;
    s.far = 260;
    this.sun.shadow.camera.layers.enable(SHADOW_PROXY_LAYER);
    this.sun.shadow.bias = -0.0004;
    this.sun.shadow.normalBias = 0.03;
    this.scene.add(this.sun, this.sun.target, this.hemi, this.dome.mesh);
  }

  static async create(container: HTMLElement): Promise<Engine> {
    const forceWebGL = new URLSearchParams(location.search).has('webgl');
    const renderer = new THREE.WebGPURenderer({ antialias: false, forceWebGL, powerPreference: 'high-performance' });
    renderer.setSize(innerWidth, innerHeight);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.0;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    await renderer.init();
    // Many local lights (DESIGN.md §10.2): Forward+ clustered shading, so each fragment
    // evaluates only the lights whose range reaches its cluster. Low quality keeps plain
    // forward lights: with three of them the cluster pass and its heavier shaders cost
    // more than they save (on CPU rasterizers they stall start-up for many seconds).
    // `?clustered=0|1` overrides.
    const params = new URLSearchParams(location.search);
    const startQuality = params.get('quality') ?? settingsQuality();
    const clustered = params.get('clustered') === '1' || (params.get('clustered') !== '0' && startQuality !== 'low');
    if (clustered) {
      try {
        renderer.lighting = new ClusteredLighting(128, 32, 24, 32);
      } catch (err) {
        console.warn('[engine] clustered lighting unavailable', err);
      }
    }
    container.appendChild(renderer.domElement);
    const engine = new Engine(renderer);
    addEventListener('resize', () => engine.resize());
    return engine;
  }

  get backendName(): string {
    return (this.renderer.backend as { isWebGPUBackend?: boolean }).isWebGPUBackend ? 'WebGPU' : 'WebGL2';
  }

  /** Apply a quality tier: resolution, shadows, post chain, light budget. */
  setQuality(q: Quality): void {
    this.quality = q;
    this.profile = PROFILES[q];
    const p = this.profile;
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, p.pixelRatio));
    this.sun.shadow.mapSize.set(p.shadowSize, p.shadowSize);
    this.sun.shadow.map?.dispose();
    this.sun.shadow.map = null;
    if (p.csm && !this.csm) {
      try {
        // Fog closes in from 90 m, so shadows end at 100 m. Splits follow the zoom (see
        // cascadeSplits): the nearest cascade covers the party, not the air above it.
        this.csm = new CSMShadowNode(this.sun, {
          cascades: 3,
          maxFar: 100,
          mode: 'custom',
          lightMargin: 80,
          customSplitsCallback: (_n: number, near: number, far: number, target: number[]) => this.cascadeSplits(near, far, target),
        });
        this.csmSetup = false;
        this.csm.fade = true;
        this.sun.shadow.shadowNode = this.csm;
      } catch (err) {
        console.warn('[engine] CSM unavailable', err);
        this.csm = null;
      }
    } else if (!p.csm && this.csm) {
      this.sun.shadow.shadowNode = null;
      this.csm.dispose();
      this.csm = null;
      this.fitBox.l = NaN; // refit the plain shadow box next frame
    }
    this.buildPipeline();
    while (this.pool.length < this.lightBudget) {
      const l = new THREE.PointLight(0xffb060, 0, 14, 1.6);
      this.pool.push(l);
      this.scene.add(l);
    }
    for (let i = 0; i < this.pool.length; i++) {
      const l = this.pool[i]!;
      l.visible = i < this.lightBudget;
      // The pool is filled nearest-first, so its first slots are the lights nearest the
      // party: those cast shadows. The flag stays fixed per slot (no shader rebuilds);
      // an idle slot just stops re-rendering its cube map (see assignLights).
      const shadow = i < this.profile.shadowLights;
      if (l.castShadow !== shadow) {
        l.castShadow = shadow;
        l.shadow.mapSize.set(512, 512);
        l.shadow.camera.near = 0.2;
        l.shadow.camera.far = 14;
        l.shadow.camera.layers.enable(SHADOW_PROXY_LAYER);
        l.shadow.bias = -0.002;
      }
    }
  }

  /** Whether the renderer uses clustered lighting. */
  get clustered(): boolean {
    return this.renderer.lighting instanceof ClusteredLighting;
  }

  /** Local lights lit at once: the tier's pool, or up to 64 with clustered shading. */
  get lightBudget(): number {
    return this.clustered ? CLUSTERED_LIGHTS[this.quality] : this.profile.pointLights;
  }

  private buildPipeline(): void {
    this.pipeline?.dispose();
    this.pipelineDof?.dispose();
    this.pipeline = null;
    this.pipelineDof = null;
    this.fogNodes = [];
    if (!this.profile.post) {
      // Low has no post chain, but the shroud is not optional: one cheap pass for it.
      try {
        const scenePass = pass(this.scene, this.camera);
        this.pipeline = new THREE.RenderPipeline(this.renderer);
        this.pipeline.outputNode = this.shroud(scenePass.getTextureNode('output') as unknown as THREE.Node, scenePass.getTextureNode('depth') as unknown as THREE.Node) as never;
      } catch (err) {
        console.warn('[engine] shroud pass unavailable', err);
        this.pipeline = null;
      }
      return;
    }
    try {
      this.pipeline = this.makePipeline(false);
      // Depth of field is a full-screen pass that is idle outside dialogue, so it lives in
      // a second pipeline instead of costing every frame (DESIGN.md §20).
      if (this.profile.ao) this.pipelineDof = this.makePipeline(true);
    } catch (err) {
      console.warn('[engine] post-processing disabled', err);
      this.pipeline = null;
      this.pipelineDof = null;
    }
  }

  private makePipeline(withDof: boolean): THREE.RenderPipeline {
    const scenePass = pass(this.scene, this.camera);
    let color = scenePass.getTextureNode('output') as unknown as THREE.Node;
    if (this.profile.ao) {
      scenePass.setMRT(mrt({ output, normal: normalView }));
      const aoPass = ao(scenePass.getTextureNode('depth'), scenePass.getTextureNode('normal'), this.camera);
      aoPass.resolutionScale = 0.5;
      aoPass.radius.value = 0.6;
      const tex = scenePass.getTextureNode('output');
      color = vec4(tex.rgb.mul(aoPass.getTextureNode().r), tex.a) as unknown as THREE.Node;
    }
    // The shroud before bloom: never-seen ground must not glow through it.
    color = this.shroud(color, scenePass.getTextureNode('depth') as unknown as THREE.Node);
    if (withDof) {
      // Dialogue close-ups soften what is not the speaker (DESIGN.md §10.1). High/ultra only.
      const blurred = dof(color as never, scenePass.getViewZNode(), this.focusDistance, 6, 1.2);
      color = mix(color as never, blurred as never, this.dofAmount) as unknown as THREE.Node;
    }
    const glow = bloom(color as never, 0.28, 0.35, 0.82);
    const lit = (color as unknown as ReturnType<typeof vec4>).add(glow);
    // Tone map + sRGB first so grading and FXAA work on display values.
    const display = renderOutput(lit);
    const one = float(1);
    const w = this.lutWeights;
    const look = (t: typeof this.lutDay) => (lut3D(display, t, LUT_SIZE, one) as unknown as ReturnType<typeof vec4>).rgb;
    const graded = look(this.lutDay).mul(w.x).add(look(this.lutGolden).mul(w.y)).add(look(this.lutNight).mul(w.z));
    const d = screenUV.sub(0.5).length();
    const vig = float(1).sub(d.mul(d).mul(this.vignette));
    const final = vec4(graded.mul(vig), float(1));
    const pipeline = new THREE.RenderPipeline(this.renderer);
    pipeline.outputColorTransform = false;
    pipeline.outputNode = fxaa(final);
    return pipeline;
  }

  /**
   * Grade by place and hour: underground cool and desaturated; dawn and dusk warm; night
   * moonlit blue with lifted shadows; full day neutral. Eased so changes never pop.
   */
  private grade(sun: THREE.Vector3 | null, dt: number): void {
    const w = this.lutTarget;
    if (!sun) w.set(1, 0, 0); // underground: the look's day LUT (crypt looks are the same at every hour)
    else {
      const e = sun.y;
      const day = THREE.MathUtils.smoothstep(e, -0.12, 0.25);
      const golden = Math.max(0, 1 - Math.abs(e - 0.04) / 0.18) * 0.8;
      w.set(day * (1 - golden), golden, (1 - day) * (1 - golden));
      w.divideScalar(w.x + w.y + w.z || 1);
    }
    const k = 1 - Math.exp(-dt * 2);
    (this.lutWeights.value as THREE.Vector3).lerp(w, k);
  }

  /** The region's look (DESIGN.md §10.1); LUTs are baked once per look. */
  setGrade(g: GradeDef | undefined): void {
    const s = lutsFor(g);
    if (s === this.luts) return;
    this.luts = s;
    this.lutDay.value = s.day;
    this.lutGolden.value = s.golden;
    this.lutNight.value = s.night;
  }

  /** Which look is active (tests). */
  get gradeId(): string {
    return this.luts.id;
  }

  /** Focus the dialogue lens at this distance (metres), or relax it (null). */
  setFocus(distance: number | null): void {
    const target = distance === null ? 0 : 1;
    this.dofAmount.value = (this.dofAmount.value as number) + (target - (this.dofAmount.value as number)) * 0.08;
    if (distance !== null) this.focusDistance.value = distance;
  }

  resize(): void {
    this.camera.aspect = innerWidth / innerHeight;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(innerWidth, innerHeight);
  }

  setShadowFocus(p: THREE.Vector3): void {
    this.shadowFocus.copy(p);
  }

  /** Light spots of the current region; the pool is assigned to the nearest ones. */
  setLightSpots(spots: LightSpot[]): void {
    this.spots = spots;
    this.lightTimer = 0;
  }

  private assignLights(dt: number): void {
    this.lightTimer -= dt;
    if (this.lightTimer > 0) return;
    this.lightTimer = 0.4;
    const night = 1 - this.daylight;
    const f = this.shadowFocus;
    const lit = this.spots
      .filter((s) => s.always || night > 0.15)
      .map((s) => ({ s, d: (s.x - f.x) ** 2 + (s.z - f.z) ** 2 }))
      .sort((a, b) => a.d - b.d);
    const n = this.lightBudget;
    for (let i = 0; i < this.pool.length; i++) {
      const l = this.pool[i]!;
      const spot = i < n ? lit[i]?.s : undefined;
      if (!spot) {
        l.intensity = 0;
        if (l.castShadow) l.shadow.autoUpdate = false;
        continue;
      }
      if (l.castShadow) {
        // Shadow cube maps are redrawn on demand (see updatePointShadows), not every frame.
        l.shadow.autoUpdate = false;
        if (l.position.x !== spot.x || l.position.y !== spot.y || l.position.z !== spot.z) l.shadow.needsUpdate = true;
      }
      l.color.setHex(spot.color);
      l.position.set(spot.x, spot.y, spot.z);
      l.userData.base = spot.always ? 22 : 28 * Math.min(1, night * 1.6);
      l.userData.seed = spot.x * 13.1 + spot.z * 7.7;
    }
  }

  /**
   * Something that moves (a character, a swinging door) near (x, z) within r metres; set by
   * the game. Point-light shadows only need redrawing when it returns true.
   */
  movingNear: ((x: number, z: number, r: number) => boolean) | null = null;
  private shadowFrame = 0;

  /**
   * Point-light shadows cost six scene passes each (DESIGN.md §20). Lanterns stand still
   * and so does most of what they light, so a cube map is redrawn only when its lantern
   * moved to another spot, or when something moves within its reach, then at most every
   * third frame (20 Hz), staggered between lights.
   */
  private updatePointShadows(): void {
    this.shadowFrame++;
    let slot = 0;
    for (const l of this.pool) {
      if (!l.castShadow || l.intensity <= 0 && !l.userData.base) continue;
      const mine = (this.shadowFrame + slot++) % 3 === 0;
      if (mine && (this.movingNear?.(l.position.x, l.position.z, l.shadow.camera.far) ?? true)) l.shadow.needsUpdate = true;
    }
  }

  /** Smoothed current weather (outdoor regions). */
  readonly weather: Weather = { ...CLEAR };
  /** 0..1 lightning flash, decays quickly. */
  private flash = 0;
  /** Called when lightning strikes (game plays thunder). */
  onLightning: (() => void) | null = null;

  /** Ease the rendered weather toward the simulation's weather. */
  setWeather(target: Weather, dt: number): void {
    const k = 1 - Math.exp(-dt * 0.8);
    const w = this.weather;
    w.kind = target.kind;
    w.cloud += (target.cloud - w.cloud) * k;
    w.rain += (target.rain - w.rain) * k;
    w.snow += (target.snow - w.snow) * k;
    w.fog += (target.fog - w.fog) * k;
    w.wind += (target.wind - w.wind) * k;
    // Storms: random lightning (cosmetic only, so client-side randomness is fine).
    if (target.kind === 'storm' && !this.indoor && Math.random() < dt * 0.12) {
      this.flash = 1;
      this.onLightning?.();
    }
    this.flash = Math.max(0, this.flash - dt * 4);
  }

  /**
   * Drive sun, sky and fog. `sun` is the unit vector towards the sun in the
   * shard's local frame (world/cosmos.ts); null indoors (dungeons: dim, cold ambient).
   */
  setSky(sun: THREE.Vector3 | null, dt: number): void {
    this.dome.mesh.visible = !!sun;
    this.grade(sun, dt);
    if (!sun) {
      this.daylight = 0;
      this.sun.intensity = 0.05;
      this.sun.position.copy(this.shadowFocus).add(new THREE.Vector3(30, 80, 20));
      this.sun.target.position.copy(this.shadowFocus);
      (this.scene.background as THREE.Color).setHex(0x05060a);
      this.fog.color.setHex(0x05060a);
      this.fog.near = 25;
      this.fog.far = 70;
      this.hemi.intensity = 0.32;
      this.hemi.color.setHex(0x6a78a0);
      this.hemi.groundColor.setHex(0x1a1410);
      this.renderer.toneMappingExposure = 1.25;
    } else {
      this.fog.near = 90;
      this.fog.far = 260;
      this.hemi.groundColor.setHex(0x4a3b2a);
      const elevation = sun.y;
      const day = THREE.MathUtils.smoothstep(elevation, -0.12, 0.25);
      const dusk = Math.max(0, 1 - Math.abs(elevation) / 0.3) * (elevation > -0.2 ? 1 : 0);
      this.daylight = day;
      const isSun = elevation > -0.08;
      // Shadows from a sun just above the rim would stretch forever: keep it 9° up at least.
      const dir = isSun ? sun.clone().setY(Math.max(sun.y, 0.16)).normalize() : new THREE.Vector3(0.35, 1, 0.25).normalize();
      this.sun.position.copy(this.shadowFocus).addScaledVector(dir, 120);
      this.sun.target.position.copy(this.shadowFocus);
      if (isSun) {
        this.sun.color.copy(SUN_DAY).lerp(SUN_DUSK, dusk * 0.8);
        this.sun.intensity = 0.4 + 2.8 * day;
      } else {
        this.sun.color.copy(SHARDLIGHT);
        this.sun.intensity = 0.35;
      }
      const sky = this.sky.horizon.copy(SKY_NIGHT).lerp(SKY_DAY, day).lerp(SKY_DUSK, dusk * 0.45);
      this.sky.zenith.copy(ZENITH_NIGHT).lerp(ZENITH_DAY, day);
      this.sky.abyss.copy(ABYSS_NIGHT).lerp(ABYSS_DAY, day);
      (this.scene.background as THREE.Color).copy(sky);
      this.hemi.intensity = 0.25 + 1.0 * day;
      this.hemi.color.copy(SKY_NIGHT).lerp(new THREE.Color(0xbfd8ff), 0.35 + 0.65 * day);
      this.renderer.toneMappingExposure = 0.85 + 0.25 * day + (1 - day) * 0.6;
      // Weather: clouds dim the sun and grey the sky; fog and rain pull the fog in.
      const w = this.weather;
      if (isSun) this.sun.intensity *= 1 - 0.85 * w.cloud;
      this.renderer.toneMappingExposure *= 1 - 0.18 * w.cloud;
      const grey = OVERCAST.clone().multiplyScalar(0.25 + 0.75 * day);
      sky.lerp(grey, w.cloud * 0.7);
      this.sky.zenith.lerp(grey, w.cloud * 0.7);
      this.sky.abyss.lerp(grey, w.cloud * 0.5);
      this.fog.color.copy(sky).lerp(FOG_GREY.clone().multiplyScalar(0.2 + 0.8 * day), w.fog * 0.8);
      this.fog.near = 90 - 75 * w.fog - 35 * w.rain;
      this.fog.far = 260 - 190 * w.fog - 90 * w.rain;
      this.hemi.intensity *= 1 - 0.3 * w.cloud;
      // Inside a probed building the baked irradiance stands in for most of the sky light.
      this.hemi.intensity *= 1 - 0.6 * this.interior;
      this.hemi.color.lerp(OVERCAST, w.cloud * 0.6);
      if (this.flash > 0) {
        this.hemi.intensity += 3.5 * this.flash;
        sky.lerp(new THREE.Color(0xdde6ff), this.flash * 0.6);
        this.sky.zenith.lerp(new THREE.Color(0xdde6ff), this.flash * 0.6);
      }
      // In fog the sky closes in to the fog colour.
      if (w.fog > 0) for (const c of [this.sky.zenith, this.sky.horizon, this.sky.abyss]) c.lerp(this.fog.color, w.fog * 0.85);
      this.dome.set(this.sky, sun, 1 - day, w.cloud);
      this.dome.update(this.camera);
    }
    this.sun.target.updateMatrixWorld();
    this.assignLights(dt);
    this.updatePointShadows();
    // Flicker.
    const t = performance.now() / 1000;
    for (const l of this.pool) {
      const base = (l.userData.base as number | undefined) ?? 0;
      const seed = (l.userData.seed as number | undefined) ?? 0;
      l.intensity = base * (0.88 + 0.08 * Math.sin(t * 9 + seed) + 0.04 * Math.sin(t * 23 + seed * 2));
    }
  }

  private readonly fitTmp = { m: new THREE.Matrix4(), v: new THREE.Vector3(), o: new THREE.Vector3(), up: new THREE.Vector3(0, 1, 0) };
  private readonly fitBox = { l: -45, r: 45, b: -45, t: 45 };

  /**
   * Fit the sun's shadow box to what the camera sees (DESIGN.md §20): the frustum's
   * footprint on the ground around the party, in the light's view, plus a margin for
   * tall casters just off screen. A fixed 90 m box made the shadow pass draw far more
   * than the tactical view shows, and wasted shadow-map texels. Bounds snap to 4 m so
   * small camera moves do not make the shadows shimmer. Cascades (ultra) fit themselves.
   */
  /** Camera-to-focus distance the cascades were last split for. */
  private csmDistance = 0;
  private csmSetup = false;

  /** Cascade breaks (fractions of `far`): party area, middle ground, the rest. */
  private cascadeSplits(near: number, far: number, target: number[]): void {
    const d = this.camera.position.distanceTo(this.shadowFocus);
    this.csmDistance = d;
    const b1 = Math.min(0.9, (d + 30) / far);
    const b0 = Math.min(b1 - 0.05, Math.max((near + 1) / far, (d + 10) / far));
    target.push(b0, b1, 1);
  }

  /**
   * Ultra's cascades: far ones draw only FAR_CASTER_LAYER (terrain, buildings, trees),
   * and the splits are redone when the zoom changes.
   */
  private updateCascades(): void {
    const csm = this.csm as unknown as { lights: { shadow: THREE.LightShadow }[]; updateFrustums(): void } | null;
    if (!csm || csm.lights.length === 0) return;
    if (!this.csmSetup) {
      this.csmSetup = true;
      csm.lights.forEach((l, i) => {
        if (i > 0) l.shadow.camera.layers.set(FAR_CASTER_LAYER);
      });
    }
    if (Math.abs(this.camera.position.distanceTo(this.shadowFocus) - this.csmDistance) > 2) csm.updateFrustums();
    // The far cascades hold only static scenery, so they are redrawn every frame only
    // while the camera moves; standing still, every sixth frame keeps up with the sun.
    const moved = !this.csmCamMatrix.equals(this.camera.matrixWorld);
    this.csmCamMatrix.copy(this.camera.matrixWorld);
    csm.lights.forEach((l, i) => {
      if (i === 0) return;
      l.shadow.autoUpdate = false;
      if (moved || (this.shadowFrame + i * 3) % 6 === 0) l.shadow.needsUpdate = true;
    });
  }
  private readonly csmCamMatrix = new THREE.Matrix4();

  private fitSunShadow(): void {
    this.updateCascades();
    if (this.csm || !this.sun.castShadow) return;
    const { m, v, o, up } = this.fitTmp;
    const cam = this.camera;
    const groundY = this.shadowFocus.y;
    // Light view matrix, as DirectionalLightShadow builds it.
    m.lookAt(this.sun.position, this.sun.target.position, up).setPosition(this.sun.position).invert();
    let l = Infinity, r = -Infinity, b = Infinity, t = -Infinity;
    const add = (p: THREE.Vector3): void => {
      o.copy(p).applyMatrix4(m);
      l = Math.min(l, o.x); r = Math.max(r, o.x); b = Math.min(b, o.y); t = Math.max(t, o.y);
    };
    const eye = cam.position;
    for (const [nx, ny] of [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const) {
      v.set(nx, ny, 0.5).unproject(cam).sub(eye).normalize();
      // Rays that miss the ground (above the horizon) stop at 70 m.
      const d = v.y < -1e-3 ? Math.min(70, (groundY - eye.y) / v.y) : 70;
      v.multiplyScalar(d).add(eye);
      add(v);
      // Casters up to 8 m tall stand on that ground: their tops matter too.
      v.y = groundY + 8;
      add(v);
    }
    const margin = 6, cap = 45, snap = 4;
    const q = (x: number, dir: 1 | -1): number => (dir > 0 ? Math.ceil : Math.floor)(x / snap) * snap;
    const f = this.fitBox;
    const nl = Math.max(-cap, q(l - margin, -1)), nr = Math.min(cap, q(r + margin, 1));
    const nb = Math.max(-cap, q(b - margin, -1)), nt = Math.min(cap, q(t + margin, 1));
    if (nl === f.l && nr === f.r && nb === f.b && nt === f.t) return;
    Object.assign(f, { l: nl, r: nr, b: nb, t: nt });
    const s = this.sun.shadow.camera;
    s.left = nl; s.right = nr; s.bottom = nb; s.top = nt;
    s.updateProjectionMatrix();
  }

  render(): void {
    this.fitSunShadow();
    const dof = this.pipelineDof && (this.dofAmount.value as number) > 0.002 ? this.pipelineDof : null;
    if (dof ?? this.pipeline) (dof ?? this.pipeline)!.render();
    else this.renderer.render(this.scene, this.camera);
  }
}
