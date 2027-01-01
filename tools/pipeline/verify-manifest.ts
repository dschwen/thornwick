/**
 * Check a manifest exported by Blender against the one it was imported from
 * (tools/blender/test_addon.py): same terrain, same props, plus the test model and
 * nav block, and it must load through the engine's manifest region builder.
 *
 *   npx tsx tools/pipeline/verify-manifest.ts ORIGINAL.json EXPORTED.json [--plain]
 */
import { readFileSync } from 'node:fs';
import { buildRegion, mergeMarkers, RegionDef, RegionManifest } from '@world/shared';
import { buildBundle } from '../../packages/content/src/build';

const [a, b] = process.argv.slice(2);
const orig = RegionManifest.parse(JSON.parse(readFileSync(a!, 'utf8')));
const out = RegionManifest.parse(JSON.parse(readFileSync(b!, 'utf8')));
const fail = (m: string): never => {
  console.error(`[verify-manifest] FAIL: ${m}`);
  process.exit(1);
};
const def = buildBundle().regions.find((r) => r.id === 'oljaer')!;
const mdef = { ...def, generator: 'manifest' as const, manifest: 'm' };
const wo = buildRegion(mdef, 1337, { m: orig });
const wb = buildRegion(mdef, 1337, { m: out });
let maxDiff = 0;
for (let i = 0; i < wo.terrain.heights.length; i++) maxDiff = Math.max(maxDiff, Math.abs(wo.terrain.heights[i]! - wb.terrain.heights[i]!));
if (out.size !== orig.size) fail(`size ${out.size} ≠ ${orig.size}`);
if (maxDiff > 2e-3) fail(`terrain heights differ by up to ${maxDiff}`);
if (out.props.length !== orig.props.length) fail(`props ${out.props.length} ≠ ${orig.props.length}`);
for (let i = 0; i < orig.props.length; i++) {
  const p = orig.props[i]!;
  const q = out.props.find((x) => Math.abs(x.x - p.x) < 1e-2 && Math.abs(x.z - p.z) < 1e-2 && x.kind === p.kind);
  if (!q) fail(`prop ${p.kind} at ${p.x},${p.z} lost`);
  const dyaw = Math.abs(Math.atan2(Math.sin(q!.yaw - p.yaw), Math.cos(q!.yaw - p.yaw)));
  if (dyaw > 1e-3 || Math.abs(q!.scale - p.scale) > 1e-3) fail(`prop ${p.kind} transform changed: ${JSON.stringify([p, q])}`);
}
// `--plain`: a file with no test edits (a region level file, test_level.py): terrain and
// props must survive, nothing else is expected.
if (process.argv.includes('--plain')) {
  console.log(`[verify-manifest] OK (plain): ${out.props.length} props, max height diff ${maxDiff.toExponential(2)}`);
  process.exit(0);
}
const m = out.models.find((x) => x.file === 'test_statue.glb');
if (!m || Math.abs(m.x - 130) > 1e-3 || Math.abs(m.z - 120) > 1e-3) fail(`statue model missing or misplaced: ${JSON.stringify(out.models)}`);
const blk = out.navBlocks[0];
if (!blk || Math.abs(blk.x - 134) > 1e-3 || Math.abs(blk.z - 120) > 1e-3 || Math.abs(blk.hx - 1) > 1e-3) fail(`nav block wrong: ${JSON.stringify(out.navBlocks)}`);
if (wb.nav.staticWalkable(134.2, 120.2)) fail('nav block not applied');
// Splat: unchanged everywhere (±1 byte) except the dirt clearing painted at (100, 100).
if (!wo.splat || !wb.splat) fail('splat layer missing');
const res = out.size + 1;
let splatDiff = 0;
for (let z = 0; z < res; z++)
  for (let x = 0; x < res; x++) {
    const i = (z * res + x) * 4;
    const painted = (x - 100) ** 2 + (z - 100) ** 2 <= 9;
    if (painted && wb.splat![i]! !== 255) fail(`painted texel ${x},${z} has path ${wb.splat![i]}`);
    for (let k = painted ? 1 : 0; k < 4; k++) splatDiff = Math.max(splatDiff, Math.abs(wo.splat![i + k]! - wb.splat![i + k]!));
  }
