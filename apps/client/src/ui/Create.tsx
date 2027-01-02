import { useState } from 'preact/hooks';
import { ATTRS, ATTR_MAX, ATTR_MIN, BUILD_POINTS, LEADER_COLORS, attrCost, buildCost, buildError, defaultBuild, maxHpFor, maxMpFor, type Attrs6, type LeaderBuild } from '@world/shared';
import { db } from '../content';
import { t } from '../i18n';

const hex = (c: number): string => `#${c.toString(16).padStart(6, '0')}`;

/**
 * The creation screen (ROADMAP 5): the player builds their own leader. A class with its
 * kit, a colour, and attributes bought with points; the host checks the build again.
 */
export function Create({ name, onName, onBegin, onBack }: { name: string; onName(n: string): void; onBegin(b: LeaderBuild): void; onBack(): void }) {
  const classes = db.bundle.classes;
  const [cls, setCls] = useState(classes[0]!.id);
  const [color, setColor] = useState<number>(LEADER_COLORS[0]);
  const [attrs, setAttrs] = useState<Attrs6>(() => defaultBuild(name, classes[0]!.id, classes[0]!.attrs).attrs);
  const def = db.classes.get(cls)!;
  const spent = buildCost(attrs);
  const left = BUILD_POINTS - spent;
  const build: LeaderBuild = { name: name.trim(), cls, color, attrs };
  const error = buildError(build, new Set(classes.map((c) => c.id)));
  const pickClass = (id: string): void => {
    setCls(id);
    setAttrs(defaultBuild(name, id, db.classes.get(id)!.attrs).attrs);
  };
  const step = (a: (typeof ATTRS)[number], d: number): void => {
    const next = { ...attrs, [a]: attrs[a] + d };
    if (next[a] < ATTR_MIN || next[a] > ATTR_MAX || buildCost(next) > BUILD_POINTS) return;
    setAttrs(next);
  };
  const kit = def.kit.map((g) => `${g.qty > 1 ? `${g.qty}× ` : ''}${t(`item.${g.item}`)}`).join(', ');
  return (
    <div class="create">
      <h2>{t('ui.create_title')}</h2>
      <label class="field">
        {t('ui.leader_name')}
        <input value={name} maxLength={24} onInput={(e) => onName((e.target as HTMLInputElement).value)} />
      </label>
      {/* A portrait rendered in Blender from the character model (ROADMAP 8); hidden if missing. */}
      <img
        class="create-portrait"
        key={cls}
        src={`/assets/portraits/portrait_${cls}.png`}
        alt=""
        data-testid="class-portrait"
        onError={(e) => ((e.currentTarget as HTMLImageElement).style.display = 'none')}
      />
      <div class="create-row classes" role="radiogroup" aria-label={t('ui.class')}>
        {classes.map((c) => (
          <button role="radio" aria-checked={c.id === cls} class={c.id === cls ? 'on' : ''} onClick={() => pickClass(c.id)}>
            {t(`class.${c.id}`)}
          </button>
        ))}
      </div>
      <div class="create-row colors" role="radiogroup" aria-label={t('ui.color')}>
        {LEADER_COLORS.map((c) => (
          <button role="radio" aria-checked={c === color} aria-label={hex(c)} class={`swatch ${c === color ? 'on' : ''}`} style={{ background: hex(c) }} onClick={() => setColor(c)} />
        ))}
      </div>
      <div class="create-attrs">
        <div class="points">
          {t('ui.points_left')}: <b data-testid="points-left">{left}</b> / {BUILD_POINTS}
        </div>
        {ATTRS.map((a) => (
          <div class="attr-row">
            <span class="attr-name">{t(`attr.${a}`)}</span>
            <button class="mini" aria-label={`${t(`attr.${a}`)} −`} disabled={attrs[a] <= ATTR_MIN} onClick={() => step(a, -1)}>−</button>
            <b class="attr-value">{attrs[a]}</b>
            <button class="mini" aria-label={`${t(`attr.${a}`)} +`} disabled={attrs[a] >= ATTR_MAX || attrCost(attrs[a] + 1) - attrCost(attrs[a]) > left} onClick={() => step(a, 1)}>+</button>
            {def.primary === a && <small class="primary">{t('ui.primary')}</small>}
          </div>
        ))}
      </div>
      <div class="create-summary">
        <div>
          {t('ui.hp')} {maxHpFor(def, 1, attrs)}
          {maxMpFor(def, 1, attrs) > 0 && ` · ${t('ui.mp')} ${maxMpFor(def, 1, attrs)}`}
        </div>
        <div>
          <small>{t('ui.starting_kit')}: {kit}</small>
        </div>
        <div>
          <small>{t('ui.abilities')}: {def.abilities.filter((a) => a.level <= 1).map((a) => t(`ability.${a.ability}`)).join(', ')}</small>
        </div>
      </div>
      <div class="menu-buttons">
        <button class="primary" disabled={error !== null} onClick={() => onBegin(build)}>{t('ui.begin')}</button>
        <button onClick={onBack}>{t('ui.back')}</button>
      </div>
    </div>
  );
}
