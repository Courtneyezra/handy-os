import { boundedScope } from './testing';
/**
 * The desk, driven through the stub door: scripted models, conversations in memory, a gate that
 * records what it was asked to send. No model is called and nothing is spent.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  EMERGENCY_UNBRIDGED_LINE,
  CALL_IN_CHAT_LINE,
  CALL_ELSEWHERE_LINE,
  recordCustomerMissed,
  DEFAULT_FIXED_LINES,
  SAFETY_LINES,
  OPT_OUT_HOLD,
  MEDIA_RECEIPT_TEXT,
  customerTurnUnanswered,
  coveredByReply,
  GUARD_NAMES,
  conversationCost,
  invariantViolations,
  runsOf,
  appendTurn,
  recordOffer,
  startFromPerson,
  type CallOfferDeps,
  type CaseFile,
  SMS_MAX_SEGMENTS,
  smsSegmentCount,
} from '@handy-os/desk';
import { DRAMA_PHONE, DRAMA_SECOND_PHONE } from '@handy-os/desk/testing';
import { HOME_PLACE_WORDS, REMINDER_OPT_OUT_LINE, UNSURE_STOP_QUESTION } from '@handy-os/contracts';
import { DESK_APPROVER, DESK_SENDER, type GateResult } from './gate';
import { emergencyLineFor, REGULATED_NOTICE_FACT, type CallOfferActs } from './desk';
import { StubDoor, callRepliesRead, composerWrites, routerReading, scopingReading } from './testing';
import { openedOn, TEST_KEY } from './test-support';

const TAP = 'leaking kitchen tap';

/** A door whose models read a tap job and write the given replies, in order. */
function tapDoor(replies: string[], opts: ConstructorParameters<typeof StubDoor>[0] = {}) {
  return new StubDoor({
    ...opts,
    models: {
      router: () => routerReading(),
      specialist: () =>
        scopingReading({ facts: [{ key: 'job_type', value: TAP }], answeredSubjects: ['job'] }),
      composer: ({ n }) => composerWrites(replies[n - 1] ?? replies[replies.length - 1] ?? ''),
      ...opts.models,
    },
  });
}

describe('communication at the desk boundary', () => {
  it.each([
    'Could you send a video of the tap?',
    'Thanks for explaining.\n\nCould you send a photo of the tap?',
  ])('keeps the legacy stop question clear of media requests: %s', async (media) => {
    const door = tapDoor(['What is the postcode?', media], {
      models: {
        router: ({ user }) =>
          routerReading({
            communication: user.includes('stop for now')
              ? { kind: 'all_contact', confidence: 0.96 }
              : { kind: 'none', confidence: 1 },
          }),
      },
    });
    await door.message({ from: DRAMA_PHONE, text: 'My kitchen tap drips.' });
    const told = await door.message({
      from: DRAMA_PHONE,
      text: 'Please stop for now. The kitchen tap still drips.',
    });
    expect(told.received).toEqual(
      media.startsWith('Thanks') ? ['Thanks for explaining.', UNSURE_STOP_QUESTION] : [UNSURE_STOP_QUESTION],
    );
    expect(told.file.held).toEqual([]);
  });

  it.each([
    "Please don't send me any more messages",
    'no more messages',
    "don't message me again",
    'stop texting me',
    'take me off your list',
  ])(
    'asks about an unsure withdrawal once, with nothing for Ben, through either classification path: %s',
    async (text) => {
      for (const intake of [false, true]) {
        const verdict = { kind: 'none' as const, confidence: 0.6 };
        const door = tapDoor(['What work do you need?'], {
          ...(intake
            ? {
                readCommunication: async (_file, turn) => ({
                  verdict,
                  threshold: 0.9,
                  sourceTurnIds: [turn.id],
                }),
              }
            : {}),
          models: { router: () => routerReading({ communication: verdict }) },
        });
        const { result, file } = await door.message({ from: DRAMA_PHONE, text });
        // Ruling 277 (Q16 b as aligned 26 Oct 2026): the rest is answered and the desk asks about the
        // stop once itself, with no Ben card and no stop recorded.
        expect(file.held.some((item) => item.reason.startsWith('confirm_opt_out:'))).toBe(false);
        expect(door.gate.sent.map((send) => send.body).join('\n')).toContain(UNSURE_STOP_QUESTION);
        // The held opt-out is not a stop: nothing silences the conversation or bars a send.
        expect(file.held.some((item) => item.reason.includes(OPT_OUT_HOLD))).toBe(false);
        // The turn goes on past the held opt-out to an answer (this door's scripted words then meet its guards).
        expect(result.note ?? '').not.toMatch(/opt-out/);
      }
    },
  );

  it('holds the whole turn on a failed reading', async () => {
    const door = tapDoor(['What work do you need?'], {
      models: { router: () => routerReading({ communication: null }) },
    });
    const { result, file } = await door.message({ from: DRAMA_PHONE, text: 'please stop messaging me' });
    expect(result.delivered).toBe(false);
    expect(file.held.some((item) => item.reason.includes(OPT_OUT_HOLD))).toBe(true);
    expect(door.gate.sent).toEqual([]);
  });

  it.each([false, true])('answers an unsure ordinary message with intake=%s', async (intake) => {
    const verdict = { kind: 'none' as const, confidence: 0.6 };
    const door = tapDoor(["Thanks. What's the postcode for the job?"], {
      ...(intake
        ? {
            readCommunication: async (_file, turn) => ({
              verdict,
              threshold: 0.9,
              sourceTurnIds: [turn.id],
            }),
          }
        : {}),
      models: { router: () => routerReading({ communication: verdict }) },
    });
    const { result, file } = await door.message({ from: DRAMA_PHONE, text: 'My kitchen tap is leaking' });
    expect(result.delivered, JSON.stringify(result)).toBe(true);
    expect(file.held.some((item) => item.reason.includes('confirm_opt_out'))).toBe(false);
  });
});

describe('a conversational opening before quote intake', () => {
  it.each(['hi', 'hello', 'Hi!', 'Hello there 👋', 'Good morning', 'hey Ben'])(
    'answers %s neutrally without scoping or a call offer',
    async (text) => {
      const door = tapDoor(['What work do you need? Send a photo.'], { callOffer: callFirst() });
      const { file, result, received } = await door.message({ from: DRAMA_PHONE, text });
      expect(result.delivered).toBe(true);
      expect(received).toEqual(['Hi! How can I help?']);
      expect(file.intent).toBeNull();
      expect(file.job.type).toBeNull();
      expect(file.callOffer).toBeUndefined();
      expect(file.ledger).toEqual([]);
      expect(door.models.calls.map((call) => call.role)).toEqual(['router']);
    },
  );

  it.each(['hi', 'Hello there 👋', 'Good morning', 'hey Ben'])(
    'acknowledges the wait before answering a delayed %s neutrally',
    async (text) => {
      const door = tapDoor(['What work do you need? Send a photo.'], {
        callOffer: callFirst(),
        now: () => new Date('2026-10-09T12:00:00Z'),
      });
      const { file, result, received } = await door.message({
        from: DRAMA_PHONE,
        text,
        at: '2026-10-09T10:00:00Z',
      });
      expect(result.delivered).toBe(true);
      expect(received.join(' ')).toBe('Sorry for the slow reply. Hi! How can I help?');
      expect(file.intent).toBeNull();
      expect(file.job.type).toBeNull();
      expect(file.callOffer).toBeUndefined();
      expect(file.ledger).toEqual([]);
      expect(door.models.calls.map((call) => call.role)).toEqual(['router']);
    },
  );

  it('starts photo scoping only when the customer follows the greeting with work', async () => {
    let now = Date.parse('2026-10-09T12:00:00Z');
    const door = tapDoor(['Got that. What is the postcode? A photo would help if it is easy.'], {
      now: () => new Date((now += 1_000)),
    });
    await door.message({ from: DRAMA_PHONE, text: 'hi' });
    const { file, result, received } = await door.message({
      from: DRAMA_PHONE,
      text: 'My kitchen tap is leaking. Can I get a quote?',
    });
    expect(result.delivered).toBe(true);
    expect(file.intent).toBe('quote_request');
    expect(file.job.type).toBe(TAP);
    expect(received.join(' ')).toContain('photo');
    expect(file.ledger.find((entry) => entry.subject === 'media')?.askCount).toBe(1);
    expect(file.callOffer).toBeUndefined();
  });

  it('keeps an unclear opening neutral without inventing scope facts', async () => {
    const door = tapDoor(['How can I help?'], {
      models: {
        router: () => routerReading({ intent: null, asks: [], turnKind: 'other' }),
      },
    });
    const { file, result, received } = await door.message({
      from: DRAMA_PHONE,
      text: 'Can you help me please?',
    });
    expect(result.delivered).toBe(true);
    expect(received).toEqual(['How can I help?']);
    expect(file.job.type).toBeNull();
    expect(door.calls('specialist')).toBe(0);
  });

  it('sends an unclear opening back to the composer if it asks for work or photos', async () => {
    const door = tapDoor(['What work do you need? Could you send a photo?', 'How can I help?'], {
      models: {
        router: () => routerReading({ intent: null, asks: [], turnKind: 'other' }),
      },
    });
    const { result, received, file } = await door.message({
      from: DRAMA_PHONE,
      text: 'Can you help me please?',
    });
    expect(result.delivered).toBe(true);
    expect(result.composerCalls).toBe(2);
    expect(received).toEqual(['How can I help?']);
    expect(file.ledger).toEqual([]);
  });

  it('does not start quote intake on a general question when quoting is wired', async () => {
    const draft = vi.fn(async () => {
      throw new Error('A general question must not draft a quote');
    });
    const door = tapDoor([''], {
      now: () => new Date('2026-10-15T10:00:00.000Z'),
      quoting: { jobIdOf: () => null, draft: { draft } },
      callOffer: callFirst(),
      models: {
        router: () =>
          routerReading({
            intent: 'general_question',
            asks: [{ intent: 'general_question', words: 'Are you insured?' }],
            turnKind: 'question',
          }),
      },
    });
    await door.message({ from: DRAMA_PHONE, text: 'hello' });
    const { file, received } = await door.message({ from: DRAMA_PHONE, text: 'Are you insured?' });
    expect(file.intent).toBe('general_question');
    expect(file.job.type).toBeNull();
    expect(file.callOffer).toBeUndefined();
    expect(door.calls('specialist')).toBe(0);
    expect(draft).not.toHaveBeenCalled();
    expect(received.join(' ')).not.toMatch(/photo|picture|call|postcode|what work/i);
    expect(file.held.some((item) => item.asked === 'Are you insured?')).toBe(true);
    await expect(
      door.message({
        from: DRAMA_PHONE,
        text: 'An older message',
        at: '2026-10-15T10:00:00.000Z',
      }),
    ).rejects.toThrow('the turn is out of order');
  });

  it('describes the photo supplied with a job request, without asking for it again', async () => {
    const describe = vi.fn(async () => ({
      ok: true as const,
      description: 'A kitchen tap with a drip.',
      confidence: 'high' as const,
      model: 'scripted-vision',
      usage: null,
      durationMs: 1,
    }));
    const door = tapDoor(['Thanks for the photo. What is the postcode?'], { scoping: { describe } });
    const { result, file, received } = await door.message({
      from: DRAMA_PHONE,
      text: 'Can you fix this leaking tap?',
      media: [
        {
          id: 'photo-test',
          kind: 'image',
          mime: 'image/jpeg',
          path: 'test/photo.jpg',
          url: null,
          description: null,
          stored: 'durable',
        },
      ],
    });
    expect(result.delivered).toBe(true);
    expect(describe).toHaveBeenCalledTimes(1);
    expect(file.turns[0]!.media[0]!.description?.description).toBe('A kitchen tap with a drip.');
    expect(received.join(' ')).not.toMatch(/send.*photo|--|—|–/);
  });
});