if (splatDiff > 1) fail(`splat changed by up to ${splatDiff}/255 outside the painted clearing`);
// DESIGN.md §13.1: custom-property markers and the design's collections.
const near = (p: { x: number; z: number }, x: number, z: number): boolean => Math.abs(p.x - x) < 1e-2 && Math.abs(p.z - z) < 1e-2;
if (!out.entities.some((e) => e.def === 'creature.wolf' && near(e, 128, 118))) fail(`entity marker lost: ${JSON.stringify(out.entities)}`);
if (!out.sites.some((s) => s.id === 'test_site' && near(s, 126, 118))) fail(`site marker lost: ${JSON.stringify(out.sites)}`);
if (!out.usables.some((u) => u.usable === 'chest' && u.def === 'chest' && near(u, 124, 118))) fail(`container marker lost: ${JSON.stringify(out.usables)}`);
if (!out.usables.some((u) => u.usable === 'door' && u.def === 'gate' && near(u, 122, 118))) fail(`door marker lost`);
if (!out.lights.some((l) => l.kind === 'torch' && near(l, 120, 118) && Math.abs(l.y - 14.5) < 1e-2)) fail(`light marker lost: ${JSON.stringify(out.lights)}`);
const roof = out.models.find((x) => x.file === 'test_roof.glb');
if (roof?.layer !== 'roof') fail(`roof layer missing: ${JSON.stringify(out.models)}`);
if (m!.lod1 !== 'test_statue.lod1.glb') fail('LOD1 twin not linked');
const hall = out.interiors[0];
if (!hall || !near(hall, 100, 130) || Math.abs(hall.hx - 4) > 1e-2 || Math.abs(hall.hz - 3) > 1e-2) fail(`interior volume wrong: ${JSON.stringify(out.interiors)}`);
const wall = out.colliders[0];
if (!wall || !near(wall, 110, 110) || Math.abs(wall.hx - 3) > 1e-2) fail(`collider wrong: ${JSON.stringify(out.colliders)}`);
if (wb.nav.staticWalkable(111.5, 110.2)) fail('collider does not block nav');
if (wb.nav.sightClear({ x: 110, z: 107 }, { x: 110, z: 113 }, 0.5)) fail('collider does not block sight');
// The content build folds markers into the region: placements, sites, lights, walkable cells.
const raw: Record<string, unknown> = { ...def, placements: [...def.placements], sites: [...def.sites], lights: [...def.lights], navOverrides: [...def.navOverrides] };
mergeMarkers(raw, out);
const merged = RegionDef.parse(raw);
const guard = merged.placements.find((p) => p.id === 'oljaer_test_guard');
if (guard?.type !== 'creature' || guard.def !== 'wolf') fail(`entity not placed: ${JSON.stringify(guard)}`);
if (!merged.placements.some((p) => p.id === 'oljaer_test_coffer' && p.usable === 'chest')) fail('container not placed');
if (!merged.placements.some((p) => p.id === 'oljaer_test_door' && p.usable === 'door' && p.def === 'gate')) fail('door not placed');
if (!merged.sites.some((s) => s.id === 'test_site')) fail('site not registered');
if (!merged.lights.some((l) => near(l, 120, 118) && l.always)) fail('torch not lit');
const wm = buildRegion({ ...merged, generator: 'manifest', manifest: 'm' }, 1337, { m: out });
if (!wm.nav.staticWalkable(134.2, 120.2)) fail('nav = "walk" did not open the blocked cell');
console.log(`[verify-manifest] OK: ${out.props.length} props, max height diff ${maxDiff.toExponential(2)}, splat diff ${splatDiff}/255, model + nav block + painted clearing + §13.1 markers and collections round-tripped`);
