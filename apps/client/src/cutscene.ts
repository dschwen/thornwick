import type { CutsceneDef, CutsceneShot } from '@world/shared';

/** What the frame loop needs from the current shot. */
export interface ShotFrame {
  shot: CutsceneShot;
  /** 0..1 through the shot. */
  u: number;
  /** Sky shots: the game minute to show the cosmos at (time-lapse). */
  skyMinutes: number | null;
  /** 0 (clear) … 1 (black): fades at the ends of `fade` shots. */
  black: number;
  /** 0..1 white flash at the start of `flash` shots. */
  flash: number;
}

/**
 * Plays a cutscene (DESIGN.md §12.5): a list of shots, each a few seconds, with
 * captions, fades, a flash and a shake, and either a camera look at the current region
 * or a time-lapse of the sky through a narrow lens. Story events start them; every
 * player sees the same one. Skippable unless the content says otherwise.
 */
export class CutscenePlayer {
  private index = 0;
  private t = 0;
  done = false;

  constructor(
    readonly def: CutsceneDef,
    /** Game minute an event's actions began (its flag plus delay), or null if unknown. */
    private readonly eventStart: (event: string) => number | null,
  ) {}

  get shot(): CutsceneShot {
    return this.def.shots[this.index]!;
  }

  update(dt: number): ShotFrame | null {
    if (this.done) return null;
    this.t += dt;
    while (this.t >= this.shot.dur) {
      this.t -= this.shot.dur;
      this.index++;
      if (this.index >= this.def.shots.length) {
        this.done = true;
        return null;
      }
    }
    const shot = this.shot;
    const u = Math.min(1, this.t / shot.dur);
    let skyMinutes: number | null = null;
    if (shot.sky) {
      const start = this.eventStart(shot.sky.event);
      if (start !== null) skyMinutes = start + shot.sky.from + (shot.sky.to - shot.sky.from) * u;
    }
    const edge = 0.9;
    const black = shot.fade === 'in' ? Math.max(0, 1 - this.t / edge) : shot.fade === 'out' ? Math.max(0, 1 - (shot.dur - this.t) / edge) : 0;
    const flash = shot.flash ? Math.max(0, 1 - this.t / 0.8) : 0;
    return { shot, u, skyMinutes, black, flash };
  }

  /** True when this shot just began (for its sound). */
  justStarted(dt: number): boolean {
    return this.t <= dt + 1e-6;
  }

  skip(): void {
    if (this.def.skippable) this.done = true;
  }
}
