/**
 * The desk's live stream. One process-wide source of notices (in production the one LISTEN
 * connection) is fanned out to every open stream of the business it names.
 */
import type { LiveNotice } from '@handy-os/db';

export interface LiveNotices {
  /** `onEnd` is called when the source ends the stream itself: at shutdown, or after a notice may have been missed. */
  subscribe(listener: (notice: LiveNotice) => void, onEnd: () => void): () => void;
}

/** A source the process publishes into; production feeds it from the database's listener. */
export function createNoticeHub(): LiveNotices & { publish(notice: LiveNotice): void; endAll(): void } {
  const streams = new Set<{ listener: (notice: LiveNotice) => void; onEnd: () => void }>();
  return {
    subscribe(listener, onEnd) {
      const stream = { listener, onEnd };
      streams.add(stream);
      return () => streams.delete(stream);
    },
    publish(notice) {
      for (const { listener } of streams) listener(notice);
    },
    endAll() {
      for (const { onEnd } of [...streams]) onEnd();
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
      const unsubscribe = source.subscribe(
        (notice) => {
          if (notice.businessId !== businessId) return;
          send(`event: notice\ndata: ${JSON.stringify({ type: notice.type })}\n\n`);
        },
        () => {
          stop();
          try {
            controller.close();
          } catch {
            // already closed by the browser leaving
          }
        },
      );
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
