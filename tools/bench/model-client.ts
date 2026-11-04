import {
  spendSince,
  withProviderSpendGuard,
  type AgentStepCall,
  type AgentStepResult,
  type ModelClient,
  type StructuredCall,
  type StructuredResult,
  type SearchCall,
  type SearchResult,
} from '@handy-os/agents';
import type { SpendGuard } from '@handy-os/evals';
import { modelCallAttributes, span } from '@handy-os/telemetry';

export function benchClient(
  inner: ModelClient,
  spend: Pick<SpendGuard, 'add'>,
  keep: (value: unknown) => void,
  accounting: { failure: string | null },
): ModelClient {
  const guarded = async <R extends { output?: unknown; error: string | null }>(
    call: { role: string; model: string; query?: string },
    run: () => Promise<R>,
    extra: (r: R) => object = () => ({}),
  ): Promise<R> => {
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
