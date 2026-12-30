import {
  spendSince,
  computeCallCostPence,
  transcriptionCostPence,
  type ProviderRequest,
  type DescribeCall,
  type DescribeResult,
  withProviderSpendGuard,
  type AgentStepCall,
  type AgentStepResult,
  type ModelClient,
  type StructuredCall,
  type StructuredResult,
  type SearchCall,
  type SearchResult,
} from '@handy-os/agents';
import type { VoiceNoteTranscriber } from '@handy-os/comms';
import type { SpendGuard } from '@handy-os/evals';
import { modelCallAttributes, span } from '@handy-os/telemetry';

/** Runs one provider call at a time, each after the last has been booked against the ledger. */
export function oneAtATime(): <T>(run: () => Promise<T>) => Promise<T> {
  let tail: Promise<unknown> = Promise.resolve();
  return (run) => {
    const result = tail.then(run, run);
    tail = result.catch(() => undefined);
    return result;
  };
}
type Gate = ReturnType<typeof oneAtATime>;
/** What the playground adds to the guard: a hold on a request's worst-case cost from just before it is sent until its cost is booked. */
type Spend = Pick<SpendGuard, 'add'> & {
  reserve?: (worstCasePence: number | null) => { refused: string | null; release: () => void };
};

/**
 * The most one provider request can cost, read off the request itself: every byte of its body as a
 * priced input token (each token is at least a byte), its own output limit and every search it
 * allows. Null when the request is missing, states no output limit or names a model with no price.
 */
export function requestWorstCasePence(request: ProviderRequest | undefined): number | null {
  if (!request || request.maxOutputTokens === null) return null;
  return computeCallCostPence(
    {
      inputTokens: 0,
      outputTokens: request.maxOutputTokens,
      cacheReadTokens: 0,
      cacheWriteTokens: Buffer.byteLength(request.body),
    },
    request.model,
    request.searches,
    '1h',
  );
}
const open: Gate = (run) => run();

export interface BenchAccounting {
  failure: string | null;
  stopping?: boolean;
}

export function benchClient(
  inner: ModelClient,
  spend: Spend,
  keep: (value: unknown) => void,
  accounting: BenchAccounting,
  gate: Gate = open,
): ModelClient {
  const admitted = async <R extends { output?: unknown; error: string | null }>(
    call: { role: string; model: string; query?: string },
    run: () => Promise<R>,
    extra: (r: R) => object = () => ({}),
  ): Promise<R> => {
    if (accounting.stopping) throw new Error('Bench stopping');
    const stopped = accounting.failure ?? spend.add(0).stop;
    if (stopped) throw new Error(accounting.failure ? stopped : `Bench spend cap reached: ${stopped}`);
    const cursor = spendSince()?.cursor ?? 0;
    let pending = false;
    let hold = null as { release: () => void } | null;
    let result: R | null = null;
    let thrown: string | null = null;
    try {
      result = await withProviderSpendGuard(
        {
          before: (request) => {
            if (accounting.stopping) throw new Error('Bench stopping');
            if (pending) accounting.failure ??= 'Unaccounted provider request';
            if (accounting.failure || spend.add(0).stop)
              throw new Error(accounting.failure ?? 'Bench spend cap reached');
            hold = reserveFor(spend, request);
            pending = true;
          },
          after: (measured) => {
            pending = false;
            spend.add(measured.costPence ?? 0);
            hold?.release();
            if (measured.costPence === null) accounting.failure = 'Unpriced model call';
            keep({ role: call.role, model: measured.model, measured });
          },
        },
        run,
      );
      keep({
        role: call.role,
        model: call.model,
        output: result.output,
        error: result.error,
        ...(call.query === undefined ? {} : { input: call }),
        ...extra(result),
      });
    } catch (error) {
      thrown = String(error);
      keep({
        role: call.role,
        model: call.model,
        output: null,
        error: thrown,
        ...(call.query === undefined ? {} : { input: call }),
      });
      throw error;
    } finally {
      hold?.release();
      // A request the provider refused as invalid (HTTP 400 invalid_request_error) generated nothing
      // and is not billed: it is not an unaccounted call, so it does not stop the bench.
      const rejected = /^400 .*invalid_request_error/.test(result?.error ?? thrown ?? '');
      const measured = spendSince(cursor);
      if (!measured) accounting.failure = 'Missing spend meter';
      else if (!rejected && (pending || measured.total.unpricedCalls))
        accounting.failure = 'Unpriced model call';
    }
    return result;
  };
  // The cap is read before each call and the call's cost booked after it, so calls run through the gate one at a time.
  const guarded = <R extends { output?: unknown; error: string | null }>(
    call: { role: string; model: string; query?: string },
    run: () => Promise<R>,
    extra?: (r: R) => object,
  ): Promise<R> => gate(() => admitted(call, run, extra));
  return {
    structured: <T>(call: StructuredCall<T>): Promise<StructuredResult<T>> =>
      guarded(call, () => inner.structured(call)),
    ...(inner.search
      ? {
          search: (call: SearchCall): Promise<SearchResult> =>
            span(
              'model',
              `web search ${call.model}`,
              async (s) => {
                const result = await guarded(
                  call,
                  () => inner.search!(call),
                  (r) => ({
                    output: { answer: r.answer, sources: r.sources, searches: r.searches },
                    record: r.record,
                  }),
                );
                s.set({
                  output: { answer: result.answer, sources: result.sources },
                  error: result.error,
                  metadata: {
                    ...modelCallAttributes({
                      ...result.record,
                      operation: 'chat',
                      provider: result.record.route === 'gateway' ? 'openrouter' : 'anthropic',
                      requestModel: call.model,
                      responseModel: result.record.reportedModel ?? null,
                      role: call.role,
                    }),
                    'handy.web_search_requests': result.searches,
                  },
                });
                return result;
              },
              {
                input: { query: call.query, maxSearches: call.maxSearches },
                metadata: {
                  ...call.context,
                  ...modelCallAttributes({
                    operation: 'chat',
                    provider: 'unknown',
                    requestModel: call.model,
                    role: call.role,
                  }),
                },
              },
            ),
        }
      : {}),
    ...(inner.step
      ? {
          step: <T>(call: AgentStepCall<T>): Promise<AgentStepResult<T>> =>
            guarded(
              call,
              () => inner.step!(call),
              (r) => ({ toolUses: r.toolUses, text: r.text, refused: r.refused }),
            ),
        }
      : {}),
  };
}