describe('a lead is scoped automatically', () => {
  it('answers a new enquiry through the gate, with the job on the record and the postcode asked', async () => {
    const door = tapDoor(["Thanks for getting in touch. What's the postcode for the job?"]);
    const { file, turn, result, received } = await door.message({
      from: DRAMA_PHONE,
      text: 'Hi, my kitchen tap is leaking, can you fix it?',
    });

    expect(result.decision).toBe('send');
    expect(result.delivered).toBe(true);
    expect(received.join(' ')).toMatch(/postcode/i);

    // The one exit: one send, under the desk's own registry row, naming the run that wrote it.
    expect(door.gate.sent).toHaveLength(1);
    const sent = door.gate.sent[0]!;
    expect(sent.sender).toBe(DESK_SENDER);
    expect(sent.approver).toBe(DESK_APPROVER);
    expect(sent.toPartyId).toBe(file.parties[0]!.personId);
    expect(sent.runId).toBe(result.runId);
    expect(sent.idempotencyKey).toBe(`desk:${file.id}:${turn.id}:reply`);
    expect(sent.channel).toBe('whatsapp');

    // The conversation: scoped, the reply landed as the turn the gate recorded, the ask on the ledger.
    expect(file.stage).toBe('scoping');
    expect(file.intent).toBe('quote_request');
    expect(file.job.type).toBe(TAP);
    expect(file.turns.at(-1)).toMatchObject({
      direction: 'outbound',
      id: result.landedTurnId,
      approver: DESK_APPROVER,
      runId: result.runId,
      answers: [turn.id],
    });
    expect(file.ledger.find((l) => l.subject === 'postcode')?.askCount).toBe(1);
    expect(file.routes).toHaveLength(1);
    expect(invariantViolations(file)).toEqual([]);

    // Every guard ran and passed; the run is kept with its model calls and their cost.
    expect(Object.keys(result.guards).sort()).toEqual([...GUARD_NAMES].sort());
    expect(Object.values(result.guards).every((g) => g.result === 'pass')).toBe(true);
    const run = runsOf(file)[0]!;
    expect(run).toMatchObject({ runId: result.runId, turnId: turn.id, decision: 'send' });
    expect(run.calls.map((c) => c.role)).toEqual(['router', 'specialist', 'composer']);
    expect(run.calls.every((c) => c.caseId === file.id && c.runId === result.runId)).toBe(true);
    expect(conversationCost(file).calls).toBe(3);
  });

  it.each([
    { retry: 'Thanks for the details.', delivered: true },
    { retry: 'What make is the tap?', delivered: false },
  ])(
    'counts the same-address question beside a returning customer’s composer question (delivered=$delivered)',
    async ({ retry, delivered }) => {
      const at = '2026-10-09T10:00:00.000Z';
      const door = tapDoor(['What make is the tap?', retry], { now: () => new Date(at) });
      const file = openedOn('Hello again, can you fix my leaking tap?', at);
      startFromPerson(file, {
        personId: file.parties[0]!.personId,
        viaKey: TEST_KEY,
        viaChannel: 'whatsapp',
        items: [
          {
            kind: 'location',
            ref: 'earlier-job',
            label: 'NG9 2AB',
            status: null,
            at: '2026-08-01T10:00:00.000Z',
          },
        ],
      });
      const result = await door.desk.handleTurn(file, file.turns[0]!);
      const received = door.gate.sent.map((message) => message.body).join(' ');
      expect(result.composerCalls).toBe(2);
      expect(result.delivered).toBe(delivered);
      expect(received).not.toContain('What make is the tap?');
      if (delivered) {
        expect(door.gate.sent.at(-1)!.lines).toContainEqual(
          expect.objectContaining({ kind: 'same_address' }),
        );
        expect(received.match(/\?/g)).toHaveLength(1);
      } else {
        expect(door.gate.sent).toEqual([]);
        expect(result.note).toContain('one thing at a time');
      }
    },
  );

  it('is ready to quote once the job and a full postcode are on the conversation', async () => {
    const door = new StubDoor({
      models: {
        router: ({ n }) => routerReading(n === 1 ? {} : { turnKind: 'answer' }),
        specialist: ({ n }) =>
          n === 1
            ? scopingReading({ facts: [{ key: 'job_type', value: TAP }], answeredSubjects: ['job'] })
            : scopingReading({
                facts: [{ key: 'location', value: 'NG9 2AB' }],
                answeredSubjects: ['postcode'],
              }),
        composer: ({ n }) =>
          composerWrites(
            n === 1 ? "Thanks. What's the postcode for the job?" : 'Thanks, that is all I need for now.',
          ),
      },
    });
    await door.message({ from: DRAMA_PHONE, text: 'My kitchen tap is leaking.' });
    const second = await door.message({ from: DRAMA_PHONE, text: "It's NG9 2AB" });

    expect(second.result.delivered).toBe(true);
    expect(second.file.job.location).toBe('NG9 2AB');
    expect(second.file.stage).toBe('ready');
    expect(door.store.all()).toHaveLength(1);
  });

  it('sends a redelivered turn once: the key at the gate is the turn, not the run', async () => {
    const door = tapDoor([
      "Thanks. What's the postcode for the job?",
      'Thanks, a mixer tap, got it.',
      'Lovely, a mixer it is.',
    ]);
    const { file } = await door.message({ from: DRAMA_PHONE, text: 'My kitchen tap is leaking.' });
    const later = appendTurn(
      file,
      {
        at: new Date(Date.parse(file.turns.at(-1)!.at) + 60_000).toISOString(),
        channel: 'whatsapp',
        direction: 'inbound',
        partyId: file.parties[0]!.personId,
        kind: 'text',
        body: 'It is the mixer tap',
        media: [],
        runId: null,
        approver: null,
      },
      {},
    );
    if (!later.ok) throw new Error(later.reason);
    // The worker dies after the gate said it went and before the conversation was put back: the turn comes again.
    const unsaved = structuredClone(file);
    const first = await door.desk.handleTurn(file, later.value);
    const again = await door.desk.handleTurn(unsaved, unsaved.turns.at(-1)!);
    expect(first.delivered).toBe(true);
    expect(again.runId).not.toBe(first.runId);
    expect(door.gate.sent).toHaveLength(2);
    expect(door.gate.asked.at(-1)!.idempotencyKey).toBe(door.gate.asked.at(-2)!.idempotencyKey);
    expect(again.landedTurnId).toBe(first.landedTurnId);
    // What is on each conversation as said is what the gate actually sent, never the retry's new words.
    expect(file.turns.at(-1)!.body).toBe(door.gate.sent.at(-1)!.body);
    expect(unsaved.turns.at(-1)).toMatchObject({
      id: first.landedTurnId,
      direction: 'outbound',
      body: file.turns.at(-1)!.body,
    });
    const texts = (bubbles: Array<{ text: string }>) => bubbles.map((b) => b.text);
    expect(texts(again.bubbles)).toEqual(texts(first.bubbles));
    expect(unsaved.sends).toHaveLength(file.sends.length);
    expect(texts(unsaved.sends.at(-1)!.bubbles)).toEqual(texts(file.sends.at(-1)!.bubbles));
  });

  it('sends a turn whose first attempt the gate refused, once what refused it has lifted', async () => {
    const door = tapDoor(["Thanks. What's the postcode for the job?"]);
    door.gate.refuseWith = 'person_in_control';
    const { file, turn } = await door.message({ from: DRAMA_PHONE, text: 'My kitchen tap is leaking.' });
    expect(door.gate.sent).toHaveLength(0);
    const retry = structuredClone(file);
    retry.held = [];
    door.gate.refuseWith = null;
    const again = await door.desk.handleTurn(
      retry,
      retry.turns.find((t) => t.id === turn.id)!,
    );
    expect(again.delivered).toBe(true);
    expect(door.gate.sent).toHaveLength(1);
    expect(door.gate.asked[1]!.idempotencyKey).not.toBe(door.gate.asked[0]!.idempotencyKey);
    expect(retry.turns.at(-1)!.body).toBe(door.gate.sent[0]!.body);
  });

  it('sends one run once, and keeps the conversation it answered', async () => {
    const door = tapDoor(["Thanks. What's the postcode for the job?"]);
    const { file } = await door.message({ from: DRAMA_PHONE, text: 'My kitchen tap is leaking.' });
    expect(file.sentRunIds).toHaveLength(1);
    expect(door.conversationOf(DRAMA_PHONE)).toBe(file);
  });
});

describe('what stops a turn before anything is composed', () => {
  it('reads an opt-out keyword with no model call, and holds the conversation', async () => {
    const door = tapDoor(['never written']);
    const { file, result } = await door.message({
      from: DRAMA_PHONE,
      text: 'STOP',
      media: [
        { id: 'stop-photo', kind: 'image', mime: 'image/jpeg', path: null, url: null, description: null },
      ],
    });

    expect(result.decision).toBe('hold');
    expect(door.models.calls).toHaveLength(0);
    expect(door.gate.asked).toHaveLength(0);
    expect(file.held).toHaveLength(1);
    expect(file.held[0]!.reason).toMatch(/customer may have asked to stop/);
    // And it stays silent on the next turn, whatever they write.
    const next = await door.message({ from: DRAMA_PHONE, text: 'Actually, my tap is leaking' });
    expect(next.result.delivered).toBe(false);
    expect(door.models.calls.map((call) => call.role)).toEqual(['router']);
  });

  it('holds a turn the router reads as asking us to stop, and composes nothing', async () => {
    const door = tapDoor(['never written'], {
      models: {
        router: () =>
          routerReading({
            intent: 'stop_messaging',
            communication: { kind: 'all_contact', confidence: 1 },
            asks: [{ intent: 'stop_messaging', words: 'leave me alone' }],
          }),
      },
    });
    const { file, result } = await door.message({ from: DRAMA_PHONE, text: 'Please just leave me alone' });
    expect(result.decision).toBe('hold');
    expect(door.calls('composer')).toBe(0);
    expect(door.gate.asked).toHaveLength(0);
    expect(file.held[0]!.asked).toBe('Please just leave me alone');
  });

  it('classifies consent under human control without calling a specialist or composer', async () => {
    const door = tapDoor(["Thanks. What's the postcode for the job?"]);
    const first = await door.message({ from: DRAMA_PHONE, text: 'My kitchen tap is leaking.' });
    first.file.parties[0]!.control = {
      approver: 'party:00000000-0000-4000-8000-000000000001',
      reason: 'ringing them',
      since: new Date().toISOString(),
    };
    const calls = door.models.calls.length;
    const second = await door.message({
      from: DRAMA_PHONE,
      text: 'NG9 2AB',
      media: [
        {
          id: 'controlled-photo',
          kind: 'image',
          mime: 'image/jpeg',
          path: null,
          url: null,
          description: null,
        },
      ],
    });

    expect(second.result.delivered).toBe(false);
    expect(second.result.note).toMatch(/in control of this customer/);
    expect(door.models.calls.slice(calls).map((call) => call.role)).toEqual(['router']);
    expect(door.gate.sent).toHaveLength(1);
    expect(second.file.held).toHaveLength(0);
  });

  it('reads scope while a person holds the thread, sends nothing, and answers once released (non-negotiable 7)', async () => {
    let held = false;
    const door = tapDoor(["Thanks. What's the postcode for the job?", 'Thanks, noted.'], {
      threadHold: async () => ({ held, by: held ? 'party:00000000-0000-4000-8000-000000000001' : null }),
      // The intake has read the turn for opt-outs and preferences, so nothing reads it here.
      readCommunication: async (_file, turn) => ({
        verdict: { kind: 'none', confidence: 1 },
        sourceTurnIds: [turn.id],
        threshold: 0.9,
      }),
    });
    const first = await door.message({ from: DRAMA_PHONE, text: 'My kitchen tap is leaking.' });
    expect(first.result.delivered).toBe(true);
    held = true;
    const calls = door.models.calls.length;
    const muted = await door.message({ from: DRAMA_PHONE, text: 'NG9 2AB' });
    expect(muted.result.delivered).toBe(false);
    expect(muted.result.note).toMatch(/holds the thread; the agent is muted/);
    expect(door.models.calls.slice(calls).map((call) => call.role)).toEqual(['router']);
    expect(muted.file.held).toHaveLength(0);
    expect((await door.tick(muted.file)).note).toMatch(/holds the thread/);
    expect(door.gate.sent).toHaveLength(1);

    held = false;
    const released = await door.message({ from: DRAMA_PHONE, text: 'Any news?' });
    expect(released.result.delivered).toBe(true);
    expect(door.gate.sent).toHaveLength(2);
  });

  it('lists a turn that is not a customer for a person, and sends nothing', async () => {
    const door = tapDoor(['never written'], {
      models: {
        router: () =>
          routerReading({
            intent: 'not_a_customer',
            party: 'someone_else',
            asks: [{ intent: 'not_a_customer', words: 'your delivery is outside' }],
          }),
      },
    });
    const { file, result } = await door.message({ from: DRAMA_PHONE, text: 'Your delivery is outside' });
    expect(result.delivered).toBe(false);
    expect(door.calls('specialist')).toBe(0);
    expect(door.calls('composer')).toBe(0);
    expect(file.held[0]!.reason).toMatch(/^not_a_customer:/);
  });

  it('holds on top with a page when the reading fails and names an exception nothing re-read', async () => {
    const door = tapDoor(['never written'], {
      readCommunication: async (_file, turn) => ({
        verdict: { kind: 'none', confidence: 1 },
        sourceTurnIds: [turn.id],
        threshold: 0.9,
      }),
      models: {
        // An exception name where an intent belongs: the reading fails its schema and its raw output names one.
        router: () => ({
          continuity: 'continue',
          intent: 'quote_request',
          proposedStage: 'scoping',
          party: 'customer',
          exception: null,
          turnKind: 'question',
          asks: [{ intent: 'date_change', words: '' }],
        }),
      },
    });
    const { file, result } = await door.message({ from: DRAMA_PHONE, text: 'Can we do Thursday instead?' });

    expect(result.decision).toBe('hold');
    expect(door.gate.asked).toHaveLength(0);
    expect(file.held[0]).toMatchObject({ onTop: true });
    expect(file.held[0]!.reason).toMatch(/^router_failed:/);
    expect(door.pages).toHaveLength(1);
    // The page names the conversation and what failed, never the customer's words.
    expect(door.pages[0]!.message).not.toMatch(/Thursday/);
    expect(file.routes[0]!.fallback?.pagedAt).toBeTruthy();
  });
});

