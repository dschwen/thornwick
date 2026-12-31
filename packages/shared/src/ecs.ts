/**
 * Minimal entity-component store.
 *
 * Components are plain serialisable objects keyed by name, which keeps save games
 * and network replication trivial (DESIGN.md §5). The API is intentionally small so
 * the storage can later be swapped for struct-of-arrays without touching systems.
 */
export type Entity = number;

export class World<C extends object> {
  private nextId = 1;
  readonly entities = new Set<Entity>();
  private readonly stores = new Map<keyof C, Map<Entity, unknown>>();

  create(id?: Entity): Entity {
    const e = id ?? this.nextId++;
    if (id !== undefined && id >= this.nextId) this.nextId = id + 1;
    this.entities.add(e);
    return e;
  }

  /** Next id that `create()` will hand out (saved with games so ids stay stable). */
  get nextEntityId(): number {
    return this.nextId;
  }

  set nextEntityId(v: number) {
    this.nextId = Math.max(this.nextId, v);
  }

  destroy(e: Entity): void {
    if (!this.entities.delete(e)) return;
    for (const store of this.stores.values()) store.delete(e);
  }

  alive(e: Entity): boolean {
    return this.entities.has(e);
  }

  store<K extends keyof C>(key: K): Map<Entity, C[K]> {
    let s = this.stores.get(key);
    if (!s) {
      s = new Map();
      this.stores.set(key, s);
    }
    return s as Map<Entity, C[K]>;
  }

  add<K extends keyof C>(e: Entity, key: K, value: C[K]): C[K] {
    this.store(key).set(e, value);
    return value;
  }

  get<K extends keyof C>(e: Entity, key: K): C[K] | undefined {
    return this.store(key).get(e);
  }

  has(e: Entity, key: keyof C): boolean {
    return this.store(key).has(e);
  }

  remove(e: Entity, key: keyof C): void {
    this.store(key).delete(e);
  }

  /** Entities that have every listed component. Iterates the first store. */
  query(first: keyof C, ...rest: (keyof C)[]): Entity[] {
    const out: Entity[] = [];
    const others = rest.map((k) => this.store(k));
    for (const e of this.store(first).keys()) {
      if (others.every((s) => s.has(e))) out.push(e);
    }
    return out;
  }
}
