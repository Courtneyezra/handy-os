import { expect, it } from 'vitest';
import { conversationSpans, emptyInspection, syntheticPhone, type InspectionState } from './inspection';
import { TraceCollector, span, withTrace } from '@handy-os/telemetry';

it('limits the full inspector to synthetic identities', () => {
  expect(syntheticPhone('+447700900777')).toBe(true);
  expect(syntheticPhone('+441632960100')).toBe(false);
  expect(() => emptyInspection('unknown')).toThrow('synthetic');
});

it('a conversation collector retains more than the bounded default without loss', async () => {
  const trace = new TraceCollector(Infinity);
  await withTrace(trace, async () => {
    for (let i = 0; i < 5_002; i++) await span('tool', `step ${i}`, () => undefined);
  });
  expect(trace.since()).toHaveLength(5_002);
  expect(trace.since()[0]!.name).toBe('step 0');
  expect(trace.coverage).toEqual({ complete: true, droppedSpans: 0 });
});

it('keeps the whole selected customer tree without including another synthetic customer', async () => {
  const trace = new TraceCollector(Infinity);
  for (const customer of ['+447700900701', '+447700900702']) {
    await withTrace(trace, () =>
      span('door', customer, () => span('tool', `tool for ${customer}`, () => undefined), {
        metadata: { syntheticCustomer: customer },
      }),
    );
  }
  const state: InspectionState = { cases: [], messages: [], quotes: [], eventIds: [] };
  const selected = conversationSpans(trace.since(), state, '+447700900701');
  expect(selected.map((s) => s.name)).toEqual(['+447700900701', 'tool for +447700900701']);
  expect(selected[1]!.parentId).toBe(selected[0]!.id);
  expect(selected.every((s) => s.traceId === selected[0]!.traceId)).toBe(true);
});