describe('the business’s own lines', () => {
  it('answers a complaint with the complaint line alone, holds the item, and calls no composer', async () => {
    const door = tapDoor(['never written'], {
      models: {
        router: () =>
          routerReading({
            intent: 'complaint_refund_trust',
            exception: 'complaint',
            asks: [{ intent: 'complaint_refund_trust', words: 'the shelf you fitted has fallen down' }],
          }),
      },
    });
    const { file, result, received } = await door.message({
      from: DRAMA_PHONE,
      text: 'The shelf you fitted has fallen down, I am not happy',
    });

    expect(door.calls('composer')).toBe(0);
    expect(result.delivered).toBe(true);
    expect(received.join('\n')).toContain(DEFAULT_FIXED_LINES.complaint.split('\n')[0]);
    expect(file.held).toHaveLength(1);
    expect(file.held[0]!.exception).toBe('complaint');
  });

  it('answers gas with the gas line, holds nothing, and tells a person once', async () => {
    const door = tapDoor(['never written'], {
      models: {
        router: () =>
          routerReading({
            intent: 'regulated_work',
            exception: 'regulated',
            asks: [{ intent: 'regulated_work', words: 'service my boiler' }],
          }),
      },
    });
    const { file, result, received } = await door.message({
      from: DRAMA_PHONE,
      text: 'Can you service my gas boiler?',
    });

    expect(result.delivered).toBe(true);
    expect(door.calls('composer')).toBe(0);
    expect(received.join('\n')).toContain(DEFAULT_FIXED_LINES.gas.split('\n')[0]);
    expect(file.held).toHaveLength(0);
    expect(door.notices).toHaveLength(1);
    expect(door.notices[0]).toMatchObject({ kind: 'regulated_work', lineSent: true });
    expect(file.requests).toEqual([
      expect.objectContaining({
        intent: 'regulated_work',
        outcome: 'answered',
        evidenceId: result.landedTurnId,
      }),
    ]);
    expect(file.facts.some((f) => f.key === REGULATED_NOTICE_FACT)).toBe(true);
  });
});

describe('a reply the guards refuse is never sent', () => {
  it('holds a reply that states a figure with no quote line behind it, after its one retry', async () => {
    const door = tapDoor(['That will be £85 all in.', 'It should be about £85.']);
    const { file, result } = await door.message({ from: DRAMA_PHONE, text: 'My kitchen tap is leaking.' });

    expect(result.decision).toBe('hold');
    expect(result.delivered).toBe(false);
    expect(result.composerCalls).toBe(2);
    expect(result.guards.figure.result).toBe('fail');
    expect(door.gate.asked).toHaveLength(0);
    expect(file.turns.some((t) => t.direction === 'outbound')).toBe(false);
    // The refusal is flagged with why (ruling 185), and the item carries the guards' failures.
    expect(file.flags.some((f) => f.kind === 'refused_reply')).toBe(true);
    expect(file.held[0]!.failures.join(' ')).toMatch(/^figure:/);
    expect(runsOf(file)[0]!.decision).toBe('hold');
  });

  it('sends the retry when the retry passes', async () => {
    const door = tapDoor(['That will be £85 all in.', "Thanks. What's the postcode for the job?"]);
    const { result, received } = await door.message({
      from: DRAMA_PHONE,
      text: 'My kitchen tap is leaking.',
    });
    expect(result.delivered).toBe(true);
    expect(result.composerCalls).toBe(2);
    expect(received.join(' ')).not.toMatch(/£/);
  });

  it('cuts a reply that fails only for its length back to its budget, and sends that rather than nothing', async () => {
    const long =
      'What is the postcode for the job? Thanks for getting in touch about the tap. A dripping mixer is usually a worn cartridge. That is a common job and quick to sort. ' +
      'It helps to know the make if you can see one on the body. A photo of the tap would help too if that is easy. ' +
      'It does not need to be a good one. A quick snap of the whole tap is plenty.';
    const door = tapDoor([long, long]);
    const { file, result, received } = await door.message({
      from: DRAMA_PHONE,
      text: 'My kitchen tap is leaking.',
    });

    expect(result.delivered).toBe(true);
    expect(result.composerCalls).toBe(2);
    expect(result.guards.length.result).toBe('pass');
    const went = received.join(' ');
    expect(went.length).toBeLessThan(long.length);
    expect(went).toContain('postcode');
    expect(long.startsWith(went.split(' ').slice(0, 6).join(' '))).toBe(true);
    // What happened is on the flag record, and nothing is held for it.
    expect(file.flags.some((f) => f.kind === 'refused_reply' && f.reason.startsWith('length:'))).toBe(true);
    expect(file.held).toHaveLength(0);
  });

  it('holds the turn when the composer fails, and sends nothing', async () => {
    const door = tapDoor([], { models: { composer: () => ({ error: '529 overloaded' }) } });
    const { file, result } = await door.message({ from: DRAMA_PHONE, text: 'My kitchen tap is leaking.' });
    expect(result.decision).toBe('hold');
    expect(door.gate.asked).toHaveLength(0);
    expect(file.held).toHaveLength(1);
    expect(runsOf(file)[0]!.failures?.map((f) => f.role)).toEqual(['composer']);
  });
});

describe('the gate decides the send', () => {
  it('keeps the same intent key when an uncertain attempt is reviewed again', async () => {
    const door = tapDoor(["Thanks. What's the postcode for the job?"]);
    const keys: string[] = [];
    door.gate.send = async (message) => {
      keys.push(message.idempotencyKey);
      return { outcome: 'unknown', turnId: 'synthetic-uncertain-turn' };
    };
    const { file, turn, result } = await door.message({
      from: DRAMA_PHONE,
      text: 'My kitchen tap is leaking.',
    });
    expect(result.delivered).toBe(false);
    const retry = structuredClone(file);
    retry.held = [];
    const again = await door.desk.handleTurn(
      retry,
      retry.turns.find((item) => item.id === turn.id)!,
    );
    expect(again.delivered).toBe(false);
    expect(keys).toHaveLength(2);
    expect(keys[1]).toBe(keys[0]);
    expect(retry.refusedSends ?? []).toEqual([]);
    expect(retry.turns.some((item) => item.direction === 'outbound')).toBe(false);
  });

  it('keeps nothing on the conversation as sent when the gate refuses, and holds the turn with the reason', async () => {
    const door = tapDoor(["Thanks. What's the postcode for the job?"]);
    door.gate.refuseWith = 'opted_out';
    const { file, result } = await door.message({ from: DRAMA_PHONE, text: 'My kitchen tap is leaking.' });

    expect(door.gate.asked).toHaveLength(1);
    expect(result.delivered).toBe(false);
    expect(file.turns.some((t) => t.direction === 'outbound')).toBe(false);
    expect(file.sends).toHaveLength(0);
    expect(file.held[0]!.reason).toMatch(/send refused: opted_out/);
  });

  it('holds a reply for a shut WhatsApp window rather than sending free text', async () => {
    const door = tapDoor(["Thanks. What's the postcode for the job?"], {
      now: () => new Date('2026-10-06T12:00:00Z'),
    });
    const { file, result } = await door.message({
      from: DRAMA_PHONE,
      text: 'My kitchen tap is leaking.',
      at: '2026-10-04T09:00:00Z',
    });
    expect(result.windowState).toBe('shut');
    expect(door.gate.asked).toHaveLength(0);
    expect(file.held[0]!.reason).toMatch(/window is shut/);
  });
});

describe('a subject for a lane that is not built yet', () => {
  it('is held for a person as its own item, and the rest of the turn is still answered', async () => {
    const door = tapDoor(["Thanks. What's the postcode for the job?"], {
      models: {
        router: () =>
          routerReading({
            asks: [
              { intent: 'quote_request', words: 'my kitchen tap is leaking' },
              { intent: 'general_question', words: 'do you take card' },
            ],
          }),
      },
    });
    const { file, result } = await door.message({
      from: DRAMA_PHONE,
      text: 'My kitchen tap is leaking. Also, do you take card?',
    });

    expect(result.delivered).toBe(true);
    const held = file.held.find((i) => i.reason.startsWith('no_lane:'));
    expect(held?.asked).toMatch(/card/);
    expect(held?.missing.kind).toBe('lane');
  });
});

// ---------------------------------------------------------------- the call offer

function callFirst(overrides: Partial<CallOfferActs> = {}): CallOfferDeps & { acts: CallOfferActs } {
  return {
    enabled: async () => null,
    times: { nowCanRing: async () => true },
    acts: {
      ringNow: async () => ({ ok: false, detail: 'no bridge in the stub' }),
      ...overrides,
    },
  };
}

describe('canonical request dispositions', () => {
  it.each([1, 2])('keeps %s distinct paying requests linked to their existing money holds', async (count) => {
    const words = 'Can I pay in instalments?';
    const door = tapDoor([''], {
      models: {
        router: () =>
          routerReading({
            intent: 'paying',
            exception: 'money',
            turnKind: 'question',
            asks: Array.from({ length: count }, () => ({ intent: 'paying', words })),
          }),
      },
    });
    const first = await door.message({ from: DRAMA_PHONE, text: Array(count).fill(words).join(' ') });
    expect(first.file.requests).toHaveLength(count);
    expect(first.file.held).toHaveLength(count);
    for (const [ordinal, request] of first.file.requests!.entries()) {
      expect(request).toMatchObject({
        id: `request:${first.turn.id}:${ordinal}`,
        outcome: 'human',
        sourceTurnIds: [first.turn.id],
      });
      expect(first.file.held.find((hold) => hold.id === request.evidenceId)).toMatchObject({
        requestId: request.id,
        exception: 'money',
        approver: { kind: 'human', id: 'ben' },
      });
    }
    const ids = first.file.held.map((hold) => hold.id);
    await door.desk.handleTurn(first.file, first.turn);
    expect(first.file.held.map((hold) => hold.id)).toEqual(ids);
  });
});

describe('a discount ask (ruling 277)', () => {
  it.each([
    'Can you do it for £350?',
    'Any discount on that?',
    "That's a bit steep, can you do it cheaper?",
    "It's more than I was hoping. Can you do it for £350?",
  ])(
    'answers %s itself: the price holds, the cheaper dates are named, nothing is held for Ben',
    async (words) => {
      const door = tapDoor(['Thanks for asking.'], {
        models: {
          router: () =>
            routerReading({
              intent: 'paying',
              exception: 'money',
              turnKind: 'question',
              asks: [
                { intent: 'paying', words, priceNegotiation: words.includes('instalments') ? false : true },
              ],
            }),
        },
      });
      const first = await door.message({ from: DRAMA_PHONE, text: words });
      expect(first.file.held.filter((item) => item.exception === 'money')).toEqual([]);
      expect(first.file.requests?.map((request) => request.outcome)).toEqual(['action']);
      // The composer is handed the line to say verbatim; the guards hold it to those words.
      expect(door.gate.sent.flatMap((message) => message.lines ?? [])).toContainEqual(
        expect.objectContaining({ kind: 'discount', text: expect.stringContaining('paying in full') }),
      );
    },
  );

  // Golden 144's Ben-steps-in branch, turn 3, in the batch-5 live re-play (30 Oct 2026): the
  // discount line went over Ben's own £385 offer.
  it.each([
    ['Ben', 'We can meet you halfway at £385 if you can book it in this month.', true],
    ['Ben, naming no figure', 'Leave it with me, I will see what we can do.', false],
  ])(
    'gives a turn that answers an offer %s wrote himself to Ben, never the discount line',
    async (_who, offer, toBen) => {
      const door = tapDoor(['Thanks for asking.'], {
        models: {
          // As the live lane router read turn 3: every ask a price negotiation.
          router: ({ user }) =>
            routerReading({
              intent: 'paying',
              exception: 'money',
              turnKind: 'question',
              asks: user.includes('385 works')
                ? (['paying', 'booking'] as const).map((intent) => ({
                    intent,
                    words: '385 works, how do I book?',
                    priceNegotiation: true,
                  }))
                : [{ intent: 'paying', words: 'Can you do it for £350?', priceNegotiation: true }],
            }),
        },
      });
      const first = await door.message({ from: DRAMA_PHONE, text: 'Can you do it for £350?' });
      const landed = appendTurn(first.file, {
        at: new Date(Date.parse(first.file.turns.at(-1)!.at) + 1000).toISOString(),
        channel: 'whatsapp',
        direction: 'outbound',
        partyId: first.turn.partyId,
        kind: 'text',
        body: offer,
        media: [],
        runId: 'conversations:ben:offer',
        approver: 'party:00000000-0000-4000-8000-000000000001',
      });
      expect(landed.ok).toBe(true);
      door.store.put(first.file);
      const sent = door.gate.sent.length;
      const second = await door.message({ from: DRAMA_PHONE, text: '385 works, how do I book?' });
      const lines = door.gate.sent.slice(sent).flatMap((message) => message.lines ?? []);
      if (toBen) {
        expect(second.result.decision).toBe('hold');
        expect(second.result.delivered).toBe(false);
        expect(door.gate.sent.slice(sent)).toEqual([]);
        expect(second.file.held.filter((item) => item.turnId === second.turn.id)).toEqual([
          expect.objectContaining({
            exception: 'money',
            approver: { kind: 'human', id: 'ben' },
            reason: expect.stringContaining("Ben's own offer"),
          }),
        ]);
        expect(
          second.file.requests?.filter((request) => request.turnId === second.turn.id).map((r) => r.outcome),
        ).toEqual(['human', 'human']);
      } else
        expect(lines).toContainEqual(
          expect.objectContaining({ kind: 'discount', text: expect.stringContaining('paying in full') }),
        );
    },
  );

  it('keeps terms of payment with Ben', async () => {
    const words = 'Can I pay in instalments?';
    const door = tapDoor([''], {
      models: {
        router: () =>
          routerReading({
            intent: 'paying',
            exception: 'money',
            turnKind: 'question',
            asks: [
              { intent: 'paying', words, priceNegotiation: words.includes('instalments') ? false : true },
            ],
          }),
      },
    });
    const first = await door.message({ from: DRAMA_PHONE, text: words });
    expect(first.file.held.filter((item) => item.exception === 'money')).toHaveLength(1);
    expect(door.gate.sent.flatMap((message) => message.lines ?? [])).not.toContainEqual(
      expect.objectContaining({ kind: 'discount' }),
    );
  });
});

