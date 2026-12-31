import * as THREE from 'three/webgpu';
import { float, hash, screenCoordinate, step, uniform } from 'three/tsl';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Building, PropInstance, StaticWorld } from '@world/shared';
import { gltfLoader, modelParts, type ModelPart } from './assets';
import { impostorFor, impostorMesh } from './impostor';
import { mergeStatic } from './merge';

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

interface TreeChunk {
  cx: number;
  cz: number;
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
}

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
        });
        for (const im of [...hi, ...lo]) {
          im.castShadow = true;
          im.receiveShadow = true;
          im.computeBoundingSphere();
          this.group.add(im);
        }
        for (const im of lo) im.visible = false;
        chunk.hi.push(...hi);
        chunk.lo.push(...lo);
        if (this.renderer) {
          const imp = impostorFor(`${kind}:${this.authoredTrees[kind] ? 'glb' : 'proc'}`, hiParts, this.renderer);
          const far = impostorMesh(imp, items.map((p) => ({ x: p.x, y: this.world.terrain.heightAt(p.x, p.z) - 0.1, z: p.z, yaw: p.yaw, scale: p.scale })));
          far.visible = false;
          this.group.add(far);
          chunk.far.push(far);
        }
      }
      this.treeChunks.push(chunk);
    }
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

  private buildBuilding(b: Building): void {
    const g = new THREE.Group();
    g.name = `building:${b.id}`;
    const ground = this.world.terrain.heightAt(b.x, b.z);
    const wallMat = new THREE.MeshStandardMaterial({ color: b.wall, roughness: 0.9 });
    const trimMat = new THREE.MeshStandardMaterial({ color: 0x5a3b22, roughness: 0.8 });
    const floorMat = new THREE.MeshStandardMaterial({ color: 0x7a5a3a, roughness: 0.9 });
    const T = 0.3;
    const H = b.height;
    const x0 = b.x - b.hx;
    const x1 = b.x + b.hx;
    const z0 = b.z - b.hz;
    const z1 = b.z + b.hz;
    const doorW = 1.25;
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
      const w = new THREE.Mesh(new THREE.BoxGeometry(len, H, T), wallMat);
      w.position.set((ax + bx) / 2, ground + H / 2 - 0.2, (az + bz) / 2);
      w.rotation.y = -Math.atan2(bz - az, bx - ax);
      w.castShadow = true;
      w.receiveShadow = true;
      g.add(w);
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
      // Lintel above the door.
      const lintel = new THREE.Mesh(new THREE.BoxGeometry(horizontal ? doorW + 0.2 : T + 0.05, 0.5, horizontal ? T + 0.05 : doorW + 0.2), trimMat);
      lintel.position.set(horizontal ? c : ax, ground + H - 0.45, horizontal ? az : c);
      g.add(lintel);
    }
    // Corner posts.
    for (const [px, pz] of [[x0, z0], [x1, z0], [x0, z1], [x1, z1]] as const) {
      const ph = b.ruined ? H * (0.3 + 0.6 * hash01(px, pz)) : H + 0.1;
      const post = new THREE.Mesh(new THREE.BoxGeometry(0.4, ph, 0.4), trimMat);
      post.position.set(px, ground + ph / 2 - 0.2, pz);
      post.castShadow = true;
      g.add(post);
    }
    const floor = new THREE.Mesh(new THREE.BoxGeometry(b.hx * 2, 0.12, b.hz * 2), floorMat);
    floor.position.set(b.x, ground + 0.02, b.z);
    floor.receiveShadow = true;
    g.add(floor);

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
    g.add(roof);
    this.group.add(g);
    this.buildings.push({ b, roof, fade, target: 1 });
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
  update(dt: number, focus: THREE.Vector3, lodDistance: number, daylight: number, insideBuilding: (b: Building) => boolean): void {
    for (const c of this.treeChunks) {
      const d = Math.hypot(c.cx - focus.x, c.cz - focus.z);
      const tier = d > lodDistance * IMPOSTOR_FACTOR && c.far.length ? 2 : d > lodDistance ? 1 : 0;
      for (const m of c.hi) m.visible = tier === 0;
      for (const m of c.lo) m.visible = tier === 1;
      for (const m of c.far) m.visible = tier === 2;
    }
    // Interior volumes: inside one, every roof / upper-floor model over it is hidden.
    for (const l of this.layered) {
      const inside = l.over.some((v) => Math.abs(focus.x - v.x) <= v.hx && Math.abs(focus.z - v.z) <= v.hz && focus.y >= v.y0 - 0.5 && focus.y < v.y1);
      l.obj.visible = !inside;
    }
    const k = 1 - Math.exp(-dt * 8);
    for (const v of this.buildings) {
      v.target = insideBuilding(v.b) ? 0 : 1;
      const cur = v.fade.value as number;
      v.fade.value = cur + (v.target - cur) * k;
      v.roof.visible = (v.fade.value as number) > 0.02;
    }
    const night = this.world.def.kind === 'dungeon' ? 1 : 1 - daylight;
    for (const m of this.lanternMats) m.emissiveIntensity = 0.3 + 3 * night;
  }
}
