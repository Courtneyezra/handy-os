/** A price request must leave a draft or an actionable, customer-visible escalation. */
import { describe, expect, it, vi } from 'vitest';
import type { ScopingAssessment } from '@handy-os/contracts';
import { DRAMA_PHONE } from '@handy-os/desk/testing';
import { boundedScope, StubDoor, composerWrites, routerReading, scopingReading } from './testing';

const facts = [
  { key: 'job_type', value: 'remove TV bracket' },
  { key: 'location', value: 'NG9 2AB' },
];
const intake = {
  lines: [
    {
      title: 'Remove TV bracket',
      category: 'tv_mounting',
      qty: 1,
      detail: null,
      assumptions: [],
      notIncluded: [],
    },
  ],
  missing: [],
};
const draft = () => ({
  quoteId: 'quote-1',
  versionId: 'version-1',
  created: true,
  estimatorFailed: null,
  lines: [],
});
function models(assessment: ScopingAssessment = boundedScope) {
  return {
    router: () => routerReading({ turnKind: 'question' }),
    specialist: ({ system }: { system: string }) =>
      system.includes('lines of a quote')
        ? intake
        : scopingReading({ facts, assessment, answeredSubjects: ['job', 'postcode'] }),
    composer: () => composerWrites("I'll get a price sorted for you."),
  };
}

describe('just need a price after the facts', () => {
  it('records the Ben handoff before sending its status, and sends nothing when recording fails', async () => {
    let recorded = false;
    let fail = false;
    const door = new StubDoor({
      models: models({ ...boundedScope, decision: 'needs_ben' }),
      recordPriceReview: async () => {
        if (fail) throw new Error('review store unavailable');
        recorded = true;
      },
    });
    const send = door.gate.send.bind(door.gate);
    door.gate.send = async (message) => {
      expect(recorded).toBe(true);
      return send(message);
    };
    await door.message({ from: DRAMA_PHONE, text: 'Remove TV bracket, NG9 2AB. Just need a price.' });
    expect(door.gate.sent).toHaveLength(1);
    fail = true;
    await expect(door.message({ from: DRAMA_PHONE, text: 'Can I get a price?' })).rejects.toThrow(
      'review store unavailable',
    );
    expect(door.gate.sent).toHaveLength(1);
  });

  it('answers the other question alongside the recorded quote progress', async () => {
    const scripted = models();
    const door = new StubDoor({
      quoting: { jobIdOf: () => 'job-1', draft: { draft: async () => draft() } },
      models: {
        ...scripted,
        router: () =>
          routerReading({
            turnKind: 'question',
            asks: [
              { intent: 'quote_request', words: 'Just need a price' },
              { intent: 'general_question', words: 'What work have you got down?' },
            ],
          }),
        composer: () => composerWrites('The TV bracket removal.'),
      },
    });
    const out = await door.message({
      from: DRAMA_PHONE,
      text: 'Remove TV bracket, NG9 2AB. Just need a price. What work have you got down?',
    });
    expect(out.result.delivered).toBe(true);
    expect(out.received.join(' ')).toMatch(/TV bracket removal/);
    expect(out.received.join(' ')).toMatch(/quote.*handyman.*checked/i);
  });

  it('clears its own review hold when a later turn succeeds', async () => {
    const scripted = models();
    let scopeReads = 0;
    const door = new StubDoor({
      quoting: { jobIdOf: () => 'job-1', draft: { draft: async () => draft() } },
      models: {
        ...scripted,
        specialist: (input) => {
          if (input.system.includes('lines of a quote')) return intake;
          scopeReads++;
          return scopingReading({
            facts,
            assessment: { ...boundedScope, decision: scopeReads === 1 ? 'needs_ben' : 'ready_to_draft' },
            answeredSubjects: ['job', 'postcode'],
          });
        },
      },
    });
    const first = await door.message({
      from: DRAMA_PHONE,
      text: 'Remove TV bracket, NG9 2AB. Just need a price.',
    });
    const review = first.file.held.find((item) => item.reason.startsWith('quote_needs_review:'))!;
    const out = await door.message({ from: DRAMA_PHONE, text: 'Can I get a price now?' });
    expect(out.file.job.quoteRef).toBe('quote-1');
    expect(out.file.held.some((item) => item.id === review.id)).toBe(false);
    expect(out.file.releases.some((release) => release.itemId === review.id)).toBe(true);
  });

  it('drafts before a call offer can defer the quoting lane and gives the real next step', async () => {
    const write = vi.fn(async () => draft());
    const door = new StubDoor({
      models: models(),
      quoting: { jobIdOf: () => 'job-1', draft: { draft: write } },
      callOffer: {
        enabled: async () => null,
        times: { nowCanRing: async () => true, nextSlots: async () => ({ ok: true as const, slots: [] }) },
      },
    });
    const out = await door.message({
      from: DRAMA_PHONE,
      text: 'Remove TV bracket, NG9 2AB. Just need a price.',
    });
    expect(write).toHaveBeenCalledOnce();
    expect(out.file.job.quoteRef).toBe('quote-1');
    expect(out.result.delivered).toBe(true);
    expect(out.received.join(' ')).toMatch(/handyman.*checked/i);
  });

  it.each(['scope hold', 'draft throw', 'lookup throw', 'intake throw', 'missing drafter'])(
    'makes %s explicit to Ben and the customer instead of sending a price promise',
    async (failure) => {
      const write = vi.fn(async () => {
        if (failure === 'draft throw') throw new Error('draft unavailable');
        return draft();
      });
      const scripted = models(
        failure === 'scope hold'
          ? {
              ...boundedScope,
              decision: 'needs_ben' as const,
              reasons: ['Media needs human review'],
            }
          : boundedScope,
      );
      const read = scripted.specialist;
      const door = new StubDoor({
        models: {
          ...scripted,
          specialist: (input) => {
            if (failure === 'intake throw' && input.system.includes('lines of a quote'))
              throw new Error('intake unavailable');
            return read(input);
          },
        },
        ...(failure === 'missing drafter'
          ? {}
          : {
              quoting: {
                jobIdOf: () => {
                  if (failure === 'lookup throw') throw new Error('lookup unavailable');
                  return 'job-1';
                },
                draft: { draft: write },
              },
            }),
      });
      const out = await door.message({
        from: DRAMA_PHONE,
        text: 'Remove TV bracket, NG9 2AB. Just need a price.',
      });
      expect(out.file.job.quoteRef).toBeNull();
      expect(out.file.held.some((item) => item.reason.startsWith('quote_needs_review:'))).toBe(true);
      expect(out.result.delivered).toBe(true);
      expect(out.received.join(' ')).toMatch(/check.*Ben.*price/i);
      expect(out.received.join(' ')).not.toMatch(/get a price sorted/i);
    },
  );
});
