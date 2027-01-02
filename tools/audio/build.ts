/**
 * Recorded sound effects as Opus in Ogg (DESIGN.md §16).
 *
 *   npm run audio        → apps/client/public/assets/audio/<name>.ogg + index.json
 *
 * The sounds are synthesised offline here, with more layers and longer tails than the
 * live Web Audio synth can afford per hit, then encoded with libopus (opusscript, WASM)
 * and wrapped in an Ogg stream (RFC 7845). The client plays them where the browser can
 * decode Opus and falls back to its live synth elsewhere (so no AAC copy is needed).
 * Deterministic: the same code writes byte-identical files.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import OpusScript from 'opusscript';

export const RATE = 48_000;
const FRAME = 960; // 20 ms

// ---------------------------------------------------------------- synthesis

/** Seeded xorshift noise, so builds are reproducible. */
function noise(seed: number): () => number {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return ((s >>> 0) / 4294967296) * 2 - 1;
  };
}

/** RBJ biquad, one section. */
function biquad(kind: 'lowpass' | 'bandpass' | 'highpass', f: number, q: number): (x: number) => number {
  const w = (2 * Math.PI * f) / RATE;
  const a = Math.sin(w) / (2 * q);
  const c = Math.cos(w);
  let b0: number, b1: number, b2: number;
  if (kind === 'lowpass') [b0, b1, b2] = [(1 - c) / 2, 1 - c, (1 - c) / 2];
  else if (kind === 'highpass') [b0, b1, b2] = [(1 + c) / 2, -(1 + c), (1 + c) / 2];
  else [b0, b1, b2] = [a, 0, -a];
  const a0 = 1 + a;
  const a1 = -2 * c;
  const a2 = 1 - a;
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  return (x) => {
    const y = (b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2) / a0;
    x2 = x1;
    x1 = x;
    y2 = y1;
    y1 = y;
    return y;
  };
}

const env = (t: number, attack: number, decay: number): number => (t < attack ? t / attack : Math.exp(-(t - attack) / decay));

type Synth = (t: number, i: number) => number;

function render(seconds: number, fn: (n: () => number) => Synth, seed: number): Float32Array {
  const out = new Float32Array(Math.ceil(seconds * RATE));
  const s = fn(noise(seed));
  for (let i = 0; i < out.length; i++) out[i] = s(i / RATE, i);
  // Normalise to -1 dBFS and fade the last 10 ms.
  let peak = 0;
  for (const v of out) peak = Math.max(peak, Math.abs(v));
  const k = peak > 0 ? 0.89 / peak : 1;
  const fade = Math.floor(RATE * 0.01);
  for (let i = 0; i < out.length; i++) out[i] = out[i]! * k * Math.min(1, (out.length - i) / fade);
  return out;
}

