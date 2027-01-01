import { describe, expect, it } from 'vitest';
import OpusScript from 'opusscript';
import { RATE, SOUNDS, encodeOggOpus, oggCrc } from './build';

/** Split an Ogg stream into pages, checking each page's CRC. */
function pages(b: Buffer): { granule: bigint; flags: number; packets: Buffer[] }[] {
  const out: { granule: bigint; flags: number; packets: Buffer[] }[] = [];
  let o = 0;
  while (o < b.length) {
    expect(b.toString('ascii', o, o + 4)).toBe('OggS');
    const n = b[o + 26]!;
    const lacing = [...b.subarray(o + 27, o + 27 + n)];
    const size = lacing.reduce((a, x) => a + x, 0);
    const pg = Buffer.from(b.subarray(o, o + 27 + n + size));
    const crc = pg.readUInt32LE(22);
    pg.writeUInt32LE(0, 22);
    expect(oggCrc(pg)).toBe(crc);
    const packets: Buffer[] = [];
    let p = o + 27 + n;
    let cur = 0;
    for (const l of lacing) {
      cur += l;
      if (l < 255) {
        packets.push(b.subarray(p, p + cur));
        p += cur;
        cur = 0;
      }
    }
    out.push({ granule: b.readBigInt64LE(o + 6), flags: b[o + 5]!, packets });
    o += 27 + n + size;
  }
  return out;
}

describe('recorded sound effects: Opus in Ogg (DESIGN.md §16)', () => {
  it('writes a valid Ogg Opus stream that decodes back to the sound', () => {
    const pcm = SOUNDS.chop!();
    const { ogg, preSkip } = encodeOggOpus(pcm);
    const ps = pages(ogg);
    expect(ps[0]!.packets[0]!.toString('ascii', 0, 8)).toBe('OpusHead');
    expect(ps[0]!.flags & 0x02).toBe(2); // beginning of stream
    expect(ps[1]!.packets[0]!.toString('ascii', 0, 8)).toBe('OpusTags');
    const last = ps[ps.length - 1]!;
    expect(last.flags & 0x04).toBe(4); // end of stream
    expect(Number(last.granule)).toBe(preSkip + pcm.length);
    // Decode every audio packet and compare energy with the source.
    const dec = new OpusScript(RATE, 1, OpusScript.Application.AUDIO);
    const decoded: number[] = [];
    for (const p of ps.slice(2)) for (const pk of p.packets) {
      const frame = dec.decode(pk);
      for (let i = 0; i < frame.length / 2; i++) decoded.push(frame.readInt16LE(i * 2) / 32768);
    }
    dec.delete();
    const out = decoded.slice(preSkip, preSkip + pcm.length);
    expect(out.length).toBe(pcm.length);
    const rms = (a: ArrayLike<number>): number => Math.sqrt(Array.from(a).reduce((s, v) => s + v * v, 0) / a.length);
    expect(rms(out) / rms(pcm)).toBeGreaterThan(0.8);
    expect(rms(out) / rms(pcm)).toBeLessThan(1.25);
    // Small: a chop is a few KB.
    expect(ogg.length).toBeLessThan(12_000);
  });

  it('is deterministic and covers every sound', () => {
    for (const [name, make] of Object.entries(SOUNDS)) {
      const a = encodeOggOpus(make()).ogg;
      const b = encodeOggOpus(make()).ogg;
      expect(a.equals(b), name).toBe(true);
    }
  });
});
