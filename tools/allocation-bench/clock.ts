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
