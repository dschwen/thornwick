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
  /** What it works as: `axe` fells trees (DESIGN.md §8.1). */
  tool: z.string().optional(),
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
  /** Might while the effect lasts (raises carry capacity, melee damage and to-hit). */
  might: z.number().int().default(0),
  /** Hit points restored (negative = damage) every 3 seconds. */
  regen: z.number().default(0),
  /** Status (ROADMAP 4): stunned loses its actions, feared runs from the source, taunted must attack it. */
  stun: z.boolean().default(false),
  fear: z.boolean().default(false),
  taunt: z.boolean().default(false),
  /** A harmful effect: cleansing removes it, and the AI avoids stacking it twice. */
  harmful: z.boolean().default(false),
  visual: z.string().optional(),
});
export type EffectDef = z.infer<typeof EffectDef>;

/** A permanent class perk granted at a level (DESIGN.md §11.3). */
export const TalentDef = z.object({
  id,
  attack: z.number().default(0),
  defense: z.number().default(0),
  damage: z.number().default(0),
  hp: z.number().int().default(0),
  skills: z.record(z.string(), z.number().int()).default({}),
});
export type TalentDef = z.infer<typeof TalentDef>;

export const AbilityDef = z.object({
  id,
  kind: z.enum(['martial', 'spell']),
  target: z.enum(['enemy', 'ally', 'self', 'point']),
  /** The sound when used (ROADMAP 6); default `spell` or `swing` by kind. */
  sound: z.string().optional(),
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
  /** ROADMAP 4: remove harmful effects from the targets. */
  cleanse: z.boolean().default(false),
  /** Teleport the caster to the target point. */
  blink: z.boolean().default(false),
  /** Leap this many metres away from the nearest enemy. */
  leap: z.number().min(0).default(0),
  /** The hit jumps on to this many more enemies within 5 m. */
  chain: z.number().int().min(0).default(0),
  /** Raise a wall this many metres long across the line to the target point, for `wallSeconds`. */
  wall: z.number().min(0).default(0),
  wallSeconds: z.number().min(0).default(18),
  /** Only creatures with this tag are affected (turn undead). */
  only: id.optional(),
  fx: z.string(),
});
export type AbilityDef = z.infer<typeof AbilityDef>;

const gear = z.array(z.object({ item: id, qty: z.number().int().positive().default(1), equip: z.boolean().default(false) }));

export const ClassDef = z.object({
  id,
  hpPerLevel: z.number().int(),
  mpPerLevel: z.number().int(),
  primary: z.enum(ATTRS),
  /** Attribute that rises on each level-up. */
  growth: z.array(z.enum(ATTRS)).min(1),
  abilities: z.array(z.object({ level: z.number().int(), ability: id })),
  /** Talents every member of the class gains at a level (no choice). */
  talents: z.array(z.object({ level: z.number().int(), talent: id })).default([]),
  /**
   * Talent choices (ROADMAP 5): at each level the character may take one of the
   * options, chosen by the player (`learnTalent`). Unchosen picks stay pending.
   */
  choices: z.array(z.object({ level: z.number().int().min(2), options: z.array(id).min(2) })).default([]),
  defaultAi: z.enum(['passive', 'defend', 'ranged', 'healer', 'aggressive']),
  /** A leader of this class starts with this kit and these skills (ROADMAP 5). */
  kit: gear.default([]),
  skills: z.record(z.string(), z.number().int()).default({}),
  /** The attributes the creation screen suggests for the class. */
  attrs: attrs.partial().optional(),
});
export type ClassDef = z.infer<typeof ClassDef>;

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

/**
 * A story condition (ROADMAP 3) on a bark, a schedule entry or a line of shop stock: a
 * world flag (set, or equal to `value`), and/or a quest at `stage` or further (or
 * `complete`). `not` inverts it.
 */
export const Condition = z.object({
  flag: z.string().optional(),
  value: z.union([z.number(), z.boolean(), z.string()]).optional(),
  quest: z.string().optional(),
  stage: z.number().int().optional(),
  complete: z.boolean().optional(),
  not: z.boolean().default(false),
});
export type Condition = z.infer<typeof Condition>;

