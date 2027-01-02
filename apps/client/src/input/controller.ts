import * as THREE from 'three/webgpu';
import { formationSlot, treeAt, type Formation } from '@world/shared';
import { t } from '../i18n';
import { actionFor, settings } from '../settings';
import { isOpen, log, togglePanel, ui, type ContextAction } from '../state/store';
import type { ClientEntity } from '../state/clientWorld';
import type { Game } from '../game';
import { audio } from '../audio/audio';
import { GamepadInput } from './gamepad';
import { groundPerPixel, isTwoFingerTap, LONG_PRESS_MS, LONG_PRESS_SLOP, longPressDue, twoFingerStep, type Point } from './touch';

const DRAG_PX = 6;
/** The point between two fingers must get this far from where it started before the map pans. */
const TOUCH_PAN_PX = 20;

/**
 * Mouse & keyboard → commands (DESIGN.md §11.1).
 *  Left click: select own / default action on others (talk, take, open, attack) / move.
 *  Left drag: box select.  Right click: context menu.  Right drag: move with facing.
 *  Touch: a tap is a left click, one finger drags a selection box, a long press opens the
 *  context menu, two fingers pinch to zoom and drag to pan the map, and a quick two-finger
 *  tap pauses or resumes (ROADMAP 7).
 */
export class Controller {
  private readonly raycaster = new THREE.Raycaster();
  private readonly ndc = new THREE.Vector2();
  private down: { x: number; y: number; button: number; shift: boolean } | null = null;
  private dragging = false;
  private readonly keys = new Set<string>();
  private readonly box: HTMLDivElement;
  mouse = { x: 0, y: 0 };
  ground: THREE.Vector3 | null = null;
  formation: Formation = 'v';
  readonly pad: GamepadInput;
  /** Fingers on the canvas, by pointer id. */
  private readonly touches = new Map<number, Point>();
  /**
   * A two-finger gesture is on (until every finger is lifted): where the point between the
   * fingers started, and whether it has gone far enough to pan. Each finger's move comes as
   * its own event, so the midpoint wobbles during a pinch: only its net travel counts.
   */
  private gesture: { start: Point | null; panning: boolean; at: number; zoom: number; travel: number } | null = null;
  /** A single finger that may become a long press (ROADMAP 7). */
  private press: { x: number; y: number; at: number; ts: number; timer: ReturnType<typeof setTimeout> | null; fired: boolean } | null = null;

  constructor(private readonly game: Game, private readonly el: HTMLElement) {
    this.pad = new GamepadInput(game, this);
    this.box = document.createElement('div');
    this.box.className = 'select-box';
    document.body.appendChild(this.box);
    // The browser must not take pinches and two-finger drags on the game for page zoom/scroll.
    el.style.touchAction = 'none';
    el.addEventListener('pointerdown', this.onDown);
    addEventListener('pointermove', this.onMove);
    addEventListener('pointerup', this.onUp);
    addEventListener('pointercancel', this.onCancel);
    // Safari's own pinch gesture (it ignores touch-action for page zoom on some versions).
    document.addEventListener('gesturestart', this.stopGesture);
    el.addEventListener('wheel', this.onWheel, { passive: false });
    el.addEventListener('contextmenu', (e) => e.preventDefault());
    addEventListener('keydown', this.onKey);
    addEventListener('keyup', this.onKeyUp);
    addEventListener('blur', this.onBlur);
  }

  dispose(): void {
    this.el.removeEventListener('pointerdown', this.onDown);
    removeEventListener('pointermove', this.onMove);
    removeEventListener('pointerup', this.onUp);
    removeEventListener('pointercancel', this.onCancel);
    document.removeEventListener('gesturestart', this.stopGesture);
    removeEventListener('keydown', this.onKey);
    removeEventListener('keyup', this.onKeyUp);
    removeEventListener('blur', this.onBlur);
    this.pad.dispose();
    this.box.remove();
  }

  private cast(x: number, y: number): void {
    const r = this.el.getBoundingClientRect();
    this.ndc.set(((x - r.left) / r.width) * 2 - 1, -((y - r.top) / r.height) * 2 + 1);
    this.raycaster.setFromCamera(this.ndc, this.game.engine.camera);
  }

