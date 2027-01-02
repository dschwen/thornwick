import { ATTRS, OVERLOAD, repairCost, salePrice, SKILLS, skillCap, SLOTS, WORN, type EntityState, type Slot } from '@world/shared';
import { db } from '../content';
import { itemName, t } from '../i18n';
import { clearUseWith, useWithPending } from '../game';
import { game as session } from '../session';
import { togglePanel, ui, type ContextAction } from '../state/store';
import type { ClientEntity } from '../state/clientWorld';
import { touchItemDrag } from './drag';


const ICON: Record<string, string> = {
  sword: '🗡', dagger: '🔪', axe: '🪓', mace: '🔨', staff: '🪄', bow: '🏹', shield: '🛡', helm: '⛑', armor: '🦺', robe: '👘', boots: '🥾',
  bread: '🍞', apple: '🍎', mug: '🍺', flask: '🧴', potion: '🧪', bag: '🎒', pouch: '👝', rope: '🪢', pick: '🗝', sheaf: '🌾', sack: '🛍',
  ore: '🪨', ingot: '🧱', pelt: '🐺', flower: '🌸', hammer: '🔨', book: '📕', key: '🔑', crown: '👑', coins: '🪙',
};

export function itemIcon(def: string): string {
  return ICON[db.items.get(def)?.look.shape ?? ''] ?? '◆';
}

/** Tooltip line for gear that wears (DESIGN.md §8.4): "Condition: 62% (worn)". */
function conditionText(e: ClientEntity): string {
  const c = e.s.cond;
  if (c === undefined) return '';
  const state = c <= 0 ? ` (${t('ui.broken')})` : c < WORN ? ` (${t('ui.worn')})` : '';
  return `\n${t('ui.condition')}: ${Math.round(c * 100)}%${state}`;
}

function ItemSlot({ e, onUse, menu }: { e: ClientEntity; onUse: (e: ClientEntity) => void; menu: (e: ClientEntity, x: number, y: number) => void }) {
  const def = db.items.get(e.s.def ?? '');
  const color = `#${(def?.look.color ?? 0x888888).toString(16).padStart(6, '0')}`;
  return (
    <div
      class="item"
      draggable
      title={`${itemName(e.s.def ?? '')} — ${t(`item.${e.s.def}.desc`)}${def ? `\n${t('ui.weight')}: ${def.weight}` : ''}${conditionText(e)}`}
      onDragStart={(ev) => ev.dataTransfer?.setData('text/plain', String(e.id))}
      data-item={e.id}
      onPointerDown={(ev) =>
        touchItemDrag(
          ev,
          ev.currentTarget as HTMLElement,
          (to) => session.value?.send({ t: 'moveItem', item: e.id, to: to as never }),
          (x, y) => menu(e, x, y),
        )
      }
      onDblClick={() => onUse(e)}
      onContextMenu={(ev) => {
        ev.preventDefault();
        menu(e, ev.clientX, ev.clientY);
      }}
      style={{ borderColor: color }}
    >
      <span class="icon">{itemIcon(e.s.def ?? '')}</span>
      {(e.s.qty ?? 1) > 1 && <span class="qty">{e.s.qty}</span>}
      {e.s.cond !== undefined && e.s.cond < WORN && <span class={`cond ${e.s.cond <= 0 ? 'broken' : 'worn'}`} title={t(e.s.cond <= 0 ? 'ui.broken' : 'ui.worn')}>{e.s.cond <= 0 ? '✖' : '!'}</span>}
    </div>
  );
}

/** Drop handling shared by every item area. */
function dropTo(to: { container: number } | { equip: Slot; actor: number } | { ground: number }) {
  return {
    // Touch drops (ROADMAP 7) find their target through this attribute.
    'data-drop': JSON.stringify(to),
    onDragOver: (ev: DragEvent) => ev.preventDefault(),
    onDrop: (ev: DragEvent) => {
      ev.preventDefault();
      const item = Number(ev.dataTransfer?.getData('text/plain'));
      const g = session.value;
      if (!item || !g) return;
      const qty = ev.shiftKey ? 1 : undefined;
      g.send({ t: 'moveItem', item, to, qty });
    },
  };
}