/** Holds the request's worst case against the caps; refuses it (the provider is never called) when it does not fit. */
function reserveFor(spend: Spend, request: ProviderRequest | undefined): { release: () => void } | null {
  if (!spend.reserve) return null;
  const hold = spend.reserve(requestWorstCasePence(request));
  if (hold.refused) throw new Error(`Bench spend refused: ${hold.refused}`);
  return hold;
}

export function guardedDescribe(
  describe: (call: DescribeCall) => Promise<DescribeResult>,
  spend: Spend,
  keep: (value: unknown) => void,
  accounting: BenchAccounting,
  gate: Gate = open,
) {
  return (call: DescribeCall): Promise<DescribeResult> =>
    gate(async () => {
      if (accounting.stopping) return { ok: false, reason: 'Bench stopping' };
      if (accounting.failure || spend.add(0).stop)
        return { ok: false, reason: accounting.failure ?? 'bench spend cap reached' };
      let hold = null as { release: () => void } | null;
      try {
        const result = await withProviderSpendGuard(
          {
            before: (request) => {
              if (accounting.stopping) throw new Error('Bench stopping');
              if (accounting.failure || spend.add(0).stop)
                throw new Error(accounting.failure ?? 'Bench spend cap reached');
              hold = reserveFor(spend, request);
            },
            after: (measured) => {
              spend.add(measured.costPence ?? 0);
              hold?.release();
              if (measured.costPence === null) accounting.failure = 'Unpriced model call';
              keep({ role: 'media', model: measured.model, measured });
            },
          },
          () => describe(call),
        );
        keep({
          role: 'media',
          model: result.ok ? result.model : 'media',
          output: result.ok ? { confidence: result.confidence } : null,
          error: result.ok ? null : result.reason,
        });
        return result;
      } finally {
        hold?.release();
      }
    });
}

export function guardedTranscribe(
  transcribe: VoiceNoteTranscriber,
  spend: Pick<SpendGuard, 'add'>,
  keep: (value: unknown) => void,
  accounting: BenchAccounting,
  gate: Gate = open,
): VoiceNoteTranscriber {
  return (audio) =>
    gate(async () => {
      if (accounting.stopping) return { ok: false, reason: 'Bench stopping' };
      if (accounting.failure || spend.add(0).stop) return { ok: false, reason: 'bench spend cap reached' };
      const result = await transcribe(audio);
      if (result.ok) {
        const pence = transcriptionCostPence(result.seconds);
        spend.add(pence);
        keep({ role: 'voice-note', model: result.model, seconds: result.seconds, pence });
      } else keep({ role: 'voice-note', error: result.reason });
      return result;
    });
}
