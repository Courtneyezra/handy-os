/**
 * The desk's live stream. One process-wide source of notices (in production the one LISTEN
 * connection) is fanned out to every open stream of the business it names.
 */
import type { LiveNotice } from '@handy-os/db';

export interface LiveNotices {
  subscribe(listener: (notice: LiveNotice) => void): () => void;
}

/** A source the process publishes into; production feeds it from the database's listener. */
export function createNoticeHub(): LiveNotices & { publish(notice: LiveNotice): void } {
  const listeners = new Set<(notice: LiveNotice) => void>();
  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    publish(notice) {
      for (const listener of listeners) listener(notice);
    },
  };
}

/** The stream for one business: its notices, then comment lines to keep it open, until it is cancelled. */
export function liveStream(source: LiveNotices, businessId: string, heartbeatMs: number): Response {
  const encoder = new TextEncoder();
  let stop = () => undefined as void;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const send = (text: string) => {
        try {
          controller.enqueue(encoder.encode(text));
        } catch {
          stop();
        }
      };
      const unsubscribe = source.subscribe((notice) => {
        if (notice.businessId !== businessId) return;
        send(`event: notice\ndata: ${JSON.stringify({ type: notice.type })}\n\n`);
      });
      const beat = setInterval(() => send(': heartbeat\n\n'), heartbeatMs);
      stop = () => {
        clearInterval(beat);
        unsubscribe();
      };
      send('retry: 5000\n: connected\n\n');
    },
    cancel() {
      stop();
    },
  });
  return new Response(body, {
    headers: {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-store',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    },
  });
}
