// @vitest-environment jsdom
/** The browser end of the desk's live stream (HAO-525 part 2). */
import { QueryClient } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { followDeskLive, type LiveSource } from './live';

function fakeSource() {
  const handlers = new Map<string, () => void>();
  const source: LiveSource & { fire(type: string): void; closed: boolean } = {
    closed: false,
    addEventListener: (type, listener) => void handlers.set(type, listener),
    close() {
      this.closed = true;
    },
    fire: (type) => handlers.get(type)?.(),
  };
  return source;
}

afterEach(() => vi.useRealTimers());

describe('following the desk stream', () => {
  it('marks cached reads stale at most once a second however many notices come', async () => {
    vi.useFakeTimers();
    const queries = new QueryClient();
    const invalidate = vi.spyOn(queries, 'invalidateQueries');
    const source = fakeSource();
    const stop = followDeskLive(queries, () => source, { now: () => Date.now() });
    source.fire('notice');
    source.fire('notice');
    source.fire('notice');
    expect(invalidate).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(invalidate).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(invalidate).toHaveBeenCalledTimes(2);
    stop();
    expect(source.closed).toBe(true);
  });

  it('reads everything again when the stream opens, to catch what a drop missed', () => {
    const queries = new QueryClient();
    const invalidate = vi.spyOn(queries, 'invalidateQueries');
    const source = fakeSource();
    followDeskLive(queries, () => source)();
    expect(invalidate).not.toHaveBeenCalled();
    const again = fakeSource();
    followDeskLive(queries, () => again);
    again.fire('open');
    expect(invalidate).toHaveBeenCalledTimes(1);
  });
});
