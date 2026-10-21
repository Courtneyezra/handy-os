import { boundedScope } from './testing';
/**
 * Intent-first routing through the desk (the page's `§routing`, Contract 3 and 3a): every turn's
 * route kept on the conversation with its intent, its continuity and at most two lanes; a third
 * subject held rather than routed (X31); a turn nobody can classify sent to Scoping before ready and
 * to Service after (X30); and a router that fails taking the fallback route, then, if that fails
 * too, holding silently with a page and the card on top (answer 170).
 *
 * Lifted from handyservices-app `server/comms-v2/desk/intent-routing.test.ts`. There the turns came
 * in through the old desk's own gateway; here a turn is put on the conversation and handed to the
 * desk, and what the desk sends is taken by a gate that records it. Quoting, Scheduling and Service
 * are not lanes yet, so a case reads the route the router kept for them and never a specialist's call.
 */
import { describe, expect, it } from 'vitest';
import {
  appendTurn,
  recordFact,
  noFixedLineSource,
  type CaseFile,
  type DeskResult,
  type Intent,
  type TurnMedia,
} from '@handy-os/desk';
import { Desk, type DeskDeps, type DeskPage } from './desk';
import type { GateMessage, OutboundGate } from './gate';
import { FakeModelClient } from './models/clients';
import { onlySalesMessages } from './router';
import { openedOn } from './test-support';
import { emptyKb } from './tools/knowledge';

const reading = (intents: Intent[] | null, over: Record<string, unknown> = {}) => ({
  communication: { kind: 'none', confidence: 1 },
  continuity: 'continue',
  intent: intents?.[0] ?? null,
  asks: (intents ?? []).map((intent) => ({ intent, words: intent })),
  proposedStage: 'scoping',
  party: 'customer',
  exception: null,
  turnKind: 'question',
  ...over,
});
/** The intake's verdict on record (decision 061): a router that fails then loses only the route. */
const intakeRead: DeskDeps['readCommunication'] = async (_file, turn) => ({
  verdict: { kind: 'none', confidence: 1 },
  sourceTurnIds: [turn.id],
  threshold: 0.9,
});
const facts = () => ({ facts: [], assessment: boundedScope, answeredSubjects: [] });

/** One WhatsApp message from the drama customer, as the channel layer would land it. */
interface InboundTurn {
  text: string;
  at: string;
  media: TurnMedia[];
}

function turn(text: string, at: string): InboundTurn {
  return { text, at, media: [] };
}

/**
 * The desk over a scripted model client, one conversation and a gate that records what it is asked
 * to send. `gateway.inbound` lands a customer turn on the conversation (opening it on the first)
 * and hands it to the desk, as the channel layer will.
 */
function desk(handlers: ConstructorParameters<typeof FakeModelClient>[0], extra: Partial<DeskDeps> = {}) {
  const clock = { t: Date.parse('2026-09-11T10:00:00.000Z') };
  const client = new FakeModelClient(handlers);
  const now = () => new Date((clock.t += 1000));
  const sent: GateMessage[] = [];
  const gate: OutboundGate = {
    async send(message) {
      sent.push(message);
      return { outcome: 'sent', turnId: `turn_sent_${sent.length}`, channel: message.channel ?? 'whatsapp' };
    },
  };
  const d = new Desk({
    gate,
    client,
    fixedLines: noFixedLineSource,
    kb: emptyKb,
    now,
    scoping: { describe: async () => ({ ok: false, reason: 'no vision in tests' }) },
    ...extra,
  });
  let file: CaseFile | null = null;
  const gateway = {
    async inbound(t: InboundTurn): Promise<{ kind: 'handled'; file: CaseFile; result: DeskResult }> {
      if (!file) {
        file = openedOn(t.text, t.at);
        return { kind: 'handled', file, result: await d.handleTurn(file, file.turns[0]!) };
      }
      const landed = appendTurn(file, {
        at: t.at,
        channel: 'whatsapp',
        direction: 'inbound',
        partyId: 'p1',
        kind: t.media.length ? 'media' : 'text',
        body: t.text,
        media: t.media,
        runId: null,
        approver: null,
      });
      if (!landed.ok) throw new Error(landed.reason);
      return { kind: 'handled', file, result: await d.handleTurn(file, landed.value) };
    },
  };
  return { client, clock, gateway, sent };
}

