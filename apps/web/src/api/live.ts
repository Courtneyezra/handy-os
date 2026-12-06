import type { QueryClient } from '@tanstack/react-query';
import { DESK_LIVE_ROUTE } from '@handy-os/contracts';
import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { setStreamOpen } from './hooks';

/** The most often a burst of notices marks what is cached stale. */
export const LIVE_STALE_EVERY_MS = 1_000;

export interface LiveSource {
  addEventListener(type: string, listener: () => void): void;
  close(): void;
}

/**
 * Follow the desk's live stream: every notice marks the cached reads stale (and active ones read
 * again), at most once a second. While the stream is open the lists poll slowly; when it drops they
 * poll as before, and everything is read again each time the stream opens, since notices sent
 * while it was down were not heard. Returns what stops it.
 */
export function followDeskLive(
  queries: QueryClient,
  open: () => LiveSource,
  clock: { now(): number } = Date,
): () => void {
  let source: LiveSource | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let last = -Infinity;
  let stopped = false;

  const refresh = () => {
    last = clock.now();
    timer = undefined;
    void queries.invalidateQueries();
  };
  const onNotice = () => {
    if (timer) return;
    const wait = LIVE_STALE_EVERY_MS - (clock.now() - last);
    if (wait <= 0) refresh();
    else timer = setTimeout(refresh, wait);
  };
  const connect = () => {
    if (stopped) return;
    source = open();
    source.addEventListener('open', () => {
      setStreamOpen(true);
      onNotice();
    });
    source.addEventListener('notice', onNotice);
    // The browser reconnects by itself after a drop; a refusal (signed out, not desk) ends the
    // stream for good, which `readyState` tells, and the lists simply keep polling.
    source.addEventListener('error', () => setStreamOpen(false));
  };
  connect();
  return () => {
    stopped = true;
    clearTimeout(timer);
    setStreamOpen(false);
    source?.close();
  };
}

/** Open the desk's live stream for as long as this is mounted. */
export function useDeskLive(baseUrl: string, businessId: string): void {
  const queries = useQueryClient();
  useEffect(() => {
    if (typeof EventSource === 'undefined') return;
    const url = `${baseUrl}${DESK_LIVE_ROUTE.path}?business=${encodeURIComponent(businessId)}`;
    return followDeskLive(queries, () => new EventSource(url, { withCredentials: true }));
  }, [queries, baseUrl, businessId]);
}
