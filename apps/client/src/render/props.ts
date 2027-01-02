import * as THREE from 'three/webgpu';
import { float, hash, screenCoordinate, step, uniform } from 'three/tsl';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Building, PropInstance, StaticWorld, WorldLevel } from '@world/shared';
import { getModel, gltfLoader, modelParts, type ModelPart } from './assets';
import { impostorFor, impostorMesh } from './impostor';
import { SHADOW_PROXY_LAYER } from './layers';
import { MERGED_FADED_MAT, mergeStatic } from './merge';

/** Trees beyond this multiple of the LOD distance become impostors. */
const IMPOSTOR_FACTOR = 1.8;
/** Distance at which a model switches to its hand-made LOD1. */
const MODEL_LOD_M = 60;

/** Authored tree heights (m): GLBs are normalized to these so scale stays meaningful. */
const TREE_HEIGHT = { oak: 5.4, pine: 6.6 };

const tint = (g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry => {
  const c = new THREE.Color(hex);
  const n = g.getAttribute('position').count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) arr.set([c.r, c.g, c.b], i * 3);
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g.index ? g.toNonIndexed() : g;
};

const at = (g: THREE.BufferGeometry, x: number, y: number, z: number, s = 1): THREE.BufferGeometry => g.scale(s, s, s).translate(x, y, z);

/** Two levels of detail per tree type, each merged into one vertex-coloured geometry. */
function treeGeometries(): Record<'oak' | 'pine', [THREE.BufferGeometry, THREE.BufferGeometry]> {
  const oakHi = mergeGeometries([
    tint(at(new THREE.CylinderGeometry(0.18, 0.28, 2.4, 7), 0, 1.2, 0), 0x5a3d22),
    tint(at(new THREE.IcosahedronGeometry(1.5, 1), 0, 3.1, 0), 0x3f6e2a),
    tint(at(new THREE.IcosahedronGeometry(1.1, 1), 0.8, 2.7, 0.3), 0x4a7a2e),
    tint(at(new THREE.IcosahedronGeometry(1.0, 1), -0.6, 2.8, -0.5), 0x36622a),
  ])!;
  const oakLo = mergeGeometries([
    tint(at(new THREE.CylinderGeometry(0.2, 0.28, 2.4, 4), 0, 1.2, 0), 0x5a3d22),
    tint(at(new THREE.IcosahedronGeometry(1.7, 0), 0, 3.0, 0), 0x3f6e2a),
  ])!;
  const pineHi = mergeGeometries([
    tint(at(new THREE.CylinderGeometry(0.14, 0.22, 1.6, 6), 0, 0.8, 0), 0x4d3420),
    tint(at(new THREE.ConeGeometry(1.4, 2.2, 8), 0, 2.0, 0), 0x2c5434),
    tint(at(new THREE.ConeGeometry(1.1, 1.9, 8), 0, 3.1, 0), 0x31603a),
    tint(at(new THREE.ConeGeometry(0.75, 1.5, 8), 0, 4.1, 0), 0x376a3f),
  ])!;
  const pineLo = mergeGeometries([
    tint(at(new THREE.CylinderGeometry(0.16, 0.22, 1.6, 4), 0, 0.8, 0), 0x4d3420),
    tint(at(new THREE.ConeGeometry(1.4, 4.2, 5), 0, 2.9, 0), 0x2f5a37),
  ])!;
  return { oak: [oakHi, oakLo], pine: [pineHi, pineLo] };
}

/**
 * A tree's shadow caster: the procedural tree of that kind stretched to the real tree's
 * bounds (~250 triangles for an oak instead of ~1,450 for the authored LOD1). At the
 * tactical camera shadows are soft blobs, so the shape difference does not show, and the
 * shadow passes stop redrawing detailed trees (DESIGN.md §20).
 */
function shadowProxyGeometry(proc: THREE.BufferGeometry, parts: ModelPart[]): THREE.BufferGeometry {
  const target = new THREE.Box3();
  for (const p of parts) {
    p.geometry.computeBoundingBox();
    target.union(p.geometry.boundingBox!);
  }
  const g = proc.clone();
  g.deleteAttribute('color');
  g.computeBoundingBox();
  const src = g.boundingBox!;
  const ss = src.getSize(new THREE.Vector3());
  const ts = target.getSize(new THREE.Vector3());
  g.translate(-(src.min.x + src.max.x) / 2, -src.min.y, -(src.min.z + src.max.z) / 2);
  g.scale(ts.x / (ss.x || 1), ts.y / (ss.y || 1), ts.z / (ss.z || 1));
  g.translate((target.min.x + target.max.x) / 2, target.min.y, (target.min.z + target.max.z) / 2);
  g.computeBoundingSphere();
  return g;
}

interface TreeChunk {
  cx: number;
  cz: number;
  /** Shadow-only stand-ins, cast for the near and middle tiers. */
  shadow?: THREE.InstancedMesh[];
  hi: THREE.InstancedMesh[];
  lo: THREE.InstancedMesh[];
  /** Octahedral impostors (one quad per tree); empty without a renderer to bake them. */
  far: THREE.Mesh[];
}

export interface BuildingVisual {
  b: Building;
  roof: THREE.Group;
  fade: ReturnType<typeof uniform>;
  target: number;
  /** The merged walls, and their own material to restore after an occlusion fade. */
  walls: THREE.Mesh | null;
  wallMat: THREE.Material | null;
  /** World box (walls and roof) for the camera-to-party occlusion test. */
  box: THREE.Box3;
}

/** Fade target for a roof or walls standing between the camera and the party (§10.6). */
const OCCLUDER_FADE = 0.35;
const segHit = new THREE.Ray();
const segPt = new THREE.Vector3();


/**
 * Static scenery of a region: trees (instanced, chunked, two LODs), rocks, hollow
 * buildings with dither-faded roofs, dungeon walls, lantern posts and torches.
 */
/** 0..1 hash of two numbers (stable, for broken-wall heights). */
function hash01(a: number, b: number): number {
  const h = Math.imul(Math.floor(a * 97) ^ Math.imul(Math.floor(b * 89), 0x27d4eb2d), 0x9e3779b1) >>> 0;
  return ((h ^ (h >>> 15)) >>> 0) / 4294967296;
}

