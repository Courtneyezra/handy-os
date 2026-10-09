import { boundedScope } from './testing';
/**
 * The Scoping specialist's reading of the model's output. A label of what is still unknown about the
 * job that runs long is shortened, never a reason the structured output fails and the pass loses the
 * turn's facts with it (the live desk, 15 September 2026, 20:04).
 */
import { describe, expect, it } from 'vitest';
import {
  appendTurn,
  ask,
  askedUnanswered,
  isReady,
  jobConfirmedOnConversation,
  open,
  recordFact,
  runGuards,
  type CaseFile,
} from '@handy-os/desk';
import { FakeModelClient } from './models/clients';
import {
  JOB_UNKNOWN_MAX_CHARS,
  aboutWhereTheJobIs,
  clampJobUnknowns,
  describeOnTurn,
  scope,
  specialistOutputSchema,
} from './scoping-specialist';

function fixture(text: string): CaseFile {
  const r = open({
    identity: {
      ok: true,
      personId: 'p1',
      customerId: null,
      role: 'new_person',
      isNew: true,
      canonical: 'phone:+447700900942',
      propertyId: null,
      landlordId: null,
      name: 'Sam',
    },
    channel: 'whatsapp',
    address: '+447700900942',
    firstTurn: { at: '2026-09-11T10:00:00.000Z', channel: 'whatsapp', kind: 'text', body: text, media: [] },
  });
  if (!r.ok) throw new Error(r.reason);
  return r.value;
}

const LONG = 'which of the internal doors are sticking and which need new hinges';

describe('jobUnknowns', () => {
  it('clamps the labels: cut back at a word boundary, empty and repeated ones dropped, four at most', () => {
    expect(
      clampJobUnknowns([
        'which of the three bedroom doors needs rehanging first',
        '  ',
        'tap type',
        'tap type',
        'panel size',
        'wall or ceiling',
        'how many',
      ]),
    ).toEqual(['which of the three bedroom doors needs', 'tap type', 'panel size', 'wall or ceiling']);
    expect(clampJobUnknowns(['x'.repeat(60)])).toEqual(['x'.repeat(JOB_UNKNOWN_MAX_CHARS)]);
    for (const label of clampJobUnknowns([LONG]))
      expect(label.length).toBeLessThanOrEqual(JOB_UNKNOWN_MAX_CHARS);
  });

  it('for a carried address, drops only unknowns about where the job is, never a part of the job', () => {
    const cases: Array<[string, boolean]> = [
      ["what's the postcode", true],
      ['the postcode', true],
      ['which area of town', true],
      ['location', true],
      ['job location', true],
      ['the location', true],
      ['location of the house', true],
      ['location of property', true],
      ['exact location', true],
      ['house location', true],
      ['home location', true],
      ['which area of the ceiling', false],
      ['what area of the garden', false],
      ['leak location', false],
      ['location of the damp', false],
      ['socket location', false],
    ];
    for (const [unknown, where] of cases)
      expect([unknown, aboutWhereTheJobIs(unknown)]).toEqual([unknown, where]);
  });

  it('the output schema takes a label over the limit, and more labels than the proposal carries', () => {
    const out = {
      facts: [],
      assessment: boundedScope,
      jobUnknowns: [LONG, 'a', 'b', 'c', 'd'],
      answeredSubjects: [],
    };
    expect(specialistOutputSchema.safeParse(out).success).toBe(true);
  });

  it('an over-long label no longer fails the pass: the facts land and the question carries the label shortened', async () => {
    const file = fixture('Hi, a few of the doors in the house need looking at');
    const client = new FakeModelClient({
      specialist: () => ({
        facts: [{ key: 'job_type', value: 'sticking internal doors' }],
        assessment: {
          ...boundedScope,
          decision: 'ask_one_question',
          unknowns: [{ key: 'which-door', detail: LONG, affects: ['duration'] }],
        },
        jobUnknowns: [LONG, 'how many', 'a', 'b', 'c'],
        answeredSubjects: ['job'],
      }),
    });
    const ret = await scope(file, file.turns[0]!, file.parties[0]!, client);
    expect(ret.error).toBeNull();
    expect(file.job.type).toBe('sticking internal doors');
    expect(ret.factIds).toHaveLength(2);
    expect(ret.proposal.nextQuestion).toEqual({
      subject: 'job',
      unknowns: [LONG],
      key: 'which-door',
    });
    expect(ret.proposal.nextQuestion!.unknowns).toHaveLength(1);
  });

  it('drops the arrangements for the day of the job before the quote is accepted, never a job unknown sharing a word (answer 257)', async () => {
    const file = fixture('Hi, the front door lock is sticking');
    const client = new FakeModelClient({
      specialist: () => ({
        facts: [{ key: 'job_type', value: 'sticking front door lock' }],
        assessment: {
          ...boundedScope,
          decision: 'ask_one_question',
          unknowns: [
            'parking',
            'who will be in',
            'access',
            'keys',
            'key safe already fitted',
            'lock type',
          ].map((detail) => ({ key: detail, detail, affects: ['duration'] })),
        },
        jobUnknowns: [],
        answeredSubjects: ['job'],
      }),
    });
    const ret = await scope(file, file.turns[0]!, file.parties[0]!, client);
    expect(ret.error).toBeNull();
    expect(ret.proposal.nextQuestion).toEqual({
      subject: 'job',
      unknowns: ['key safe already fitted'],
      key: 'key safe already fitted',
    });
  });
});

