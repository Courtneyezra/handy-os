/**
 * A destination that stops taking spans says so: one error line when it starts refusing, again each
 * hour while it refuses, and an info line when it takes spans again. Through the real OTLP exporter
 * Langfuse's processor sends with, against a local server that answers as Langfuse did when its free
 * allowance ran out.
 */
import { createServer, type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import { gunzipSync } from 'node:zlib';
import { context, trace } from '@opentelemetry/api';
import type { ReadableSpan, SpanExporter } from '@opentelemetry/sdk-trace-base';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { exportFailureReason, watchExports } from './export-watch';
import { langfuseExporter, reportLangfuseConfigProblem } from './langfuse';
import { shutdownTelemetry, startTelemetry } from './node';
import { span } from './spans';

beforeAll(() => {
  trace.disable();
  context.disable();
});
afterEach(async () => {
  await shutdownTelemetry();
  vi.restoreAllMocks();
});

const HOUR = 60 * 60 * 1000;

/** What a spied console method was given, each call's JSON line parsed. */
const lines = (spy: { mock: { calls: unknown[][] } }) =>
  spy.mock.calls.map((call) => JSON.parse(String(call[0])) as Record<string, unknown>);

/** An exporter whose next answers the test sets. */
function scripted() {
  const answers: Array<{ code: number; error?: Error }> = [];
  const exporter: SpanExporter = {
    export: (_spans, done) => done(answers.shift() ?? { code: 0 }),
    shutdown: () => Promise.resolve(),
  };
  return { exporter, answers };
}

const batch = (size: number) => Array.from({ length: size }, () => ({}) as ReadableSpan);

/** An OTLP exporter's error for an HTTP answer, as `@opentelemetry/otlp-exporter-base` makes one. */
const httpError = (status: number, message: string) => Object.assign(new Error(message), { code: status });

describe('watching a destination', () => {
  it('writes one error line when it starts refusing, again only after an hour, and an info line when it takes spans again', () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const infos = vi.spyOn(console, 'log').mockImplementation(() => {});
    let now = Date.parse('2026-12-07T16:35:00Z');
    const { exporter, answers } = scripted();
    const watched = watchExports(exporter, {
      about: 'langfuse export',
      destination: 'Langfuse',
      now: () => now,
    });
    const results: number[] = [];
    const send = (size: number) => watched.export(batch(size), (r) => results.push(r.code));

    answers.push({ code: 1, error: httpError(403, 'Forbidden') });
    send(3);
    expect(lines(errors)).toEqual([
      {
        about: 'langfuse export',
        message: 'Langfuse refused spans: HTTP 403 Forbidden',
        error: 'Langfuse refused spans: HTTP 403 Forbidden',
        status: 403,
        failingSince: '2026-12-07T16:35:00.000Z',
        lostSpans: 3,
      },
    ]);

    now += HOUR - 1;
    answers.push({ code: 1, error: httpError(403, 'Forbidden') });
    send(2);
    expect(errors).toHaveBeenCalledTimes(1);

    now += 1;
    answers.push({ code: 1, error: httpError(403, 'Forbidden') });
    send(4);
    expect(errors).toHaveBeenCalledTimes(2);
    expect(lines(errors)[1]).toMatchObject({ failingSince: '2026-12-07T16:35:00.000Z', lostSpans: 9 });

    now += 30 * 60 * 1000;
    send(1);
    expect(lines(infos)).toEqual([
      {
        level: 'info',
        about: 'langfuse export',
        message: 'Langfuse took spans again after refusing them for 90 minutes',
        refusedMinutes: 90,
        lostSpans: 9,
      },
    ]);
    send(1);
    expect(infos).toHaveBeenCalledTimes(1);
    expect(errors).toHaveBeenCalledTimes(2);
    // Every answer reaches the processor as the destination gave it.
    expect(results).toEqual([1, 1, 1, 0, 0]);
  });

  it("says once that the process's first spans landed, and starts a new refusal from its own time", () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const infos = vi.spyOn(console, 'log').mockImplementation(() => {});
    let now = 0;
    const { exporter, answers } = scripted();
    const watched = watchExports(exporter, {
      about: 'langfuse export',
      destination: 'Langfuse',
      now: () => now,
    });
    watched.export(batch(1), () => {});
    watched.export(batch(1), () => {});
    expect(lines(infos)).toEqual([
      { level: 'info', about: 'langfuse export', message: "Langfuse took this process's first spans" },
    ]);

    now = 5 * HOUR;
    answers.push({ code: 1, error: new Error('connect ECONNREFUSED') });
    watched.export(batch(2), () => {});
    expect(lines(errors)).toEqual([
      expect.objectContaining({
        message: 'Langfuse refused spans: connect ECONNREFUSED',
        failingSince: new Date(5 * HOUR).toISOString(),
        lostSpans: 2,
      }),
    ]);
    expect(lines(errors)[0]).not.toHaveProperty('status');
  });

  it('names a failure by its HTTP status and short message, cut short, and never by anything else it carries', () => {
    expect(exportFailureReason(Object.assign(httpError(401, 'Unauthorized'), { data: 'a body' }))).toEqual({
      status: 401,
      reason: 'HTTP 401 Unauthorized',
    });
    expect(exportFailureReason(undefined)).toEqual({ status: null, reason: 'no reason given' });
    expect(exportFailureReason(new Error('x'.repeat(500))).reason).toHaveLength(200);
  });
});