  pickAt(x: number, y: number): { entity: ClientEntity | null; ground: THREE.Vector3 | null } {
    this.cast(x, y);
    const id = this.game.views.pick(this.raycaster);
    return { entity: id !== null ? this.game.cw.get(id) ?? null : null, ground: this.game.groundRay(this.raycaster.ray) };
  }

  private readonly onWheel = (e: WheelEvent): void => {
    e.preventDefault();
    // A trackpad pinch arrives as a wheel with Ctrl held, in much smaller steps.
    this.game.cam.zoom(Math.exp(e.deltaY * (e.ctrlKey ? 0.01 : 0.0012)));
  };

  private readonly stopGesture = (e: Event): void => e.preventDefault();

  /** Cancel whatever one pointer had started (a box, a formation drag, a pending click). */
  private abandon(): void {
    this.down = null;
    this.dragging = false;
    this.box.style.display = 'none';
    this.game.overlays.hideFormation();
  }

  /** Two fingers moved: pinch zooms, the point between them drags the map. */
  private twoFinger(prev: [Point, Point], next: [Point, Point]): void {
    const g = this.gesture!;
    const step = twoFingerStep(prev[0], prev[1], next[0], next[1]);
    if (step.zoom !== 1) this.game.cam.zoom(step.zoom);
    g.zoom *= step.zoom;
    g.start ??= { x: (prev[0].x + prev[1].x) / 2, y: (prev[0].y + prev[1].y) / 2 };
    const travel = Math.hypot((next[0].x + next[1].x) / 2 - g.start.x, (next[0].y + next[1].y) / 2 - g.start.y);
    g.travel = Math.max(g.travel, travel);
    if (!g.panning && travel < TOUCH_PAN_PX) return;
    g.panning = true;
    const cam = this.game.engine.camera;
    const down = -cam.getWorldDirection(this.tmpDir).y;
    const m = groundPerPixel(this.game.cam.distance, cam.fov, this.el.clientHeight, down);
    // The ground under the fingers moves with them: the view goes the other way.
    this.game.cam.pan(-step.dx * m.across, step.dy * m.into);
  }

  private readonly tmpDir = new THREE.Vector3();

  private cancelPress(): void {
    if (this.press?.timer) clearTimeout(this.press.timer);
    this.press = null;
  }

  /** A long press: the context menu for what is under the finger, as a right click gives. */
  private longPress(p: NonNullable<Controller['press']>): void {
    p.timer = null;
    if (this.press !== p || this.gesture || !longPressDue(p.at, performance.now(), 0)) return;
    p.fired = true;
    this.abandon();
    navigator.vibrate?.(18);
    if (ui.targeting.value) {
      ui.targeting.value = null;
      this.game.overlays.hideAoe();
      return;
    }
    const hit = this.pickAt(p.x, p.y);
    if (hit.entity) this.contextMenu(hit.entity, p.x, p.y);
    else if (hit.ground) this.treeMenu(hit.ground, p.x, p.y);
  }

  private readonly onDown = (e: PointerEvent): void => {
    ui.context.value = null;
    audio.start();
    if (e.pointerType === 'touch') {
      this.touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (this.touches.size >= 2) {
        this.gesture ??= { start: null, panning: false, at: performance.now(), zoom: 1, travel: 0 };
        this.cancelPress();
        this.abandon();
        return;
      }
      if (this.gesture) return;
      // Held still for LONG_PRESS_MS, one finger is a right click (ROADMAP 7).
      const press = { x: e.clientX, y: e.clientY, at: performance.now(), ts: e.timeStamp, timer: null as ReturnType<typeof setTimeout> | null, fired: false };
      press.timer = setTimeout(() => this.longPress(press), LONG_PRESS_MS);
      this.press = press;
    }
    if (e.button === 1) {
      this.down = { x: e.clientX, y: e.clientY, button: 1, shift: false };
      return;
    }
    this.down = { x: e.clientX, y: e.clientY, button: e.button, shift: e.shiftKey };
    this.dragging = false;
  };

