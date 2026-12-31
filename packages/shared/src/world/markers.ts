import type { RegionManifest } from '../content/schema';

/** Light colours by Blender `light = "<kind>"` (DESIGN.md §13.1). */
export const LIGHT_KINDS: Record<string, { color: number; always: boolean }> = {
  lantern: { color: 0xffb15c, always: false },
  torch: { color: 0xff9a4a, always: true },
  brazier: { color: 0xff7a30, always: true },
  candle: { color: 0xffc880, always: true },
  crystal: { color: 0x8fe8ff, always: true },
};

const slug = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');

/**
 * Fold a Blender manifest's markers into the raw region YAML (before validation), so
 * the simulation sees them as ordinary placements, sites, lights and nav overrides.
 * Placement ids are `<region>_<object name>`: Blender names are unique per file.
 *
 *   entity = "npc.edda" | "creature.wolf" | "item.rope" | "wolf"
 *   usable = "door" | "bed" | "lever" | …     container = "chest_small"
 *   site = "forge"    light = "torch"    nav = "block" | "walk" | "door"
 */
export function mergeMarkers(raw: Record<string, unknown>, m: RegionManifest): void {
  const region = String(raw.id);
  const placements = ((raw.placements as unknown[]) ?? []).slice();
  for (const e of m.entities) {
    const [kind, def] = e.def.includes('.') ? (e.def.split('.', 2) as [string, string]) : ['creature', e.def];
    placements.push({ id: `${region}_${slug(e.name)}`, type: kind === 'item' ? 'item' : 'creature', def, x: e.x, z: e.z, yaw: e.yaw });
  }
  for (const u of m.usables) {
    placements.push({ id: `${region}_${slug(u.name)}`, type: 'usable', usable: u.usable, def: u.def, x: u.x, z: u.z, yaw: u.yaw, ...(u.usable === 'door' ? {} : { blocks: true }) });
  }
  raw.placements = placements;
  raw.sites = [...((raw.sites as unknown[]) ?? []), ...m.sites.map((s) => ({ ...s }))];
  raw.lights = [
    ...((raw.lights as unknown[]) ?? []),
    ...m.lights.map((l) => {
      const k = LIGHT_KINDS[l.kind] ?? LIGHT_KINDS.lantern!;
      return { x: l.x, y: l.y, z: l.z, color: k.color, always: l.always || k.always };
    }),
  ];
  const overrides = ((raw.navOverrides as unknown[]) ?? []).slice();
  for (const r of m.navWalk) {
    for (let z = Math.floor(r.z - r.hz); z < Math.ceil(r.z + r.hz); z++) for (let x = Math.floor(r.x - r.hx); x < Math.ceil(r.x + r.hx); x++) overrides.push({ x, z, block: false });
  }
  raw.navOverrides = overrides;
}
