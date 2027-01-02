import { useState } from 'preact/hooks';
import { db } from '../content';
import { t } from '../i18n';
import { game } from '../session';
import { settings, updateSettings, type Quality } from '../settings';
import { log, togglePanel, ui } from '../state/store';

const HELP = [
  'help — this list',
  'quality low|medium|high|ultra|auto',
  'nav — toggle nav-grid overlay',
  'fps — frame rate and renderer',
  '— developer (dev mode) —',
  'give <item> [qty] · spawn <creature|item> <def> (at cursor)',
  'tp <region> [x z] · time <minutes> · flag <name> <value>',
  'quest <id> <stage> · heal · kill (hovered) · god on|off · reveal [region] · xp [n] · export',
];

/** Developer console (`~`): debug commands map to dev ops (rejected by non-dev hosts). */
export function Console() {
  const [line, setLine] = useState('');
  const [hist, setHist] = useState<string[]>([]);
  const g = game.value;
  if (!g) return null;
  const run = (text: string): void => {
    const [cmd, ...a] = text.trim().split(/\s+/);
    const dev = (op: Record<string, unknown>): void => g.send({ t: 'dev', op } as never);
    const ground = g.controller.ground;
    switch (cmd) {
      case 'help':
        HELP.forEach((h) => log(h, 'system'));
        break;
      case 'quality': {
        // The console wins over a ?quality= override in the address.
        const u = new URL(location.href);
        if (u.searchParams.has('quality')) {
          u.searchParams.delete('quality');
          history.replaceState(null, '', u);
        }
        updateSettings({ quality: (a[0] as Quality | 'auto') ?? 'auto' });
        if (a[0] === 'auto') localStorage.removeItem('autoQuality');
        g.applyQuality();
        break;
      }
      case 'nav':
        g.overlays.toggleNav();
        break;
      case 'fps':
        log(`${Math.round(ui.fps.value)} fps · ${ui.backend.value} · ${ui.quality.value} · ${settings.value.quality}`, 'system');
        break;
      case 'give':
        if (!db.items.has(a[0] ?? '')) return log(`unknown item ${a[0]}`, 'system');
        dev({ op: 'give', item: a[0], qty: Number(a[1] ?? 1) });
        break;
      case 'spawn': {
        const kind = db.creatures.has(a[0] ?? '') ? 'creature' : db.items.has(a[0] ?? '') ? 'item' : a[0];
        const def = kind === a[0] ? a[1] : a[0];
        if (!ground || !def) return log('spawn <def> — aim at the ground', 'system');
        dev({ op: 'spawn', kind, def, x: ground.x, z: ground.z, region: g.world.region });
        break;
      }
      case 'tp':
        dev({ op: 'teleport', region: a[0] ?? g.world.region, x: Number(a[1] ?? (a[0] ? g.region(a[0]) : undefined)?.spawn.x ?? ground?.x), z: Number(a[2] ?? (a[0] ? g.region(a[0]) : undefined)?.spawn.z ?? ground?.z) });
        break;
      case 'time':
        dev({ op: 'advanceTime', minutes: Number(a[0] ?? 60) });
        break;
      case 'flag':
        dev({ op: 'flag', name: a[0], value: a[1] === 'true' ? true : a[1] === 'false' ? false : Number.isFinite(Number(a[1])) ? Number(a[1]) : a[1] });
        break;
      case 'quest':
        dev({ op: 'quest', id: a[0], stage: Number(a[1] ?? 10) });
        break;
      case 'heal':
        dev({ op: 'heal' });
        break;
      case 'kill':
        if (g.views.hovered !== null) dev({ op: 'kill', id: g.views.hovered });
        break;
      case 'god':
        dev({ op: 'god', on: a[0] !== 'off' });
        break;
      case 'xp':
        dev({ op: 'xp', amount: Number(a[0] ?? 200) });
        break;
      case 'reveal':
        // Lift the fog of war over a region (DESIGN.md §15.1).
        dev({ op: 'revealMap', ...(a[0] ? { region: a[0] } : {}) });
        break;
      case 'export':
        dev({ op: 'exportRegion', region: a[0] ?? g.world.region });
        break;
      default:
        log(`? ${text}`, 'system');
    }
  };
  return (
    <div class="ui-panel console">
      <div class="panel-head">
        <h3>{t('ui.console')}{ui.dev.value ? ` · ${t('ui.dev_mode')}` : ''}</h3>
        <button class="close" onClick={() => togglePanel('console', false)}>✕</button>
      </div>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!line.trim()) return;
          log(`> ${line}`, 'system');
          run(line);
          setHist([line, ...hist].slice(0, 30));
          setLine('');
        }}
      >
        <input
          ref={(el) => el?.focus()}
          value={line}
          list="console-hist"
          onInput={(e) => setLine((e.target as HTMLInputElement).value)}
          placeholder="help"
        />
        <datalist id="console-hist">
          {hist.map((h) => (
            <option value={h} />
          ))}
        </datalist>
      </form>
    </div>
  );
}