  private readonly onMove = (e: PointerEvent): void => {
    const finger = e.pointerType === 'touch' ? this.touches.get(e.pointerId) : undefined;
    if (finger) {
      const prev = [...this.touches.values()].slice(0, 2).map((p) => ({ ...p })) as [Point, Point];
      finger.x = e.clientX;
      finger.y = e.clientY;
      if (this.press && Math.hypot(e.clientX - this.press.x, e.clientY - this.press.y) >= LONG_PRESS_SLOP) this.cancelPress();
      if (this.gesture) {
        if (this.touches.size >= 2) this.twoFinger(prev, [...this.touches.values()].slice(0, 2) as [Point, Point]);
        return;
      }
    }
    this.pad.active = false;
    this.mouse.x = e.clientX;
    this.mouse.y = e.clientY;
    const d = this.down;
    if (d && d.button === 1) {
      this.game.cam.rotate(-(e.clientX - d.x) * 0.006);
      // Vertical drag tilts the view up to the sky (and the shards in it).
      this.game.cam.tilt(-(e.clientY - d.y) * 0.004);
      d.x = e.clientX;
      d.y = e.clientY;
      return;
    }
    if (d && !this.dragging && Math.hypot(e.clientX - d.x, e.clientY - d.y) > DRAG_PX) this.dragging = true;
    if (d && this.dragging && d.button === 0 && !ui.targeting.value) {
      Object.assign(this.box.style, {
        display: 'block',
        left: `${Math.min(d.x, e.clientX)}px`,
        top: `${Math.min(d.y, e.clientY)}px`,
        width: `${Math.abs(e.clientX - d.x)}px`,
        height: `${Math.abs(e.clientY - d.y)}px`,
      });
    }
    if (d && this.dragging && d.button === 2) {
      const start = this.pickAt(d.x, d.y).ground;
      const end = this.pickAt(e.clientX, e.clientY).ground;
      if (start && end) this.game.overlays.showFormation(this.slots(start, Math.atan2(end.x - start.x, end.z - start.z)), Math.atan2(end.x - start.x, end.z - start.z));
    }
  };

  /** Mirror of the sim's moveGroup slot layout, for the formation ghost. */
  slots(target: THREE.Vector3, facing: number): { x: number; z: number }[] {
    const fx = Math.sin(facing);
    const fz = Math.cos(facing);
    return ui.selection.value.map((_, i) => {
      const [side, back] = formationSlot(this.formation, i);
      return { x: target.x + fz * side - fx * back, z: target.z - fx * side - fz * back };
    });
  }

  private readonly onCancel = (e: PointerEvent): void => {
    this.cancelPress();
    this.touches.delete(e.pointerId);
    if (this.touches.size === 0) this.gesture = null;
    this.abandon();
  };

  private readonly onUp = (e: PointerEvent): void => {
    if (e.pointerType === 'touch' && this.touches.delete(e.pointerId) && this.gesture) {
      // Lifting the fingers after a pinch or pan does nothing else, not even a tap; a quick
      // still two-finger tap toggles pause (ROADMAP 7).
      if (this.touches.size === 0) {
        const g = this.gesture;
        this.gesture = null;
        if (isTwoFingerTap(performance.now() - g.at, g.travel, g.zoom)) this.game.send({ t: 'pause', paused: !ui.paused.value });
      }
      this.abandon();
      return;
    }
    if (e.pointerType === 'touch' && this.press) {
      // A busy main thread can run the timer before a quick lift is handled: the event
      // times say whether the finger was really held.
      const held = e.timeStamp - this.press.ts >= LONG_PRESS_MS;
      const fired = this.press.fired;
      this.cancelPress();
      if (fired && !held) ui.context.value = null;
      else if (fired) {
        // The menu is open; lifting the finger must not also click what is under it.
        this.abandon();
        return;
      }
    }
    const d = this.down;
    this.down = null;
    this.box.style.display = 'none';
    if (!d || d.button === 1) return;
    if (e.target !== this.el && !this.dragging) return;
    if (d.button === 0 && this.dragging && !ui.targeting.value) {
      const r = this.el.getBoundingClientRect();
      const ids = this.game.views.inRect(this.game.engine.camera, d.x - r.left, d.y - r.top, e.clientX - r.left, e.clientY - r.top, r.width, r.height, (x) => x.s.owner === this.game.cw.playerId && !x.s.dead);
      if (ids.length) this.game.select(d.shift ? [...new Set([...ui.selection.value, ...ids])] : ids);
      return;
    }
    if (d.button === 2 && this.dragging) {
      this.game.overlays.hideFormation();
      const start = this.pickAt(d.x, d.y).ground;
      const end = this.pickAt(e.clientX, e.clientY).ground;
      if (start && end) this.game.moveSelection(start.x, start.z, Math.atan2(end.x - start.x, end.z - start.z), d.shift);
      return;
    }
    const hit = this.pickAt(e.clientX, e.clientY);
    if (d.button === 2) {
      if (ui.targeting.value) {
        ui.targeting.value = null;
        this.game.overlays.hideAoe();
      } else if (hit.entity) this.contextMenu(hit.entity, e.clientX, e.clientY);
      else if (hit.ground) this.treeMenu(hit.ground, e.clientX, e.clientY);
      return;
    }
    if (ui.panels.value.has('editor') && ui.editTool.value) return this.editorClick(hit.entity, hit.ground);
    if (ui.targeting.value) return this.resolveTargeting(hit.entity, hit.ground);
    if (hit.entity) return this.defaultAction(hit.entity, d.shift);
    // Shift-click queues the move after the current orders (DESIGN.md §11.2).
    if (hit.ground) this.game.moveSelection(hit.ground.x, hit.ground.z, undefined, d.shift);
  };

