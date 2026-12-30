/**
 * A span exporter that says when its destination stops taking spans, and when it takes them again.
 *
 * The OpenTelemetry processors swallow a failed export: they report it only to the diagnostic
 * logger, which production leaves off. When Langfuse's free allowance ran out in December 2026 it
 * answered every export with 403 for twelve days, and nothing in production's logs said so. Wrapped
 * in this, the first failed export writes one JSON error line, as `reportFailure` in
 * `@handy-os/contracts` writes one, which the production error sweep (docs/error-sweep.md) reads
 * and files as a fix task. While exports keep failing the line is written again once an hour, so
 * every sweep window holds one; the first export that lands after a failure writes an info line
 * saying how long the destination refused and how many spans were lost.
 *
 * A line carries the HTTP status and the exporter's short message, never a response body: a
 * destination's body can name the account it belongs to.
 */
import type { ReadableSpan, SpanExporter } from '@opentelemetry/sdk-trace-base';

/** `ExportResultCode.SUCCESS` from `@opentelemetry/core`, which this package does not depend on. */
const SUCCESS = 0;

const HOUR_MS = 60 * 60 * 1000;
const MESSAGE_MAX = 200;

export interface ExportWatchOptions {
  /** The line's `about`, which the error sweep groups by, such as `langfuse export`. */
  about: string;
  /** The destination as a person names it, such as `Langfuse`. */
  destination: string;
  /** While exports keep failing, the error line is written again at most this often. One hour by default. */
  repeatMs?: number;
  now?: () => number;
}

/** Why an export failed, in a few words: the HTTP status and message an OTLP exporter gives, or the error's message. */
export function exportFailureReason(error: unknown): { status: number | null; reason: string } {
  const { code, message } = (error ?? {}) as { code?: unknown; message?: unknown };
  const status = typeof code === 'number' && code >= 100 && code < 600 ? code : null;
  const said = typeof message === 'string' && message.trim() ? message.trim() : 'no reason given';
  const reason = (status === null ? said : `HTTP ${status} ${said}`).slice(0, MESSAGE_MAX);
  return { status, reason };
}

/** `exporter`, with a line written when its destination starts and stops refusing spans. */
export function watchExports(exporter: SpanExporter, options: ExportWatchOptions): SpanExporter {
  const now = options.now ?? Date.now;
  const repeatMs = options.repeatMs ?? HOUR_MS;
  let failingSince: number | null = null;
  let lastLineAt = 0;
  let lostSpans = 0;
  let landed = false;

  const failed = (spans: number, error: unknown) => {
    const at = now();
    lostSpans += spans;
    if (failingSince !== null && at - lastLineAt < repeatMs) return;
    failingSince ??= at;
    lastLineAt = at;
    const { status, reason } = exportFailureReason(error);
    const message = `${options.destination} refused spans: ${reason}`;
    console.error(
      JSON.stringify({
        about: options.about,
        message,
        error: message,
        ...(status === null ? {} : { status }),
        failingSince: new Date(failingSince).toISOString(),
        lostSpans,
      }),
    );
  };

  const succeeded = () => {
    if (failingSince !== null) {
      const minutes = Math.round((now() - failingSince) / 60_000);
      console.log(
        JSON.stringify({
          level: 'info',
          about: options.about,
          message: `${options.destination} took spans again after refusing them for ${minutes} minutes`,
          refusedMinutes: minutes,
          lostSpans,
        }),
      );
      failingSince = null;
      lostSpans = 0;
    } else if (!landed) {
      // One line per process start: the release's first proof that spans reach the destination.
      console.log(
        JSON.stringify({
          level: 'info',
          about: options.about,
          message: `${options.destination} took this process's first spans`,
        }),
      );
    }
    landed = true;
  };

  return {
    export: (spans: ReadableSpan[], done) =>
      exporter.export(spans, (result) => {
        // A line that cannot be written must never be what loses the export's answer.
        try {
          if (result.code === SUCCESS) succeeded();
          else failed(spans.length, result.error);
        } catch {
          /* not written */
        }
        done(result);
      }),
    shutdown: () => exporter.shutdown(),
    ...(exporter.forceFlush ? { forceFlush: () => exporter.forceFlush!() } : {}),
  };
}
