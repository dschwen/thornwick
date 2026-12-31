import { t } from '../i18n';
import { game, openToCoop, quitToMenu } from '../session';
import { togglePanel, toast, ui } from '../state/store';
import { Options } from './Options';

function download(name: string, text: string): void {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

export function GameMenu() {
  const g = game.value;
  if (!g) return null;
  const local = ui.mode.value === 'local';
  return (
    <div class="modal">
      <div class="ui-panel game-menu">
        <h2>{t('ui.paused')}</h2>
        <button class="primary" onClick={() => togglePanel('menu', false)}>{t('ui.resume')}</button>
        {local && (
          <button
            onClick={() => {
              g.send({ t: 'save' });
              togglePanel('menu', false);
            }}
          >
            {t('ui.save')}
          </button>
        )}
        {local && (
          <button
            class="open-coop"
            onClick={() => {
              togglePanel('menu', false);
              void openToCoop(`${g.opts.name}'s world`, g.opts.name);
            }}
          >
            {t('ui.open_coop')}
          </button>
        )}
        {local && (
          <button
            onClick={async () => {
              const log = await g.exportLog();
              if (log) download(`replay-${Date.now()}.json`, log);
              else toast('Replay unavailable');
            }}
          >
            {t('ui.replay')} ⤓
          </button>
        )}
        <button onClick={() => g.send({ t: 'exportParty' })}>{t('ui.export_party')} ⤓</button>
        <details>
          <summary>{t('ui.options')}</summary>
          <Options />
        </details>
        <button class="danger" onClick={quitToMenu}>{t('ui.main_menu')}</button>
      </div>
    </div>
  );
}
