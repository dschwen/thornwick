import { z } from 'zod';

/**
 * Content schemas (DESIGN.md §12). YAML under packages/content/data is validated
 * against these at build time; the compiled bundle is trusted at runtime.
 */

const id = z.string().regex(/^[a-z0-9_.]+$/, 'ids are lower_snake.dotted');
const dice = z.string().regex(/^\d+d\d+([+-]\d+)?$|^\d+$/, 'dice like 1d8+2');

export const ATTRS = ['might', 'finesse', 'vigor', 'intellect', 'spirit', 'presence'] as const;
export type Attr = (typeof ATTRS)[number];
export const SKILLS = ['melee', 'ranged', 'arcana', 'faith', 'lockpicking', 'persuasion', 'lore', 'survival'] as const;
export type Skill = (typeof SKILLS)[number];
export const SLOTS = ['head', 'body', 'mainhand', 'offhand', 'feet'] as const;
export type Slot = (typeof SLOTS)[number];

const attrs = z.object({
  might: z.number().int(),
  finesse: z.number().int(),
  vigor: z.number().int(),
  intellect: z.number().int(),
  spirit: z.number().int(),
  presence: z.number().int(),
});

export const ItemDef = z.object({
  id,
  kind: z.enum(['weapon', 'armor', 'shield', 'helm', 'boots', 'food', 'drink', 'potion', 'tool', 'key', 'quest', 'misc', 'container', 'gold', 'reagent']),
  weight: z.number().min(0),
  bulk: z.number().min(0),
  value: z.number().int().min(0),
  stackable: z.boolean().default(false),
  slot: z.enum(SLOTS).optional(),
  /** Visual hint for the client: mesh shape + colour. */
  look: z.object({ shape: z.string(), color: z.number().int() }),
  weapon: z
    .object({
      damage: dice,
      /** Segments (0.6 s each) per attack. */
      speed: z.number().int().min(1).max(10),
      range: z.number().positive(),
      ranged: z.boolean().default(false),
      skill: z.enum(['melee', 'ranged']),
      attr: z.enum(ATTRS),
    })
    .optional(),
  armor: z.object({ defense: z.number().int() }).optional(),
  consumable: z.object({ heal: dice.optional(), mana: dice.optional(), effect: id.optional() }).optional(),
  container: z.object({ maxWeight: z.number(), maxBulk: z.number() }).optional(),
  keyId: z.string().optional(),
  use: id.optional(),
});
export type ItemDef = z.infer<typeof ItemDef>;

export const EffectDef = z.object({
  id,
  duration: z.number().positive(),
  attack: z.number().default(0),
  defense: z.number().default(0),
  damage: z.number().default(0),
  speedMul: z.number().default(1),
  /** Hit points restored (negative = damage) every 3 seconds. */
  regen: z.number().default(0),
  visual: z.string().optional(),
});
export type EffectDef = z.infer<typeof EffectDef>;

export const AbilityDef = z.object({
  id,
  kind: z.enum(['martial', 'spell']),
  target: z.enum(['enemy', 'ally', 'self', 'point']),
  range: z.number().min(0),
  radius: z.number().min(0).default(0),
  cost: z.number().int().min(0).default(0),
  /** Segments to perform (0.6 s each). */
  segments: z.number().int().min(1),
  cooldown: z.number().min(0).default(0),
  skill: z.enum(SKILLS),
  attr: z.enum(ATTRS),
  damage: dice.optional(),
  heal: dice.optional(),
  effect: id.optional(),
  /** Martial abilities add the weapon's damage. */
  weapon: z.boolean().default(false),
  fx: z.string(),
});
export type AbilityDef = z.infer<typeof AbilityDef>;

export const ClassDef = z.object({
  id,
  hpPerLevel: z.number().int(),
  mpPerLevel: z.number().int(),
  primary: z.enum(ATTRS),
  /** Attribute that rises on each level-up. */
  growth: z.array(z.enum(ATTRS)).min(1),
  abilities: z.array(z.object({ level: z.number().int(), ability: id })),
  defaultAi: z.enum(['passive', 'defend', 'ranged', 'healer', 'aggressive']),
});
export type ClassDef = z.infer<typeof ClassDef>;

const gear = z.array(z.object({ item: id, qty: z.number().int().positive().default(1), equip: z.boolean().default(false) }));

