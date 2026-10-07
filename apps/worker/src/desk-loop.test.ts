import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startDeskLoop } from './desk-loop';

describe('the desk loop', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('tells the pass in hand to drain, and waits for it before the database is closed', async () => {
    const order: string[] = [];
    let finish = () => {};
    let draining: () => boolean = () => false;
    let passes = 0;
    const loop = startDeskLoop((drain) => {
      passes += 1;
      draining = drain;
      order.push('pass started');
      return new Promise<void>((resolve) => {
        finish = () => {
          order.push('pass finished');
          resolve();
        };
      });
    }, 1_000);

    await vi.advanceTimersByTimeAsync(1_000);
    expect(passes).toBe(1);
    expect(draining()).toBe(false);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(passes).toBe(1);

    const shutdown = loop.stop().then(() => order.push('pool closed'));
    expect(draining()).toBe(true);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(order).toEqual(['pass started']);

    finish();
    await shutdown;
    expect(order).toEqual(['pass started', 'pass finished', 'pool closed']);

    await vi.advanceTimersByTimeAsync(5_000);
    expect(passes).toBe(1);
  });

  it('runs the next pass once the previous one has finished', async () => {
    let passes = 0;
    const loop = startDeskLoop(() => {
      passes += 1;
      return Promise.resolve();
    }, 1_000);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(passes).toBe(3);
    await loop.stop();
  });
});
