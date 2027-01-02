import * as THREE from 'three/webgpu';
import type { StaticWorld } from '@world/shared';

interface Particle {
  obj: THREE.Object3D;
  life: number;
  max: number;
  update(p: Particle, dt: number, k: number): void;
}

const FX_COLORS: Record<string, number> = {
  firebolt: 0xff6a1a,
  flame_burst: 0xff5a10,
  heal: 0x7affa0,
  bless: 0xffe08a,
  smite: 0xfff0b0,
  frost: 0x9ad8ff,
  grave_chill: 0x5affc8,
  arrow: 0xd8c8a0,
  volley: 0xd8c8a0,
  strike: 0xffffff,
  cleave: 0xffd0a0,
  rally: 0xff8a6a,
  bell: 0xffe8a0,
  dust: 0xa89880,
  spark: 0xa8d0ff,
  blink: 0xc890ff,
};

const PROJECTILE = new Set(['firebolt', 'arrow', 'smite', 'aimed_shot', 'spark']);

/** Short-lived visual effects driven by sim events. */
export class Fx {
  readonly group = new THREE.Group();
  private readonly parts: Particle[] = [];
  private readonly sphere = new THREE.SphereGeometry(1, 10, 8);
  private readonly ring = new THREE.RingGeometry(0.9, 1, 40).rotateX(-Math.PI / 2);
  private readonly disc = new THREE.CircleGeometry(1, 40).rotateX(-Math.PI / 2);

  constructor(private world: StaticWorld) {
    this.group.name = 'fx';
  }

  setWorld(world: StaticWorld): void {
    this.world = world;
    for (const p of this.parts) this.group.remove(p.obj);
    this.parts.length = 0;
  }

  private ground(x: number, z: number): number {
    return Math.max(this.world.terrain.heightAt(x, z), this.world.terrain.waterLevel);
  }

  private add(obj: THREE.Object3D, life: number, update: Particle['update']): void {
    this.group.add(obj);
    this.parts.push({ obj, life, max: life, update });
  }

  private glowMat(color: number, opacity = 1): THREE.MeshBasicMaterial {
    return new THREE.MeshBasicMaterial({ color, transparent: true, opacity, depthWrite: false, blending: THREE.AdditiveBlending });
  }

  /** Spell / ability visual from `from` to `to` (projectile, burst or aura). */
  play(fx: string, from: [number, number], to: [number, number], radius: number): void {
    const color = FX_COLORS[fx] ?? 0xffffff;
    const a = new THREE.Vector3(from[0], this.ground(from[0], from[1]) + 1.3, from[1]);
    const b = new THREE.Vector3(to[0], this.ground(to[0], to[1]) + 1.0, to[1]);
    const impact = (): void => {
      if (radius > 0) this.burst(b, radius, color);
      else this.spark(b, color);
    };
    if (PROJECTILE.has(fx) || fx === 'volley') {
      const n = fx === 'volley' ? 7 : 1;
      for (let i = 0; i < n; i++) {
        const m = new THREE.Mesh(fx === 'arrow' || fx === 'volley' ? new THREE.CylinderGeometry(0.02, 0.02, 0.7, 4).rotateX(Math.PI / 2) : this.sphere, this.glowMat(color));
        if (fx !== 'arrow' && fx !== 'volley') m.scale.setScalar(0.22);
        const off = new THREE.Vector3((Math.random() - 0.5) * radius * 1.6, 0, (Math.random() - 0.5) * radius * 1.6);
        const end = b.clone().add(fx === 'volley' ? off : new THREE.Vector3());
        const dist = a.distanceTo(end);
        const life = Math.max(0.18, dist / (fx === 'arrow' || fx === 'volley' ? 35 : 18)) + i * 0.04;
        this.add(m, life, (p, _dt, k) => {
          p.obj.position.lerpVectors(a, end, k);
          p.obj.position.y += Math.sin(k * Math.PI) * dist * 0.06;
          p.obj.lookAt(end);
          if (p.life <= 0 && i === 0) impact();
        });
      }
    } else if (fx === 'blink') {
      // Blink and leap (ROADMAP 4): a flash where the caster left and where they land.
      this.burst(a.clone().setY(this.ground(a.x, a.z) + 1), 0.8, color);
      this.burst(b, 0.8, color);
    } else if (fx === 'heal' || fx === 'bless' || fx === 'rally' || fx === 'frost') {
      const center = fx === 'heal' ? b : a;
      const col = new THREE.Mesh(new THREE.CylinderGeometry(radius > 0 ? radius : 0.7, radius > 0 ? radius : 0.7, 2.4, 24, 1, true), this.glowMat(color, 0.35));
      col.position.copy(center).setY(this.ground(center.x, center.z) + 1.2);
      this.add(col, 0.9, (p, _dt, k) => {
        (p.obj as THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>).material.opacity = 0.4 * (1 - k);
        p.obj.scale.set(1 + k * 0.2, 1 + k, 1 + k * 0.2);
      });
      this.sparkles(center, color, 14);
    } else {
      impact();
    }
  }

