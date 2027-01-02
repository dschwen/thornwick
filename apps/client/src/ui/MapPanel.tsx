import { useEffect, useRef } from 'preact/hooks';
import { fogHas, fogIndex, fogSpec } from '@world/shared';
import { bundle, db } from '../content';
import { t } from '../i18n';
import { groundInfo } from '../render/terrain';
import { game } from '../session';
import { settings, updateSettings } from '../settings';
import { togglePanel, ui } from '../state/store';
import { mapFromWorld, mapToWorld, viewUpTurn } from './mapTurn';

const baseCache = new Map<string, HTMLCanvasElement>();

/** Pre-rendered terrain colours for a region (2 m per pixel). */
function baseMap(region: string): HTMLCanvasElement | null {
  const g = game.value;
  const w = g?.regions.get(region);
  if (!w) return null;
  const cached = baseCache.get(region);
  if (cached) return cached;
  const step = 2;
  const n = Math.ceil(w.terrain.size / step);
  const c = document.createElement('canvas');
  c.width = c.height = n;
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(n, n);
  for (let z = 0; z < n; z++) {
    for (let x = 0; x < n; x++) {
      const wx = x * step + 1;
      const wz = z * step + 1;
      let r = 0;
      let gg = 0;
      let b = 0;
      if (w.def.kind === 'dungeon') {
        const walk = w.nav.staticWalkable(wx, wz);
        r = gg = b = walk ? 110 : 25;
      } else if (!w.terrain.onShard(wx, wz)) {
        // Off the edge: open sky.
        r = 120;
        gg = 160;
        b = 205;
      } else if (w.terrain.heightAt(wx, wz) < w.terrain.waterLevel) {
        r = 40;
        gg = 85;
        b = 120;
      } else {
        const col = groundInfo(w, wx, wz).color;
        const shade = w.nav.staticWalkable(wx, wz) ? 1 : 0.7;
        r = col.r * 255 * shade;
        gg = col.g * 255 * shade;
        b = col.b * 255 * shade;
      }
      const k = (z * n + x) * 4;
      img.data[k] = r;
      img.data[k + 1] = gg;
      img.data[k + 2] = b;
      img.data[k + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  for (const bld of w.buildings) {
    ctx.fillStyle = '#6a3a22';
    ctx.fillRect((bld.x - bld.hx) / step, (bld.z - bld.hz) / step, (bld.hx * 2) / step, (bld.hz * 2) / step);
  }
  baseCache.set(region, c);
  return c;
}

/** Positions worth marking for the player's active quests (only where explored). */
function questMarkers(region: string): { x: number; z: number }[] {
  const def = bundle.regions.find((r) => r.id === region);
  if (!def) return [];
  const out: { x: number; z: number }[] = [];
  for (const q of ui.journal.value.quests) {
    if (q.complete) continue;
    const stage = db.quests.get(q.id)?.stages.find((s) => s.id === q.stage);
    const o = stage?.objective;
    if (!o) continue;
    for (const p of def.placements) {
      if ((o.type === 'have' && p.type === 'item' && p.def === o.item) || (o.type === 'kill' && p.type === 'creature' && p.def === o.creature)) out.push({ x: p.x, z: p.z });
      if (o.type === 'have' && p.contents?.some((c) => c.item === o.item)) out.push({ x: p.x, z: p.z });
    }
  }
  return out;
}

let fogCache: { region: string; at: number; canvas: HTMLCanvasElement } | null = null;

/** The fog as an image, one pixel per cell; rebuilt at most once a second (it changes slowly). */
function fogLayer(region: string, fog: Uint8Array, n: number): HTMLCanvasElement {
  const now = performance.now();
  if (fogCache && fogCache.region === region && now - fogCache.at < 1000) return fogCache.canvas;
  const f = fogCache?.canvas ?? document.createElement('canvas');
  f.width = f.height = n;
  const fctx = f.getContext('2d')!;
  fctx.clearRect(0, 0, n, n);
  fctx.fillStyle = 'rgba(11,9,6,0.92)';
  for (let z = 0; z < n; z++) for (let x = 0; x < n; x++) if (!fogHas(fog, z * n + x)) fctx.fillRect(x, z, 1, 1);
  fogCache = { region, at: now, canvas: f };
  return f;
}

/**
 * Draw a region's map turned by `angle` (radians, clockwise on screen; see mapTurn.ts).
 */
function drawMap(c: HTMLCanvasElement, g: NonNullable<typeof game.value>, w: NonNullable<ReturnType<NonNullable<typeof game.value>['regions']['get']>>, region: string, angle: number): void {
  const ctx = c.getContext('2d')!;
  const size = c.width;
  const scale = size / w.terrain.size;
  // Square turns stay crisp pixels; other angles are smoothed rather than jagged.
  ctx.imageSmoothingEnabled = Math.abs(Math.sin(angle * 2)) > 1e-3;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = '#0b0906';
  ctx.fillRect(0, 0, size, size);
  // The terrain, fog and view box turn about the centre; dots and markers are placed
  // through the same turn but drawn upright.
  ctx.translate(size / 2, size / 2);
  ctx.rotate(angle);
  ctx.translate(-size / 2, -size / 2);
  const at = (x: number, z: number): [number, number] => {
    const { fx, fy } = mapFromWorld(x, z, w.terrain.size, angle);
    return [fx * size, fy * size];
  };
  const base = baseMap(region);
  if (base) ctx.drawImage(base, 0, 0, size, size);
  // Fog of war (DESIGN.md §15.1): the explored grid the server sent for this region, one
  // pixel per cell, drawn as one image so a turned map shows no seams between cells.
  const fog = g.fog.gridOf(region);
  const spec = fogSpec(w);
  if (fog) {
    const span = spec.n * spec.cell * scale;
    ctx.drawImage(fogLayer(region, fog, spec.n), 0, 0, span, span);
  }
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  const explored = (x: number, z: number): boolean => !fog || fogHas(fog, fogIndex(spec, x, z));
  if (settings.value.showMarkers) {
    ctx.fillStyle = '#ffd54a';
    for (const m of questMarkers(region)) {
      if (!explored(m.x, m.z)) continue;
      const [mx, my] = at(m.x, m.z);
      ctx.beginPath();
      ctx.arc(mx, my, 5, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#000';
      ctx.fillText('!', mx - 1.5, my + 3.5);
      ctx.fillStyle = '#ffd54a';
    }
  }
  for (const e of g.cw.entities.values()) {
    const s = e.s;
    if (s.t !== 'actor' || s.region !== region || s.x === undefined) continue;
    if (!explored(s.x, s.z ?? 0) || (!s.owner && !g.fog.visible(s.x, s.z ?? 0))) continue;
    ctx.fillStyle = s.owner === g.cw.playerId ? '#5dff8a' : s.owner ? '#5ab0ff' : s.dead ? '#555' : s.hostile ? '#ff4a3a' : '#f0e0b0';
    const [ex, ey] = at(s.x, s.z ?? 0);
    ctx.beginPath();
    ctx.arc(ex, ey, s.owner ? 4 : 3, 0, Math.PI * 2);
    ctx.fill();
  }
  // Camera view marker.
  const [fx, fy] = at(g.cam.focus.x, g.cam.focus.z);
  ctx.translate(fx, fy);
  ctx.rotate(angle);
  ctx.strokeStyle = 'rgba(255,255,255,0.6)';
  ctx.strokeRect(-12, -12, 24, 24);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
}

export function MapPanel() {
  const ref = useRef<HTMLCanvasElement>(null);
  const g = game.value;
  const region = ui.region.value;
  const follow = settings.value.mapFollow;
  const manual = settings.value.mapTurn;
  const markers = settings.value.showMarkers;
  const turn = (): number => (follow && g ? viewUpTurn(g.cam.yaw) : manual);
  // Painting runs on its own clock, not on every render of the HUD (which re-renders many
  // times a second): five times a second, or every frame while the map turns with the view.
  useEffect(() => {
    const paint = (): void => {
      const c = ref.current;
      const w = g?.regions.get(region);
      if (!c || !g || !w) return;
      drawMap(c, g, w, region, turn());
    };
    paint();
    if (follow) {
      let raf = requestAnimationFrame(function loop() {
        paint();
        raf = requestAnimationFrame(loop);
      });
      return () => cancelAnimationFrame(raf);
    }
    const id = setInterval(paint, 200);
    return () => clearInterval(id);
  }, [g, region, follow, manual, markers]);
  if (!g) return null;
  return (
    <div class="ui-panel map-panel">
      <div class="panel-head">
        <h2>{t('ui.map')} — {t(`region.${region}`)}</h2>
        <button class="close" onClick={() => togglePanel('map', false)}>✕</button>
      </div>
      <div class="map-turn">
        <button aria-label={t('ui.map_turn_left')} title={t('ui.map_turn_left')} disabled={settings.value.mapFollow} onClick={() => updateSettings({ mapTurn: settings.value.mapTurn - Math.PI / 4 })}>⟲</button>
        <button aria-label={t('ui.map_turn_right')} title={t('ui.map_turn_right')} disabled={settings.value.mapFollow} onClick={() => updateSettings({ mapTurn: settings.value.mapTurn + Math.PI / 4 })}>⟳</button>
        <button aria-pressed={settings.value.mapFollow} class={settings.value.mapFollow ? 'on' : ''} onClick={() => updateSettings({ mapFollow: !settings.value.mapFollow })}>{t('ui.map_follow')}</button>
      </div>
      <canvas
        ref={ref}
        width={512}
        height={512}
        onClick={(e) => {
          const w = g.regions.get(region)!;
          const r = (e.target as HTMLCanvasElement).getBoundingClientRect();
          const { x, z } = mapToWorld((e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height, w.terrain.size, turn());
          if (e.shiftKey) g.cam.glideTo(x, z);
          else g.moveSelection(x, z);
        }}
      />
      <small class="dim">{t('ui.map_hint')}</small>
    </div>
  );
}
