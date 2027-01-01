import { useEffect, useRef, useState } from 'preact/hooks';
import { has, t } from '../i18n';
import { game } from '../session';
import { ui } from '../state/store';

/** A topic's name in the player's language (`kw.<id>`), or the id itself. */
export const topicName = (id: string): string => (has(`kw.${id}`) ? t(`kw.${id}`) : id.replace(/_/g, ' '));

/** Render [[keyword]] / [[keyword=shown word]] markers as clickable highlighted topics. */
function Line({ text, ask }: { text: string; ask: (kw: string) => void }) {
  const parts = text.split(/\[\[([a-z_]+)(?:=([^\]]+))?\]\]/g);
  const out = [];
  for (let i = 0; i < parts.length; i += 3) {
    out.push(parts[i]);
    const id = parts[i + 1];
    if (id)
      out.push(
        <a class="kw" onClick={() => ask(id)}>
          {parts[i + 2] ?? id}
        </a>,
      );
  }
  return <p>{out}</p>;
}

/** U7-style conversation: the NPC's lines, Ink choices, and the keyword list. */
export function Dialogue() {
  const g = game.value;
  const d = ui.dialogue.value;
  const [typed, setTyped] = useState('');
  const scroll = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight;
  });
  if (!g || !d) return null;
  const npc = g.cw.get(d.npc);
  const ask = (kw: string): void => {
    ui.dialogueHistory.value = [...ui.dialogueHistory.value, { who: 'pc', text: /^[a-z_]+$/.test(kw) ? topicName(kw) : kw }];
    g.send({ t: 'say', keyword: kw });
  };
  return (
    <div class="dialogue ui-panel">
      <div class="dlg-portrait" style={{ background: `#${(npc?.s.color ?? 0x888888).toString(16).padStart(6, '0')}` }}>
        {npc ? g.nameOf(npc)[0] : '?'}
      </div>
      <div class="dlg-main">
        <div class="dlg-name">
          {npc ? g.nameOf(npc) : ''}
          {d.watching && <span class="dlg-watching"> · {t('ui.watching', { name: d.watching })}</span>}
        </div>
        <div class="dlg-lines" ref={scroll}>
          {ui.dialogueHistory.value.map((h) =>
            h.who === 'npc' ? <Line text={h.text} ask={ask} /> : <p class="pc">— {h.text}</p>,
          )}
        </div>
        {d.choices.length > 0 && (
          <div class="dlg-choices">
            {d.choices.map((c, i) => (
              <button
                class={d.myVote === i ? 'voted' : ''}
                title={d.watching ? t('ui.vote') : undefined}
                onClick={() => {
                  // A watcher votes; the player who is talking decides (DESIGN.md §11.4).
                  if (d.watching) return g.send({ t: 'say', vote: i });
                  ui.dialogueHistory.value = [...ui.dialogueHistory.value, { who: 'pc', text: c }];
                  g.send({ t: 'say', choice: i });
                }}
              >
                {i + 1}. {c}
                {d.votes && d.votes[i]! > 0 && <span class="votes"> ✋{d.votes[i]}</span>}
              </button>
            ))}
          </div>
        )}
        {d.watching && !d.ended && (
          <button class="bye" onClick={() => g.send({ t: 'say', bye: true })}>
            {t('ui.close')}
          </button>
        )}
        {!d.watching && !d.ended && d.choices.length === 0 && (
          <div class="dlg-topics">
            {d.topics.map((k) => (
              <button class={k === 'bye' ? 'bye' : ''} onClick={() => (k === 'bye' ? g.send({ t: 'say', bye: true }) : ask(k))}>
                {k === 'bye' ? t('ui.goodbye') : topicName(k)}
              </button>
            ))}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const kw = typed.trim();
                if (kw) ask(kw);
                setTyped('');
              }}
            >
              <input placeholder={t('ui.ask_about')} value={typed} onInput={(e) => setTyped((e.target as HTMLInputElement).value)} />
            </form>
          </div>
        )}
        {d.ended && <button onClick={() => (ui.dialogue.value = null)}>{t('ui.close')}</button>}
      </div>
    </div>
  );
}