export class Props {
  readonly group = new THREE.Group();
  readonly buildings: BuildingVisual[] = [];
  /** Upper nav levels' geometry by level id (hidden while the party is below them inside). */
  private readonly levelGroups = new Map<number, THREE.Group>();
  /** Roof / upper-floor models with the interior volumes under them (DESIGN.md §13.1). */
  private readonly layered: { obj: THREE.Object3D; over: NonNullable<StaticWorld['interiors']> }[] = [];
  private readonly treeChunks: TreeChunk[] = [];
  private readonly authoredTrees: Record<string, boolean> = {};
  private readonly lanternMats: THREE.MeshStandardMaterial[] = [];

  constructor(
    readonly world: StaticWorld,
    private readonly renderer?: THREE.WebGPURenderer,
  ) {
    this.group.name = 'props';
    const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85, flatShading: true });
    this.buildTrees(world.props, this.treeParts(mat));
    this.buildRocks(world.props.filter((p) => p.kind === 'rock'));
    this.buildDungeon(world.props);
    for (const b of world.buildings) this.buildBuilding(b);
    for (const l of world.levels) this.buildLevel(l);
    this.buildLights();
    if (world.models.length) void this.loadModels();
  }

  /** Hi/lo parts per tree kind: authored GLB (+ its LOD1) when present, else procedural. */
  private treeParts(mat: THREE.Material): Record<'oak' | 'pine', [ModelPart[], ModelPart[]]> {
    const geos = treeGeometries();
    const out = {} as Record<'oak' | 'pine', [ModelPart[], ModelPart[]]>;
    for (const kind of ['oak', 'pine'] as const) {
      const hi = modelParts(kind, TREE_HEIGHT[kind]);
      const lo = modelParts(`${kind}.lod1`, TREE_HEIGHT[kind]) ?? hi;
      out[kind] = hi && lo ? [hi, lo] : [[{ geometry: geos[kind][0], material: mat }], [{ geometry: geos[kind][1], material: mat }]];
      this.authoredTrees[kind] = !!(hi && lo);
    }
    return out;
  }

  private buildTrees(props: PropInstance[], parts: Record<'oak' | 'pine', [ModelPart[], ModelPart[]]>): void {
    // 64 m chunks (DESIGN.md §10.4): each chunk is one InstancedMesh per part, culled and
    // LOD-switched as a whole.
    const C = 64;
    const byChunk = new Map<string, PropInstance[]>();
    for (const p of props) {
      if (p.kind !== 'oak' && p.kind !== 'pine') continue;
      const key = `${Math.floor(p.x / C)},${Math.floor(p.z / C)}`;
      (byChunk.get(key) ?? byChunk.set(key, []).get(key)!).push(p);
    }
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const s = new THREE.Vector3();
    const v = new THREE.Vector3();
    for (const [key, list] of byChunk) {
      const [cx, cz] = key.split(',').map(Number) as [number, number];
      const chunk: TreeChunk = { cx: cx * C + C / 2, cz: cz * C + C / 2, hi: [], lo: [], far: [] };
      for (const kind of ['oak', 'pine'] as const) {
        const items = list.filter((p) => p.kind === kind);
        if (!items.length) continue;
        const [hiParts, loParts] = parts[kind];
        const hi = hiParts.map((pt) => new THREE.InstancedMesh(pt.geometry, pt.material, items.length));
        const lo = loParts.map((pt) => new THREE.InstancedMesh(pt.geometry, pt.material, items.length));
        items.forEach((p, i) => {
          q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), p.yaw);
          s.setScalar(p.scale);
          v.set(p.x, this.world.terrain.heightAt(p.x, p.z) - 0.1, p.z);
          m.compose(v, q, s);
          for (const im of [...hi, ...lo]) im.setMatrixAt(i, m);
          this.treeRefs.set(p, { meshes: [...hi, ...lo], index: i, far: null });
        });
        for (const im of [...hi, ...lo]) {
          im.castShadow = true;
          im.receiveShadow = true;
          im.computeBoundingSphere();
          this.group.add(im);
        }
        // Both detailed tiers cast through one cheap stand-in (see shadowProxyGeometry);
        // it shares the instance matrices, so felling a tree removes its shadow too.
        const proxy = new THREE.InstancedMesh(this.shadowGeo(kind, hiParts), this.shadowMat, items.length);
        proxy.instanceMatrix = hi[0]!.instanceMatrix;
        proxy.layers.set(SHADOW_PROXY_LAYER);
        proxy.castShadow = true;
        proxy.receiveShadow = false;
        proxy.computeBoundingSphere();
        this.group.add(proxy);
        for (const im of [...hi, ...lo]) im.castShadow = false;
        for (const im of lo) im.visible = false;
        chunk.hi.push(...hi);
        chunk.lo.push(...lo);
        (chunk.shadow ??= []).push(proxy);
        if (this.renderer) {
          const imp = impostorFor(`${kind}:${this.authoredTrees[kind] ? 'glb' : 'proc'}`, hiParts, this.renderer);
          const far = impostorMesh(imp, items.map((p) => ({ x: p.x, y: this.world.terrain.heightAt(p.x, p.z) - 0.1, z: p.z, yaw: p.yaw, scale: p.scale })));
          far.visible = false;
          this.group.add(far);
          chunk.far.push(far);
          items.forEach((p, i) => {
            const ref = this.treeRefs.get(p);
            if (ref) ref.far = { mesh: far, index: i };
          });
        }
      }
      this.treeChunks.push(chunk);
    }
    for (const p of props) if (p.felled) this.showFelled(p);
  }

  private readonly shadowMat = new THREE.MeshBasicMaterial({ colorWrite: false });
  private readonly shadowGeos = new Map<string, THREE.BufferGeometry>();
  private shadowGeo(kind: 'oak' | 'pine', parts: ModelPart[]): THREE.BufferGeometry {
    let g = this.shadowGeos.get(kind);
    if (!g) {
      g = shadowProxyGeometry(treeGeometries()[kind][0], parts);
      this.shadowGeos.set(kind, g);
    }
    return g;
  }

  /** Trees by prop, to fell them later: their instances in every LOD mesh. */
  private readonly treeRefs = new Map<PropInstance, { meshes: THREE.InstancedMesh[]; index: number; far: { mesh: THREE.Mesh; index: number } | null }>();
  private stumpGeo: THREE.BufferGeometry | null = null;

  /** A tree was felled (DESIGN.md §8.1): hide its instances and leave a stump. */
  fell(index: number): void {
    const p = this.world.props[index];
    if (p) this.showFelled(p);
  }

  private showFelled(p: PropInstance): void {
    const ref = this.treeRefs.get(p);
    if (!ref) return;
    this.treeRefs.delete(p);
    const zero = new THREE.Matrix4().makeScale(0, 0, 0);
    for (const im of ref.meshes) {
      im.setMatrixAt(ref.index, zero);
      im.instanceMatrix.needsUpdate = true;
    }
    if (ref.far) {
      const a = ref.far.mesh.geometry.getAttribute('iScale') as THREE.InstancedBufferAttribute;
      a.setX(ref.far.index, 0);
      a.needsUpdate = true;
    }
    this.stumpGeo ??= new THREE.CylinderGeometry(0.26, 0.34, 0.45, 9);
    const stump = new THREE.Mesh(this.stumpGeo, new THREE.MeshStandardMaterial({ color: 0x6a4a2c, roughness: 0.95 }));
    stump.position.set(p.x, this.world.terrain.heightAt(p.x, p.z) + 0.2, p.z);
    stump.scale.setScalar(p.scale);
    stump.castShadow = true;
    stump.receiveShadow = true;
    this.group.add(stump);
    stump.updateMatrixWorld(true);
  }

  private buildRocks(rocks: PropInstance[]): void {
    if (!rocks.length) return;
    const m = new THREE.Matrix4();
    const authored = modelParts('rock');
    if (authored) {
      // Authored boulder: flat base, so only yaw varies; sunk slightly into the slope.
      for (const pt of authored) {
        const im = new THREE.InstancedMesh(pt.geometry, pt.material, rocks.length);
        rocks.forEach((p, i) => {
          m.compose(
            new THREE.Vector3(p.x, this.world.terrain.heightAt(p.x, p.z) - 0.12 * p.scale, p.z),
            new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), p.yaw),
            new THREE.Vector3(p.scale, p.scale * 0.85, p.scale),
          );
          im.setMatrixAt(i, m);
        });
        im.castShadow = true;
        im.receiveShadow = true;
        im.computeBoundingSphere();
        this.group.add(im);
      }
      return;
    }
    const geo = new THREE.DodecahedronGeometry(0.8, 0);
    const mat = new THREE.MeshStandardMaterial({ color: 0x8a847c, roughness: 0.95, flatShading: true });
    const im = new THREE.InstancedMesh(geo, mat, rocks.length);
    rocks.forEach((p, i) => {
      m.compose(
        new THREE.Vector3(p.x, this.world.terrain.heightAt(p.x, p.z) + 0.2 * p.scale, p.z),
        new THREE.Quaternion().setFromEuler(new THREE.Euler(p.yaw * 0.3, p.yaw, p.yaw * 0.7)),
        new THREE.Vector3(p.scale, p.scale * 0.7, p.scale * 0.9),
      );
      im.setMatrixAt(i, m);
    });
    im.castShadow = true;
    im.receiveShadow = true;
    this.group.add(im);
  }

  private buildDungeon(props: PropInstance[]): void {
    const walls = props.filter((p) => p.kind === 'wall');
    const pillars = props.filter((p) => p.kind === 'pillar');
    const rubble = props.filter((p) => p.kind === 'rubble');
    const m = new THREE.Matrix4();
    if (walls.length) {
      const cell = walls[0]!.scale;
      const im = new THREE.InstancedMesh(new THREE.BoxGeometry(cell, 3.2, cell), new THREE.MeshStandardMaterial({ color: 0x55504a, roughness: 0.92 }), walls.length);
      walls.forEach((p, i) => {
        const jitter = ((p.x * 7 + p.z * 13) % 5) * 0.04;
        im.setMatrixAt(i, m.makeTranslation(p.x, 1.6 + jitter, p.z));
      });
      im.castShadow = true;
      im.receiveShadow = true;
      this.group.add(im);
    }
    if (pillars.length) {
      const im = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.45, 0.55, 3.2, 10), new THREE.MeshStandardMaterial({ color: 0x6a645c, roughness: 0.85 }), pillars.length);
      pillars.forEach((p, i) => im.setMatrixAt(i, m.makeTranslation(p.x, 1.6, p.z)));
      im.castShadow = true;
      this.group.add(im);
    }
    if (rubble.length) {
      const im = new THREE.InstancedMesh(new THREE.DodecahedronGeometry(0.5, 0), new THREE.MeshStandardMaterial({ color: 0x6a645c, flatShading: true }), rubble.length * 3);
      rubble.forEach((p, i) => {
        for (let k = 0; k < 3; k++) {
          const a = p.yaw + k * 2.1;
          m.compose(new THREE.Vector3(p.x + Math.cos(a) * 0.4, 0.2, p.z + Math.sin(a) * 0.4), new THREE.Quaternion().setFromEuler(new THREE.Euler(a, a * 2, 0)), new THREE.Vector3(1 - k * 0.25, 0.6, 1 - k * 0.2));
          im.setMatrixAt(i * 3 + k, m);
        }
      });
      im.castShadow = true;
      this.group.add(im);
    }
  }

  /**
   * An upper level (DESIGN.md §8.6): plank floor runs, inner walls and railings. Cells
   * on its building's outline are left to the building's own walls.
   */
  private buildLevel(l: WorldLevel): void {
    const b = this.world.buildings.find((x) => x.id === l.building);
    const g = new THREE.Group();
    g.name = `level:${l.id}`;
    const floorMat = new THREE.MeshStandardMaterial({ color: 0x7a5a3a, roughness: 0.9 });
    const wallMat = new THREE.MeshStandardMaterial({ color: b?.wall ?? 0xcfbf9f, roughness: 0.9 });
    const railMat = new THREE.MeshStandardMaterial({ color: 0x5a3b22, roughness: 0.8 });
    const outline = (x: number, z: number): boolean => !!b && (x <= b.x - b.hx || x + 1 >= b.x + b.hx || z <= b.z - b.hz || z + 1 >= b.z + b.hz);
    const rows = new Map<number, number[]>();
    for (const c of l.cells) {
      if (c.ch === '.') rows.set(c.z, [...(rows.get(c.z) ?? []), c.x]);
      else if (c.ch === '#' && !outline(c.x, c.z)) {
        const m = new THREE.Mesh(new THREE.BoxGeometry(1, 2.6, 1), wallMat);
        m.position.set(c.x + 0.5, l.y + 1.3, c.z + 0.5);
        g.add(m);
      } else if (c.ch === '=') {
        const rail = new THREE.Mesh(new THREE.BoxGeometry(1, 0.08, 0.08), railMat);
        rail.position.set(c.x + 0.5, l.y + 0.95, c.z + 0.5);
        const post = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.95, 0.08), railMat);
        post.position.set(c.x + 0.5, l.y + 0.47, c.z + 0.5);
        g.add(rail, post);
      }
    }
    // Floor: one slab per run of cells in a row, also under the railings' row edge.
    for (const [z, xs] of rows) {
      xs.sort((p, q) => p - q);
      let start = xs[0]!;
      for (let i = 1; i <= xs.length; i++) {
        if (i < xs.length && xs[i] === xs[i - 1]! + 1) continue;
        const end = xs[i - 1]! + 1;
        const m = new THREE.Mesh(new THREE.BoxGeometry(end - start, 0.2, 1), floorMat);
        m.position.set((start + end) / 2, l.y - 0.1, z + 0.5);
        g.add(m);
        if (i < xs.length) start = xs[i]!;
      }
    }
    g.traverse((o) => {
      o.castShadow = true;
      o.receiveShadow = true;
    });
    // Floors, rails and posts are static: one draw per pass instead of one per piece.
    mergeStatic(g);
    this.group.add(g);
    this.levelGroups.set(l.id, g);
  }

  /** The region's building kit (ROADMAP 8): a carved corner post and a door lintel, if loaded. */
  private kit(): { post: THREE.Object3D; lintel: THREE.Object3D } | null {
    const def = this.world.def;
    const culture = def.culture ?? (def.climate === 'cold' ? 'ice' : 'timber');
    const scene = getModel(`kit_${culture}`)?.scene;
    const post = scene?.getObjectByName('post');
    const lintel = scene?.getObjectByName('lintel');
    return post && lintel ? { post, lintel } : null;
  }

  /** A kit piece, placed and scaled; its position is its base centre. */
  private kitPiece(src: THREE.Object3D, x: number, y: number, z: number, sx: number, sy: number, rotY = 0): THREE.Object3D {
    const o = src.clone();
    o.position.set(x, y, z);
    o.rotation.set(0, rotY, 0);
    o.scale.set(sx, sy, 1);
    o.traverse((m) => {
      if ((m as THREE.Mesh).isMesh) m.castShadow = m.receiveShadow = true;
    });
    return o;
  }

  private buildBuilding(b: Building): void {
    const kit = this.kit();
    const g = new THREE.Group();
    g.name = `building:${b.id}`;
    const ground = this.world.terrain.heightAt(b.x, b.z);
    const wallMat = new THREE.MeshStandardMaterial({ color: b.wall, roughness: 0.9 });
    const glassMat = this.windowGlass;
    const trimMat = new THREE.MeshStandardMaterial({ color: 0x5a3b22, roughness: 0.8 });
    const floorMat = new THREE.MeshStandardMaterial({ color: 0x7a5a3a, roughness: 0.9 });
    const T = 0.3;
    const H = b.height;
    const x0 = b.x - b.hx;
    const x1 = b.x + b.hx;
    const z0 = b.z - b.hz;
    const z1 = b.z + b.hz;
 const doorW = 1.25;
    // ---- windows and dressing (wall pieces around openings, frames, shutters, boxes)
    const glassGeos: THREE.BufferGeometry[] = [];
    const seed = hash01(b.x * 3.7, b.z * 1.9);
    const SHUTTERS = [0x3f6a4a, 0x3a5478, 0x7a3a2a, 0x6a5a3a];
    const shutterMat = new THREE.MeshStandardMaterial({ color: SHUTTERS[Math.floor(seed * SHUTTERS.length)]!, roughness: 0.85 });
    const stoneMat = new THREE.MeshStandardMaterial({ color: 0x77706a, roughness: 0.95 });
    const boxMat = new THREE.MeshStandardMaterial({ color: 0x5a3b22, roughness: 0.9 });
    const FLOWERS = [0xd04a6a, 0xe8c040, 0xf0f0f0, 0x9a5ad0];
    /** Outward normal of the wall from (ax, az) to (bx, bz). */
    const outward = (ax: number, az: number, bx: number, bz: number): [number, number] => {
      const mx = (ax + bx) / 2 - b.x;
      const mz = (az + bz) / 2 - b.z;
      return az === bz ? [0, Math.sign(mz) || 1] : [Math.sign(mx) || 1, 0];
    };
    /** A box on the wall line: along [u0, u1] metres from (ax, az), heights [y0, y1], pushed `out` outward. */
    const piece = (ax: number, az: number, bx: number, bz: number, u0: number, u1: number, y0: number, y1: number, depth: number, out: number, mat: THREE.Material, into?: THREE.BufferGeometry[]): void => {
      const len = Math.hypot(bx - ax, bz - az);
      const dx = (bx - ax) / len;
      const dz = (bz - az) / len;
      const [nx, nz] = outward(ax, az, bx, bz);
      const u = (u0 + u1) / 2;
      const geo = new THREE.BoxGeometry(u1 - u0, y1 - y0, depth);
      const m = new THREE.Mesh(geo, mat);
      m.position.set(ax + dx * u + nx * out, ground + (y0 + y1) / 2 - 0.2, az + dz * u + nz * out);
      m.rotation.y = -Math.atan2(dz, dx);
      if (into) {
        m.updateMatrix();
        into.push(geo.clone().applyMatrix4(m.matrix));
        return;
      }
      m.castShadow = true;
      m.receiveShadow = true;
      g.add(m);
    };
    /** Window rows: ground floor, and an upper floor on tall houses. */
    const rows: [number, number][] = [[1.1, 2.05]];
    if (H > 5) rows.push([H * 0.6, H * 0.6 + 0.9]);
    const WIN = 0.85;
    const wallWithWindows = (ax: number, az: number, bx: number, bz: number, len: number): void => {
      // Window centres along the wall, evenly spaced, clear of corners and the door.
      const n = Math.floor((len - 0.8) / 2.4);
      const doorAt = b.door ? (az === bz ? b.doorCell.x : b.doorCell.z) : NaN;
      const start = az === bz ? Math.min(ax, bx) : Math.min(az, bz);
      const flip = az === bz ? ax > bx : az > bz;
      const centres: number[] = [];
      for (let k = 0; k < n; k++) {
        const u = (len * (k + 1)) / (n + 1);
        const world = flip ? start + len - u : start + u;
        if (Math.abs(world - doorAt) < doorW / 2 + 0.7) continue;
        if (u < 0.8 || u > len - 0.8) continue;
        centres.push(u);
      }
      // A window standing open (a `high_window` usable, DESIGN.md §1) takes the nearest
      // upper window's place exactly; the usable draws its open shutters.
      const openAt = new Set<number>();
      for (const p of this.world.def.placements) {
        if (p.def !== 'high_window' || !centres.length) continue;
        const off = az === bz ? Math.abs(p.z - az) : Math.abs(p.x - ax);
        const along = az === bz ? p.x : p.z;
        const u = flip ? start + len - along : along - start;
        if (off > 1 || u < 0 || u > len) continue;
        let best = 0;
        for (let k = 1; k < centres.length; k++) if (Math.abs(centres[k]! - u) < Math.abs(centres[best]! - u)) best = k;
        centres[best] = u;
        openAt.add(best);
      }
      // Solid wall: full-height runs between windows, and pieces under, between and over the rows.
      let cur = 0;
      const bands: [number, number][] = [];
      let y = 0;
      for (const [y0, y1] of rows) {
        bands.push([y, y0]);
        y = y1;
      }
      bands.push([y, H]);
      for (const c of centres) {
        piece(ax, az, bx, bz, cur, c - WIN / 2, 0, H, T, 0, wallMat);
        for (const [y0, y1] of bands) if (y1 > y0) piece(ax, az, bx, bz, c - WIN / 2, c + WIN / 2, y0, y1, T, 0, wallMat);
        cur = c + WIN / 2;
      }
      piece(ax, az, bx, bz, cur, len, 0, H, T, 0, wallMat);
      // Dressing along the whole wall: a stone plinth and a timber band under the eaves.
      piece(ax, az, bx, bz, -0.05, len + 0.05, -0.2, 0.55, 0.08, T / 2 + 0.03, stoneMat);
      piece(ax, az, bx, bz, -0.05, len + 0.05, H - 0.55, H - 0.4, 0.06, T / 2 + 0.02, trimMat);
      if (H > 5) piece(ax, az, bx, bz, -0.05, len + 0.05, H * 0.5 - 0.08, H * 0.5 + 0.06, 0.06, T / 2 + 0.02, trimMat);
      // Each window: glass, frame, sill, shutters on the outside, sometimes a flower box.
      centres.forEach((c, k) => {
        for (const [y0, y1] of rows) {
          if (openAt.has(k) && y0 > 2) continue;
          piece(ax, az, bx, bz, c - WIN / 2, c + WIN / 2, y0, y1, 0.04, 0, glassMat, glassGeos);
          piece(ax, az, bx, bz, c - 0.03, c + 0.03, y0, y1, 0.07, 0, trimMat); // mullion
          piece(ax, az, bx, bz, c - WIN / 2, c + WIN / 2, (y0 + y1) / 2 - 0.03, (y0 + y1) / 2 + 0.03, 0.07, 0, trimMat); // transom
          piece(ax, az, bx, bz, c - WIN / 2 - 0.08, c + WIN / 2 + 0.08, y1, y1 + 0.1, T + 0.06, 0, trimMat); // head
          // Sill: its top stands 2 cm proud of the wall below, and its back stops inside the wall,
          // so no face of it lies in the plane of a wall face (they z-fought).
          piece(ax, az, bx, bz, c - WIN / 2 - 0.1, c + WIN / 2 + 0.1, y0 - 0.08, y0 + 0.02, T + 0.12, 0.08, trimMat);
          for (const sgn of [-1, 1]) {
            const e = c + sgn * (WIN / 2 + 0.24);
            piece(ax, az, bx, bz, e - 0.22, e + 0.22, y0, y1, 0.05, T / 2 + 0.04, shutterMat);
          }
          if (y0 < 2 && hash01(c * 5.1 + ax, k + az * 1.3 + seed) > 0.45) {
            piece(ax, az, bx, bz, c - WIN / 2, c + WIN / 2, y0 - 0.3, y0 - 0.08, 0.26, T / 2 + 0.15, boxMat);
            const fm = new THREE.MeshStandardMaterial({ color: FLOWERS[(k + Math.floor(seed * 7)) % FLOWERS.length]!, roughness: 0.8 });
            for (let f = 0; f < 4; f++) {
              const u = c - WIN / 2 + 0.12 + f * ((WIN - 0.24) / 3);
              piece(ax, az, bx, bz, u - 0.07, u + 0.07, y0 - 0.1, y0 + 0.06, 0.14, T / 2 + 0.15, fm);
            }
          }
        }
      });
    };
    const addWall = (ax: number, az: number, bx: number, bz: number): void => {
      const len = Math.hypot(bx - ax, bz - az);
      if (len < 0.05) return;
      if (b.ruined) {
        // A shell: the wall broken into metre-wide stubs of hashed height.
        const n = Math.max(1, Math.round(len));
        for (let k = 0; k < n; k++) {
          const t0 = k / n;
          const t1 = (k + 1) / n;
          const hgt = H * (0.15 + 0.75 * hash01(b.x * 7.1 + ax * 3.3 + k * 1.7, b.z * 5.3 + az * 2.9 + k));
          const w = new THREE.Mesh(new THREE.BoxGeometry(len / n + 0.02, hgt, T), wallMat);
          w.position.set(ax + (bx - ax) * (t0 + t1) / 2, ground + hgt / 2 - 0.2, az + (bz - az) * (t0 + t1) / 2);
          w.rotation.y = -Math.atan2(bz - az, bx - ax);
          w.castShadow = true;
          w.receiveShadow = true;
          g.add(w);
        }
        return;
      }
      wallWithWindows(ax, az, bx, bz, len);
    };
    // Four sides; the door side is split around the door cell.
    const sides: [number, number, number, number, 'n' | 's' | 'e' | 'w'][] = [
      [x0, z0, x1, z0, 'n'],
      [x0, z1, x1, z1, 's'],
      [x0, z0, x0, z1, 'w'],
      [x1, z0, x1, z1, 'e'],
    ];
    for (const [ax, az, bx, bz, side] of sides) {
      if (side !== b.door) {
        addWall(ax, az, bx, bz);
        continue;
      }
      const horizontal = az === bz;
      const c = horizontal ? b.doorCell.x : b.doorCell.z;
      const lo = horizontal ? ax : az;
      const hi = horizontal ? bx : bz;
      if (horizontal) {
        addWall(lo, az, c - doorW / 2, az);
        addWall(c + doorW / 2, az, hi, az);
      } else {
        addWall(ax, lo, ax, c - doorW / 2);
        addWall(ax, c + doorW / 2, ax, hi);
      }
      if (b.ruined) continue;
      // Lintel above the door: the kit's, else a plain beam.
      if (kit) {
        g.add(this.kitPiece(kit.lintel, horizontal ? c : ax, ground + H - 0.7, horizontal ? az : c, doorW + 0.2, 1, horizontal ? 0 : Math.PI / 2));
        continue;
      }
      const lintel = new THREE.Mesh(new THREE.BoxGeometry(horizontal ? doorW + 0.2 : T + 0.05, 0.5, horizontal ? T + 0.05 : doorW + 0.2), trimMat);
      lintel.position.set(horizontal ? c : ax, ground + H - 0.45, horizontal ? az : c);
      g.add(lintel);
    }
    // Corner posts.
    for (const [px, pz] of [[x0, z0], [x1, z0], [x0, z1], [x1, z1]] as const) {
      const ph = b.ruined ? H * (0.3 + 0.6 * hash01(px, pz)) : H + 0.1;
      if (kit) {
        g.add(this.kitPiece(kit.post, px, ground - 0.2, pz, 1, ph));
        continue;
      }
      const post = new THREE.Mesh(new THREE.BoxGeometry(0.4, ph, 0.4), trimMat);
      post.position.set(px, ground + ph / 2 - 0.2, pz);
      post.castShadow = true;
      g.add(post);
    }
    const floor = new THREE.Mesh(new THREE.BoxGeometry(b.hx * 2, 0.12, b.hz * 2), floorMat);
    floor.position.set(b.x, ground + 0.02, b.z);
    floor.receiveShadow = true;
    g.add(floor);

    if (!b.ruined) this.dressBuilding(g, b, ground, trimMat, stoneMat);
    if (glassGeos.length) {
      const glass = new THREE.Mesh(mergeGeometries(glassGeos), glassMat);
      glass.name = 'windows';
      g.add(glass);
    }
    if (b.ruined) {
      floorMat.color.multiplyScalar(0.55);
      mergeStatic(g);
      this.group.add(g);
      return;
    }
    // Hip roof with a dither fade so you can see inside.
    const fade = uniform(1);
    const roofMat = new THREE.MeshStandardNodeMaterial({ color: b.roof, roughness: 0.85, flatShading: true, side: THREE.DoubleSide });
    roofMat.alphaTest = 0.5;
    roofMat.opacityNode = step(hash(screenCoordinate.x.add(screenCoordinate.y.mul(4099))), float(fade));
    const roof = new THREE.Group();
    const rh = Math.min(b.hx, b.hz) * 0.75 + 0.6;
    const ov = 0.45;
    const rx0 = x0 - ov;
    const rx1 = x1 + ov;
    const rz0 = z0 - ov;
    const rz1 = z1 + ov;
    const top = ground + H - 0.2;
    const ridge = b.hx > b.hz ? [b.x - (b.hx - b.hz), b.x + (b.hx - b.hz), b.z, b.z] : [b.x, b.x, b.z - (b.hz - b.hx), b.z + (b.hz - b.hx)];
    const [r0x, r1x, r0z, r1z] = ridge as [number, number, number, number];
    const verts = [
      // N face
      rx0, top, rz0, rx1, top, rz0, r1x, top + rh, r1z, rx0, top, rz0, r1x, top + rh, r1z, r0x, top + rh, r0z,
      // S face
      rx1, top, rz1, rx0, top, rz1, r0x, top + rh, r0z, rx1, top, rz1, r0x, top + rh, r0z, r1x, top + rh, r1z,
      // W face
      rx0, top, rz1, rx0, top, rz0, r0x, top + rh, r0z,
      // E face
      rx1, top, rz0, rx1, top, rz1, r1x, top + rh, r1z,
    ];
    const rg = new THREE.BufferGeometry();
    rg.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
    rg.computeVertexNormals();
    const roofMesh = new THREE.Mesh(rg, roofMat);
    roofMesh.castShadow = true;
    roof.add(roofMesh);
    // Chimney on larger houses.
    if (b.hx * b.hz > 14) {
      const ch = new THREE.Mesh(new THREE.BoxGeometry(0.6, 1.6, 0.6), roofMat);
      ch.position.set(b.x + b.hx * 0.45, top + rh * 0.6, b.z - b.hz * 0.3);
      ch.castShadow = true;
      roof.add(ch);
    }
    // Walls, trim and floor become one draw per pass; the fading roof stays separate.
    mergeStatic(g);
    const walls = (g.getObjectByName('merged') as THREE.Mesh | undefined) ?? null;
    g.add(roof);
    this.group.add(g);
    const box = new THREE.Box3(new THREE.Vector3(x0 - ov, ground, z0 - ov), new THREE.Vector3(x1 + ov, top + rh, z1 + ov));
    this.buildings.push({ b, roof, fade, target: 1, walls, wallMat: walls ? (walls.material as THREE.Material) : null, box });
  }

  /**
   * Does this building stand between the camera and the party? The segment from the
   * eye to a point a metre above the focus must cross its box, and the focus must not
   * be inside the box itself (then the inside fade applies).
   */
  private occludes(v: BuildingVisual, eye: THREE.Vector3, focus: THREE.Vector3): boolean {
    if (Math.abs(v.b.x - focus.x) > 40 || Math.abs(v.b.z - focus.z) > 40) return false;
    segPt.set(focus.x, focus.y + 1, focus.z);
    if (v.box.containsPoint(segPt)) return false;
    segHit.origin.copy(eye);
    segHit.direction.subVectors(segPt, eye);
    const len = segHit.direction.length();
    if (len < 1e-3) return false;
    segHit.direction.divideScalar(len);
    const hit = segHit.intersectBox(v.box, segPt);
    return !!hit && hit.distanceTo(eye) < len;
  }

  /** Window glass: dark by day, lamplit from inside at night (see update). */
  private readonly windowGlass = new THREE.MeshStandardMaterial({ color: 0x24303a, roughness: 0.15, metalness: 0.2, emissive: new THREE.Color(0xffa850), emissiveIntensity: 0 });

  /**
   * Dressing (deterministic per building): a door frame and step, and outside it a
   * bench, a woodpile or barrels against the walls, and a hanging sign for the tavern
   * and the smithy. Visual only: none of it reaches far enough out to need nav.
   */
  private dressBuilding(g: THREE.Group, b: Building, ground: number, trimMat: THREE.Material, stoneMat: THREE.Material): void {
    const add = (geo: THREE.BufferGeometry, mat: THREE.Material, x: number, y: number, z: number, yaw = 0): THREE.Mesh => {
      const m = new THREE.Mesh(geo, mat);
      m.position.set(x, ground + y, z);
      m.rotation.y = yaw;
      m.castShadow = true;
      m.receiveShadow = true;
      g.add(m);
      return m;
    };
    const [dx, dz] = ({ n: [0, -1], s: [0, 1], e: [1, 0], w: [-1, 0] } as const)[b.door];
    const along = dx === 0 ? 0 : Math.PI / 2;
    const wx = b.doorCell.x + dx * 0.5;
    const wz = b.doorCell.z + dz * 0.5;
    const dirX = b.door === 'n' || b.door === 's' ? b.doorCell.x : b.x + dx * b.hx;
    const dirZ = b.door === 'n' || b.door === 's' ? b.z + dz * b.hz : b.doorCell.z;
    // Door frame posts and a stone step.
    for (const sgn of [-1, 1]) add(new THREE.BoxGeometry(0.14, 2.3, 0.4), trimMat, dirX + (dz !== 0 ? sgn * 0.68 : 0), 0.95, dirZ + (dx !== 0 ? sgn * 0.68 : 0));
    add(new THREE.BoxGeometry(1.5, 0.14, 0.45), stoneMat, dirX + dx * 0.32, -0.05, dirZ + dz * 0.32, along);
    void wx;
    void wz;
    const h = (k: number): number => hash01(b.x * 1.3 + k * 7.7, b.z * 2.1 + k * 3.1);
    const wood = new THREE.MeshStandardMaterial({ color: 0x6a4a2c, roughness: 0.9 });
    const dark = new THREE.MeshStandardMaterial({ color: 0x4a3420, roughness: 0.9 });
    // Pick a wall that is not the door's: back wall, then the sides.
    const walls = (['n', 's', 'e', 'w'] as const).filter((sd) => sd !== b.door);
    const wallPoint = (sd: 'n' | 's' | 'e' | 'w', t: number, off: number): [number, number, number] => {
      if (sd === 'n' || sd === 's') return [b.x + t * (b.hx - 1.2), b.z + (sd === 'n' ? -1 : 1) * (b.hz + off), 0];
      return [b.x + (sd === 'w' ? -1 : 1) * (b.hx + off), b.z + t * (b.hz - 1.2), Math.PI / 2];
    };
    // Bench beside the door.
    if (h(1) > 0.35) {
      const side = h(2) > 0.5 ? 1 : -1;
      const bx = dirX + (dz !== 0 ? side * 1.7 : dx * 0.45);
      const bz = dirZ + (dx !== 0 ? side * 1.7 : dz * 0.45);
      add(new THREE.BoxGeometry(1.2, 0.07, 0.34), wood, bx, 0.45, bz, along);
      for (const sgn of [-1, 1]) add(new THREE.BoxGeometry(0.08, 0.45, 0.3), dark, bx + (dz !== 0 ? sgn * 0.5 : 0), 0.22, bz + (dx !== 0 ? sgn * 0.5 : 0), along);
    }
    // Woodpile against a side wall.
    if (h(3) > 0.3) {
      const [px, pz, yaw] = wallPoint(walls[Math.floor(h(4) * walls.length)]!, h(5) * 1.6 - 0.8, 0.38);
      const log = new THREE.CylinderGeometry(0.11, 0.11, 1.0, 7).rotateZ(Math.PI / 2);
      for (let row = 0; row < 3; row++)
        for (let k = 0; k < 4 - row; k++) {
          const o = (k - (3 - row) / 2) * 0.23;
          add(log, wood, px + (yaw ? 0 : o), 0.11 + row * 0.2, pz + (yaw ? o : 0), yaw ? 0 : Math.PI / 2).rotation.y = yaw ? Math.PI / 2 : 0;
        }
    }
    // Barrels at a corner.
    if (h(6) > 0.45) {
      const cx = b.x + (h(7) > 0.5 ? 1 : -1) * (b.hx + 0.45);
      const cz = b.z + (h(8) > 0.5 ? 1 : -1) * (b.hz - 0.6);
      const barrel = new THREE.CylinderGeometry(0.3, 0.27, 0.8, 10);
      add(barrel, wood, cx, 0.4, cz);
      if (h(9) > 0.5) add(barrel, wood, cx, 0.4, cz + (cz > b.z ? -0.65 : 0.65));
    }
    // Hanging sign over the door for the tavern and the smithy.
    if (/tavern|smith|inn|shop/.test(b.id)) {
      const ox = dirX + dx * 0.25 + (dz !== 0 ? 1.0 : 0);
      const oz = dirZ + dz * 0.25 + (dx !== 0 ? 1.0 : 0);
      add(new THREE.BoxGeometry(0.06, 0.06, 0.9), dark, ox + dx * 0.45, 2.75, oz + dz * 0.45, along);
      add(new THREE.BoxGeometry(0.7, 0.5, 0.05), new THREE.MeshStandardMaterial({ color: /smith/.test(b.id) ? 0x3a3a40 : 0x8a2a1a, roughness: 0.8 }), ox + dx * 0.8, 2.4, oz + dz * 0.8, along + Math.PI / 2);
    }
  }

  private buildLights(): void {
    const indoor = this.world.def.kind === 'dungeon';
    const postMat = new THREE.MeshStandardMaterial({ color: 0x3a2a1a, roughness: 0.8 });
    const lights = new THREE.Group();
    lights.name = 'lights';
    this.group.add(lights);
    for (const l of this.world.lights) {
      const glow = new THREE.MeshStandardMaterial({ color: 0x222222, emissive: new THREE.Color(l.color), emissiveIntensity: 2 });
      this.lanternMats.push(glow);
      const y = this.world.terrain.heightAt(l.x, l.z);
      if (indoor) {
        // Wall brazier.
        const bowl = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.14, 0.3, 8), postMat);
        bowl.position.set(l.x, l.y - 0.4, l.z);
        const stand = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.08, l.y - 0.4, 6), postMat);
        stand.position.set(l.x, (l.y - 0.4) / 2, l.z);
        const flame = new THREE.Mesh(new THREE.ConeGeometry(0.18, 0.45, 6), glow);
        flame.position.set(l.x, l.y - 0.1, l.z);
        lights.add(bowl, stand, flame);
      } else if (l.y < 1.2) {
        // Campfire / hearth: logs + flame.
        for (let i = 0; i < 3; i++) {
          const log = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.07, 0.9, 5), postMat);
          log.rotation.set(Math.PI / 2, 0, (i * Math.PI) / 3);
          log.position.set(l.x, y + 0.08, l.z);
          lights.add(log);
        }
        const flame = new THREE.Mesh(new THREE.ConeGeometry(0.25, 0.6, 6), glow);
        flame.position.set(l.x, y + 0.35, l.z);
        lights.add(flame);
      } else {
        const post = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.09, l.y, 6), postMat);
        post.position.set(l.x, y + l.y / 2, l.z);
        post.castShadow = true;
        const lantern = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.34, 0.26), glow);
        lantern.position.set(l.x, y + l.y + 0.1, l.z);
        lights.add(post, lantern);
      }
    }
    // Posts, bowls and logs: one draw; the glowing parts keep their own materials.
    mergeStatic(lights);
  }


  private async loadModels(): Promise<void> {
    const loader = gltfLoader();
    for (const m of this.world.models) {
      try {
        const gltf = await loader.loadAsync(`/assets/${m.file}`);
        let root: THREE.Object3D = gltf.scene;
        if (m.lod1) {
          // Hand-made LOD1 from Blender (DESIGN.md §13.1): the renderer picks the level.
          const lod = new THREE.LOD();
          lod.addLevel(gltf.scene, 0);
          lod.addLevel((await loader.loadAsync(`/assets/${m.lod1}`)).scene, MODEL_LOD_M);
          root = lod;
        }
        root.position.set(m.x, m.y, m.z);
        root.rotation.y = m.yaw;
        root.scale.setScalar(m.scale);
        root.traverse((o) => {
          o.castShadow = true;
          o.receiveShadow = true;
        });
        this.group.add(root);
        // Props have frozen world matrices (static scenery): compute this model's once.
        root.updateMatrixWorld(true);
        root.traverse((o) => {
          o.matrixAutoUpdate = false;
          o.matrixWorldAutoUpdate = false;
        });
        if (m.layer) {
          // Roofs and upper floors hide while the party is in an interior volume under them.
          const over = (this.world.interiors ?? []).filter((v) => Math.abs(m.x - v.x) <= v.hx && Math.abs(m.z - v.z) <= v.hz);
          if (over.length) this.layered.push({ obj: root, over });
        }
      } catch (err) {
        console.warn('[props] model failed', m.file, err);
      }
    }
  }

  /** Per-frame: tree LOD by chunk distance, roof fades, lantern glow by daylight. */
  update(dt: number, focus: THREE.Vector3, lodDistance: number, daylight: number, insideBuilding: (b: Building) => boolean, hiddenLevels: ReadonlySet<number> = new Set(), eye?: THREE.Vector3): void {
    for (const [id, g] of this.levelGroups) g.visible = !hiddenLevels.has(id);
    for (const c of this.treeChunks) {
      const d = Math.hypot(c.cx - focus.x, c.cz - focus.z);
      const tier = d > lodDistance * IMPOSTOR_FACTOR && c.far.length ? 2 : d > lodDistance ? 1 : 0;
      for (const m of c.hi) m.visible = tier === 0;
      for (const m of c.lo) m.visible = tier === 1;
      for (const m of c.far) m.visible = tier === 2;
      for (const m of c.shadow ?? []) m.visible = tier < 2;
    }
    // Interior volumes: inside one, every roof / upper-floor model over it is hidden.
    for (const l of this.layered) {
      const inside = l.over.some((v) => Math.abs(focus.x - v.x) <= v.hx && Math.abs(focus.z - v.z) <= v.hz && focus.y >= v.y0 - 0.5 && focus.y < v.y1);
      l.obj.visible = !inside;
    }
    const k = 1 - Math.exp(-dt * 8);
    for (const v of this.buildings) {
      const inside = insideBuilding(v.b);
      const occluding = !inside && !!eye && this.occludes(v, eye, focus);
      v.target = inside ? 0 : occluding ? OCCLUDER_FADE : 1;
      if (v.walls) v.walls.material = occluding ? MERGED_FADED_MAT : v.wallMat!;
      const cur = v.fade.value as number;
      v.fade.value = cur + (v.target - cur) * k;
      v.roof.visible = (v.fade.value as number) > 0.02;
    }
    const night = this.world.def.kind === 'dungeon' ? 1 : 1 - daylight;
    for (const m of this.lanternMats) m.emissiveIntensity = 0.3 + 3 * night;
    this.windowGlass.emissiveIntensity = Math.max(0, night - 0.25) * 1.6;
  }
}
