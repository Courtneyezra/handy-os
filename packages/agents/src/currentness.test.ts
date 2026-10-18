import { expect, it } from 'vitest';
import { appendTurn, recordFact, scopeFactIds, type CaseFile } from '@handy-os/desk';
import { Desk } from './desk';
import { openedOn } from './test-support';
import {
  RecordingGate,
  FakeModelClient,
  routerReading,
  scopingReading,
  composerWrites,
  boundedScope,
} from './testing';
const at = new Date('2026-10-15T10:00:00Z');
function quoted(text: string) {
  const file = openedOn(text, at.toISOString());
  const source = { kind: 'thread' as const, turnId: file.turns[0]!.id };
  for (const [key, value] of [
    ['job_type', 'Fit blinds'],
    ['location', 'NG1 1AA'],
  ])
    recordFact(file, { key: key!, value: value!, source, by: 'scoping' });
  recordFact(file, {
    key: 'scoping_assessment',
    value: JSON.stringify({
      assessment: boundedScope,
      scopeFactIds: scopeFactIds(file),
      evaluatedTurnId: file.turns[0]!.id,
    }),
    source,
    by: 'scoping',
  });
  file.stage = 'quoted';
  file.intent = 'after_quote';
  file.job.quoteRef = 'quote-history';
  return file;
}
function inbound(file: CaseFile, body: string) {
  const result = appendTurn(file, {
    at: '2026-10-15T10:01:00Z',
    channel: 'whatsapp',
    direction: 'inbound',
    partyId: file.parties[0]!.personId,
    kind: 'text',
    body,
    media: [],
    runId: null,
    approver: null,
  });
  if (!result.ok) throw Error(result.reason);
  return result.value;
}
it.each([
  [
    'Does my quote include the materials, can you come on Friday, and please don’t call me.',
    'Does my quote include the materials',
    'can you come on Friday',
    'please don’t call me',
  ],
  [
    'Please check materials in my quote. Is Friday available? Text only please.',
    'Please check materials in my quote',
    'Is Friday available',
    'Text only please',
  ],
  [
    'Please don’t call me. Can you come on Friday? Does my quote include the materials?',
    'Does my quote include the materials',
    'Can you come on Friday',
    'Please don’t call me',
  ],
])('M1 keeps independent asks and applies preference: %s', async (text, materials, friday, preference) => {
  const file = quoted(text);
  const gate = new RecordingGate();
  const client = new FakeModelClient({
    router: () =>
      routerReading({
        intent: 'after_quote',
        proposedStage: 'quoted',
        turnKind: 'question',
        asks: [
          { intent: 'after_quote', words: materials },
          { intent: 'booking', words: friday },
          { intent: 'change_of_details', words: preference },
        ],
      }),
    composer: () => composerWrites(''),
  });
  const desk = new Desk({
    client,
    gate,
    now: () => at,
    quoting: {
      jobIdOf: () => null,
      draft: {
        draft: async () => {
          throw Error('no draft');
        },
      },
    },
  });
  await desk.handleTurn(file, file.turns[0]!);
  expect(file.parties[0]!.prefersText).toBe(true);
  expect(file.requests).toHaveLength(3);
  expect(new Set(file.requests!.map((q) => q.id)).size).toBe(3);
  for (const words of [materials, friday]) {
    const request = file.requests!.find((q) => q.words === words)!;
    expect(request).toMatchObject({ outcome: 'human', turnId: file.turns[0]!.id });
    expect(file.held.find((h) => h.id === request.evidenceId)).toMatchObject({
      asked: words,
      requestId: request.id,
    });
  }
  expect(file.requests!.find((q) => q.words === preference)).toMatchObject({ outcome: 'action' });
  expect(gate.sent).toHaveLength(0);
  const heldIds = file.held.map((h) => h.id);
  await desk.handleTurn(file, file.turns[0]!);
  expect(file.held.map((h) => h.id)).toEqual(heldIds);
  expect(file.requests).toHaveLength(3);
});
it('M2 keeps no-call across a later turn without that preference', async () => {
  const file = openedOn('I need my tap repaired. Text only please.', at.toISOString());
  const client = new FakeModelClient({
    router: () => routerReading(),
    specialist: () => scopingReading({ facts: [{ key: 'job_type', value: 'tap repair' }] }),
    composer: () => composerWrites("What's the postcode?"),
  });
  const desk = new Desk({ client, gate: new RecordingGate(), now: () => at });
  await desk.handleTurn(file, file.turns[0]!);
  await desk.handleTurn(file, inbound(file, 'It is the kitchen tap.'));
  expect(file.parties[0]!.prefersText).toBe(true);
  expect(file.facts.filter((f) => f.key === 'prefers_text')).toHaveLength(1);
});
it('split and paraphrased date requests each retain their own original source', async () => {
  const file = quoted('Is Friday available?');
  let words = 'Is Friday available?';
  const client = new FakeModelClient({
    router: () =>
      routerReading({ intent: 'booking', proposedStage: 'quoted', asks: [{ intent: 'booking', words }] }),
  });
  const desk = new Desk({ client, gate: new RecordingGate(), now: () => at });
  await desk.handleTurn(file, file.turns[0]!);
  words = 'Could you visit on Friday instead?';
  const next = inbound(file, words);
  await desk.handleTurn(file, next);
  expect(file.requests!.map((q) => [q.words, q.turnId, q.outcome])).toEqual([
    ['Is Friday available?', file.turns[0]!.id, 'human'],
    [words, next.id, 'human'],
  ]);
  expect(file.requests!.every((q) => file.held.some((h) => h.id === q.evidenceId))).toBe(true);
});
it.each([
  'Actually, two blinds. One is into tiles. Please update the quote.',
  'Please remove the blind fitting from the quote and replace it with tap repair.',
  'Please withdraw all the work from the quote.',
  'I may have given the wrong measurements.',
  'I might have given the wrong measurements.',
])('M4 holds amendments with history intact: %s', async (text) => {
  const file = quoted('Please quote for one blind.');
  const turn = inbound(file, text);
  const gate = new RecordingGate();
  let reviewed = '';
  let pending: boolean | undefined;
  const desk = new Desk({
    gate,
    now: () => at,
    client: new FakeModelClient({
      router: () => routerReading({ continuity: 'further_job', scopeAmendment: { words: text } }),
    }),
    reviewScopeChange: async (_file, source, review) => {
      reviewed = source.id;
      pending = review?.pendingOnly;
    },
  });
  const result = await desk.handleTurn(file, turn);
  expect(result.decision).toBe('hold');
  expect(reviewed).toBe(turn.id);
  expect(pending).toBe(/\b(?:may|might)\b/.test(text));
  expect(file.job.quoteRef).toBe('quote-history');
  expect(file.scopeReviewTurnId).toBe(turn.id);
  expect(file.held[0]!.asked).toBe(text);
  expect(gate.sent).toHaveLength(0);
});
it('retains two corrections arriving during composition without sending obsolete words', async () => {
  const file = openedOn('Please quote for one blind.', at.toISOString());
  const gate = new RecordingGate();
  const later: string[] = [];
  const client = new FakeModelClient({
    router: () => routerReading(),
    specialist: () =>
      scopingReading({
        facts: [{ key: 'job_type', value: 'Fit one blind' }],
        assessment: {
          ...boundedScope,
          decision: 'ask_one_question',
          unknowns: [{ key: 'postcode', detail: 'postcode', affects: ['price'] }],
        },
      }),
    composer: () => {
      later.push(inbound(file, 'Actually two blinds.').id);
      later.push(inbound(file, 'One is into tiles.').id);
      return composerWrites('For one blind, what is the postcode?');
    },
  });
  const result = await new Desk({ client, gate, now: () => at }).handleTurn(file, file.turns[0]!);
  expect(result.joined).toEqual(later);
  expect(gate.sent).toHaveLength(0);
  expect(file.turns.filter((t) => t.direction === 'inbound').map((t) => t.body)).toEqual([
    'Please quote for one blind.',
    'Actually two blinds.',
    'One is into tiles.',
  ]);
});