  /** F1 editor tools: place, select, move, nav paint (all via dev commands). */
  private editorClick(entity: ClientEntity | null, ground: THREE.Vector3 | null): void {
    const tool = ui.editTool.value!;
    const region = this.game.world.region;
    if (tool.kind === 'select') {
      ui.editSelected.value = entity?.id ?? null;
      return;
    }
    if (!ground) return;
    if (tool.kind === 'place') this.game.send({ t: 'dev', op: { op: 'spawn', kind: tool.type, def: tool.def, x: ground.x, z: ground.z, region } });
    else if (tool.kind === 'move') {
      this.game.send({ t: 'dev', op: { op: 'moveEntity', id: tool.id, x: Math.round(ground.x * 2) / 2, z: Math.round(ground.z * 2) / 2 } });
      ui.editTool.value = { kind: 'select' };
    } else if (tool.kind === 'paint') {
      this.game.send({ t: 'dev', op: { op: 'navPaint', region, x: ground.x, z: ground.z, block: tool.block } });
      const nav = this.game.world.nav;
      const cx = Math.floor(ground.x);
      const cz = Math.floor(ground.z);
      nav.setBlocked(cx, cz, tool.block);
    }
  }

  resolveTargeting(entity: ClientEntity | null, ground: THREE.Vector3 | null): void {
    const tg = ui.targeting.value!;
    if (tg.kind === 'ability') {
      if (tg.target === 'point') {
        const p = ground ?? (entity ? new THREE.Vector3(entity.s.x, 0, entity.s.z) : null);
        if (!p) return;
        this.game.send({ t: 'cast', id: tg.caster, ability: tg.ability, x: p.x, z: p.z });
      } else {
        if (!entity || entity.s.t !== 'actor') return;
        this.game.send({ t: 'cast', id: tg.caster, ability: tg.ability, target: entity.id });
      }
      ui.targeting.value = null;
      this.game.overlays.hideAoe();
      return;
    }
    if (!entity) return;
    this.game.send({ t: 'useWith', id: tg.actor, item: tg.item, target: entity.id });
    ui.targeting.value = null;
  }

  /** Best single action for a click on an entity. */
  defaultAction(e: ClientEntity, shift: boolean): void {
    const me = this.game.cw.playerId;
    const actor = this.game.actorFor(e);
    if (e.s.t === 'actor') {
      if (e.s.owner === me) {
        if (!e.s.dead) this.game.select(shift ? [...new Set([...ui.selection.value, e.id])] : [e.id]);
        return;
      }
      if (e.s.dead) {
        if (e.s.container && actor !== null) this.game.send({ t: 'use', id: actor, target: e.id });
        return;
      }
      if (e.s.hostile) return void this.game.send({ t: 'attack', ids: this.game.selectedAlive(), target: e.id });
      if (e.s.owner) return; // another player's character
      if (actor !== null) this.game.send({ t: 'talk', id: actor, target: e.id });
      return;
    }
    if (actor === null) return;
    if (e.s.t === 'item') this.game.send({ t: 'take', id: actor, item: e.id });
    else this.game.send({ t: 'use', id: actor, target: e.id });
  }

