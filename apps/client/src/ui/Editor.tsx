import { useState } from 'preact/hooks';
import { bundle, db } from '../content';
import { itemName, t } from '../i18n';
import { game } from '../session';
import { toast, togglePanel, ui } from '../state/store';

interface SchedRow {
  hour: number;
  place: string;
  activity: string;
  roam: number;
}

/**
 * In-game editor (F1, dev mode — DESIGN.md §16.2): place creatures/items, move or
 * delete entities, paint the nav grid, edit NPC schedules, and export the region so
 * the dev server writes it back into packages/content/regions/*.yaml.
 */
export function Editor() {
  const g = game.value;
  const [filter, setFilter] = useState('');
  const [sched, setSched] = useState<SchedRow[] | null>(null);
  void ui.version.value;
  if (!g) return null;
  const tool = ui.editTool.value;
  const selId = ui.editSelected.value;
  const sel = selId !== null ? g.cw.get(selId) : undefined;
  const creatures = [...db.creatures.keys()].filter((k) => k.includes(filter));
  const items = [...db.items.keys()].filter((k) => k.includes(filter));
  const exp = ui.exportData.value;
  const creatureDef = sel?.s.t === 'actor' ? db.creatures.get(sel.s.def ?? '') : undefined;
  const writeBack = async (): Promise<void> => {
    if (!exp) return;
    const r = await fetch('/api/dev/region', { method: 'POST', headers: { 'content-type': 'application/json' }, body: exp.data });
    const d = (await r.json()) as { files?: string[]; error?: string };
    toast(d.error ? `✕ ${d.error}` : `✓ ${d.files?.map((f) => f.split('/').pop()).join(', ')}`);
  };
  return (
    <div class="ui-panel editor">
      <div class="panel-head">
        <h2>{t('ui.editor')} — {g.world.region}</h2>
        <button class="close" onClick={() => (togglePanel('editor', false), (ui.editTool.value = null))}>✕</button>
      </div>
      {!ui.dev.value && <p class="warn">Dev mode is off: the host will ignore editor commands. Start with ?dev or the dev server.</p>}
      <div class="tabs">
        <button class={tool?.kind === 'select' ? 'on' : ''} onClick={() => (ui.editTool.value = { kind: 'select' })}>Select</button>
        <button class={tool?.kind === 'paint' && tool.block ? 'on' : ''} onClick={() => (ui.editTool.value = { kind: 'paint', block: true })}>Nav: block</button>
        <button class={tool?.kind === 'paint' && !tool.block ? 'on' : ''} onClick={() => (ui.editTool.value = { kind: 'paint', block: false })}>Nav: clear</button>
        <button onClick={() => g.overlays.toggleNav()}>Nav overlay</button>
      </div>
      <input placeholder="filter…" value={filter} onInput={(e) => setFilter((e.target as HTMLInputElement).value)} />
      <div class="palette">
        {creatures.map((c) => (
          <button class={tool?.kind === 'place' && tool.def === c ? 'on mini' : 'mini'} onClick={() => (ui.editTool.value = { kind: 'place', type: 'creature', def: c })}>
            👤 {t(`creature.${c}`)}
          </button>
        ))}
        {items.map((i) => (
          <button class={tool?.kind === 'place' && tool.def === i ? 'on mini' : 'mini'} onClick={() => (ui.editTool.value = { kind: 'place', type: 'item', def: i })}>
            ◆ {itemName(i)}
          </button>
        ))}
      </div>
      {sel && (
        <div class="ed-sel">
          <b>#{sel.id} {g.nameOf(sel)}</b> <small class="dim">{sel.s.def} @ {sel.s.x?.toFixed(1)}, {sel.s.z?.toFixed(1)}</small>
          <div class="row">
            <button onClick={() => (ui.editTool.value = { kind: 'move', id: sel.id })}>Move</button>
            <button class="danger" onClick={() => (g.send({ t: 'dev', op: { op: 'delete', id: sel.id } }), (ui.editSelected.value = null))}>Delete</button>
            {sel.s.t === 'actor' && <button onClick={() => g.send({ t: 'dev', op: { op: 'kill', id: sel.id } })}>Kill</button>}
            {creatureDef?.schedule.length ? <button onClick={() => setSched(creatureDef.schedule.map((s) => ({ hour: s.hour, place: s.place, activity: s.activity, roam: s.roam ?? 0 })))}>Schedule…</button> : null}
          </div>
          {sched && (
            <div class="sched">
              {sched.map((r, i) => (
                <div class="row">
                  <input type="number" min={0} max={23} value={r.hour} onInput={(e) => setSched(sched.map((x, j) => (j === i ? { ...x, hour: Number((e.target as HTMLInputElement).value) } : x)))} />
                  <select value={r.place} onChange={(e) => setSched(sched.map((x, j) => (j === i ? { ...x, place: (e.target as HTMLSelectElement).value } : x)))}>
                    {[...g.world.sites.map((s) => s.id), ...g.world.buildings.map((b) => b.id), ...(bundle.regions.find((x) => x.id === g.world.region)?.placements.filter((p) => p.usable === 'bed').map((p) => p.id) ?? [])].map((p) => (
                      <option value={p}>{p}</option>
                    ))}
                  </select>
                  <input value={r.activity} onInput={(e) => setSched(sched.map((x, j) => (j === i ? { ...x, activity: (e.target as HTMLInputElement).value } : x)))} />
                  <input type="number" min={0} max={10} value={r.roam} onInput={(e) => setSched(sched.map((x, j) => (j === i ? { ...x, roam: Number((e.target as HTMLInputElement).value) } : x)))} />
                  <button class="mini danger" onClick={() => setSched(sched.filter((_, j) => j !== i))}>✕</button>
                </div>
              ))}
              <div class="row">
                <button class="mini" onClick={() => setSched([...sched, { hour: 12, place: g.world.sites[0]?.id ?? '', activity: 'idle', roam: 2 }])}>+</button>
                <button onClick={() => g.send({ t: 'dev', op: { op: 'setSchedule', id: sel.id, entries: sched } })}>Apply</button>
              </div>
            </div>
          )}
        </div>
      )}
      <div class="row">
        <button onClick={() => g.send({ t: 'dev', op: { op: 'exportRegion', region: g.world.region } })}>Export region</button>
        {exp && <button class="primary" onClick={() => void writeBack()}>Write to content/{exp.region}.yaml</button>}
      </div>
      {exp && <textarea readOnly rows={5} value={exp.data} />}
      <small class="dim">{tool ? `Tool: ${tool.kind}${tool.kind === 'place' ? ` ${tool.def}` : ''} — click in the world` : 'Pick a tool'}</small>
    </div>
  );
}
