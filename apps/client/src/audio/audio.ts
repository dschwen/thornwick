import type { Settings } from '../settings';

/**
 * Procedural Web Audio (DESIGN.md §13): every sound is synthesised, so the game
 * ships no audio files. Buses: master → music / ambience / sfx. SFX are spatialised
 * with PannerNodes relative to the camera focus. Music is three generative stems
 * (pad, melody, drums) cross-faded by game state.
 */
export class Audio {
  private ctx: AudioContext | null = null;
  private master!: GainNode;
  private music!: GainNode;
  private amb!: GainNode;
  private sfx!: GainNode;
  /** Voice bus (DESIGN.md §16): the murmur under NPC lines. */
  private voice!: GainNode;
  /** Recorded effects (Opus in Ogg, `npm run audio`), by sound name; the synth covers the rest. */
  private readonly recorded = new Map<string, AudioBuffer>();
  private noise!: AudioBuffer;
  private stems: Record<'pad' | 'melody' | 'drums' | 'drone', GainNode> | null = null;
  private ambLayers: Record<'wind' | 'birds' | 'crickets' | 'drips' | 'rain', GainNode> | null = null;
  private state: { combat: boolean; ambience: string; night: boolean; music: string; rain: number; wind: number; town: boolean } = { combat: false, ambience: 'outdoor', night: false, music: 'explore', rain: 0, wind: 0.2, town: false };
  private nextNote = 0;
  private step = 0;
  private timer: ReturnType<typeof setInterval> | null = null;

  /** Must be called from a user gesture (browser autoplay policy). */
  start(): void {
    if (this.ctx) {
      void this.ctx.resume();
      return;
    }
    const ctx = new AudioContext();
    this.ctx = ctx;
    this.master = ctx.createGain();
    const comp = ctx.createDynamicsCompressor();
    this.master.connect(comp).connect(ctx.destination);
    this.music = this.bus();
    this.amb = this.bus();
    this.sfx = this.bus();
    this.voice = this.bus();
    void this.loadRecorded();
    this.noise = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const d = this.noise.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    this.startAmbience();
    this.startMusic();
  }

  /** Fetch and decode the recorded effects this browser can play (Opus in Ogg). */
  private async loadRecorded(): Promise<void> {
    try {
      const res = await fetch('/assets/audio/index.json');
      if (!res.ok) return;
      const idx = (await res.json()) as { sounds: { name: string; file: string; type: string }[] };
      const probe = document.createElement('audio');
      await Promise.all(
        idx.sounds.map(async (s) => {
          if (!probe.canPlayType(s.type)) return;
          const data = await (await fetch(`/assets/audio/${s.file}`)).arrayBuffer();
          const buf = await this.ctx!.decodeAudioData(data).catch(() => null);
          if (buf) this.recorded.set(s.name, buf);
        }),
      );
    } catch {
      // Offline or no assets: the live synth plays everything.
    }
  }

  /** Names of the recorded effects in use (tests and the F3 overlay). */
  recordedSounds(): string[] {
    return [...this.recorded.keys()].sort();
  }

  /** The musical state (DESIGN.md §16): combat, tension (crypts, tense regions), town, or explore. */
  musicMode(): 'combat' | 'tension' | 'town' | 'explore' {
    const s = this.state;
    if (s.combat) return 'combat';
    if (s.ambience === 'crypt' || s.music === 'tension') return 'tension';
    if (s.town || s.music === 'town') return 'town';
    return 'explore';
  }

  private bus(): GainNode {
    const g = this.ctx!.createGain();
    g.connect(this.master);
    return g;
  }

  applySettings(s: Settings): void {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this.master.gain.setTargetAtTime(s.master, t, 0.05);
    this.music.gain.setTargetAtTime(s.music * 0.6, t, 0.05);
    this.amb.gain.setTargetAtTime(s.ambience * 0.7, t, 0.05);
    this.sfx.gain.setTargetAtTime(s.sfx, t, 0.05);
    this.voice.gain.setTargetAtTime(s.voice * 0.5, t, 0.05);
  }