describe('intent-first routing on the desk', () => {
  it('one thread moves through quote request, after quote, booking and paying: each stored route shows the intent, the continuity and at most two lanes', async () => {
    const said: Array<[Intent, string]> = [
      ['quote_request', 'continue'],
      ['after_quote', 'shift'],
      ['booking', 'shift'],
      ['paying', 'shift'],
    ];
    const { gateway } = desk({
      router: ({ n }) => reading([said[n - 1]![0]], { continuity: said[n - 1]![1]! }),
      specialist: facts,
      composer: () => ({ reply: 'Thanks Sam.', factIds: [], kbIds: [] }),
    });
    const first = await gateway.inbound(
      turn('Can I get a quote for a leaking tap?', '2026-09-11T10:00:00.000Z'),
    );
    const file = first.file;
    // The quote goes out between the first and second turns.
    file.stage = 'quoted';
    for (const [i, text] of [
      'Does that include parts?',
      "It isn't showing me any dates",
      'Can I pay on completion?',
    ].entries()) {
      await gateway.inbound(turn(text, `2026-09-11T1${i + 1}:00:00.000Z`));
    }
    expect(file.routes.map((r) => [r.intent, r.continuity, r.lanes])).toEqual([
      ['quote_request', 'new_job', ['scoping']],
      ['after_quote', 'shift', ['quoting']],
      ['booking', 'shift', ['scheduling']],
      ['paying', 'shift', ['service']],
    ]);
    expect(file.routes.every((r) => r.lanes.length <= 2 && r.party === 'customer')).toBe(true);
    expect(file.intent).toBe('paying');
    expect(file.intentHistory.map((c) => c.to)).toEqual([
      'quote_request',
      'after_quote',
      'booking',
      'paying',
    ]);
    expect(file.intentHistory.map((c) => c.turnId)).toEqual(file.routes.map((r) => r.turnId));
  });

  it('a turn with three subjects routes two lanes; the third is a held item, and the reply says nothing of it (X31)', async () => {
    const users: string[] = [];
    const { gateway } = desk({
      router: ({ n }) =>
        n === 1 ? reading(['quote_request']) : reading(['after_quote', 'booking', 'paying']),
      specialist: facts,
      composer: ({ user }) => {
        users.push(user);
        return {
          reply: users.length === 1 ? 'What work needs doing?' : 'Thanks Sam.',
          factIds: [],
          kbIds: [],
        };
      },
    });
    const first = await gateway.inbound(turn('Quote for a tap please', '2026-09-11T10:00:00.000Z'));
    first.file.stage = 'quoted';
    const out = await gateway.inbound(
      turn('Does it include parts, when can you come, and how do I pay?', '2026-09-11T11:00:00.000Z'),
    );
    const kept = out.file.routes[1]!;
    expect(kept.lanes).toEqual(['quoting', 'scheduling']);
    expect(kept.held).toEqual([{ intent: 'paying', asked: 'paying', why: 'third_subject' }]);
    const item = out.file.held.find((i) => i.reason.startsWith('third_subject'));
    expect(item).toMatchObject({ asked: 'paying', missing: { kind: 'lane' }, exception: null });
    expect(item?.missing.name).toContain('paying');
    expect(out.file.flags.some((f) => f.itemId === item?.id)).toBe(true);
    expect(users[1]!).toContain('Part of this thread is held for a person');
  });

  it('a turn the router cannot classify goes to Scoping before ready and to Service after (X30)', async () => {
    const { client, gateway } = desk({
      router: () => reading(null, { turnKind: 'other' }),
      specialist: facts,
      composer: () => ({ reply: 'Thanks Sam.', factIds: [], kbIds: [] }),
    });
    const first = await gateway.inbound(turn('hmm', '2026-09-11T10:00:00.000Z'));
    expect(first.file.routes[0]!.lanes).toEqual(['scoping']);
    const scopingCall = (c: { role: string; system: string }) =>
      c.role === 'specialist' && c.system.startsWith('You are the Scoping specialist');
    expect(client.calls.some(scopingCall)).toBe(false); // No job intent to scope yet.
    first.file.stage = 'quoted';
    const before = client.calls.length;
    const later = await gateway.inbound(turn('???', '2026-09-11T11:00:00.000Z'));
    expect(later.file.routes[1]!.lanes).toEqual(['service']);
    expect(client.calls.slice(before).some(scopingCall)).toBe(false);
    expect(later.file.intent).toBeNull();
  });

  it('without a drafter, a ready case runs Scoping on the subjects the router routes to it', async () => {
    const scopingCall = (c: { role: string; system: string }) =>
      c.role === 'specialist' && c.system.startsWith('You are the Scoping specialist');
    const said: Array<[Intent[] | null, string, string]> = [
      [['quote_request'], 'continue', 'enquiry'],
      [['quote_request'], 'further_job', 'enquiry'],
      [['quote_request'], 'continue', 'answer'],
      [['quote_request'], 'continue', 'question'],
      [['booking'], 'shift', 'question'],
      [['general_question'], 'shift', 'question'],
      [null, 'continue', 'other'],
    ];
    const { client, gateway } = desk({
      router: ({ n }) =>
        reading(said[n - 1]![0]!, { continuity: said[n - 1]![1]!, turnKind: said[n - 1]![2]! }),
      specialist: facts,
      composer: () => ({ reply: 'Thanks Sam.', factIds: [], kbIds: [] }),
    });
    const first = await gateway.inbound(turn('Quote for a leaking tap please', '2026-09-11T10:00:00.000Z'));
    const file = first.file;
    file.job.type = 'leaking tap';
    file.job.location = 'NG9 2AB';
    for (const [key, value] of [
      ['job_type', 'leaking tap'],
      ['location', 'NG9 2AB'],
    ])
      recordFact(file, {
        key: key!,
        value: value!,
        source: { kind: 'thread', turnId: file.turns[0]!.id },
        by: 'scoping',
      });
    file.stage = 'ready';
    const ran: boolean[] = [];
    for (const [i, text] of [
      'And while you are here, a loose shelf in the hall',
      'Access is round the back, gate code 1234',
      'Can you send the quote over?',
      'When can you come?',
      'Are you insured?',
      '???',
    ].entries()) {
      const before = client.calls.length;
      await gateway.inbound(turn(text, `2026-09-11T1${i + 1}:00:00.000Z`));
      expect(file.stage, text).toBe('ready');
      ran.push(client.calls.slice(before).some(scopingCall));
    }
    // A second job and an answer on the job in hand (the access) are scoping subjects, routed to Scoping and scoped; a bare
    // quote request is Quoting's alone, and a booking, a general question and an unreadable turn are not Scoping's either.
    expect(file.routes.slice(1).map((r) => r.lanes)).toEqual([
      ['scoping', 'quoting'],
      ['scoping', 'quoting'],
      ['quoting'],
      ['scheduling'],
      ['service'],
      ['service'],
    ]);
    expect(ran).toEqual([true, true, false, false, false, false]);
  });

  it('at ready, a photo under an after-quote reading before the quote is sent brings Scoping in beside Quoting (answer 92)', async () => {
    const scopingCall = (c: { role: string; system: string }) =>
      c.role === 'specialist' && c.system.startsWith('You are the Scoping specialist');
    const said: Array<[Intent, string, string]> = [
      ['quote_request', 'continue', 'enquiry'],
      ['after_quote', 'shift', 'question'],
      ['after_quote', 'continue', 'other'],
    ];
    const { client, gateway } = desk({
      router: ({ n }) =>
        reading([said[n - 1]![0]], { continuity: said[n - 1]![1]!, turnKind: said[n - 1]![2]! }),
      specialist: facts,
      composer: () => ({ reply: 'Thanks Sam.', factIds: [], kbIds: [] }),
    });
    const first = await gateway.inbound(turn('Quote for a leaking tap please', '2026-09-11T10:00:00.000Z'));
    const file = first.file;
    file.job.type = 'leaking tap';
    file.job.location = 'NG9 2AB';
    file.stage = 'ready';
    await gateway.inbound(turn('Can you send the quote over?', '2026-09-11T11:00:00.000Z'));
    const before = client.calls.length;
    await gateway.inbound({
      ...turn('here is the tap', '2026-09-11T12:00:00.000Z'),
      media: [
        {
          id: 'photo_1',
          kind: 'image',
          mime: 'image/jpeg',
          path: '/tmp/tap.jpg',
          url: null,
          description: null,
        },
      ],
    });
    expect(file.stage).toBe('ready');
    expect(file.intent).toBe('after_quote');
    expect(file.routes.slice(1).map((r) => r.lanes)).toEqual([['quoting'], ['scoping', 'quoting']]);
    expect(client.calls.slice(before).some(scopingCall)).toBe(true);
  });

  it('a supplier or a wrong number: nothing sent, no specialist or composer, and the turn listed for Ben on one card (answer 147)', async () => {
    const { client, gateway, sent } = desk({
      router: () => reading(['not_a_customer'], { turnKind: 'other' }),
      specialist: facts,
      composer: () => ({ reply: 'Thanks, how can we help?', factIds: [], kbIds: [] }),
    });
    const first = await gateway.inbound(
      turn('Hi, I supply timber to trades, can I send you our price list?', '2026-09-11T10:00:00.000Z'),
    );
    expect(first.result).toMatchObject({ decision: 'hold', delivered: false, bubbles: [] });
    expect(first.file.routes[0]!).toMatchObject({
      intent: 'not_a_customer',
      lanes: [],
      held: [{ intent: 'not_a_customer', why: 'not_a_customer' }],
    });
    expect(first.file.held).toHaveLength(1);
    expect(first.file.held[0]!).toMatchObject({ exception: null, missing: { kind: 'rule' } });
    expect(first.file.held[0]!.reason).toMatch(/^not_a_customer: /);
    const again = await gateway.inbound(
      turn('Just checking you got my message about the price list', '2026-09-11T11:00:00.000Z'),
    );
    expect(again.result).toMatchObject({ decision: 'hold', delivered: false });
    expect(again.file.held).toHaveLength(1);
    expect(again.file.turns.filter((t) => t.direction === 'outbound')).toEqual([]);
    expect(client.calls.every((c) => c.role === 'router')).toBe(true);
    // Listed for Ben: the one item is what puts the conversation on his list.
    expect(sent).toEqual([]);
  });

  it('a sales pitch: nothing sent, no specialist or composer, nothing held; the file is for the sales list, and a second pitch is the same (answer 149)', async () => {
    const { client, gateway } = desk({
      router: () => reading(['sales'], { turnKind: 'other' }),
      specialist: facts,
      composer: () => ({ reply: 'Thanks, how can we help?', factIds: [], kbIds: [] }),
    });
    const first = await gateway.inbound(
      turn('We can remove your bad reviews, reply for a free audit', '2026-09-11T10:00:00.000Z'),
    );
    expect(first.result).toMatchObject({ decision: 'none', delivered: false, bubbles: [] });
    expect(first.result.note).toMatch(/sales list/);
    expect(first.file.routes[0]!).toMatchObject({
      intent: 'sales',
      lanes: [],
      held: [{ intent: 'sales', why: 'sales' }],
    });
    expect(first.file.intent).toBeNull();
    expect(first.file.held).toEqual([]);
    expect(first.file.stage).toBe('first_contact');
    const again = await gateway.inbound(
      turn('Did you see our offer? Reply YES for the audit', '2026-09-11T11:00:00.000Z'),
    );
    expect(again.result).toMatchObject({ decision: 'none', delivered: false });
    expect(again.file.held).toEqual([]);
    expect(again.file.turns.filter((t) => t.direction === 'outbound')).toEqual([]);
    expect(again.file.sends).toEqual([]);
    expect(client.calls.every((c) => c.role === 'router')).toBe(true);
    // Not held, so not in Needs you: the sales list is its listing, which reads the stored routes.
    expect(onlySalesMessages(again.file)).toBe(true);
  });

  it("a sales pitch on a conversation carrying a customer's own message is sent nothing and listed on Ben's card, since the file cannot be closed away (answers 147, 149)", async () => {
    const { client, gateway } = desk({
      router: ({ n }) =>
        n === 1
          ? reading(['quote_request'], { turnKind: 'enquiry' })
          : reading(['sales'], { turnKind: 'other' }),
      specialist: facts,
      composer: () => ({ reply: 'Thanks Sam, what work needs doing?', factIds: [], kbIds: [] }),
    });
    const enquiry = await gateway.inbound(
      turn('Can I get a quote for a leaking tap?', '2026-09-11T10:00:00.000Z'),
    );
    expect(enquiry.result.decision).toBe('send');
    const pitch = await gateway.inbound(turn('We can remove your bad reviews', '2026-09-11T11:00:00.000Z'));
    expect(pitch.result).toMatchObject({ decision: 'hold', delivered: false, bubbles: [] });
    expect(pitch.file.routes[1]!).toMatchObject({ intent: 'sales', lanes: [] });
    expect(pitch.file.intent).toBe('quote_request');
    expect(pitch.file.held).toHaveLength(1);
    expect(pitch.file.held[0]!.reason).toMatch(/^not_a_customer: /);
    expect(client.calls.filter((c) => c.role === 'composer')).toHaveLength(1);
  });

  it('a turn with no customer subject sends nothing and is listed for Ben even when the model names no lead intent (answer 147)', async () => {
    const { client, gateway } = desk({
      router: () => reading(['not_a_customer'], { intent: null, turnKind: 'other' }),
      specialist: facts,
      composer: () => ({ reply: 'Thanks, how can we help?', factIds: [], kbIds: [] }),
    });
    const out = await gateway.inbound(
      turn('Hi mum, landed safe, will ring you later', '2026-09-11T10:00:00.000Z'),
    );
    expect(out.result).toMatchObject({ decision: 'hold', delivered: false, bubbles: [] });
    expect(out.file.routes[0]!).toMatchObject({
      intent: null,
      lanes: [],
      held: [{ intent: 'not_a_customer', why: 'not_a_customer' }],
    });
    expect(out.file.intent).toBeNull();
    expect(out.file.held).toHaveLength(1);
    expect(out.file.held[0]!.reason).toMatch(/^not_a_customer: /);
    expect(client.calls.every((c) => c.role === 'router')).toBe(true);
  });

  it('a text meant for someone else that the model reads as no subject at all from someone else sends nothing and is listed for Ben (answer 147)', async () => {
    const { client, gateway } = desk({
      router: () => reading(null, { party: 'someone_else', turnKind: 'other' }),
      specialist: facts,
      composer: () => ({ reply: 'Thanks, how can we help?', factIds: [], kbIds: [] }),
    });
    const out = await gateway.inbound(turn('Hi mum, landed safe, love you x', '2026-09-11T10:00:00.000Z'));
    expect(out.result).toMatchObject({ decision: 'hold', delivered: false, bubbles: [] });
    expect(out.file.routes[0]!).toMatchObject({
      intent: null,
      lanes: [],
      held: [{ intent: 'not_a_customer', why: 'not_a_customer' }],
    });
    expect(out.file.held).toHaveLength(1);
    expect(out.file.held[0]!.reason).toMatch(/^not_a_customer: /);
    expect(client.calls.every((c) => c.role === 'router')).toBe(true);
  });

  it('a customer subject the model could not classify stays unclassified (X30): routed to Scoping and answered', async () => {
    const { gateway } = desk({
      router: () => reading(null, { turnKind: 'other' }),
      specialist: facts,
      composer: () => ({ reply: 'How can I help?', factIds: [], kbIds: [] }),
    });
    const out = await gateway.inbound(turn('Hmm, about the thing', '2026-09-11T10:00:00.000Z'));
    expect(out.result).toMatchObject({ decision: 'send', delivered: true });
    expect(out.file.routes[0]!).toMatchObject({ intent: null, lanes: ['scoping'], held: [] });
    expect(out.file.held).toEqual([]);
  });

  it("a misdirected text on a quoted customer's conversation sends nothing and leaves the conversation's intent as it was", async () => {
    const { gateway } = desk({
      router: ({ n }) =>
        n === 1 ? reading(['quote_request']) : reading(['not_a_customer'], { turnKind: 'other' }),
      specialist: facts,
      composer: () => ({ reply: 'Thanks Sam.', factIds: [], kbIds: [] }),
    });
    const first = await gateway.inbound(turn('Quote for a leaking tap please', '2026-09-11T10:00:00.000Z'));
    first.file.stage = 'quoted';
    const out = await gateway.inbound(turn('Hi mum, landed safe', '2026-09-11T11:00:00.000Z'));
    expect(out.result).toMatchObject({ decision: 'hold', delivered: false, bubbles: [] });
    expect(out.file.routes[1]!).toMatchObject({ intent: 'not_a_customer', lanes: [] });
    expect(out.file.intent).toBe('quote_request');
    expect(out.file.intentHistory.map((c) => c.to)).toEqual(['quote_request']);
  });

  it('a mixed turn is answered on its customer subject, the not-a-customer part its own held item, and the route names only the lanes that ran (answers 147, 155)', async () => {
    const scopingCall = (c: { role: string; system: string }) =>
      c.role === 'specialist' && c.system.startsWith('You are the Scoping specialist');
    const { client, gateway } = desk({
      router: () => reading(['not_a_customer', 'quote_request'], { turnKind: 'question' }),
      specialist: facts,
      composer: () => ({
        reply: 'We do gutters, yes. What gutter work needs doing?',
        factIds: [],
        kbIds: [],
      }),
    });
    const out = await gateway.inbound(
      turn('Sorry, wrong number, but do you also do gutters?', '2026-09-11T10:00:00.000Z'),
    );
    expect(out.result).toMatchObject({ decision: 'send', delivered: true });
    expect(client.calls.some(scopingCall)).toBe(true);
    expect(out.file.intent).toBe('quote_request');
    expect(out.file.routes[0]!).toMatchObject({
      intent: 'quote_request',
      lanes: ['scoping'],
      held: [{ intent: 'not_a_customer', why: 'not_a_customer' }],
    });
    expect(out.file.held).toHaveLength(1);
    expect(out.file.held[0]!.reason).toMatch(/^not_a_customer: /);
    expect(out.file.turns.filter((t) => t.direction === 'outbound')).toHaveLength(1);
  });

  it("a not-a-customer listing never puts the composer into held mode nor takes a customer's unanswered question: it is held on its own item", async () => {
    const users: string[] = [];
    const { gateway } = desk({
      router: () => reading(['not_a_customer', 'quote_request'], { turnKind: 'question' }),
      specialist: facts,
      composer: ({ user }) => {
        users.push(user);
        return { reply: '', factIds: [], kbIds: [] };
      },
    });
    const out = await gateway.inbound(
      turn('Sorry, wrong number, but do you also do gutters?', '2026-09-11T10:00:00.000Z'),
    );
    expect(users.length).toBeGreaterThan(0);
    expect(users.every((u) => !u.includes('Part of this thread is held'))).toBe(true);
    const listing = out.file.held.find((i) => i.reason.startsWith('not_a_customer:'));
    expect(listing?.notes).toEqual([]);
    const customer = out.file.held.filter((i) => !i.reason.startsWith('not_a_customer:'));
    expect(customer).toHaveLength(1);
  });

  it('a failed router takes the fallback route and the reply still goes (answer 170)', async () => {
    const pages: DeskPage[] = [];
    const { gateway } = desk(
      {
        router: () => ({ error: 'router down' }),
        specialist: () => ({
          ...facts(),
          facts: [{ key: 'job_type', value: 'repair fallen fence' }],
          answeredSubjects: ['job'],
        }),
        composer: () => ({ reply: 'Thanks Sam, what is the postcode?', factIds: [], kbIds: [] }),
      },
      {
        readCommunication: intakeRead,
        page: async (p) => {
          pages.push(p);
        },
      },
    );
    const out = await gateway.inbound(turn('My fence has blown down', '2026-09-11T10:00:00.000Z'));
    expect(out.result.decision).toBe('send');
    expect(out.result.delivered).toBe(true);
    expect(out.file.routes[0]!).toMatchObject({
      lanes: ['scoping'],
      fallback: { error: 'router down', failed: null, pagedAt: null },
    });
    expect(out.file.held).toEqual([]);
    expect(pages).toEqual([]);
  });

  it('a failed reading whose own output named an exception holds the turn and pages Ben rather than answering it blind (answer 212)', async () => {
    const pages: DeskPage[] = [];
    const { client, gateway } = desk(
      {
        router: () =>
          reading(['quote_request'], {
            asks: [
              { intent: 'trust_doubt', words: '' },
              { intent: 'quote_request', words: '' },
            ],
          }),
        specialist: facts,
        composer: () => ({ reply: 'Thanks Sam, whereabouts are you?', factIds: [], kbIds: [] }),
      },
      {
        readCommunication: intakeRead,
        page: async (p) => {
          pages.push(p);
        },
      },
    );
    // Worded so no R13 belt reads the doubt: the hint is then all the desk has. A scam worry in words the
    // belt reads is re-read in code and answered with Ben's line instead (below).
    const out = await gateway.inbound(
      turn(
        'I am not convinced about this. Anyway I need a new fence panel fitted',
        '2026-09-11T10:00:00.000Z',
      ),
    );
    // Nothing is sent, and nothing was asked to write anything: the turn stops at the router.
    expect(out.result).toMatchObject({ decision: 'hold', delivered: false, bubbles: [] });
    expect(out.file.turns.filter((t) => t.direction === 'outbound')).toEqual([]);
    expect(client.calls.map((c) => c.role)).toEqual(['router']);
    // One card, above every other on Ben's desk, saying what the failed reading named.
    expect(out.file.held).toHaveLength(1);
    expect(out.file.held[0]!).toMatchObject({ onTop: true, missing: { kind: 'rule' } });
    expect(out.file.held[0]!.reason).toBe(
      'router_failed: the desk could not read this message and its reading named trust_doubt, so nothing was sent and it is yours to read',
    );
    // The hint picks none of Ben's lines: the card carries no exception, so nothing downstream can pick one from it.
    expect(out.file.held[0]!.exception).toBeNull();
    expect(out.file.routes[0]!.fallback).toMatchObject({
      named: ['trust_doubt'],
      failed: 'output named trust_doubt',
    });
    expect(out.file.routes[0]!.fallback?.pagedAt).toBeTruthy();
    expect(pages).toHaveLength(1);
    expect(pages[0]!).toMatchObject({ caseId: out.file.id, itemId: out.file.held[0]!.id });
    // The page says what failed, never what the customer wrote.
    expect(pages[0]!.message).not.toMatch(/convinced|fence/);
  });

  it("the same failed reading on words the R13 belt reads is not a hint but a belt: Ben's trust line goes, one item is held and nobody is paged (answers 212, 238)", async () => {
    const pages: DeskPage[] = [];
    const { client, gateway } = desk(
      {
        router: () =>
          reading(['quote_request'], {
            asks: [
              { intent: 'trust_doubt', words: '' },
              { intent: 'quote_request', words: '' },
            ],
          }),
        specialist: facts,
        composer: () => ({ reply: 'Thanks Sam, whereabouts are you?', factIds: [], kbIds: [] }),
      },
      {
        readCommunication: intakeRead,
        page: async (p) => {
          pages.push(p);
        },
      },
    );
    const out = await gateway.inbound(
      turn(
        'How do I know you are not a scam? Anyway I need a new fence panel fitted',
        '2026-09-11T10:00:00.000Z',
      ),
    );
    expect(out.result.decision).toBe('send');
    expect(out.result.delivered).toBe(true);
    expect(out.file.held.map((i) => [i.exception, i.onTop ?? false])).toEqual([['trust_doubt', false]]);
    expect(out.file.routes[0]!.exceptions).toEqual(['trust_doubt']);
    expect(out.file.routes[0]!.fallback).toMatchObject({ failed: null, pagedAt: null });
    expect(out.file.routes[0]!.fallback?.named).toBeUndefined();
    expect(out.file.routes[0]!.nets.some((n) => n.startsWith('R13: trust-doubt words'))).toBe(true);
    expect(pages).toEqual([]);
    expect(client.calls.map((c) => c.role)).toContain('router');
  });

  it('when the fallback route fails too, the file is held silently, a page is recorded and the card is on top (answer 170)', async () => {
    const pages: DeskPage[] = [];
    const { gateway } = desk(
      {
        router: () => ({ error: 'router down' }),
        specialist: () => ({ error: 'down' }),
        composer: () => ({ error: 'down' }),
      },
      {
        readCommunication: intakeRead,
        page: async (p) => {
          pages.push(p);
        },
      },
    );
    const out = await gateway.inbound(turn('My fence has blown down', '2026-09-11T10:00:00.000Z'));
    expect(out.result).toMatchObject({ decision: 'hold', delivered: false, bubbles: [] });
    expect(out.file.turns.filter((t) => t.direction === 'outbound')).toEqual([]);
    expect(out.file.held).toHaveLength(2);
    expect(out.file.held.some((item) => item.reason.includes('No usable scoping assessment'))).toBe(true);
    expect(out.file.held.find((item) => item.reason.startsWith('router_failed: '))!).toMatchObject({
      onTop: true,
      missing: { kind: 'rule' },
    });
    expect(out.file.held.find((item) => item.reason.startsWith('router_failed: '))!.reason).toMatch(
      /^router_failed: /,
    );
    expect(out.file.routes[0]!.fallback).toMatchObject({ error: 'router down', failed: 'composer_failed' });
    expect(out.file.routes[0]!.fallback?.pagedAt).toBeTruthy();
    expect(pages).toHaveLength(1);
    expect(pages[0]!).toMatchObject({
      caseId: out.file.id,
      itemId: out.file.held.find((item) => item.reason.startsWith('router_failed: '))!.id,
    });
    expect(pages[0]!.message).not.toContain('fence');
    // The card goes above every other card on Ben's desk, held ones included: another conversation's ordinary item is not on top.
    const other = await desk({
      router: () => reading(['quote_request'], { exception: 'callback' }),
      specialist: facts,
      composer: () => ({ reply: 'Thanks Sam.', factIds: [], kbIds: [] }),
    }).gateway.inbound(turn('Can you ring me?', '2026-09-11T09:00:00.000Z'));
    expect(other.file.held.length).toBeGreaterThan(0);
    expect(other.file.held.some((i) => i.onTop)).toBe(false);
  });
});
