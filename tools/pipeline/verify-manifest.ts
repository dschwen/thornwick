/**
 * Check a manifest exported by Blender against the one it was imported from
 * (tools/blender/test_addon.py): same terrain, same props, plus the test model and
 * nav block, and it must load through the engine's manifest region builder.
 *
 *   npx tsx tools/pipeline/verify-manifest.ts ORIGINAL.json EXPORTED.json
 */
import { readFileSync } from 'node:fs';
import { buildRegion, RegionManifest } from '@world/shared';
import { buildBundle } from '../../packages/content/src/build';

const [a, b] = process.argv.slice(2);
const orig = RegionManifest.parse(JSON.parse(readFileSync(a!, 'utf8')));
const out = RegionManifest.parse(JSON.parse(readFileSync(b!, 'utf8')));
const fail = (m: string): never => {
  console.error(`[verify-manifest] FAIL: ${m}`);
  process.exit(1);
};
const def = buildBundle().regions.find((r) => r.id === 'valley')!;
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
console.log(`[verify-manifest] OK: ${out.props.length} props, max height diff ${maxDiff.toExponential(2)}, splat diff ${splatDiff}/255, model + nav block + painted clearing round-tripped`);
