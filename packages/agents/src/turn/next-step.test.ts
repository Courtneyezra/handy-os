/**
 * The one next step of a scoping turn (the architecture check's gap 2, 30 Oct 2026): worked out in
 * code, named at the top of the case and in every refusal, and after two refusals the only step the
 * turn may take. Golden 03 door planing's batch-4 turn 6 had eight refusals and no reply.
 */
import { describe, expect, it } from 'vitest';
import { FakeModelClient } from '../models/clients';
import { configFor, leadCase, thread } from '../tools/lead/test-case';
import { hiddenDetailsFromMedia, hiddenDetailsOpen } from '../tools/lead/hidden-details';
import type { LeadCase } from '../tools/lead/types';
import { runLeadTurn } from './loop';
import { VIDEO_SHOTS, nextStep, nextStepLine, offStep, videoShots, type NextStep } from './next-step';
import { renderCase } from './prompt';
import {
  POSTCODE_ASK,
  POSTCODE_ASK_INVITING,
  RE_MEDIA_ASK,
  letGoQuestions,
  postcodeInviteDue,
  unansweredQuestions,
} from '../tools/lead/tools';

const config = configFor('chat_scoping');
const NOW = new Date('2026-10-20T10:00:00Z');

const tap = (over: Partial<LeadCase> = {}, fields: Record<string, unknown> = {}) =>
  leadCase({
    thread: thread(['customer', 'Please replace my kitchen mixer tap, plenty of room under the sink']),
    brief: {
      category: 'tap_replacement',
      fields: {
        job_type: { value: 'replace kitchen tap', confidence: 0.95, evidence: 1 },
        tap_type: { value: 'mixer', confidence: 0.95, evidence: 1 },
        under_sink_access: { value: true, confidence: 0.95, evidence: 1 },
        ...fields,
      },
      questions: [],
    },
    ...over,
  });

const delivered = async (c: LeadCase) => {
  const client = new FakeModelClient({
    lead: () => ({ final: { rationale: 'done', outcome: 'silent', declined: false } }),
  });
  await runLeadTurn({
    leadCase: c,
    config,
    trigger: 'inbound',
    ports: { knowledge: () => [] },
    client,
    context: { caseId: 'c', turnId: 't', runId: 'r' },
    now: NOW,
  });
  const calls = client.calls.filter((call) => call.role === 'lead');
  expect(calls.length).toBeGreaterThan(0);
  return calls.flatMap((call) => [call.system, call.user]);
};

const kind = (c: LeadCase) => nextStep(c, 'inbound', config)?.kind ?? null;

