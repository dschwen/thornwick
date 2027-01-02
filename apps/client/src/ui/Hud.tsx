import { isMobile } from '../mobile';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { AiPreset } from '@world/shared';
import { db } from '../content';
import { clock, t } from '../i18n';
import { game } from '../session';
import { keyLabel, settings } from '../settings';
import { togglePanel, ui, type LogLine } from '../state/store';

const AI: AiPreset[] = ['passive', 'defend', 'ranged', 'healer', 'aggressive'];
const WEATHER_ICON: Record<string, string> = { clear: '☀', cloudy: '☁', rain: '🌧', storm: '⛈', fog: '🌫' };
const FX_ICON: Record<string, string> = {
  well_fed: '🍞', blessed: '✨', warded: '❄', rallied: '⚔', chilled: '🥶',
  // ROADMAP 4
  poisoned: '☠', burning: '🔥', bleeding: '🩸', stunned: '💫', snared: '🕸', feared: '😱', taunted: '😠', evasive: '💨', sheltered: '🛡', frostbitten: '🧊',
};

export function HudTop() {
  const g = game.value;
  const region = t(`region.${ui.region.value}`);
  return (
    <div class="hud-top">
      <div class="rotate-hint">{t('ui.rotate_hint')}</div>
      <div class="chip">{clock(ui.minutes.value)}</div>
      {g?.world?.def.kind !== 'dungeon' && (
        <div class="chip" title={t(`weather.${ui.weather.value}`)}>
          {WEATHER_ICON[ui.weather.value]} {t(`weather.${ui.weather.value}`)}
        </div>
      )}
      <div class="chip">{region}</div>
      {ui.paused.value && <div class="paused">{t('ui.paused')}</div>}
      {ui.mode.value === 'remote' && ui.players.value > 1 && (
        <div class="chip">
          {ui.players.value} {t('ui.players')}
          {ui.pauseVotes.value > 0 && !ui.paused.value && ` · ${t('ui.pause_votes', { n: ui.pauseVotes.value, total: ui.players.value })}`}
          {ui.speed.value < 1 && ` · ${t('ui.tactical')}`}
        </div>
      )}
      {ui.mode.value === 'replay' && (
        <div class="chip">
          {t('ui.replay')} ·{' '}
          {[0.5, 1, 2, 4].map((s) => (
            <button class={ui.replaySpeed.value === s ? 'on mini' : 'mini'} onClick={() => ((ui.replaySpeed.value = s), g?.transport.setSpeed?.(s))}>
              {s}×
            </button>
          ))}
        </div>
      )}
      <div class="spacer" />
      <div class="chip dim">
        {ui.backend.value} · {ui.quality.value} · {Math.round(ui.fps.value)} fps{ui.mode.value === 'remote' ? ` · ${ui.world.value}` : ''}
      </div>
      <div class="hud-buttons">
        <button class="recenter" title={`${t('ui.recenter')} (${keyLabel(settings.value.keys.recenter)})`} onClick={() => g?.recenter()}>⌖</button>
        <button title={t('ui.inventory')} onClick={() => g?.openInventory()}>🎒</button>
        <button title={t('ui.journal')} onClick={() => togglePanel('journal')}>📜</button>
        <button title={t('ui.map')} onClick={() => togglePanel('map')}>🗺</button>
        <button title={t('ui.abilities')} onClick={() => togglePanel('abilities')}>✦</button>
        <button title={t('ui.help')} onClick={() => togglePanel('help')}>?</button>
        <button title={t('ui.main_menu')} onClick={() => togglePanel('menu')}>☰</button>
      </div>
    </div>
  );
}

