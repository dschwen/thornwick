import { sameSpace } from './space';
import { dismiss, recruit } from './spawn';
import { Story } from 'inkjs';
import { sail } from './voyage';
import type { Entity } from '../ecs';
import { check } from '../rules/rules';
import { countItems, giveItem, goldOf, takeItems } from './items';
import { stopMoving } from './movement';
import { setQuestStage } from './quests';
import type { FlagValue, Simulation } from './simulation';
import { openShop } from './trade';

/**
 * Ink-driven conversations with a U7-style keyword layer (DESIGN.md §11.4).
 * Stories run on the host; clients only render lines, choices and topics.
 * Text may contain [[keyword]] markers: the player learns the keyword and the
 * client renders it as a clickable topic.
 */
export interface DialogueSession {
  npc: Entity;
  speaker: Entity;
  storyId: string;
  story: Story;
  player: string;
  /** Co-op (DESIGN.md §11.4): other players near the speaker watch along… */
  watchers: Set<string>;
  /** …and vote on the current choices (player → choice index); cleared as choices change. */
  votes: Map<string, number>;
}

/** Other players' leaders within this distance of the NPC watch a conversation. */
export const WATCH_RADIUS = 12;

/** Ink functions every story may call. Declared automatically by the content build. */
export const INK_EXTERNALS = [
  'learn(kw)',
  'flag(name)',
  'setFlag(name, value)',
  'pflag(name)',
  'setPflag(name, value)',
  'quest(id)',
  'setQuest(id, stage)',
  'has(item, qty)',
  'take(item, qty)',
  'give(item, qty)',
  'gold()',
  'pay(amount)',
  'check(skill, dc)',
  'shop()',
  'hour()',
  'name()',
  'script(id)',
  'kills(creature)',
  'sail(route)',
  'recruit(cls)',
  'approve(companion, amount)',
  'inParty(companion)',
  'rep(faction)',
  'addRep(faction, amount)',
  'near(creature, metres)',
  'follow(creature, on)',
] as const;

/** A companion whose approval falls to this leaves the party (ROADMAP 5). */
export const LEAVE_AT = -5;

/** `[[id]]` or `[[id=shown word]]`: a keyword the party learns, shown in the player's language (DESIGN.md §12.2). */
const KEYWORD = /\[\[([a-z_]+)(?:=([^\]]+))?\]\]/g;

/** Fold a typed or shown word for lookup: lower case, no accents, ß → ss, spaces → _. */
export function foldKeyword(s: string): string {
  return s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/ß/g, 'ss').toLowerCase().trim().replace(/\s+/g, '_');
}
const storyCache = new Map<string, unknown>();

function loadStory(json: string): Story {
  let parsed = storyCache.get(json);
  if (!parsed) {
    parsed = JSON.parse(json);
    storyCache.set(json, parsed);
  }
  return new Story(parsed as never);
}