it('keeps the actual preference source when separate asks form one burst', async () => {
  const { customerTurnOf } = await import('@handy-os/desk');
  const file = quoted('Text only please.');
  const preferenceId = file.turns[0]!.id;
  const next = inbound(file, 'Is Friday available?');
  const client = new FakeModelClient({
    router: () =>
      routerReading({
        intent: 'booking',
        proposedStage: 'quoted',
        asks: [
          { intent: 'change_of_details', words: 'Text only please.' },
          { intent: 'booking', words: 'Is Friday available?' },
        ],
      }),
  });
  await new Desk({ client, gate: new RecordingGate(), now: () => at }).handleTurn(
    file,
    customerTurnOf([file.turns[0]!, next]),
  );
  expect(file.parties[0]!.prefersText).toBe(true);
  expect(file.facts.findLast((f) => f.key === 'prefers_text')!.source).toEqual({
    kind: 'thread',
    turnId: preferenceId,
  });
  expect(
    file.requests!.every((q) => q.sourceTurnIds.includes(preferenceId) && q.sourceTurnIds.includes(next.id)),
  ).toBe(true);
});

it.each([
  'Does the quote include materials?',
  'Is Friday available?',
  'What surface did you allow for?',
  'Does the quote include fitting into tiles?',
  'Does fitting through brick change the quote?',
])('an informational after-quote question leaves scope current: %s', async (text) => {
  const file = quoted('Please quote for one blind.');
  const turn = inbound(file, text);
  let reviews = 0;
  await new Desk({
    gate: new RecordingGate(),
    now: () => at,
    client: new FakeModelClient({
      router: () =>
        routerReading({
          intent: 'after_quote',
          proposedStage: 'quoted',
          scopeAmendment: null,
          asks: [{ intent: 'after_quote', words: text }],
        }),
    }),
    reviewScopeChange: async () => {
      reviews++;
    },
  }).handleTurn(file, turn);
  expect(reviews).toBe(0);
  expect(file.scopeReviewTurnId).toBeUndefined();
  expect(file.job.quoteRef).toBe('quote-history');
});

