/**
 * The scenario's clock. Every service the bench drives takes `now`, but some defaults and the queue
 * read the wall clock, so for a run the bench replaces `Date` with one that reads this clock: a
 * month plays the same on whatever day it is run.
 */
const RealDate = globalThis.Date;

export interface ScenarioClock {
  set(at: Date): void;
  restore(): void;
}

export function scenarioClock(start: Date): ScenarioClock {
  let now = start.getTime();
  class BenchDate extends RealDate {
    constructor(...args: unknown[]) {
      super(...((args.length ? args : [now]) as [number]));
    }
    static override now(): number {
      return now;
    }
    // A date made by a library that kept the real class is still a Date.
    static override [Symbol.hasInstance](value: unknown): boolean {
      return value instanceof RealDate;
    }
  }
  globalThis.Date = BenchDate as DateConstructor;
  return {
    set: (at) => {
      now = at.getTime();
    },
    restore: () => {
      globalThis.Date = RealDate;
    },
  };
}

/**
 * Minutes from midnight as the wall clock reads them, `HH:MM`, to the nearest minute. The whole
 * minute is rounded before it is split: a road time can put an arrival at 09:59.6, which is 10:00,
 * never 09:60, a time `ukInstant` cannot read.
 */
export function clockWords(minutes: number): string {
  const whole = Math.round(minutes);
  return `${String(Math.floor(whole / 60)).padStart(2, '0')}:${String(whole % 60).padStart(2, '0')}`;
}