  burst(at: THREE.Vector3, radius: number, color: number): void {
    const s = new THREE.Mesh(this.sphere, this.glowMat(color, 0.8));
    s.position.copy(at);
    this.add(s, 0.5, (p, _dt, k) => {
      p.obj.scale.setScalar(radius * (0.3 + k));
      (p.obj as THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>).material.opacity = 0.7 * (1 - k);
    });
    const decal = new THREE.Mesh(this.disc, this.glowMat(color, 0.5));
    decal.position.set(at.x, this.ground(at.x, at.z) + 0.06, at.z);
    decal.scale.setScalar(radius);
    this.add(decal, 1.4, (p, _dt, k) => ((p.obj as THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>).material.opacity = 0.45 * (1 - k)));
    this.sparkles(at, color, 20);
  }

  spark(at: THREE.Vector3, color: number): void {
    const s = new THREE.Mesh(this.sphere, this.glowMat(color, 0.9));
    s.position.copy(at);
    this.add(s, 0.25, (p, _dt, k) => {
      p.obj.scale.setScalar(0.15 + k * 0.5);
      (p.obj as THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>).material.opacity = 0.9 * (1 - k);
    });
    this.sparkles(at, color, 6);
  }

  sparkles(at: THREE.Vector3, color: number, n: number): void {
    for (let i = 0; i < n; i++) {
      const m = new THREE.Mesh(this.sphere, this.glowMat(color));
      m.scale.setScalar(0.05);
      const v = new THREE.Vector3((Math.random() - 0.5) * 3, Math.random() * 3, (Math.random() - 0.5) * 3);
      m.position.copy(at);
      this.add(m, 0.6 + Math.random() * 0.4, (p, dt) => {
        p.obj.position.addScaledVector(v, dt);
        v.y -= dt * 4;
      });
    }
  }

  /** Move-order marker: a shrinking ring on the ground. */
  marker(x: number, z: number, color = 0x5dff8a): void {
    const m = new THREE.Mesh(this.ring, this.glowMat(color, 0.9));
    m.position.set(x, this.ground(x, z) + 0.06, z);
    this.add(m, 0.6, (p, _dt, k) => {
      p.obj.scale.setScalar(0.8 * (1 - k) + 0.2);
      (p.obj as THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>).material.opacity = 0.9 * (1 - k);
    });
  }

  update(dt: number): void {
    for (let i = this.parts.length - 1; i >= 0; i--) {
      const p = this.parts[i]!;
      p.life -= dt;
      p.update(p, dt, Math.min(1, 1 - p.life / p.max));
      if (p.life <= 0) {
        this.group.remove(p.obj);
        this.parts.splice(i, 1);
      }
    }
  }
}

/** Ground-level UI in the scene: AoE cursor, formation ghosts, path preview, nav debug. */
export class Overlays {
  readonly group = new THREE.Group();
  readonly aoe: THREE.Mesh;
  private readonly ghosts: THREE.Mesh[] = [];
  private readonly path: THREE.Line;
  private nav: THREE.Object3D | null = null;