function useItem(actor: number, e: ClientEntity): void {
  const g = session.value!;
  const def = db.items.get(e.s.def ?? '');
  if (useWithPending !== null) {
    g.send({ t: 'useWith', id: actor, item: e.id, target: useWithPending });
    clearUseWith();
    return;
  }
  if (!def) return;
  if (def.consumable) g.send({ t: 'consume', id: actor, item: e.id });
  else if (def.slot && !e.s.slot) g.send({ t: 'moveItem', item: e.id, to: { equip: def.slot, actor } });
  else if (e.s.slot) g.send({ t: 'moveItem', item: e.id, to: { container: actor } });
  else if (def.use || def.container) g.send({ t: 'use', id: actor, target: e.id });
}

function itemMenu(actor: number, e: ClientEntity, x: number, y: number): void {
  const g = session.value!;
  const def = db.items.get(e.s.def ?? '');
  const a: ContextAction[] = [];
  if (def?.consumable) a.push({ label: t('ui.consume'), run: () => g.send({ t: 'consume', id: actor, item: e.id }) });
  if (def?.slot && !e.s.slot) a.push({ label: t('ui.equip'), run: () => g.send({ t: 'moveItem', item: e.id, to: { equip: def.slot!, actor } }) });
  if (e.s.slot) a.push({ label: t('ui.unequip'), run: () => g.send({ t: 'moveItem', item: e.id, to: { container: actor } }) });
  if (def?.use || def?.container) a.push({ label: t('ui.use'), run: () => g.send({ t: 'use', id: actor, target: e.id }) });
  a.push({ label: t('ui.use_with'), run: () => (ui.targeting.value = { kind: 'useWith', actor, item: e.id }) });
  a.push({ label: t('ui.drop'), run: () => g.send({ t: 'moveItem', item: e.id, to: { ground: actor } }) });
  ui.context.value = { x, y, title: itemName(e.s.def ?? ''), actions: a };
}

