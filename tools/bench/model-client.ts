import {
  spendSince,
  MODEL_PRICES_USD_PER_MTOK,
  computeCallCostPence,
  USD_TO_GBP,
  transcriptionCostPence,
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
/** What the playground adds to the guard: a hold on a call's worst-case cost for the length of the call. */
type Spend = Pick<SpendGuard, 'add'> & {
  reserve?: (worstCasePence: number | null) => { refused: string | null; release: () => void };
};

/**
 * The most a call can cost: every character of the request as a priced input token (each is at least
 * that), the output at its token limit and every allowed search. A model with no price gives null; no
 * model (a photo read) is priced at the dearest model in the table.
 */
export function worstCasePence(o: {
  model: string | null;
  inputTokens: number;
  outputTokens: number;
  searches?: number;
}): number | null {
  const usage = (cacheWriteTokens: number) => ({
    inputTokens: 0,
    outputTokens: o.outputTokens,
    cacheReadTokens: 0,
    cacheWriteTokens,
  });
  if (o.model) return computeCallCostPence(usage(o.inputTokens), o.model, o.searches ?? 0, '1h');
  return Math.max(
    ...MODEL_PRICES_USD_PER_MTOK.map(
      (price) =>
        ((o.inputTokens * price.cacheWrite1h + o.outputTokens * price.output) / 1_000_000) * USD_TO_GBP * 100,
    ),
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
    if (accounting.failure || spend.add(0).stop)
      throw new Error(accounting.failure ?? 'Bench spend cap reached');
    const cursor = spendSince()?.cursor ?? 0;
    let pending = false;
    let result: R | null = null;
    let thrown: string | null = null;
    try {
      result = await withProviderSpendGuard(
        {
          before: () => {
            if (accounting.stopping) throw new Error('Bench stopping');
            if (pending) accounting.failure ??= 'Unaccounted provider request';
            if (accounting.failure || spend.add(0).stop)
              throw new Error(accounting.failure ?? 'Bench spend cap reached');
            pending = true;
          },
          after: (measured) => {
            pending = false;
            spend.add(measured.costPence ?? 0);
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
    call: { role: string; model: string; query?: string; maxTokens?: number; maxSearches?: number },
    run: () => Promise<R>,
    extra?: (r: R) => object,
  ): Promise<R> =>
    gate(async () => {
      const hold = spend.reserve?.(
        worstCasePence({
          model: call.model,
          inputTokens: JSON.stringify(call).length,
          outputTokens: call.maxTokens ?? 4000,
          searches: call.maxSearches ?? 0,
        }),
      );
      if (hold?.refused) throw new Error(`Bench spend refused: ${hold.refused}`);
      try {
        return await admitted(call, run, extra);
      } finally {
        hold?.release();
      }
    });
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

async function holding(
  spend: Spend,
  worst: number | null,
  run: () => Promise<DescribeResult>,
): Promise<DescribeResult> {
  const hold = spend.reserve?.(worst);
  if (hold?.refused) return { ok: false, reason: `bench spend refused: ${hold.refused}` };
  try {
    return await run();
  } finally {
    hold?.release();
  }
}

export function guardedDescribe(
  describe: (call: DescribeCall) => Promise<DescribeResult>,
  spend: Spend,
  keep: (value: unknown) => void,
  accounting: BenchAccounting,
  gate: Gate = open,
) {
  return (call: DescribeCall): Promise<DescribeResult> =>
    // The model is chosen below this seam, so the read is held at the dearest price in the table.
    gate(() =>
      holding(
        spend,
        worstCasePence({
          model: null,
          inputTokens: call.object?.bytes.length ?? 250_000,
          outputTokens: 4000,
        }),
        async () => {
          if (accounting.stopping) return { ok: false, reason: 'Bench stopping' };
          if (accounting.failure || spend.add(0).stop)
            return { ok: false, reason: accounting.failure ?? 'bench spend cap reached' };
          const result = await withProviderSpendGuard(
            {
              before: () => {
                if (accounting.stopping) throw new Error('Bench stopping');
                if (accounting.failure || spend.add(0).stop)
                  throw new Error(accounting.failure ?? 'Bench spend cap reached');
              },
              after: (measured) => {
                spend.add(measured.costPence ?? 0);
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
        },
      ),
    );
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