  constructor(private world: StaticWorld) {
    this.group.name = 'overlays';
    this.aoe = new THREE.Mesh(new THREE.RingGeometry(0.94, 1, 48).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0xffb04a, transparent: true, opacity: 0.85, depthWrite: false }));
    const fill = new THREE.Mesh(new THREE.CircleGeometry(1, 48).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0xffb04a, transparent: true, opacity: 0.15, depthWrite: false }));
    this.aoe.add(fill);
    this.aoe.visible = false;
    this.group.add(this.aoe);
    for (let i = 0; i < 12; i++) {
      const g = new THREE.Mesh(new THREE.CircleGeometry(0.35, 16).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0x5dff8a, transparent: true, opacity: 0.35, depthWrite: false }));
      const arrow = new THREE.Mesh(new THREE.ConeGeometry(0.12, 0.35, 3).rotateX(Math.PI / 2), g.material);
      arrow.position.set(0, 0.02, 0.42);
      g.add(arrow);
      g.visible = false;
      this.ghosts.push(g);
      this.group.add(g);
    }
    this.path = new THREE.Line(new THREE.BufferGeometry(), new THREE.LineDashedMaterial({ color: 0x5dff8a, dashSize: 0.4, gapSize: 0.25, transparent: true, opacity: 0.8 }));
    this.path.visible = false;
    this.group.add(this.path);
  }

  setWorld(world: StaticWorld): void {
    this.world = world;
    if (this.nav) {
      this.group.remove(this.nav);
      this.nav = null;
    }
  }

  private y(x: number, z: number): number {
    return Math.max(this.world.terrain.heightAt(x, z), this.world.terrain.waterLevel) + 0.07;
  }

  showAoe(x: number, z: number, radius: number, hostile: boolean): void {
    this.aoe.visible = true;
    this.aoe.position.set(x, this.y(x, z), z);
    this.aoe.scale.setScalar(Math.max(0.5, radius));
    const c = hostile ? 0xff7a3a : 0x7affa0;
    (this.aoe.material as THREE.MeshBasicMaterial).color.setHex(c);
    ((this.aoe.children[0] as THREE.Mesh).material as THREE.MeshBasicMaterial).color.setHex(c);
  }

  hideAoe(): void {
    this.aoe.visible = false;
  }

  showFormation(slots: { x: number; z: number }[], facing: number): void {
    this.ghosts.forEach((g, i) => {
      const s = slots[i];
      g.visible = !!s;
      if (!s) return;
      g.position.set(s.x, this.y(s.x, s.z), s.z);
      g.rotation.y = facing;
    });
  }

  hideFormation(): void {
    for (const g of this.ghosts) g.visible = false;
  }

  showPath(points: { x: number; z: number }[]): void {
    if (points.length < 2) {
      this.path.visible = false;
      return;
    }
    const pts = points.map((p) => new THREE.Vector3(p.x, this.y(p.x, p.z) + 0.05, p.z));
    this.path.geometry.dispose();
    this.path.geometry = new THREE.BufferGeometry().setFromPoints(pts);
    this.path.computeLineDistances();
    this.path.visible = true;
  }

  hidePath(): void {
    this.path.visible = false;
  }

  toggleNav(): void {
    if (this.nav) {
      this.group.remove(this.nav);
      this.nav = null;
      return;
    }
    const { nav, terrain } = this.world;
    const pts: number[] = [];
    const cols: number[] = [];
    for (let z = 0; z < nav.height; z++) {
      for (let x = 0; x < nav.width; x++) {
        const door = nav.doorAt(x + 0.5, z + 0.5);
        const walk = nav.walkableCell(x, z, true);
        if (walk && !door) continue;
        const y = Math.max(terrain.heightAt(x + 0.5, z + 0.5), terrain.waterLevel) + 0.1;
        pts.push(x + 0.15, y, z + 0.15, x + 0.85, y, z + 0.15, x + 0.5, y, z + 0.85);
        const c = door ? [0.3, 0.6, 1] : [1, 0.25, 0.2];
        for (let k = 0; k < 3; k++) cols.push(...c);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(cols, 3));
    this.nav = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.55, depthWrite: false }));
    this.group.add(this.nav);
  }
}