describe('the next step', () => {
  it('is the lead’s own before the job has a category, and outside scoping', () => {
    expect(kind(leadCase())).toBeNull();
    expect(kind(tap({ state: 'quoted' }))).toBeNull();
    expect(nextStep(tap(), 'nudge', config)).toBeNull();
    expect(nextStep(tap(), 'scoped', config)).toEqual({ kind: 'ready' });
  });

  // Review finding on tenant repairs: a price a landlord left unanswered must not stop their new
  // enquiry being scoped.
  it('leaves a landlord’s reply to the lead only while the price is chased and no other place is named', () => {
    const repair = (chased: boolean) => ({
      quoteRef: 'q1',
      title: 'Rehang the back door',
      home: '14 Elm Road, Beeston, NG9 2AB',
      tenantIn: 'Tuesday 8 December, morning',
      days: [{ day: '2026-12-08', slot: 'am' as const }],
      chased,
    });
    expect(kind(tap())).not.toBeNull();
    expect(kind(tap({ landlordRepairs: [repair(true)] }))).toBeNull();
    expect(kind(tap({ landlordRepairs: [repair(true)], location: 'NG9 2AB' }))).toBeNull();
    expect(kind(tap({ landlordRepairs: [repair(false)] }))).toBe(kind(tap()));
    const elsewhere = tap({ landlordRepairs: [repair(true)], location: 'NG7 2QP' });
    expect(kind(elsewhere)).toBe(kind(tap({ location: 'NG7 2QP' })));
    expect(kind(elsewhere)).not.toBeNull();
  });

  it('goes call, video, open question, gate, hidden detail, postcode, ready', () => {
    const replied = thread(
      ['customer', 'Can you fit a door and put up two curtain poles?'],
      ['agent', 'Yes, we can do both.'],
      ['customer', "Great, it's hard to explain in writing"],
    );
    const list = leadCase({
      thread: replied,
      callFirst: true,
      brief: {
        category: 'odd_jobs',
        fields: { job_type: { value: 'fit door; fit curtain poles', confidence: 0.95, evidence: 1 } },
        questions: [],
      },
    });
    expect(kind(list)).toBe('offer_call');

    const described = tap({
      thread: thread(
        ['customer', 'Please replace my kitchen mixer tap'],
        ['agent', 'Is there plenty of room under the sink?'],
        ['customer', 'Yes plenty'],
      ),
    });
    expect(kind(described)).toBe('ask_video');

    const asked = (lines: Parameters<typeof thread>, fields: Record<string, unknown> = {}) =>
      tap(
        {
          thread: thread(['customer', 'Please replace my kitchen mixer tap'], ...lines),
          settledQuestions: [],
        },
        fields,
      );
    const open = asked([
      ['agent', 'If you can send a quick video of the tap, talking us through it, that helps us price it.'],
      ['customer', 'Here you go'],
      ['agent', 'Is it the kitchen or the bathroom?'],
      ['customer', 'Kitchen'],
    ]);
    const step = nextStep(open, 'inbound', config)!;
    expect(step.kind).toBe('settle');
    expect(step.kind === 'settle' && step.then.kind).toBe('ask_hidden');

    const valve = asked([
      ['agent', 'If you can send a quick video of the tap, talking us through it, that helps us price it.'],
      ['customer', 'Sorry I cannot right now'],
    ]);
    expect(nextStep(valve, 'inbound', config)).toMatchObject({
      kind: 'ask_hidden',
      detail: { field: { key: 'isolation_valve' } },
    });

    const postcode = asked(
      [
        ['agent', 'If you can send a quick video of the tap, talking us through it, that helps us price it.'],
        ['customer', 'Sorry I cannot right now'],
      ],
      { isolation_valve: { value: 'not known', confidence: 0.9, evidence: 3 } },
    );
    expect(kind(postcode)).toBe('ask_postcode');
    expect(
      kind(
        tap(
          { thread: postcode.thread },
          {
            isolation_valve: { value: 'not known', confidence: 0.9, evidence: 3 },
            postcode: { value: 'NG9 2AB', confidence: 0.95, evidence: 3 },
          },
        ),
      ),
    ).toBe('ready');
  });

  // Live runs of scenarios 219 and 220 on main, 6 Dec 2026: the photo of the cupboard under the sink
  // came for the video ask, and the access question asked before it, or whether the valves shut off,
  // was put to them in place of the quote.
  it('reads what was asked before the video ask, and the hidden detail, from the photo they sent for it', () => {
    const lines = (last: LeadCase['thread'][number]): LeadCase['thread'] => [
      ...thread(
        [
          'customer',
          "Hi, could I get a quote to fit a new kitchen tap please? I've already bought it. NG9 4LR",
        ],
        [
          'agent',
          'Happy to quote that. Is the space under the sink clear enough to get at, or is it packed with stuff?',
        ],
        ['customer', 'Yes same type, just a mixer'],
        [
          'agent',
          'Could you send a quick video of the tap and the pipes under the sink, with the cupboard cleared out, talking us through it as you go?',
        ],
      ),
      last,
    ];
    const at = (last: LeadCase['thread'][number], fields: Record<string, unknown> = {}) =>
      leadCase({
        thread: lines(last),
        settledQuestions: [],
        brief: {
          category: 'tap_replacement',
          fields: {
            job_type: { value: 'fit kitchen tap', confidence: 0.95, evidence: 1 },
            tap_type: { value: 'mixer', confidence: 0.95, evidence: 3 },
            postcode: { value: 'NG9 4LR', confidence: 0.95, evidence: 1 },
            ...fields,
          },
          questions: [],
        },
      });
    const photo = {
      n: 5,
      from: 'customer' as const,
      text: '',
      at: null,
      media: [
        {
          id: 'm1',
          kind: 'image' as const,
          description: 'under-sink cupboard, two isolation valves on the tap pipes',
        },
      ],
    };
    expect(unansweredQuestions(at(photo))).toEqual([]);
    expect(letGoQuestions(at(photo)).map((q) => q.id)).toEqual(['q2.1']);
    expect(kind(at(photo))).toBe('ready');
    expect(hiddenDetailsOpen(at(photo))).toEqual([]);
    expect(hiddenDetailsFromMedia(at(photo)).map((d) => d.field.key)).toEqual(['isolation_valve']);
    const access = { under_sink_access: { value: true, confidence: 0.9, evidence: 5 } };
    expect(renderCase(at(photo, access), 'inbound', config)).toContain(
      'The photo or video ask stands for the hidden detail the price turns on, so never ask about it: record what they sent shows of isolation_valve',
    );
    // A reply in words with no photo leaves the question open: it is reminded, once.
    const words = at({ ...photo, text: 'Will send it later', media: [] });
    expect(nextStep(words, 'inbound', config)).toMatchObject({
      kind: 'settle',
      question: { id: 'q2.1' },
    });
    expect(hiddenDetailsOpen(words).map((d) => d.field.key)).toEqual(['isolation_valve']);
  });

  // Live runs of scenarios 204 and 220 on main, 6 Dec 2026: "Yes same type, just a mixer" answered the
  // access question, scoping needed nothing more with the postcode in, and the refusals' next step
  // turned the due video ask into the valve question.
  it('asks for the video in place of the hidden detail, which it then stands for', () => {
    const scoped = (...more: Parameters<typeof thread>) =>
      leadCase({
        thread: thread(
          [
            'customer',
            "Hi, could you swap my dripping kitchen tap for a new one? I've already bought it. NG9 1AB",
          ],
          ['agent', 'Is there clear access under the sink, so we can get at the pipes easily?'],
          ['customer', 'Yes same type, just a mixer'],
          ...more,
        ),
        settledQuestions: ['q2.1'],
        brief: {
          category: 'tap_replacement',
          fields: {
            job_type: { value: 'replace kitchen tap', confidence: 0.95, evidence: 1 },
            tap_type: { value: 'mixer', confidence: 0.95, evidence: 3 },
            under_sink_access: { value: true, confidence: 0.9, evidence: 3 },
            postcode: { value: 'NG9 1AB', confidence: 0.95, evidence: 1 },
          },
          questions: [],
        },
      });
    expect(kind(scoped())).toBe('ask_video');
    const ignored = scoped(
      [
        'agent',
        'Could you send a quick video of the tap and the pipes under the sink, talking us through it? It helps us price it without a visit.',
      ],
      ['customer', 'Can you guarantee it won’t leak again?'],
    );
    expect(hiddenDetailsOpen(ignored)).toEqual([]);
    expect(kind(ignored)).toBe('ready');
    // With no video due (they sent a photo unasked), the hidden detail is still the one question.
    const unasked = scoped();
    unasked.thread[0] = {
      ...unasked.thread[0]!,
      media: [{ id: 'm1', kind: 'image', description: 'a chrome kitchen mixer tap dripping' }],
    };
    expect(nextStep(unasked, 'inbound', config)).toMatchObject({
      kind: 'ask_hidden',
      detail: { field: { key: 'isolation_valve' } },
    });
  });

  it('asks what the gate still needs, and lets it go once the budget is spent', () => {
    const c = tap(
      {
        thread: thread(
          ['customer', 'Please replace my kitchen tap'],
          [
            'agent',
            'If you can send a quick video of the tap, talking us through it, that helps us price it.',
          ],
          ['customer', 'I will later'],
        ),
      },
      { tap_type: undefined, under_sink_access: undefined },
    );
    delete c.brief.fields.tap_type;
    delete c.brief.fields.under_sink_access;
    expect(nextStep(c, 'inbound', config)).toMatchObject({
      kind: 'ask_field',
      field: { key: 'under_sink_access' },
    });
    // With the postcode in, what is still missing is let go and the case moves to ready.
    const located = {
      ...c,
      questionsAsked: 99,
      brief: {
        ...c.brief,
        fields: { ...c.brief.fields, postcode: { value: 'NG9 2AB', confidence: 0.95, evidence: 1 } },
      },
    };
    expect(nextStep(located, 'inbound', config)).toEqual({
      kind: 'let_go_ready',
      keys: ['under_sink_access'],
    });
  });

  // The founder's quote review of 28 Nov 2026 ("call not needed for such a simple job") and ruling
  // 270: with the question budget spent, a call is offered only where the chat cannot scope the job (ruling 289).
  it.each([
    ['one small job', 'replace kitchen tap', 'I will send it later', 'let_go_ready'],
    ['several jobs (ruling 289)', 'replace kitchen tap; fit shelves', 'I will send it later', 'let_go_ready'],
    ['a customer struggling to explain', 'replace kitchen tap', 'It’s hard to explain', 'offer_call'],
  ])('with the question budget spent, %s: %s', (_case, jobs, said, expected) => {
    const c = tap(
      {
        callFirst: true,
        questionsAsked: 99,
        thread: thread(
          ['customer', 'Please replace my kitchen tap'],
          [
            'agent',
            'If you can send a quick video of the tap, talking us through it, that helps us price it.',
          ],
          ['customer', said],
        ),
      },
      {
        job_type: { value: jobs, confidence: 0.95, evidence: 1 },
        postcode: { value: 'NG9 2AB', confidence: 0.95, evidence: 1 },
      },
    );
    if (jobs.includes(';')) c.brief.category = 'odd_jobs';
    delete c.brief.fields.under_sink_access;
    expect(kind(c)).toBe(expected);
  });

  // The sweep of 5 Nov 2026 (s015, a sagging gate; s013 in that day's baseline): the question budget
  // was spent before the postcode was asked. The step was the postcode or ready, the budget refused
  // the ask, ready was refused for want of a postcode, and the turn failed with no quote.
  describe('with the question budget spent and no postcode yet', () => {
    const spent = (over: Partial<LeadCase> = {}, fields: Record<string, unknown> = {}) =>
      tap(
        {
          questionsAsked: 5,
          thread: thread(
            ['customer', 'Please replace my kitchen tap'],
            [
              'agent',
              'If you can send a quick video of the tap, talking us through it, that helps us price it.',
            ],
            ['customer', 'I will later'],
          ),
          ...over,
        },
        { isolation_valve: { value: 'not known', confidence: 0.9, evidence: 3 }, ...fields },
      );

    it('asks for the postcode, the one ask the budget never holds back', () => {
      const step = nextStep(spent(), 'inbound', config)!;
      expect(step).toEqual({ kind: 'ask_postcode', invite: true });
      // Under the lock the postcode ask is the step, and nothing about the job is.
      const send = (text: string) => offStep(step, 'send_message', { text, template: null }, []);
      expect(send(POSTCODE_ASK)).toBeNull();
      expect(send('Is it a mixer tap?')).toMatch(/the step is the postcode/);
    });

    it('lets go what the gate still needs, then asks for the postcode: never ready without one', () => {
      const c = spent();
      delete c.brief.fields.under_sink_access;
      const step = nextStep(c, 'inbound', config)!;
      expect(step).toEqual({ kind: 'ask_postcode', invite: true, letGo: ['under_sink_access'] });
      expect(nextStepLine(step)).toMatch(
        /question budget is spent, so first record under_sink_access as "not known" with update_brief.*then ask for the postcode on its own/,
      );
      expect(offStep(step, 'update_brief', {}, [])).toBeNull();
      expect(offStep(step, 'send_message', { text: POSTCODE_ASK, template: null }, [])).toBeNull();
      expect(offStep(step, 'transition', { to_stage: 'ready' }, [])).toMatch(/that step is not ready/);
    });

    it('keeps the unanswered postcode ask remindable after the job budget is spent', () => {
      const c = spent();
      c.thread.push(
        ...thread(['agent', POSTCODE_ASK], ['customer', 'How much will it be?']).map((m) => ({
          ...m,
          n: m.n + c.thread.length,
        })),
      );
      const step = nextStep(c, 'inbound', config)!;
      expect(step).toMatchObject({ kind: 'settle', then: { kind: 'ask_postcode' } });
      expect(step).not.toHaveProperty('letGo');
      expect(nextStepLine(step)).toMatch(/remind them/);
      expect(
        offStep(
          step,
          'send_message',
          {
            text: "Just checking, what's the postcode for the job?",
            template: null,
          },
          [],
        ),
      ).toBeNull();
      expect(offStep(step, 'transition', { to_stage: 'ready' }, [])).toMatch(/not ready/);
    });

    it('keeps the postcode on the step after a reminder receives no answer', () => {
      const c = spent();
      const offset = c.thread.length;
      c.thread.push(
        ...thread(
          ['agent', POSTCODE_ASK],
          ['customer', 'How much will it be?'],
          ['agent', "Just checking, what's the postcode for the job?"],
          ['customer', 'Can you tell me the price first?'],
        ).map((m) => ({ ...m, n: m.n + offset })),
      );
      const step = nextStep(c, 'inbound', config)!;
      expect(step).toMatchObject({ kind: 'settle', question: { asked: 2 } });
      expect(step).not.toHaveProperty('letGo');
      expect(
        offStep(
          step,
          'send_message',
          {
            text: "Just checking, what's the postcode for the job?",
            template: null,
          },
          [],
        ),
      ).toBeNull();
    });

    it('lets an open question go instead of reminding them of it', () => {
      const c = spent({
        thread: thread(
          ['customer', 'Please replace my kitchen tap'],
          [
            'agent',
            'If you can send a quick video of the tap, talking us through it, that helps us price it.',
          ],
          ['customer', 'I will later'],
          ['agent', 'Is there room to work under the sink?'],
          ['customer', 'How much will it be?'],
        ),
      });
      const step = nextStep(c, 'inbound', config)!;
      expect(step).toMatchObject({ kind: 'settle', letGo: true, then: { kind: 'ask_postcode' } });
      expect(nextStepLine(step)).toMatch(/is not asked again/);
      expect(nextStepLine(step)).not.toMatch(/remind them/);
      // Under the lock a reminder is off the step; the postcode ask is on it.
      const send = (text: string) => offStep(step, 'send_message', { text, template: null }, []);
      expect(send('Just checking, is there room to work under the sink?')).toMatch(
        /the step is the postcode/,
      );
      expect(send(POSTCODE_ASK)).toBeNull();
    });
  });

  it('goes on one line at the top of the case', () => {
    const text = renderCase(
      tap({}, { isolation_valve: { value: true, confidence: 0.95, evidence: 1 } }),
      'inbound',
      config,
    );
    expect(text.split('\n\n')[0]).toBe(nextStepLine({ kind: 'ask_postcode', invite: true }));
  });

  // The local messaging bench, 5 Nov 2026: the customer had said "I've moved into a new house", the
  // extraction pass had read it as their own home, and the postcode ask still asked whose place it
  // was. Whether the ask carries the invitation is now the case's to say, not the lead's.
  it('invites whose place it is in the postcode ask only while the case does not say', async () => {
    const ready = { isolation_valve: { value: true, confidence: 0.95, evidence: 1 } };
    const unsaid = tap({}, ready);
    expect(nextStep(unsaid, 'inbound', config)).toEqual({ kind: 'ask_postcode', invite: true });
    expect(renderCase(unsaid, 'inbound', config)).toContain(
      'whether it is their own home or one they rent out',
    );

    // Invited once already (a partial postcode came back): the second ask is plain.
    const invited = tap(
      {
        thread: thread(
          ['customer', 'Please replace my kitchen mixer tap, plenty of room under the sink'],
          ['agent', `Lovely.\n\n${POSTCODE_ASK_INVITING}`],
          ['customer', 'NG5'],
        ),
      },
      ready,
    );
    expect(postcodeInviteDue(unsaid)).toBe(true);
    expect(postcodeInviteDue(invited)).toBe(false);

    const said = tap({ whosePlaceSaid: true }, ready);
    expect(nextStep(said, 'inbound', config)).toEqual({ kind: 'ask_postcode', invite: false });
    const text = renderCase(said, 'inbound', config);
    expect(text.split('\n\n')[0]).toContain('ask for the postcode of the job plainly and on its own');
    for (const words of [...(await delivered(said)), text]) {
      expect(words).not.toContain('rent out or manage');
      expect(words).not.toMatch(/own home/);
    }
  });

  // The captain, 5 Nov 2026: asking for a video "and anything you're worried about" is too pushy.
  it('asks for the video plainly, with no invitation to say what worries them', async () => {
    const due = tap({
      thread: thread(
        ['customer', 'Please replace my kitchen mixer tap, plenty of room under the sink'],
        ['agent', 'No worries, we can do that.'],
        ['customer', 'Great'],
      ),
    });
    expect(nextStep(due, 'inbound', config)).toEqual({
      kind: 'ask_video',
      shots: VIDEO_SHOTS.tap_replacement,
    });
    for (const words of [...(await delivered(due)), renderCase(due, 'inbound', config)])
      expect(words).not.toMatch(/worr(?:y|ied) about|anything (?:you're|they are) worried/i);
  });
});

describe('a turn locked to its step', () => {
  const send = (text: string) => ({ text, template: null });

  it('never refuses a route to Ben', () => {
    for (const step of [{ kind: 'ready' }, { kind: 'ask_postcode', invite: true }] as NextStep[]) {
      expect(offStep(step, 'escalate', { target: 'ben', reason: 'complaint', note: 'x' }, [])).toBeNull();
      expect(offStep(step, 'flag_human', { reason: 'other', note: 'x' }, [])).toBeNull();
    }
  });

  it('takes only its step, or a reminder of what is still open', () => {
    const postcode: NextStep = { kind: 'ask_postcode', invite: true };
    expect(offStep(postcode, 'send_message', send(POSTCODE_ASK), [])).toBeNull();
    // The postcode ask with its invitation is still the postcode, asked on its own.
    expect(offStep(postcode, 'send_message', send(POSTCODE_ASK_INVITING), [])).toBeNull();
    expect(
      offStep(
        { kind: 'ask_video', shots: 'the tap' },
        'send_message',
        send('If you can send a quick video of the tap, talking us through it, that helps us price it.'),
        [],
      ),
    ).toBeNull();
    expect(offStep(postcode, 'send_message', send('Which room is it in?'), [])).toMatch(/postcode/);
    expect(
      offStep({ kind: 'ready' }, 'send_message', send('Thanks, we’ll get your price over shortly.'), []),
    ).toBeNull();
    expect(offStep({ kind: 'ready' }, 'send_message', send('Is it a mixer?'), [])).toMatch(/asks nothing/);
    expect(offStep({ kind: 'ready' }, 'transition', { to_stage: 'ready' }, [])).toBeNull();
    expect(offStep({ kind: 'ask_video', shots: 'the tap' }, 'transition', { to_stage: 'ready' }, [])).toMatch(
      /not ready/,
    );
    expect(
      offStep(
        { kind: 'ask_video', shots: 'the tap' },
        'send_message',
        send('Just checking, is the old tap a mixer?'),
        [],
      ),
    ).toBeNull();
    expect(
      offStep({ kind: 'ask_video', shots: 'the tap' }, 'send_message', send("What's the postcode?"), []),
    ).toMatch(/video/);
    expect(offStep({ kind: 'ask_video', shots: 'the tap' }, 'offer_call', { when: 'now' }, [])).toMatch(
      /call offer/,
    );
  });

  it('names the step in each refusal and, after two, refuses what is off it', async () => {
    const c = tap({}, { isolation_valve: { value: true, confidence: 0.95, evidence: 1 } });
    const client = new FakeModelClient({
      lead: ({ n }) =>
        n === 1
          ? {
              tools: [
                { name: 'send_message', input: send('Can you come Thursday? Is it a mixer?') },
                { name: 'send_message', input: send('Is it a mixer? Is it old?') },
              ],
            }
          : n === 2
            ? { tools: [{ name: 'send_message', input: send('Which room is it in?') }] }
            : n === 3
              ? { tools: [{ name: 'send_message', input: send("Thanks. What's the postcode for the job?") }] }
              : { final: { rationale: 'asked', outcome: 'replied', declined: false } },
    });
    const result = await runLeadTurn({
      leadCase: c,
      config,
      trigger: 'inbound',
      ports: { knowledge: () => [] },
      client,
      context: { caseId: 'c', turnId: 't', runId: 'r' },
      now: NOW,
    });
    const refused = result.toolCalls.filter((call) => call.refused).map((call) => call.refused!);
    expect(refused).toHaveLength(3);
    for (const why of refused) expect(why).toMatch(/Next step: ask for the postcode on its own/);
    expect(refused[2]).toMatch(/^the step is the postcode/);
    expect(result.reply?.text).toBe("Thanks. What's the postcode for the job?");
  });
});

// The founder, 26 Nov 2026: "a quick video of the wall it's going on, talking us through it" left a
// customer mounting a TV unsure what we wanted. The ask names the shots for the job and says why.
describe('the video ask', () => {
  type Shots = Parameters<typeof videoShots>[0];
  it('names the shots for the job and says why', () => {
    const tv = { brief: { category: 'tv_mounting', fields: {}, questions: [] } } as unknown as Shots;
    expect(videoShots(tv)).toMatch(/whole wall.*sockets/);
    const line = nextStepLine({ kind: 'ask_video', shots: videoShots(tv) });
    expect(line).toMatch(/whole wall/);
    expect(line).toMatch(/price it without a visit/);
  });

  // The journey map's S5: a text cannot carry a video to us, yet the desk asked texting customers
  // for one. It asks them to email it to their own desk address instead.
  it('asks a texting customer to email the video to their own desk address', async () => {
    const desk = 'hello+k3f8q2rm@example.invalid';
    const described = (channel: LeadCase['channel']) =>
      tap({
        channel,
        deskEmail: desk,
        thread: thread(
          ['customer', 'Please replace my kitchen mixer tap'],
          ['agent', 'Is there plenty of room under the sink?'],
          ['customer', 'Yes plenty'],
        ),
      });
    const shots = videoShots(described('sms'));
    expect(nextStep(described('sms'), 'inbound', config)).toEqual({
      kind: 'ask_video',
      shots,
      emailTo: desk,
    });
    expect(nextStep(described('whatsapp'), 'inbound', config)).toEqual({ kind: 'ask_video', shots });
    const prompt = (await delivered(described('sms'))).join('\n');
    expect(prompt).toContain(`desk email: ${desk}; a text cannot carry a photo or a video to us`);
    expect(prompt).toContain(`emailed to ${desk} since a text cannot carry it to us`);
  });

  it('falls back to plain words for work with no shots named', () => {
    const none = { brief: { category: null, fields: {}, questions: [] } } as unknown as Shots;
    expect(videoShots(none)).toBe('the job and the area around it');
  });
  // HAO-828: on 9 Dec the lock refused "record a short video" because the video-ask words did not
  // know "record", and the turn ended unsent. The send check and the lock read the same words.
  describe('the video ask wordings', () => {
    const video = { kind: 'ask_video', shots: 'the tap' } as const;
    const send = (text: string) => offStep(video, 'send_message', { text, template: null }, []);
    it.each([
      'Could you record a short video of the tap, talking us through it?',
      'Could you film a short video of the tap running? That would be really useful.',
      'Would you be able to do a quick video of the sink area?',
      'If you can make a video of the pipework underneath, that would be great.',
      'A short video walkthrough of the kitchen would be helpful.',
    ])('lets the lock take %s', (text) => {
      expect(send(text)).toBeNull();
      expect(RE_MEDIA_ASK.test(text)).toBe(true);
    });
    it('still refuses a question about the job on the video step', () => {
      expect(send('Is the tap a mixer?')).toMatch(/video/);
    });
  });

  it('ends a turn refused twice in a sent video ask worded "record a short video"', async () => {
    const twoQuestions = 'Is it a mixer tap? And is there room under the sink?';
    const asked =
      'Could you record a short video of the tap, talking us through it? That would be really useful.';
    const say = (text: string) => ({ tools: [{ name: 'send_message', input: { text, template: null } }] });
    const steps = [
      say(twoQuestions),
      say(twoQuestions + ' '),
      say(asked),
      { final: { rationale: 'asked for the video', outcome: 'replied', declined: false } },
    ];
    const client = new FakeModelClient({ lead: ({ n }) => steps[n - 1] ?? steps.at(-1)! });
    const c = tap({
      thread: thread(
        ['customer', 'Please replace my kitchen mixer tap'],
        ['agent', 'Is there plenty of room under the sink?'],
        ['customer', 'Yes plenty'],
      ),
    });
    expect(kind(c)).toBe('ask_video');
    const result = await runLeadTurn({
      leadCase: c,
      config,
      trigger: 'inbound',
      ports: { knowledge: () => [] },
      client,
      context: { caseId: 'c', turnId: 't', runId: 'r' },
      now: NOW,
    });
    expect(result.reply?.text).toBe(asked);
    const refusals = result.toolCalls.filter((call) => call.refused);
    expect(refusals).toHaveLength(2);
    // Each refusal's reason, in the code's words, is on the run record.
    const recorded = result.decisions.filter((d) => d.action === 'send_message.refused');
    expect(recorded.map((d) => d.rationale)).toEqual(refusals.map((call) => call.refused!.slice(0, 300)));
    expect(JSON.stringify(recorded)).not.toContain('mixer');
  });
});
