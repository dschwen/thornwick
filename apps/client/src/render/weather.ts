import * as THREE from 'three/webgpu';
import type { Weather } from '@world/shared';

/**
 * Rain streaks, or snowflakes on a cold shard (ROADMAP 2), in a box that follows the camera focus (DESIGN.md §10.2). Positions
 * are advanced on the CPU — a few thousand line segments cost well under a
 * millisecond — and the count scales with the quality preset.
 */
export class Rain {
  readonly group = new THREE.Group();
  private readonly lines: THREE.LineSegments;
  private readonly pos: Float32Array;
  private readonly seeds: Float32Array;
  private readonly mat: THREE.LineBasicMaterial;
  private t = 0;
  private static readonly BOX = 70;
  private static readonly HEIGHT = 34;

  constructor(private readonly max: number) {
    this.pos = new Float32Array(max * 6);
    this.seeds = new Float32Array(max * 3);
    for (let i = 0; i < max; i++) {
      this.seeds[i * 3] = Math.random();
      this.seeds[i * 3 + 1] = Math.random();
      this.seeds[i * 3 + 2] = Math.random();
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    this.mat = new THREE.LineBasicMaterial({ color: 0xa8bccf, transparent: true, opacity: 0, depthWrite: false, fog: true });
    this.lines = new THREE.LineSegments(geo, this.mat);
    this.lines.frustumCulled = false;
    this.lines.renderOrder = 3;
    this.group.add(this.lines);
    this.group.visible = false;
  }

  /** `density` scales the streak count with the quality preset (0..1). */
  update(dt: number, focus: THREE.Vector3, w: Weather, density: number): void {
    // Snow (ROADMAP 2): the same box, slow short flakes that sway with the wind.
    const snow = w.snow > w.rain;
    const amount = snow ? w.snow : w.rain;
    const count = Math.floor(this.max * Math.min(1, amount * 1.1) * density);
    this.group.visible = count > 0;
    if (!count) return;
    this.t += dt;
    const B = Rain.BOX;
    const H = Rain.HEIGHT;
    const speed = snow ? 1.4 + 1.6 * w.snow + 2 * w.wind : 16 + 6 * w.rain;
    const slant = snow ? 0.3 + 1.4 * w.wind : 0.15 + 0.5 * w.wind;
    const len = snow ? 0.09 : 0.6 + 0.5 * w.rain;
    this.mat.color.setHex(snow ? 0xf4f8ff : 0xa8bccf);
    const p = this.pos;
    for (let i = 0; i < count; i++) {
      const sx = this.seeds[i * 3]!;
      const sz = this.seeds[i * 3 + 1]!;
      const ph = this.seeds[i * 3 + 2]!;
      const fall = (this.t * speed + ph * H) % H;
      // Wrap the column around the focus so the box moves with the camera.
      const sway = snow ? Math.sin(this.t * 1.3 + ph * 20) * 0.6 : 0;
      const x = focus.x + ((((sx * B + this.t * speed * slant + sway - focus.x) % B) + B) % B) - B / 2;
      const z = focus.z + ((((sz * B - focus.z) % B) + B) % B) - B / 2;
      const y = focus.y + H - fall - 4;
      const k = i * 6;
      p[k] = x;
      p[k + 1] = y;
      p[k + 2] = z;
      p[k + 3] = x - slant * len;
      p[k + 4] = y - len * (snow ? 1 : 1.6);
      p[k + 5] = z;
    }
    this.lines.geometry.setDrawRange(0, count * 2);
    (this.lines.geometry.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
    this.mat.opacity = snow ? 0.55 + 0.35 * w.snow : 0.18 + 0.3 * w.rain;
  }
}
