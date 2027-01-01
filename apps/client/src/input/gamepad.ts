import * as THREE from 'three/webgpu';
import type { ClientEntity } from '../state/clientWorld';
import { ui } from '../state/store';
import type { Game } from '../game';
import type { Controller } from './controller';

/** Standard-mapping button indices (https://w3c.github.io/gamepad/#remapping). */
const BTN = { a: 0, b: 1, x: 2, y: 3, lb: 4, rb: 5, lt: 6, rt: 7, back: 8, start: 9, up: 12, down: 13, left: 14, right: 15 } as const;
const DEAD = 0.18;
/** How far from the camera focus the soft lock looks for something to act on (m). */
const LOCK_RADIUS = 4.5;
const CYCLE_RADIUS = 9;

const axis = (v: number): number => (Math.abs(v) < DEAD ? 0 : (v - Math.sign(v) * DEAD) / (1 - DEAD));

/**
 * Gamepad play without a cursor (DESIGN.md §15): the camera's focus is the cursor.
 * Whatever interactable thing is nearest to it is *soft-locked*: it is highlighted and
 * named on screen, and A acts on it as a left click would (talk, attack, take, open);
 * with nothing locked, A moves the selection to the focus. D-pad left/right cycles the
 * lock through what is nearby. When a DOM window is open (dialogue, shop, menus,
 * panels), the D-pad moves focus between its buttons and A presses the focused one.
 *
 * Left stick pans, right stick turns (x) and zooms (y). B backs out of whatever is open
 * (like Esc). X opens the context menu on the lock, Y the inventory, LB/RB step
 * through the party, LT selects everyone, RT pauses, Back opens the journal, Start the
 * game menu, D-pad up the map and down the abilities.
 */
export class GamepadInput {
  /** True while the gamepad was the last input used; the mouse takes over on move. */
  active = false;
  private readonly prev: boolean[] = [];
  private lock: number | null = null;
  private readonly v = new THREE.Vector3();

  /** Pads seen through `gamepadconnected`: until one is, nothing is polled at all. */
  private connected = 0;
  private readonly onConnect = (): void => void this.connected++;
  private readonly onDisconnect = (): void => void (this.connected = Math.max(0, this.connected - 1));

  constructor(private readonly game: Game, private readonly ctl: Controller) {
    addEventListener('gamepadconnected', this.onConnect);
    addEventListener('gamepaddisconnected', this.onDisconnect);
  }

  dispose(): void {
    removeEventListener('gamepadconnected', this.onConnect);
    removeEventListener('gamepaddisconnected', this.onDisconnect);
  }

  private pad(): Gamepad | null {
    // getGamepads() can cost milliseconds a call on some platforms: only poll once a pad
    // has announced itself (browsers fire the event on its first button press).
    if (!this.connected) return null;
    for (const p of navigator.getGamepads?.() ?? []) if (p && p.connected) return p;
    return null;
  }

  update(dt: number): void {
    const p = this.pad();
    if (!p) return;
    const pressed = (i: number): boolean => !!p.buttons[i]?.pressed;
    const edge = (i: number): boolean => pressed(i) && !this.prev[i];
    const lx = axis(p.axes[0] ?? 0);
    const ly = axis(p.axes[1] ?? 0);
    const rx = axis(p.axes[2] ?? 0);
    const ry = axis(p.axes[3] ?? 0);
    if (lx || ly || rx || ry || p.buttons.some((b) => b.pressed)) this.active = true;
    if (!this.active) return;

    const domUi = !!(ui.dialogue.value || ui.shop.value || ui.craft.value || ui.context.value || ui.panels.value.size || ui.cutscene.value);
    if (domUi) this.navigateDom(edge);
    else {
      const cam = this.game.cam;
      const speed = cam.panSpeed * dt;
      if (lx || ly) cam.pan(lx * speed, -ly * speed);
      if (rx) cam.rotate(-rx * dt * 2.2);
      if (ry) cam.zoom(Math.exp(ry * dt * 1.6));
      this.softLock(edge(BTN.left) ? -1 : edge(BTN.right) ? 1 : 0);
      if (edge(BTN.a)) this.act();
      if (edge(BTN.x) && this.lock !== null) {
        const e = this.game.cw.get(this.lock);
        const s = this.screenOf(e);
        if (e && s) this.ctl.contextMenu(e, s.x, s.y);
      }
      if (edge(BTN.lb) || edge(BTN.rb)) this.stepParty(edge(BTN.rb) ? 1 : -1);
      if (edge(BTN.lt)) this.ctl.run('selectAll');
      if (edge(BTN.up)) this.ctl.run('map');
      if (edge(BTN.down)) this.ctl.run('abilities');
    }
    if (edge(BTN.b)) {
      if (ui.cutscene.value?.skippable) ui.cutscene.value = null;
      else this.ctl.run('menu');
    }
    if (edge(BTN.y) && !ui.cutscene.value) this.ctl.run('inventory');
    if (edge(BTN.rt)) this.ctl.run('pause');
    if (edge(BTN.back)) this.ctl.run('journal');
    if (edge(BTN.start)) this.ctl.run('menu');
    p.buttons.forEach((b, i) => (this.prev[i] = b.pressed));
  }