describe('a Langfuse setting left out', () => {
  it('is one error line naming the variables, never their values; a full set or none writes nothing', () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(reportLangfuseConfigProblem({ LANGFUSE_PUBLIC_KEY: 'pk-lf-secretish' })).toBe(true);
    expect(
      reportLangfuseConfigProblem({
        LANGFUSE_PUBLIC_KEY: 'pk-lf-test',
        LANGFUSE_SECRET_KEY: 'sk-lf-test',
        LANGFUSE_BASE_URL: 'http://langfuse.example.invalid',
      }),
    ).toBe(true);
    expect(reportLangfuseConfigProblem({})).toBe(false);
    expect(
      reportLangfuseConfigProblem({
        LANGFUSE_PUBLIC_KEY: 'pk-lf-test',
        LANGFUSE_SECRET_KEY: 'sk-lf-test',
        LANGFUSE_BASE_URL: 'https://langfuse.example.invalid',
      }),
    ).toBe(false);
    expect(lines(errors)).toEqual([
      {
        about: 'langfuse export',
        message: 'Langfuse export is off: LANGFUSE_SECRET_KEY and LANGFUSE_BASE_URL not set',
        error: 'Langfuse export is off: LANGFUSE_SECRET_KEY and LANGFUSE_BASE_URL not set',
      },
      {
        about: 'langfuse export',
        message: 'Langfuse export is off: LANGFUSE_BASE_URL must start with https://',
        error: 'Langfuse export is off: LANGFUSE_BASE_URL must start with https://',
      },
    ]);
    expect(JSON.stringify(lines(errors))).not.toContain('secretish');
  });
});

describe("Langfuse's exporter", () => {
  it('sends our spans where Langfuse takes them, and says when Langfuse refuses them and when it takes them again', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const infos = vi.spyOn(console, 'log').mockImplementation(() => {});
    const received: Array<{ path: string | undefined; headers: IncomingHttpHeaders; spans: string[] }> = [];
    const statuses = [403, 200];
    const server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        const raw = Buffer.concat(chunks);
        const body = req.headers['content-encoding'] === 'gzip' ? gunzipSync(raw) : raw;
        const spans = ['turn: refused', 'turn: taken'].filter((name) => body.includes(name));
        received.push({ path: req.url, headers: req.headers, spans });
        res.statusCode = statuses.shift() ?? 200;
        res.statusMessage = res.statusCode === 403 ? 'Forbidden' : 'OK';
        res.end();
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const local = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const config = { publicKey: 'pk-lf-test', secretKey: 'sk-lf-test', baseUrl: local };
      const started = startTelemetry({
        serviceName: 'handy-worker',
        env: {
          LANGFUSE_PUBLIC_KEY: 'pk-lf-test',
          LANGFUSE_SECRET_KEY: 'sk-lf-test',
          LANGFUSE_BASE_URL: 'https://langfuse.example.invalid',
        },
        exporters: { langfuse: langfuseExporter(config) },
        instrument: false,
      });
      expect(started?.langfuse).toBe(true);

      await span('turn', 'turn: refused', () => {});
      // One export answered before the next is sent, so the server's answers arrive in order.
      await vi.waitFor(() => expect(errors).toHaveBeenCalledTimes(1));
      await span('turn', 'turn: taken', () => {});
      await started!.shutdown();

      expect(received.map((r) => [r.path, r.spans])).toEqual([
        ['/api/public/otel/v1/traces', ['turn: refused']],
        ['/api/public/otel/v1/traces', ['turn: taken']],
      ]);
      expect(received[0]!.headers).toMatchObject({
        authorization: `Basic ${Buffer.from('pk-lf-test:sk-lf-test').toString('base64')}`,
        'x-langfuse-ingestion-version': '4',
        'content-encoding': 'gzip',
      });
      expect(lines(errors)).toEqual([
        expect.objectContaining({
          about: 'langfuse export',
          message: 'Langfuse refused spans: HTTP 403 Forbidden',
          status: 403,
          lostSpans: 1,
        }),
      ]);
      expect(lines(infos)).toEqual([
        expect.objectContaining({
          about: 'langfuse export',
          message: 'Langfuse took spans again after refusing them for 0 minutes',
          lostSpans: 1,
        }),
      ]);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