  /** Right-click on a tree: fell it (DESIGN.md §8.1). */
  private treeMenu(ground: THREE.Vector3, x: number, y: number): void {
    const w = this.game.world;
    const i = treeAt(w, ground.x, ground.z, 1.2);
    const actor = this.game.selectedAlive()[0];
    if (i === null || actor === undefined) return;
    const p = w.props[i]!;
    ui.context.value = { x, y, title: t('ui.tree'), actions: [{ label: t('ui.chop'), run: () => this.game.send({ t: 'chop', id: actor, x: p.x, z: p.z }) }] };
  }

  contextMenu(e: ClientEntity, x: number, y: number): void {
    const actor = this.game.actorFor(e);
    const a: ContextAction[] = [];
    const s = e.s;
    const send = this.game.send.bind(this.game);
    const look = (): void => log(this.game.describe(e));
    a.push({ label: t('ui.look'), run: look });
    if (s.t === 'actor') {
      if (s.owner === this.game.cw.playerId) {
        a.push({ label: t('ui.inventory'), run: () => this.game.openInventory(e.id) });
      } else if (!s.dead && s.hostile) a.push({ label: t('ui.attack'), run: () => send({ t: 'attack', ids: this.game.selectedAlive(), target: e.id }) });
      else if (!s.dead && !s.owner) {
        a.push({ label: t('ui.talk'), run: () => actor !== null && send({ t: 'talk', id: actor, target: e.id }) });
        a.push({ label: t('ui.attack'), run: () => send({ t: 'attack', ids: this.game.selectedAlive(), target: e.id }) });
      } else if (s.dead && s.container) a.push({ label: t('ui.loot'), run: () => actor !== null && send({ t: 'use', id: actor, target: e.id }) });
    } else if (s.t === 'item') {
      a.push({ label: t('ui.take'), run: () => actor !== null && send({ t: 'take', id: actor, item: e.id }) });
    } else if (s.t === 'usable') {
      const label = s.usable === 'bed' ? t('ui.rest') : s.container ? t('ui.open') : t('ui.use');
      a.push({ label, run: () => (s.usable === 'bed' ? send({ t: 'rest', at: e.id }) : actor !== null && send({ t: 'use', id: actor, target: e.id })) });
      if (s.locked) a.push({ label: t('ui.pick_lock'), run: () => actor !== null && send({ t: 'pick', id: this.game.bestLockpicker(), target: e.id }) });
      if (s.usable === 'barrel') a.push({ label: t('ui.push'), run: () => actor !== null && send({ t: 'push', id: actor, target: e.id }) });
    }
    if (s.t !== 'actor' || !s.owner) {
      a.push({ label: t('ui.use_with'), run: () => this.game.openInventory(actor ?? undefined, e.id) });
    }
    const name = this.game.nameOf(e);
    ui.context.value = { x, y, title: name, actions: a };
  }

  private readonly onBlur = (): void => this.keys.clear();

  /** Releasing the tactical key ends slow motion when it is set to "hold". */
  private readonly onKeyUp = (e: KeyboardEvent): void => {
    this.keys.delete(e.code);
    if (settings.value.tacticalHold && ui.mode.value === 'remote' && e.code === settings.value.keys.tactical.split('+')[0]) this.game.send({ t: 'tactical', on: false });
  };