/** The sounds. Names match `audio.play(name)` in the client. */
export const SOUNDS: Record<string, () => Float32Array> = {
  // Axe into wood: a hollow knock, a splintering crack, and the trunk's low answer.
  chop: () =>
    render(0.7, (n) => {
      const crack = biquad('bandpass', 2600, 1.4);
      const body = biquad('bandpass', 420, 3);
      return (t) => {
        const knock = Math.sin(2 * Math.PI * (160 * t - 60 * t * t)) * env(t, 0.002, 0.09);
        const trunk = Math.sin(2 * Math.PI * 82 * t) * env(t, 0.01, 0.25) * 0.5;
        const splinter = crack(n()) * env(t, 0.001, 0.03) * 3;
        const thud = body(n()) * env(t, 0.002, 0.06) * 2;
        return knock + trunk + splinter + thud;
      };
    }, 11),
  // A heavy crate dragged a metre over packed earth.
  push: () =>
    render(0.75, (n) => {
      const lp = biquad('lowpass', 700, 0.8);
      const bp = biquad('bandpass', 220, 2);
      return (t) => {
        const grain = 0.6 + 0.4 * Math.sin(2 * Math.PI * 17 * t) * Math.sin(2 * Math.PI * 5.3 * t);
        const shape = Math.min(1, t / 0.06) * Math.min(1, (0.75 - t) / 0.15);
        return (lp(n()) * 1.6 + bp(n()) * 0.8) * grain * shape;
      };
    }, 12),
  // A handful of coins: bright inharmonic pings scattered over 0.4 s.
  coins: () =>
    render(0.9, () => {
      const hits = Array.from({ length: 7 }, (_, k) => ({ at: 0.02 + k * 0.055 + (k % 3) * 0.013, f: 3100 + ((k * 761) % 1900) }));
      return (t) => {
        let v = 0;
        for (const h of hits) {
          const d = t - h.at;
          if (d < 0) continue;
          const e = Math.exp(-d / 0.09);
          v += (Math.sin(2 * Math.PI * h.f * d) + 0.6 * Math.sin(2 * Math.PI * h.f * 2.76 * d) + 0.3 * Math.sin(2 * Math.PI * h.f * 5.4 * d)) * e;
        }
        return v;
      };
    }, 13),
  // The chapel bell: bell partials (hum, prime, tierce, quint, nominal) with long tails.
  bell: () =>
    render(3.2, () => {
      const f = 330;
      const partials: [number, number, number][] = [
        [0.5, 0.5, 2.6],
        [1, 1, 1.9],
        [1.2, 0.45, 1.2],
        [1.5, 0.35, 0.9],
        [2, 0.6, 0.7],
        [2.66, 0.22, 0.45],
        [3.2, 0.15, 0.3],
      ];
      return (t) => {
        let v = 0;
        for (const [m, a, d] of partials) v += a * Math.sin(2 * Math.PI * f * m * t * (1 + 0.0007 * Math.sin(2 * Math.PI * 4 * t))) * env(t, 0.003, d);
        return v;
      };
    }, 14),
  // A wooden door on old hinges.
  door_open: () =>
    render(0.9, (n) => {
      const res = biquad('bandpass', 900, 6);
      let phase = 0;
      return (t) => {
        const f = 240 + 180 * Math.sin(Math.PI * Math.min(1, t / 0.7)) + 30 * Math.sin(2 * Math.PI * 9 * t);
        phase += (2 * Math.PI * f) / RATE;
        const stick = 0.5 + 0.5 * Math.sign(Math.sin(2 * Math.PI * 38 * t));
        const creak = Math.sin(phase) * stick * Math.min(1, t / 0.05) * Math.min(1, (0.9 - t) / 0.2);
        return creak * 0.6 + res(n()) * 0.3 * creak;
      };
    }, 15),
  // A short murmur under an NPC's line (the voice bus): buzz through two moving formants.
  murmur: () =>
    render(0.5, (n) => {
      const f1 = biquad('bandpass', 600, 4);
      const f2 = biquad('bandpass', 1500, 5);
      let phase = 0;
      return (t) => {
        const pitch = 135 + 25 * Math.sin(2 * Math.PI * 3 * t);
        phase += pitch / RATE;
        const buzz = (phase % 1) * 2 - 1 + n() * 0.05;
        const syll = Math.max(0, Math.sin(2 * Math.PI * 7 * t));
        return (f1(buzz) * 1.2 + f2(buzz) * 0.8) * syll * Math.min(1, (0.5 - t) / 0.1);
      };
    }, 16),

  // ---- ROADMAP 6: footsteps by surface.
  // Grass: a soft brush of mid noise.
  step_grass: () =>
    render(0.16, (n) => {
      const bp = biquad('bandpass', 1100, 0.9);
      return (t) => bp(n()) * env(t, 0.008, 0.035);
    }, 21),
  // Stone: a hard heel click and a gritty scuff.
  step_stone: () =>
    render(0.14, (n) => {
      const hp = biquad('highpass', 2800, 0.8);
      return (t) => Math.sin(2 * Math.PI * (230 * t - 300 * t * t)) * env(t, 0.001, 0.015) + hp(n()) * env(t, 0.001, 0.02) * 0.8;
    }, 22),
  // Wood: a hollow knock with a short boom under it.
  step_wood: () =>
    render(0.2, (n) => {
      const bp = biquad('bandpass', 650, 3);
      return (t) => Math.sin(2 * Math.PI * 170 * t) * env(t, 0.002, 0.04) + bp(n()) * env(t, 0.001, 0.03) * 1.2;
    }, 23),
  // Snow: a crunch, grainy noise gated in quick bursts.
  step_snow: () =>
    render(0.24, (n) => {
      const lp = biquad('lowpass', 2600, 0.7);
      return (t) => lp(n()) * (n() > 0.2 ? 1 : 0.2) * env(t, 0.01, 0.07);
    }, 24),
  // Water: a splash rising in pitch, with a drop or two.
  step_water: () =>
    render(0.3, (n) => {
      let bp = biquad('bandpass', 700, 1.5);
      return (t, i) => {
        if (i % 480 === 0) bp = biquad('bandpass', 700 + t * 6000, 1.5);
        return bp(n()) * env(t, 0.01, 0.08) + Math.sin(2 * Math.PI * (700 + 2000 * t) * t) * env(Math.max(0, t - 0.05), 0.002, 0.03) * 0.3;
      };
    }, 25),

  // ---- ROADMAP 6: ability sounds for the new abilities.
  // Frost: glassy partials over a cold hiss.
  frost: () =>
    render(0.8, (n) => {
      const hp = biquad('highpass', 5000, 1.2);
      return (t) => {
        let v = hp(n()) * env(t, 0.02, 0.25) * 0.6;
        for (const [f, a] of [[1760, 0.5], [2217, 0.35], [2637, 0.3], [3520, 0.2]] as const) v += a * Math.sin(2 * Math.PI * f * t) * env(t, 0.005, 0.3);
        return v;
      };
    }, 31),
  // Chain spark: crackling clicks and a buzz.
  spark: () =>
    render(0.5, (n) => {
      const hp = biquad('highpass', 3500, 0.9);
      return (t) => {
        const crackle = n() > 0.93 ? 1 : 0;
        const buzz = Math.sign(Math.sin(2 * Math.PI * 110 * t)) * 0.15;
        return (hp(n()) * crackle * 3 + buzz) * env(t, 0.003, 0.18);
      };
    }, 32),
  // Blink: a fast sweep down and back up.
  blink: () =>
    render(0.42, () => {
      let phase = 0;
      return (t) => {
        const f = t < 0.2 ? 1800 - 8000 * t : 200 + 8000 * (t - 0.2);
        phase += (2 * Math.PI * f) / RATE;
        return Math.sin(phase) * Math.min(1, t / 0.01) * Math.min(1, (0.42 - t) / 0.05);
      };
    }, 33),
  // Shout (taunt, rally): a rough voiced bark through a wide formant.
  shout: () =>
    render(0.6, (n) => {
      const f1 = biquad('bandpass', 700, 2);
      const f2 = biquad('bandpass', 1200, 3);
      let phase = 0;
      return (t) => {
        phase += (150 - 40 * t) / RATE;
        const buzz = (phase % 1) * 2 - 1 + n() * 0.2;
        return (f1(buzz) + f2(buzz) * 0.7) * env(t, 0.03, 0.25);
      };
    }, 34),
  // Shield bash: a dull boom and a metallic ring.
  bash: () =>
    render(0.6, (n) => {
      const lp = biquad('lowpass', 500, 0.8);
      return (t) => Math.sin(2 * Math.PI * (90 * t - 50 * t * t)) * env(t, 0.002, 0.1) + lp(n()) * env(t, 0.001, 0.05) + 0.25 * Math.sin(2 * Math.PI * 520 * t) * env(t, 0.002, 0.2);
    }, 35),
  // Fire: a whoosh into a crackling roar.
  fire: () =>
    render(0.9, (n) => {
      const lp = biquad('lowpass', 1800, 0.7);
      const hp = biquad('highpass', 4000, 1);
      return (t) => lp(n()) * Math.min(1, t / 0.12) * env(t, 0.12, 0.35) + hp(n()) * (n() > 0.96 ? 2 : 0) * env(t, 0.1, 0.4);
    }, 36),
  // Venom: a hiss with a wet, gurgling edge.
  venom: () =>
    render(0.5, (n) => {
      const bp = biquad('bandpass', 2800, 4);
      return (t) => bp(n()) * (0.6 + 0.4 * Math.sin(2 * Math.PI * 23 * t)) * env(t, 0.01, 0.16);
    }, 37),
};

