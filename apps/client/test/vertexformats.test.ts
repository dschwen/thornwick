import { describe, expect, it } from 'vitest';
import * as THREE from 'three/webgpu';
import { hasWebGPUFormat, webgpuSafeGeometry } from '../src/render/assets';

/** Quantized glTF attributes must reach WebGPU in a format it has (DESIGN.md §20). */
describe('WebGPU vertex formats', () => {
  it('converts 16-bit × 3 positions, 8-bit × 3 colours and 16-bit × 1 data to floats, leaving the rest', () => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Int16Array([32767, 0, -32767, 16384, 0, 0]), 3, true));
    g.setAttribute('color', new THREE.BufferAttribute(new Uint8Array([255, 0, 128, 0, 255, 0]), 3, true));
    g.setAttribute('_tint', new THREE.BufferAttribute(new Uint16Array([65535, 0]), 1, true));
    g.setAttribute('uv', new THREE.BufferAttribute(new Uint16Array([0, 65535, 65535, 0]), 2, true));
    g.setAttribute('skinIndex', new THREE.Uint16BufferAttribute([0, 1, 2, 3, 0, 1, 2, 3], 4));
    const uv = g.getAttribute('uv');
    expect(webgpuSafeGeometry(g)).toBe(3);
    for (const a of Object.values(g.attributes)) expect(hasWebGPUFormat(a)).toBe(true);
    const p = g.getAttribute('position');
    expect(p.array).toBeInstanceOf(Float32Array);
    expect(p.getX(0)).toBeCloseTo(1, 4);
    expect(p.getZ(0)).toBeCloseTo(-1, 4);
    expect(p.getX(1)).toBeCloseTo(0.5, 3);
    expect(g.getAttribute('color').getZ(0)).toBeCloseTo(128 / 255, 4);
    expect(g.getAttribute('_tint').getX(0)).toBeCloseTo(1, 4);
    // 2- and 4-component small types exist in WebGPU and stay as they are.
    expect(g.getAttribute('uv')).toBe(uv);
    expect(g.getAttribute('skinIndex').array).toBeInstanceOf(Uint16Array);
  });
});
