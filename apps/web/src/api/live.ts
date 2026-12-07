import type { InvalidateQueryFilters, Query, QueryClient } from '@tanstack/react-query';
import { DESK_LIVE_ROUTE } from '@handy-os/contracts';
import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { LIVE_REFRESH_MS, setStreamOpen } from './hooks';

const CLOSED = 2;

/** The most often a burst of notices marks what is cached stale. */
export const LIVE_STALE_EVERY_MS = 1_000;

export interface LiveSource {
  addEventListener(type: string, listener: () => void): void;
  /** 2 once the browser has given up on the stream, as after a refused reconnect. */
  readonly readyState: number;
  close(): void;
}

/**
 * Follow the desk's live stream: every notice marks the cached reads stale (and active ones read
 * again), at most once a second. A read already out is never dropped for a new one: it lands, and is
 * then read once more, since the change the notice tells of may have come after the server read it.
 * While the stream is open the lists poll slowly; when it drops they poll as before, and everything
 * is read again each time the stream opens, since notices sent while it was down were not heard.
 * Returns what stops it.
 */
export function followDeskLive(
  queries: QueryClient,
  open: () => LiveSource,
  clock: { now(): number } = Date,
): () => void {
  let source: LiveSource | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let last = -Infinity;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let streamUp = false;
  let stopped = false;

  // Ben's quote preview posts what he typed and is read only when he asks, so a notice leaves it be.
  const follows = (query: Query) => query.queryKey[0] !== 'deskManualQuotePreview';
  // A read that is out is left to land, not dropped for a new one (React Query's default): when notices
  // come faster than the server answers, dropping means no read ever lands, while the dropped requests
  // still load the server. A hidden tab reads nothing; what is stale is read when it is shown.
  const markStale = (filters: InvalidateQueryFilters) =>
    queries.invalidateQueries(
      { ...filters, refetchType: document.hidden ? 'none' : 'active' },
      { cancelRefetch: false },
    );
  // The reads that were out when a notice came, by query hash: each is read again once it has landed.
  const owed = new Set<string>();
  const stopFollowing = queries.getQueryCache().subscribe((event) => {
    const hash = event.query.queryHash;
    if (event.type === 'removed') owed.delete(hash);
    else if (event.type === 'updated' && event.query.state.fetchStatus === 'idle' && owed.delete(hash))
      void markStale({ queryKey: event.query.queryKey, exact: true });
  });

  const refresh = () => {
    last = clock.now();
    timer = undefined;
    for (const query of queries.getQueryCache().findAll({ predicate: follows })) {
      if (query.state.fetchStatus !== 'idle') owed.add(query.queryHash);
    }
    void markStale({ predicate: follows });
  };
  const onNotice = () => {
    if (timer) return;
    const wait = LIVE_STALE_EVERY_MS - (clock.now() - last);
    if (wait <= 0) refresh();
    else timer = setTimeout(refresh, wait);
  };
  const connect = () => {
    if (stopped) return;
    source?.close();
    source = open();
    source.addEventListener('open', () => {
      streamUp = true;
      setStreamOpen(true);
      onNotice();
    });
    source.addEventListener('notice', onNotice);
    // The browser reconnects by itself after a drop, but gives up for good on a refused reconnect (a
    // lapsed session, the proxy answering 502 mid-restart): then it is opened again after a pause,
    // and the lists poll meanwhile.
    const opened = source;
    source.addEventListener('error', () => {
      // Lists already waiting out the 2-minute interval are read now, which starts their 30-second one.
      if (streamUp) onNotice();
      streamUp = false;
      setStreamOpen(false);
      if (opened.readyState === CLOSED && !stopped) retry = setTimeout(connect, LIVE_REFRESH_MS);
    });
  };
  connect();
  return () => {
    stopped = true;
    stopFollowing();
    clearTimeout(timer);
    clearTimeout(retry);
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
