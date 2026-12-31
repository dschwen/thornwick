import { describe, expect, it } from 'vitest';
import { buildRegion } from '@world/shared';
import { bundle, db } from '../src/content';
import { proxyGeometry, undersideGeometry } from '../src/render/shardMesh';
import { makeSkyship } from '../src/render/skyship';
import { TerrainView } from '../src/render/terrain';
import * as THREE from 'three/webgpu';

const finite = (g: THREE.BufferGeometry): boolean => {
  const a = g.getAttribute('position').array as Float32Array;
  for (let i = 0; i < a.length; i++) if (!Number.isFinite(a[i]!)) return false;
  return true;
};

describe('shard rendering (DESIGN.md §10.8)', () => {
  it('builds a finite, compact proxy for every shard', () => {
    for (const s of bundle.cosmos.shards) {
      const g = proxyGeometry(bundle.proxies[s.id]!, s.kind, s.seed);
      expect(finite(g), s.id).toBe(true);
      // One draw each; small enough to keep a dozen in memory.
      expect(g.getAttribute('position').count, s.id).toBeLessThan(60000);
    }
  });

  it('gives island terrain a clean rim and an underside', () => {
    const w = buildRegion(db.regions.get('oljaer')!, 0);
    const view = new TerrainView(w);
    let underside = 0;
    view.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      expect(finite(m.geometry), m.name).toBe(true);
      if (m.name === 'underside') underside++;
      // No terrain vertex hangs down in the void.
      const p = m.geometry.getAttribute('position');
      // (A waterfall pours off the rim on purpose.)
      if (m.name !== 'underside' && m.name !== 'waterfall') for (let i = 0; i < p.count; i++) expect(p.getY(i)).toBeGreaterThan(-30);
    });
    expect(underside).toBe(1);
  });

  it('winds the underside outwards, so it is solid from outside and below', () => {
    const n = 32;
    const g = undersideGeometry({ radii: Array(n).fill(50), heights: Array(n).fill(2) }, 40, 1, n);
    const p = g.getAttribute('position');
    let outward = 0;
    let inward = 0;
    const a = new THREE.Vector3();
    const b = new THREE.Vector3();
    const c = new THREE.Vector3();
    for (let i = 0; i < p.count; i += 3) {
      a.fromBufferAttribute(p, i);
      b.fromBufferAttribute(p, i + 1);
      c.fromBufferAttribute(p, i + 2);
      const normal = new THREE.Vector3().subVectors(b, a).cross(new THREE.Vector3().subVectors(c, a));
      const centre = a.clone().add(b).add(c).divideScalar(3);
      // Outward = away from the axis, or downward for the underside.
      // The lip under the turf faces up; the cliff and cone face out and down.
      const away = centre.y > 1.5 ? new THREE.Vector3(0, 1, 0) : centre.clone().setY(0).normalize().add(new THREE.Vector3(0, centre.y < 0 ? -0.5 : 0, 0));
      if (normal.dot(away) > 0) outward++;
      else inward++;
    }
    expect(inward).toBeLessThan(outward * 0.05);
  });

  it('builds a skyship whose wings beat', () => {
    const ship = makeSkyship();
    const wing = ship.group.children[1]!;
    ship.update(0.1, 1);
    const a = wing.rotation.z;
    ship.update(0.5, 1);
    expect(wing.rotation.z).not.toBeCloseTo(a, 3);
  });
});