describe('the call offer (rulings 250, 258, 259)', () => {
  const NOW = new Date('2026-10-06T14:00:00Z');
  const tick = (() => {
    let t = NOW.getTime();
    return () => new Date((t += 60_000));
  })();

  /** A time for the call as the model reads one: the customer's own words for when. */
  const atTime = (time: string) => ({ answer: 'at_time' as const, time });

  /**
   * A door that scopes the tap job and still has a job detail to ask on every turn. `replies` is how
   * the model reads a reply about a call (`readCallReply`), by the customer's words.
   */
  const offerDoor = (
    opts: ConstructorParameters<typeof StubDoor>[0] = {},
    replies: Parameters<typeof callRepliesRead>[0] = {},
  ) =>
    new StubDoor({
      now: tick,
      callOffer: callFirst(),
      ...opts,
      models: {
        router: callRepliesRead(replies, ({ n }) => routerReading(n === 1 ? {} : { turnKind: 'answer' })),
        specialist: ({ n }) =>
          scopingReading({
            facts: [
              { key: 'job_type', value: TAP },
              ...(n > 1 ? [{ key: 'location', value: 'NG9 2AB' }] : []),
            ],
            assessment: {
              ...boundedScope,
              decision: 'ask_one_question',
              unknowns: [
                {
                  key: n === 1 ? 'tap-type' : 'tap-parts',
                  detail: n === 1 ? 'mixer or two separate taps' : 'whether the replacement is supplied',
                  affects: ['duration'],
                },
              ],
            },
            answeredSubjects: ['job'],
          }),
        composer: ({ n, user }) =>
          composerWrites(
            n === 1
              ? 'Thanks. Is it a mixer tap or two separate taps?'
              : user.includes('- this turn: ask one question')
                ? 'Is the replacement supplied?'
                : 'Thanks for that.',
          ),
        ...opts.models,
      },
    });

  it('keeps a callback beside a discount on the legacy call path', async () => {
    const ringNow = vi.fn(async () => ({ ok: true as const, bridgeId: 'mixed-call' }));
    const door = offerDoor(
      {
        callOffer: {
          ...callFirst({ ringNow }),
          times: { nowCanRing: async () => true },
        },
      },
      { 'Any discount? Can you ring me?': 'now' },
    );
    const first = await door.message({ from: DRAMA_PHONE, text: 'My kitchen tap drips' });
    recordOffer(first.file, { at: NOW, turnId: null, nowOffered: true });
    door.store.put(first.file);
    const result = await door.message({ from: DRAMA_PHONE, text: 'Any discount? Can you ring me?' });
    expect(ringNow).toHaveBeenCalledTimes(1);
    expect(result.received.join(' ')).not.toBe(DEFAULT_FIXED_LINES.discount);
  });

  // HAO-658: after a missed call, "ring me on WhatsApp or a UK mobile" is answered plainly, not as a call time.
  it('answers a request to be rung elsewhere after a missed call without the no-times line', async () => {
    const ringNow = vi.fn(async () => ({ ok: true as const, bridgeId: 'must-not-ring' }));
    const text = 'Can you ring me on whatsapp or a UK mobile';
    const door = offerDoor({ callOffer: callFirst({ ringNow }), now: () => NOW }, { [text]: 'now' });
    const first = await door.message({ from: DRAMA_PHONE, text: 'My kitchen tap drips' });
    const offer = recordOffer(first.file, { at: NOW, turnId: null, nowOffered: true });
    offer.state = 'taken';
    offer.takenAs = 'now';
    offer.bridgeId = 'b1';
    recordCustomerMissed(offer, NOW, 'b1');
    door.store.put(first.file);
    const result = await door.message({ from: DRAMA_PHONE, text });
    expect(ringNow).not.toHaveBeenCalled();
    expect(result.received).toContain(CALL_ELSEWHERE_LINE);
    expect(result.received).not.toContain(CALL_IN_CHAT_LINE);
  });

  // HAO-952 part 7: after a call that did not connect, the reopened offer has "ring now" cleared, so a
  // plain yes used to get the no-times line. The missed call says what the yes means: ring again.
  it('rings again on a plain yes after a missed call, with no no-times line', async () => {
    const ringNow = vi.fn(async () => ({ ok: true as const, bridgeId: 'b2' }));
    const door = offerDoor({ callOffer: callFirst({ ringNow }), now: () => NOW }, { 'Yes please': 'now' });
    const first = await door.message({ from: DRAMA_PHONE, text: 'My kitchen tap drips' });
    const offer = recordOffer(first.file, { at: NOW, turnId: null, nowOffered: true });
    offer.state = 'taken';
    offer.takenAs = 'now';
    offer.bridgeId = 'b1';
    recordCustomerMissed(offer, NOW, 'b1');
    door.store.put(first.file);
    const result = await door.message({ from: DRAMA_PHONE, text: 'Yes please' });
    expect(ringNow).toHaveBeenCalledTimes(1);
    expect(result.received).not.toContain(CALL_IN_CHAT_LINE);
  });

  // HAO-952 part 7: "we don't book times" is said once, and only to a customer who names a time.
  it('says the no-times line once, and owes the callback when no time was named', async () => {
    const ringNow = vi.fn(async () => ({ ok: true as const, bridgeId: 'must-not-ring' }));
    const door = offerDoor(
      { callOffer: callFirst({ ringNow }), now: () => NOW },
      { 'Yes, at 3pm': atTime('at 3pm'), 'Yes, at 5pm': atTime('at 5pm') },
    );
    await door.message({ from: DRAMA_PHONE, text: 'My kitchen tap is leaking.' });
    await door.message({ from: DRAMA_PHONE, text: "It's a mixer, dripping from the spout" });
    const first = await door.message({ from: DRAMA_PHONE, text: 'Yes, at 3pm' });
    expect(first.received).toContain(CALL_IN_CHAT_LINE);
    expect(first.file.callbackOwedAt).toBeUndefined();
    const again = await door.message({ from: DRAMA_PHONE, text: 'Yes, at 5pm' });
    expect(again.received).not.toContain(CALL_IN_CHAT_LINE);
  });

  // The captain unticked callbacks as a reason to hold for Ben (5 Dec 2026): no call time is booked.
  it.each(['2', 'the second one', 'tomorrow at 2pm', 'Wednesday at 2pm'])(
    'carries on in the chat on call time %s, booking nothing, with no card for a person',
    async (text) => {
      const ringNow = vi.fn(async () => ({ ok: true as const, bridgeId: 'must-not-ring' }));
      const door = offerDoor({ callOffer: callFirst({ ringNow }), now: () => NOW }, { [text]: atTime(text) });
      await door.message({ from: DRAMA_PHONE, text: 'My kitchen tap is leaking.' });
      await door.message({ from: DRAMA_PHONE, text: "It's a mixer, dripping from the spout" });
      const third = await door.message({ from: DRAMA_PHONE, text });
      expect(ringNow).not.toHaveBeenCalled();
      expect(third.received).toContain(CALL_IN_CHAT_LINE);
      expect(third.file.callOffer).toMatchObject({ state: 'declined', takenAs: null });
      expect(third.file.held.some((item) => item.exception === 'callback')).toBe(false);
      expect(third.file.requests!.filter((request) => request.turnId === third.turn.id)).toEqual([
        expect.objectContaining({ intent: 'quote_request', outcome: 'unresolved', evidenceId: null }),
      ]);
    },
  );

  it('asks for basic where before offering the call', async () => {
    const door = offerDoor();
    const { file, received } = await door.message({ from: DRAMA_PHONE, text: 'My kitchen tap is leaking.' });
    expect(file.callOffer ?? null).toBeNull();
    expect(received.join(' ')).not.toMatch(/call/i);
  });

  it('is made once the job is described, without waiting for Scoping to run out of questions', async () => {
    const door = offerDoor();
    await door.message({ from: DRAMA_PHONE, text: 'My kitchen tap is leaking.' });
    const second = await door.message({ from: DRAMA_PHONE, text: "It's a mixer, dripping from the spout" });

    expect(second.result.delivered).toBe(true);
    expect(second.received.join('\n')).toMatch(/Fancy a quick call\?/);
    expect(second.file.callOffer).toMatchObject({ state: 'offered', nowOffered: true });
    expect(second.file.callOffer!.offeredTurnId).toBe(second.result.landedTurnId);
    // The offer is this turn's one question: the postcode is not asked beside it.
    expect(second.file.ledger.find((l) => l.subject === 'postcode')?.askedAt ?? null).toBeNull();
  });

  it.each([true, false])(
    'does not offer a call when the price request precedes the postcode (%s)',
    async (sameTurn) => {
      const door = offerDoor();
      await door.message({
        from: DRAMA_PHONE,
        text: sameTurn ? 'My kitchen tap is dripping.' : 'Can I get a quote for my dripping kitchen tap?',
      });
      const second = await door.message({
        from: DRAMA_PHONE,
        text: sameTurn ? 'NG9 2AB, just need a price please.' : 'NG9 2AB',
      });
      expect(second.result.delivered).toBe(true);
      expect(second.file.callOffer ?? null).toBeNull();
      expect(second.received.join(' ')).not.toMatch(/give you a call|ring you/i);
    },
  );

  it('keeps a price-to request on the text path when the postcode follows', async () => {
    const door = offerDoor();
    await door.message({ from: DRAMA_PHONE, text: 'Price to remove a TV bracket please?' });
    const next = await door.message({ from: DRAMA_PHONE, text: 'NG3 3EG' });
    expect(next.result.delivered).toBe(true);
    expect(next.file.callOffer ?? null).toBeNull();
    expect(next.received.join(' ')).not.toMatch(/give you a call|ring you/i);
  });

  it('does not retain a money hold while a price-to enquiry awaits its postcode', async () => {
    const door = offerDoor({
      models: {
        router: ({ n }) => routerReading(n === 1 ? { exception: 'money' } : { turnKind: 'answer' }),
      },
    });
    const first = await door.message({
      from: DRAMA_PHONE,
      text: 'Price to remove a TV bracket please?',
    });
    expect(first.file.held.filter((item) => item.exception === 'money')).toEqual([]);
    const next = await door.message({ from: DRAMA_PHONE, text: 'NG3 3EG' });
    expect(next.file.held.filter((item) => item.exception === 'money')).toEqual([]);
    expect(next.file.callOffer ?? null).toBeNull();
  });

  // The captain's accepted rules (26 Oct 2026): a customer who asks for a call is always rung; job
  // information alone is never a callback request; only a stated time or a real deferral in the
  // consenting sentence holds the ring back. The model's reading of each is scripted.
  it.each([
    ['Yes please', null, 'ring'],
    ['Yes please. The leak started this afternoon.', 'now', 'ring'],
    ['Yes please. It began an hour ago.', 'now', 'ring'],
    ['Give me a buzz. Found the stopcock', 'now', 'ring'],
    ['Yes ring me, I switched it off before messaging', 'now', 'ring'],
    ['Yes please. Tomorrow would be better', atTime('Tomorrow'), 'chat'],
    ['Yes please. At 3pm if possible.', atTime('At 3pm'), 'chat'],
    ["Yes please. In five minutes since I'm at work.", { answer: 'later', time: 'In five minutes' }, 'chat'],
    ['Yes ring me after I finish dinner', { answer: 'later', time: 'after I finish dinner' }, 'chat'],
    ["Yes please, it's not a good time", 'later', 'chat'],
    ['The leak is around the base', 'not_an_answer', 'scope'],
    ['This is a mixer tap', 'not_an_answer', 'scope'],
  ] as const)('acts on the reading of a reply to an ordinary offer: %s', async (text, reading, outcome) => {
    const ringNow = vi.fn(async () => ({ ok: true as const, bridgeId: 'timing-bridge' }));
    const door = offerDoor(
      { now: () => NOW, callOffer: callFirst({ ringNow }) },
      reading ? { [text]: reading } : {},
    );
    await door.message({ from: DRAMA_PHONE, text: 'My kitchen tap is leaking.' });
    const offered = await door.message({ from: DRAMA_PHONE, text: "It's a mixer, dripping from the spout" });
    expect(offered.file.callOffer?.state).toBe('offered');
    const answer = await door.message({ from: DRAMA_PHONE, text });
    const said = answer.received.join(' ');
    const callback = answer.file.held.some((item) => item.exception === 'callback');
    expect(ringNow).toHaveBeenCalledTimes(outcome === 'ring' ? 1 : 0);
    // A call put off books nothing and is nobody's card: the chat carries on (the captain, 5 Dec 2026).
    expect(callback).toBe(false);
    expect(said.includes(DEFAULT_FIXED_LINES.callback_to_ben)).toBe(false);
    expect(said.includes(CALL_IN_CHAT_LINE)).toBe(outcome === 'chat');
    // Only a customer's own no marks the offer refused; asking for a call later does not (the ring list reads it).
    expect(answer.file.callOffer?.refused).toBeUndefined();
    // Job information goes on to scoping: the legacy lane leaves the offer standing and scopes the turn.
    if (outcome === 'scope') {
      expect(answer.file.callOffer?.state).toBe('offered');
      expect(said).toMatch(/Is the replacement supplied\?|Thanks for that/);
    }
  });

  it('marks the offer refused when the customer says no to the call, and not when they carry on', async () => {
    const door = offerDoor({ now: () => NOW, callOffer: callFirst({}) }, { 'No thanks': 'declined' });
    await door.message({ from: DRAMA_PHONE, text: 'My kitchen tap is leaking.' });
    await door.message({ from: DRAMA_PHONE, text: "It's a mixer, dripping from the spout" });
    const said = await door.message({ from: DRAMA_PHONE, text: 'No thanks' });
    expect(said.file.callOffer).toMatchObject({ state: 'declined', refused: true });
    const carried = offerDoor(
      { now: () => NOW, callOffer: callFirst({}) },
      { "Yes please, it's not a good time": 'later' },
    );
    await carried.message({ from: DRAMA_PHONE, text: 'My kitchen tap is leaking.' });
    await carried.message({ from: DRAMA_PHONE, text: "It's a mixer, dripping from the spout" });
    const left = await carried.message({ from: DRAMA_PHONE, text: "Yes please, it's not a good time" });
    expect(left.file.callOffer?.state).toBe('declined');
    expect(left.file.callOffer?.refused).toBeUndefined();
  });

  it('clears the refusal when a customer who said no later asks for a call', async () => {
    const door = offerDoor(
      { now: () => NOW, callOffer: callFirst({}) },
      { 'No thanks': 'declined', 'Could you ring me tomorrow?': atTime('tomorrow') },
    );
    await door.message({ from: DRAMA_PHONE, text: 'My kitchen tap is leaking.' });
    await door.message({ from: DRAMA_PHONE, text: "It's a mixer, dripping from the spout" });
    const said = await door.message({ from: DRAMA_PHONE, text: 'No thanks' });
    expect(said.file.callOffer?.refused).toBe(true);
    const asked = await door.message({ from: DRAMA_PHONE, text: 'Could you ring me tomorrow?' });
    expect(asked.file.callOffer?.refused).toBeUndefined();
  });

  it('offers a gas emergency the call and waits for consent on the legacy lane', async () => {
    const ringNow = vi.fn(async () => ({ ok: true as const, bridgeId: 'gas-bridge' }));
    const door = offerDoor({ callOffer: callFirst({ ringNow }) });
    const offered = await door.message({ from: DRAMA_PHONE, text: 'I can smell gas in the kitchen' });
    expect(offered.received.join(' ')).toContain(SAFETY_LINES.gas);
    expect(offered.file.callOffer).toMatchObject({ state: 'offered', emergency: true });
    expect(ringNow).not.toHaveBeenCalled();
    const accepted = await door.message({ from: DRAMA_PHONE, text: 'Yes please' });
    expect(ringNow).toHaveBeenCalledTimes(1);
    expect(accepted.file.callOffer).toMatchObject({ state: 'taken', bridgeId: 'gas-bridge' });
  });

  it('gives electrical safety advice after the quote when a customer requests a callback', async () => {
    const door = offerDoor();
    const first = await door.message({
      from: DRAMA_PHONE,
      text: 'Price to remove a TV bracket please?',
    });
    first.file.stage = 'quoted';
    first.file.job.quoteRef = 'test-quote';
    const next = await door.message({
      from: DRAMA_PHONE,
      text: 'Can you call me? There is a burnt socket sparking.',
    });
    expect(next.received.join(' ')).toContain(SAFETY_LINES.electrical);
    expect(next.received).toContain(EMERGENCY_UNBRIDGED_LINE);
    // The owner's approved plan: an emergency is noted for Ben, with no callback card. This
    // desk can write no note, so the note is its one held item.
    expect(next.file.held.map((item) => [item.exception, item.reason])).toEqual([
      [null, 'emergency (electrical): the safety advice sent'],
    ]);
  });

  it.each([
    ['a stopcock the file holds', 'Behind the washing machine', true],
    // checkCommitment reads the sentence's words, so the line goes without it.
    ['words a guard refuses (a warranty)', 'Under the stairs, by the boiler warranty', false],
  ])(
    "follows a flood's water line in the emergency turn with the tenant's own stopcock, or goes without it: %s",
    async (_name, where, named) => {
      const door = offerDoor();
      const first = await door.message({ from: DRAMA_PHONE, text: 'Price to remove a TV bracket please?' });
      first.file.homes = [
        {
          propertyId: 'home-1',
          address: '1 Example Road',
          postcode: 'NG9 2AB',
          repairs: [],
          file: {
            places: [{ thing: HOME_PLACE_WORDS.stopcock, where, note: '' }],
            inventory: [],
            inventoryTotal: 0,
          },
        },
      ];
      const next = await door.message({
        from: DRAMA_PHONE,
        text: 'Water is pouring through my ceiling and I cannot stop it',
      });
      const said = next.received.join(' ');
      expect(said).toContain(SAFETY_LINES.water);
      if (named)
        expect(said).toContain(
          `${SAFETY_LINES.water} Our file for your home has the stopcock at: "${where}".`,
        );
      else expect(said).not.toContain('Our file for your home');
    },
  );

  describe('the fixed line an emergency gets (the safety return and the router escalation)', () => {
    const homeWith = (where: string) => [
      {
        propertyId: 'home-1',
        address: '1 Example Road',
        postcode: 'NG9 2AB',
        repairs: [],
        file: {
          places: [{ thing: HOME_PLACE_WORDS.stopcock, where, note: '' }],
          inventory: [],
          inventoryTotal: 0,
        },
      },
    ];
    const fileWith = (homes?: ReturnType<typeof homeWith>) => ({ homes }) as unknown as CaseFile;

    it('follows a flood line with the home stopcock, keeping the unchanged line to fall back on', () => {
      const said = emergencyLineFor(fileWith(homeWith('Behind the washing machine')), 'water', 'whatsapp');
      expect(said.line.text).toBe(
        `${SAFETY_LINES.water}\n\nOur file for your home has the stopcock at: "Behind the washing machine".`,
      );
      expect(said.beside.map((line) => line.text)).toEqual([SAFETY_LINES.water]);
      expect(said.plain?.text).toBe(SAFETY_LINES.water);
    });

    it.each([
      ['a flood with no home on file', fileWith(), 'water', 'whatsapp'],
      [
        'a flood where the words carry a figure',
        fileWith(homeWith('Flat 2, call 07700 900123')),
        'water',
        'whatsapp',
      ],
      [
        'a flood reported through the web form',
        fileWith(homeWith('Behind the washing machine')),
        'water',
        'form',
      ],
      [
        'a gas smell, whatever the file holds',
        fileWith(homeWith('Behind the washing machine')),
        'gas',
        'whatsapp',
      ],
    ] as const)('is the unchanged safety line alone for %s', (_name, file, kind, channel) => {
      const said = emergencyLineFor(file, kind, channel);
      expect(said.line.text).toBe(SAFETY_LINES[kind]);
      expect(said.beside).toEqual([]);
      expect(said.plain).toBeUndefined();
    });
  });

  it.each(['Just need a price please.', 'Price to remove a TV bracket please?'])(
    'treats a price request with the basic facts as choosing text after a standing call offer: %s',
    async (request) => {
      const door = offerDoor();
      await door.message({ from: DRAMA_PHONE, text: 'My kitchen tap is dripping.' });
      const offered = await door.message({ from: DRAMA_PHONE, text: 'NG9 2AB' });
      expect(offered.file.callOffer?.state).toBe('offered');
      const next = await door.message({ from: DRAMA_PHONE, text: request });
      expect(next.file.callOffer?.state).toBe('declined');
      // A price request in place of an answer is carrying on in text, not a no.
      expect(next.file.callOffer?.refused).toBeUndefined();
      expect(next.received.join(' ')).not.toMatch(/give you a call|ring you/i);
    },
  );

  it('can take a requested call after choosing the price path', async () => {
    const rings: string[] = [];
    const offer = {
      ...callFirst({
        ringNow: async () => {
          rings.push('rung');
          return { ok: true, bridgeId: 'bridge' };
        },
      }),
      times: { nowCanRing: async () => true },
    };
    const door = offerDoor({ callOffer: offer });
    await door.message({ from: DRAMA_PHONE, text: 'Just need a price for my dripping kitchen tap.' });
    const scoped = await door.message({ from: DRAMA_PHONE, text: 'NG9 2AB' });
    expect(scoped.file.callOffer ?? null).toBeNull();
    const requested = await door.message({ from: DRAMA_PHONE, text: 'Could you call me?' });
    expect(requested.file.callOffer?.state).toBe('offered');
    expect(
      requested.file
        .requests!.filter((request) => request.turnId === requested.turn.id)
        .some((request) => request.outcome === 'action'),
    ).toBe(false);
    const accepted = await door.message({ from: DRAMA_PHONE, text: 'Now please' });
    expect(rings).toEqual(['rung']);
    expect(accepted.file.callOffer).toMatchObject({ state: 'taken', takenAs: 'now' });
    expect(accepted.file.requests!.filter((request) => request.turnId === accepted.turn.id)).toEqual([
      expect.objectContaining({ intent: 'quote_request', outcome: 'human', evidenceId: expect.any(String) }),
    ]);
  });

  it.each(['offered', 'declined', 'taken'] as const)(
    'bridges an emergency after a %s call offer without losing its history',
    async (state) => {
      const rings: string[] = [];
      const options: unknown[] = [];
      const door = offerDoor({
        callOffer: callFirst({
          ringNow: async (_file, key, option) => {
            rings.push(key);
            options.push(option);
            return { ok: true, bridgeId: 'emergency-bridge' };
          },
        }),
      });
      await door.message({ from: DRAMA_PHONE, text: 'My kitchen tap is leaking.' });
      const second = await door.message({ from: DRAMA_PHONE, text: "It's a mixer, dripping from the spout" });
      const offer = second.file.callOffer!;
      offer.state = state;
      const history = [...offer.history];
      const offered = await door.message({
        from: DRAMA_PHONE,
        text: 'The flooding is not stopping',
      });

      expect(rings).toHaveLength(0);
      expect(offered.file.callOffer).toMatchObject({ state: 'offered', emergency: true });
      const third = await door.message({ from: DRAMA_PHONE, text: 'Yes please' });
      expect(rings).toHaveLength(1);
      // An emergency rings at once, with no heads-up wait; the stored offer is not what says so.
      expect(options).toEqual([{ emergency: true }]);
      expect(third.file.callOffer).toBe(offer);
      expect(third.file.callOffer).toMatchObject({
        state: 'taken',
        takenAs: 'now',
        bridgeId: 'emergency-bridge',
      });
      expect(offer.history.slice(0, history.length)).toEqual(history);
      expect(third.result.delivered).toBe(true);
      expect(offered.received.join(' ')).toMatch(/stopcock/);
      expect(third.result.note).toContain('emergency bridged to Ben');
    },
  );

  it('offers a ceiling water leak the call, then bridges on consent', async () => {
    const rings: string[] = [];
    const door = offerDoor({
      callOffer: callFirst({
        ringNow: async (_file, key) => {
          rings.push(key);
          return { ok: true, bridgeId: 'ceiling-leak-bridge' };
        },
      }),
    });
    const offered = await door.message({
      from: DRAMA_PHONE,
      text: 'Water is leaking through my ceiling and I cannot stop it',
    });

    expect(rings).toHaveLength(0);
    const { file, result } = await door.message({ from: DRAMA_PHONE, text: 'Yes please' });
    expect(rings).toHaveLength(1);
    expect(file.callOffer).toMatchObject({
      state: 'taken',
      takenAs: 'now',
      bridgeId: 'ceiling-leak-bridge',
    });
    expect(result.delivered).toBe(true);
    expect(result.note).toContain('emergency bridged to Ben');
    expect(offered.received.join(' ')).toMatch(/stopcock/);
    expect(
      file
        .requests!.filter((request) => request.intent === 'quote_request')
        .every((request) => request.evidenceId !== 'ceiling-leak-bridge'),
    ).toBe(true);
  });

  // The captain unticked callbacks as a reason to hold for Ben (5 Dec 2026).
  it('carries on in the chat, with no callback card, after a standing offer when Ben cannot be bridged', async () => {
    const door = offerDoor();
    await door.message({ from: DRAMA_PHONE, text: 'My kitchen tap is leaking.' });
    const second = await door.message({ from: DRAMA_PHONE, text: "It's a mixer, dripping from the spout" });
    const offer = second.file.callOffer!;
    const third = await door.message({
      from: DRAMA_PHONE,
      text: 'Water is pouring out and I cannot stop it.',
    });

    expect(third.file.callOffer).toBe(offer);
    expect(
      third.file
        .requests!.filter((request) => request.turnId === third.turn.id)
        .some((request) => request.outcome === 'action'),
    ).toBe(false);
    expect(offer.state).toBe('offered');
    expect(third.received.join(' ')).toMatch(/stopcock/);
    const accepted = await door.message({ from: DRAMA_PHONE, text: 'Yes please' });
    expect(accepted.received).toContain(EMERGENCY_UNBRIDGED_LINE);
    expect(accepted.file.held.map((item) => item.id)).toEqual(third.file.held.map((item) => item.id));
  });

  it('waits while the customer is still listing what they want done', async () => {
    const door = offerDoor({
      models: {
        router: ({ n }) => routerReading(n === 1 ? {} : { continuity: 'further_job', turnKind: 'enquiry' }),
      },
    });
    await door.message({ from: DRAMA_PHONE, text: 'My kitchen tap is leaking.' });
    const second = await door.message({ from: DRAMA_PHONE, text: 'Also the bathroom door sticks' });
    expect(second.file.callOffer ?? null).toBeNull();
    expect(second.received.join(' ')).not.toMatch(/quick call/i);
  });

  it('is never made to a customer who has already rung', async () => {
    const door = offerDoor({
      models: {
        specialist: () =>
          scopingReading({
            facts: [
              { key: 'job_type', value: TAP },
              { key: 'already_rung', value: 'true' },
            ],
            answeredSubjects: ['job'],
          }),
      },
    });
    await door.message({ from: DRAMA_SECOND_PHONE, text: 'I rang earlier about my leaking kitchen tap.' });
    const second = await door.message({
      from: DRAMA_SECOND_PHONE,
      text: "It's a mixer, dripping from the spout",
    });
    expect(second.file.parties[0]!.alreadyRung).toBe(true);
    expect(second.file.callOffer ?? null).toBeNull();
  });

  it('attributes the call receipt to its offered source', async () => {
    const door = offerDoor({
      now: () => NOW,
      callOffer: {
        ...callFirst({ ringNow: async () => ({ ok: true, bridgeId: 'bridge' }) }),
        times: { nowCanRing: async () => true },
      },
      models: {
        router: callRepliesRead({ 'Could you call me?': 'now', 'Now please': 'now' }, ({ n }) =>
          routerReading(
            n === 1
              ? {
                  intent: 'quote_request',
                  exception: 'callback',
                  asks: [{ intent: 'asking_for_call', words: 'Could you call me?' }],
                }
              : { turnKind: 'answer' },
          ),
        ),
      },
    });
    const first = await door.message({ from: DRAMA_PHONE, text: 'Could you call me?' });
    const origin = first.file.requests!.find((request) => request.intent === 'asking_for_call')!;
    expect(origin.outcome).not.toBe('action');
    const next = await door.message({ from: DRAMA_PHONE, text: 'Now please' });
    expect(origin).toMatchObject({ outcome: 'action', evidenceId: 'bridge' });
    expect(
      next.file
        .requests!.filter(
          (request) => request.turnId === next.turn.id && request.intent !== 'asking_for_call',
        )
        .every((request) => request.outcome !== 'action'),
    ).toBe(true);
  });

  it('is made at ready while the quote request waits for the Quoting lane, once the job is described (ruling 258)', async () => {
    const door = offerDoor({
      models: {
        specialist: () =>
          scopingReading({
            facts: [
              { key: 'job_type', value: 'dripping kitchen mixer tap' },
              { key: 'location', value: 'NG7 2RD' },
            ],
            answeredSubjects: ['job', 'postcode'],
          }),
        composer: ({ n }) =>
          composerWrites(n === 1 ? 'Thanks, that is all I need for now.' : 'Thanks for that.'),
      },
    });
    const first = await door.message({ from: DRAMA_PHONE, text: 'Dripping kitchen mixer tap, NG7 2RD' });
    expect(first.file.stage).toBe('ready');
    expect(first.file.callOffer).toMatchObject({ state: 'offered' });
    const second = await door.message({ from: DRAMA_PHONE, text: "It's the spout dripping" });

    expect(second.file.held.some((i) => i.reason.startsWith('no_lane: the quoting lane'))).toBe(true);
    expect(first.received.join('\n')).toMatch(/Fancy a quick call\?/);
    expect(second.file.callOffer).toMatchObject({ state: 'offered' });
  });

  it('at ready, is still never made to a customer who has already rung (ruling 259)', async () => {
    const door = offerDoor({
      models: {
        specialist: () =>
          scopingReading({
            facts: [
              { key: 'job_type', value: 'dripping kitchen mixer tap' },
              { key: 'location', value: 'NG7 2RD' },
              { key: 'already_rung', value: 'true' },
            ],
            answeredSubjects: ['job', 'postcode'],
          }),
        composer: () => composerWrites('Thanks for that.'),
      },
    });
    await door.message({
      from: DRAMA_SECOND_PHONE,
      text: 'I rang earlier: dripping kitchen mixer tap, NG7 2RD',
    });
    const second = await door.message({ from: DRAMA_SECOND_PHONE, text: "It's the spout dripping" });
    expect(second.file.stage).toBe('ready');
    expect(second.file.callOffer ?? null).toBeNull();
    expect(second.received.join(' ')).not.toMatch(/quick call/i);
  });

  it('records the reply that went and its offer, when the redelivered attempt reads the turn differently', async () => {
    const door = offerDoor({
      models: {
        // The redelivered attempt reads the turn as a further job, so it would make no offer of its own.
        router: ({ n }) =>
          routerReading(
            n === 1
              ? {}
              : n === 2
                ? { turnKind: 'answer' }
                : { continuity: 'further_job', turnKind: 'enquiry' },
          ),
        composer: ({ n }) =>
          composerWrites(
            n === 1
              ? 'Thanks. Is it a mixer tap or two separate taps?'
              : n === 2
                ? 'Thanks for that.'
                : 'Got it. Which other job is it?',
          ),
      },
    });
    const { file } = await door.message({ from: DRAMA_PHONE, text: 'My kitchen tap is leaking.' });
    const second = appendTurn(
      file,
      {
        at: tick().toISOString(),
        channel: 'whatsapp',
        direction: 'inbound',
        partyId: file.parties[0]!.personId,
        kind: 'text',
        body: "It's a mixer, dripping from the spout",
        media: [],
        runId: null,
        approver: null,
      },
      {},
    );
    if (!second.ok) throw new Error(second.reason);
    const unsaved = structuredClone(file);
    const first = await door.desk.handleTurn(file, second.value);
    const again = await door.desk.handleTurn(unsaved, unsaved.turns.at(-1)!);

    expect(again.landedTurnId).toBe(first.landedTurnId);
    expect(door.gate.sent.filter((m) => m.lines.some((l) => l.kind === 'call_offer'))).toHaveLength(1);
    expect(unsaved.turns.at(-1)!.body).toBe(file.turns.at(-1)!.body);
    expect(unsaved.turns.at(-1)!.body).not.toMatch(/Which other job/);
    expect(unsaved.callOffer).toMatchObject({
      state: 'offered',
      offeredTurnId: first.landedTurnId,
      nowOffered: true,
    });
    const asks = (f: typeof file) => f.ledger.map((l) => [l.subject, l.askCount]);
    expect(asks(unsaved)).toEqual(asks(file));
  });

  it('keeps the offer on a redelivered turn whose earlier attempt carried it, and offers it once (ruling 258)', async () => {
    const door = offerDoor();
    const { file } = await door.message({ from: DRAMA_PHONE, text: 'My kitchen tap is leaking.' });
    const second = appendTurn(
      file,
      {
        at: tick().toISOString(),
        channel: 'whatsapp',
        direction: 'inbound',
        partyId: file.parties[0]!.personId,
        kind: 'text',
        body: "It's a mixer, dripping from the spout",
        media: [],
        runId: null,
        approver: null,
      },
      {},
    );
    if (!second.ok) throw new Error(second.reason);
    const unsaved = structuredClone(file);
    const first = await door.desk.handleTurn(file, second.value);
    await door.desk.handleTurn(unsaved, unsaved.turns.at(-1)!);

    expect(door.gate.sent.filter((m) => m.lines.some((l) => l.kind === 'call_offer'))).toHaveLength(1);
    expect(unsaved.callOffer).toMatchObject({ state: 'offered', offeredTurnId: first.landedTurnId });
    expect(unsaved.turns.at(-1)!.body).toMatch(/Fancy a quick call\?/);
  });

  it("records a redelivered reply as gone, and its offer as made, when the gate's duplicate carries no words or lines", async () => {
    const door = offerDoor();
    // The comms gate's own answer to a retried send: the turn, the channel and the delivery, nothing more.
    const send = door.gate.send.bind(door.gate);
    door.gate.send = async (m) => {
      const r = await send(m);
      return r.outcome === 'sent' && r.duplicate
        ? ({
            outcome: 'sent',
            turnId: r.turnId,
            channel: r.channel,
            duplicate: true,
            deliveryId: 'del_1',
          } as GateResult)
        : r;
    };
    const { file } = await door.message({ from: DRAMA_PHONE, text: 'My kitchen tap is leaking.' });
    const second = appendTurn(
      file,
      {
        at: tick().toISOString(),
        channel: 'whatsapp',
        direction: 'inbound',
        partyId: file.parties[0]!.personId,
        kind: 'text',
        body: "It's a mixer, dripping from the spout",
        media: [],
        runId: null,
        approver: null,
      },
      {},
    );
    if (!second.ok) throw new Error(second.reason);
    const unsaved = structuredClone(file);
    const first = await door.desk.handleTurn(file, second.value);
    const again = await door.desk.handleTurn(unsaved, unsaved.turns.at(-1)!);

    expect(again.delivered).toBe(true);
    expect(door.gate.sent).toHaveLength(2);
    expect(unsaved.turns.at(-1)).toMatchObject({ id: first.landedTurnId, direction: 'outbound', body: '' });
    expect(unsaved.sends).toHaveLength(file.sends.length);
    expect(unsaved.callOffer).toMatchObject({ state: 'offered', offeredTurnId: first.landedTurnId });
  });

  it('sends gas safety advice beside the answer to a call asked for later, which books nothing', async () => {
    const door = offerDoor(
      {
        now: () => NOW,
        models: {
          composer: ({ n, user }) =>
            /smell gas/.test(user)
              ? { error: 'the composer is down' }
              : composerWrites(
                  n === 1 ? 'Thanks. Is it a mixer tap or two separate taps?' : 'Thanks for that.',
                ),
        },
      },
      { 'Could you call me on Friday instead? Also I can smell gas': atTime('Friday') },
    );
    await door.message({ from: DRAMA_PHONE, text: 'My kitchen tap is leaking.' });
    await door.message({ from: DRAMA_PHONE, text: "It's a mixer, dripping from the spout" });
    const third = await door.message({
      from: DRAMA_PHONE,
      text: 'Could you call me on Friday instead? Also I can smell gas',
    });

    expect(third.received.join(' ')).toContain(SAFETY_LINES.gas);
    expect(third.file.callOffer?.state).toBe('declined');
    expect(third.received.join(' ')).not.toContain(DEFAULT_FIXED_LINES.callback_to_ben);
    expect(third.received).toContain(CALL_IN_CHAT_LINE);
    // This desk can write no note, so the emergency's is held for him instead; the call time itself is
    // held for nobody.
    expect(third.file.held.map((i) => i.reason)).toEqual(['emergency (gas): the safety advice sent']);
  });

  it('nudges once however often the clock pass is retried', async () => {
    let t = NOW.getTime();
    const door = offerDoor({ now: () => new Date((t += 60_000)) });
    await door.message({ from: DRAMA_PHONE, text: 'My kitchen tap is leaking.' });
    const { file } = await door.message({ from: DRAMA_PHONE, text: "It's a mixer, dripping from the spout" });
    expect(file.callOffer).toMatchObject({ state: 'offered' });
    t += 3 * 60 * 60_000;
    const unsaved = structuredClone(file);
    const first = await door.desk.clockPass(file);
    const again = await door.desk.clockPass(unsaved);
    expect(first.delivered).toBe(true);
    expect(again.delivered).toBe(true);
    const nudges = door.gate.asked.slice(-2);
    expect(nudges[0]!.idempotencyKey).toBe(nudges[1]!.idempotencyKey);
    expect(door.gate.sent.filter((m) => m.idempotencyKey === nudges[0]!.idempotencyKey)).toHaveLength(1);
  });

  it('is not made at all when call-first is not wired', async () => {
    const door = offerDoor({ callOffer: undefined });
    await door.message({ from: DRAMA_PHONE, text: 'My kitchen tap is leaking.' });
    const second = await door.message({ from: DRAMA_PHONE, text: "It's a mixer, dripping from the spout" });
    expect(second.file.callOffer ?? null).toBeNull();
  });
});