export function Inventory() {
  const g = session.value;
  void ui.version.value;
  const tab = ui.inventoryTab.value;
  const setTab = (v: 'pack' | 'stats'): void => void (ui.inventoryTab.value = v);
  if (!g) return null;
  const party = g.cw.party();
  const actorId = ui.inventoryActor.value ?? party[0]?.id;
  const actor = actorId !== undefined ? g.cw.get(actorId) : undefined;
  if (!actor) return null;
  const s = actor.s;
  const eq = g.cw.equipment(actor.id);
  const pack = g.cw.pack(actor.id);
  const bags = pack.filter((p) => p.s.container);
  return (
    <div class="ui-panel inventory">
      <div class="panel-head">
        <h2>{t('ui.inventory')}</h2>
        <div class="tabs">
          {party.map((p) => (
            <button class={p.id === actor.id ? 'on' : ''} onClick={() => (ui.inventoryActor.value = p.id)} {...dropTo({ container: p.id })}>
              {p.s.name}
            </button>
          ))}
        </div>
        <button class="close" onClick={() => togglePanel('inventory', false)}>✕</button>
      </div>
      <div class="tabs small">
        <button class={tab === 'pack' ? 'on' : ''} onClick={() => setTab('pack')}>{t('ui.equipment')}</button>
        <button class={tab === 'stats' ? 'on' : ''} onClick={() => setTab('stats')}>{t('ui.character')}</button>
      </div>
      {tab === 'pack' ? (
        <div class="inv-body">
          <div class="doll">
            {SLOTS.map((slot) => {
              const it = eq.get(slot);
              return (
                <div class={`slot slot-${slot}`} {...dropTo({ equip: slot, actor: actor.id })}>
                  <span class="slot-label">{t(`slot.${slot}`)}</span>
                  {it && <ItemSlot e={it} onUse={(x) => useItem(actor.id, x)} menu={(x, cx, cy) => itemMenu(actor.id, x, cx, cy)} />}
                </div>
              );
            })}
            <div class="doll-stats">
              <div>{t('ui.defense')}: {s.defense}</div>
              <div
                class={s.load !== undefined && s.capacity !== undefined && s.load > s.capacity ? 'warn' : ''}
                title={s.capacity !== undefined ? t('ui.carry_hint', { max: Math.round(s.capacity * OVERLOAD * 10) / 10 }) : undefined}
              >
                {t('ui.carry')}: {s.load} / {s.capacity}
                {s.load !== undefined && s.capacity !== undefined && s.load > s.capacity && (
                  <span> · {t(s.load > s.capacity * OVERLOAD ? 'ui.overloaded' : 'ui.burdened')}</span>
                )}
              </div>
              <div>🪙 {g.cw.children(actor.id).filter((c) => c.s.def === 'gold').reduce((n, c) => n + (c.s.qty ?? 0), 0)}</div>
            </div>
          </div>
          <div class="pack" {...dropTo({ container: actor.id })}>
            <div class="pack-label">{t('ui.pack')}</div>
            <div class="grid">
              {pack.map((it) => (
                <ItemSlot e={it} onUse={(x) => useItem(actor.id, x)} menu={(x, cx, cy) => itemMenu(actor.id, x, cx, cy)} />
              ))}
            </div>
            {bags.map((b) => (
              <div class="bag" {...dropTo({ container: b.id })}>
                <div class="pack-label">{itemName(b.s.def ?? '')}</div>
                <div class="grid">
                  {g.cw.children(b.id).map((it) => (
                    <ItemSlot e={it} onUse={(x) => useItem(actor.id, x)} menu={(x, cx, cy) => itemMenu(actor.id, x, cx, cy)} />
                  ))}
                </div>
              </div>
            ))}
            <div class="ground-drop" {...dropTo({ ground: actor.id })}>⤓ {t('ui.drop')}</div>
          </div>
        </div>
      ) : (
        <div class="stats">
          <div>
            {t(`class.${s.cls}`)} · {t('ui.level')} {s.level} · {t('ui.xp')} {s.xp}
          </div>
          <div>
            {t('ui.hp')} {s.hp}/{s.maxHp} · {t('ui.mp')} {s.mp}/{s.maxMp} · {t('ui.defense')} {s.defense}
          </div>
          <table>
            <tbody>
              {ATTRS.map((a, i) => (
                <tr>
                  <td>{t(`attr.${a}`)}</td>
                  <td class="num">{s.attrs?.[i]}</td>
                  <td class="num dim">{s.attrs ? `${Math.floor((s.attrs[i]! - 10) / 2) >= 0 ? '+' : ''}${Math.floor((s.attrs[i]! - 10) / 2)}` : ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <table>
            <tbody>
              {Object.entries(s.skills ?? {}).map(([k, v]) => (
                <tr>
                  <td>{t(`skill.${k}`)}</td>
                  <td class="num">{v}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {!!s.talents?.length && (
            <ul class="talents">
              {s.talents.map((id) => (
                <li title={t(`talent.${id}.desc`)}>★ {t(`talent.${id}`)}</li>
              ))}
            </ul>
          )}
          <LevelUp id={actor.id} s={s} />
          {party.length > 1 && party[0]!.id !== actor.id && (
            <button class="dismiss" onClick={() => g.send({ t: 'dismiss', id: actor.id })} title={t('ui.dismiss_confirm', { name: s.name ?? '' })}>
              {t('ui.dismiss')}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/** Open chests, barrels and corpses. */
export function Containers() {
  const g = session.value;
  void ui.version.value;
  if (!g) return null;
  return (
    <>
      {ui.openContainers.value.map((id, i) => {
        const c = g.cw.get(id);
        if (!c) return null;
        const items = g.cw.children(id);
        const actor = g.actorFor(c) ?? g.cw.party()[0]?.id;
        return (
          <div class="ui-panel container-win" style={{ top: `${120 + i * 30}px`, left: `${80 + i * 30}px` }} {...dropTo({ container: id })}>
            <div class="panel-head">
              <h3>{g.nameOf(c)}</h3>
              <button class="close" onClick={() => g.closeContainer(id)}>✕</button>
            </div>
            <div class="grid">
              {items.map((it) => (
                <div onClick={() => actor !== undefined && g.send({ t: 'take', id: actor, item: it.id })}>
                  <ItemSlot e={it} onUse={() => actor !== undefined && g.send({ t: 'take', id: actor, item: it.id })} menu={() => {}} />
                </div>
              ))}
              {!items.length && <span class="dim">—</span>}
            </div>
            <button disabled={!items.length || actor === undefined} onClick={() => items.forEach((it) => g.send({ t: 'take', id: actor!, item: it.id }))}>
              {t('ui.take_all')}
            </button>
          </div>
        );
      })}
    </>
  );
}

export function Shop() {
  const g = session.value;
  const shop = ui.shop.value;
  void ui.version.value;
  if (!g || !shop) return null;
  const actor = ui.selection.value[0] ?? g.cw.party()[0]?.id;
  const gold = g.cw.partyCount('gold');
  const sellable = actor !== undefined ? g.cw.pack(actor).filter((i) => i.s.def !== 'gold' && (db.items.get(i.s.def ?? '')?.value ?? 0) > 0) : [];
  const merchant = g.cw.get(shop.merchant);
  // Worn gear anywhere in the party, worn or packed, for a smith to mend.
  const mendable = g.cw.party().flatMap((p) => g.cw.children(p.id)).flatMap((i) => [i, ...g.cw.children(i.id)]).filter((i) => i.s.cond !== undefined && i.s.cond < 1);
  return (
    <div class="ui-panel shop">
      <div class="panel-head">
        <h2>{merchant ? g.nameOf(merchant) : t('ui.buy')}</h2>
        <span>🪙 {gold}</span>
        <button class="close" onClick={() => (ui.shop.value = null)}>✕</button>
      </div>
      {!shop.open && <p class="warn">{t('ui.shop_closed')}</p>}
      <div class="cols">
        <div>
          <h3>{t('ui.buy')}</h3>
          {shop.stock.map((s) => (
            <div class="shop-row">
              <span class="icon">{itemIcon(s.item)}</span>
              <span class="grow" title={t(`item.${s.item}.desc`)}>{itemName(s.item)}</span>
              <span class="dim">×{s.qty}</span>
              <span>{s.price} 🪙</span>
              <button disabled={!shop.open || s.qty < 1 || gold < s.price || actor === undefined} onClick={() => g.send({ t: 'buy', shop: shop.shop, item: s.item, qty: 1, actor: actor! })}>
                {t('ui.buy')}
              </button>
            </div>
          ))}
        </div>
        <div>
          <h3>{t('ui.sell')}</h3>
          {sellable.map((i) => {
            const price = salePrice(db.items.get(i.s.def ?? '')?.value ?? 0, shop.sellMul, i.s.cond ?? 1);
            return (
              <div class="shop-row">
                <span class="icon">{itemIcon(i.s.def ?? '')}</span>
                <span class="grow">{itemName(i.s.def ?? '')}{(i.s.qty ?? 1) > 1 ? ` ×${i.s.qty}` : ''}{i.s.cond !== undefined && i.s.cond < 1 ? ` · ${Math.round(i.s.cond * 100)}%` : ''}</span>
                <span>{price} 🪙</span>
                <button disabled={!shop.open} onClick={() => g.send({ t: 'sell', shop: shop.shop, item: i.id, actor: actor! })}>
                  {t('ui.sell')}
                </button>
              </div>
            );
          })}
        </div>
        {shop.repairs && (
          <div>
            <h3>{t('ui.repair')}</h3>
            {mendable.map((i) => {
              const cost = repairCost(db.items.get(i.s.def ?? '')?.value ?? 0, i.s.cond ?? 1);
              return (
                <div class="shop-row">
                  <span class="icon">{itemIcon(i.s.def ?? '')}</span>
                  <span class="grow">{itemName(i.s.def ?? '')} · {Math.round((i.s.cond ?? 1) * 100)}%</span>
                  <span>{cost} 🪙</span>
                  <button disabled={!shop.open || gold < cost} onClick={() => g.send({ t: 'repair', shop: shop.shop, item: i.id, actor: actor! })}>
                    {t('ui.repair')}
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

export function Craft() {
  const g = session.value;
  const c = ui.craft.value;
  void ui.version.value;
  if (!g || !c) return null;
  const actor = ui.selection.value[0] ?? g.cw.party()[0]?.id;
  return (
    <div class="ui-panel craft">
      <div class="panel-head">
        <h2>{t(`station.${c.kind}`)}</h2>
        <button class="close" onClick={() => (ui.craft.value = null)}>✕</button>
      </div>
      {!c.recipes.length && <p>{t('ui.no_recipes')}</p>}
      {c.recipes.map((rid) => {
        const r = db.recipes.get(rid);
        if (!r) return null;
        const ok = r.inputs.every((i) => g.cw.partyCount(i.item) >= i.qty);
        return (
          <div class="craft-row">
            <div class="grow">
              <b>{t(`recipe.${rid}`)}</b>
              <div class="dim">
                {t('ui.ingredients')}:{' '}
                {r.inputs.map((i) => (
                  <span class={g.cw.partyCount(i.item) >= i.qty ? '' : 'warn'}>
                    {i.qty}× {itemName(i.item)}{' '}
                  </span>
                ))}
                → {r.outputs.map((o) => `${o.qty}× ${itemName(o.item)}`).join(', ')}
              </div>
            </div>
            <button disabled={!ok || actor === undefined} onClick={() => g.send({ t: 'craft', station: c.station, recipe: rid, actor: actor! })}>
              {t('ui.craft')}
            </button>
          </div>
        );
      })}
    </div>
  );
}

/**
 * Level-up choices (ROADMAP 5): the open talent choice of the earliest level, and skill
 * points to spend. The host validates both (learnTalent, trainSkill).
 */
function LevelUp({ id, s }: { id: number; s: EntityState }) {
  const g = session.value;
  if (!g || (!s.picks?.length && !s.points)) return null;
  const cls = s.cls ? db.classes.get(s.cls) : undefined;
  const level = s.picks?.length ? Math.min(...s.picks) : null;
  const choice = level !== null ? cls?.choices.find((c) => c.level === level) : undefined;
  const cap = skillCap(s.level ?? 1);
  return (
    <div class="levelup" data-testid="levelup">
      <h3>{t('ui.level_up')}</h3>
      {choice && (
        <div class="talent-choice">
          <div>{t('ui.choose_talent')} ({t('ui.level')} {level})</div>
          {choice.options.map((opt) => (
            <button class="talent-option" onClick={() => g.send({ t: 'learnTalent', id, talent: opt })}>
              <b>{t(`talent.${opt}`)}</b> <small>{t(`talent.${opt}.desc`)}</small>
            </button>
          ))}
        </div>
      )}
      {!!s.points && (
        <div class="skill-points">
          <div>
            {t('ui.skill_points')}: <b>{s.points}</b>
          </div>
          {SKILLS.map((k) => (
            <div class="skill-row">
              <span>{t(`skill.${k}`)}</span>
              <span class="num">{s.skills?.[k] ?? 0}</span>
              <button class="mini" aria-label={`${t('ui.train')} ${t(`skill.${k}`)}`} disabled={(s.skills?.[k] ?? 0) >= cap} onClick={() => g.send({ t: 'trainSkill', id, skill: k })}>+</button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
