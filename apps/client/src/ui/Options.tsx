import { useState } from 'preact/hooks';
import { audio } from '../audio/audio';
import { locale, LOCALES, setLocale, t } from '../i18n';
import { game } from '../session';
import { ACTIONS, autoPauseOptions, DEFAULT_KEYS, keyLabel, keyOf, settings, updateSettings, type Action, type Settings } from '../settings';
import { togglePanel } from '../state/store';

function Slider({ k, label }: { k: 'master' | 'music' | 'ambience' | 'sfx' | 'voice' | 'uiScale' | 'textSize'; label: string }) {
  const range = k === 'uiScale' || k === 'textSize' ? { min: 0.75, max: 1.5, step: 0.05 } : { min: 0, max: 1, step: 0.05 };
  return (
    <label class="field row">
      <span>{label}</span>
      <input
        type="range"
        {...range}
        value={settings.value[k]}
        onInput={(e) => {
          updateSettings({ [k]: Number((e.target as HTMLInputElement).value) } as Partial<Settings>);
          audio.applySettings(settings.value);
        }}
      />
      <span class="num">{Math.round(settings.value[k] * 100)}%</span>
    </label>
  );
}

function Toggle({ k, label }: { k: 'dyslexicFont' | 'colorblind' | 'reduceMotion' | 'autoPause' | 'pauseLowHp' | 'pauseSpell' | 'pauseRound' | 'showMarkers' | 'tacticalHold'; label: string }) {
  return (
    <label class="field row check">
      <input
        type="checkbox"
        checked={settings.value[k]}
        onChange={(e) => {
          updateSettings({ [k]: (e.target as HTMLInputElement).checked } as Partial<Settings>);
          if (k === 'autoPause' || k.startsWith('pause')) game.value?.send({ t: 'options', autoPause: autoPauseOptions() });
        }}
      />
      <span>{label}</span>
    </label>
  );
}

export function Options() {
  const s = settings.value;
  return (
    <div class="options">
      <label class="field row">
        <span>{t('ui.quality')}</span>
        <select
          value={s.quality}
          onChange={(e) => {
            const q = (e.target as HTMLSelectElement).value as Settings['quality'];
            if (q === 'auto') localStorage.removeItem('autoQuality');
            updateSettings({ quality: q });
            game.value?.applyQuality();
          }}
        >
          <option value="auto">Auto</option>
          {(['low', 'medium', 'high', 'ultra'] as const).map((q) => (
            <option value={q}>{t(`ui.quality_${q}`)}</option>
          ))}
        </select>
      </label>
      <Slider k="master" label={t('ui.volume_master')} />
      <Slider k="music" label={t('ui.volume_music')} />
      <Slider k="ambience" label={t('ui.volume_ambience')} />
      <Slider k="sfx" label={t('ui.volume_sfx')} />
      <Slider k="voice" label={t('ui.volume_voice')} />
      <label class="field row">
        <span>{t('ui.language')}</span>
        <select value={locale.value} onChange={(e) => setLocale((e.target as HTMLSelectElement).value)}>
          {LOCALES.map((l) => (
            <option value={l}>{l.toUpperCase()}</option>
          ))}
        </select>
      </label>
      <Slider k="uiScale" label={t('ui.ui_scale')} />
      <Slider k="textSize" label={t('ui.subtitle_size')} />
      <Toggle k="dyslexicFont" label={t('ui.font_dyslexic')} />
      <Toggle k="colorblind" label={t('ui.colorblind')} />
      <Toggle k="reduceMotion" label={t('ui.reduce_motion')} />
      <Toggle k="autoPause" label={t('ui.autopause')} />
      <Toggle k="pauseLowHp" label={t('ui.pause_lowhp')} />
      <Toggle k="pauseSpell" label={t('ui.pause_spell')} />
      <Toggle k="pauseRound" label={t('ui.pause_round')} />
      <Toggle k="showMarkers" label={t('ui.show_markers')} />
      <Toggle k="tacticalHold" label={t('ui.tactical_hold')} />
      <button onClick={() => togglePanel('keys', true)}>{t('ui.keybindings')}</button>
    </div>
  );
}

export function KeyBindings() {
  const [waiting, setWaiting] = useState<Action | null>(null);
  const keys = settings.value.keys;
  return (
    <div
      class="ui-panel keys-panel"
      tabIndex={0}
      ref={(el) => el?.focus()}
      onKeyDown={(e) => {
        if (!waiting) {
          if (e.code === 'Escape') togglePanel('keys', false);
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        if (['ShiftLeft', 'ShiftRight', 'ControlLeft', 'ControlRight', 'AltLeft', 'AltRight', 'MetaLeft'].includes(e.code)) return;
        updateSettings({ keys: { ...keys, [waiting]: keyOf(e) } });
        setWaiting(null);
      }}
    >
      <h2>{t('ui.keybindings')}</h2>
      <div class="keys-grid">
        {ACTIONS.map((a) => (
          <>
            <span>{a}</span>
            <button class={waiting === a ? 'on' : ''} onClick={() => setWaiting(a)}>
              {waiting === a ? t('ui.press_key') : keyLabel(keys[a])}
            </button>
          </>
        ))}
      </div>
      <div class="row">
        <button onClick={() => updateSettings({ keys: { ...DEFAULT_KEYS } })}>Reset</button>
        <button onClick={() => togglePanel('keys', false)}>{t('ui.close')}</button>
      </div>
    </div>
  );
}