/**
 * Answer 167, and the page's `§case study` J: the location is a full postcode or it is not the
 * location, so "office" and a half postcode never make the file ready and the postcode stays the
 * next question. What they said is not invented into a postcode either.
 */
describe('the location is a full postcode', () => {
  const readLocation = async (said: string) => {
    const file = fixture('Three small jobs to sort out');
    const client = new FakeModelClient({
      specialist: () => ({
        facts: [
          { key: 'job_type', value: 'three small jobs' },
          { key: 'location', value: said },
        ],
        assessment: boundedScope,
        jobUnknowns: [],
        answeredSubjects: ['job', 'postcode'],
      }),
    });
    const ret = await scope(file, file.turns[0]!, file.parties[0]!, client);
    return { file, ret };
  };

  it.each(['office', 'the office', 'at the office in Beeston', 'NG9', 'Beeston'])(
    'refuses %s, stays not ready, and asks for the postcode again',
    async (said) => {
      const { file, ret } = await readLocation(said);
      expect(file.job.location).toBeNull();
      expect(ret.proposal.ready).toBe(false);
      expect(ret.proposal.nextQuestion?.subject).toBe('postcode');
    },
  );

  it('takes a full postcode, normalised, and is then ready', async () => {
    const { file, ret } = await readLocation('ng9 2ab');
    expect(file.job.location).toBe('NG9 2AB');
    expect(ret.proposal.ready).toBe(true);
    expect(ret.proposal.nextQuestion?.subject).not.toBe('postcode');
  });
});

/**
 * X17 and `§who` Scoping, "describe media (any stage, per turn)": describe_media is called on the
 * turn whatever stage the thread is at, including one this specialist never runs on. Fault B of the
 * case study was a reply that claimed to understand photos nothing had described.
 */
describe('describeOnTurn', () => {
  it("describes the turn's media through the Scoping server, records a fact for each, and reads no model of its own", async () => {
    const file = fixture('here you go');
    file.turns[0]!.media = [
      {
        id: 'm1',
        kind: 'image',
        mime: 'image/png',
        path: '/tmp/x.png',
        url: '/api/media/x.png',
        description: null,
      },
    ];
    const out = await describeOnTurn(file, file.turns[0]!, file.parties[0]!, {
      describe: async () => ({
        ok: true as const,
        description: 'the old brass handles on a pine door',
        confidence: 'high' as const,
        model: 'gemini-3.6-flash',
        usage: { inputTokens: 400, outputTokens: 40 },
        durationMs: 8,
      }),
    });
    expect(file.turns[0]!.media[0]!.description?.description).toBe('the old brass handles on a pine door');
    expect(out.factIds).toHaveLength(1);
    expect(file.facts.find((f) => f.id === out.factIds[0])).toMatchObject({
      key: 'media_image',
      value: 'the old brass handles on a pine door',
    });
    expect(out.calls.map((c) => c.role)).toEqual(['vision']);
    expect(out.toolCalls.map((c) => c.tool)).toEqual(['describe_media']);
  });

  it('describes each medium once: a turn already described costs no second call', async () => {
    const file = fixture('here you go');
    file.turns[0]!.media = [
      {
        id: 'm1',
        kind: 'image',
        mime: 'image/png',
        path: '/tmp/x.png',
        url: '/api/media/x.png',
        description: null,
      },
    ];
    let calls = 0;
    const describe = async () => {
      calls++;
      return {
        ok: true as const,
        description: 'a dripping tap',
        confidence: 'high' as const,
        model: 'gemini-3.6-flash',
        usage: null,
        durationMs: 5,
      };
    };
    await describeOnTurn(file, file.turns[0]!, file.parties[0]!, { describe });
    await describeOnTurn(file, file.turns[0]!, file.parties[0]!, { describe });
    expect(calls).toBe(1);
  });
});