  /** Listener at the camera focus, facing the camera's forward direction. */
  setListener(x: number, y: number, z: number, fx: number, fz: number): void {
    const l = this.ctx?.listener;
    if (!l || !l.positionX) return;
    const t = this.ctx!.currentTime;
    l.positionX.setTargetAtTime(x, t, 0.05);
    l.positionY.setTargetAtTime(y + 12, t, 0.05);
    l.positionZ.setTargetAtTime(z, t, 0.05);
    l.forwardX.setTargetAtTime(fx, t, 0.05);
    l.forwardY.setTargetAtTime(-0.6, t, 0.05);
    l.forwardZ.setTargetAtTime(fz, t, 0.05);
  }

  setState(p: Partial<typeof this.state>): void {
    Object.assign(this.state, p);
    if (!this.ctx || !this.stems || !this.ambLayers) return;
    const t = this.ctx.currentTime;
    const crypt = this.state.ambience === 'crypt';
    // Stem mix per musical state, crossfaded (DESIGN.md §16).
    const mode = this.musicMode();
    const mix = { explore: [0.5, 0.3, 0, 0], town: [0.3, 0.45, 0.18, 0], tension: [0.18, 0.08, 0, 0.42], combat: [0.35, 0.35, 0.55, 0.4] }[mode];
    const fast = mode === 'combat' ? 0.4 : 2;
    this.stems.pad.gain.setTargetAtTime(mix[0]!, t, 1.5);
    this.stems.melody.gain.setTargetAtTime(mix[1]!, t, 1.5);
    this.stems.drums.gain.setTargetAtTime(mix[2]!, t, mode === 'combat' ? 0.4 : 3);
    this.stems.drone.gain.setTargetAtTime(mix[3]!, t, fast);
    this.ambLayers.wind.gain.setTargetAtTime(crypt ? 0.05 : 0.2 + 0.5 * this.state.wind, t, 2);
    this.ambLayers.rain.gain.setTargetAtTime(crypt ? 0 : 0.7 * this.state.rain, t, 2);
    this.ambLayers.birds.gain.setTargetAtTime(!crypt && !this.state.night && this.state.rain < 0.2 ? 0.5 : 0, t, 3);
    this.ambLayers.crickets.gain.setTargetAtTime(!crypt && this.state.night ? 0.35 : 0, t, 3);
    this.ambLayers.drips.gain.setTargetAtTime(crypt ? 0.6 : 0, t, 2);
  }

  // ------------------------------------------------------------------ SFX

  private out(x?: number, z?: number): AudioNode {
    const ctx = this.ctx!;
    if (x === undefined || z === undefined) return this.sfx;
    const p = ctx.createPanner();
    // HRTF (DESIGN.md §16): sounds sit in front of, behind and around the listener.
    p.panningModel = 'HRTF';
    p.distanceModel = 'inverse';
    p.refDistance = 8;
    p.rolloffFactor = 1.2;
    p.positionX.value = x;
    p.positionY.value = 0;
    p.positionZ.value = z;
    p.connect(this.sfx);
    return p;
  }

  private env(g: GainNode, t: number, a: number, peak: number, decay: number): void {
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(peak, t + a);
    g.gain.exponentialRampToValueAtTime(0.0001, t + a + decay);
  }