// ---------------------------------------------------------------- Ogg / Opus

const CRC = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let r = i << 24;
    for (let k = 0; k < 8; k++) r = r & 0x80000000 ? (r << 1) ^ 0x04c11db7 : r << 1;
    t[i] = r >>> 0;
  }
  return t;
})();

export function oggCrc(b: Uint8Array): number {
  let c = 0;
  for (const x of b) c = ((c << 8) ^ CRC[((c >>> 24) ^ x) & 0xff]!) >>> 0;
  return c;
}

/** One Ogg page holding whole packets (each under 255 × 255 bytes). */
function page(packets: Uint8Array[], granule: bigint, serial: number, seq: number, flags: number): Buffer {
  const lacing: number[] = [];
  for (const p of packets) {
    let n = p.length;
    while (n >= 255) {
      lacing.push(255);
      n -= 255;
    }
    lacing.push(n);
  }
  const head = Buffer.alloc(27 + lacing.length);
  head.write('OggS', 0, 'ascii');
  head[4] = 0;
  head[5] = flags;
  head.writeBigInt64LE(granule, 6);
  head.writeUInt32LE(serial, 14);
  head.writeUInt32LE(seq, 18);
  head.writeUInt32LE(0, 22);
  head[26] = lacing.length;
  lacing.forEach((l, i) => (head[27 + i] = l));
  const out = Buffer.concat([head, ...packets]);
  out.writeUInt32LE(oggCrc(out), 22);
  return out;
}

