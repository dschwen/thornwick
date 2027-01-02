import { t } from '../i18n';
import { game, quitToMenu } from '../session';
import { ui } from '../state/store';
export { endingOf, type Ending } from '../state/ending';

/** Quests that aren't the main thread: what the ending screen counts as side quests. */
const MAIN = new Set(['q_shadow', 'q_cure', 'q_epilogue']);

/**
 * The ending screen (ROADMAP 1): shown when the epilogue ends, or when Far Lantern falls.
 * It lists the party, the days taken and the choices made. The good endings let the
 * player play on; the bad one offers the way back to the menu, where the saves are.
 */
export function EndingScreen() {
  const ending = ui.ending.value;
  const g = game.value;
  if (!ending || !g) return null;
  void ui.version.value;
  const j = ui.journal.value;
  const party = g.cw.party();
  const days = Math.floor(ui.minutes.value / 1440) + 1;
  const done = (id: string) => j.quests.some((q) => q.id === id && q.complete);
  const side = j.quests.filter((q) => q.complete && !MAIN.has(q.id)).length;
  const choices: string[] = [t(`ui.ending_choice_${ending}`)];
  if (done('q_rats')) choices.push(t('ui.ending_rats'));
  if (j.flags.aumen_ruined) choices.push(t('ui.ending_aumen'));
  if (party.length > 1) choices.push(t('ui.ending_companions', { names: party.slice(1).map((p) => p.s.name ?? '').join(', ') }));
  choices.push(t('ui.ending_side', { n: side }));
  return (
    <div class="modal ending" data-testid="ending" data-ending={ending}>
      <div class="ui-panel ending-panel">
        <h2>{t(`ui.ending_${ending}`)}</h2>
        <p class="ending-text">{t(`ui.ending_${ending}_text`)}</p>
        <h3>{t('ui.ending_party')}</h3>
        <ul class="ending-party">
          {party.map((p) => (
            <li key={p.id}>
              {p.s.name} · {t(`class.${p.s.cls ?? 'warrior'}`)} · {t('ui.level')} {p.s.level ?? 1}
            </li>
          ))}
        </ul>
        <p class="ending-days">{t('ui.ending_days', { n: days })}</p>
        <h3>{t('ui.ending_choices')}</h3>
        <ul class="ending-choices">
          {choices.map((c) => (
            <li key={c}>{c}</li>
          ))}
        </ul>
        {ending === 'fallen' ? (
          <button class="primary" onClick={quitToMenu}>{t('ui.ending_reload')}</button>
        ) : (
          <button class="primary" onClick={() => (ui.ending.value = null)}>{t('ui.ending_continue')}</button>
        )}
      </div>
    </div>
  );
}
