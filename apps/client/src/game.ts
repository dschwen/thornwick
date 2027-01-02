import { endingOf } from './state/ending';
import { markFarCaster } from './render/layers';
import * as THREE from 'three/webgpu';
import { activeRegionDef, applyFelled, buildRegion, PROTOCOL_VERSION, type CutsceneShot, type LeaderBuild, weatherAt, type Building, type Command, type EntityState, type GameEvent, type ServerMsg, type StaticWorld } from '@world/shared';
import { audio } from './audio/audio';
import { ambienceMix, bossIn, FOOTSTEP, STINGERS, strideSeconds, surfaceAt as groundSurface, themeFor } from './audio/themes';
import { bundle, db } from './content';
import { itemName, locale, t, tl } from './i18n';
import { Controller } from './input/controller';
import type { Transport } from './net/transport';
import { surfaceAt, TacticalCamera } from './render/camera';
import { playOnce } from './render/characters';
import { Engine } from './render/engine';
import { crystals, EntityViews } from './render/entities';
import { Fx, Overlays } from './render/fx';
import { Props } from './render/props';
import { raycastTerrain, TerrainView } from './render/terrain';
import { makeGrass, type GrassField } from './render/grass';
import { Rain } from './render/weather';
import { InteriorProbe } from './render/probe';
import { CutscenePlayer } from './cutscene';
import { ShardSky } from './render/sky';
import { FogView } from './render/shroud';
import { VoyageFlight } from './render/voyage';
import { writeSave } from './saves';
import { autoPauseOptions, settings, type Quality } from './settings';
import { isMobile, qualityCeiling, startingQuality } from './mobile';
import { ClientWorld, type ClientEntity } from './state/clientWorld';
import { log, toast, togglePanel, ui } from './state/store';

interface Floating {
  el: HTMLElement;
  pos: THREE.Vector3;
  follow?: number;
  until: number;
  rise: number;
  born: number;
}

/** How far past explored ground the view may be panned (DESIGN.md §15.1). */
const FOG_LEASH = 12;
/** `?fog=0` shows the whole world (debugging). */
const FOG_ENABLED = typeof location === 'undefined' || new URLSearchParams(location.search).get('fog') !== '0';

/**
 * One play session: connects a transport to the client mirror, renders the region
 * the party is in, turns events into feedback (log, numbers, bubbles, sound) and
 * exposes helpers the controller and UI use to issue commands.
 */
/** The tactical camera's field of view (degrees); cutscenes narrow it and put it back. */
const BASE_FOV = 40;

export class Game {
  readonly cw = new ClientWorld();
  readonly regions = new Map<string, StaticWorld>();
  world!: StaticWorld;
  cam!: TacticalCamera;
  views!: EntityViews;
  fx!: Fx;
  overlays!: Overlays;
  controller!: Controller;
  highlight = false;
  private scene: { terrain: TerrainView; props: Props; grass: GrassField } | null = null;
  /** The other shards across the sky. */
  private shardSky: ShardSky | null = null;
  private probe: InteriorProbe | null = null;
  /** Replicated flags as of the last journal (region states, story events). */
  private flags: Record<string, unknown> = {};
  private cutscene: CutscenePlayer | null = null;
  /** A region whose state changed under us: rebuilt when the cutscene ends. */
  private rebuildRegion: string | null = null;
  /** A skyship crossing in progress (render/voyage.ts) and the destination being prepared for it. */
  private voyage: { flight: VoyageFlight; to: string; from: string; prepared: { world: StaticWorld; terrain: TerrainView; props: Props; grass: GrassField } | null; swapped: boolean; leftOrigin: boolean } | null = null;
  private readonly hiddenShards = new Set<string>();
  private clockShown = -1;
  private rain: Rain | null = null;
  private static readonly RAIN_DENSITY: Record<Quality, number> = { low: 0.2, medium: 0.45, high: 0.75, ultra: 1 };
  private readonly floating: Floating[] = [];
  private readonly labels = new Map<number, HTMLElement>();
  private readonly layer: HTMLDivElement;
  private last = performance.now();
  private running = true;
  private fogTimer = 0;
  /** Fog of war (DESIGN.md §15.1): explored grids from the server, what is in sight now. */
  readonly fog: FogView;
  /** The character that led the last move order: the view follows and recentres on it. */
  lastMoved: number | null = null;
  private benchFrames: number[] = [];
  private welcome: Extract<ServerMsg, { t: 'welcome' }> | null = null;
  private readonly tmp = new THREE.Vector3();
  private readonly tmpSun = new THREE.Vector3();
  private readonly arrivalCam = new THREE.PerspectiveCamera();
  private readonly tmpCentre = new THREE.Vector3();
  private saveName = '';

  constructor(
    readonly engine: Engine,
    readonly transport: Transport,
    readonly opts: { name: string; token?: string; saveId?: string; saveName?: string; build?: LeaderBuild },
  ) {
    this.fog = new FogView((tex, extent) => engine.setFogMap(tex, extent));
    this.layer = document.createElement('div');
    this.layer.className = 'world-ui';
    document.body.appendChild(this.layer);
    this.saveName = opts.saveName ?? opts.name;
    ui.mode.value = transport.kind;
    transport.onMessage((m) => this.onMessage(m));
    transport.onClose((reason) => {
      ui.error.value = reason;
    });
    transport.send({ t: 'hello', protocol: PROTOCOL_VERSION, name: opts.name, token: opts.token, locale: locale.value, binary: true, ...(opts.build ? { build: opts.build } : {}) });
    this.cw.onRemove = (e) => {
      this.labels.get(e.id)?.remove();
      this.labels.delete(e.id);
    };
  }

  // ------------------------------------------------------------------ messages