  /** Things A can act on: not our own party (LB/RB select those), not scenery. */
  private candidates(radius: number): { e: ClientEntity; d: number }[] {
    const f = this.game.cam.focus;
    const region = this.game.world.region;
    const me = this.game.cw.playerId;
    const out: { e: ClientEntity; d: number }[] = [];
    for (const e of this.game.cw.entities.values()) {
      const s = e.s;
      if (s.region !== region || s.x === undefined || s.z === undefined || s.parent != null) continue;
      if (s.t === 'actor' ? s.owner === me || (s.dead && !s.container) : s.t !== 'item' && s.t !== 'usable') continue;
      const d = Math.hypot(s.x - f.x, s.z - f.z);
      if (d <= radius) out.push({ e, d });
    }
    return out.sort((a, b) => a.d - b.d);
  }

  private softLock(cycle: number): void {
    if (cycle) {
      const near = this.candidates(CYCLE_RADIUS);
      if (near.length) {
        const i = near.findIndex((c) => c.e.id === this.lock);
        this.lock = near[(i + cycle + near.length) % near.length]!.e.id;
      }
    } else {
      // Keep a cycled lock while it stays in reach; otherwise take the nearest.
      const kept = this.lock !== null ? this.game.cw.get(this.lock) : undefined;
      const f = this.game.cam.focus;
      if (!kept || kept.s.x === undefined || Math.hypot(kept.s.x - f.x, (kept.s.z ?? 0) - f.z) > CYCLE_RADIUS) this.lock = this.candidates(LOCK_RADIUS)[0]?.e.id ?? null;
    }
    const e = this.lock !== null ? this.game.cw.get(this.lock) : undefined;
    this.game.views.hovered = e?.id ?? null;
    const s = this.screenOf(e);
    ui.hover.value = e && s ? { text: this.game.nameOf(e), x: s.x, y: s.y, hostile: !!e.s.hostile && !e.s.dead } : null;
  }

  private act(): void {
    const e = this.lock !== null ? this.game.cw.get(this.lock) ?? null : null;
    const f = this.game.cam.focus;
    const ground = this.v.set(f.x, 0, f.z);
    if (ui.targeting.value) return this.ctl.resolveTargeting(e, ground);
    if (e) return this.ctl.defaultAction(e, false);
    this.game.moveSelection(f.x, f.z, undefined, false, false);
  }

  private stepParty(dir: number): void {
    const party = this.game.cw.party().filter((m) => !m.s.dead);
    if (!party.length) return;
    const cur = party.findIndex((m) => m.id === ui.selection.value[0]);
    const next = party[(cur + dir + party.length) % party.length]!;
    this.game.select([next.id]);
  }

  private screenOf(e: ClientEntity | undefined | null): { x: number; y: number } | null {
    if (!e || e.s.x === undefined) return null;
    const r = this.game.engine.renderer.domElement.getBoundingClientRect();
    this.v.set(e.s.x, 1.8, e.s.z ?? 0).project(this.game.engine.camera);
    return { x: r.left + ((this.v.x + 1) / 2) * r.width, y: r.top + ((1 - this.v.y) / 2) * r.height };
  }

  /** D-pad moves the focus through the open window's buttons; A presses. */
  private navigateDom(edge: (i: number) => boolean): void {
    const buttons = [...document.querySelectorAll<HTMLElement>('.hud button, .hud [role=button], .hud select')].filter((b) => b.offsetParent !== null && !(b as HTMLButtonElement).disabled && !b.closest('.party-bar, .hud-top, .ui-bar'));
    if (!buttons.length) return;
    const cur = buttons.indexOf(document.activeElement as HTMLElement);
    const step = edge(BTN.down) || edge(BTN.right) ? 1 : edge(BTN.up) || edge(BTN.left) ? -1 : 0;
    if (step) buttons[cur < 0 ? (step > 0 ? 0 : buttons.length - 1) : (cur + step + buttons.length) % buttons.length]!.focus();
    if (edge(BTN.a)) (cur >= 0 ? buttons[cur]! : buttons[0]!).click();
  }
}