export const ScheduleEntryDef = z.object({
  hour: z.number().int().min(0).max(23),
  place: z.string(),
  activity: z.string(),
  roam: z.number().min(0).default(0),
  /**
   * Only while this holds (ROADMAP 3). When any entry's condition holds, the NPC keeps
   * the conditional entries only: a whole second routine, e.g. after a disaster.
   */
  when: Condition.optional(),
});

/** An ambient line: a locale key, or one that is only said while `when` holds. */
export const BarkLine = z.union([z.string(), z.object({ text: z.string(), when: Condition })]);
export type BarkLine = z.infer<typeof BarkLine>;

export const CreatureDef = z.object({
  id,
  /** 'npc' = talks/has a schedule, 'monster' = combat AI. */
  kind: z.enum(['npc', 'monster']),
  /** Body model (ROADMAP 8 adds warden, shade and crawler; each falls back to a procedural rig). */
  model: z.enum(['human', 'skeleton', 'wolf', 'rat', 'warden', 'shade', 'crawler']),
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
  barks: z.record(z.string(), z.array(BarkLine)).default({}),
  /**
   * One of the written companions (ROADMAP 5): found in the world and recruited in
   * dialogue. Its id matches its entry in party.yaml (the company start).
   */
  companion: z.boolean().default(false),
  /**
   * Story fighters who are never killed (ROADMAP 1): at this fraction of max HP the
   * creature stops fighting and `onYield` (a script) runs once instead of it dying.
   */
  yieldAt: z.number().min(0).max(1).default(0),
  onYield: z.string().optional(),
  /**
   * How it fights (ROADMAP 4): brute closes in; caster keeps its distance and casts;
   * flanker goes for the weakest in the back; skirmisher runs when hurt and comes back;
   * support heals and shields its allies; swarm answers when a packmate is attacked.
   */
  role: z.enum(['brute', 'caster', 'flanker', 'skirmisher', 'support', 'swarm']).default('brute'),
  /** Kinds an ability can single out (`only`), e.g. undead. */
  tags: z.array(id).default([]),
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
  /** A smith: mends worn weapons and armour for a fee (DESIGN.md §8.4). */
  repairs: z.boolean().default(false),
  stock: z.array(z.object({ item: id, qty: z.number().int(), when: Condition.optional() })),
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
  /** The main thread (the journal's first tab); every other quest is a side quest (ROADMAP 3). */
  main: z.boolean().default(false),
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

/**
 * A faction. `reputation` (ROADMAP 3) names the world flag that keeps the party's
 * standing with it (a number; Ink reads it with `rep()` and moves it with `addRep()`).
 */
export const FactionDef = z.object({ id, hostile: z.array(id).default([]), reputation: z.string().optional() });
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
  /** Where using it takes the party; `level` picks a nav layer (DESIGN.md §8.6), so stairs inside a region are portals too. */
  portal: z.object({ region: z.string(), x: z.number(), z: z.number(), level: z.number().int().min(0).optional() }).optional(),
  /** Nav layer the placement stands on (0 = ground). */
  level: z.number().int().min(0).optional(),
  text: z.string().optional(),
  script: z.string().optional(),
  /** Only present between these hours (e.g. night-blooming flowers). */
  hours: z.tuple([z.number(), z.number()]).optional(),
  blocks: z.boolean().optional(),
  /** Blocking radius in metres (default: one cell). */
  radius: z.number().optional(),
  pushable: z.boolean().optional(),
  /** Crates needed in a stack beside it before it can be used (a high window, DESIGN.md §1). */
  reach: z.number().int().min(1).optional(),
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
  /** A shell: broken walls, no roof and no door (a city after an impact). */
  ruined: z.boolean().optional(),
});
export type BuildingDef = z.infer<typeof BuildingDef>;

