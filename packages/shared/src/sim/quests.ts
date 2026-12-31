import type { QuestDef } from '../content/schema';
import { awardXp } from './combat';
import { dialogueSystem } from './dialogue';
import { countItems, giveItem } from './items';
import type { Simulation } from './simulation';

/** Quests are world-global (the co-op group shares them); journals list reached stages. */
export function setQuestStage(sim: Simulation, id: string, stage: number): void {
  const def = sim.db.quests.get(id);
  if (!def) return;
  const st = def.stages.find((s) => s.id === stage);
  if (!st) return;
  let q = sim.quests.get(id);
  if (q && (q.complete || q.stage === stage)) return;
  if (!q) {
    q = { stage, complete: false, log: [], base: 0 };
    sim.quests.set(id, q);
  }
  q.stage = stage;
  q.log.push(stage);
  q.complete = st.complete;
  q.base = st.objective?.type === 'kill' ? sim.kills[st.objective.creature] ?? 0 : 0;
  sim.message(null, q.log.length === 1 ? 'msg.quest_started' : q.complete ? 'msg.quest_complete' : 'msg.quest_updated', { quest: id });
  if (st.reward) grantReward(sim, st.reward);
  for (const p of sim.players.values()) p.journalDirty = true;
}

function grantReward(sim: Simulation, reward: NonNullable<QuestDef['stages'][number]['reward']>): void {
  for (const p of sim.players.values()) {
    if (reward.xp) awardXp(sim, p.id, reward.xp);
    const leader = sim.leaderOf(p.id);
    if (leader === null) continue;
    if (reward.gold) giveItem(sim, leader, 'gold', reward.gold);
    for (const it of reward.items) giveItem(sim, leader, it.item, it.qty);
  }
}

function objectiveMet(sim: Simulation, def: QuestDef, stageId: number, base: number): boolean {
  const st = def.stages.find((s) => s.id === stageId);
  const o = st?.objective;
  if (!o) return false;
  switch (o.type) {
    case 'have':
      for (const p of sim.players.values()) if (countItems(sim, sim.partyOf(p.id), o.item) >= o.qty) return true;
      return false;
    case 'kill':
      return (sim.kills[o.creature] ?? 0) - base >= o.count;
    case 'flag':
      return sim.flags[o.flag] === o.value || (o.value === true && !!sim.flags[o.flag]);
  }
}

/** Runs once per second: objectives, journal replication, dialogue range checks. */
export function questSystem(sim: Simulation): void {
  for (const [id, q] of sim.quests) {
    if (q.complete) continue;
    const def = sim.db.quests.get(id);
    if (!def) continue;
    const st = def.stages.find((s) => s.id === q.stage);
    if (st?.next !== undefined && objectiveMet(sim, def, q.stage, q.base)) setQuestStage(sim, id, st.next);
  }
  dialogueSystem(sim);
  flushJournals(sim);
}

export function flushJournals(sim: Simulation): void {
  for (const p of sim.players.values()) {
    if (!p.journalDirty) continue;
    p.journalDirty = false;
    sim.send(p.id, {
      t: 'journal',
      quests: [...sim.quests.entries()].map(([id, q]) => ({ id, stage: q.stage, complete: q.complete, log: [...q.log] })),
      keywords: [...p.keywords].sort(),
      flags: { ...sim.flags },
      playerFlags: { ...p.flags },
    });
  }
}
