import { angleLerp, type EntityState, type SnapshotMsg } from '@world/shared';

interface Sample {
  tick: number;
  x: number;
  z: number;
  yaw: number;
}

/** Replicated entity: merged state (deltas patch it) plus a pose history. */
export interface ClientEntity {
  id: number;
  s: EntityState;
  samples: Sample[];
}

export interface Pose {
  x: number;
  z: number;
  yaw: number;
}

/** Render this many ticks behind the newest snapshot to absorb jitter (DESIGN.md §7.4). */
const INTERP_TICKS = 2.5;
const MAX_SAMPLES = 16;

/**
 * Client mirror of replicated state with snapshot interpolation. Identical for the
 * local worker and the WebSocket server.
 */
export class ClientWorld {
  readonly entities = new Map<number, ClientEntity>();
  playerId = '';
  tickRate = 20;
  latestTick = 0;
  minutes = 480;
  paused = false;
  /** Bumped whenever anything the UI shows changes (cheap invalidation). */
  version = 0;
  private baseTime: number | null = null;

  onAdd: (e: ClientEntity) => void = () => {};
  onRemove: (e: ClientEntity) => void = () => {};
  onChange: (e: ClientEntity, delta: EntityState) => void = () => {};

  apply(msg: SnapshotMsg, now: number): void {
    if (msg.full) {
      const keep = new Set(msg.ents.map((e) => e.id));
      for (const [id, e] of [...this.entities]) {
        if (!keep.has(id)) {
          this.entities.delete(id);
          this.onRemove(e);
        }
      }
    }
    for (const id of msg.gone) {
      const e = this.entities.get(id);
      if (e) {
        this.entities.delete(id);
        this.onRemove(e);
      }
    }
    for (const d of msg.ents) {
      const existing = this.entities.get(d.id);
      if (existing && !msg.full) {
        const moved = d.x !== undefined || d.z !== undefined || d.yaw !== undefined;
        const regionChanged = d.region !== undefined && d.region !== existing.s.region;
        Object.assign(existing.s, d);
        if (regionChanged) existing.samples = [];
        if (moved || regionChanged) this.pushSample(existing, msg.tick);
        this.onChange(existing, d);
      } else if (existing) {
        existing.s = { ...d };
        existing.samples = [];
        this.pushSample(existing, msg.tick);
        this.onChange(existing, d);
      } else {
        const e: ClientEntity = { id: d.id, s: { ...d }, samples: [] };
        this.pushSample(e, msg.tick);
        this.entities.set(d.id, e);
        this.onAdd(e);
      }
    }
    if (msg.ents.length || msg.gone.length) this.version++;
    this.latestTick = msg.tick;
    this.minutes = msg.minutes;
    this.paused = msg.paused;

    // Estimate the wall-clock time of tick 0; the lowest-latency arrival wins,
    // later ones drift the estimate to follow clock skew.
    const dtMs = 1000 / this.tickRate;
    const candidate = now - msg.tick * dtMs;
    if (this.baseTime === null || candidate < this.baseTime || msg.full) this.baseTime = candidate;
    else this.baseTime += (candidate - this.baseTime) * 0.02;
  }

  private pushSample(e: ClientEntity, tick: number): void {
    if (e.s.x === undefined || e.s.z === undefined) return;
    const last = e.samples[e.samples.length - 1];
    // Idle entities send nothing; pin the old pose one tick back so we interpolate
    // over one tick instead of the whole idle period.
    if (last && last.tick < tick - 1) e.samples.push({ ...last, tick: tick - 1 });
    e.samples.push({ tick, x: e.s.x, z: e.s.z, yaw: e.s.yaw ?? 0 });
    if (e.samples.length > MAX_SAMPLES) e.samples.splice(0, e.samples.length - MAX_SAMPLES);
  }

  renderTick(now: number): number {
    if (this.baseTime === null) return this.latestTick;
    const t = (now - this.baseTime) / (1000 / this.tickRate) - INTERP_TICKS;
    return Math.min(t, this.latestTick);
  }

  pose(e: ClientEntity, tick: number, out: Pose): Pose {
    const s = e.samples;
    if (!s.length) {
      out.x = e.s.x ?? 0;
      out.z = e.s.z ?? 0;
      out.yaw = e.s.yaw ?? 0;
      return out;
    }
    const last = s[s.length - 1]!;
    if (tick >= last.tick || s.length === 1) {
      out.x = last.x;
      out.z = last.z;
      out.yaw = last.yaw;
      return out;
    }
    for (let i = s.length - 2; i >= 0; i--) {
      const a = s[i]!;
      if (a.tick <= tick) {
        const b = s[i + 1]!;
        const f = (tick - a.tick) / (b.tick - a.tick);
        out.x = a.x + (b.x - a.x) * f;
        out.z = a.z + (b.z - a.z) * f;
        out.yaw = angleLerp(a.yaw, b.yaw, f);
        return out;
      }
    }
    out.x = s[0]!.x;
    out.z = s[0]!.z;
    out.yaw = s[0]!.yaw;
    return out;
  }

  get(id: number): ClientEntity | undefined {
    return this.entities.get(id);
  }

  /** The local player's party, in spawn order. */
  party(): ClientEntity[] {
    // In join order (ROADMAP 5), as the host orders it: the leader first.
    return [...this.entities.values()].filter((e) => e.s.t === 'actor' && e.s.owner === this.playerId).sort((a, b) => (a.s.joined ?? 0) - (b.s.joined ?? 0) || a.id - b.id);
  }

  /** Items directly inside a container or carried/equipped by an actor. */
  children(parent: number): ClientEntity[] {
    return [...this.entities.values()].filter((e) => e.s.t === 'item' && e.s.parent === parent).sort((a, b) => a.id - b.id);
  }

  equipment(actor: number): Map<string, ClientEntity> {
    const m = new Map<string, ClientEntity>();
    for (const e of this.children(actor)) if (e.s.slot) m.set(e.s.slot, e);
    return m;
  }

  pack(actor: number): ClientEntity[] {
    return this.children(actor).filter((e) => !e.s.slot);
  }

  /** Total of an item def carried by the party (including nested bags). */
  partyCount(def: string): number {
    const party = new Set(this.party().map((p) => p.id));
    let n = 0;
    for (const e of this.entities.values()) {
      if (e.s.t !== 'item' || e.s.def !== def) continue;
      let p = e.s.parent;
      let guard = 0;
      while (p !== null && p !== undefined && guard++ < 8) {
        if (party.has(p)) {
          n += e.s.qty ?? 1;
          break;
        }
        p = this.entities.get(p)?.s.parent;
      }
    }
    return n;
  }
}