export function PartyBar() {
  const g = game.value;
  void ui.version.value;
  if (!g) return null;
  const party = g.cw.party();
  const sel = new Set(ui.selection.value);
  return (
    <div class="party-bar">
      {party.map((p, i) => {
        const s = p.s;
        const hp = Math.max(0, (s.hp ?? 0) / (s.maxHp || 1));
        const mp = s.maxMp ? (s.mp ?? 0) / s.maxMp : 0;
        const enc = s.load !== undefined && s.capacity !== undefined && s.load > s.capacity;
        return (
          <div
            class={`portrait ${sel.has(p.id) ? 'selected' : ''} ${s.dead ? 'dead' : ''}`}
            onClick={(e) => !s.dead && g.select(e.shiftKey ? [...new Set([...ui.selection.value, p.id])] : [p.id])}
            onDblClick={() => {
              g.recenter(p.id);
              g.openInventory(p.id);
            }}
            data-drop={JSON.stringify({ container: p.id })}
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              const item = Number(e.dataTransfer?.getData('text/plain'));
              if (item) g.send({ t: 'moveItem', item, to: { container: p.id } });
            }}
          >
            <span class="key">{i + 1}</span>
            {(!!s.picks?.length || !!s.points) && (
              <button
                class="levelup-badge"
                title={t('ui.level_up')}
                aria-label={`${t('ui.level_up')}: ${s.name ?? ''}`}
                onClick={(e) => {
                  e.stopPropagation();
                  ui.inventoryActor.value = p.id;
                  ui.inventoryTab.value = 'stats';
                  togglePanel('inventory', true);
                }}
              >
                ▲
              </button>
            )}
            <div class="face" style={{ background: `#${(s.color ?? 0x888888).toString(16).padStart(6, '0')}` }}>
              {(s.name ?? '?')[0]}
            </div>
            <div class="pname">{s.name}</div>
            <div class="pclass">
              {s.cls ? t(`class.${s.cls}`) : ''} {s.level}
            </div>
            <div class="bar hp" title={`${s.hp}/${s.maxHp}`}>
              <i style={{ width: `${hp * 100}%` }} />
            </div>
            {!!s.maxMp && (
              <div class="bar mp" title={`${s.mp}/${s.maxMp}`}>
                <i style={{ width: `${mp * 100}%` }} />
              </div>
            )}
            <div class="effects">
              {(s.effects ?? []).map((fx) => (
                <span title={t(`effect.${fx}`)}>{FX_ICON[fx] ?? '•'}</span>
              ))}
              {enc && <span title="Encumbered">⚖</span>}
              {s.dead && <span>{t('ui.downed')}</span>}
            </div>
            <select class="ai" value={s.ai} title={t('ui.ai')} onClick={(e) => e.stopPropagation()} onChange={(e) => g.send({ t: 'setAi', ids: [p.id], ai: (e.target as HTMLSelectElement).value as AiPreset })}>
              {AI.map((a) => (
                <option value={a}>{t(`ai.${a}`)}</option>
              ))}
            </select>
          </div>
        );
      })}
      <div class="formation">
        <span>{t('ui.formation')}</span>
        {(['v', 'line', 'column', 'wedge', 'loose'] as const).map((f) => (
          <button class={g.controller?.formation === f ? 'on mini' : 'mini'} onClick={() => ((g.controller.formation = f), (ui.version.value = ui.version.value + 0.001))}>
            {t(`formation.${f}`)}
          </button>
        ))}
      </div>
    </div>
  );
}