describe('a subject already held under its exception', () => {
  it('is one item, not two, when the lane it would have gone to is not built either', async () => {
    const door = tapDoor(["Thanks. What's the postcode for the job?"], {
      models: {
        router: () =>
          routerReading({
            exception: 'callback',
            asks: [
              { intent: 'quote_request', words: 'my kitchen tap is leaking' },
              { intent: 'asking_for_call', words: 'can you ring me' },
            ],
          }),
      },
    });
    const { file, result } = await door.message({
      from: DRAMA_PHONE,
      text: 'My kitchen tap is leaking. Can you ring me?',
    });
    expect(result.delivered).toBe(true);
    expect(file.held.filter((i) => /ring me/i.test(i.asked))).toHaveLength(1);
    expect(file.held.find((i) => /ring me/i.test(i.asked))?.exception).toBe('callback');
  });
});

describe('a conversation that is ready and waiting on a lane that is not built', () => {
  /** Scoped to ready on the first turn; every later turn is the Quoting lane's. */
  const readyDoor = (laterTurnKind: string) =>
    new StubDoor({
      models: {
        router: ({ n }) => routerReading(n === 1 ? {} : { turnKind: laterTurnKind }),
        specialist: () =>
          scopingReading({
            facts: [
              { key: 'job_type', value: TAP },
              { key: 'location', value: 'NG9 2AB' },
            ],
            answeredSubjects: ['job', 'postcode'],
          }),
        composer: ({ n }) => composerWrites(n === 1 ? 'Thanks, that is all I need for now.' : ''),
      },
    });

  it('is one card for a person however many messages follow, each noted onto it', async () => {
    const door = readyDoor('question');
    const first = await door.message({ from: DRAMA_PHONE, text: 'Leaking kitchen tap at NG9 2AB' });
    expect(first.file.stage).toBe('ready');
    await door.message({ from: DRAMA_PHONE, text: 'When will I get the quote?' });
    const third = await door.message({ from: DRAMA_PHONE, text: 'Can you also look at the bath tap?' });

    const cards = third.file.held.filter((i) => i.reason.startsWith('no_lane: the quoting lane'));
    expect(cards).toHaveLength(1);
    expect(cards[0]!.asked).toMatch(/When will I get the quote\?/);
    expect(cards[0]!.asked).toMatch(/bath tap/);
    expect(cards[0]!.notes.join(' ')).toMatch(/quote_request again/);
  });

  it('raises no additional card for a thanks', async () => {
    const door = readyDoor('acknowledgement');
    const first = await door.message({ from: DRAMA_PHONE, text: 'Leaking kitchen tap at NG9 2AB' });
    const heldIds = first.file.held.map((item) => item.id);
    const second = await door.message({ from: DRAMA_PHONE, text: 'Thanks' });
    expect(second.file.held.map((item) => item.id)).toEqual(heldIds);
  });
});