/** A floating island (generator 'shard'): outline, relief and an optional procedural town. */
export const IslandDef = z.object({
  /** Mean edge radius in metres (the outline wobbles around it). */
  radius: z.number().positive(),
  /** Outline wobble as a fraction of the radius. */
  wobble: z.number().default(0.1),
  /** Relief amplitude in metres. */
  relief: z.number().default(14),
  /** Flattened plateau radius around the centre (a village or city sits here). */
  plateau: z.number().default(40),
  plateauHeight: z.number().default(2.5),
  /** Ponds and pools (DESIGN.md §8.3): a basin carved into the island, water at its rim. Shards have no water table. */
  ponds: z.array(z.object({ x: z.number(), z: z.number(), r: z.number().positive(), depth: z.number().positive().default(1.4) })).default([]),
  /**
   * Rivers (DESIGN.md §8.3): a polyline from source to mouth. The channel is carved with a
   * water level that only falls downstream; one that reaches the rim pours off the shard.
   */
  rivers: z
    .array(
      z.object({
        points: z.array(z.tuple([z.number(), z.number()])).min(2),
        /** Half-width of the water in metres. */
        width: z.number().positive().default(2),
        depth: z.number().positive().default(0.9),
        /** Run on past the last point to the rim and fall off the shard. */
        fall: z.boolean().default(true),
      }),
    )
    .default([]),
  /**
   * Impact craters (DESIGN.md §12.5): a bowl `depth` deep with a thrown-up rim. Town
   * houses inside are gone and rubble lies all around.
   */
  craters: z.array(z.object({ x: z.number(), z: z.number(), r: z.number().positive(), depth: z.number().positive().default(6) })).default([]),
  /** A ruined town: this share of its houses are broken shells, and rubble fills the streets. */
  ruin: z.number().min(0).max(1).default(0),
  /** Tree density 0–1. */
  trees: z.number().default(1),
  /** Procedural streets and houses inside the plateau (cities). */
  town: z.object({ seed: z.number().int().default(0), radius: z.number(), lot: z.number().default(16), keep: z.array(z.object({ x: z.number(), z: z.number(), r: z.number() })).default([]) }).optional(),
});
export type IslandDef = z.infer<typeof IslandDef>;