it.each([
  ['Stop messaging me. Please withdraw all the work.', true],
  ['Stop messaging me. There are two blinds, not one.', true],
  ['Stop messaging me. The wall is tiled, not plaster.', true],
  ['Stop messaging me. I may have described the work incorrectly.', true],
  ['Stop messaging me', false],
  ['Please stop messaging me. Thanks.', false],
  ['Stop messaging me. Does the quote include fitting into tiles?', false],
])('keyword stop preserves silence and reviews mixed statements: %s', async (text, review) => {
  const file = quoted('Please quote for one blind.');
  const turn = inbound(file, text);
  const gate = new RecordingGate();
  let models = 0;
  let reviews = 0;
  await new Desk({
    client: new FakeModelClient({
      router: () => {
        models++;
        throw Error('prohibited');
      },
    }),
    gate,
    now: () => at,
    detectOptOut: () => ({ keyword: 'stop messaging' }),
    reviewScopeChange: async () => {
      reviews++;
    },
  }).handleTurn(file, turn);
  expect(models).toBe(0);
  expect(reviews).toBe(review ? 1 : 0);
  expect(gate.asked).toHaveLength(0);
  expect(file.held.some((h) => h.reason.includes('customer may have asked to stop'))).toBe(true);
  expect(file.scopeReviewTurnId).toBe(review ? turn.id : undefined);
});

it.each([
  { suffix: 'Are you a real person?', picker: false, emergency: false },
  { suffix: 'Can we move the booking?', picker: true, emergency: false },
  { suffix: 'Water is leaking through my ceiling and I cannot stop it', picker: false, emergency: true },
])('reviews before the mixed-message early exit: $suffix', async ({ suffix, picker, emergency }) => {
  const file = quoted('Please quote for one blind.');
  const turn = inbound(file, `There are two blinds, not one. ${suffix}`);
  const gate = new RecordingGate();
  let reviewed = '';
  let rings = 0;
  const result = await new Desk({
    client: new FakeModelClient({
      router: () =>
        routerReading({
          intent: 'after_quote',
          proposedStage: 'quoted',
          scopeAmendment: { words: 'There are two blinds, not one' },
          asks: [{ intent: 'after_quote', words: turn.body }],
        }),
    }),
    gate,
    now: () => at,
    reviewScopeChange: async (_file, source) => {
      reviewed = source.id;
    },
    ...(emergency
      ? {
          callOffer: {
            enabled: async () => null,
            times: {
              nowCanRing: async () => false,
              nextSlots: async () => ({ ok: true as const, slots: [] }),
            },
            acts: {
              bookSlot: async () => ({ ok: true as const }),
              ringNow: async () => {
                expect(reviewed).toBe(turn.id);
                rings++;
                return { ok: false as const, detail: 'blocked transport' };
              },
            },
          },
        }
      : {}),
  }).handleTurn(file, turn, { pickerOnly: picker });
  expect(reviewed).toBe(turn.id);
  expect(file.scopeReviewTurnId).toBe(turn.id);
  expect(file.job.quoteRef).toBe('quote-history');
  expect(file.held.some((h) => h.reason.startsWith('scope_changed:'))).toBe(true);
  expect(rings).toBe(emergency ? 1 : 0);
  if (!emergency) expect(gate.sent).toHaveLength(0);
  else expect(result.note).toBe('emergency held for Ben');
});

it('records sourced withdrawal review with the human owner without models or sends', async () => {
  const file = quoted('Please quote for one blind.');
  const control = { approver: 'Ben', since: at.toISOString(), reason: 'manual review' };
  file.parties[0]!.control = control;
  const turn = inbound(file, 'Please withdraw all the work.');
  const gate = new RecordingGate();
  let models = 0;
  const reviews: unknown[] = [];
  await new Desk({
    client: new FakeModelClient({
      router: () => {
        models++;
        throw Error('no model under human control');
      },
    }),
    gate,
    now: () => at,
    reviewScopeChange: async (reviewFile, source, review) => {
      reviews.push({ file: reviewFile.id, source: source.id, review });
    },
  }).handleTurn(file, turn);
  expect(file.parties[0]!.control).toEqual(control);
  expect(file.held.some((item) => item.reason.startsWith('scope_changed:'))).toBe(true);
  expect(models).toBe(0);
  expect(reviews).toEqual([
    {
      file: file.id,
      source: turn.id,
      review: { pendingOnly: false, item: file.held.find((item) => item.turnId === turn.id) },
    },
  ]);
  expect(file.held.find((item) => item.turnId === turn.id)).toMatchObject({
    asked: turn.body,
    approver: { kind: 'human', id: control.approver },
  });
  expect(gate.asked).toHaveLength(0);
});