describe('a customer asks whether the desk is a real person', () => {
  it.each(['Are you a real person?', 'Is this a bot?', 'Am I speaking to a human?'])(
    'holds the turn for Ben with no reply and no call promised while call-first is off: %s',
    async (text) => {
      const door = tapDoor(['Yes I am a person.']);
      const { file, result, received } = await door.message({ from: DRAMA_PHONE, text });
      expect(received).toEqual([]);
      expect(result.decision).toBe('hold');
      expect(result.calls.map((call) => call.role)).toEqual(['router']);
      expect(file.held.some((item) => item.exception === 'callback')).toBe(true);
      expect(file.callOffer ?? null).toBeNull();
    },
  );

  it('offers no call when none can ring now', async () => {
    const door = tapDoor(['Yes I am a person.'], {
      callOffer: { ...callFirst(), times: { nowCanRing: async () => false } },
    });
    const { file, result, received } = await door.message({ from: DRAMA_PHONE, text: 'Is this a bot?' });
    expect(received).toEqual([]);
    expect(result.calls.map((call) => call.role)).toEqual(['router']);
    expect(file.held.some((item) => item.exception === 'callback')).toBe(true);
    expect(file.callOffer ?? null).toBeNull();
  });

  it('offers now where a call can ring', async () => {
    const offer = {
      ...callFirst(),
      times: { nowCanRing: async () => true },
    };
    const door = tapDoor(['Yes I am a person.'], { callOffer: offer });
    const { file, received } = await door.message({ from: DRAMA_PHONE, text: 'Are you a real person?' });
    expect(received.join(' ')).toBe('Want a quick call with Ben? He can ring now if that suits.');
    expect(file.callOffer).toMatchObject({ state: 'offered', nowOffered: true });
  });

  it('offers nothing to a customer who has already rung, and leaves a standing offer alone', async () => {
    const door = tapDoor(['Thanks, what is the postcode?'], {
      callOffer: callFirst(),
      models: {
        specialist: () =>
          scopingReading({
            facts: [
              { key: 'job_type', value: TAP },
              { key: 'already_rung', value: 'true' },
            ],
            answeredSubjects: ['job'],
          }),
      },
    });
    await door.message({ from: DRAMA_SECOND_PHONE, text: 'I rang earlier about my leaking kitchen tap.' });
    const asked = await door.message({ from: DRAMA_SECOND_PHONE, text: 'Am I speaking to a human?' });
    expect(asked.received).toEqual([]);
    expect(asked.result.decision).toBe('hold');
    expect(asked.file.callOffer ?? null).toBeNull();

    let t = Date.parse('2026-10-06T14:00:00Z');
    const offered = tapDoor(['Yes I am a person.'], {
      callOffer: callFirst(),
      now: () => new Date((t += 60_000)),
    });
    await offered.message({ from: DRAMA_PHONE, text: 'Is this a bot?' });
    const again = await offered.message({ from: DRAMA_PHONE, text: 'Are you a real person?' });
    expect(again.received).toEqual([]);
    expect(again.file.callOffer).toMatchObject({ state: 'offered', nowOffered: true });
    expect(again.file.callOffer!.history.map((h) => h.event)).toEqual(['offered']);
  });
});

