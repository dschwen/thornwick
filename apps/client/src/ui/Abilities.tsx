import { db } from '../content';
import { t } from '../i18n';
import { game } from '../session';
import { togglePanel, ui } from '../state/store';

/** Spellbook: every party member's abilities, including those not yet learned. */
export function Abilities() {
  const g = game.value;
  void ui.version.value;
  if (!g) return null;
  return (
    <div class="ui-panel abilities-panel">
      <div class="panel-head">
        <h2>{t('ui.abilities')}</h2>
        <button class="close" onClick={() => togglePanel('abilities', false)}>✕</button>
      </div>
      {g.cw.party().map((p) => {
        const cls = db.classes.get(p.s.cls ?? '');
        return (
          <div class="ab-member">
            <h3>
              {p.s.name} <small>{t(`class.${p.s.cls}`)} {p.s.level}</small>
            </h3>
            {cls?.abilities.map((a) => {
              const def = db.abilities.get(a.ability)!;
              const known = p.s.abilities?.includes(a.ability);
              return (
                <div class={`ab-row ${known ? '' : 'locked'}`}>
                  <span class="glyph">{def.kind === 'spell' ? '✦' : '⚔'}</span>
                  <div class="grow">
                    <b>{t(`ability.${a.ability}`)}</b> <small class="dim">{known ? '' : `${t('ui.level')} ${a.level}`}</small>
                    <div class="dim">{t(`ability.${a.ability}.desc`)}</div>
                  </div>
                  <small>{def.cost ? t('ui.mp_cost', { n: def.cost }) : ''} · {def.cooldown}s</small>
                  {known && (
                    <button
                      disabled={p.s.dead}
                      onClick={() => {
                        togglePanel('abilities', false);
                        if (def.target === 'self') g.send({ t: 'cast', id: p.id, ability: a.ability, target: p.id });
                        else ui.targeting.value = { kind: 'ability', caster: p.id, ability: a.ability, target: def.target, radius: def.radius };
                      }}
                    >
                      ▶
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        );
      })}
    </div>
  );
}