/**
 * A job from a call alone is confirmed only by affirmation (answer 186): a plain yes to the one
 * confirmation question, or the job in the customer's own words. A "which job?" is answered by
 * naming it; a no sends Scoping back to asking what the job is; a restated job type on a reply that
 * never mentions it confirms nothing.
 */
describe('confirming a job from a call', () => {
  const awaiting = () => {
    const file = fixture('Hi');
    const call = appendTurn(file, {
      at: '2026-09-11T10:01:00.000Z',
      channel: 'call',
      direction: 'inbound',
      partyId: 'p1',
      kind: 'call_transcript',
      body: 'Customer: my fence panel has blown down, NG9 2AB',
      media: [],
      runId: null,
      approver: null,
    });
    if (!call.ok) throw new Error(call.reason);
    recordFact(file, {
      key: 'job_type',
      value: 'fence panel blown down',
      source: { kind: 'thread', turnId: call.value.id },
      by: 'call_reader',
    });
    recordFact(file, {
      key: 'location',
      value: 'NG9 2AB',
      source: { kind: 'thread', turnId: call.value.id },
      by: 'call_reader',
    });
    const thanks = appendTurn(file, {
      at: '2026-09-11T10:05:00.000Z',
      channel: 'whatsapp',
      direction: 'inbound',
      partyId: 'p1',
      kind: 'text',
      body: 'Thanks, here is what we talked about',
      media: [],
      runId: null,
      approver: null,
    });
    if (!thanks.ok) throw new Error(thanks.reason);
    ask(file, 'job');
    return file;
  };
  const reply = async (file: CaseFile, body: string) => {
    const t = appendTurn(file, {
      at: '2026-09-11T10:09:00.000Z',
      channel: 'whatsapp',
      direction: 'inbound',
      partyId: 'p1',
      kind: 'text',
      body,
      media: [],
      runId: null,
      approver: null,
    });
    if (!t.ok) throw new Error(t.reason);
    // As the live model does: the job it was told is known restated, and the question marked answered.
    const client = new FakeModelClient({
      specialist: () => ({
        facts: [{ key: 'job_type', value: 'fence panel blown down' }],
        assessment: boundedScope,
        jobUnknowns: [],
        answeredSubjects: ['job'],
      }),
    });
    return scope(file, t.value, file.parties[0]!, client);
  };

  it('a plain yes confirms the job and the file is ready', async () => {
    const file = awaiting();
    const ret = await reply(file, 'Yes that is right');
    expect(jobConfirmedOnConversation(file)).toBe(true);
    expect(isReady(file)).toBe(true);
    expect(ret.proposal.ready).toBe(true);
  });

  it('"sorry, which job?" gets a note naming the job, confirms nothing, and asks nothing again', async () => {
    const file = awaiting();
    const ret = await reply(file, 'Sorry, which job?');
    expect(jobConfirmedOnConversation(file)).toBe(false);
    expect(ret.proposal.ready).toBe(false);
    expect(ret.notes).toContainEqual(
      expect.objectContaining({ kind: 'job_from_call', job: 'fence panel blown down' }),
    );
    expect(ret.proposal.nextQuestion).toBeNull();
    expect(file.ledger.find((l) => l.subject === 'job')).toMatchObject({ askCount: 1, answeredAt: null });
    // A plain yes after the job is named confirms it.
    await reply(file, 'yes');
    expect(isReady(file)).toBe(true);
  });

  it('"no, not quite" confirms nothing and the ordinary job question follows', async () => {
    const file = awaiting();
    const ret = await reply(file, 'No, not quite');
    expect(jobConfirmedOnConversation(file)).toBe(false);
    expect(isReady(file)).toBe(false);
    expect(ret.proposal.nextQuestion).toEqual({ subject: 'job', unknowns: ['what work is needed'] });
  });

  it('with the question outstanding, a reply that never mentions the job and a restated job type does not make the file ready', async () => {
    const file = awaiting();
    const ret = await reply(file, 'Can you come Tuesday?');
    expect(jobConfirmedOnConversation(file)).toBe(false);
    expect(ret.proposal.ready).toBe(false);
    expect(file.ledger.find((l) => l.subject === 'job')).toMatchObject({ askCount: 1, answeredAt: null });
  });
});

/**
 * An answer is stored only where the turn could carry it, but a reply to the question the desk is
 * waiting on always could: "Yes" to "Is there parking outside?" answers it, and access is not left
 * asked and unanswered for good. A turn about something else still does not spend a question the
 * desk is not waiting on (R3 round 9).
 */