describe('the booked date picker (rulings 136, 230, 252)', () => {
  it.each([
    { feePence: 0, channel: 'whatsapp' as const, intent: 'booking' as const },
    { feePence: 1500, channel: 'whatsapp' as const },
    { feePence: 1500, channel: 'sms' as const },
  ])(
    'answers through the one gate with the diary picker and fee $feePence on $channel, without claiming a move',
    async ({ feePence, channel, intent = 'changing_booked_date' }) => {
      const door = tapDoor(['never composed'], {
        dateChange: async () => ({ url: 'https://app.example.invalid/quote/test#change-date', feePence }),
        models: {
          router: () =>
            routerReading({
              intent,
              exception: 'date_change',
              asks: [{ intent, words: 'Can we move the booked date?' }],
            }),
        },
      });
      const { result, file, received } = await door.message({
        from: DRAMA_PHONE,
        text: 'Can we move the booked date?',
        channel,
      });
      expect(result.decision, result.note ?? undefined).toBe('send');
      expect(received.join(' ')).toContain('https://app.example.invalid/quote/test#change-date');
      expect(received.join(' ')).toContain('until you confirm');
      if (feePence) expect(received.join(' ')).toContain('£15');
      else expect(received.join(' ')).not.toMatch(/£15|\bfee\b/i);
      expect(file.held).toHaveLength(0);
      expect(door.gate.sent).toHaveLength(1);
      expect(door.gate.sent[0]).toMatchObject({ datePicker: true });
      expect(file.requests).toEqual([
        expect.objectContaining({
          intent,
          outcome: 'answered',
          evidenceId: result.landedTurnId,
        }),
      ]);
      expect(file.turns.find((turn) => turn.id === result.landedTurnId)?.body).toContain('until you confirm');
      expect(door.calls('composer')).toBe(0);
    },
  );

  it('sends the picker whatever its link token happens to spell', async () => {
    // A random token can end in what reads as a figure ("-6p") or a day; it is a link, not the desk's words.
    const url = 'https://handy.example.invalid/q/Diu2mZYVSLibnaFI5YX6Eg4RXs_E41cAgFM-6p#change-date';
    const door = tapDoor(['never composed'], {
      dateChange: async () => ({ url, feePence: 0 }),
      models: {
        router: () =>
          routerReading({
            intent: 'changing_booked_date',
            exception: 'date_change',
            asks: [{ intent: 'changing_booked_date', words: 'Can we move the booked date?' }],
          }),
      },
    });
    const { result, file, received } = await door.message({
      from: DRAMA_PHONE,
      text: 'Can we move the booked date?',
    });
    expect(result.decision, result.note ?? undefined).toBe('send');
    expect(received.join(' ')).toContain(url);
    expect(file.held).toHaveLength(0);
  });

  it('sends nothing for a mixed message on a booked job its handyman holds, so it stays his', async () => {
    let asked = 0;
    const door = tapDoor(['Thanks, what is the postcode?'], {
      dateChange: async () => {
        asked += 1;
        return { url: 'https://app.example.invalid/quote/test#change-date', feePence: 0 };
      },
      models: {
        router: ({ n }) =>
          n === 1
            ? routerReading()
            : routerReading({
                intent: 'changing_booked_date',
                exception: 'date_change',
                asks: [
                  { intent: 'changing_booked_date', words: 'can he come another day this week' },
                  { intent: 'quote_request', words: "the tap's dripping again" },
                ],
              }),
      },
    });
    const { file } = await door.message({ from: DRAMA_PHONE, text: 'My kitchen tap is leaking.' });
    const sentBefore = door.gate.sent.length;
    const composedBefore = door.calls('composer');
    const turn = appendTurn(
      file,
      {
        at: new Date(Date.parse(file.turns.at(-1)!.at) + 60_000).toISOString(),
        channel: 'whatsapp',
        direction: 'inbound',
        partyId: file.parties[0]!.personId,
        kind: 'text',
        body: "the tap's dripping again, can he come another day this week and bring a washer",
        media: [],
        runId: null,
        approver: null,
      },
      {},
    );
    if (!turn.ok) throw new Error(turn.reason);
    const result = await door.desk.handleTurn(file, turn.value, { pickerOnly: true });
    expect(result.decision).toBe('none');
    expect(result.delivered).toBe(false);
    expect(asked).toBe(0);
    expect(door.gate.sent).toHaveLength(sentBefore);
    expect(door.calls('composer')).toBe(composedBefore);
    expect(file.held).toHaveLength(0);
  });

  it('sends nothing for a booked job its handyman holds when the reading fails', async () => {
    let asked = 0;
    const door = tapDoor(['Thanks, what is the postcode?'], {
      readCommunication: async (_file, turn) => ({
        verdict: { kind: 'none', confidence: 1 },
        sourceTurnIds: [turn.id],
        threshold: 0.9,
      }),
      dateChange: async () => {
        asked += 1;
        return { url: 'https://app.example.invalid/quote/test#change-date', feePence: 0 };
      },
      models: { router: ({ n }) => (n === 1 ? routerReading() : { unreadable: true }) },
    });
    const { file } = await door.message({ from: DRAMA_PHONE, text: 'My kitchen tap is leaking.' });
    const sentBefore = door.gate.sent.length;
    const turn = appendTurn(
      file,
      {
        at: new Date(Date.parse(file.turns.at(-1)!.at) + 60_000).toISOString(),
        channel: 'whatsapp',
        direction: 'inbound',
        partyId: file.parties[0]!.personId,
        kind: 'text',
        body: "the tap's dripping again, can he come another day this week and bring a washer",
        media: [],
        runId: null,
        approver: null,
      },
      {},
    );
    if (!turn.ok) throw new Error(turn.reason);
    const result = await door.desk.handleTurn(file, turn.value, { pickerOnly: true });
    expect(result.decision).toBe('none');
    expect(asked).toBe(0);
    expect(door.gate.sent).toHaveLength(sentBefore);
  });

  it('sends nothing for a booked job its handyman holds when the lane has no picker for it', async () => {
    let asked = 0;
    const door = tapDoor(['Thanks, what is the postcode?'], {
      dateChange: async () => {
        asked += 1;
        return null;
      },
      models: {
        router: ({ n }) =>
          n === 1
            ? routerReading()
            : routerReading({
                intent: 'changing_booked_date',
                exception: 'date_change',
                asks: [{ intent: 'changing_booked_date', words: 'Can we move the booking?' }],
              }),
      },
    });
    const { file } = await door.message({ from: DRAMA_PHONE, text: 'My kitchen tap is leaking.' });
    const sentBefore = door.gate.sent.length;
    const turn = appendTurn(
      file,
      {
        at: new Date(Date.parse(file.turns.at(-1)!.at) + 60_000).toISOString(),
        channel: 'whatsapp',
        direction: 'inbound',
        partyId: file.parties[0]!.personId,
        kind: 'text',
        body: 'Can we move the booking to next week?',
        media: [],
        runId: null,
        approver: null,
      },
      {},
    );
    if (!turn.ok) throw new Error(turn.reason);
    const result = await door.desk.handleTurn(file, turn.value, { pickerOnly: true });
    expect(asked).toBe(1);
    expect(file.requests!.filter((request) => request.turnId === turn.value.id)).toEqual([
      expect.objectContaining({ outcome: 'unresolved', evidenceId: null }),
    ]);
    expect(result.decision).toBe('none');
    expect(door.gate.sent).toHaveLength(sentBefore);
  });
});

