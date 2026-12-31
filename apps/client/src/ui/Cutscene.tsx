import { useEffect } from 'preact/hooks';
import { t } from '../i18n';
import { ui } from '../state/store';

/** Cutscene overlay (DESIGN.md §12.5): letterbox bars, the caption, fades and the flash. */
export function Cutscene() {
  const c = ui.cutscene.value;
  useEffect(() => {
    const key = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' && e.key !== ' ') return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (ui.cutscene.value?.skippable) ui.cutscene.value = null;
    };
    addEventListener('keydown', key, true);
    return () => removeEventListener('keydown', key, true);
  }, []);
  if (!c) return null;
  return (
    <div class="cutscene">
      <div class="bar top" />
      <div class="bar bottom">
        {c.text && (
          <p class="caption">
            {c.speaker && <b>{t(c.speaker)}: </b>}
            {t(c.text)}
          </p>
        )}
        {c.skippable && (
          <button class="skip" onClick={() => (ui.cutscene.value = null)}>
            {t('ui.skip')} ⏭
          </button>
        )}
      </div>
      <div class="veil" style={{ opacity: c.black }} />
      <div class="flash" style={{ opacity: c.flash }} />
    </div>
  );
}