/** Abilities of the first selected member, with cooldown and mana state. */
export function AbilityBar() {
  const g = game.value;
  void ui.version.value;
  const id = ui.selection.value[0];
  const s = g && id !== undefined ? g.cw.get(id)?.s : undefined;
  if (!g || !s?.abilities?.length) return null;
  return (
    <div class="ui-bar ability-bar">
      {s.abilities.map((a, i) => {
        const def = db.abilities.get(a);
        if (!def) return null;
        const cd = s.cooldowns?.[a] ?? 0;
        const noMp = def.cost > (s.mp ?? 0);
        const active = ui.targeting.value?.kind === 'ability' && ui.targeting.value.ability === a;
        return (
          <button
            class={`ability ${def.kind} ${active ? 'on' : ''}`}
            disabled={cd > 0 || noMp || s.dead}
            title={`${t(`ability.${a}`)} — ${t(`ability.${a}.desc`)}${def.cost ? ` (${t('ui.mp_cost', { n: def.cost })})` : ''}`}
            onClick={() => {
              if (def.target === 'self') g.send({ t: 'cast', id: id!, ability: a, target: id });
              else ui.targeting.value = { kind: 'ability', caster: id!, ability: a, target: def.target, radius: def.radius };
            }}
          >
            <span class="glyph">{def.kind === 'spell' ? '✦' : '⚔'}</span>
            <span class="aname">{t(`ability.${a}`)}</span>
            {cd > 0 && <span class="cd">{Math.ceil(cd)}</span>}
            <span class="akey">{i + 1}</span>
          </button>
        );
      })}
      {ui.targeting.value && <div class="targeting">{ui.targeting.value.kind === 'ability' && ui.targeting.value.target === 'point' ? t('ui.select_point') : t('ui.select_target')}</div>}
    </div>
  );
}

const KIND_FILTERS: LogLine['kind'][] = ['info', 'combat', 'quest', 'say', 'loot', 'system'];

export function Log() {
  const [hidden, setHidden] = useState<Set<LogLine['kind']>>(new Set());
  // On a phone the log starts folded away (ROADMAP 7).
  const [open, setOpen] = useState(!isMobile());
  const lines = ui.log.value.filter((l) => !hidden.has(l.kind)).slice(-60);
  const el = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (el.current) el.current.scrollTop = el.current.scrollHeight;
  });
  return (
    <div class={`ui-panel log ${open ? '' : 'collapsed'}`}>
      <div class="log-head">
        <button class="mini" onClick={() => setOpen(!open)}>{open ? '▾' : '▸'} {t('ui.combat_log')}</button>
        {open &&
          KIND_FILTERS.map((k) => (
            <button
              class={`mini ${hidden.has(k) ? '' : 'on'}`}
              onClick={() => {
                const n = new Set(hidden);
                if (n.has(k)) n.delete(k);
                else n.add(k);
                setHidden(n);
              }}
            >
              {k}
            </button>
          ))}
      </div>
      {open && (
        <div class="log-lines" ref={el}>
          {lines.map((l) => (
            <div class={`line ${l.kind}`} key={l.id}>
              {l.text}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function Toast() {
  const tt = ui.toast.value;
  const [, force] = useState(0);
  useEffect(() => {
    const h = setTimeout(() => force((n) => n + 1), 3200);
    return () => clearTimeout(h);
  }, [tt]);
  if (!tt || performance.now() - tt.at > 3000) return null;
  return <div class="toast">{tt.text}</div>;
}

export function Hover() {
  const h = ui.hover.value;
  if (!h || ui.context.value) return null;
  return (
    <div class={`tooltip ${h.hostile ? 'hostile' : ''}`} style={{ left: `${h.x + 16}px`, top: `${h.y + 12}px` }}>
      {h.text}
      {h.sub && <small> · {h.sub}</small>}
    </div>
  );
}

export function ContextMenu() {
  const c = ui.context.value;
  if (!c) return null;
  return (
    <div class="ctx-menu ui-panel" style={{ left: `${c.x}px`, top: `${c.y}px` }} onPointerDown={(e) => e.stopPropagation()}>
      <div class="ctx-title">{c.title}</div>
      {c.actions.map((a) => (
        <button
          disabled={a.disabled}
          onClick={() => {
            ui.context.value = null;
            a.run();
          }}
        >
          {a.label}
        </button>
      ))}
    </div>
  );
}

export function Help() {
  return (
    <div class="ui-panel help" onClick={() => togglePanel('help', false)}>
      {[1, 2, 3, 4, 5].map((i) => (
        <div dangerouslySetInnerHTML={{ __html: t(`help.l${i}`) }} />
      ))}
    </div>
  );
}
