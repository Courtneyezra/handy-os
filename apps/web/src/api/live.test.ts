// @vitest-environment jsdom
/** The browser end of the desk's live stream (HAO-525 part 2). */
import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { QueryClientProvider } from '@tanstack/react-query';
import { ApiProvider, LIVE_REFRESH_MS, LIVE_STREAMED_REFRESH_MS, useRoute } from './hooks';
import type { ApiClient } from './client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { followDeskLive, LIVE_STALE_EVERY_MS, type LiveSource } from './live';

function fakeSource() {
  const handlers = new Map<string, () => void>();
  const source: LiveSource & { fire(type: string): void; closed: boolean; readyState: number } = {
    closed: false,
    readyState: 0,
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

// A bug seen on a slow test runner: desk reads took 3 to 6 seconds while another journey's changes
// sent a notice every second. Each read was dropped for a new one before it landed, so Ben's card kept
// the Refund button he had already pressed, and the dropped reads piled up on the server.
describe('notices that come faster than the server answers', () => {
  const READ_MS = 3_000;
  const NOTICE_EVERY_MS = 400;
  /** A server that reads its state at once and answers READ_MS later. */
  const slowDesk = async () => {
    const server = { version: 0, out: 0, mostOut: 0 };
    const read = async () => {
      const seen = server.version;
      server.out += 1;
      server.mostOut = Math.max(server.mostOut, server.out);
      await new Promise((r) => setTimeout(r, READ_MS));
      server.out -= 1;
      return seen;
    };
    const queries = new QueryClient();
    const desk = new QueryObserver(queries, { queryKey: ['deskHome'], queryFn: read });
    desk.subscribe(() => undefined);
    await vi.advanceTimersByTimeAsync(READ_MS);
    expect(desk.getCurrentResult().data).toBe(0);
    const source = fakeSource();
    const stop = followDeskLive(queries, () => source, { now: () => Date.now() });
    const shown = () => desk.getCurrentResult().data;
    return { server, source, stop, shown };
  };

  it('shows a change within two reads while notices keep coming, with one read out at a time', async () => {
    vi.useFakeTimers();
    const { server, source, stop, shown } = await slowDesk();
    const changes = async (ms: number) => {
      for (let waited = 0; waited < ms; waited += NOTICE_EVERY_MS) {
        server.version += 1;
        source.fire('notice');
        await vi.advanceTimersByTimeAsync(NOTICE_EVERY_MS);
      }
    };
    await changes(5_000);
    const bens = server.version + 1;
    await changes(2 * READ_MS + LIVE_STALE_EVERY_MS);
    expect(shown()).toBeGreaterThanOrEqual(bens);
    expect(server.mostOut).toBe(1);
    stop();
  });

  it('reads once more what changed while a read was out, after that read lands', async () => {
    vi.useFakeTimers();
    const { server, source, stop, shown } = await slowDesk();
    source.fire('notice');
    await vi.advanceTimersByTimeAsync(READ_MS / 2);
    server.version = 1;
    source.fire('notice');
    await vi.advanceTimersByTimeAsync(3 * READ_MS);
    expect(shown()).toBe(1);
    stop();
  });
});

describe('a stream the browser gave up on', () => {
  it('is opened again after a pause, since a refused reconnect never retries by itself', async () => {
    vi.useFakeTimers();
    const sources = [fakeSource(), fakeSource()];
    const open = vi.fn(() => sources[open.mock.calls.length - 1]!);
    const stop = followDeskLive(new QueryClient(), open);
    sources[0]!.readyState = 2;
    sources[0]!.fire('error');
    expect(open).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(LIVE_REFRESH_MS);
    expect(open).toHaveBeenCalledTimes(2);
    stop();
    sources[1]!.readyState = 2;
    sources[1]!.fire('error');
    await vi.advanceTimersByTimeAsync(LIVE_REFRESH_MS * 2);
    expect(open).toHaveBeenCalledTimes(2);
  });
});

describe('what a notice reads again', () => {
  const queriesWith = async () => {
    const queries = new QueryClient();
    const reads = { desk: vi.fn(async () => 1), preview: vi.fn(async () => 1) };
    for (const [key, read] of [
      ['deskHome', reads.desk],
      ['deskManualQuotePreview', reads.preview],
    ] as const) {
      const observer = new QueryObserver(queries, { queryKey: [key], queryFn: read });
      observer.subscribe(() => undefined);
    }
    await vi.waitFor(() => expect(reads.desk).toHaveBeenCalledTimes(1));
    return { queries, reads };
  };

  it('leaves Ben’s quote preview alone', async () => {
    const { queries, reads } = await queriesWith();
    const source = fakeSource();
    followDeskLive(queries, () => source);
    source.fire('notice');
    await vi.waitFor(() => expect(reads.desk).toHaveBeenCalledTimes(2));
    expect(reads.preview).toHaveBeenCalledTimes(1);
  });

  it('only marks stale in a hidden tab, so nothing is read until it is shown', async () => {
    const { queries, reads } = await queriesWith();
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    const source = fakeSource();
    followDeskLive(queries, () => source);
    source.fire('notice');
    await new Promise((r) => setTimeout(r, 20));
    expect(reads.desk).toHaveBeenCalledTimes(1);
    expect(queries.getQueryState(['deskHome'])?.isInvalidated).toBe(true);
    vi.restoreAllMocks();
  });
});

describe('polling beside the stream', () => {
  // A desk list reads every 30 seconds; while the stream is open it reads every 2 minutes, and when
  // the stream drops it goes back to every 30 seconds.
  const list = () => {
    const client = { get: vi.fn(async () => 1) } as unknown as ApiClient;
    const queries = new QueryClient();
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(
        QueryClientProvider,
        { client: queries },
        createElement(ApiProvider, { value: client }, children),
      );
    renderHook(() => useRoute('deskHome', undefined, { refetchInterval: LIVE_REFRESH_MS }), { wrapper });
    return { queries, reads: client.get as unknown as ReturnType<typeof vi.fn> };
  };
  const elapse = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

  it('slows to the 2-minute net while the stream is open and returns to 30 seconds when it drops', async () => {
    vi.useFakeTimers();
    const { queries, reads } = list();
    await elapse(1);
    const source = fakeSource();
    followDeskLive(queries, () => source);
    source.fire('open');
    await elapse(1_100);
    const afterOpen = reads.mock.calls.length;
    await elapse(LIVE_REFRESH_MS * 2);
    expect(reads.mock.calls.length).toBe(afterOpen);
    await elapse(LIVE_STREAMED_REFRESH_MS);
    expect(reads.mock.calls.length).toBe(afterOpen + 1);

    source.fire('error');
    await elapse(1_100);
    const afterDrop = reads.mock.calls.length;
    await elapse(LIVE_REFRESH_MS + 100);
    expect(reads.mock.calls.length).toBe(afterDrop + 1);
    await elapse(LIVE_REFRESH_MS);
    expect(reads.mock.calls.length).toBe(afterDrop + 2);
  });
});