  private readonly onKey = (e: KeyboardEvent): void => {
    const tag = (e.target as HTMLElement | null)?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
      if (e.code === 'Escape') (e.target as HTMLElement).blur();
      return;
    }
    if (ui.panels.value.has('keys')) return; // rebinding
    this.keys.add(e.code);
    const a = actionFor(e);
    if (/^Digit[1-6]$/.test(e.code) && !e.ctrlKey && !e.altKey) {
      const party = this.game.cw.party();
      const m = party[Number(e.code.slice(5)) - 1];
      if (m && !m.s.dead) this.game.select(e.shiftKey ? [...new Set([...ui.selection.value, m.id])] : [m.id]);
      return;
    }
    if (!a) return;
    e.preventDefault();
    this.run(a, e.repeat);
  };

  /** Run a bound action (keyboard or gamepad). */
  run(a: string, repeat = false): void {
    switch (a) {
      case 'pause':
        this.game.send({ t: 'pause', paused: !ui.paused.value });
        break;
      case 'inventory':
        if (isOpen('inventory')) togglePanel('inventory', false);
        else this.game.openInventory();
        break;
      case 'journal':
      case 'map':
      case 'abilities':
      case 'help':
      case 'console':
        togglePanel(a);
        break;
      case 'editor':
        if (ui.dev.value) togglePanel('editor');
        break;
      case 'menu':
        if (ui.targeting.value) ui.targeting.value = null;
        else if (ui.context.value) ui.context.value = null;
        else if (ui.dialogue.value) this.game.send({ t: 'say', bye: true });
        else if (ui.shop.value) ui.shop.value = null;
        else if (ui.craft.value) ui.craft.value = null;
        else if (ui.openContainers.value.length) for (const c of ui.openContainers.value) this.game.closeContainer(c);
        else if (ui.panels.value.size) ui.panels.value = new Set();
        else togglePanel('menu', true);
        break;
      case 'highlight':
        this.game.highlight = !this.game.highlight;
        break;
      case 'selectAll':
        this.game.select(this.game.cw.party().filter((p) => !p.s.dead).map((p) => p.id));
        break;
      case 'navDebug':
        this.game.overlays.toggleNav();
        break;
      case 'recenter':
        this.game.recenter();
        break;
      case 'tactical':
        if (ui.mode.value !== 'remote' || repeat) break;
        this.game.send({ t: 'tactical', on: settings.value.tacticalHold ? true : ui.speed.value === 1 });
        break;
      default:
        break;
    }
  }

  /** Per-frame: keyboard pan/rotate, hover text, targeting preview. */
  update(dt: number): void {
    this.pad.update(dt);
    // A gamepad in use owns the hover and the cursor (soft lock, see gamepad.ts).
    if (this.pad.active) return;
    const k = settings.value.keys;
    const pan = this.game.cam.panSpeed * dt;
    if (this.keys.has(k.panUp)) this.game.cam.pan(0, pan);
    if (this.keys.has(k.panDown)) this.game.cam.pan(0, -pan);
    if (this.keys.has(k.panLeft) && !this.keys.has('ControlLeft')) this.game.cam.pan(-pan, 0);
    if (this.keys.has(k.panRight)) this.game.cam.pan(pan, 0);
    if (this.keys.has(k.rotateLeft)) this.game.cam.rotate(dt * 1.8);
    if (this.keys.has(k.rotateRight)) this.game.cam.rotate(-dt * 1.8);

    const overUi = (document.elementFromPoint(this.mouse.x, this.mouse.y) as HTMLElement | null)?.closest('.ui-panel, .ui-bar, .ctx-menu, .dialogue, .party-bar, .hud-top');
    if (overUi) {
      this.game.views.hovered = null;
      ui.hover.value = null;
      return;
    }
    const hit = this.pickAt(this.mouse.x, this.mouse.y);
    this.ground = hit.ground;
    this.game.views.hovered = hit.entity?.id ?? null;
    const tg = ui.targeting.value;
    if (tg?.kind === 'ability' && tg.target === 'point' && hit.ground) this.game.overlays.showAoe(hit.ground.x, hit.ground.z, tg.radius, true);
    else this.game.overlays.hideAoe();
    if (hit.entity) {
      const e = hit.entity;
      let sub: string | undefined;
      if (e.s.t === 'actor' && !e.s.dead && e.s.activity && !e.s.owner) sub = t(`activity.${e.s.activity}`);
      if (e.s.t === 'item' && (e.s.qty ?? 1) > 1) sub = `× ${e.s.qty}`;
      if (e.s.t === 'usable' && e.s.locked) sub = t('msg.locked');
      ui.hover.value = { text: this.game.nameOf(e), sub, x: this.mouse.x, y: this.mouse.y, hostile: !!e.s.hostile && !e.s.dead };
      this.el.style.cursor = tg ? 'crosshair' : e.s.hostile && !e.s.dead ? 'crosshair' : 'pointer';
    } else {
      ui.hover.value = null;
      this.el.style.cursor = tg ? 'crosshair' : 'default';
    }
  }
}