function bindExternals(sim: Simulation, s: DialogueSession): void {
  const { story, player, speaker } = s;
  const party = (): Entity[] => sim.partyOf(player);
  const bind = (name: string, fn: (...args: never[]) => unknown): void => story.BindExternalFunction(name, fn as never, false);
  bind('learn', (kw: string) => sim.learn(player, String(kw)));
  bind('flag', (name: string) => (sim.flags[String(name)] ?? 0) as FlagValue);
  bind('setFlag', (name: string, value: FlagValue) => sim.setFlag(String(name), value));
  bind('pflag', (name: string) => (sim.players.get(player)?.flags[String(name)] ?? 0) as FlagValue);
  bind('setPflag', (name: string, value: FlagValue) => sim.setPlayerFlag(player, String(name), value));
  bind('quest', (id: string) => sim.quests.get(String(id))?.stage ?? 0);
  bind('setQuest', (id: string, stage: number) => setQuestStage(sim, String(id), Number(stage)));
  bind('has', (item: string, qty: number) => countItems(sim, party(), String(item)) >= Number(qty || 1));
  bind('take', (item: string, qty: number) => takeItems(sim, party(), String(item), Number(qty || 1)));
  bind('give', (item: string, qty: number) => {
    giveItem(sim, speaker, String(item), Number(qty || 1));
    sim.message(player, 'msg.received', { item: String(item), qty: Number(qty || 1) });
  });
  bind('gold', () => goldOf(sim, party()));
  bind('pay', (amount: number) => takeItems(sim, party(), 'gold', Number(amount)));
  bind('check', (skill: string, dc: number) => {
    const st = sim.world.get(speaker, 'stats')!;
    const r = check(st, String(skill), Number(dc), sim.rng);
    sim.message(player, r.success ? 'msg.check_ok' : 'msg.check_fail', { skill: String(skill), roll: r.total, dc: r.dc });
    return r.success;
  });
  bind('shop', () => {
    const shop = sim.world.get(s.npc, 'talker')?.shop;
    if (shop) openShop(sim, player, s.npc, shop);
  });
  bind('hour', () => sim.hourIn(sim.world.get(speaker, 'transform')?.region ?? sim.db.bundle.startRegion));
  bind('name', () => sim.world.get(speaker, 'actor')?.name ?? '');
  bind('script', (id: string) => sim.runScript(String(id), { player, actor: speaker, target: s.npc }));
  bind('sail', (route: string) => {
    const r = sail(sim, player, String(route));
    if (r !== 'sailed') sim.message(player, `msg.sail_${r}`);
    return r === 'sailed';
  });
  bind('kills', (creature: string) => sim.kills[String(creature)] ?? 0);
  bind('approve', (companion: string, amount: number) => approve(sim, player, String(companion), Number(amount) || 0));
  bind('inParty', (companion: string) => sim.partyOf(player).some((e) => sim.world.get(e, 'actor')?.def === String(companion)));
  // Faction reputation (ROADMAP 3): a number in the world flag the faction names.
  bind('rep', (faction: string) => {
    const f = sim.db.factions.get(String(faction))?.reputation;
    return f ? Number(sim.flags[f] ?? 0) || 0 : 0;
  });
  bind('addRep', (faction: string, amount: number) => {
    const f = sim.db.factions.get(String(faction))?.reputation;
    if (!f) return;
    const v = (Number(sim.flags[f] ?? 0) || 0) + (Number(amount) || 0);
    sim.setFlag(f, v);
    sim.message(player, v >= 0 ? 'msg.rep_up' : 'msg.rep_down', { faction: String(faction) });
  });
  // Whether a creature of this def is within `metres` of the speaker (an escort home).
  bind('near', (creature: string, metres: number) => {
    const at = sim.world.get(s.npc, 'transform');
    if (!at) return false;
    for (const e of sim.world.query('actor', 'transform')) {
      if (sim.world.get(e, 'actor')!.def !== String(creature) || sim.world.get(e, 'actor')!.dead) continue;
      const t = sim.world.get(e, 'transform')!;
      if (t.region === at.region && Math.hypot(t.x - at.x, t.z - at.z) <= (Number(metres) || 0)) return true;
    }
    return false;
  });
  // The nearest creature of this def (within 30 m of the leader) follows the leader, an
  // escort; or stops following and goes back to its routine.
  bind('follow', (creature: string, on: boolean) => {
    const lead = sim.leaderOf(player);
    const at = lead !== undefined && lead !== null ? sim.world.get(lead, 'transform') : undefined;
    if (!at) return;
    let best: Entity | null = null;
    let bd = 30;
    for (const e of sim.world.query('actor', 'transform')) {
      const a = sim.world.get(e, 'actor')!;
      const t = sim.world.get(e, 'transform')!;
      if (a.def !== String(creature) || a.dead || a.kind === 'pc' || t.region !== at.region) continue;
      const d = Math.hypot(t.x - at.x, t.z - at.z);
      if (d < bd) [best, bd] = [e, d];
    }
    if (best === null) return;
    if (on) {
      sim.world.add(best, 'intent', { type: 'follow', target: lead!, point: null, ability: null, item: null, player: null, manual: false, repathAt: 0 });
      sim.world.get(best, 'actor')!.activity = 'following';
    } else {
      sim.world.remove(best, 'intent');
      const sched = sim.world.get(best, 'schedule');
      if (sched) sched.active = -1;
    }
    sim.markDirty(best);
  });
  // The speaker joins the party (DESIGN.md §11.1); false when it is already full.
  bind('recruit', (cls: string) => {
    const r = recruit(sim, player, s.npc, String(cls));
    if (r === 'joined') sim.message(player, 'msg.joined', { creature: sim.world.get(s.npc, 'actor')!.def });
    else if (r === 'full') sim.message(player, 'msg.party_full');
    return r === 'joined';
  });
}

/**
 * Change what a companion thinks of the player's choices (ROADMAP 5): the player flag
 * `approval_<id>`. At LEAVE_AT they walk out, and `left_<id>` keeps them from rejoining.
 */
