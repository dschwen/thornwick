import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Compiler } from 'inkjs/full';
import { parse } from 'yaml';
import { bakeProxies, ContentBundle, mergeMarkers, CosmosDef, Hasher, INK_EXTERNALS, RegionDef, RegionManifest, RegionStateDef, type ContentBundle as Bundle } from '@world/shared';

export const CONTENT_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

const DATA_FILES = ['items', 'effects', 'talents', 'abilities', 'classes', 'party', 'creatures', 'loot', 'shops', 'recipes', 'quests', 'factions', 'routes', 'events', 'cutscenes', 'grades'] as const;

function readYaml(file: string): unknown {
  return parse(readFileSync(file, 'utf8'));
}

function flatten(obj: unknown, prefix = '', out: Record<string, string> = {}): Record<string, string> {
  if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
    for (const [k, v] of Object.entries(obj)) flatten(v, prefix ? `${prefix}.${k}` : k, out);
  } else if (prefix) out[prefix] = String(obj);
  return out;
}

const TOPIC = /^\s*===\s*topic_([a-z_]+)\s*===/gm;
const EXTERNALS = INK_EXTERNALS.map((f) => `EXTERNAL ${f}`).join('\n') + '\n';

function compileInk(file: string): { json: string; topics: string[] } {
  const src = readFileSync(file, 'utf8');
  const errors: string[] = [];
  const offset = 1 + INK_EXTERNALS.length;
  const errorHandler = (msg: string, type: number): void => {
    const fixed = msg.replace(/line (\d+)/, (_, n: string) => `line ${Number(n) - offset + 1}`);
    if (type === 2) errors.push(fixed);
    else console.warn(`[ink] ${basename(file)}: ${fixed}`);
  };
  const compiler = new Compiler(EXTERNALS + src, { errorHandler } as never);
  let story: ReturnType<Compiler['Compile']> | null = null;
  try {
    story = compiler.Compile();
  } catch (err) {
    if (!errors.length) errors.push((err as Error).message);
  }
  if (errors.length || !story) throw new Error(`Ink errors in ${basename(file)}:\n  ${errors.join('\n  ')}`);
  const json = story.ToJson();
  if (typeof json !== 'string') throw new Error(`Ink compile produced no JSON for ${file}`);
  const topics = [...src.matchAll(TOPIC)].map((m) => m[1]!);
  return { json, topics };
}