describe('media receipt before analysis', () => {
  afterEach(() => vi.useRealTimers());
  it('sends one receipt during pending analysis, then the composed reply', async () => {
    vi.useFakeTimers();
    let finish!: () => void;
    let started!: () => void;
    const analysing = new Promise<void>((resolve) => {
      started = resolve;
    });
    const pending = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const door = tapDoor(["What's the postcode for the job?"], {
      scoping: {
        describe: async () => {
          started();
          await pending;
          return {
            ok: true,
            description: 'A tap',
            confidence: 'high',
            model: 'fake',
            usage: null,
            durationMs: 0,
          };
        },
      },
    });
    const reply = door.message({
      from: DRAMA_PHONE,
      text: '',
      media: [
        {
          id: 'photo-receipt',
          kind: 'image',
          mime: 'image/jpeg',
          path: '/tmp/fake-photo',
          url: null,
          description: null,
        },
      ],
    });
    await analysing;
    expect(door.gate.sent).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(door.gate.sent.map((m) => m.body)).toEqual([MEDIA_RECEIPT_TEXT]);
    finish();
    const completed = await reply;
    const file = completed.file;
    const incoming = completed.turn;
    const receiptOnly = { ...file, turns: file.turns.slice(0, 2) };
    expect(customerTurnUnanswered(receiptOnly, incoming.partyId)).toBe(true);
    expect(coveredByReply(receiptOnly, incoming)).toBe(false);
    const legacyReceipt = structuredClone(receiptOnly);
    legacyReceipt.turns[1]!.body = "Got that, thanks. I'll have a look.";
    expect(customerTurnUnanswered(legacyReceipt, incoming.partyId)).toBe(true);
    expect(coveredByReply(legacyReceipt, incoming)).toBe(false);
    expect(completed.result.delivered).toBe(true);
    expect(door.gate.sent).toHaveLength(2);
    expect(door.gate.sent[1]!.body).toMatch(/postcode/);
    expect(coveredByReply(file, incoming)).toBe(true);
    await door.desk.handleTurn(file, incoming);
    expect(door.gate.sent).toHaveLength(2);
    expect(door.gate.sent.filter((m) => m.body === MEDIA_RECEIPT_TEXT)).toHaveLength(1);
  });

  // HAO-1956: a media receipt can be the first thing a customer hears from us, so it carries the offer
  // of the refusal of reminders, and the composed reply after it does not repeat it.
  it('offers the refusal of reminders on a first receipt, and not again on the reply after it', async () => {
    vi.useFakeTimers();
    let offered = true;
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const door = tapDoor(["What's the postcode for the job?"], {
      reminderOffer: {
        due: async () => {
          const due = offered;
          offered = false;
          return due;
        },
      },
      scoping: {
        describe: async () => {
          await pending;
          return {
            ok: true,
            description: 'A tap',
            confidence: 'high',
            model: 'fake',
            usage: null,
            durationMs: 0,
          };
        },
      },
    });
    const reply = door.message({
      from: DRAMA_PHONE,
      text: '',
      media: [
        {
          id: 'photo-offer',
          kind: 'image',
          mime: 'image/jpeg',
          path: '/tmp/fake-photo',
          url: null,
          description: null,
        },
      ],
    });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(door.gate.sent.map((m) => m.body)).toEqual([
      `${MEDIA_RECEIPT_TEXT}\n---\n${REMINDER_OPT_OUT_LINE}`,
    ]);
    expect(door.gate.sent[0]!.lines.map((line) => line.kind)).toEqual(['reminder_opt_out']);
    finish();
    await reply;
    expect(door.gate.sent.filter((m) => m.body.includes(REMINDER_OPT_OUT_LINE))).toHaveLength(1);
  });

  // HAO-1956 review: the offer ends a first text, so the two-segment ceiling counts it.
  it('cuts a first text back so that it and the refusal line stay within two SMS segments', async () => {
    const long =
      'Thanks for the details about your leaking kitchen tap. We can help with that, price it properly and book it in at a time that suits you today. What is the postcode of the property where the leaking tap is fitted?';
    expect(smsSegmentCount(long)).toBeLessThanOrEqual(SMS_MAX_SEGMENTS);
    expect(smsSegmentCount(`${long}\n\n${REMINDER_OPT_OUT_LINE}`)).toBeGreaterThan(SMS_MAX_SEGMENTS);
    const door = tapDoor([long, 'Thanks, we can help with the tap. What is the postcode of the job?'], {
      reminderOffer: { due: async () => true },
    });
    await door.message({ from: DRAMA_PHONE, text: 'My kitchen tap drips.', channel: 'sms' });
    expect(door.gate.sent).toHaveLength(1);
    const body = door.gate.sent[0]!.body;
    expect(body.endsWith(REMINDER_OPT_OUT_LINE)).toBe(true);
    expect(body.split(REMINDER_OPT_OUT_LINE)).toHaveLength(2);
    expect(smsSegmentCount(body.replace(/\n---\n/g, '\n\n'))).toBeLessThanOrEqual(SMS_MAX_SEGMENTS);
    expect(body).not.toContain('postcode of the property');
  });

  it('sends only the composed reply for promptly answered media with a question', async () => {
    vi.useFakeTimers();
    const door = tapDoor(["Got the photo. What's the postcode for the job?"]);
    const reply = await door.message({
      from: DRAMA_PHONE,
      text: 'Can you fix this tap?',
      media: [
        {
          id: 'prompt-photo',
          kind: 'image',
          mime: 'image/jpeg',
          path: null,
          url: null,
          description: {
            kind: 'image',
            description: 'A tap',
            confidence: 'high',
            model: 'fake',
            at: '2026-10-06T12:00:00Z',
          },
        },
      ],
    });
    expect(reply.result.delivered).toBe(true);
    expect(door.gate.sent).toHaveLength(1);
    expect(door.gate.sent[0]!.body).toMatch(/photo/);
    await vi.advanceTimersByTimeAsync(10_000);
    await door.desk.handleTurn(reply.file, reply.turn);
    expect(door.gate.sent).toHaveLength(1);
  });

  it.each(['image', 'video'] as const)(
    'allows a promise of more photos alongside a received %s',
    async (kind) => {
      const door = tapDoor(["No rush, I'll wait for the photos."], {
        models: { router: () => routerReading({ turnKind: 'promise_of_more' }) },
      });
      const reply = await door.message({
        from: DRAMA_PHONE,
        text: "I'll send photos of the other room later",
        media: [
          {
            id: 'received-media',
            kind,
            mime: kind === 'image' ? 'image/jpeg' : 'video/mp4',
            path: null,
            url: null,
            description: {
              kind,
              description: 'A room',
              confidence: 'high',
              model: 'fake',
              at: '2026-10-06T12:00:00Z',
            },
          },
        ],
      });
      expect(reply.result, JSON.stringify(reply.result)).toMatchObject({ delivered: true });
      expect(reply.result.composerCalls).toBe(1);
      expect(reply.received.join(' ')).toMatch(/wait for the photos/);
      expect(reply.file.held).toHaveLength(0);
    },
  );

  it.each([
    { intent: 'stop_messaging', party: 'customer' },
    { intent: 'not_a_customer', party: 'someone_else' },
    { intent: 'sales', party: 'someone_else' },
  ])('sends no receipt when the router reads $intent', async ({ intent, party }) => {
    let analysed = false;
    const door = tapDoor(['never written'], {
      models: {
        router: () =>
          routerReading({
            intent,
            party,
            communication: { kind: intent === 'stop_messaging' ? 'all_contact' : 'none', confidence: 1 },
            asks: [{ intent, words: 'do not contact me again' }],
          }),
      },
      scoping: {
        describe: async () => {
          analysed = true;
          return { ok: false, reason: 'fake analysis unavailable' };
        },
      },
    });
    const reply = await door.message({
      from: DRAMA_PHONE,
      text: 'The damage shown in this picture covers the whole room and I have already made other arrangements to repair it, so do not contact me again.',
      media: [
        {
          id: 'silent-media',
          kind: 'image',
          mime: 'image/jpeg',
          path: '/tmp/fake-photo',
          url: null,
          description: null,
        },
      ],
    });
    expect(reply.result.delivered).toBe(false);
    expect(door.gate.asked).toHaveLength(0);
    expect(door.calls('specialist')).toBe(0);
    expect(door.calls('composer')).toBe(0);
    expect(analysed).toBe(false);
  });

  it('allows waiting for another angle after an earlier photo arrived', async () => {
    const door = tapDoor(['Got it.', "No rush, I'll wait for the photos."], {
      models: {
        router: ({ n }) => routerReading({ turnKind: n === 1 ? 'enquiry' : 'promise_of_more' }),
      },
    });
    await door.message({
      from: DRAMA_PHONE,
      text: '',
      media: [
        { id: 'earlier-photo', kind: 'image', mime: 'image/jpeg', path: null, url: null, description: null },
      ],
    });
    const later = await door.message({ from: DRAMA_PHONE, text: "I'll send another angle" });
    expect(later.result.delivered).toBe(true);
    expect(later.received.join(' ')).toMatch(/wait for the photos/);
  });

  it('uses one composed acknowledgement for a promptly answered video, including retries', async () => {
    const door = tapDoor(["Got it. What's the postcode for the job?"]);
    const { file, turn } = await door.message({
      from: DRAMA_PHONE,
      text: '',
      media: [
        {
          id: 'video-receipt',
          kind: 'video',
          mime: 'video/mp4',
          path: null,
          url: null,
          description: null,
        },
      ],
    });
    await door.desk.handleTurn(file, turn);
    expect(door.gate.sent).toHaveLength(1);
  });
});

describe('communication threshold configuration', () => {
  it.each([0, -1, 1.01, Number.NaN, Number.POSITIVE_INFINITY])(
    'rejects invalid threshold %s',
    (communicationThreshold) => {
      expect(() => new StubDoor({ communicationThreshold })).toThrow('communicationThreshold');
    },
  );
});

describe('preference request identity', () => {
  it('does not complete an unrelated email update alongside a call-only verdict', async () => {
    const door = tapDoor(['Thanks.'], {
      models: {
        router: () =>
          routerReading({
            communication: { kind: 'call_only', confidence: 1 },
            intent: 'change_of_details',
            asks: [
              { intent: 'change_of_details', words: 'Do not call me', preference: true },
              { intent: 'change_of_details', words: 'Update my email address', preference: false },
            ],
          }),
      },
    });
    const { file } = await door.message({
      from: DRAMA_PHONE,
      text: 'Do not call me. Update my email address.',
    });
    expect(file.requests?.find((request) => request.words === 'Do not call me')).toMatchObject({
      outcome: 'action',
    });
    const email = file.requests?.find((request) => request.words === 'Update my email address');
    expect(email?.outcome).not.toBe('action');
    expect(file.held.some((item) => item.requestId === email?.id)).toBe(true);
  });
});
