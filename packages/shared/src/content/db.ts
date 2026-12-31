import type {
  AbilityDef,
  ClassDef,
  ContentBundle,
  CreatureDef,
  EffectDef, TalentDef,
  FactionDef,
  ItemDef,
  LootTableDef,
  QuestDef,
  RecipeDef,
  RegionDef,
  RouteDef,
  ShopDef,
} from './schema';
import { Cosmos } from '../world/cosmos';

const index = <T extends { id: string }>(list: T[]): Map<string, T> => new Map(list.map((x) => [x.id, x]));

/** Indexed, read-only view of a compiled content bundle. */
export class ContentDB {
  readonly items: Map<string, ItemDef>;
  readonly effects: Map<string, EffectDef>;
  readonly talents: Map<string, TalentDef>;
  readonly abilities: Map<string, AbilityDef>;
  readonly classes: Map<string, ClassDef>;
  readonly creatures: Map<string, CreatureDef>;
  readonly loot: Map<string, LootTableDef>;
  readonly shops: Map<string, ShopDef>;
  readonly recipes: Map<string, RecipeDef>;
  readonly quests: Map<string, QuestDef>;
  readonly factions: Map<string, FactionDef>;
  readonly regions: Map<string, RegionDef>;
  readonly routes: Map<string, RouteDef>;
  /** Orbits, spin and local time of every shard (world/cosmos.ts). */
  readonly cosmos: Cosmos;

  constructor(readonly bundle: ContentBundle) {
    this.items = index(bundle.items);
    this.effects = index(bundle.effects);
    this.talents = index(bundle.talents);
    this.abilities = index(bundle.abilities);
    this.classes = index(bundle.classes);
    this.creatures = index(bundle.creatures);
    this.loot = index(bundle.loot);
    this.shops = index(bundle.shops);
    this.recipes = index(bundle.recipes);
    this.quests = index(bundle.quests);
    this.factions = index(bundle.factions);
    this.regions = index(bundle.regions);
    this.routes = index(bundle.routes);
    this.cosmos = new Cosmos(bundle.cosmos, bundle.regions, bundle.events);
  }

  get hash(): string {
    return this.bundle.hash;
  }

  item(id: string): ItemDef {
    const d = this.items.get(id);
    if (!d) throw new Error(`Unknown item '${id}'`);
    return d;
  }

  creature(id: string): CreatureDef {
    const d = this.creatures.get(id);
    if (!d) throw new Error(`Unknown creature '${id}'`);
    return d;
  }

  hostile(a: string, b: string): boolean {
    if (a === b) return false;
    return !!this.factions.get(a)?.hostile.includes(b) || !!this.factions.get(b)?.hostile.includes(a);
  }

  /** Localised string with {param} substitution; falls back to English, then the key. */
  text(locale: string, key: string, params?: Record<string, string | number>): string {
    let s = this.bundle.locale[locale]?.[key] ?? this.bundle.locale.en?.[key] ?? key;
    if (params) for (const [k, v] of Object.entries(params)) s = s.split(`{${k}}`).join(String(v));
    return s;
  }

  story(locale: string, id: string): string | undefined {
    return this.bundle.dialogue[locale]?.[id] ?? this.bundle.dialogue.en?.[id];
  }
}