export const PartyMemberDef = z.object({
  id,
  name: z.string(),
  cls: id,
  color: z.number().int(),
  attrs,
  skills: z.record(z.string(), z.number().int()).default({}),
  gear,
});
export type PartyMemberDef = z.infer<typeof PartyMemberDef>;

export const ScheduleEntryDef = z.object({
  hour: z.number().int().min(0).max(23),
  place: z.string(),
  activity: z.string(),
  roam: z.number().min(0).default(0),
});

export const CreatureDef = z.object({
  id,
  /** 'npc' = talks/has a schedule, 'monster' = combat AI. */
  kind: z.enum(['npc', 'monster']),
  model: z.enum(['human', 'skeleton', 'wolf']),
  color: z.number().int(),
  /** Visual scale of the model (1 = person-sized). */
  size: z.number().positive().default(1),
  /** Body radius in metres; ≥ 0.6 needs clearance to path (DESIGN.md §9.2). */
  radius: z.number().positive().optional(),
  faction: id,
  level: z.number().int().min(1),
  attrs,
  hp: z.number().int().positive(),
  mp: z.number().int().min(0).default(0),
  defense: z.number().int().default(10),
  speed: z.number().positive(),
  skills: z.record(z.string(), z.number().int()).default({}),
  abilities: z.array(id).default([]),
  /** Natural attack when no weapon is equipped. */
  attack: z.object({ damage: dice, speed: z.number().int(), range: z.number() }).optional(),
  gear: gear.default([]),
  xp: z.number().int().min(0).default(0),
  loot: id.optional(),
  aggroRadius: z.number().default(10),
  schedule: z.array(ScheduleEntryDef).default([]),
  dialogue: z.string().optional(),
  shop: id.optional(),
  barks: z.record(z.string(), z.array(z.string())).default({}),
});
export type CreatureDef = z.infer<typeof CreatureDef>;

export const LootTableDef = z.object({
  id,
  rolls: z.number().int().min(1).default(1),
  entries: z.array(z.object({ item: id, qty: z.string().default('1'), weight: z.number().positive() })),
  gold: z.string().optional(),
});
export type LootTableDef = z.infer<typeof LootTableDef>;

export const ShopDef = z.object({
  id,
  /** Shop is open while its owner performs this activity. */
  openActivity: z.string().default('work'),
  buyMul: z.number().default(1.25),
  sellMul: z.number().default(0.4),
  stock: z.array(z.object({ item: id, qty: z.number().int() })),
});
export type ShopDef = z.infer<typeof ShopDef>;

export const RecipeDef = z.object({
  id,
  station: z.string(),
  inputs: z.array(z.object({ item: id, qty: z.number().int().positive() })),
  outputs: z.array(z.object({ item: id, qty: z.number().int().positive() })),
});
export type RecipeDef = z.infer<typeof RecipeDef>;

const Objective = z.discriminatedUnion('type', [
  z.object({ type: z.literal('have'), item: id, qty: z.number().int().default(1) }),
  z.object({ type: z.literal('kill'), creature: id, count: z.number().int().default(1) }),
  z.object({ type: z.literal('flag'), flag: z.string(), value: z.union([z.number(), z.boolean(), z.string()]).default(true) }),
]);

export const QuestDef = z.object({
  id,
  stages: z.array(
    z.object({
      id: z.number().int(),
      /** When the objective holds, the quest moves to `next` automatically. */
      objective: Objective.optional(),
      next: z.number().int().optional(),
      complete: z.boolean().default(false),
      reward: z.object({ xp: z.number().int().default(0), gold: z.number().int().default(0), items: z.array(z.object({ item: id, qty: z.number().int().default(1) })).default([]) }).optional(),
    }),
  ),
});
export type QuestDef = z.infer<typeof QuestDef>;

export const FactionDef = z.object({ id, hostile: z.array(id).default([]) });
export type FactionDef = z.infer<typeof FactionDef>;

const Placement = z.object({
  id: z.string(),
  type: z.enum(['creature', 'item', 'usable']),
  def: z.string(),
  x: z.number(),
  z: z.number(),
  yaw: z.number().default(0),
  qty: z.number().int().default(1),
  /** usable kinds: door, bed, chest, station, portal, sign, lever, well, barrel, campfire */
  usable: z.string().optional(),
  locked: z.boolean().optional(),
  keyId: z.string().optional(),
  lockDC: z.number().int().optional(),
  contents: z.array(z.object({ item: id, qty: z.number().int().default(1) })).optional(),
  station: z.string().optional(),
  portal: z.object({ region: z.string(), x: z.number(), z: z.number() }).optional(),
  text: z.string().optional(),
  script: z.string().optional(),
  /** Only present between these hours (e.g. night-blooming flowers). */
  hours: z.tuple([z.number(), z.number()]).optional(),
  blocks: z.boolean().optional(),
  /** Blocking radius in metres (default: one cell). */
  radius: z.number().optional(),
  pushable: z.boolean().optional(),
});
export type Placement = z.infer<typeof Placement>;

