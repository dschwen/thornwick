/** Print a GLB's structure: meshes, attributes, skins, joints and rest rotations. */
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { MeshoptDecoder } from 'meshoptimizer';

await MeshoptDecoder.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder });
for (const f of process.argv.slice(2)) {
  const doc = await io.read(f);
  const root = doc.getRoot();
  console.log(`== ${f}`);
  for (const m of root.listMeshes())
    for (const p of m.listPrimitives()) {
      const attrs = p.listSemantics().map((s) => `${s}:${p.getAttribute(s)!.getType()}`);
      const c = p.getAttribute('COLOR_0');
      let alpha = '';
      if (c) {
        const el: number[] = [];
        const uniq = new Set<string>();
        for (let i = 0; i < c.getCount(); i += 7) {
          c.getElement(i, el);
          uniq.add(el.slice(0, 3).map((x) => x.toFixed(1)).join(','));
        }
        alpha += ` colours≈${[...uniq].slice(0, 6).join(' | ')} (${uniq.size} distinct)`;
      }
      const tint = p.getAttribute('_TINT');
      if (tint) {
        let n = 0;
        for (let i = 0; i < tint.getCount(); i++) if (tint.getScalar(i) > 0.5) n++;
        alpha += ` tinted ${n}/${tint.getCount()}`;
      }
      if (c && c.getElementSize() === 4) {
        let lo = 1;
        let hi = 0;
        const el: number[] = [];
        for (let i = 0; i < c.getCount(); i++) {
          c.getElement(i, el);
          lo = Math.min(lo, el[3]!);
          hi = Math.max(hi, el[3]!);
        }
        alpha = ` alpha ${lo.toFixed(2)}..${hi.toFixed(2)}`;
      }
      console.log(`  mesh ${m.getName()} [${attrs.join(' ')}] verts ${p.getAttribute('POSITION')!.getCount()} mat ${p.getMaterial()?.getName()}${alpha}`);
    }
  for (const s of root.listSkins()) {
    const rots = s.listJoints().map((j) => `${j.getName()}${j.getRotation().map((x) => x.toFixed(2)).join(',') === '0.00,0.00,0.00,1.00' ? '' : `!${j.getRotation().map((x) => x.toFixed(2))}`}`);
    console.log(`  skin joints: ${rots.join(' ')}`);
  }
  for (const t of root.listTextures()) console.log(`  texture ${t.getName()} ${t.getMimeType()} ${t.getSize()?.join('x')} ${(t.getImage()?.byteLength ?? 0) / 1024 | 0} KB`);
}