/** Cross-reference checks that the schema alone cannot express. */
function validateRefs(b: Bundle): string[] {
  const errors: string[] = [];
  const items = new Set(b.items.map((i) => i.id));
  const creatures = new Set(b.creatures.map((c) => c.id));
  const abilities = new Set(b.abilities.map((a) => a.id));
  const effects = new Set(b.effects.map((e) => e.id));
  const grades = new Set(b.grades.map((g) => g.id));
  for (const r of [...b.regions, ...b.regionStates]) if (r.grade && !grades.has(r.grade)) errors.push(`region ${r.id}: unknown grade '${r.grade}'`);
  const item = (id: string, where: string): void => {
    if (id !== 'nothing' && !items.has(id)) errors.push(`${where}: unknown item '${id}'`);
  };
  for (const c of b.creatures) {
    c.gear.forEach((g) => item(g.item, `creature ${c.id}`));
    c.abilities.forEach((a) => abilities.has(a) || errors.push(`creature ${c.id}: unknown ability '${a}'`));
    if (c.loot && !b.loot.some((l) => l.id === c.loot)) errors.push(`creature ${c.id}: unknown loot '${c.loot}'`);
    if (c.dialogue && !b.dialogue.en?.[c.dialogue]) errors.push(`creature ${c.id}: missing dialogue '${c.dialogue}'`);
    if (c.shop && !b.shops.some((s) => s.id === c.shop)) errors.push(`creature ${c.id}: unknown shop '${c.shop}'`);
  }
  for (const p of b.party) p.gear.forEach((g) => item(g.item, `party ${p.id}`));
  for (const l of b.loot) l.entries.forEach((e) => item(e.item, `loot ${l.id}`));
  for (const s of b.shops) s.stock.forEach((e) => item(e.item, `shop ${s.id}`));
  for (const r of b.recipes) [...r.inputs, ...r.outputs].forEach((e) => item(e.item, `recipe ${r.id}`));
  for (const a of b.abilities) if (a.effect && !effects.has(a.effect)) errors.push(`ability ${a.id}: unknown effect '${a.effect}'`);
  for (const i of b.items) if (i.consumable?.effect && !effects.has(i.consumable.effect)) errors.push(`item ${i.id}: unknown effect`);
  for (const c of b.classes) c.abilities.forEach((a) => abilities.has(a.ability) || errors.push(`class ${c.id}: unknown ability '${a.ability}'`));
  for (const q of b.quests) {
    for (const s of q.stages) {
      if (s.objective?.type === 'have') item(s.objective.item, `quest ${q.id}`);
      if (s.objective?.type === 'kill' && !creatures.has(s.objective.creature)) errors.push(`quest ${q.id}: unknown creature`);
      if (s.next !== undefined && !q.stages.some((x) => x.id === s.next)) errors.push(`quest ${q.id}: stage ${s.id} → missing ${s.next}`);
      s.reward?.items.forEach((r) => item(r.item, `quest ${q.id} reward`));
    }
  }
  const regionIds = new Set(b.regions.map((r) => r.id));
  for (const r of b.regions) {
    const seen = new Set<string>();
    for (const p of r.placements) {
      if (seen.has(p.id)) errors.push(`region ${r.id}: duplicate placement id '${p.id}'`);
      seen.add(p.id);
      if (p.type === 'creature' && !creatures.has(p.def)) errors.push(`region ${r.id}/${p.id}: unknown creature '${p.def}'`);
      if (p.type === 'item') item(p.def, `region ${r.id}/${p.id}`);
      p.contents?.forEach((c) => item(c.item, `region ${r.id}/${p.id}`));
      if (p.portal && !regionIds.has(p.portal.region)) errors.push(`region ${r.id}/${p.id}: portal to unknown region`);
    }
  }
  if (!regionIds.has(b.startRegion)) errors.push(`startRegion '${b.startRegion}' missing`);
  // Shards, their regions and the ferries between them.
  const shardIds = new Set(b.cosmos.shards.map((s) => s.id));
  for (const s of b.cosmos.shards) {
    const r = s.region ? b.regions.find((x) => x.id === s.region) : undefined;
    if (s.region && !r) errors.push(`shard ${s.id}: unknown region '${s.region}'`);
    if (r && (r.generator !== 'shard' || !r.island)) errors.push(`shard ${s.id}: region ${r.id} must use generator 'shard' with an island`);
    if (!s.region && !s.radius) errors.push(`shard ${s.id}: scenery shards need a radius`);
  }
  for (const r of b.regions) {
    if (r.shard && !shardIds.has(r.shard)) errors.push(`region ${r.id}: unknown shard '${r.shard}'`);
    if (r.kind === 'overworld' && !r.shard) errors.push(`region ${r.id}: overworld regions must name their shard`);
  }
  for (const route of b.routes) {
    for (const end of [route.from, route.to]) if (!regionIds.has(end.region)) errors.push(`route ${route.id}: unknown region '${end.region}'`);
  }
  // Region states, story events and cutscenes (DESIGN.md §12.5).
  const cutsceneIds = new Set(b.cutscenes.map((c) => c.id));
  // Placement ids are global (saves and scripts name entities by them): unique across
  // every region and every region state.
  const placementOwner = new Map<string, string>();
  for (const r of [...b.regions, ...b.regionStates])
    for (const p of r.placements) {
      const prev = placementOwner.get(p.id);
      if (prev) errors.push(`${r.id}/${p.id}: placement id already used in ${prev}`);
      else placementOwner.set(p.id, r.id);
    }
  for (const st of b.regionStates) {
    const base = b.regions.find((r) => r.id === st.replaces);
    if (!base) errors.push(`region state ${st.id}: replaces unknown region '${st.replaces}'`);
    for (const p of st.placements) {
      if (p.type === 'creature' && !creatures.has(p.def)) errors.push(`region state ${st.id}/${p.id}: unknown creature '${p.def}'`);
      if (p.type === 'item') item(p.def, `region state ${st.id}/${p.id}`);
      p.contents?.forEach((c) => item(c.item, `region state ${st.id}/${p.id}`));
      if (p.portal && !regionIds.has(p.portal.region)) errors.push(`region state ${st.id}/${p.id}: portal to unknown region`);
    }
  }
  for (const ev of b.events) {
    if (ev.when.quest && !b.quests.some((q) => q.id === ev.when.quest)) errors.push(`event ${ev.id}: unknown quest '${ev.when.quest}'`);
    for (const a of ev.actions) {
      if ('orbit' in a && !shardIds.has(a.orbit)) errors.push(`event ${ev.id}: unknown shard '${a.orbit}'`);
      if ('collide' in a && !shardIds.has(a.collide)) errors.push(`event ${ev.id}: unknown shard '${a.collide}'`);
      if ('region' in a && !b.regionStates.some((s) => s.replaces === a.region && s.state === a.state)) errors.push(`event ${ev.id}: no state '${a.state}' for region '${a.region}'`);
      if ('cutscene' in a && !cutsceneIds.has(a.cutscene)) errors.push(`event ${ev.id}: unknown cutscene '${a.cutscene}'`);
      if ('message' in a && !b.locale.en?.[a.message]) errors.push(`event ${ev.id}: missing locale ${a.message}`);
    }
  }
  for (const c of b.cutscenes)
    for (const s of c.shots) {
      for (const key of [s.text, s.speaker]) if (key && !b.locale.en?.[key]) errors.push(`cutscene ${c.id}: missing locale ${key}`);
      if (s.sky && !shardIds.has(s.sky.watch)) errors.push(`cutscene ${c.id}: unknown shard '${s.sky.watch}'`);
      if (s.sky && !b.events.some((e) => e.id === s.sky!.event)) errors.push(`cutscene ${c.id}: unknown event '${s.sky.event}'`);
    }
  if (!b.locale.en?.['region.' + b.startRegion]) errors.push(`locale en: missing region.${b.startRegion}`);
  // Every item and creature needs an English name.
  const en = b.locale.en ?? {};
  for (const i of b.items) if (!en[`item.${i.id}`]) errors.push(`locale en: missing item.${i.id}`);
  for (const c of b.creatures) if (!en[`creature.${c.id}`]) errors.push(`locale en: missing creature.${c.id}`);
  for (const q of b.quests) {
    if (!en[`quest.${q.id}`]) errors.push(`locale en: missing quest.${q.id}`);
    for (const s of q.stages) if (!en[`quest.${q.id}.${s.id}`]) errors.push(`locale en: missing quest.${q.id}.${s.id}`);
  }
  return errors;
}

