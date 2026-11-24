import { UNSURE_STOP_QUESTION, type LeadState } from '@handy-os/contracts';
import { expect, it } from 'vitest';
import {
  SAFETY_LINES,
  isUnsureStopReply,
  appendTurn,
  customerTurnOf,
  recordFact,
  recordOffer,
  scopeFactIds,
  registerRequests,
  holdItem,
  type CaseFile,
} from '@handy-os/desk';
import { Desk } from './desk';
import { stateConfigMap } from './turn/config';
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
function inbound(file: CaseFile, body: string, at = '2026-10-15T10:01:00Z') {
  const result = appendTurn(file, {
    at,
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
        communication: { kind: 'call_only', confidence: 1 },
        proposedStage: 'quoted',
        turnKind: 'question',
        asks: [
          { intent: 'after_quote', words: materials },
          { intent: 'booking', words: friday },
          { intent: 'change_of_details', words: preference, preference: true },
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
  expect(file.held.some((item) => item.reason.startsWith('customer may have asked to stop'))).toBe(false);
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
it.each(["Please don't call me.", 'Text only please.', 'WhatsApp is better.'])(
  'continues after a structured call-only preference: %s',
  async (preference) => {
    const file = openedOn(preference, at.toISOString());
    const sourceId = file.turns[0]!.id;
    const gate = new RecordingGate();
    let first = true;
    const client = new FakeModelClient({
      router: () => {
        if (!first) return routerReading();
        first = false;
        return routerReading({
          intent: 'change_of_details',
          communication: { kind: 'call_only', confidence: 1 },
          asks: [{ intent: 'change_of_details', words: preference, preference: true }],
        });
      },
      specialist: () =>
        scopingReading({
          facts: [{ key: 'job_type', value: 'tap repair' }],
          assessment: {
            ...boundedScope,
            decision: 'ask_one_question',
            unknowns: [{ key: 'postcode', detail: 'postcode', affects: ['price'] }],
          },
        }),
      composer: () => composerWrites("What's the postcode?"),
    });
    const desk = new Desk({ client, gate, now: () => at });
    await desk.handleTurn(file, file.turns[0]!);
    expect(file.parties[0]!.prefersText).toBe(true);
    expect(file.held.some((item) => item.reason.startsWith('customer may have asked to stop'))).toBe(false);
    const fact = file.facts.find((item) => item.key === 'prefers_text')!;
    expect(fact.source).toEqual({ kind: 'thread', turnId: sourceId });
    expect(file.requests).toEqual([
      expect.objectContaining({
        id: `request:${sourceId}:0`,
        intent: 'change_of_details',
        words: preference,
        outcome: 'action',
        evidenceId: fact.id,
      }),
    ]);
    const result = await desk.handleTurn(file, inbound(file, 'I need my kitchen tap repaired.'));
    expect(result.calls.some((call) => call.role === 'router')).toBe(true);
    expect(result.calls.some((call) => call.role === 'specialist')).toBe(true);
    expect(result.delivered).toBe(true);
    expect(gate.sent.at(-1)!.body).toBe("What's the postcode?");
    expect(file.parties[0]!.prefersText).toBe(true);
    expect(file.facts.filter((item) => item.key === 'prefers_text')).toHaveLength(1);
  },
);
it('keeps every split ask and the preference source with an explicit call-only verdict', async () => {
  const file = quoted('Does my quote include the materials?');
  const date = inbound(file, 'Could you visit on Friday instead?');
  const preference = inbound(file, 'Text only please.');
  const turns = [file.turns[0]!, date, preference];
  const client = new FakeModelClient({
    router: () =>
      routerReading({
        intent: 'after_quote',
        communication: { kind: 'call_only', confidence: 1 },
        proposedStage: 'quoted',
        asks: [
          { intent: 'after_quote', words: turns[0]!.body },
          { intent: 'booking', words: date.body },
          { intent: 'change_of_details', words: preference.body, preference: true },
        ],
      }),
    composer: () => composerWrites(''),
  });
  await new Desk({
    client,
    gate: new RecordingGate(),
    now: () => at,
    readCommunication: async () => ({
      verdict: { kind: 'call_only', confidence: 1 },
      sourceTurnIds: [preference.id],
      threshold: 0.9,
    }),
  }).handleTurn(file, customerTurnOf(turns));
  expect(file.requests).toHaveLength(3);
  expect(file.requests!.map((request) => request.words)).toEqual(turns.map((turn) => turn.body));
  expect(
    file.requests!.every((request) => request.sourceTurnIds.join() === turns.map((t) => t.id).join()),
  ).toBe(true);
  expect(file.requests!.every((request) => request.outcome !== 'unresolved' && request.evidenceId)).toBe(
    true,
  );
  expect(file.requests![2]).toMatchObject({ intent: 'change_of_details', outcome: 'action' });
  expect(file.facts.find((fact) => fact.key === 'prefers_text')!.source).toEqual({
    kind: 'thread',
    turnId: preference.id,
  });
  expect(file.held.some((item) => item.reason.startsWith('customer may have asked to stop'))).toBe(false);
});
it.each([
  'stop messaging me',
  'STOP',
  'unsubscribe',
  'no more messages',
  'Please just leave me alone',
  'Text only please. Stop messaging me.',
  'Text only please. Leave me alone.',
  "Please don't call me or anything else.",
])('preserves the whole-conversation STOP hold and never lifts it for a preference: %s', async (words) => {
  const file = openedOn(words, at.toISOString());
  const gate = new RecordingGate();
  let initial = true;
  const client = new FakeModelClient({
    router: () =>
      routerReading({
        communication: initial
          ? { kind: 'all_contact', confidence: 1 }
          : { kind: 'call_only', confidence: 1 },
        intent: initial ? 'stop_messaging' : 'change_of_details',
        asks: [
          initial
            ? { intent: 'stop_messaging', words: words.startsWith('Text only') ? 'Text only please.' : words }
            : { intent: 'change_of_details', words: 'Text only please.', preference: true },
        ],
      }),
  });
  const desk = new Desk({
    client,
    gate,
    now: () => at,
  });
  expect((await desk.handleTurn(file, file.turns[0]!)).decision).toBe('hold');
  const stop = file.held.find((item) => item.reason.startsWith('customer may have asked to stop'))!;
  expect(stop).toBeDefined();
  const calls = client.calls.length;
  initial = false;
  const later = await desk.handleTurn(file, inbound(file, 'Text only please.'));
  expect(later.delivered).toBe(false);
  expect(later.note).toContain('opt-out hold stands');
  expect(client.calls.length).toBeGreaterThan(calls);
  expect(file.held.find((item) => item.id === stop.id)).toBeDefined();
  expect(file.parties[0]!.prefersText).toBe(true);
  expect(gate.asked).toHaveLength(0);
});
it.each([
  "Please don't call me. I want no messages.",
  "Please don't call me. No texts either.",
  "Please don't call me. Do something unknown.",
])('retains STOP despite a lossy preference extraction: %s', async (words) => {
  const file = openedOn(words, at.toISOString());
  const gate = new RecordingGate();
  let initial = true;
  const client = new FakeModelClient({
    router: () =>
      routerReading({
        communication: initial
          ? { kind: 'all_contact', confidence: words.endsWith('unknown.') ? 0.4 : 1 }
          : { kind: 'none', confidence: 1 },
        intent: 'stop_messaging',
        asks: [{ intent: 'stop_messaging', words: "Please don't call me." }],
      }),
  });
  const desk = new Desk({ client, gate, now: () => at });
  const first = await desk.handleTurn(file, file.turns[0]!);
  // An unsure stop is asked about once by the desk and holds nothing for Ben (ruling 277).
  if (words.endsWith('unknown.')) {
    expect(file.held.some((item) => item.optOutReview)).toBe(false);
    expect(first.delivered).toBe(true);
    expect(gate.sent.map((send) => send.body)).toEqual([UNSURE_STOP_QUESTION]);
    return;
  }
  expect(first.decision).toBe('hold');
  const stop = file.held.find((item) => item.reason.startsWith('customer may have asked to stop'))!;
  expect(stop).toBeDefined();
  expect(file.requests![0]).toMatchObject({
    id: `request:${file.turns[0]!.id}:0`,
    intent: 'stop_messaging',
    sourceTurnIds: [file.turns[0]!.id],
  });
  const calls = client.calls.length;
  initial = false;
  const later = await desk.handleTurn(file, inbound(file, 'I need my kitchen tap repaired.'));
  expect(later.delivered).toBe(false);
  expect(client.calls.length).toBeGreaterThan(calls);
  expect(file.held.find((item) => item.id === stop.id)).toBeDefined();
  expect(gate.asked).toHaveLength(0);
  // A sure stop silences what follows; an unsure one only waits for Ben, and the next message is
  // answered (the captain, 23 Oct 2026, Q16), here as far as this client's missing composer.
  if (words.endsWith('unknown.')) expect(later.note).not.toContain('opt-out hold stands');
  else expect(later.note).toContain('opt-out hold stands');
});
it('M2 keeps no-call across a later turn without that preference', async () => {
  const file = openedOn('I need my tap repaired. Text only please.', at.toISOString());
  let initial = true;
  const client = new FakeModelClient({
    router: () => {
      const kind = initial ? 'call_only' : 'none';
      initial = false;
      return routerReading({ communication: { kind, confidence: 1 } });
    },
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
    quoteOf: async (file) => file.job.quoteRef,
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
        communication: { kind: 'call_only', confidence: 1 },
        proposedStage: 'quoted',
        asks: [
          { intent: 'change_of_details', words: 'Text only please.', preference: true },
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
    sourceTurnIds: [preferenceId, next.id],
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
  'Please update the quote with my new phone number.',
  'Please change the quote to my new email, sam@example.invalid.',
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
    quoteOf: async (file) => file.job.quoteRef,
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
])('model-classified stop preserves silence and reviews mixed statements: %s', async (text, review) => {
  const file = quoted('Please quote for one blind.');
  const turn = inbound(file, text);
  const gate = new RecordingGate();
  let models = 0;
  let reviews = 0;
  await new Desk({
    client: new FakeModelClient({
      router: () => {
        models++;
        return routerReading({ communication: { kind: 'all_contact', confidence: 1 } });
      },
    }),
    gate,
    now: () => at,
    quoteOf: async (file) => file.job.quoteRef,
    reviewScopeChange: async () => {
      reviews++;
    },
  }).handleTurn(file, turn);
  expect(models).toBe(1);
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
  const desk = new Desk({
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
    quoteOf: async (file) => file.job.quoteRef,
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
  });
  const result = await desk.handleTurn(file, turn, { pickerOnly: picker });
  expect(reviewed).toBe(turn.id);
  expect(file.scopeReviewTurnId).toBe(turn.id);
  expect(file.job.quoteRef).toBe('quote-history');
  expect(file.held.some((h) => h.reason.startsWith('scope_changed:'))).toBe(true);
  expect(rings).toBe(0);
  expect(gate.sent).toHaveLength(emergency ? 2 : 0);
  expect(result.decision).toBe(emergency ? 'none' : 'hold');
  if (emergency) {
    expect(gate.sent[0]!.body.split('\n---\n').join(' ')).toBe(SAFETY_LINES.water);
    expect(gate.sent[1]!.body).toBe('We can ring you right now to talk you through it. Shall we?');
    expect(file.callOffer).toMatchObject({ state: 'offered', emergency: true });
    const consent = inbound(
      file,
      'Yes please',
      new Date(Date.parse(file.turns.at(-1)!.at) + 60_000).toISOString(),
    );
    await desk.handleTurn(file, consent);
    expect(rings).toBe(1);
  }
});

it('classifies consent and records sourced withdrawal review under human control without sends', async () => {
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
        return routerReading({ communication: { kind: 'none', confidence: 1 } });
      },
    }),
    gate,
    now: () => at,
    quoteOf: async (file) => file.job.quoteRef,
    reviewScopeChange: async (reviewFile, source, review) => {
      reviews.push({ file: reviewFile.id, source: source.id, review });
    },
  }).handleTurn(file, turn);
  expect(file.parties[0]!.control).toEqual(control);
  expect(file.held.some((item) => item.reason.startsWith('scope_changed:'))).toBe(true);
  expect(models).toBe(1);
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

it('reuses prehandled scope review evidence and retains quote request supersession', async () => {
  const file = quoted('Fit one blind.');
  const [original] = registerRequests(file, file.turns[0]!, [
    { intent: 'quote_request', asked: 'Fit one blind.' },
  ]);
  original!.outcome = 'action';
  original!.evidenceId = 'approved-version';
  const source = inbound(file, 'Please withdraw all the work');
  const hold = holdItem(file, {
    asked: source.body,
    reason: `scope_changed:${source.id}: review current work`,
    approver: { kind: 'human', id: 'ben' },
    missing: { kind: 'row', name: 'current scope' },
    turnId: source.id,
  });
  if (!hold.ok) throw new Error(hold.reason);
  file.scopeReviewTurnId = source.id;
  const client = new FakeModelClient({
    router: () =>
      routerReading({
        scopeAmendment: { words: source.body },
        asks: [{ intent: 'after_quote', words: source.body }],
      }),
  });
  await new Desk({
    client,
    gate: new RecordingGate(),
    now: () => at,
    quoteOf: async (file) => file.job.quoteRef,
  }).handleTurn(file, source);
  expect(file.requests?.find((request) => request.turnId === source.id)).toMatchObject({
    outcome: 'human',
    evidenceId: hold.value.id,
  });
  expect(original?.supersededByTurnId).toBe(source.id);
  expect(file.job.quoteRef).toBe('quote-history');
});

it.each([false, true])(
  'keeps amended scope held before the production lead (intake review %s)',
  async (prehandled) => {
    const file = quoted('Fit one blind.');
    const [request] = registerRequests(file, file.turns[0]!, [
      { intent: 'quote_request', asked: 'Fit one blind.' },
    ]);
    request!.outcome = 'action';
    request!.evidenceId = 'approved-version';
    const source = inbound(file, 'Actually, two blinds. One is into tiles.');
    if (prehandled) {
      file.scopeReviewTurnId = source.id;
      holdItem(file, {
        asked: source.body,
        reason: `scope_changed:${source.id}: review current work`,
        approver: { kind: 'human', id: 'ben' },
        missing: { kind: 'row', name: 'current scope' },
        turnId: source.id,
      });
    }
    let reviews = 0;
    let leadCalls = 0;
    const gate = new RecordingGate();
    const result = await new Desk({
      client: new FakeModelClient({
        router: () =>
          routerReading({
            scopeAmendment: prehandled ? null : { words: source.body },
            asks: [{ intent: 'after_quote', words: source.body }],
          }),
      }),
      gate,
      now: () => at,
      quoteOf: async (file) => file.job.quoteRef,
      reviewScopeChange: async () => {
        reviews++;
      },
      lead: {
        config: () => {
          leadCalls++;
          return null;
        },
        ports: () => ({ knowledge: () => [] }),
        recordDecisions: async () => {},
      },
    }).handleTurn(file, source);
    expect(result.decision).toBe('hold');
    expect(leadCalls).toBe(0);
    expect(reviews).toBe(prehandled ? 0 : 1);
    expect(request!.supersededByTurnId).toBe(source.id);
    expect(file.scopeReviewTurnId).toBe(source.id);
    expect(file.held.some((item) => item.reason.startsWith(`scope_changed:${source.id}:`))).toBe(true);
    expect(file.job.quoteRef).toBe('quote-history');
    expect(gate.asked).toHaveLength(0);
  },
);

it('records the lead date picker receipt against its registered request', async () => {
  const file = openedOn('Can we move the booking?', at.toISOString());
  const gate = new RecordingGate();
  const result = await new Desk({
    client: new FakeModelClient({
      router: () =>
        routerReading({
          intent: 'changing_booked_date',
          exception: 'date_change',
          asks: [{ intent: 'changing_booked_date', words: 'Can we move the booking?' }],
        }),
    }),
    gate,
    now: () => at,
    dateChange: async () => ({ url: 'https://app.example.invalid/quote/test#change-date', feePence: 0 }),
    lead: { config: () => null, ports: () => ({ knowledge: () => [] }), recordDecisions: async () => {} },
  }).handleTurn(file, file.turns[0]!);
  expect(result.delivered).toBe(true);
  expect(file.requests).toEqual([
    expect.objectContaining({
      intent: 'changing_booked_date',
      outcome: 'answered',
      evidenceId: result.landedTurnId,
    }),
  ]);
});

it.each([true, false])(
  'keeps model amendments fenced under human control with cached quote %s',
  async (cached) => {
    const file = quoted('Fit one blind.');
    if (!cached) file.job.quoteRef = null;
    file.parties[0]!.control = { approver: 'ben', reason: 'reviewing', since: at.toISOString() };
    const source = inbound(file, 'Actually, two blinds. One is into tiles.');
    const review = { count: 0 };
    const result = await new Desk({
      client: new FakeModelClient({
        router: () => routerReading({ scopeAmendment: { words: source.body } }),
      }),
      gate: new RecordingGate(),
      now: () => at,
      readCommunication: async () => ({
        verdict: { kind: 'none', confidence: 1 },
        sourceTurnIds: [source.id],
        threshold: 0.9,
      }),
      reviewScopeChange: async () => {
        review.count++;
      },
      // A quote the file has not cached is still the job's: the worker finds it.
      quoteOf: async () => 'quote-history',
    }).handleTurn(file, source);
    expect(result.delivered).toBe(false);
    expect(review.count).toBe(1);
    expect(file.scopeReviewTurnId).toBe(source.id);
    expect(file.held.some((item) => item.reason.startsWith(`scope_changed:${source.id}:`))).toBe(true);
  },
);

it('keeps the picker-only restriction after deferred scope reading', async () => {
  const file = quoted('Can we move the booking?');
  const source = file.turns[0]!;
  let leadCalls = 0;
  const result = await new Desk({
    client: new FakeModelClient({
      router: () =>
        routerReading({
          intent: 'changing_booked_date',
          asks: [{ intent: 'changing_booked_date', words: source.body }],
        }),
    }),
    gate: new RecordingGate(),
    now: () => at,
    finishScopeRead: async () => ({ holdId: null, handoff: false, pickerOnly: true }),
    dateChange: async () => null,
    lead: {
      config: () => {
        leadCalls++;
        return null;
      },
      ports: () => ({ knowledge: () => [] }),
      recordDecisions: async () => {},
    },
  }).handleTurn(file, source);
  expect(result.delivered).toBe(false);
  expect(result.note).toBe('no date picker is available');
  expect(leadCalls).toBe(0);
});

it('clears a saved text preference from a confident sourced calls-allowed reading', async () => {
  const file = openedOn('Text only please.', at.toISOString());
  recordFact(file, {
    key: 'prefers_text',
    value: 'true',
    source: { kind: 'thread', turnId: file.turns[0]!.id },
    by: 'desk',
  });
  const turn = inbound(file, 'Please call me now');
  const client = new FakeModelClient({
    router: () =>
      routerReading({
        intent: 'change_of_details',
        communication: { kind: 'calls_allowed', confidence: 1 },
        asks: [{ intent: 'change_of_details', words: turn.body, preference: true }],
      }),
    composer: () => composerWrites(''),
  });
  await new Desk({ client, gate: new RecordingGate(), now: () => at }).handleTurn(file, turn);
  expect(file.parties[0]!.prefersText).toBe(false);
  expect(file.facts.findLast((fact) => fact.key === 'prefers_text')).toMatchObject({
    value: 'false',
    source: { kind: 'thread', turnId: turn.id },
  });
});

// The live readings the local messaging bench recorded (22 Oct 2026): ordinary scoping detail before
// any quote read as an amendment, by the lane router or the communication classifier, and the desk
// held the turn for a review of "quote null" with no reply.
it.each([
  { text: 'about 90cm each', from: 'router' },
  { text: 'two shelves not three, and the wall is brick', from: 'router' },
  { text: 'two shelves not three, and the wall is brick', from: 'communication' },
] as const)(
  'before any quote, an amendment reading ($from) is scoping input with a reply and no scope review: $text',
  async ({ text, from }) => {
    const file = openedOn('Can you put up three floating shelves in my living room?', at.toISOString());
    const turn = inbound(file, text);
    const gate = new RecordingGate();
    const reviews: string[] = [];
    const result = await new Desk({
      client: new FakeModelClient({
        router: () =>
          routerReading({
            turnKind: 'answer',
            ...(from === 'router' ? { scopeAmendment: { words: text } } : {}),
          }),
        specialist: () =>
          scopingReading({
            facts: [{ key: 'job_type', value: 'floating shelves' }],
            answeredSubjects: ['job'],
          }),
        composer: () => composerWrites("Got it. What's the postcode for the job?"),
      }),
      gate,
      now: () => at,
      ...(from === 'communication'
        ? {
            readCommunication: async () => ({
              verdict: { kind: 'none' as const, confidence: 1 },
              sourceTurnIds: [turn.id],
              threshold: 0.9,
              scopeAmendment: true,
            }),
          }
        : {}),
      reviewScopeChange: async () => {
        reviews.push('review');
      },
      holdScopeAmendment: async () => {
        reviews.push('hold');
        return null;
      },
      // The worker finds no quote on the job either.
      quoteOf: async () => null,
    }).handleTurn(file, turn);
    expect(file.job.quoteRef).toBeNull();
    expect(reviews).toEqual([]);
    expect(file.scopeReviewTurnId).toBeUndefined();
    expect(file.held.map((item) => item.reason)).toEqual([]);
    expect(result.decision).toBe('send');
    expect(gate.sent).toHaveLength(1);
  },
);

it.each([false, true])('asks for failed audio typed beside readable content (photo %s)', async (photo) => {
  const file = openedOn('My kitchen tap drips; details in the voice note.', at.toISOString());
  const source = file.turns[0]!;
  source.unopened = ['voice note'];
  if (photo)
    source.media = [
      {
        id: 'tap-photo',
        kind: 'image',
        mime: 'image/jpeg',
        path: 'tap.jpg',
        url: null,
        description: {
          kind: 'image',
          description: 'A dripping kitchen tap.',
          confidence: 'high',
          model: 'fake',
          at: at.toISOString(),
        },
      },
    ];
  const configs = stateConfigMap();
  const gate = new RecordingGate();
  let leadCalls = 0;
  const result = await new Desk({
    client: new FakeModelClient({
      router: () => routerReading(),
      lead: ({ messages }) => {
        leadCalls++;
        return messages?.at(-1)?.role === 'tool_results'
          ? { final: { rationale: 'Asked for the postcode.', outcome: 'replied', declined: false } }
          : {
              tools: [
                {
                  name: 'send_message',
                  input: { text: 'What is the postcode for the job?', template: null },
                },
              ],
            };
      },
    }),
    gate,
    now: () => at,
    reviewCustomerMedia: true,
    lead: {
      config: (state) => configs.get(state) ?? null,
      ports: () => ({ knowledge: () => [] }),
      recordDecisions: async () => {},
    },
  }).handleTurn(file, source);
  expect(leadCalls).toBeGreaterThan(0);
  expect(gate.asked).toHaveLength(1);
  expect(gate.sent).toHaveLength(1);
  expect(gate.sent[0]!.body).toContain('What is the postcode for the job?');
  expect(gate.sent[0]!.body).toContain("We can't listen to voice notes here. Can you type it out for us?");
  expect(file.held.some((item) => item.reason.startsWith('send_refused:'))).toBe(false);
  expect(result.delivered).toBe(true);
  expect(result.bubbles.map((bubble) => bubble.text).join(' ')).toContain(
    "We can't listen to voice notes here. Can you type it out for us?",
  );
  expect(file.held.some((item) => item.reason.startsWith('customer_media_review:'))).toBe(false);
  expect(source.body).toBe('My kitchen tap drips; details in the voice note.');
});

it.each(['date picker', 'call offer'])(
  'sends the voice fallback beside the lead %s reply once',
  async (kind) => {
    const file = openedOn(
      kind === 'date picker' ? 'Can we move the booking?' : 'Yes please ring me now.',
      at.toISOString(),
    );
    const source = file.turns[0]!;
    source.unopened = ['voice note'];
    if (kind === 'call offer') recordOffer(file, { at, turnId: null, nowOffered: true, slots: [] });
    const gate = new RecordingGate();
    const result = await new Desk({
      client: new FakeModelClient({ router: () => routerReading() }),
      gate,
      now: () => at,
      dateChange: async () => ({ url: 'https://app.example.invalid/quote/test#change-date', feePence: 0 }),
      callOffer: {
        enabled: async () => null,
        times: { nowCanRing: async () => true, nextSlots: async () => ({ ok: true, slots: [] }) },
        acts: {
          ringNow: async () => ({ ok: true, bridgeId: 'test-bridge' }),
          bookSlot: async () => ({ ok: true }),
        },
      },
      lead: { config: () => null, ports: () => ({ knowledge: () => [] }), recordDecisions: async () => {} },
    }).handleTurn(file, source);
    expect(result.delivered).toBe(true);
    expect(gate.asked).toHaveLength(1);
    expect(gate.sent[0]!.body).toContain(
      kind === 'date picker'
        ? 'Choose a new date'
        : 'Lovely, just grabbing someone for you, give us a couple of minutes.',
    );
    expect(gate.sent[0]!.body).toContain("We can't listen to voice notes here. Can you type it out for us?");
    expect(gate.sent[0]!.lines.filter((line) => line.kind === 'voice_note_unavailable')).toHaveLength(1);
    expect(file.held.some((item) => item.reason.startsWith('send_refused:'))).toBe(false);
  },
);

it('includes failed audio in the original complaint acknowledgement send', async () => {
  const file = openedOn('The shelf you fitted has fallen down, I am not happy.', at.toISOString());
  const source = file.turns[0]!;
  source.unopened = ['voice note'];
  const gate = new RecordingGate();
  const result = await new Desk({
    client: new FakeModelClient({
      router: () =>
        routerReading({
          intent: 'complaint_refund_trust',
          exception: 'complaint',
          asks: [{ intent: 'complaint_refund_trust', words: source.body }],
        }),
    }),
    gate,
    now: () => at,
  }).handleTurn(file, source);
  expect(result.delivered).toBe(true);
  expect(gate.asked).toHaveLength(1);
  expect(gate.sent).toHaveLength(1);
  expect(gate.sent[0]!.lines.map((line) => line.kind)).toEqual(['complaint', 'voice_note_unavailable']);
  expect(gate.sent[0]!.body).toContain("We can't listen to voice notes here. Can you type it out for us?");
  expect(file.held.some((item) => item.exception === 'complaint')).toBe(true);
  expect(file.held.some((item) => item.reason.startsWith('send_refused:'))).toBe(false);
});

// Sweep s004 and s054: the quoter's questions have the gate reopened on a draft nobody was sent, so
// the customer's answer ("straight lengths, both of them") is scoping input, never an amendment for Ben.
it.each([false, true])(
  'reads corrections to an undelivered draft as scoping input (reopened: %s)',
  async (reopened) => {
    const file = quoted('Please quote for one blind.');
    file.gateReopen = !reopened
      ? null
      : {
          versionId: 'version-draft',
          fields: [
            { key: 'blinds__count', label: 'how many blinds', evidence: 'answer', minConfidence: 0.8 },
          ],
          atFact: file.facts.length,
          atMessage: 1,
          at: at.toISOString(),
        };
    const turn = inbound(file, 'Two blinds actually, not one, both in the kitchen.');
    const gate = new RecordingGate();
    let reviewed = '';
    const desk = new Desk({
      client: new FakeModelClient({
        router: () =>
          routerReading({
            scopeAmendment: { words: 'Two blinds actually, not one' },
            asks: [{ intent: 'quote_request', words: turn.body }],
          }),
      }),
      gate,
      now: () => at,
      quoteOf: async () => null,
      reviewScopeChange: async (_file, source) => {
        reviewed = source.id;
      },
    });
    await desk.handleTurn(file, turn);
    expect(reviewed).toBe('');
    expect(file.scopeReviewTurnId).toBeUndefined();
    expect(file.held.some((h) => h.reason.startsWith('scope_changed:'))).toBe(false);
  },
);

it.each([
  ['lead', 'voice note', "We can't listen to voice notes here."],
  ['legacy', 'voice note', "We can't listen to voice notes here."],
  ['lead', 'photo', "We couldn't open that."],
  ['legacy', 'photo', "We couldn't open that."],
  ['silent lead', 'voice note', "We can't listen to voice notes here."],
])('preserves the stop confirmation beside unavailable media: %s, %s', async (lane, media, notice) => {
  const file = openedOn(
    'Stop messages for now. My kitchen tap drips; details in the attachment.',
    at.toISOString(),
  );
  const source = file.turns[0]!;
  source.unopened = [media!];
  const gate = new RecordingGate();
  const configs = stateConfigMap();
  const desk = new Desk({
    client: new FakeModelClient({
      router: () => routerReading({ communication: { kind: 'all_contact', confidence: 0.6 } }),
      specialist: () => scopingReading({ facts: [], answeredSubjects: [] }),
      composer: () => composerWrites('Thanks for explaining. Is it a mixer tap?'),
      lead: ({ messages }) =>
        lane === 'silent lead' || messages?.at(-1)?.role === 'tool_results'
          ? {
              final: {
                rationale: 'Answered.',
                outcome: lane === 'silent lead' ? 'silent' : 'replied',
                declined: false,
              },
            }
          : {
              tools: [
                {
                  name: 'send_message',
                  input: { text: 'Thanks for explaining. Is it a mixer tap?', template: null },
                },
              ],
            },
    }),
    gate,
    now: () => at,
    ...(lane !== 'legacy'
      ? {
          lead: {
            config: (state: LeadState) => configs.get(state) ?? null,
            ports: () => ({ knowledge: () => [] }),
            recordDecisions: async () => {},
          },
        }
      : {}),
  });
  const result = await desk.handleTurn(file, source);
  expect(result.delivered).toBe(true);
  expect(gate.sent).toHaveLength(1);
  expect(gate.sent[0]!.body).toContain(notice);
  expect(gate.sent[0]!.body.split(UNSURE_STOP_QUESTION)).toHaveLength(2);
  expect(isUnsureStopReply(gate.sent[0]!.body)).toBe(true);
  expect(gate.sent[0]!.body).not.toContain('Is it a mixer tap');
  expect(file.held.some((item) => item.optOutReview)).toBe(false);
});