export const RegionDef = z.object({
  id,
  kind: z.enum(['overworld', 'dungeon']),
  generator: z.enum(['valley', 'ascii', 'manifest', 'shard']),
  /** Shard this region lies on (a dungeon names the shard above it). */
  shard: z.string().optional(),
  island: IslandDef.optional(),
  size: z.number().int().positive(),
  seed: z.number().int().default(0),
  water: z.number().default(0),
  ambience: z.string().default('outdoor'),
  /**
   * Climate (ROADMAP 2): `cold` turns rain to snow, lays snow over the ground, freezes
   * ponds (walkable ice) and grows only pines.
   */
  climate: z.enum(['temperate', 'cold']).default('temperate'),
  /** Building style (ROADMAP 8): which kit's posts and lintels its houses are built from. Default: ice on a cold shard, else timber. */
  culture: z.enum(['timber', 'stone', 'plaster', 'ice']).optional(),
  music: z.string().default('explore'),
  /** Colour grade (data/grades.yaml); dungeons default to `crypt`, the rest to `village`. */
  grade: z.string().optional(),
  /** For generator 'ascii': rows of cells, `cell` metres each. */
  map: z.array(z.string()).optional(),
  cell: z.number().default(2),
  /**
   * Extra nav layers (DESIGN.md §8.6): upper floors and lofts over the ground, each an
   * ascii map in 1 m cells from `origin`, at `y` metres above the floor of `building`.
   * '.' floor, '#' wall, '=' railing (blocks, see-through), ' ' open air.
   */
  levels: z
    .array(
      z.object({
        id: z.number().int().min(1),
        building: z.string(),
        y: z.number().positive(),
        origin: z.object({ x: z.number().int(), z: z.number().int() }),
        map: z.array(z.string()).min(1),
      }),
    )
    .default([]),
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

/**
 * Another state of a region (DESIGN.md §12.5): a city after an impact, say. It is a whole
 * region of its own that takes over the base region's id while the flag
 * `region_<replaces>` names its `state`. Its placement ids must differ from the base's.
 */
export const RegionStateDef = RegionDef.extend({ replaces: z.string(), state: z.string() });
export type RegionStateDef = z.infer<typeof RegionStateDef>;

/** What a story event does (DESIGN.md §12.5). */
export const StoryAction = z.union([
  /** Set a flag; with no value it takes the game minute. */
  z.object({ flag: z.string(), value: z.union([z.number(), z.string(), z.boolean()]).optional() }),
  /** An orbit loses its hold: eccentricity grows by `drift`, approaching it over `days`. */
  z.object({ orbit: z.string(), drift: z.number().positive().max(0.05), days: z.number().positive().default(30) }),
  /** A shard is driven into another over `hours` and shatters against it. */
  z.object({ orbit: z.string(), collide: z.string(), hours: z.number().positive().default(6) }),
  /** A region takes another state (RegionStateDef), or back to its base with `base`. */
  z.object({ region: z.string(), state: z.string() }),
  /** Every player watches a cutscene. */
  z.object({ cutscene: z.string() }),
  z.object({ message: z.string() }),
  z.object({ script: z.string() }),
]);
export type StoryAction = z.infer<typeof StoryAction>;

/**
 * A scripted world event (DESIGN.md §12.5): fires once, when its condition first holds,
 * and stamps the flag `event_<id>` with the game minute. Its actions happen `delay`
 * minutes later (orbits are computed from that flag on every machine). `start` events
 * fire at minute 0 and may have a negative delay: the backstory, already under way.
 */
export const StoryEventDef = z.object({
  id,
  when: z.object({ start: z.boolean().optional(), quest: z.string().optional(), stage: z.number().int().optional(), flag: z.string().optional() }),
  delay: z.number().default(0),
  actions: z.array(StoryAction).min(1),
});
export type StoryEventDef = z.infer<typeof StoryEventDef>;

/** One shot of a cutscene. */
export const CutsceneShot = z.object({
  /** Seconds. */
  dur: z.number().positive().default(3),
  /** Caption (locale key), and who says it (locale key) if anyone. */
  text: z.string().optional(),
  speaker: z.string().optional(),
  /** Camera on the current region. */
  look: z.object({ x: z.number(), z: z.number(), zoom: z.number().default(1), yaw: z.number().optional() }).optional(),
  /**
   * The sky as seen from the viewer's shard, through a narrow lens, in time-lapse: game time
   * runs from `from` to `to` minutes after `event`'s actions (the cosmos is pure, so any
   * time can be shown) while the camera holds `watch` in view.
   */
  sky: z.object({ watch: z.string(), event: z.string(), from: z.number(), to: z.number(), fov: z.number().default(10) }).optional(),
  shake: z.number().default(0),
  flash: z.boolean().default(false),
  fade: z.enum(['in', 'out']).optional(),
  sound: z.string().optional(),
});
export type CutsceneShot = z.infer<typeof CutsceneShot>;

export const CutsceneDef = z.object({ id, shots: z.array(CutsceneShot).min(1), skippable: z.boolean().default(true) });
export type CutsceneDef = z.infer<typeof CutsceneDef>;

/** Blender region manifest (tools/blender/world_export.py output). */
export const RegionManifest = z.object({
  version: z.literal(1),
  size: z.number().int(),
  /** Base64 little-endian Float32 heights, (size+1)² samples, row-major by z. */
  heights: z.string(),
  props: z.array(z.object({ kind: z.string(), x: z.number(), z: z.number(), yaw: z.number(), scale: z.number(), radius: z.number().optional() })),
  navBlocks: z.array(z.object({ x: z.number(), z: z.number(), hx: z.number(), hz: z.number() })).default([]),
  models: z
    .array(
      z.object({
        file: z.string(),
        x: z.number(),
        y: z.number(),
        z: z.number(),
        yaw: z.number(),
        scale: z.number(),
        /** Hand-made low-detail model (Blender `LOD1` collection); else only `file` is drawn. */
        lod1: z.string().optional(),
        /** Blender `ROOF` / `FLOOR_<n>` collection: hidden while the party is inside an interior volume over it. */
        layer: z.enum(['roof', 'floor']).optional(),
        floor: z.number().int().optional(),
      }),
    )
    .default([]),
  /**
   * Markers from Blender custom properties (DESIGN.md §13.1). The content build turns
   * them into the region's placements, sites, lights and nav overrides.
   */
  entities: z.array(z.object({ name: z.string(), def: z.string(), x: z.number(), z: z.number(), yaw: z.number().default(0) })).default([]),
  sites: z.array(z.object({ id: z.string(), x: z.number(), z: z.number() })).default([]),
  usables: z.array(z.object({ name: z.string(), usable: z.string(), def: z.string(), x: z.number(), z: z.number(), yaw: z.number().default(0) })).default([]),
  lights: z.array(z.object({ kind: z.string(), x: z.number(), y: z.number(), z: z.number(), always: z.boolean().default(false) })).default([]),
  /** `nav = "walk"` boxes: cells forced walkable. */
  navWalk: z.array(z.object({ x: z.number(), z: z.number(), hx: z.number(), hz: z.number() })).default([]),
  /** `COL` collection: simple collision boxes (block nav; the camera keeps out of them). */
  colliders: z.array(z.object({ x: z.number(), y: z.number(), z: z.number(), hx: z.number(), hy: z.number(), hz: z.number() })).default([]),
  /** `INTERIOR_VOLUME` collection: inside one, roof and upper-floor models over it hide. */
  interiors: z.array(z.object({ x: z.number(), z: z.number(), hx: z.number(), hz: z.number(), y0: z.number(), y1: z.number() })).default([]),
  /** Water bodies: surface level and extent; their basins are in `heights`. */
  water: z.array(z.object({ x: z.number(), z: z.number(), r: z.number(), level: z.number() })).default([]),
  /** Rivers as carved: centreline samples with their water level (the channel is in `heights`). */
  rivers: z
    .array(z.object({ width: z.number(), samples: z.array(z.tuple([z.number(), z.number(), z.number()])), fall: z.boolean() }))
    .default([]),
  /** Optional painted ground: base64 RGBA bytes (path, sand, rock, snow), (size+1)² texels. */
  splat: z.string().optional(),
});
export type RegionManifest = z.infer<typeof RegionManifest>;

/** One shard of the shattered world (DESIGN.md §8.7). Angles in degrees, distances in metres. */
export const ShardDef = z.object({
  id,
  /** Visitable region on the shard; scenery-only shards have none. */
  region: z.string().optional(),
  /** debris: rubble from shards that collided (the orbits are failing, DESIGN.md §12.4). */
  kind: z.enum(['village', 'city', 'wild', 'barren', 'debris']),
  /** Mean radius; taken from the region's island when it has one. */
  radius: z.number().positive().optional(),
  /** Depth of the rocky underside below the surface (default 0.8 × radius). */
  depth: z.number().positive().optional(),
  seed: z.number().int().default(0),
  orbit: z.object({
    a: z.number().positive(),
    e: z.number().min(0).max(0.5).default(0),
    i: z.number().default(0),
    node: z.number().default(0),
    peri: z.number().default(0),
    /** Mean anomaly at game time 0. */
    m0: z.number().default(0),
    /**
     * A drained crystal no longer holds the orbit (DESIGN.md §8.7): from day `since`
     * (game days, negative = before the game starts) the eccentricity grows by up to
     * `e`, approaching it over `days`. Period and mean motion are untouched, so the
     * shard wanders from its place without drifting away for good.
     */
  }),
  spin: z.object({
    /** Local solar day in hours. */
    day: z.number().positive().default(24),
    /** How far the spin axis leans up out of the shard's horizontal plane (like a latitude: 0 = sun straight overhead at noon). */
    latitude: z.number().min(-80).max(80).default(20),
    /** Tilt of the spin axis against the orbit normal (seasons). */
    obliquity: z.number().default(0),
    /** Local hour at game time 0. */
    phase: z.number().default(0),
  }).default({ day: 24, latitude: 20, obliquity: 0, phase: 0 }),
});
export type ShardDef = z.infer<typeof ShardDef>;

export const CosmosDef = z.object({
  sun: z.object({
    radius: z.number().positive(),
    /** Reference orbit: a shard at `orbit` metres goes round once in `year` days (fixes the sun's mass). */
    orbit: z.number().positive(),
    year: z.number().positive(),
  }),
  shards: z.array(ShardDef),
});
export type CosmosDef = z.infer<typeof CosmosDef>;

/** A skyship ferry between two docks (sim/voyage.ts). */
export const RouteDef = z.object({
  id,
  from: z.object({ region: z.string(), x: z.number(), z: z.number() }),
  to: z.object({ region: z.string(), x: z.number(), z: z.number() }),
  fee: z.number().int().nonnegative(),
  /** Game hours the crossing takes. */
  hours: z.number().positive(),
});
export type RouteDef = z.infer<typeof RouteDef>;

/** Low-detail stand-in for a distant shard, baked by the content build from the real region. */
export const ShardProxy = z.object({
  radius: z.number(),
  depth: z.number(),
  /** Outline radii at evenly spaced angles (angle = atan2(z, x)). */
  outline: z.array(z.number()),
  /** Surface heights on `rings`+1 rings (0 = centre … rings = the edge), outline.length samples each, ring-major. */
  rings: z.number().int(),
  heights: z.array(z.number()),
  /** Houses: x, z, hx, hz, height, wall colour, roof colour (shard-centred coordinates). */
  houses: z.array(z.tuple([z.number(), z.number(), z.number(), z.number(), z.number(), z.number(), z.number()])),
  /** Tree clumps: x, z, size, kind (0 oak, 1 pine). */
  trees: z.array(z.tuple([z.number(), z.number(), z.number(), z.number()])),
});
export type ShardProxy = z.infer<typeof ShardProxy>;

const rgb = z.tuple([z.number(), z.number(), z.number()]);
/** One grading setting (DESIGN.md §10.1); see data/grades.yaml. */
export const GradeParams = z.object({
  lift: rgb.default([0, 0, 0]),
  gamma: rgb.default([1, 1, 1]),
  gain: rgb.default([1, 1, 1]),
  contrast: z.number().min(0.5).max(2).default(1),
  saturation: z.number().min(0).max(2).default(1),
  shadows: rgb.default([0, 0, 0]),
  highlights: rgb.default([0, 0, 0]),
});
export type GradeParams = z.infer<typeof GradeParams>;
/** A region's look: LUTs for day, golden hour and night. */
export const GradeDef = z.object({ id, day: GradeParams, golden: GradeParams, night: GradeParams });
export type GradeDef = z.infer<typeof GradeDef>;

export const ContentBundle = z.object({
  version: z.literal(1),
  hash: z.string(),
  items: z.array(ItemDef),
  effects: z.array(EffectDef),
  talents: z.array(TalentDef).default([]),
  abilities: z.array(AbilityDef),
  classes: z.array(ClassDef),
  /** A player's party: one to six members (DESIGN.md §11.1). */
  party: z.array(PartyMemberDef).min(1).max(6),
  creatures: z.array(CreatureDef),
  loot: z.array(LootTableDef),
  shops: z.array(ShopDef),
  recipes: z.array(RecipeDef),
  quests: z.array(QuestDef),
  factions: z.array(FactionDef),
  regions: z.array(RegionDef),
  manifests: z.record(z.string(), RegionManifest).default({}),
  cosmos: CosmosDef,
  routes: z.array(RouteDef).default([]),
  regionStates: z.array(RegionStateDef).default([]),
  events: z.array(StoryEventDef).default([]),
  cutscenes: z.array(CutsceneDef).default([]),
  grades: z.array(GradeDef).default([]),
  /** Renamed ids: old → new, applied when loading older saves (DESIGN.md §17). */
  aliases: z.object({
    regions: z.record(z.string(), z.string()).default({}),
    items: z.record(z.string(), z.string()).default({}),
    creatures: z.record(z.string(), z.string()).default({}),
    quests: z.record(z.string(), z.string()).default({}),
  }).default({ regions: {}, items: {}, creatures: {}, quests: {} }),
  /** shard id → baked proxy */
  proxies: z.record(z.string(), ShardProxy).default({}),
  /** Compiled Ink stories by id, per locale: dialogue[locale][storyId] = ink JSON string. */
  dialogue: z.record(z.string(), z.record(z.string(), z.string())),
  /** storyId → keywords with a `topic_<keyword>` knot. */
  topics: z.record(z.string(), z.array(z.string())),
  /** locale → key → text */
  locale: z.record(z.string(), z.record(z.string(), z.string())),
  startRegion: z.string(),
});
export type ContentBundle = z.infer<typeof ContentBundle>;