export function buildBundle(root = CONTENT_ROOT): Bundle {
  const data: Record<string, unknown> = {};
  for (const f of DATA_FILES) data[f] = readYaml(join(root, 'data', `${f}.yaml`)) ?? [];

  const regionDir = join(root, 'regions');
  const regions: unknown[] = [];
  const manifests: Record<string, unknown> = {};
  const regionStates: unknown[] = [];
  const statesDir = join(regionDir, 'states');
  for (const f of existsSync(statesDir) ? readdirSync(statesDir).sort() : []) if (f.endsWith('.yaml')) regionStates.push(readYaml(join(statesDir, f)));
  for (const f of readdirSync(regionDir).sort()) {
    if (f.endsWith('.yaml')) regions.push(readYaml(join(regionDir, f)));
    else if (f.endsWith('.manifest.json')) manifests[f] = RegionManifest.parse(JSON.parse(readFileSync(join(regionDir, f), 'utf8')));
  }

  // Blender markers (entity/site/usable/container/light/nav properties) become the
  // region's own placements, sites, lights and nav overrides (DESIGN.md §13.1).
  for (const r of regions as Record<string, unknown>[]) {
    const m = r.generator === 'manifest' && typeof r.manifest === 'string' ? manifests[r.manifest] : undefined;
    if (m) mergeMarkers(r, m as RegionManifest);
  }

  const dialogue: Record<string, Record<string, string>> = {};
  const topics: Record<string, string[]> = {};
  const dlgDir = join(root, 'dialogue');
  const translated: { locale: string; id: string; topics: string[] }[] = [];
  for (const locale of readdirSync(dlgDir).sort()) {
    dialogue[locale] = {};
    for (const f of readdirSync(join(dlgDir, locale)).sort()) {
      if (!f.endsWith('.ink')) continue;
      const id = f.slice(0, -4);
      const { json, topics: t } = compileInk(join(dlgDir, locale, f));
      dialogue[locale]![id] = json;
      if (locale === 'en') topics[id] = t;
      else translated.push({ locale, id, topics: t });
    }
  }
  // A translation (DESIGN.md §12.2) must answer exactly the topics its English story
  // does: the topic table and saved Ink state are shared between languages.
  for (const tr of translated) {
    const en = topics[tr.id];
    if (!en) throw new Error(`dialogue/${tr.locale}/${tr.id}.ink has no English original`);
    const a = [...en].sort().join(',');
    const b = [...tr.topics].sort().join(',');
    if (a !== b) throw new Error(`dialogue/${tr.locale}/${tr.id}.ink topics differ from English: [${b}] vs [${a}]`);
  }

  const locale: Record<string, Record<string, string>> = {};
  for (const f of readdirSync(join(root, 'locale')).sort()) {
    if (f.endsWith('.yaml')) locale[f.slice(0, -5)] = flatten(readYaml(join(root, 'locale', f)));
  }

  // Shards take their radius from their island; proxies are baked from the real regions.
  const cosmos = CosmosDef.parse(readYaml(join(root, 'data', 'cosmos.yaml')));
  const regionDefs = regions.map((r) => RegionDef.parse(r));
  for (const s of cosmos.shards) {
    const r = regionDefs.find((x) => x.id === s.region);
    if (r?.island) s.radius = r.island.radius;
  }
  let proxies: Record<string, unknown> = {};
  try {
    proxies = bakeProxies(cosmos.shards, regionDefs);
    // A shard whose region has another state gets a proxy for it too: `<shard>@<state>`.
    for (const st of regionStates.map((r) => RegionStateDef.parse(r))) {
      const shard = cosmos.shards.find((s) => s.region === st.replaces);
      if (shard) Object.assign(proxies, { [`${shard.id}@${st.state}`]: bakeProxies([shard], [{ ...st, id: st.replaces }])[shard.id] });
    }
  } catch (err) {
    throw new Error(`Shard proxies: ${(err as Error).message}`);
  }
  const aliases = readYaml(join(root, 'data', 'aliases.yaml'));
  const draft = { version: 1, hash: '', ...data, regions, regionStates, manifests, cosmos, proxies, aliases, dialogue, topics, locale, startRegion: 'oljaer' };
  const parsed = ContentBundle.safeParse(draft);
  if (!parsed.success) {
    const lines = parsed.error.issues.slice(0, 30).map((i) => `  ${i.path.join('.')}: ${i.message}`);
    throw new Error(`Content schema errors:\n${lines.join('\n')}`);
  }
  const bundle = parsed.data;
  const errors = validateRefs(bundle);
  if (errors.length) throw new Error(`Content reference errors:\n  ${errors.join('\n  ')}`);
  bundle.hash = new Hasher().str(JSON.stringify({ ...bundle, hash: '' })).hex();
  return bundle;
}