export function encodeOggOpus(pcm: Float32Array, bitrate = 64_000): { ogg: Buffer; preSkip: number } {
  const enc = new OpusScript(RATE, 1, OpusScript.Application.AUDIO);
  enc.setBitrate(bitrate);
  const preSkip = 312; // libopus' look-ahead at 48 kHz
  const serial = 0x7417a9e1;
  const pages: Buffer[] = [];
  const opusHead = Buffer.alloc(19);
  opusHead.write('OpusHead', 0, 'ascii');
  opusHead[8] = 1; // version
  opusHead[9] = 1; // channels
  opusHead.writeUInt16LE(preSkip, 10);
  opusHead.writeUInt32LE(RATE, 12);
  opusHead.writeInt16LE(0, 16); // gain
  opusHead[18] = 0; // mapping family
  pages.push(page([opusHead], 0n, serial, 0, 0x02));
  const vendor = Buffer.from('thornwick audio build');
  const tags = Buffer.alloc(8 + 4 + vendor.length + 4);
  tags.write('OpusTags', 0, 'ascii');
  tags.writeUInt32LE(vendor.length, 8);
  vendor.copy(tags, 12);
  tags.writeUInt32LE(0, 12 + vendor.length);
  pages.push(page([tags], 0n, serial, 1, 0));
  // libopus delays its output by the pre-skip; pad the end with silence so the last
  // samples come out, and let the final granule position trim the padding.
  const total = preSkip + pcm.length;
  const frames = Math.ceil((pcm.length + preSkip) / FRAME);
  const padded = new Float32Array(frames * FRAME);
  padded.set(pcm, 0);
  let seq = 2;
  let batch: Uint8Array[] = [];
  const pcm16 = Buffer.alloc(FRAME * 2);
  for (let f = 0; f < frames; f++) {
    for (let i = 0; i < FRAME; i++) pcm16.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(padded[f * FRAME + i]! * 32767))), i * 2);
    batch.push(new Uint8Array(enc.encode(pcm16, FRAME)));
    const last = f === frames - 1;
    if (batch.length === 25 || last) {
      // The last page's granule is the true end (pre-skip + samples), which trims padding.
      const granule = last ? BigInt(total) : BigInt((f + 1) * FRAME);
      pages.push(page(batch, granule, serial, seq++, last ? 0x04 : 0));
      batch = [];
    }
  }
  enc.delete();
  return { ogg: Buffer.concat(pages), preSkip };
}

// ---------------------------------------------------------------- main

export interface AudioIndex {
  sounds: { name: string; file: string; type: string; seconds: number; bytes: number }[];
}

export function buildAll(outDir: string): AudioIndex {
  mkdirSync(outDir, { recursive: true });
  const index: AudioIndex = { sounds: [] };
  for (const [name, make] of Object.entries(SOUNDS)) {
    const pcm = make();
    const { ogg } = encodeOggOpus(pcm);
    writeFileSync(join(outDir, `${name}.ogg`), ogg);
    index.sounds.push({ name, file: `${name}.ogg`, type: 'audio/ogg; codecs=opus', seconds: +(pcm.length / RATE).toFixed(3), bytes: ogg.length });
  }
  writeFileSync(join(outDir, 'index.json'), `${JSON.stringify(index, null, 2)}\n`);
  return index;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
  const idx = buildAll(join(root, 'apps/client/public/assets/audio'));
  for (const s of idx.sounds) console.log(`${s.name.padEnd(10)} ${s.seconds.toFixed(2)} s  ${(s.bytes / 1024).toFixed(1)} KB`);
}