  private tone(dest: AudioNode, type: OscillatorType, f0: number, f1: number, t: number, dur: number, peak: number): void {
    const ctx = this.ctx!;
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = type;
    o.frequency.setValueAtTime(f0, t);
    o.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t + dur);
    this.env(g, t, 0.005, peak, dur);
    o.connect(g).connect(dest);
    o.start(t);
    o.stop(t + dur + 0.05);
  }

  private hiss(dest: AudioNode, t: number, dur: number, peak: number, filter: BiquadFilterType, f0: number, f1: number, q = 1): void {
    const ctx = this.ctx!;
    const s = ctx.createBufferSource();
    s.buffer = this.noise;
    const f = ctx.createBiquadFilter();
    f.type = filter;
    f.Q.value = q;
    f.frequency.setValueAtTime(f0, t);
    f.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t + dur);
    const g = ctx.createGain();
    this.env(g, t, 0.004, peak, dur);
    s.connect(f).connect(g).connect(dest);
    s.start(t, Math.random());
    s.stop(t + dur + 0.05);
  }

  play(name: string, x?: number, z?: number): void {
    if (!this.ctx) return;
    const t = this.ctx.currentTime + 0.01;
    const o = name === 'murmur' ? this.voice : this.out(x, z);
    const rec = this.recorded.get(name);
    if (rec) {
      const src = this.ctx.createBufferSource();
      src.buffer = rec;
      // A little pitch spread so repeats do not sound identical.
      src.playbackRate.value = 0.94 + Math.random() * 0.12;
      const g = this.ctx.createGain();
      g.gain.value = 0.7;
      src.connect(g).connect(o);
      src.start(t);
      return;
    }
    switch (name) {
      case 'chop':
        this.tone(o, 'sine', 170, 80, t, 0.12, 0.6);
        this.hiss(o, t, 0.05, 0.5, 'bandpass', 2600, 1800, 1.4);
        break;
      case 'murmur':
        for (let i = 0; i < 3; i++) this.tone(o, 'sawtooth', 140 + i * 12, 125, t + i * 0.13, 0.1, 0.06);
        break;
      case 'swing':
        this.hiss(o, t, 0.18, 0.4, 'bandpass', 600, 2400, 2);
        break;
      case 'hit':
        this.tone(o, 'sine', 140, 50, t, 0.18, 0.8);
        this.hiss(o, t, 0.08, 0.5, 'lowpass', 3000, 400);
        break;
      case 'arrow_hit':
        this.hiss(o, t, 0.06, 0.5, 'highpass', 2000, 1200);
        this.tone(o, 'triangle', 300, 120, t, 0.08, 0.4);
        break;
      case 'miss':
        this.hiss(o, t, 0.22, 0.25, 'bandpass', 1800, 500, 3);
        break;
      case 'spell':
        this.tone(o, 'sine', 300, 900, t, 0.5, 0.3);
        this.tone(o, 'triangle', 450, 1350, t + 0.05, 0.45, 0.15);
        this.hiss(o, t, 0.5, 0.12, 'bandpass', 4000, 8000, 4);
        break;
      case 'heal':
        [523, 659, 784, 1046].forEach((f, i) => this.tone(o, 'sine', f, f, t + i * 0.07, 0.4, 0.18));
        break;
      case 'door_open':
      case 'door_close': {
        const ctx = this.ctx;
        const osc = ctx.createOscillator();
        osc.type = 'sawtooth';
        osc.frequency.setValueAtTime(name === 'door_open' ? 90 : 70, t);
        const lfo = ctx.createOscillator();
        lfo.frequency.value = 23;
        const lg = ctx.createGain();
        lg.gain.value = 25;
        lfo.connect(lg).connect(osc.frequency);
        const f = ctx.createBiquadFilter();
        f.type = 'bandpass';
        f.frequency.value = 900;
        f.Q.value = 6;
        const g = ctx.createGain();
        this.env(g, t, 0.02, 0.25, name === 'door_open' ? 0.45 : 0.15);
        osc.connect(f).connect(g).connect(o);
        osc.start(t);
        lfo.start(t);
        osc.stop(t + 0.6);
        lfo.stop(t + 0.6);
        if (name === 'door_close') this.tone(o, 'sine', 90, 40, t + 0.12, 0.2, 0.7);
        break;
      }
      case 'pickup':
      case 'coins':
        this.tone(o, 'square', 1800, 1800, t, 0.05, 0.08);
        this.tone(o, 'square', 2400, 2400, t + 0.06, 0.08, 0.08);
        break;
      case 'bell':
        [220, 440 * 1.19, 660 * 1.07, 880 * 1.31].forEach((f, i) => this.tone(this.sfx, 'sine', f, f * 0.995, t, 3.5 - i * 0.6, 0.25 / (i + 1)));
        break;
      case 'portal':
        this.tone(o, 'sine', 120, 480, t, 1.2, 0.3);
        this.hiss(o, t, 1.2, 0.2, 'bandpass', 300, 3000, 2);
        break;
      case 'push':
        this.hiss(o, t, 0.4, 0.3, 'lowpass', 400, 200);
        break;
      case 'death':
        this.tone(o, 'sawtooth', 160, 60, t, 0.8, 0.2);
        break;
      case 'level':
        [392, 523, 659, 784].forEach((f, i) => this.tone(this.sfx, 'triangle', f, f, t + i * 0.12, 0.5, 0.25));
        break;
      case 'quest':
        [523, 784].forEach((f, i) => this.tone(this.sfx, 'triangle', f, f, t + i * 0.15, 0.6, 0.2));
        break;
      case 'click':
        this.tone(this.sfx, 'square', 900, 600, t, 0.03, 0.05);
        break;
      case 'thunder':
        this.hiss(this.sfx, t, 3.5, 0.9, 'lowpass', 900, 60);
        this.tone(this.sfx, 'sine', 55, 30, t + 0.05, 3, 0.5);
        break;
      case 'impact':
        // A shard striking a shard: a long roar with a sub-bass thud under it.
        this.hiss(this.sfx, t, 6, 1, 'lowpass', 500, 40);
        this.tone(this.sfx, 'sine', 42, 18, t, 5, 0.8);
        this.tone(this.sfx, 'triangle', 80, 30, t + 0.1, 2.5, 0.35);
        break;
      case 'alert':
        this.tone(this.sfx, 'triangle', 660, 440, t, 0.25, 0.3);
        this.tone(this.sfx, 'triangle', 660, 440, t + 0.18, 0.25, 0.3);
        break;
    }
  }

  // ------------------------------------------------------------------ ambience

  private loopNoise(dest: AudioNode, type: BiquadFilterType, freq: number, q: number): BiquadFilterNode {
    const ctx = this.ctx!;
    const s = ctx.createBufferSource();
    s.buffer = this.noise;
    s.loop = true;
    const f = ctx.createBiquadFilter();
    f.type = type;
    f.frequency.value = freq;
    f.Q.value = q;
    s.connect(f).connect(dest);
    s.start();
    return f;
  }

  private startAmbience(): void {
    const ctx = this.ctx!;
    const mk = (): GainNode => {
      const g = ctx.createGain();
      g.gain.value = 0;
      g.connect(this.amb);
      return g;
    };
    this.ambLayers = { wind: mk(), birds: mk(), crickets: mk(), drips: mk(), rain: mk() };
    // Rain: high-passed noise plus a softer low band for the patter on leaves.
    this.loopNoise(this.ambLayers.rain, 'highpass', 1400, 0.4);
    this.loopNoise(this.ambLayers.rain, 'bandpass', 600, 0.6);
    const wind = this.loopNoise(this.ambLayers.wind, 'lowpass', 500, 0.7);
    const lfo = ctx.createOscillator();
    lfo.frequency.value = 0.07;
    const lg = ctx.createGain();
    lg.gain.value = 250;
    lfo.connect(lg).connect(wind.frequency);
    lfo.start();
    this.setState({});
  }

  private ambienceTick(): void {
    if (!this.ctx || !this.ambLayers) return;
    const t = this.ctx.currentTime;
    if (Math.random() < 0.15) {
      // Bird chirp: quick frequency glides.
      const base = 2200 + Math.random() * 1800;
      for (let i = 0; i < 2 + Math.floor(Math.random() * 3); i++) this.tone(this.ambLayers.birds, 'sine', base, base * (1.2 + Math.random() * 0.3), t + i * 0.09, 0.07, 0.12);
    }
    if (Math.random() < 0.5) {
      const f = 4200 + Math.random() * 300;
      for (let i = 0; i < 3; i++) this.tone(this.ambLayers.crickets, 'square', f, f, t + i * 0.045, 0.02, 0.03);
    }
    if (Math.random() < 0.12) this.tone(this.ambLayers.drips, 'sine', 1400 + Math.random() * 900, 400, t, 0.12, 0.25);
  }

  // ------------------------------------------------------------------ music

  private startMusic(): void {
    const ctx = this.ctx!;
    const mk = (): GainNode => {
      const g = ctx.createGain();
      g.gain.value = 0;
      g.connect(this.music);
      return g;
    };
    this.stems = { pad: mk(), melody: mk(), drums: mk(), drone: mk() };
    // Drone: two detuned saws through a low-pass.
    const f = ctx.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.value = 220;
    f.connect(this.stems.drone);
    for (const hz of [55, 55.4, 82.4]) {
      const o = ctx.createOscillator();
      o.type = 'sawtooth';
      o.frequency.value = hz;
      const g = ctx.createGain();
      g.gain.value = 0.12;
      o.connect(g).connect(f);
      o.start();
    }
    this.nextNote = ctx.currentTime + 0.1;
    this.timer = setInterval(() => this.schedule(), 100);
    this.setState({});
  }

  /** D dorian progression: Dm – C – G – Am, one chord per bar of 8 steps. */
  private schedule(): void {
    if (!this.ctx || !this.stems) return;
    this.ambienceTick();
    const chords = [[146.8, 174.6, 220.0], [130.8, 164.8, 196.0], [98.0, 123.5, 146.8], [110.0, 130.8, 164.8]];
    const scale = [293.7, 329.6, 349.2, 392.0, 440.0, 493.9, 523.3, 587.3];
    const stepLen = this.state.combat ? 0.18 : 0.32;
    while (this.nextNote < this.ctx.currentTime + 0.3) {
      const t = this.nextNote;
      const bar = Math.floor(this.step / 8) % chords.length;
      const beat = this.step % 8;
      if (beat === 0) {
        for (const hz of chords[bar]!) {
          const o = this.ctx.createOscillator();
          o.type = 'triangle';
          o.frequency.value = hz;
          const g = this.ctx.createGain();
          g.gain.setValueAtTime(0.0001, t);
          g.gain.exponentialRampToValueAtTime(0.09, t + 0.6);
          g.gain.exponentialRampToValueAtTime(0.0001, t + stepLen * 8 + 0.4);
          o.connect(g).connect(this.stems.pad);
          o.start(t);
          o.stop(t + stepLen * 8 + 0.5);
        }
      }
      // Melody: sparse, chord-aware random walk (seeded by step for variety, not repetition).
      if (Math.random() < (this.state.combat ? 0.7 : 0.4)) {
        const root = scale.indexOf(chords[bar]![0]! * 2);
        const idx = Math.max(0, Math.min(scale.length - 1, (root >= 0 ? root : 0) + [0, 2, 4, 1, 3][Math.floor(Math.random() * 5)]!));
        this.tone(this.stems.melody, 'sine', scale[idx]!, scale[idx]!, t, stepLen * 1.8, 0.12);
      }
      if (beat % 4 === 0) this.tone(this.stems.drums, 'sine', 110, 40, t, 0.25, 0.9);
      if (beat % 4 === 2) this.hiss(this.stems.drums, t, 0.12, 0.35, 'bandpass', 1800, 900, 1);
      if (this.state.combat && beat % 2 === 1) this.hiss(this.stems.drums, t, 0.04, 0.2, 'highpass', 7000, 6000);
      this.nextNote += stepLen;
      this.step++;
    }
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    void this.ctx?.close();
    this.ctx = null;
    this.stems = null;
    this.ambLayers = null;
  }
}

export const audio = new Audio();