describe("answers to the desk's pending question", () => {
  const reply = (file: CaseFile, at: string, body: string, direction: 'inbound' | 'outbound') => {
    const t = appendTurn(file, {
      at,
      channel: 'whatsapp',
      direction,
      partyId: 'p1',
      kind: 'text',
      body,
      media: [],
      runId: direction === 'outbound' ? `r-${at}` : null,
      approver: direction === 'outbound' ? 'agent.comms_v2' : null,
    });
    if (!t.ok) throw new Error(t.reason);
    return t.value;
  };

  it('a reply asking whether someone will be in is refused before booking, and passes once booked (V1 step 7)', async () => {
    const file = fixture('Shelf to put up in NG9 2AB');
    const yes = reply(file, '2026-09-11T10:02:00.000Z', 'Yes', 'inbound');
    const next = 'Great, will someone be in on the day so I can park up and get started?';
    const base = {
      file,
      party: file.parties[0]!,
      turn: yes,
      reply: next,
      composed: next,
      factIds: [],
      kbIds: [],
      kbRows: [],
      fixedLines: [],
      proposedSubject: null,
      liveQuoteRefs: new Set<string>(),
    };
    for (const stage of ['first_contact', 'scoping', 'ready', 'quoted', 'accepted'] as const) {
      file.stage = stage;
      const g = runGuards(base);
      expect(g.guards.ask_ledger.result).toBe('fail');
      expect(g.guards.ask_ledger.note).toMatch(/booked/);
    }
    file.stage = 'booked';
    expect(runGuards(base).guards.ask_ledger.result).toBe('pass');
  });

  it('a turn about water and power after a reply that asked nothing does not mark the older parking question answered', async () => {
    const file = fixture('Outside tap to fit in NG9 2AB');
    ask(file, 'access');
    reply(file, '2026-09-11T10:01:00.000Z', 'Is there parking outside?', 'outbound');
    reply(file, '2026-09-11T10:02:00.000Z', 'roughly how much?', 'inbound');
    reply(file, '2026-09-11T10:03:00.000Z', 'Fitting an outside tap is usually around £120.', 'outbound');
    const turn = reply(
      file,
      '2026-09-11T10:04:00.000Z',
      'outside tap and socket in garage available',
      'inbound',
    );
    const client = new FakeModelClient({
      specialist: () => ({
        facts: [],
        assessment: boundedScope,
        jobUnknowns: [],
        answeredSubjects: ['access'],
      }),
    });
    await scope(file, turn, file.parties[0]!, client);
    expect(askedUnanswered(file, 'access')).toBe(true);
  });

  it('a turn about water and power, while the pending question is the job, does not mark access answered', async () => {
    const file = fixture('Outside tap to fit');
    ask(file, 'access');
    reply(file, '2026-09-11T10:01:00.000Z', 'Is there parking outside?', 'outbound');
    const other = reply(file, '2026-09-11T10:02:00.000Z', 'Where would it go?', 'inbound');
    ask(file, 'job');
    reply(file, '2026-09-11T10:03:00.000Z', 'Is there a water supply and a socket nearby?', 'outbound');
    const turn = reply(
      file,
      '2026-09-11T10:04:00.000Z',
      'outside tap and socket in garage available',
      'inbound',
    );
    const client = new FakeModelClient({
      specialist: () => ({
        facts: [],
        assessment: boundedScope,
        jobUnknowns: [],
        answeredSubjects: ['access', 'job'],
      }),
    });
    await scope(file, turn, file.parties[0]!, client);
    expect(other.body).toBe('Where would it go?');
    expect(askedUnanswered(file, 'access')).toBe(true);
    expect(askedUnanswered(file, 'job')).toBe(false);
  });
});

describe('customer timeframe extraction', () => {
  it('records the structured preference with the customer words and asks no timing question', async () => {
    const file = fixture('My tap leaks, no rush');
    const timeframe = { urgency: 'flexible', byDate: null, label: 'no rush' };
    const client = new FakeModelClient({
      specialist: () => ({
        facts: [
          { key: 'job_type', value: 'leaking tap' },
          { key: 'location', value: 'NG9 2AB' },
        ],
        assessment: boundedScope,
        jobUnknowns: [],
        answeredSubjects: [],
        customerTimeframe: timeframe,
      }),
    });
    const result = await scope(file, file.turns[0]!, file.parties[0]!, client);
    expect(JSON.parse(file.facts.find((f) => f.key === 'customer_timeframe')!.value)).toEqual(timeframe);
    expect(result.proposal.nextQuestion?.subject).not.toBe('timeframe');
    expect(result.proposal.ready).toBe(true);
  });
});