  private onMessage(m: ServerMsg): void {
    switch (m.t) {
      case 'welcome':
        return this.onWelcome(m);
      case 'snap': {
        this.cw.apply(m, performance.now());
        // Signals re-render the HUD: write them only when what they show changes
        // (the clock shows whole minutes; arrays arrive fresh in every snapshot).
        if (!this.voyage) this.publishClock(m.minutes);
        if (ui.paused.value !== m.paused) ui.paused.value = m.paused;
        if (ui.speed.value !== m.speed) ui.speed.value = m.speed;
        if (JSON.stringify(ui.players.value) !== JSON.stringify(m.players)) ui.players.value = m.players;
        if (JSON.stringify(ui.pauseVotes.value) !== JSON.stringify(m.pauseVotes)) ui.pauseVotes.value = m.pauseVotes;
        if (ui.combat.value !== m.combat) {
          ui.combat.value = m.combat;
          audio.setState({ combat: m.combat });
        }
        if (m.ents.length || m.gone.length) {
          ui.version.value = this.cw.version;
          this.checkRegion();
          this.views?.sync();
          const sel = ui.selection.value.filter((id) => this.cw.get(id)?.s.dead === false);
          if (sel.length !== ui.selection.value.length) this.select(sel.length ? sel : this.cw.party().filter((p) => !p.s.dead).slice(0, 1).map((p) => p.id));
        }
        for (const ev of m.ev) this.onEvent(ev);
        if (m.full && ui.phase.value !== 'game') this.enterGame();
        return;
      }
      case 'dialogue': {
        const hist = [...ui.dialogueHistory.value];
        if (!ui.dialogue.value || ui.dialogue.value.npc !== m.npc) hist.length = 0;
        for (const l of m.lines) hist.push({ who: 'npc', text: l });
        if (m.lines.length) audio.play('murmur');
        ui.dialogueHistory.value = hist.slice(-40);
        ui.dialogue.value = m.ended && !m.lines.length ? null : m;
        if (m.ended && m.lines.length) setTimeout(() => ui.dialogue.value?.ended && (ui.dialogue.value = null), 4000);
        return;
      }
      case 'shop':
        ui.shop.value = m;
        return;
      case 'craft':
        ui.craft.value = m;
        return;
      case 'fog':
        this.fog.receive(m);
        ui.explored.value++;
        return;
      case 'journal': {
        const before = new Map(ui.journal.value.quests.map((q) => [q.id, q.stage]));
        const hadFlags = Object.keys(ui.journal.value.flags).length > 0;
        const wasFallen = !!ui.journal.value.flags.ending_fallen;
        ui.journal.value = m;
        // The ending screen (ROADMAP 1): when the epilogue ends while playing, and whenever
        // a world where Far Lantern fell is entered (that ending leaves only a reload).
        const epi = m.quests.find((q) => q.id === 'q_epilogue');
        if (epi?.stage === 100 && before.size && before.get('q_epilogue') !== 100) ui.ending.value = endingOf(m.flags);
        if (m.flags.ending_fallen && (!wasFallen || !hadFlags)) ui.ending.value = 'fallen';
        this.applyFlags(m.flags);
        crystals.restored = Object.keys(m.flags).some((k) => k.startsWith('crystal_') && k.endsWith('_restored'));
        // A quest finished gets its stinger (ROADMAP 6); any other stage change the chime.
        const moved = m.quests.filter((q) => before.get(q.id) !== q.stage);
        if (moved.length && before.size) audio.play(moved.some((q) => q.complete) ? STINGERS.questDone : 'quest');
        return;
      }
      case 'cutscene': {
        const def = bundle.cutscenes.find((c) => c.id === m.id);
        if (!def) return;
        this.cutscene = new CutscenePlayer(def, (event) => {
          const v = this.flags[`event_${event}`];
          const ev = bundle.events.find((e) => e.id === event);
          return typeof v === 'number' && ev ? v + ev.delay : null;
        });
        ui.cutscene.value = { text: null, speaker: null, black: 1, flash: 0, skippable: def.skippable };
        // The reveal stinger opens every cutscene (ROADMAP 6).
        audio.play(STINGERS.reveal);
        // Solo: the world waits while you watch.
        if (ui.mode.value === 'local') this.send({ t: 'pause', paused: true });
        return;
      }
      case 'opened':
        if (!ui.openContainers.value.includes(m.container)) ui.openContainers.value = [...ui.openContainers.value, m.container];
        return;
      case 'partyFile': {
        const names = this.cw.party().map((p) => p.s.name ?? '').filter(Boolean);
        const a = document.createElement('a');
        a.href = URL.createObjectURL(new Blob([m.data], { type: 'application/json' }));
        a.download = `party-${(names[0] ?? 'party').toLowerCase().replace(/[^a-z0-9]+/g, '-')}.json`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 1000);
        return;
      }
      case 'save':
        if (this.saveWaiter) {
          this.saveWaiter(m.data);
          this.saveWaiter = null;
        } else void this.storeSave(m.data);
        return;
      case 'export':
        ui.exportData.value = { region: m.region, data: m.data };
        return;
      case 'error':
        ui.error.value = m.message;
        return;
    }
  }

  private onWelcome(m: Extract<ServerMsg, { t: 'welcome' }>): void {
    this.welcome = m;
    this.cw.playerId = m.playerId;
    this.cw.tickRate = m.tickRate;
    ui.dev.value = m.dev;
    ui.world.value = m.world;
    if (m.protocol !== PROTOCOL_VERSION) ui.error.value = `Protocol mismatch (${m.protocol} vs ${PROTOCOL_VERSION})`;
    if (m.contentHash !== db.hash) ui.error.value = t('ui.disconnected') + ` — content ${m.contentHash} ≠ ${db.hash}. Reload the page.`;
    // Anonymous world tokens only; an account's session token is kept by session.ts.
    if (m.token?.startsWith('v1.')) localStorage.setItem(`token:${m.world}`, m.token);
    ui.loadingText.value = t('ui.building_world');
    // Static worlds are rebuilt locally from seed + content, on first visit (region()).
    this.regions.clear();
    this.flags = {};
    for (const [r, s] of Object.entries(m.regionStates ?? {})) this.flags[`region_${r}`] = s;
  }

  /**
   * New replicated flags: the cosmos follows story events and restored crystals, and a
   * region that changed state is rebuilt (after any cutscene) from its new definition.
   */
  /** Distance walked since each creature's last footstep, by entity id (ROADMAP 6). */
  private readonly strides = new Map<number, { x: number; z: number; t: number }>();

  /** Footsteps by surface for creatures walking near the view focus (ROADMAP 6). */
  private footsteps(dt: number): void {
    const w = this.world;
    if (!w || this.voyage || ui.cutscene.value) return;
    const f = this.cam.focus;
    const seen = new Set<number>();
    for (const e of this.cw.entities.values()) {
      const st = e.s;
      if (st.t !== 'actor' || st.dead || st.x === undefined || st.z === undefined || st.region !== w.region) continue;
      if (Math.hypot(st.x - f.x, st.z - f.z) > 14) continue;
      seen.add(e.id);
      const prev = this.strides.get(e.id);
      if (!prev) {
        this.strides.set(e.id, { x: st.x, z: st.z, t: 0 });
        continue;
      }
      const d = Math.hypot(st.x - prev.x, st.z - prev.z);
      prev.x = st.x;
      prev.z = st.z;
      if (d > 3) continue; // a teleport, not a step
      const speed = d / Math.max(dt, 1e-3);
      prev.t += dt;
      if (speed < 0.3 || prev.t < strideSeconds(speed)) continue;
      prev.t = 0;
      // An upper floor (a loft, a gallery) is boards whatever the ground below.
      audio.play(FOOTSTEP[(st.lv ?? 0) > 0 ? 'wood' : groundSurface(w, st.x, st.z)], st.x, st.z);
    }
    for (const id of this.strides.keys()) if (!seen.has(id)) this.strides.delete(id);
  }

  /** The boss whose motif plays, if one stands within 40 m of the focus (ROADMAP 6). */
  private bossNear(f: { x: number; z: number }): string | null {
    const defs: string[] = [];
    for (const e of this.cw.entities.values()) if (!e.s.dead && e.s.def && Math.hypot((e.s.x ?? 1e9) - f.x, (e.s.z ?? 1e9) - f.z) < 40) defs.push(e.s.def);
    return bossIn(defs);
  }

  /** Harbour, forge, crowd and ice-wind levels at the focus (ROADMAP 6). */
  private ambienceAt(f: { x: number; z: number }, town: boolean): ReturnType<typeof ambienceMix> {
    const w = this.world!;
    let dock = Infinity;
    let forge = Infinity;
    for (const s of w.sites) if (s.id === 'dock' || s.id.endsWith('_dock')) dock = Math.min(dock, Math.hypot(s.x - f.x, s.z - f.z));
    for (const e of this.cw.entities.values()) {
      const d = Math.hypot((e.s.x ?? 1e9) - f.x, (e.s.z ?? 1e9) - f.z);
      if (e.s.def === 'pier' || e.s.def === 'skyship') dock = Math.min(dock, d);
      else if (e.s.def === 'forge') forge = Math.min(forge, d);
    }
    const state = (w.def as { state?: string }).state;
    return ambienceMix({
      outdoor: w.def.kind !== 'dungeon' && !this.insideBuilding,
      climate: w.def.climate,
      town,
      ruined: state === 'ruin' || state === 'fallen',
      dock,
      forge,
      night: this.engine.daylight < 0.3,
      wind: this.engine.weather.wind,
    });
  }

  private applyFlags(flags: Record<string, unknown>): void {
    const changed = new Set<string>();
    for (const k of new Set([...Object.keys(flags), ...Object.keys(this.flags)]))
      if (k.startsWith('region_') && flags[k] !== this.flags[k]) changed.add(k.slice(7));
    this.flags = { ...flags };
    db.cosmos.syncFlags(flags);
    // Felled trees (DESIGN.md §8.1): patch the built static worlds and the scene.
    for (const [id, w] of this.regions) {
      const felled = applyFelled(w, flags);
      if (id === this.world?.region) for (const i of felled) this.scene?.props.fell(i);
    }
    const states: Record<string, string> = {};
    for (const [k, v] of Object.entries(flags)) if (k.startsWith('region_') && typeof v === 'string') states[k.slice(7)] = v;
    if (this.shardSky) this.shardSky.states = states;
    for (const id of changed) {
      this.regions.delete(id);
      if (this.scene && this.world.region === id) this.rebuildRegion = id;
    }
    if (this.rebuildRegion && !this.cutscene) this.finishRebuild();
  }

  private finishRebuild(): void {
    const id = this.rebuildRegion;
    this.rebuildRegion = null;
    if (id && this.scene && this.world.region === id && !this.voyage) this.setRegion(id);
  }

  /**
   * A region's static world, built on first use from seed + content and verified
   * against the server's hash (DESIGN.md §6.3). Shards you have not visited are
   * never built: the sky shows their baked proxies.
   */
  region(id: string): StaticWorld {
    let w = this.regions.get(id);
    if (w) return w;
    const def = activeRegionDef(db, id, this.flags);
    if (!def) throw new Error(`Unknown region ${id}`);
    w = buildRegion(def, this.seed, bundle.manifests);
    applyFelled(w, this.flags);
    // The welcome's hashes hold for the states regions were in then.
    const sameState = (this.welcome?.regionStates?.[id] ?? undefined) === (typeof this.flags[`region_${id}`] === 'string' ? this.flags[`region_${id}`] : undefined);
    const expect = sameState ? this.welcome?.regionHashes[id] : undefined;
    if (expect && expect !== w.hash) ui.error.value = `Region ${id} mismatch (${w.hash} vs ${expect})`;
    this.regions.set(id, w);
    return w;
  }

  private enterGame(): void {
    const party = this.cw.party();
    const region = party[0]?.s.region ?? bundle.startRegion;
    this.setRegion(region);
    const lead = party[0];
    if (lead) this.cam.jumpTo(lead.s.x ?? 0, lead.s.z ?? 0);
    this.select(party.filter((p) => !p.s.dead).map((p) => p.id));
    this.controller = new Controller(this, this.engine.renderer.domElement);
    ui.phase.value = 'game';
    ui.backend.value = this.engine.backendName;
    this.applyQuality();
    audio.start();
    audio.applySettings(settings.value);
    this.send({ t: 'options', autoPause: autoPauseOptions() });
    log(t('msg.intro'), 'quest');
    log(t('ui.help_hint'), 'system');
    requestAnimationFrame(this.frame);
  }

  private onEvent(ev: GameEvent): void {
    const region = this.world?.region;
    const inRegion = 'region' in ev && ev.region === region;
    switch (ev.k) {
      case 'voyage':
        if (ev.player === this.cw.playerId) this.beginVoyage(ev);
        break;
      case 'hit': {
        if (inRegion) this.floatText(ev.dst, `${ev.dmg}${ev.crit ? '!' : ''}`, ev.crit ? 'fnum crit' : this.isMine(ev.dst) ? 'fnum hurt' : 'fnum dmg');
        const src = this.cw.get(ev.src);
        const dst = this.cw.get(ev.dst);
        if (src && dst && (this.isMine(ev.src) || this.isMine(ev.dst))) log(`${this.nameOf(src)} → ${this.nameOf(dst)}: ${ev.dmg}${ev.crit ? ' (crit)' : ''}`, 'combat');
        const v = this.views?.views.get(ev.dst);
        if (v?.rig && !v.e.s.dead) playOnce(v.rig, 'hit');
        break;
      }
      case 'miss':
        if (inRegion) this.floatText(ev.dst, t('ui.miss'), 'fnum miss');
        if (inRegion) audio.play('miss', this.cw.get(ev.dst)?.s.x, this.cw.get(ev.dst)?.s.z);
        break;
      case 'heal':
        if (inRegion) this.floatText(ev.dst, `+${ev.amt}`, 'fnum heal');
        if (inRegion) audio.play('heal', this.cw.get(ev.dst)?.s.x, this.cw.get(ev.dst)?.s.z);
        break;
      case 'fx':
        if (inRegion) this.fx.play(ev.fx, ev.from, ev.to, ev.radius);
        if (ev.fx === 'bell') audio.play('bell');
        break;
      case 'say': {
        const e = this.cw.get(ev.id);
        const text = ev.raw ? ev.text : tl({ key: ev.text });
        if (inRegion) this.bubble(ev.id, text);
        if (e && !ev.raw) log(`${this.nameOf(e)}: ${text}`, 'say');
        break;
      }
      case 'death': {
        const e = this.cw.get(ev.id);
        if (e) log(t(e.s.owner ? 'msg.downed' : 'msg.slain', { name: this.nameOf(e) }), 'combat');
        if (inRegion) audio.play('death', e?.s.x, e?.s.z);
        break;
      }
      case 'sound':
        if (inRegion) audio.play(ev.s, ev.x, ev.z);
        break;
      case 'msg': {
        const text = tl(ev.text);
        const k = ev.text.key;
        log(text, k.startsWith('msg.quest') ? 'quest' : k === 'msg.received' ? 'loot' : 'info');
        if (k.startsWith('msg.quest') || k === 'msg.learned' || k === 'msg.party_defeated' || k === 'msg.rested' || k.startsWith('item.') || k.startsWith('sign.')) toast(text);
        if (k === 'msg.received') audio.play('pickup');
        break;
      }
      case 'level': {
        const e = this.cw.get(ev.id);
        if (e) toast(`${this.nameOf(e)} — ${t('ui.level')} ${ev.level}`);
        audio.play('level');
        break;
      }
      case 'sighted':
        audio.play('alert');
        if (settings.value.autoPause) toast(t('msg.enemies'));
        break;
      case 'rested':
        toast(t('msg.rested'));
        break;
    }
  }

  private isMine(id: number): boolean {
    return this.cw.get(id)?.s.owner === this.cw.playerId;
  }

  private saveWaiter: ((data: string) => void) | null = null;

  /** The local world as save data, without writing a save slot (open to co-op). */
  saveData(): Promise<string> {
    return new Promise((resolve) => {
      this.saveWaiter = resolve;
      this.send({ t: 'save' });
    });
  }

  private async storeSave(data: string): Promise<void> {
    const party = this.cw.party().map((p) => p.s.name ?? '');
    const id = this.opts.saveId ?? `save-${Date.now()}`;
    await writeSave({ id, name: this.saveName || party[0] || 'Save', minutes: this.cw.minutes, party }, data);
    toast(t('ui.saved'));
  }

  // ------------------------------------------------------------------ regions & scene

  private checkRegion(): void {
    if (!this.world || this.voyage) return;
    const lead = this.cw.party().find((p) => !p.s.dead) ?? this.cw.party()[0];
    const r = lead?.s.region;
    if (r && r !== this.world.region && db.regions.has(r)) {
      this.setRegion(r);
      this.cam.jumpTo(lead.s.x ?? 0, lead.s.z ?? 0);
      for (const c of ui.openContainers.value) this.closeContainer(c);
    }
  }

  setRegion(id: string, prepared?: { terrain: TerrainView; props: Props; grass: GrassField }): void {
    const world = this.region(id);
    this.world = world;
    ui.region.value = id;
    const scene = this.engine.scene;
    this.dropScene();
    const terrain = prepared?.terrain ?? new TerrainView(world);
    const props = prepared?.props ?? new Props(world, this.engine.renderer);
    const grass = prepared?.grass ?? makeGrass(world, this.engine.profile.grass, this.engine.renderer);
    scene.add(terrain, props.group, grass.group);
    // Terrain and props never move: compute their world matrices once, not every frame.
    for (const g of [terrain, props.group]) {
      g.updateMatrixWorld(true);
      g.traverse((o) => {
        o.matrixAutoUpdate = false;
        o.matrixWorldAutoUpdate = false;
        markFarCaster(o);
      });
    }
    this.scene = { terrain, props, grass };
    // Point-light shadows redraw only when someone walks or fights near the light (§20).
    this.engine.movingNear = (x, z, r) => {
      const r2 = (r + 1) ** 2;
      for (const e of this.cw.entities.values()) {
        const st = e.s;
        if (st.t !== 'actor' || (!st.moving && st.activity !== 'fighting') || st.x === undefined || st.z === undefined) continue;
        if ((st.x - x) ** 2 + (st.z - z) ** 2 < r2) return true;
      }
      return false;
    };
    if (!this.views) {
      this.views = new EntityViews(this.cw, world);
      this.fx = new Fx(world);
      this.overlays = new Overlays(world);
      this.cam = new TacticalCamera(world);
      // Fog of war: the view stays near explored ground; creatures show only in sight,
      // everything else once its ground has been explored (own parties always).
      this.cam.allowed = (x, z) => !FOG_ENABLED || this.fog.nearExplored(x, z, FOG_LEASH);
      this.views.hide = (e) => {
        if (!FOG_ENABLED || e.s.owner || e.s.x === undefined) return false;
        return e.s.t === 'actor' ? !this.fog.visible(e.s.x, e.s.z ?? 0) : !this.fog.explored(e.s.x, e.s.z ?? 0);
      };
      scene.add(this.views.group, this.fx.group, this.overlays.group);
    } else {
      this.views.setWorld(world);
      this.fx.setWorld(world);
      this.overlays.setWorld(world);
      this.cam.setWorld(world);
    }
    this.views.sync();
    if (!this.rain) {
      this.rain = new Rain(5000);
      scene.add(this.rain.group);
      this.engine.onLightning = () => {
        // Thunder follows the flash by a second or two.
        setTimeout(() => audio.play('thunder'), 600 + Math.random() * 1800);
      };
    }
    this.engine.indoor = world.def.kind === 'dungeon';
    this.engine.setLightSpots(world.lights);
    audio.setState({ ambience: world.def.ambience, music: world.def.music });
    audio.setTheme(themeFor(world.def, (world.def as { state?: string }).state ?? null));
    this.engine.setGrade(db.bundle.grades.find((g) => g.id === (world.def.grade ?? (world.def.kind === 'dungeon' ? 'crypt' : 'village'))));
    this.fog.setWorld(world);
  }

  /** Take the current region's terrain, props and grass out of the scene. */
  private dropScene(): void {
    if (!this.scene) return;
    this.engine.scene.remove(this.scene.terrain, this.scene.props.group, this.scene.grass.group);
    this.scene.terrain.dispose();
    this.scene = null;
  }

  // ------------------------------------------------------------------ skyship voyages

  private beginVoyage(ev: Extract<GameEvent, { k: 'voyage' }>): void {
    const route = db.routes.get(ev.route);
    const cosmos = db.cosmos;
    const fromShard = cosmos.shardOf(ev.from);
    const toShard = cosmos.shardOf(ev.to);
    if (!route || !fromShard || !toShard || !this.world || this.voyage) return;
    const from = this.region(ev.from);
    const centre = (size: number): THREE.Vector3 => new THREE.Vector3(size / 2, 0, size / 2);
    const toDef = db.regions.get(ev.to)!;
    const proxy = bundle.proxies[toShard];
    const flight = new VoyageFlight(
      {
        route,
        fromShard,
        toShard,
        fromCentre: centre(from.terrain.size),
        toCentre: centre(toDef.size),
        fromGround: surfaceAt(from, route.from.x, route.from.z),
        // The destination is not built yet: its dock height comes from the proxy's rim.
        toGround: proxy ? proxy.heights[proxy.heights.length - 1]! : 2,
        departed: ev.departed,
        arrived: ev.arrived,
      },
      cosmos,
    );
    flight.begin(this.engine.camera);
    this.voyage = { flight, to: ev.to, from: ev.from, prepared: null, swapped: false, leftOrigin: false };
    this.engine.scene.add(flight.ship.group);
    this.views.group.visible = false;
    this.overlays.group.visible = false;
    for (const c of ui.openContainers.value) this.closeContainer(c);
    audio.play('portal');
    void this.prepareDestination(ev.to);
  }

  /** Build the destination's static world and scene a piece per frame while the ship flies. */
  private async prepareDestination(id: string): Promise<void> {
    const frame = (): Promise<void> => new Promise((r) => requestAnimationFrame(() => r()));
    await frame();
    const world = this.region(id);
    await frame();
    const terrain = new TerrainView(world);
    await frame();
    const props = new Props(world, this.engine.renderer);
    await frame();
    const grass = makeGrass(world, this.engine.profile.grass, this.engine.renderer);
    await frame();
    if (!this.voyage || this.voyage.to !== id) return;
    this.voyage.prepared = { world, terrain, props, grass };
    this.voyage.flight.ready = true;
  }

  /** Per frame during a voyage: fly, swap shards, and hand back to the party at the end. Returns the game minutes to show. */
  private updateVoyage(dt: number): number {
    const v = this.voyage!;
    const f = v.flight;
    // After the swap, the tactical camera waits over the party at the dock for the hand-back.
    if (v.swapped) this.cam.update(dt, this.arrivalCam);
    f.update(dt, this.engine.camera, v.swapped ? this.arrivalCam : undefined);
    this.engine.setShadowFocus(f.position);
    // Once out over the void, the origin shard becomes a proxy like any other.
    if (!v.leftOrigin && f.t > 0.18) {
      v.leftOrigin = true;
      this.dropScene();
    }
    // Close to the destination: swap its full scene in where its proxy was.
    if (!v.swapped && v.prepared && f.t >= 0.7) {
      v.swapped = true;
      this.setRegion(v.to, v.prepared);
      const lead = this.cw.party().find((p) => p.s.region === v.to);
      if (lead) this.cam.jumpTo(lead.s.x ?? 0, lead.s.z ?? 0);
      this.arrivalCam.aspect = this.engine.camera.aspect;
      this.views.group.visible = false;
      this.overlays.group.visible = false;
    }
    if (f.done && v.swapped) {
      this.engine.scene.remove(f.ship.group);
      this.voyage = null;
      this.views.group.visible = true;
      this.overlays.group.visible = true;
      this.checkRegion();
    }
    return f.minutes;
  }

  groundRay(ray: THREE.Ray): THREE.Vector3 | null {
    // On an upper level, clicks land on its floor where it has one (DESIGN.md §8.6).
    const lv = this.viewerLevel();
    const level = lv ? this.world.levels.find((l) => l.id === lv) : undefined;
    if (level && Math.abs(ray.direction.y) > 1e-4) {
      const d = (level.y - ray.origin.y) / ray.direction.y;
      if (d > 0) {
        const p = ray.at(d, new THREE.Vector3());
        if (level.cells.some((c) => c.x === Math.floor(p.x) && c.z === Math.floor(p.z))) return p;
      }
    }
    return raycastTerrain(this.world, ray);
  }

  /** Level the party leader stands on in this region (0 = ground). */
  viewerLevel(): number {
    const lead = this.cw.party().find((p) => !p.s.dead && p.s.region === this.world?.region);
    return lead?.s.lv ?? 0;
  }

  /** Upper levels to hide: the party is below them, inside their building. */
  private hiddenLevels(): Set<number> {
    const out = new Set<number>();
    const lv = this.viewerLevel();
    for (const l of this.world.levels) {
      const b = this.world.buildings.find((x) => x.id === l.building);
      if (lv < l.id && b && this.insideBuilding(b)) out.add(l.id);
    }
    return out;
  }

  applyQuality(): void {
    const q = settings.value.quality;
    const chosen: Quality = q === 'auto' ? ((localStorage.getItem('autoQuality') as Quality | null) ?? startingQuality(this.engine.backendName, isMobile())) : q;
    const url = new URLSearchParams(location.search).get('quality') as Quality | null;
    const final = url ?? chosen;
    if (final !== this.engine.quality || !ui.quality.value) {
      this.engine.setQuality(final);
      ui.quality.value = final;
      if (this.scene) {
        this.engine.scene.remove(this.scene.grass.group);
        this.scene.grass = makeGrass(this.world, this.engine.profile.grass, this.engine.renderer);
        this.engine.scene.add(this.scene.grass.group);
      }
    }
    if (q === 'auto' && !url && !localStorage.getItem('autoQuality')) this.benchFrames = [];
  }

  /**
   * Auto quality (DESIGN.md §10.7): 3 s of play after a 0.5 s warm-up, timed by the clock
   * (at least 10 frames), then step down a tier if the frame rate is poor.
   */
  private benchmark(dt: number): void {
    if (settings.value.quality !== 'auto' || localStorage.getItem('autoQuality') || new URLSearchParams(location.search).has('quality')) return;
    this.benchFrames.push(dt);
    let warm = 0;
    let i0 = 0;
    while (i0 < this.benchFrames.length && warm < 0.5) warm += this.benchFrames[i0++]!;
    const timed = this.benchFrames.slice(i0);
    const secs = timed.reduce((a, b) => a + b, 0);
    if (secs < 3 || timed.length < 10) return;
    const fps = timed.length / secs;
    const order: Quality[] = ['low', 'medium', 'high', 'ultra'];
    let i = order.indexOf(this.engine.quality);
    if (fps < 24) i = 0;
    else if (fps < 40) i = Math.max(0, i - 1);
    else if (fps > 90 && i < 3 && this.engine.backendName === 'WebGPU') i++;
    // A phone or tablet may earn medium, never more (ROADMAP 7).
    else if (fps > 50 && isMobile() && i === 0) i = 1;
    i = Math.min(i, order.indexOf(qualityCeiling(isMobile())));
    localStorage.setItem('autoQuality', order[i]!);
    this.benchFrames = [];
    this.applyQuality();
  }

  // ------------------------------------------------------------------ helpers for UI / controller

  send(cmd: Command): void {
    if (this.transport.kind === 'replay') return;
    this.transport.send({ t: 'cmd', cmd });
  }

  select(ids: number[]): void {
    ui.selection.value = ids;
    if (this.views) this.views.selected = new Set(ids);
    if (ids.length) ui.leader.value = ids[0]!;
  }

  selectedAlive(): number[] {
    const sel = ui.selection.value.filter((id) => this.cw.get(id) && !this.cw.get(id)!.s.dead);
    return sel.length ? sel : this.cw.party().filter((p) => !p.s.dead).map((p) => p.id);
  }

  /** The party member that should perform a single action on `e`: nearest selected one. */
  actorFor(e?: ClientEntity): number | null {
    const ids = this.selectedAlive();
    if (!ids.length) return null;
    if (!e || e.s.x === undefined) return ids[0]!;
    let best = ids[0]!;
    let bd = Infinity;
    for (const id of ids) {
      const s = this.cw.get(id)!.s;
      const d = ((s.x ?? 0) - (e.s.x ?? 0)) ** 2 + ((s.z ?? 0) - (e.s.z ?? 0)) ** 2;
      if (d < bd) {
        bd = d;
        best = id;
      }
    }
    return best;
  }

  bestLockpicker(): number {
    const party = this.cw.party().filter((p) => !p.s.dead);
    return (party.sort((a, b) => (b.s.skills?.lockpicking ?? 0) - (a.s.skills?.lockpicking ?? 0))[0] ?? party[0])!.id;
  }

  /**
   * Order the selection to walk to (x, z). The view follows the leader of the move
   * (`follow: false` for the gamepad, whose view is its cursor).
   */
  moveSelection(x: number, z: number, facing?: number, queue = false, follow = true): void {
    const ids = this.selectedAlive();
    if (!ids.length) return;
    this.send({ t: 'move', ids, x, z, facing, formation: this.controller.formation, ...(queue ? { queue: true } : {}) });
    this.lastMoved = ids[0]!;
    if (follow) this.cam.tracking = true;
    this.fx.marker(x, z);
    // Path preview from the leader (client-side A* on the same nav grid).
    const lead = this.cw.get(ids[0]!);
    if (lead) {
      const path = this.world.nav.findPath({ x: lead.s.x ?? 0, z: lead.s.z ?? 0 }, { x, z });
      if (path) {
        this.overlays.showPath([{ x: lead.s.x ?? 0, z: lead.s.z ?? 0 }, ...path]);
        setTimeout(() => this.overlays.hidePath(), 1500);
      }
    }
  }

  /** Who the view follows: the last character moved, else the first selected, else the leader. */
  private followTarget(): ClientEntity | null {
    const here = (e: ClientEntity | undefined | null): e is ClientEntity => !!e && e.s.x !== undefined && e.s.region === this.world?.region;
    const last = this.lastMoved !== null ? this.cw.get(this.lastMoved) : null;
    if (here(last)) return last;
    const sel = this.cw.get(ui.selection.value[0] ?? -1);
    if (here(sel)) return sel;
    return this.cw.party().find((p) => here(p) && !p.s.dead) ?? null;
  }

  /** Recentre the view on (and follow) the last character moved, or `id`. */
  recenter(id?: number): void {
    if (id !== undefined) this.lastMoved = id;
    const e = this.followTarget();
    if (!e) return;
    this.cam.tracking = true;
    this.cam.track(e.s.x ?? 0, e.s.z ?? 0);
  }

  openInventory(actor?: number, useWithTarget?: number): void {
    const id = actor ?? ui.selection.value[0] ?? this.cw.party()[0]?.id ?? null;
    ui.inventoryActor.value = id;
    togglePanel('inventory', true);
    if (useWithTarget !== undefined) {
      useWithPending = useWithTarget;
      toast(t('ui.use_with'));
    }
  }

  closeContainer(id: number): void {
    ui.openContainers.value = ui.openContainers.value.filter((c) => c !== id);
    this.send({ t: 'closeContainer', container: id });
  }

  nameOf(e: ClientEntity): string {
    const s = e.s;
    if (s.t === 'item') return itemName(s.def ?? '');
    if (s.t === 'usable') return t(`usable.${s.def}`);
    if (s.t === 'actor') {
      if (s.owner) return s.name ?? '';
      const key = `creature.${s.def}`;
      return t(key) !== key ? t(key) : (s.name ?? s.def ?? '');
    }
    return '';
  }

  describe(e: ClientEntity): string {
    const s = e.s;
    if (s.t === 'item') return `${itemName(s.def ?? '')}${(s.qty ?? 1) > 1 ? ` × ${s.qty}` : ''} — ${t(`item.${s.def}.desc`)}`;
    if (s.t === 'usable') {
      if (s.text) return t(s.text);
      return `${this.nameOf(e)}${s.locked ? ` (${t('msg.locked')})` : ''}`;
    }
    const parts = [this.nameOf(e)];
    if (s.dead) parts.push(t('activity.dead'));
    else if (s.activity) parts.push(t(`activity.${s.activity}`));
    if (s.hp !== undefined && s.maxHp) parts.push(`${s.hp}/${s.maxHp} ${t('ui.hp')}`);
    return parts.join(' · ');
  }

  // ------------------------------------------------------------------ DOM overlay (bubbles, numbers, labels)

  floatText(id: number, text: string, cls: string): void {
    const el = document.createElement('div');
    el.className = cls;
    el.textContent = text;
    this.layer.appendChild(el);
    const now = performance.now();
    const pos = new THREE.Vector3();
    this.views?.anchor(id, pos);
    pos.x += (Math.random() - 0.5) * 0.6;
    this.floating.push({ el, pos, until: now + 1100, rise: 1.2, born: now });
  }

  bubble(id: number, text: string): void {
    for (const f of this.floating) if (f.follow === id) f.until = 0;
    const el = document.createElement('div');
    el.className = 'bubble';
    el.textContent = text;
    this.layer.appendChild(el);
    const now = performance.now();
    this.floating.push({ el, pos: new THREE.Vector3(), follow: id, until: now + 2500 + text.length * 45, rise: 0, born: now });
  }

  private project(p: THREE.Vector3): { x: number; y: number; visible: boolean } {
    this.tmp.copy(p).project(this.engine.camera);
    return { x: ((this.tmp.x + 1) / 2) * innerWidth, y: ((1 - this.tmp.y) / 2) * innerHeight, visible: this.tmp.z < 1 && Math.abs(this.tmp.x) < 1.1 && Math.abs(this.tmp.y) < 1.1 };
  }

  private updateLayer(now: number): void {
    for (let i = this.floating.length - 1; i >= 0; i--) {
      const f = this.floating[i]!;
      if (now > f.until) {
        f.el.remove();
        this.floating.splice(i, 1);
        continue;
      }
      if (f.follow !== undefined && !this.views.anchor(f.follow, f.pos)) {
        f.el.style.display = 'none';
        continue;
      }
      const k = (now - f.born) / (f.until - f.born);
      this.tmp.copy(f.pos);
      this.tmp.y += f.rise * k;
      const s = this.project(this.tmp);
      f.el.style.display = s.visible ? '' : 'none';
      f.el.style.transform = `translate(${s.x}px, ${s.y}px) translate(-50%, -100%)`;
      if (f.rise) f.el.style.opacity = String(1 - k * k);
    }
    // Tab highlight: labels on every item, usable and NPC in view.
    const want = new Set<number>();
    if (this.highlight) {
      for (const v of this.views.views.values()) {
        const s = v.e.s;
        if (s.owner) continue;
        if (s.t === 'actor' && !s.dead && !s.hostile && s.kind !== 'npc') continue;
        if (s.t === 'actor' && s.dead && !s.container) continue;
        if (s.t === 'usable' && ['table', 'loom'].includes(s.def ?? '')) continue;
        this.views.anchor(v.id, this.tmp);
        this.tmp.y -= v.rig ? 0.2 : 0.3;
        const p = this.project(this.tmp);
        if (!p.visible) continue;
        want.add(v.id);
        let el = this.labels.get(v.id);
        if (!el) {
          el = document.createElement('div');
          el.className = `label ${s.t}${s.hostile ? ' hostile' : ''}`;
          this.layer.appendChild(el);
          this.labels.set(v.id, el);
        }
        el.textContent = this.nameOf(v.e) + (s.t === 'item' && (s.qty ?? 1) > 1 ? ` ×${s.qty}` : '');
        el.style.transform = `translate(${p.x}px, ${p.y}px) translate(-50%, -100%)`;
      }
    }
    for (const [id, el] of this.labels) {
      if (!want.has(id)) {
        el.remove();
        this.labels.delete(id);
      }
    }
  }

  /** Region whose frame the scene is drawn in (during a voyage: origin, then destination). */
  private get frameRegion(): string {
    const v = this.voyage;
    return v ? (v.flight.inDestination ? v.to : v.from) : this.world.region;
  }

  /** Sun, sky and the other shards from the cosmos at game time `minutes` (DESIGN.md §8.7). */
  /** Interior light probes follow the party leader into buildings (DESIGN.md §10.2). */
  private updateProbe(minutes: number, dt: number): void {
    if (!this.scene || this.voyage || this.world.def.kind === 'dungeon') {
      this.engine.interior = 0;
      return;
    }
    this.probe ??= new InteriorProbe(this.engine.scene);
    const lead = this.cw.party().find((p) => !p.s.dead && p.s.region === this.world.region);
    const x = lead?.s.x ?? 0;
    const z = lead?.s.z ?? 0;
    const b = lead ? this.world.buildings.find((b) => Math.abs(x - b.x) < b.hx - 0.3 && Math.abs(z - b.z) < b.hz - 0.3) : undefined;
    const hour = db.cosmos.hourIn(this.world.region, minutes);
    this.engine.interior = this.probe.update(this.engine.renderer, b ? { ...b, y: this.world.terrain.heightAt(b.x, b.z) } : null, hour, dt);
  }

  /** Advance the cutscene, if one is playing, and show its captions, fades and sounds. */
  private cutsceneFrame(dt: number): ReturnType<CutscenePlayer['update']> {
    const cs = this.cutscene;
    if (!cs) return null;
    if (ui.cutscene.value === null) cs.skip();
    const f = cs.update(dt);
    if (!f) {
      this.endCutscene();
      return null;
    }
    if (cs.justStarted(dt) && f.shot.sound) audio.play(f.shot.sound);
    ui.cutscene.value = { text: f.shot.text ?? null, speaker: f.shot.speaker ?? null, black: f.black, flash: f.flash, skippable: cs.def.skippable };
    return f;
  }

  private endCutscene(): void {
    this.cutscene = null;
    ui.cutscene.value = null;
    const cam = this.engine.camera;
    cam.fov = BASE_FOV;
    cam.updateProjectionMatrix();
    if (ui.mode.value === 'local') this.send({ t: 'pause', paused: false });
    if (this.rebuildRegion) this.finishRebuild();
  }

  /**
   * A cutscene's sky shot: from the rim of the shard you stand on, turned towards the
   * watched shard, through a narrow lens, shaking on impact.
   */
  private aimSkyShot(shard: string, minutes: number, centre: THREE.Vector3, shot: CutsceneShot, u: number): void {
    const sky = shot.sky!;
    const rel = db.cosmos.sky(shard, minutes).find((s) => s.id === sky.watch);
    if (!rel) return;
    const cam = this.engine.camera;
    const h = Math.hypot(rel.pos[0], rel.pos[2]) || 1;
    // Just past the rim and above it, so our own hills don't block a low shard.
    const rim = (db.cosmos.shards.get(shard)?.radius ?? 60) * 1.08;
    const x = centre.x + (rel.pos[0] / h) * rim;
    const z = centre.z + (rel.pos[2] / h) * rim;
    cam.position.set(x, 45, z);
    cam.lookAt(centre.x + rel.pos[0], centre.y + rel.pos[1], centre.z + rel.pos[2]);
    const shake = shot.shake * Math.max(0, 1 - u * 1.5);
    if (shake > 0) cam.rotateZ((Math.random() - 0.5) * 0.02 * shake), cam.rotateX((Math.random() - 0.5) * 0.015 * shake);
    // The lens is as narrow as the content asks, but wide enough to frame the watched
    // shard with room around it (for what is falling towards it).
    const d = Math.hypot(rel.pos[0], rel.pos[1], rel.pos[2]);
    const r = db.cosmos.sizeOf(sky.watch);
    cam.fov = Math.min(60, Math.max(sky.fov, (2 * Math.atan((r * 2.6) / Math.max(1, d)) * 180) / Math.PI));
    cam.updateProjectionMatrix();
    cam.updateMatrixWorld();
  }

  private updateSky(minutes: number, dt: number, shot?: { shot: CutsceneShot; u: number }): void {
    const cosmos = db.cosmos;
    const region = this.frameRegion;
    const shard = cosmos.shardOf(region);
    const indoor = !this.voyage && !shot && this.world.def.kind === 'dungeon';
    if (!shard || indoor) {
      this.engine.setSky(null, dt);
      if (this.shardSky) this.shardSky.group.visible = false;
    } else {
      const lt = cosmos.localTime(shard, minutes);
      this.engine.setSky(this.tmpSun.set(lt.sun[0], lt.sun[1], lt.sun[2]), dt);
      if (!this.shardSky) {
        this.shardSky = new ShardSky(cosmos, bundle);
        this.engine.scene.add(this.shardSky.group);
      }
      this.hiddenShards.clear();
      const shown = this.scene ? cosmos.shardOf(this.world.region) : undefined;
      if (shown) this.hiddenShards.add(shown);
      const size = db.regions.get(region)!.size;
      this.shardSky.group.visible = true;
      if (shot) this.aimSkyShot(shard, minutes, this.tmpCentre.set(size / 2, 0, size / 2), shot.shot, shot.u);
      this.shardSky.update(shard, minutes, this.tmpCentre.set(size / 2, 0, size / 2), this.engine.camera, this.engine.sky.horizon, this.hiddenShards);
    }
    if (this.voyage) this.publishClock(minutes);
  }

  /** The HUD clock shows the local solar time of the shard you are on. */
  private publishClock(minutes: number): void {
    const shard = db.cosmos.shardOf(this.world ? this.frameRegion : bundle.startRegion);
    let local = minutes;
    if (shard) {
      const lt = db.cosmos.localTime(shard, minutes);
      local = (lt.day - 1) * 1440 + lt.hour * 60;
    }
    if (Math.floor(local) !== this.clockShown) {
      this.clockShown = Math.floor(local);
      ui.minutes.value = local;
    }
  }

  /**
   * Fog of war per frame: the shroud is on in play (not in cutscenes or voyages), and four
   * times a second what is in sight is worked out from every party here (DESIGN.md §15.1).
   */
  private updateFog(dt: number, cutscene: boolean): void {
    this.engine.fogOn.value = FOG_ENABLED && this.fog.active && !cutscene && !this.voyage ? 1 : 0;
    this.fogTimer -= dt;
    if (this.fogTimer > 0) return;
    this.fogTimer = 0.25;
    const viewers: { x: number; z: number }[] = [];
    for (const e of this.cw.entities.values()) {
      const s = e.s;
      if (s.t === 'actor' && s.owner && !s.dead && s.region === this.world.region && s.x !== undefined) viewers.push({ x: s.x, z: s.z ?? 0 });
    }
    const before = this.fog.version;
    this.fog.update(viewers);
    if (this.fog.version !== before) ui.explored.value++;
  }

  private insideBuilding = (b: Building): boolean => {
    const inside = (x: number, z: number): boolean => Math.abs(x - b.x) < b.hx + 0.2 && Math.abs(z - b.z) < b.hz + 0.2;
    for (const p of this.cw.party()) if (p.s.region === this.world.region && inside(p.s.x ?? 0, p.s.z ?? 0)) return true;
    const g = this.controller?.ground;
    return !!g && this.cam.distance < 40 && inside(g.x, g.z);
  };

  // ------------------------------------------------------------------ frame

  /** Main-thread time spent in the frame callback (ms): last, and a smoothed average. */
  readonly frameCpu = { last: 0, avg: 0, firstFrameAt: 0 };
  private fpsAvg = 60;
  private fpsShownAt = 0;

  private readonly frame = (now: number): void => {
    if (!this.running) return;
    requestAnimationFrame(this.frame);
    const t0 = performance.now();
    this.frameBody(now);
    const ms = performance.now() - t0;
    this.frameCpu.last = ms;
    this.frameCpu.avg = this.frameCpu.avg ? this.frameCpu.avg * 0.95 + ms * 0.05 : ms;
    if (!this.frameCpu.firstFrameAt) this.frameCpu.firstFrameAt = performance.now();
  };

  private frameBody(now: number): void {
    // Cutscenes run on the wall clock: a slow frame must not stretch the scene.
    const wall = Math.min(1, (now - this.last) / 1000);
    const dt = Math.min(0.1, wall);
    this.last = now;
    const tick = this.cw.renderTick(now);
    let minutes = this.cw.minutes;
    const frame = this.cutsceneFrame(wall);
    const skyShot = frame?.shot.sky && frame.skyMinutes !== null ? { shot: frame.shot, minutes: frame.skyMinutes, u: frame.u } : null;
    if (this.voyage) minutes = this.updateVoyage(dt);
    else if (skyShot) {
      // The cutscene holds the camera: see updateSky.
    } else {
      if (frame?.shot.look && frame.u < 0.05) {
        this.cam.jumpTo(frame.shot.look.x, frame.shot.look.z);
        this.cam.zoom(frame.shot.look.zoom);
      }
      this.controller.update(frame ? 0 : dt);
      if (this.cam.tracking && !frame) {
        const f = this.followTarget();
        if (f) this.cam.track(f.s.x ?? 0, f.s.z ?? 0);
      }
      // Dialogue close-up: frame the speaker and the party leader, focus the lens on them.
      const talk = ui.dialogue.value;
      const npc = talk ? this.cw.get(talk.npc) : undefined;
      const lead = this.cw.party()[0];
      if (npc && lead && npc.s.x !== undefined && lead.s.x !== undefined) {
        this.cam.closeUp({ x: (npc.s.x + lead.s.x) / 2, z: ((npc.s.z ?? 0) + (lead.s.z ?? 0)) / 2 });
        this.engine.setFocus(this.engine.camera.position.distanceTo(this.tmpCentre.set(npc.s.x, surfaceAt(this.world!, npc.s.x, npc.s.z ?? 0) + 1.2, npc.s.z ?? 0)));
      } else {
        this.cam.closeUp(null);
        this.engine.setFocus(null);
      }
      const lv = this.viewerLevel();
      this.cam.floorY = lv ? (this.world.levels.find((l) => l.id === lv)?.y ?? null) : null;
      this.cam.update(dt, this.engine.camera);
      this.engine.setShadowFocus(this.cam.focus);
    }
    const weather = weatherAt(this.seed, minutes, this.world.def.kind !== 'dungeon', this.world.def.climate);
    this.engine.setWeather(weather, dt);
    this.updateSky(skyShot ? skyShot.minutes : minutes, dt, skyShot ?? undefined);
    this.updateProbe(minutes, dt);
    this.rain?.update(dt, this.cam.focus, this.engine.weather, Game.RAIN_DENSITY[this.engine.quality]);
    if (ui.weather.value !== weather.kind) ui.weather.value = weather.kind;
    const hidden = this.world ? this.hiddenLevels() : new Set<number>();
    this.views.hiddenLevels = hidden;
    const prof = this.engine.profile;
    this.views.update(dt, tick, this.engine.camera, this.cam.focus, (40 + this.cam.distance * 1.6) * prof.viewScale, prof.animLod);
    this.fx.update(dt);
    const sc = this.scene;
    const focus = this.voyage ? this.voyage.flight.position : this.cam.focus;
    if (sc) {
      sc.terrain.update(focus);
      sc.props.update(dt, focus, this.engine.profile.treeLodDistance, this.engine.daylight, this.insideBuilding, hidden, this.voyage ? undefined : this.engine.camera.position);
      sc.grass.update(focus, 70);
      sc.grass.wind.value = 0.4 + 1.8 * this.engine.weather.wind;
    }
    this.updateFog(dt, !!frame);
    this.updateLayer(now);
    const fwd = this.engine.camera.getWorldDirection(this.tmp);
    audio.setListener(this.cam.focus.x, this.cam.focus.y, this.cam.focus.z, fwd.x, fwd.z);
    if (Math.floor(now / 2000) !== Math.floor((now - dt * 1000) / 2000)) {
      // Town music while the party is among houses (DESIGN.md §16).
      const town = !!sc && !!this.world && this.world.buildings.filter((b) => !b.ruined && Math.hypot(b.x - focus.x, b.z - focus.z) < 28).length >= 2;
      audio.setState({ night: this.engine.daylight < 0.3, rain: this.engine.weather.rain, wind: this.engine.weather.wind, town, boss: ui.combat.value ? this.bossNear(focus) : null });
      if (this.world) audio.setAmbience(this.ambienceAt(focus, town));
    }
    this.footsteps(dt);
    this.engine.render();
    this.benchmark(dt);
    this.fpsAvg = this.fpsAvg * 0.95 + (1 / Math.max(dt, 1e-3)) * 0.05;
    // The HUD shows whole fps: publish at most 4×/s so Preact does not re-render every frame.
    if (now - this.fpsShownAt > 250) {
      this.fpsShownAt = now;
      const shown = Math.round(this.fpsAvg);
      if (Math.round(ui.fps.value) !== shown) ui.fps.value = shown;
    }
  }

  destroy(): void {
    this.running = false;
    this.controller?.dispose();
    this.transport.close();
    this.layer.remove();
    this.probe?.dispose();
    this.engine.interior = 0;
    if (this.scene) this.engine.scene.remove(this.scene.terrain, this.scene.props.group, this.scene.grass.group);
    if (this.views) this.engine.scene.remove(this.views.group, this.fx.group, this.overlays.group);
  }

  get seed(): number {
    return this.welcome?.seed ?? 0;
  }

  /** Replay viewer: the command log of this local session. */
  async exportLog(): Promise<string | null> {
    if (!this.transport.requestLog) return null;
    const { log: entries, ticks, party, start } = await this.transport.requestLog();
    return JSON.stringify({ v: 1, seed: this.seed, ticks, log: entries, ...(party ? { party } : {}), ...(start ? { start } : {}) });
  }

  /** Patch for UI components that read a single entity. */
  state(id: number | null): EntityState | null {
    return id === null ? null : this.cw.get(id)?.s ?? null;
  }
}

/** Target picked via "Use with…" before choosing the item in the inventory. */
export let useWithPending: number | null = null;
export function clearUseWith(): void {
  useWithPending = null;
}