export function approve(sim: Simulation, player: string, companion: string, amount: number): number {
  const key = `approval_${companion}`;
  const v = Number(sim.players.get(player)?.flags[key] ?? 0) + amount;
  sim.setPlayerFlag(player, key, v);
  if (v <= LEAVE_AT) {
    const member = sim.partyOf(player).find((e) => sim.world.get(e, 'actor')?.def === companion);
    if (member !== undefined && dismiss(sim, player, member)) sim.setPlayerFlag(player, `left_${companion}`, true);
  }
  return v;
}

function collect(sim: Simulation, s: DialogueSession): string[] {
  const lines: string[] = [];
  let guard = 0;
  while (s.story.canContinue && guard++ < 200) {
    const line = (s.story.Continue() ?? '').trim();
    if (!line) continue;
    for (const m of line.matchAll(KEYWORD)) sim.learn(s.player, m[1]!);
    lines.push(line);
  }
  return lines;
}

function topicsFor(sim: Simulation, s: DialogueSession): string[] {
  const p = sim.player(s.player)!;
  const available = sim.db.bundle.topics[s.storyId] ?? [];
  return available.filter((k) => k !== 'bye' && k !== 'unknown' && (p.keywords.has(k) || k === 'name' || k === 'job'));
}

/** Players (other than the talker) whose leader stands near the NPC and is not in a conversation. */
function nearbyWatchers(sim: Simulation, s: DialogueSession): string[] {
  const t = sim.world.get(s.npc, 'transform');
  if (!t) return [];
  const out: string[] = [];
  for (const p of sim.players.values()) {
    if (p.id === s.player || (p.dialogue && p.dialogue !== s)) continue;
    const lead = sim.leaderOf(p.id);
    const lt = lead !== null ? sim.world.get(lead, 'transform') : undefined;
    if (lt && sameSpace(lt, t) && Math.hypot(lt.x - t.x, lt.z - t.z) <= WATCH_RADIUS) out.push(p.id);
  }
  return out;
}

function voteCounts(s: DialogueSession): number[] {
  const counts = s.story.currentChoices.map(() => 0);
  for (const v of s.votes.values()) if (v < counts.length) counts[v]!++;
  return counts;
}

function publish(sim: Simulation, s: DialogueSession, lines: string[], ended = false, newChoices = true): void {
  if (newChoices) s.votes.clear();
  const choices = ended ? [] : s.story.currentChoices.map((c) => c.text);
  const votes = choices.length && sim.players.size > 1 ? voteCounts(s) : undefined;
  sim.send(s.player, { t: 'dialogue', npc: s.npc, lines, choices, topics: ended ? [] : [...topicsFor(sim, s), 'bye'], ended, votes });
  // Co-op: nearby players watch along and may vote on choices; the talker decides.
  if (!ended) for (const w of nearbyWatchers(sim, s)) s.watchers.add(w);
  const talker = sim.player(s.player)?.name ?? '';
  for (const w of [...s.watchers]) if (sim.player(w)?.dialogue || !sim.players.has(w)) s.watchers.delete(w);
  for (const w of s.watchers) sim.send(w, { t: 'dialogue', npc: s.npc, lines, choices, topics: [], ended, votes, watching: talker, myVote: s.votes.get(w) });
  if (ended) s.watchers.clear();
  // Others nearby see speech bubbles.
  const t = sim.world.get(s.npc, 'transform');
  if (t && lines.length) sim.emit({ k: 'say', region: t.region, id: s.npc, text: lines[lines.length - 1]!.replace(KEYWORD, (_m: string, id: string, shown?: string) => shown ?? id), raw: true });
}

export function startDialogue(sim: Simulation, player: string, npc: Entity, speaker: Entity): void {
  const p = sim.player(player);
  const talker = sim.world.get(npc, 'talker');
  const actor = sim.world.get(npc, 'actor');
  if (!p || !talker || !actor || actor.dead) return;
  if (actor.talkingTo && actor.talkingTo !== player) {
    sim.message(player, 'msg.busy_talking');
    return;
  }
  if (!talker.story) {
    if (talker.shop) openShop(sim, player, npc, talker.shop);
    return;
  }
  const json = sim.db.story(p.locale, talker.story);
  if (!json) return;
  if (p.dialogue) endDialogue(sim, player);
  const story = loadStory(json);
  story.onError = (msg) => console.warn(`[ink:${talker.story}] ${msg}`);
  if (talker.inkState) {
    try {
      story.state.LoadJson(talker.inkState);
    } catch {
      /* incompatible state after content change: start fresh */
    }
  }
  story.state.storySeed = sim.rng.int(1, 100000);
  const session: DialogueSession = { npc, speaker, storyId: talker.story, story, player, watchers: new Set(), votes: new Map() };
  bindExternals(sim, session);
  p.dialogue = session;
  actor.talkingTo = player;
  actor.activity = 'talking';
  stopMoving(sim, npc);
  const nt = sim.world.get(npc, 'transform')!;
  const st = sim.world.get(speaker, 'transform')!;
  nt.yaw = Math.atan2(st.x - nt.x, st.z - nt.z);
  sim.markDirty(npc);
  story.ChoosePathString('greet');
  publish(sim, session, collect(sim, session));
}

