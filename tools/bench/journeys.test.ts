import { expect, it } from 'vitest';
import { resetSpendMeterForTests } from '@handy-os/agents';
import { inspectionMarkdown, inspectionTimeline } from '../conversations/inspection';
import { JOURNEY_IDS, playScriptedJourney } from './journeys';

for (const id of JOURNEY_IDS)
  it(`retains a complete synthetic messaging journey: ${id}`, async () => {
    try {
      const result = await playScriptedJourney(id);
      expect(
        result.status,
        JSON.stringify({ reason: result.reason, errors: result.paths.map((p) => p.error) }),
      ).toBe('passed');
      expect(result.paths.length).toBeGreaterThan(0);
      for (const path of result.paths) {
        const inspection = path.inspection!;
        expect(inspection).toBeDefined();
        expect(inspection.coverage).toMatchObject({ complete: true, droppedSpans: 0 });
        expect(inspection.checkpoints.length).toBeGreaterThan(0);
        expect(inspection.spans.length).toBeGreaterThan(0);
        const ids = new Set(inspection.spans.map((s) => s.id));
        expect(ids.size).toBe(inspection.spans.length);
        for (const s of inspection.spans) {
          expect(s.traceId).toMatch(/^[a-f0-9]{32}$/);
          if (s.parentId) expect(ids.has(s.parentId), `${s.name} parent`).toBe(true);
        }
        const timeline = inspectionTimeline(inspection);
        const state = inspection.checkpoints.at(-1)!.state;
        for (const message of state.messages)
          expect(
            timeline.some(
              (r) => r.id === message.id && (r.detail as { body?: string }).body === message.body,
            ),
          ).toBe(true);
        const exported = JSON.parse(JSON.stringify(inspection));
        expect(exported.spans).toHaveLength(inspection.spans.length);
        const markdown = inspectionMarkdown(inspection);
        expect(markdown).toContain(inspection.customer);
        for (const s of inspection.spans) expect(markdown).toContain(s.id);
        if (id.startsWith('01')) {
          for (const kind of ['router', 'model', 'tool', 'guards', 'sender'])
            expect(
              inspection.spans.some((s) => s.kind === kind),
              kind,
            ).toBe(true);
          expect(state.cases.some((c) => c.file.facts.length > 0 && c.file.context)).toBe(true);
          expect(state.cases.flatMap((c) => c.decisions).some((d) => d.rationale)).toBe(true);
          if (path.name === 'main') {
            const bubbles = (text: string) =>
              text.split(/\n\s*\n/).map((part) => part.replace(/\s+/g, ' ').trim());
            const wireOrder = path.transcript
              .filter((m) => m.from === 'ben' && !m.history)
              .flatMap((m) => bubbles(m.text));
            const channelOrder = state.messages
              .filter((m) => m.direction === 'outbound' && ['sent', 'delivered'].includes(m.status))
              .flatMap((m) => bubbles(m.body));
            expect(channelOrder).toEqual(wireOrder);

            expect(
              state.messages
                .filter((m) => m.direction === 'outbound' && m.status === 'sent')
                .every((m) => m.deliveryId && m.deliveryReceipts.length),
            ).toBe(true);
            expect(state.quotes.length).toBeGreaterThan(0);
            expect(state.quotes.every((q) => q.lines.length > 0 && q.version.pricing)).toBe(true);
            expect(state.messages.some((m) => m.direction === 'outbound' && /\/q\//.test(m.body))).toBe(true);
          } else {
            // This signed branch ends at the postcode question, before any quote exists.
            expect(state.quotes).toEqual([]);
          }
          const models = inspection.spans.filter((s) => s.kind === 'model');
          expect(models.every((s) => s.metadata?.['gen_ai.request.model'])).toBe(true);
          expect(models.some((s) => typeof s.metadata?.['handy.cost_pence'] === 'number')).toBe(true);
        }
      }
    } finally {
      resetSpendMeterForTests();
    }
  }, 180_000);

// HAO-1855 playground-private, acceptance 4: customers are invented numbers in Ofcom's drama range only.
it('hands out only +447700900xxx numbers and refuses past the range', async () => {
  const { syntheticPhone } = await import('./playground');
  for (let n = 701; n <= 999; n++) expect(syntheticPhone(n)).toMatch(/^\+447700900\d{3}$/);
  expect(syntheticPhone(701)).toBe('+447700900701');
  expect(() => syntheticPhone(1000)).toThrow(/exhausted/);
});
