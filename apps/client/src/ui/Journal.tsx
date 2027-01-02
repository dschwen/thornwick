import { useState } from 'preact/hooks';
import { db } from '../content';
import { t } from '../i18n';
import { topicName } from './Dialogue';
import { togglePanel, ui } from '../state/store';

export function Journal() {
  const j = ui.journal.value;
  const [tab, setTab] = useState<'main' | 'side' | 'done' | 'topics'>('main');
  const [open, setOpen] = useState<string | null>(null);
  // The main thread and side quests (ROADMAP 3) each get a tab; finished quests of either
  // kind sit under Completed, folded to their title until clicked.
  const main = (id: string): boolean => !!db.quests.get(id)?.main;
  const quests = j.quests.filter(
    (q) => q.stage > 0 && (tab === 'done' ? q.complete : !q.complete && (tab === 'main' ? main(q.id) : !main(q.id))),
  );
  return (
    <div class="ui-panel journal">
      <div class="panel-head">
        <h2>{t('ui.journal')}</h2>
        <div class="tabs">
          <button class={tab === 'main' ? 'on' : ''} data-testid="journal-main" onClick={() => setTab('main')}>{t('ui.main_quests')}</button>
          <button class={tab === 'side' ? 'on' : ''} data-testid="journal-side" onClick={() => setTab('side')}>{t('ui.side_quests')}</button>
          <button class={tab === 'done' ? 'on' : ''} onClick={() => setTab('done')}>{t('ui.completed')}</button>
          <button class={tab === 'topics' ? 'on' : ''} onClick={() => setTab('topics')}>{t('ui.keywords')}</button>
        </div>
        <button class="close" onClick={() => togglePanel('journal', false)}>✕</button>
      </div>
      {tab !== 'topics' ? (
        <div class="quests">
          {!quests.length && <p class="dim">—</p>}
          {quests.map((q) => (
            <div class={`quest ${q.complete ? 'done' : ''} ${q.complete && open !== q.id ? 'folded' : ''}`} data-quest={q.id}>
              <h3 onClick={() => q.complete && setOpen(open === q.id ? null : q.id)}>
                {q.complete && <span class="fold">{open === q.id ? '▾' : '▸'} </span>}
                {t(`quest.${q.id}`)}
              </h3>
              {(!q.complete || open === q.id) && q.log.map((stage, i) => (
                <p class={i === q.log.length - 1 && !q.complete ? 'current' : 'old'}>{t(`quest.${q.id}.${stage}`)}</p>
              ))}
              {!q.complete && (() => {
                const st = db.quests.get(q.id)?.stages.find((s) => s.id === q.stage);
                const r = db.quests.get(q.id)?.stages.find((s) => s.complete)?.reward;
                return r ? <small class="dim">{r.xp ? `${r.xp} XP ` : ''}{r.gold ? `· ${r.gold} 🪙` : ''}{st?.objective?.type === 'kill' ? ` · ${st.objective.count}×` : ''}</small> : null;
              })()}
            </div>
          ))}
        </div>
      ) : (
        <div class="topics">
          {[...j.keywords].map((k) => topicName(k)).sort((a, b) => a.localeCompare(b)).map((k) => (
            <span class="kw">{k}</span>
          ))}
        </div>
      )}
    </div>
  );
}
