import { ATTRS } from '../content/schema';
import type { Entity } from '../ecs';
import type { EntityState } from '../net/protocol';
import { defenseOf } from './combat';
import { carryLimit, containerLoad, equipmentOf, wears } from './items';
import { isMoving } from './movement';
import type { Simulation } from './simulation';

const q = (v: number): number => Math.round(v * 100) / 100;

/**
 * Build the replicated view of an entity. Positions are quantised to centimetres
 * (and yaw to milliradians) so the binary codec can send them as integers.
 */
export function buildEntityState(sim: Simulation, e: Entity, viewer: string | null): EntityState | null {
  const w = sim.world;
  const t = w.get(e, 'transform');
  const actor = w.get(e, 'actor');
  const item = w.get(e, 'item');
  const usable = w.get(e, 'usable');
  const s: EntityState = { id: e };
  if (t) {
    s.region = t.region;
    s.x = q(t.x);
    s.z = q(t.z);
    s.yaw = Math.round(t.yaw * 1000) / 1000;
    s.lv = t.level ?? 0;
  } else s.region = null;

  if (actor) {
    const st = w.get(e, 'stats');
    s.t = 'actor';
    s.def = actor.def;
    s.name = actor.name;
    s.kind = actor.kind;
    s.model = actor.model;
    s.color = actor.color;
    s.faction = actor.faction;
    s.hostile = viewer !== null && actor.kind === 'monster' && sim.db.hostile('player', actor.faction);
    s.dead = actor.dead;
    s.moving = isMoving(sim, e);
    s.activity = actor.activity;
    s.action = actor.action;
    s.actionSeq = actor.actionSeq;
    s.owner = w.get(e, 'owner')?.playerId ?? null;
    if (st) {
      s.hp = st.hp;
      s.maxHp = st.maxHp;
    }
    const equip: Record<string, string> = {};
    for (const [slot, it] of equipmentOf(sim, e)) equip[slot] = w.get(it, 'item')!.def;
    s.equip = equip;
    s.effects = (w.get(e, 'effects')?.list ?? []).map((x) => x.id);
    if (w.has(e, 'container') && actor.dead) s.container = true;
    if (viewer !== null && s.owner === viewer && st) {
      s.level = st.level;
      s.xp = st.xp;
      s.cls = st.cls;
      s.attrs = ATTRS.map((a) => st.attrs[a]);
      s.skills = { ...st.skills };
      s.mp = st.mp;
      s.maxMp = st.maxMp;
      s.abilities = [...st.abilities];
      s.talents = [...(st.talents ?? [])];
      s.joined = w.get(e, 'owner')?.joined ?? 0;
      s.picks = [...(st.picks ?? [])];
      s.points = st.points ?? 0;
      s.cooldowns = Object.fromEntries(Object.entries(st.cooldowns).map(([k, v]) => [k, Math.max(0, Math.round((v - sim.time) * 10) / 10)]));
      s.ai = w.get(e, 'combatant')?.ai;
      const load = containerLoad(sim, e);
      s.load = Math.round(load.weight * 10) / 10;
      s.capacity = Math.round(carryLimit(sim, e) * 10) / 10;
      s.defense = defenseOf(sim, e);
    }
    return s;
  }
  if (usable) {
    s.t = 'usable';
    s.def = usable.def;
    s.usable = usable.kind;
    s.open = usable.open;
    s.locked = usable.locked;
    if (usable.stack) s.stack = usable.stack;
    s.container = w.has(e, 'container');
    s.text = usable.text;
    return s;
  }
  if (item) {
    s.t = 'item';
    s.def = item.def;
    s.qty = item.qty;
    // Always present for gear that wears, so a repair (condition back to new) replicates.
    if (item.cond !== undefined || wears(sim.db.items.get(item.def))) s.cond = item.cond ?? 1;
    s.parent = w.get(e, 'contained')?.parent ?? w.get(e, 'equipped')?.owner ?? null;
    s.slot = w.get(e, 'equipped')?.slot ?? null;
    s.container = w.has(e, 'container');
    return s;
  }
  return null;
}
