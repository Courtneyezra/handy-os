/**
 * The span API over the collector: spans are kept only under a collector, nest under the span that
 * was open when they began, never change what the traced step returns or throws, and keep their
 * words only where a collector asked for them.
 */
import { describe, expect, it } from 'vitest';
import { TRACE_SPANS_MAX, TraceCollector, withTrace } from './collector';
import {
  note,
  span,
  SPAN_TEXT_MAX,
  traceAttributes,
  traceLabel,
  tracing,
  withTraceAttributes,
  wordsAllowed,
} from './spans';

describe('the span API', () => {
  it('with no provider installed a span is its function and nothing is kept', async () => {
    expect(tracing()).toBe(false);
    let handleUsed = false;
    const out = await span('router', 'router', (s) => {
      s.set({ output: 'x', error: 'ignored' });
      handleUsed = true;
      return 41 + 1;
    });
    expect(out).toBe(42);
    expect(handleUsed).toBe(true);
    note('hold', 'held: nothing', { flag: 'never kept' });
    expect(tracing()).toBe(false);
  });

  it('a collector takes every span begun inside it, children under their parents, in the order they began', async () => {
    const trace = new TraceCollector();
    const out = await withTrace(trace, () =>
      span(
        'turn',
        'turn',
        async (turn) => {
          expect(tracing()).toBe(true);
          expect(wordsAllowed()).toBe(true);
          await span('router', 'router', async (s) => {
            expect(traceLabel()).toBe('router');
            s.set({ output: { intent: 'quote_request' } });
          });
          await span('specialist', 'scoping', async () => {
            expect(traceLabel()).toBe('scoping');
            await span('tool', 'describe_media', async (s) => {
              expect(traceLabel()).toBe('scoping');
              s.set({ error: 'refused: no photo' });
            });
            note('hold', 'held: no_source', { flag: 'no_source: a question nothing answers' });
          });
          turn.set({ output: { decision: 'none' }, flag: 'nothing was sent' });
          return 'done';
        },
        { input: { body: 'hello' }, metadata: { caseId: 'case_1', 'gen_ai.usage.input_tokens': 12 } },
      ),
    );
    expect(out).toBe('done');
    const spans = trace.since();
    expect(spans.map((s) => `${s.kind}:${s.name}`)).toEqual([
      'turn:turn',
      'router:router',
      'specialist:scoping',
      'tool:describe_media',
      'hold:held: no_source',
    ]);
    const [turn, router, specialist, tool, hold] = spans;
    if (!turn || !router || !specialist || !tool || !hold) throw new Error('five spans were expected');
    expect(turn.traceId).toMatch(/^[a-f0-9]{32}$/);
    expect(spans.every((s) => s.traceId === turn.traceId)).toBe(true);
    expect(turn.parentId).toBeNull();
    expect(router.parentId).toBe(turn.id);
    expect(specialist.parentId).toBe(turn.id);
    expect(tool.parentId).toBe(specialist.id);
    expect(hold.parentId).toBe(specialist.id);
    expect(turn).toMatchObject({
      input: { body: 'hello' },
      output: { decision: 'none' },
      flag: 'nothing was sent',
      error: null,
      metadata: { caseId: 'case_1', 'gen_ai.usage.input_tokens': 12 },
    });
    expect(tool.error).toBe('refused: no photo');
    expect(hold.flag).toMatch(/^no_source/);
    expect(trace.cursor).toBe(5);
    expect(trace.since(3).map((s) => s.name)).toEqual(['describe_media', 'held: no_source']);
    trace.clear();
    expect(trace.since()).toEqual([]);
    // The cursor never goes back, so a reader's next `since` is still right after a clear.
    expect(trace.cursor).toBe(5);
  });

  it('a throw is recorded on the span and thrown on unchanged', async () => {
    const trace = new TraceCollector();
    const boom = new Error('the provider refused');
    await expect(
      withTrace(trace, () =>
        span('model', 'router model', async () => {
          throw boom;
        }),
      ),
    ).rejects.toBe(boom);
    expect(trace.since()[0]!.error).toBe('threw: the provider refused');
  });

  it('a collector already in context is joined, never replaced, and a span outside any collector is filed nowhere', async () => {
    const outer = new TraceCollector();
    const inner = new TraceCollector();
    await withTrace(outer, () =>
      span('door', 'POST /message', () => withTrace(inner, () => span('turn', 'turn', () => undefined))),
    );
    expect(outer.since().map((s) => s.kind)).toEqual(['door', 'turn']);
    expect(inner.since()).toEqual([]);
    await withTrace(undefined, () => span('clock', 'clock pass', () => undefined));
    expect(outer.since()).toHaveLength(2);
    expect(inner.since()).toEqual([]);
  });

  it('the turn attributes reach every span inside, and are read back as the business and the event', async () => {
    const trace = new TraceCollector();
    await withTrace(trace, () =>
      withTraceAttributes({ businessId: 'b-1', eventId: 'e-1' }, async () => {
        expect(traceAttributes()).toEqual({ businessId: 'b-1', eventId: 'e-1' });
        await span('turn', 'turn', () => span('model', 'chat', () => undefined));
      }),
    );
    expect(trace.since().map((s) => s.name)).toEqual(['turn', 'chat']);
  });

  it('collected words are complete and a value that cannot be copied is named, never thrown', async () => {
    const trace = new TraceCollector();
    const loop: Record<string, unknown> = {};
    loop.self = loop;
    await withTrace(trace, () =>
      span('model', 'composer', (s) => {
        s.set({ input: { system: 'x'.repeat(SPAN_TEXT_MAX + 50) }, output: loop });
      }),
    );
    const s = trace.since()[0]!;
    expect((s.input as { system: string }).system).toHaveLength(SPAN_TEXT_MAX + 50);
    expect(s.output).toBe('[a value that could not be copied]');
  });

  it('a collector keeps at most its cap, dropping the oldest spans first', async () => {
    const trace = new TraceCollector();
    await withTrace(trace, async () => {
      for (let i = 0; i < TRACE_SPANS_MAX + 3; i++) await span('tool', `step ${i}`, () => undefined);
    });
    const kept = trace.since();
    expect(kept).toHaveLength(TRACE_SPANS_MAX);
    expect(kept[0]!.name).toBe('step 3');
    expect(kept[kept.length - 1]!.name).toBe(`step ${TRACE_SPANS_MAX + 2}`);
    expect(trace.cursor).toBe(TRACE_SPANS_MAX + 3);
    expect(trace.coverage).toEqual({ complete: false, droppedSpans: 3 });
  });
});