/** The conversation `player` is watching, if any. */
function watched(sim: Simulation, player: string): DialogueSession | null {
  for (const p of sim.players.values()) if (p.dialogue?.watchers.has(player)) return p.dialogue;
  return null;
}

/** A watcher's vote for one of the current choices (§11.4). The talker sees the tally. */
export function dialogueVote(sim: Simulation, player: string, choice: number): void {
  const s = watched(sim, player);
  if (!s || !Number.isInteger(choice) || choice < 0 || choice >= s.story.currentChoices.length) return;
  s.votes.set(player, choice);
  publish(sim, s, [], false, false);
}

/** A watcher closes their view of someone else's conversation. */
export function stopWatching(sim: Simulation, player: string): void {
  const s = watched(sim, player);
  if (!s) return;
  s.watchers.delete(player);
  s.votes.delete(player);
  sim.send(player, { t: 'dialogue', npc: s.npc, lines: [], choices: [], topics: [], ended: true, watching: sim.player(s.player)?.name ?? '' });
}

export function dialogueChoose(sim: Simulation, player: string, choice: number): void {
  const s = sim.player(player)?.dialogue;
  if (!s) return;
  if (!Number.isInteger(choice) || choice < 0 || choice >= s.story.currentChoices.length) return;
  s.story.ChooseChoiceIndex(choice);
  publish(sim, s, collect(sim, s));
}

export function dialogueKeyword(sim: Simulation, player: string, keyword: string): void {
  const s = sim.player(player)?.dialogue;
  if (!s) return;
  // A typed word in the player's language finds its topic through the `kw.<id>` names.
  const folded = foldKeyword(keyword);
  const table = sim.db.bundle.locale[sim.player(player)!.locale] ?? {};
  let kw = folded.replace(/[^a-z_]/g, '');
  for (const [k, v] of Object.entries(table)) {
    if (k.startsWith('kw.') && foldKeyword(v) === folded) {
      kw = k.slice(3);
      break;
    }
  }
  if (kw === 'bye') {
    if ((sim.db.bundle.topics[s.storyId] ?? []).includes('bye')) {
      s.story.ChoosePathString('topic_bye');
      const lines = collect(sim, s);
      endDialogue(sim, player, lines);
    } else endDialogue(sim, player);
    return;
  }
  const topics = sim.db.bundle.topics[s.storyId] ?? [];
  if (topics.includes(kw)) {
    s.story.ChoosePathString(`topic_${kw}`);
    publish(sim, s, collect(sim, s));
  } else if (topics.includes('unknown')) {
    s.story.ChoosePathString('topic_unknown');
    publish(sim, s, collect(sim, s));
  } else {
    publish(sim, s, [sim.db.text(sim.player(player)!.locale, 'dlg.unknown')]);
  }
}

export function endDialogue(sim: Simulation, player: string, finalLines: string[] = []): void {
  const p = sim.player(player);
  const s = p?.dialogue;
  if (!p || !s) return;
  p.dialogue = null;
  const talker = sim.world.get(s.npc, 'talker');
  if (talker) talker.inkState = s.story.state.ToJson();
  const actor = sim.world.get(s.npc, 'actor');
  if (actor) {
    actor.talkingTo = null;
    const sched = sim.world.get(s.npc, 'schedule');
    // Talked into trading, a merchant stays at work behind the counter (trade.ts busyTrading).
    const trading = p.trade?.merchant === s.npc && !!sched && sched.active >= 0;
    actor.activity = trading ? sched!.entries[sched!.active]!.activity : 'idle';
    if (sched && !trading) sched.active = -1; // resume routine
    sim.markDirty(s.npc);
  }
  publish(sim, s, finalLines, true);
}

/** Conversations end when the speaker walks away. */
export function dialogueSystem(sim: Simulation): void {
  for (const p of sim.players.values()) {
    const s = p.dialogue;
    if (!s) continue;
    const a = sim.world.get(s.npc, 'transform');
    const b = sim.world.get(s.speaker, 'transform');
    if (!a || !b || !sameSpace(a, b) || Math.hypot(a.x - b.x, a.z - b.z) > 7 || sim.world.get(s.speaker, 'actor')?.dead) endDialogue(sim, p.id);
  }
}