export const BuildingDef = z.object({
  id: z.string(),
  x: z.number(),
  z: z.number(),
  hx: z.number(),
  hz: z.number(),
  door: z.enum(['n', 's', 'e', 'w']),
  height: z.number().default(2.8),
  roof: z.number().int().default(0x8b4a2b),
  wall: z.number().int().default(0xe2d3b5),
  locked: z.boolean().optional(),
  keyId: z.string().optional(),
});
export type BuildingDef = z.infer<typeof BuildingDef>;

export const RegionDef = z.object({
  id,
  kind: z.enum(['overworld', 'dungeon']),
  generator: z.enum(['valley', 'ascii', 'manifest']),
  size: z.number().int().positive(),
  seed: z.number().int().default(0),
  water: z.number().default(0),
  ambience: z.string().default('outdoor'),
  music: z.string().default('explore'),
  /** For generator 'ascii': rows of cells, `cell` metres each. */
  map: z.array(z.string()).optional(),
  cell: z.number().default(2),
  /** For generator 'manifest': file exported from Blender (packages/content/regions/). */
  manifest: z.string().optional(),
  buildings: z.array(BuildingDef).default([]),
  sites: z.array(z.object({ id: z.string(), x: z.number(), z: z.number() })).default([]),
  lights: z.array(z.object({ x: z.number(), z: z.number(), color: z.number().int().default(0xffb15c), y: z.number().default(2.6), always: z.boolean().default(false) })).default([]),
  placements: z.array(Placement).default([]),
  /** Editor-painted nav overrides (cells forced blocked or open). */
  navOverrides: z.array(z.object({ x: z.number().int(), z: z.number().int(), block: z.boolean() })).default([]),
  spawn: z.object({ x: z.number(), z: z.number() }),
});
export type RegionDef = z.infer<typeof RegionDef>;

/** Blender region manifest (tools/blender/world_export.py output). */
export const RegionManifest = z.object({
  version: z.literal(1),
  size: z.number().int(),
  /** Base64 little-endian Float32 heights, (size+1)² samples, row-major by z. */
  heights: z.string(),
  props: z.array(z.object({ kind: z.string(), x: z.number(), z: z.number(), yaw: z.number(), scale: z.number(), radius: z.number().optional() })),
  navBlocks: z.array(z.object({ x: z.number(), z: z.number(), hx: z.number(), hz: z.number() })).default([]),
  models: z.array(z.object({ file: z.string(), x: z.number(), y: z.number(), z: z.number(), yaw: z.number(), scale: z.number() })).default([]),
  /** Optional painted ground: base64 RGBA bytes (path, sand, rock, snow), (size+1)² texels. */
  splat: z.string().optional(),
});
export type RegionManifest = z.infer<typeof RegionManifest>;

export const ContentBundle = z.object({
  version: z.literal(1),
  hash: z.string(),
  items: z.array(ItemDef),
  effects: z.array(EffectDef),
  abilities: z.array(AbilityDef),
  classes: z.array(ClassDef),
  party: z.array(PartyMemberDef),
  creatures: z.array(CreatureDef),
  loot: z.array(LootTableDef),
  shops: z.array(ShopDef),
  recipes: z.array(RecipeDef),
  quests: z.array(QuestDef),
  factions: z.array(FactionDef),
  regions: z.array(RegionDef),
  manifests: z.record(z.string(), RegionManifest).default({}),
  /** Compiled Ink stories by id, per locale: dialogue[locale][storyId] = ink JSON string. */
  dialogue: z.record(z.string(), z.record(z.string(), z.string())),
  /** storyId → keywords with a `topic_<keyword>` knot. */
  topics: z.record(z.string(), z.array(z.string())),
  /** locale → key → text */
  locale: z.record(z.string(), z.record(z.string(), z.string())),
  startRegion: z.string(),
});
export type ContentBundle = z.infer<typeof ContentBundle>;