/**
 * Check a compiled bundle as the server loads it (DESIGN.md §12.1): the same schema and
 * reference checks as the build, and the hash must still match the contents, so a stale
 * or hand-edited bundle.json stops the server instead of desyncing its clients.
 */
export function verifyBundle(raw: unknown): Bundle {
  const parsed = ContentBundle.safeParse(raw);
  if (!parsed.success) {
    const lines = parsed.error.issues.slice(0, 30).map((i) => `  ${i.path.join('.')}: ${i.message}`);
    throw new Error(`Content schema errors:\n${lines.join('\n')}`);
  }
  const errors = validateRefs(parsed.data);
  if (errors.length) throw new Error(`Content reference errors:\n  ${errors.join('\n  ')}`);
  const claimed = (raw as { hash?: unknown }).hash;
  const actual = new Hasher().str(JSON.stringify({ ...parsed.data, hash: '' })).hex();
  if (claimed !== actual) throw new Error(`Content bundle hash ${String(claimed)} does not match its contents (${actual}): rebuild with npm run content`);
  return parsed.data;
}

/**
 * Load the versioned bundle `dist/content-<hash>.json` the way the server does: exactly
 * one must exist, it must pass verifyBundle, and its contents must hash to its name.
 */
export function loadVersionedBundle(root = process.env.CONTENT_ROOT ?? CONTENT_ROOT): Bundle {
  const out = join(root, 'dist');
  const files = existsSync(out) ? readdirSync(out).filter((f) => /^content-[0-9a-f]+\.json$/.test(f)) : [];
  if (files.length !== 1) throw new Error(`expected one dist/content-<hash>.json, found ${files.length ? files.join(', ') : 'none'}: run npm run content`);
  const bundle = verifyBundle(JSON.parse(readFileSync(join(out, files[0]!), 'utf8')));
  if (files[0] !== `content-${bundle.hash}.json`) throw new Error(`${files[0]} holds content ${bundle.hash}`);
  return bundle;
}

export function writeBundle(root = CONTENT_ROOT): Bundle {
  const bundle = buildBundle(root);
  const out = join(root, 'dist');
  if (!existsSync(out)) mkdirSync(out, { recursive: true });
  // The versioned bundle (DESIGN.md §12.1) is what the server loads; bundle.json is the
  // same bytes under a fixed name for the client's static import.
  const json = JSON.stringify(bundle);
  for (const f of readdirSync(out)) if (/^content-[0-9a-f]+\.json$/.test(f) && f !== `content-${bundle.hash}.json`) rmSync(join(out, f));
  writeFileSync(join(out, `content-${bundle.hash}.json`), json);
  writeFileSync(join(out, 'bundle.json'), json);
  return bundle;
}
