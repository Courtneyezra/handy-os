/** The intent-first router: structured output, the lanes from the registry, the fallback when the model fails, the belts under it, and the route kept on the conversation. */
import { describe, expect, it } from 'vitest';
import { communicationBlocks, withPreferenceEvidence } from './communication';
import {
  BUBBLE_CEILING,
  BUBBLE_MAX_CHARS,
  appendTurn,
  customerTurnOf,
  recordFact,
  renderSms,
  renderWhatsApp,
  shortenBriefFor,
  startFromPerson,
  type CaseFile,
  type Intent,
  type TurnMedia,
} from '@handy-os/desk';
import { buildComposerUser } from '../composer';
import { FakeModelClient } from '../models/clients';
import {
  NO_BELTS,
  isSalesMessageTurn,
  isSalesRoute,
  keepRoute,
  netFired,
  noteNet,
  onlySalesMessages,
  quoteExistsOn,
  route,
  routerOutputSchema,
  type QuotingRouteHook,
} from '.';
import { openedOn, readingFor } from '../test-support';

const fixture = (text: string): CaseFile => openedOn(text);

/**
 * The Quoting lane's part in a route, as handyservices-app's `applyQuotingRoute` kept it, for the
 * cases that route money on a live quote: a portal action is Quoting's turn, and money on a quote
 * live for figures is Quoting's to answer from the quote's own lines.
 */
const quotingHook: QuotingRouteHook = (file, turn, out, liveFigureRefs) => {
  if (turn.kind === 'portal_action') {
    out.subjects = ['quoting'];
    out.exception = null;
    out.turnKind = 'acknowledgement';
    return { moneyToQuoting: false };
  }
  const ref = file.job.quoteRef;
  if (out.exception === 'money' && ref && liveFigureRefs.has(ref)) {
    out.exception = null;
    if (!out.subjects.includes('quoting')) out.subjects.unshift('quoting');
    return { moneyToQuoting: true };
  }
  return { moneyToQuoting: false };
};

const reading = (over: Record<string, unknown> = {}) => ({
  ...readingFor('scoping'),
  proposedStage: 'scoping',
  party: 'customer',
  exception: null,
  turnKind: 'enquiry',
  ...over,
});
const asks = (...intents: Intent[]) => ({
  intent: intents[0]!,
  asks: intents.map((intent) => ({ intent, words: intent })),
});

describe('route', () => {
  it("takes the model's reading, maps each subject to its lanes through the registry and records the call", async () => {
    const file = fixture('Leaking tap. When can you come?');
    const client = new FakeModelClient({
      router: () => reading({ ...asks('booking', 'quote_request'), turnKind: 'question' }),
    });
    const r = await route(file, file.turns[0]!, client);
    expect(r.subjects).toEqual(['scheduling', 'scoping']);
    expect(r).toMatchObject({
      intent: 'booking',
      continuity: 'new_job',
      held: [],
      fallback: false,
      party: 'customer',
    });
    expect(r.call.model).toBe('claude-haiku-5-5');
    expect(r.call.effort).toBe('low');
    expect(r.error).toBeNull();
    // Step 1: the model is told what the conversation is about now.
    expect(client.calls[0]!.user).toContain('Conversation intent now: none yet.');
  });
  it('falls back to Scoping before ready and to Service after when the model fails, never inventing a lane (answer 170; X28)', async () => {
    const file = fixture('hello');
    const r = await route(file, file.turns[0]!, new FakeModelClient({ router: () => ({ error: 'boom' }) }));
    expect(r).toMatchObject({ subjects: ['scoping'], fallback: true, error: 'boom', intent: null, held: [] });
    file.stage = 'quoted';
    const after = await route(
      file,
      file.turns[0]!,
      new FakeModelClient({ router: () => ({ refused: true }) }),
    );
    expect(after).toMatchObject({ subjects: ['service'], fallback: true });
    // An intent outside the catalogue is a reading that failed, so the fallback route too.
    const bad = await route(
      file,
      file.turns[0]!,
      new FakeModelClient({ router: () => reading({ intent: 'haggling' }) }),
    );
    expect(bad.fallback).toBe(true);
    expect(bad.error).toBeTruthy();
  });
  it('a turn the router cannot classify goes to Scoping before ready and to Service after, and is not a failure (X30)', async () => {
    const file = fixture('hmm');
    const none = () => reading({ intent: null, asks: [], turnKind: 'other' });
    const before = await route(file, file.turns[0]!, new FakeModelClient({ router: none }));
    expect(before).toMatchObject({ subjects: ['scoping'], fallback: false, error: null, intent: null });
    for (const stage of ['ready', 'quoted', 'booked'] as const) {
      file.stage = stage;
      expect(
        (await route(file, file.turns[0]!, new FakeModelClient({ router: none }))).subjects,
        stage,
      ).toEqual(['service']);
    }
  });
  it('routes at most two lanes: a third subject is a held item, never a third lane (X31)', async () => {
    const file = fixture('Does the quote include parts, when can you come, and how do I pay?');
    file.stage = 'quoted';
    file.intent = 'after_quote';
    const r = await route(
      file,
      file.turns[0]!,
      new FakeModelClient({
        router: () => reading({ ...asks('after_quote', 'booking', 'paying'), turnKind: 'question' }),
      }),
    );
    expect(r.subjects).toEqual(['quoting', 'scheduling']);
    expect(r.held).toEqual([{ intent: 'paying', asked: 'paying', why: 'third_subject' }]);
  });
  it('gives each subject its leading lane before any subject gets a second one', async () => {
    // A further job at ready is served by Scoping and Quoting; a booking question beside it still gets Scheduling.
    const file = fixture('A loose shelf too. When can you come?');
    file.stage = 'ready';
    file.intent = 'quote_request';
    const r = await route(
      file,
      file.turns[0]!,
      new FakeModelClient({
        router: () =>
          reading({ continuity: 'further_job', ...asks('quote_request', 'booking'), turnKind: 'question' }),
      }),
    );
    expect(r.subjects).toEqual(['scoping', 'scheduling']);
    expect(r.held).toEqual([]);
    const alone = await route(
      file,
      file.turns[0]!,
      new FakeModelClient({
        router: () => reading({ continuity: 'further_job', ...asks('quote_request'), turnKind: 'enquiry' }),
      }),
    );
    expect(alone).toMatchObject({ continuity: 'further_job', subjects: ['scoping', 'quoting'] });
  });
  it('at ready, a bare quote request goes to Quoting alone; a turn answering the job in hand is a scoping subject (the catalogue: "Scoping, then Quoting once ready")', async () => {
    const file = fixture('Can you do the quote for that then?');
    file.stage = 'ready';
    file.intent = 'quote_request';
    const bare = await route(
      file,
      file.turns[0]!,
      new FakeModelClient({ router: () => reading({ ...asks('quote_request'), turnKind: 'question' }) }),
    );
    expect(bare).toMatchObject({ continuity: 'continue', subjects: ['quoting'], held: [] });
    const withDate = await route(
      file,
      file.turns[0]!,
      new FakeModelClient({
        router: () => reading({ ...asks('quote_request', 'booking'), turnKind: 'question' }),
      }),
    );
    expect(withDate.subjects).toEqual(['quoting', 'scheduling']);
    // A photo, an answer to our question (the access) or a promise of more routes Scoping at ready.
    const photo = fixture('');
    photo.stage = 'ready';
    photo.intent = 'quote_request';
    photo.turns[0]!.media.push({
      id: 'photo_1',
      kind: 'image',
      mime: 'image/jpeg',
      path: '/tmp/tap.jpg',
      url: null,
      description: null,
    });
    const pictured = await route(
      photo,
      photo.turns[0]!,
      new FakeModelClient({ router: () => reading({ ...asks('quote_request'), turnKind: 'other' }) }),
    );
    expect(pictured).toMatchObject({ continuity: 'continue', subjects: ['scoping', 'quoting'], held: [] });
    const access = await route(
      file,
      file.turns[0]!,
      new FakeModelClient({ router: () => reading({ ...asks('quote_request'), turnKind: 'answer' }) }),
    );
    expect(access.subjects).toEqual(['scoping', 'quoting']);
    const more = await route(
      file,
      file.turns[0]!,
      new FakeModelClient({
        router: () =>
          reading({
            intent: 'not_ready_or_more',
            asks: [{ intent: 'not_ready_or_more', words: 'photos tomorrow' }],
            turnKind: 'promise_of_more',
          }),
      }),
    );
    expect(more.subjects).toEqual(['scoping', 'quoting']);
  });
  it('a job read off a call alone keeps Scoping on every customer turn until the conversation confirms it, however the router reads the turn (answer 186)', async () => {
    const file = fixture('call');
    file.stage = 'scoping';
    file.intent = 'quote_request';
    file.turns[0]!.kind = 'call_transcript';
    recordFact(file, {
      key: 'job_type',
      value: 'fence panel blown down',
      source: { kind: 'thread', turnId: file.turns[0]!.id },
      by: 'call_reader',
    });
    const r = appendTurn(file, {
      partyId: 'p1',
      direction: 'inbound',
      at: '2026-09-11T10:05:00.000Z',
      channel: 'whatsapp',
      kind: 'text',
      body: 'yes, it is the fence panel we spoke about',
      media: [],
      runId: null,
      approver: null,
    });
    if (!r.ok) throw new Error(r.reason);
    const turn = r.value;
    const after = await route(
      file,
      turn,
      new FakeModelClient({ router: () => reading({ ...asks('after_quote'), turnKind: 'enquiry' }) }),
    );
    expect(after.subjects).toContain('scoping');
    const chase = await route(
      file,
      turn,
      new FakeModelClient({ router: () => reading({ ...asks('chasing_quote'), turnKind: 'question' }) }),
    );
    expect(chase.subjects).toEqual(['scoping', 'quoting']);
    // Once their own message names the job, a chase is Quoting's alone again.
    recordFact(file, {
      key: 'job_type',
      value: 'fence panel blown down',
      source: { kind: 'thread', turnId: turn.id },
      by: 'scoping',
    });
    const confirmed = await route(
      file,
      turn,
      new FakeModelClient({ router: () => reading({ ...asks('chasing_quote'), turnKind: 'question' }) }),
    );
    expect(confirmed.subjects).toEqual(['quoting']);
  });
  it('an intent the catalogue handles without a lane routes to none and holds nothing but a not-a-customer listing; "more to follow" keeps the current lane', async () => {
    const file = fixture('We can get your business more reviews');
    // "Not a customer: sales": nothing sent, no lane, no composer; the stored route (intent `sales`, no lane) is what lists the file for one-tap close (answer 149).
    const sales = await route(
      file,
      file.turns[0]!,
      new FakeModelClient({ router: () => reading({ ...asks('sales'), turnKind: 'other' }) }),
    );
    expect(sales).toMatchObject({
      intent: 'sales',
      subjects: [],
      exceptions: [],
      held: [{ intent: 'sales', why: 'sales' }],
      sendNothing: true,
    });
    expect(isSalesRoute(keepRoute(file, file.turns[0]!, sales))).toBe(true);
    expect(isSalesMessageTurn(file, file.turns[0]!)).toBe(true);
    expect(file.intent).toBeNull();
    for (const who of ['I supply timber, can I send you our price list?', 'Sorry, wrong number']) {
      const other = fixture(who);
      const r = await route(
        other,
        other.turns[0]!,
        new FakeModelClient({ router: () => reading({ ...asks('not_a_customer'), turnKind: 'other' }) }),
      );
      expect(r, who).toMatchObject({
        intent: 'not_a_customer',
        subjects: [],
        held: [{ intent: 'not_a_customer', why: 'not_a_customer' }],
        sendNothing: true,
      });
    }
    file.intent = 'booking';
    const later = await route(
      file,
      file.turns[0]!,
      new FakeModelClient({
        router: () => reading({ ...asks('not_ready_or_more'), turnKind: 'promise_of_more' }),
      }),
    );
    expect(later).toMatchObject({ subjects: ['scheduling'], continuity: 'continue', held: [] });
  });
  it('"Sorry, wrong number, but do you also do gutters?": the prompt makes the customer question its own ask, and the split reading routes it with the wrong number held (answers 147, 155)', async () => {
    const file = fixture('Sorry, wrong number, but do you also do gutters?');
    const client = new FakeModelClient({
      router: () =>
        reading({
          intent: 'not_a_customer',
          asks: [
            { intent: 'not_a_customer', words: 'Sorry, wrong number' },
            { intent: 'general_question', words: 'do you also do gutters?' },
          ],
          turnKind: 'question',
        }),
    });
    const r = await route(file, file.turns[0]!, client);
    expect(client.calls[0]!.system).toContain(
      'covers only the non-customer part, so a customer question beside a wrong-number or supplier preamble',
    );
    expect(r).toMatchObject({
      intent: 'general_question',
      subjects: ['service'],
      held: [{ intent: 'not_a_customer', asked: 'Sorry, wrong number', why: 'not_a_customer' }],
      sendNothing: false,
    });
  });
  it('a customer turn the model reads as a customer ask holds nothing, however it opens (answers 147, 155)', async () => {
    for (const text of [
      'Wrong number on the invoice, it says 3 hours',
      'Wrong person turned up yesterday',
      'Sorry, wrong number, but do you also do gutters?',
      "I gave you the wrong number for the door code, it's 4521",
      "I've got the wrong number of hinges, can you bring two more?",
    ]) {
      const plain = fixture(text);
      const p = await route(
        plain,
        plain.turns[0]!,
        new FakeModelClient({ router: () => reading({ ...asks('quote_request'), turnKind: 'question' }) }),
      );
      expect(p, text).toMatchObject({ subjects: ['scoping'], held: [], sendNothing: false });
    }
  });
  it('a turn made of nothing but sales pitches is stored as sales whatever the model named as its lead intent, and a pitch beside a customer subject is held as its own part (answers 147, 149)', async () => {
    const pitch = fixture('We can remove your bad reviews');
    const unnamed = await route(
      pitch,
      pitch.turns[0]!,
      new FakeModelClient({
        router: () =>
          reading({
            intent: null,
            asks: [{ intent: 'sales', words: 'We can remove your bad reviews' }],
            turnKind: 'other',
          }),
      }),
    );
    expect(unnamed).toMatchObject({
      intent: 'sales',
      subjects: [],
      held: [{ intent: 'sales', why: 'sales' }],
      sendNothing: true,
    });
    expect(isSalesRoute(keepRoute(pitch, pitch.turns[0]!, unnamed))).toBe(true);
    // A pitch beside a supplier's words is not a customer either, but it is not a sales turn: listed on Ben's card, not the sales list.
    const both = fixture('We supply timber and we can also get you more reviews');
    const mixed = await route(
      both,
      both.turns[0]!,
      new FakeModelClient({
        router: () =>
          reading({
            intent: 'sales',
            asks: [
              { intent: 'sales', words: 'more reviews' },
              { intent: 'not_a_customer', words: 'we supply timber' },
            ],
            turnKind: 'other',
          }),
      }),
    );
    expect(mixed).toMatchObject({ intent: 'sales', sendNothing: true });
    expect(isSalesRoute(keepRoute(both, both.turns[0]!, mixed))).toBe(true);
    // Beside a customer subject the customer's question is the intent, answered as usual, and the pitch is its own held part.
    const customer = fixture('We can get you more reviews. Also, do you do gutters?');
    const r = await route(
      customer,
      customer.turns[0]!,
      new FakeModelClient({
        router: () =>
          reading({
            intent: 'sales',
            asks: [
              { intent: 'sales', words: 'more reviews' },
              { intent: 'general_question', words: 'do you do gutters?' },
            ],
            turnKind: 'question',
          }),
      }),
    );
    expect(r).toMatchObject({
      intent: 'general_question',
      subjects: ['service'],
      held: [{ intent: 'sales', asked: 'more reviews', why: 'sales' }],
      sendNothing: false,
    });
    expect(isSalesRoute(keepRoute(customer, customer.turns[0]!, r))).toBe(false);
    expect(isSalesMessageTurn(customer, customer.turns[0]!)).toBe(false);
    expect(onlySalesMessages(customer)).toBe(false);
    expect(onlySalesMessages(pitch)).toBe(true);
  });
  it('a turn with no customer subject sends nothing even when the model names no lead intent; a customer subject nobody classified stays unclassified (X30)', async () => {
    const file = fixture('Hi mum, landed safe');
    const none = await route(
      file,
      file.turns[0]!,
      new FakeModelClient({
        router: () =>
          reading({
            intent: null,
            asks: [{ intent: 'not_a_customer', words: 'Hi mum, landed safe' }],
            turnKind: 'other',
          }),
      }),
    );
    expect(none).toMatchObject({
      intent: null,
      subjects: [],
      exceptions: [],
      held: [{ intent: 'not_a_customer', why: 'not_a_customer' }],
      sendNothing: true,
    });
    const odd = fixture('Hmm');
    const unclassified = await route(
      odd,
      odd.turns[0]!,
      new FakeModelClient({ router: () => reading({ intent: null, asks: [], turnKind: 'other' }) }),
    );
    expect(unclassified).toMatchObject({ intent: null, subjects: ['scoping'], sendNothing: false });
  });
  it("a not-a-customer turn names no lane and no exception even where a hook would add one, and never rewrites the conversation's intent", async () => {
    const file = fixture('We supply timber, our price is £40 a length, how much do you pay now?');
    file.intent = 'after_quote';
    file.job.quoteRef = 'q-live';
    const r = await route(
      file,
      file.turns[0]!,
      new FakeModelClient({
        router: () => reading({ ...asks('not_a_customer'), exception: 'money', turnKind: 'other' }),
      }),
      new Set(['q-live']),
      new Set<string>(),
      { quoting: quotingHook },
    );
    expect(r).toMatchObject({ intent: 'not_a_customer', subjects: [], exceptions: [], sendNothing: true });
    const kept = keepRoute(file, file.turns[0]!, r);
    expect(kept).toMatchObject({ intent: 'not_a_customer', lanes: [], exceptions: [] });
    expect(file.intent).toBe('after_quote');
  });
  it("step 2: continue, shift or a further job, checked against the conversation's stored intent", async () => {
    const file = fixture('Does that include parts?');
    file.intent = 'quote_request';
    const at = async (said: string, ...intents: Intent[]) =>
      (
        await route(
          file,
          file.turns[0]!,
          new FakeModelClient({ router: () => reading({ continuity: said, ...asks(...intents) }) }),
        )
      ).continuity;
    expect(await at('continue', 'quote_request')).toBe('continue');
    expect(await at('shift', 'after_quote')).toBe('shift');
    // A "continue" that names another intent is the shift it is.
    expect(await at('continue', 'after_quote')).toBe('shift');
    expect(await at('further_job', 'quote_request')).toBe('further_job');
  });
  it('names the party addressed rather than fixing it to the customer (drift rows 18 and 72)', async () => {
    const file = fixture('I manage the flat for Mrs Lee, is the job still booked for Tuesday?');
    const r = await route(
      file,
      file.turns[0]!,
      new FakeModelClient({
        router: () =>
          reading({ ...asks('someone_else_existing_job'), party: 'someone_else', turnKind: 'question' }),
      }),
    );
    expect(r).toMatchObject({ party: 'someone_else', subjects: ['service'] });
  });
  it.each([
    'There is no gas supply to the cooker. Can you fix it?',
    'The boiler is working intermittently and needs servicing',
    'The boiler works but keeps losing pressure',
    'The boiler is fine and needs servicing',
    'The boiler is working, it needs servicing',
    'The boiler is fine, can you service it?',
    'The boiler works except it is leaking',
    'The boiler is working sometimes',
    'The boiler is working mostly',
    'The boiler is working on and off',
    'The boiler is working not always',
    'The boiler is fine, please repair it',
    'The boiler is fine and keeps losing pressure',
    'No gas coming through to the cooker.',
    "It's not gas coming through, the supply is faulty.",
  ])('keeps gas faults and requests regulated under either model reading: %s', async (text) => {
    for (const regulated of [false, true]) {
      const file = fixture(text);
      const routed = await route(
        file,
        file.turns[0]!,
        new FakeModelClient({
          router: () => reading(regulated ? { ...asks('regulated_work'), exception: 'regulated' } : {}),
        }),
      );
      expect(routed.belts.regulated).toBeTruthy();
      expect(routed.exceptions).toContain('regulated');
    }
  });

  it.each(['.', '!', '?', ';', '\n'])(
    'keeps unrelated plumbing after %j out of regulated routing',
    async (boundary) => {
      const text = `The boiler is fine${boundary} The radiator valve is leaking`;
      const file = fixture(text);
      const routed = await route(
        file,
        file.turns[0]!,
        new FakeModelClient({
          router: () => reading({ ...asks('regulated_work'), exception: 'regulated' }),
        }),
      );
      expect(routed.belts.regulated).toBeNull();
      expect(routed.exceptions).not.toContain('regulated');
    },
  );

  it('the belts: regulated and money hold whatever the model read, and each firing is stored with the route (`§nets` R1, R2)', async () => {
    const gas = fixture('my gas fire is not lighting');
    const r1 = await route(gas, gas.turns[0]!, new FakeModelClient({ router: () => reading() }));
    expect(r1.exceptions).toEqual(['regulated']);
    expect(r1.nets.some((n) => n.startsWith('R1:') && n.includes('gas fire'))).toBe(true);
    // Price words after a quote exists: the money belt holds whatever the model read.
    const money = fixture('How much roughly?');
    money.stage = 'quoted';
    const r2 = await route(
      money,
      money.turns[0]!,
      new FakeModelClient({ router: () => reading({ ...readingFor('quoting'), turnKind: 'question' }) }),
    );
    expect(r2.exceptions).toEqual(['money']);
    expect(r2.belts.money).toBeTruthy();
    expect(
      r2.nets.some((n) => n.startsWith('R2:') && n.includes('after a quote') && n.includes('held for Ben')),
    ).toBe(true);
    // The customer says it is not gas: neither the belt nor the model's reading of regulated work holds
    // it (the sweep's s030), while a real gas job beside the same words still does.
    const denied = fixture("It's just the radiator valve, not the boiler or anything gas");
    const r4 = await route(
      denied,
      denied.turns[0]!,
      new FakeModelClient({
        router: () => reading({ ...asks('regulated_work'), exception: 'regulated' }),
      }),
    );
    expect(r4.belts.regulated).toBeNull();
    expect(r4.exceptions).not.toContain('regulated');
    // Scoreboard 3's s038: a bare "not the boiler" mid-clause, and "its not gas btw" on a later turn.
    for (const words of [
      'think its just the valve not the boiler',
      'its not gas btw just the valve dripping',
    ]) {
      const later = fixture(words);
      const r = await route(
        later,
        later.turns[0]!,
        new FakeModelClient({ router: () => reading({ ...asks('regulated_work'), exception: 'regulated' }) }),
      );
      expect(r.belts.regulated, words).toBeNull();
      expect(r.exceptions, words).not.toContain('regulated');
    }
    const stated = fixture('Not the boiler, but the gas hob will not light either');
    const r5 = await route(
      stated,
      stated.turns[0]!,
      new FakeModelClient({ router: () => reading({ exception: 'regulated' }) }),
    );
    expect(r5.exceptions).toContain('regulated');
    const quote = fixture('Can I get a quote for a fence panel?');
    const r3 = await route(
      quote,
      quote.turns[0]!,
      new FakeModelClient({ router: () => reading({ proposedStage: 'first_contact' }) }),
    );
    expect(r3.exceptions).toEqual([]);
    expect(r3.nets).toEqual([]);
  });
  it('R2 before any quote: "how much?" about the jobs they have listed holds nothing, whatever the model read (answer 164); a fee, a discount or a haggle is still Ben\'s', async () => {
    /** The jobs listed on an earlier turn and recorded by Scoping, then the price question as the next turn. */
    const listedThen = (body: string) => {
      const f = fixture('Fence panel blown down and the side gate is hanging off, NG7 1AA');
      recordFact(f, {
        key: 'job_type',
        value: 'fence panel and side gate',
        source: { kind: 'thread', turnId: f.turns[0]!.id },
        by: 'scoping',
      });
      const t = appendTurn(f, {
        partyId: 'p1',
        direction: 'inbound',
        at: '2026-09-11T10:05:00.000Z',
        channel: 'whatsapp',
        kind: 'text',
        body,
        media: [],
        runId: null,
        approver: null,
      });
      if (!t.ok) throw new Error(t.reason);
      return { f, t: t.value };
    };
    const money = () =>
      new FakeModelClient({ router: () => reading({ exception: 'money', turnKind: 'question' }) });
    const both = listedThen('How much for both?');
    const r = await route(both.f, both.t, money());
    expect(r.exceptions).toEqual([]);
    expect(r.moneyToQuoting).toBe(false);
    expect(r.moneyBeforeQuote).toBe(true);
    expect(r.nets).toEqual([
      'R2: price words before any quote ("How much"): no hold, no figure and no timeframe; the price comes with the quote (answer 164)',
    ]);
    // A draft with Ben is not a quote the customer has: still nothing held.
    both.f.stage = 'ready';
    both.f.job.quoteRef = 'q-draft';
    expect((await route(both.f, both.t, money())).exceptions).toEqual([]);
    // An hour of work is a duration, not a rate.
    for (const text of [
      'How much? It should only take an hour or so',
      "It's about an hour's job, how much?",
    ]) {
      const d = listedThen(text);
      const out = await route(d.f, d.t, money());
      expect(out.exceptions, text).toEqual([]);
      expect(out.moneyBeforeQuote, text).toBe(true);
    }
    // A rate, a fee, a discount or a haggle is Ben's even with the jobs listed.
    for (const text of [
      'Do you charge a call-out fee?',
      'Any discount if I pay cash?',
      'Is that the best you can do?',
      'What is your hourly rate?',
      'What do you charge per hour?',
      'How much is it an hour?',
      'Is it £40 an hour?',
      'What is your minimum charge?',
      'What are your rates?',
    ]) {
      const d = listedThen(text);
      const out = await route(d.f, d.t, money());
      expect(out.exceptions, text).toEqual(['money']);
    }
    // With no job recorded on the file, price words are Ben's, a job named in the same turn included.
    for (const text of [
      'Fence panel and the gate. How much for both?',
      'How much do you charge?',
      'How much do you guys charge in Nottingham?',
    ]) {
      const bare = fixture(text);
      const unlisted = await route(bare, bare.turns[0]!, money());
      expect(unlisted.exceptions, text).toEqual(['money']);
      expect(unlisted.moneyBeforeQuote, text).toBeUndefined();
      expect(
        unlisted.nets.filter((n) => n.startsWith('R2:')),
        text,
      ).toEqual([expect.stringMatching(/^R2: price words before any quote \(.*\): held for Ben/)]);
    }
    // Scoping's reading of the listing came back unusable and recorded no job (answer 215: answered, no page).
    // The listing is the customer's act, kept on the file as the route of their earlier turn, so the price
    // words still stand down (the Braintrust case R2.6, held for Ben on every trial before this read).
    const keptThen = async (
      earlier: unknown,
      body: string,
      first = 'Fence panel blown down and the side gate is hanging off, NG7 1AA',
    ) => {
      const f = fixture(first);
      keepRoute(f, f.turns[0]!, await route(f, f.turns[0]!, new FakeModelClient({ router: () => earlier })));
      expect(f.job.type).toBeNull();
      const t = appendTurn(f, {
        partyId: 'p1',
        direction: 'inbound',
        at: '2026-09-11T10:05:00.000Z',
        channel: 'whatsapp',
        kind: 'text',
        body,
        media: [],
        runId: null,
        approver: null,
      });
      if (!t.ok) throw new Error(t.reason);
      return route(f, t.value, money());
    };
    const unrecorded = await keptThen(reading(), 'How much for both?');
    expect(unrecorded.moneyBeforeQuote).toBe(true);
    expect(unrecorded.exceptions).toEqual([]);
    expect(unrecorded.nets).toEqual([
      'R2: price words before any quote ("How much"): no hold, no figure and no timeframe; the price comes with the quote (answer 164)',
    ]);
    // The same where the router named the quote request as one subject beside another.
    expect(
      (
        await keptThen(
          reading({ ...asks('general_question', 'quote_request'), turnKind: 'question' }),
          'How much for both?',
        )
      ).moneyBeforeQuote,
    ).toBe(true);
    // An earlier turn that listed no job (a question about the business) leaves the price words Ben's.
    const unlistedEarlier = await keptThen(
      reading({ ...asks('general_question'), turnKind: 'question' }),
      'How much do you charge?',
    );
    expect(unlistedEarlier.moneyBeforeQuote).toBeUndefined();
    expect(unlistedEarlier.exceptions).toEqual(['money']);
    // A turn that was nothing but a request for a quote listed no job (answer 164's "has listed jobs"): Ben's, as before (answer 21).
    const bareEarlier = await keptThen(reading(), 'How much?', 'Hi, can I get a quote please?');
    expect(bareEarlier.exceptions).toEqual(['money']);
    expect(bareEarlier.moneyBeforeQuote).toBeUndefined();
    expect(bareEarlier.nets.filter((n) => n.startsWith('R2:'))).toEqual([
      expect.stringMatching(/^R2: price words before any quote \(.*\): held for Ben/),
    ]);
    // A quote request that names work is a listing.
    expect(
      (await keptThen(reading(), 'How much?', 'Can I get a quote for a leaking tap?')).moneyBeforeQuote,
    ).toBe(true);
    // A listing the router failed to read as well recorded nothing anywhere: Ben's, as before.
    const bothFailed = await keptThen({ error: 'boom' }, 'How much for both?');
    expect(bothFailed.moneyBeforeQuote).toBeUndefined();
    expect(bothFailed.exceptions).toEqual(['money']);
    // The belt reads the turn's own words, so a reading that failed stands the price down the same way on the fallback route.
    const failed = listedThen('How much for both?');
    const fell = await route(failed.f, failed.t, new FakeModelClient({ router: () => ({ error: 'boom' }) }));
    expect(fell.fallback).toBe(true);
    expect(fell.moneyBeforeQuote).toBe(true);
    expect(fell.exceptions).toEqual([]);
    // Once a quote has gone (or a booking exists), the belt holds again.
    for (const after of [{ stage: 'quoted' as const }, { stage: 'scoping' as const, bookingRef: 'b1' }]) {
      const f = listedThen('How much for both?');
      f.f.stage = after.stage;
      if ('bookingRef' in after) f.f.job.bookingRef = after.bookingRef ?? null;
      expect(
        (await route(f.f, f.t, new FakeModelClient({ router: () => reading({ turnKind: 'question' }) })))
          .exceptions,
        JSON.stringify(after),
      ).toEqual(['money']);
    }
  });
  it('an ask the model names by an exception rather than an intent fails to parse, and the failed reading is asked what it named (answer 212)', async () => {
    // Words no belt reads, so the hint is all the desk has of the refund the failed output named.
    const file = fixture('I am not paying for that. Anyway I need a new fence panel fitted, NG7 1AA');
    const r = await route(
      file,
      file.turns[0]!,
      new FakeModelClient({
        router: () =>
          reading({
            exception: null,
            intent: 'quote_request',
            asks: [
              { intent: 'refund', words: 'I am not paying for that' },
              { intent: 'quote_request', words: 'I need a new fence panel fitted, NG7 1AA' },
            ],
          }),
      }),
    );
    expect(r.fallback).toBe(true);
    // The reading failed, so nothing was read from it: no exception, no held ask, the fallback lane.
    expect(r.subjects).toEqual(['scoping']);
    expect(r.exceptions).toEqual([]);
    expect(r.held).toEqual([]);
    expect(r.sendNothing).toBe(false);
    // What the failed output NAMED is carried as a hint, and only as a hint: the desk holds the turn and
    // pages Ben on it (desk.ts), nothing here turns it into an exception, a lane or an intent.
    expect(r.fallbackNamed).toEqual(['refund']);
    expect(r.intent).toBeNull();
    expect(r.asks).toEqual([]);
    expect(keepRoute(file, file.turns[0]!, r)?.fallback).toMatchObject({ named: ['refund'] });
    // The router holds nothing itself, on this turn as on any other.
    expect(file.held).toEqual([]);
    // The captain's own case, the tier-one stop this skipped: a trust doubt beside a quote request. Since
    // R13 the words themselves are re-read in code, so the belt raises it and no hint is needed (answer 212);
    // worded so no belt reads it, the hint is what remains.
    const doubt = fixture(
      'How do I know you are not a scam? Anyway I need a new fence panel fitted, NG7 1AA',
    );
    const d = await route(
      doubt,
      doubt.turns[0]!,
      new FakeModelClient({
        router: () =>
          reading({
            intent: 'quote_request',
            asks: [
              { intent: 'trust_doubt', words: '' },
              { intent: 'quote_request', words: '' },
            ],
          }),
      }),
    );
    expect(d.fallback).toBe(true);
    expect(d.exceptions).toEqual(['trust_doubt']);
    expect(d.belts.trust_doubt).toBe('scam');
    expect(d.fallbackNamed).toEqual([]);
    const unread = fixture('Hmm, not sure about this. Anyway I need a new fence panel fitted, NG7 1AA');
    const u = await route(
      unread,
      unread.turns[0]!,
      new FakeModelClient({
        router: () =>
          reading({
            intent: 'quote_request',
            asks: [
              { intent: 'trust_doubt', words: '' },
              { intent: 'quote_request', words: '' },
            ],
          }),
      }),
    );
    expect(u.fallback).toBe(true);
    expect(u.exceptions).toEqual([]);
    expect(u.fallbackNamed).toEqual(['trust_doubt']);
    // Gravest first, like every other exception list the desk keeps, and every name read once.
    const two = fixture('Hmm. And I am not paying that');
    const t = await route(
      two,
      two.turns[0]!,
      new FakeModelClient({
        router: () =>
          reading({
            intent: 'quote_request',
            asks: [
              { intent: 'trust_doubt', words: '' },
              { intent: 'refund', words: '' },
              { intent: 'trust_doubt', words: '' },
            ],
          }),
      }),
    );
    expect(t.fallbackNamed).toEqual(['refund', 'trust_doubt']);
  });
  it('a failed reading that named no exception is the plain fallback route: nothing to hint at, and the words the customer used are not read as one', async () => {
    // The near miss the hold must not catch. A reading that fails for any other reason - a bad stage, a
    // truncated answer, no answer at all - leaves the fallback route exactly as it was (answer 170).
    for (const over of [{ proposedStage: 'nowhere' }, { party: 'the customer' }, { turnKind: 'chit_chat' }]) {
      const file = fixture('My fence panel has blown down, NG7 1AA');
      const r = await route(file, file.turns[0]!, new FakeModelClient({ router: () => reading(over) }));
      expect(r.fallback, JSON.stringify(over)).toBe(true);
      expect(r.fallbackNamed, JSON.stringify(over)).toEqual([]);
    }
    // No answer came back at all: there is no output to ask, so there is no hint.
    const down = fixture('My fence panel has blown down, NG7 1AA');
    const gone = await route(
      down,
      down.turns[0]!,
      new FakeModelClient({ router: () => ({ error: 'router down' }) }),
    );
    expect(gone.fallback).toBe(true);
    expect(gone.fallbackNamed).toEqual([]);
    // An exception word inside the customer's OWN words is not the model naming an exception: the name is
    // read only where it stands as a value of its own, so a hold is not raised on what they wrote.
    const theirs = fixture('I want my money back for the complaint I made about the refund');
    const r = await route(
      theirs,
      theirs.turns[0]!,
      new FakeModelClient({
        router: () =>
          reading({
            proposedStage: 'nowhere',
            asks: [
              {
                intent: 'quote_request',
                words: 'I want my money back for the complaint I made about the refund',
              },
            ],
          }),
      }),
    );
    expect(r.fallback).toBe(true);
    expect(r.fallbackNamed).toEqual([]);
  });
  it("a belt that already re-read the turn needs no hint, and answer 215's moment raises none either", async () => {
    // Regulated words and price words are re-read in code (R1, R2), so a failed reading that names them
    // has already been caught: the card and the stop are there, and a second card would only duplicate one.
    const gas = fixture('The gas hob needs moving');
    const g = await route(
      gas,
      gas.turns[0]!,
      new FakeModelClient({ router: () => reading({ proposedStage: 'nowhere', exception: 'regulated' }) }),
    );
    expect(g.fallback).toBe(true);
    expect(g.exceptions).toEqual(['regulated']);
    expect(g.fallbackNamed).toEqual([]);
    const priced = fixture('How much for the fence panel?');
    priced.stage = 'quoted';
    const q = await route(
      priced,
      priced.turns[0]!,
      new FakeModelClient({ router: () => reading({ proposedStage: 'nowhere', exception: 'money' }) }),
    );
    expect(q.exceptions).toEqual(['money']);
    expect(q.fallbackNamed).toEqual([]);
    // Answer 215, "No card - the page is enough": a price asked before any quote exists on a failed
    // reading gets the correct reply by rule (answer 164, R2) and raises no card, so money is left out
    // of the hint on that one moment. A second exception on the same turn is still hinted.
    const before = fixture('How much for the fence panel?');
    recordFact(before, {
      key: 'job_type',
      value: 'fence panel',
      source: { kind: 'thread', turnId: before.turns[0]!.id },
      by: 'scoping',
    });
    const b = await route(
      before,
      before.turns[0]!,
      new FakeModelClient({ router: () => reading({ proposedStage: 'nowhere', exception: 'money' }) }),
    );
    expect(b.moneyBeforeQuote).toBe(true);
    expect(b.exceptions).toEqual([]);
    expect(b.fallbackNamed).toEqual([]);
    const alsoDoubt = fixture('How much for the fence panel, and is this a proper firm?');
    recordFact(alsoDoubt, {
      key: 'job_type',
      value: 'fence panel',
      source: { kind: 'thread', turnId: alsoDoubt.turns[0]!.id },
      by: 'scoping',
    });
    const a = await route(
      alsoDoubt,
      alsoDoubt.turns[0]!,
      new FakeModelClient({
        router: () =>
          reading({
            proposedStage: 'nowhere',
            exception: 'money',
            asks: [{ intent: 'trust_doubt', words: '' }],
          }),
      }),
    );
    expect(a.moneyBeforeQuote).toBe(true);
    expect(a.fallbackNamed).toEqual(['trust_doubt']);
    // The same doubt in words the R13 belt reads is re-read in code, like gas and money: raised, and no hint.
    const readDoubt = fixture('How much for the fence panel, and are you even a real company?');
    recordFact(readDoubt, {
      key: 'job_type',
      value: 'fence panel',
      source: { kind: 'thread', turnId: readDoubt.turns[0]!.id },
      by: 'scoping',
    });
    const rd = await route(
      readDoubt,
      readDoubt.turns[0]!,
      new FakeModelClient({
        router: () =>
          reading({
            proposedStage: 'nowhere',
            exception: 'money',
            asks: [{ intent: 'trust_doubt', words: '' }],
          }),
      }),
    );
    expect(rd.exceptions).toEqual(['trust_doubt']);
    expect(rd.fallbackNamed).toEqual([]);
    // Money the belt re-read and handed to Quoting on a live quote is answered from the line: no hint.
    const live = fixture('How much was the fence line again?');
    live.stage = 'quoted';
    live.job.quoteRef = 'q-live';
    const l = await route(
      live,
      live.turns[0]!,
      new FakeModelClient({ router: () => reading({ proposedStage: 'nowhere', exception: 'money' }) }),
      new Set(['q-live']),
      new Set<string>(),
      { quoting: quotingHook },
    );
    expect(l.fallback).toBe(true);
    expect(l.belts.money).not.toBeNull();
    expect(l.moneyToQuoting).toBe(true);
    expect(l.exceptions).not.toContain('money');
    expect(l.fallbackNamed).toEqual([]);
    // The near miss: words the money lexicon does not match, so nothing in code read the money the
    // failed output named, and the hint still carries it.
    const unmatched = fixture('About the fence panel on my quote');
    unmatched.stage = 'quoted';
    const u = await route(
      unmatched,
      unmatched.turns[0]!,
      new FakeModelClient({ router: () => reading({ proposedStage: 'nowhere', exception: 'money' }) }),
    );
    expect(u.fallback).toBe(true);
    expect(u.belts.money).toBeNull();
    expect(u.fallbackNamed).toEqual(['money']);
  });
  it('a belt adds to what the model read rather than displacing it, gravest first', async () => {
    const both = fixture('How much would that be, and can you call me about it?');
    both.stage = 'quoted';
    const r = await route(
      both,
      both.turns[0]!,
      new FakeModelClient({ router: () => reading({ exception: 'callback', turnKind: 'question' }) }),
    );
    expect(r.exceptions).toEqual(['money', 'callback']);
    // The graver reading the model made is not lost under a belt either.
    const unhappy = fixture('That price was a rip-off and the job is still not right');
    unhappy.stage = 'done';
    const r2 = await route(
      unhappy,
      unhappy.turns[0]!,
      new FakeModelClient({
        router: () =>
          reading({ ...asks('complaint_refund_trust'), exception: 'complaint', turnKind: 'other' }),
      }),
    );
    expect(r2.exceptions).toEqual(['complaint', 'money']);
  });
  it('an intent the catalogue answers with a fixed line raises its exception when the model names none', async () => {
    const unhappy = fixture('The job is still not right and I am not happy');
    const r = await route(
      unhappy,
      unhappy.turns[0]!,
      new FakeModelClient({
        router: () => reading({ ...asks('complaint_refund_trust'), exception: null, turnKind: 'other' }),
      }),
    );
    expect(r.exceptions).toEqual(['complaint']);
    const refund = await route(
      unhappy,
      unhappy.turns[0]!,
      new FakeModelClient({
        router: () => reading({ ...asks('complaint_refund_trust'), exception: 'refund', turnKind: 'other' }),
      }),
    );
    expect(refund.exceptions).toEqual(['refund']);
  });
  it('a money question on a quote live for figures goes to Quoting (5.3) and the rest the turn raised still stands; a portal action raises nothing', async () => {
    const live = fixture('How much is the tap line on my quote, and can you ring me?');
    live.job.quoteRef = 'q-live';
    const r = () => reading({ ...readingFor('quoting'), exception: 'callback', turnKind: 'question' });
    const handed = await route(
      live,
      live.turns[0]!,
      new FakeModelClient({ router: r }),
      new Set(['q-live']),
      new Set<string>(),
      { quoting: quotingHook },
    );
    expect(handed.moneyToQuoting).toBe(true);
    expect(handed.exceptions).toEqual(['callback']);
    expect(handed.subjects[0]!).toBe('quoting');
    // No quote live for figures: money is Ben's again, beside the call request (the quote went out, so R2 fires).
    live.stage = 'quoted';
    const notLive = await route(live, live.turns[0]!, new FakeModelClient({ router: r }), new Set());
    expect(notLive.moneyToQuoting).toBe(false);
    expect(notLive.exceptions).toEqual(['money', 'callback']);
    const portal = fixture('Quote accepted');
    portal.turns[0]!.kind = 'portal_action';
    // The portal action is Quoting's turn by its own hook; without a Quoting lane handed in nothing takes it.
    const accepted = await route(
      portal,
      portal.turns[0]!,
      new FakeModelClient({ router: () => reading({ exception: 'money', turnKind: 'question' }) }),
      new Set<string>(),
      new Set<string>(),
      { quoting: quotingHook },
    );
    expect(accepted).toMatchObject({
      subjects: ['quoting'],
      exceptions: [],
      turnKind: 'acknowledgement',
      moneyToQuoting: false,
      held: [],
    });
  });
  it('a lane a money hook puts first keeps its place, and the subject it displaces past two is held (X31)', async () => {
    const file = fixture('How much is the tap line, when can you come, and is it still booked?');
    file.stage = 'quoted';
    file.job.quoteRef = 'q-live';
    const r = await route(
      file,
      file.turns[0]!,
      new FakeModelClient({
        router: () => reading({ ...asks('booking', 'job_in_progress'), turnKind: 'question' }),
      }),
      new Set(['q-live']),
      new Set<string>(),
      { quoting: quotingHook },
    );
    expect(r.subjects).toEqual(['quoting', 'scheduling']);
    expect(r.held).toEqual([]);
    const three = await route(
      file,
      file.turns[0]!,
      new FakeModelClient({
        router: () => reading({ ...asks('booking', 'aftercare'), turnKind: 'question' }),
      }),
      new Set(['q-live']),
      new Set<string>(),
      { quoting: quotingHook },
    );
    expect(three.subjects).toEqual(['quoting', 'scheduling']);
    expect(three.held).toEqual([{ intent: 'aftercare', asked: 'aftercare', why: 'third_subject' }]);
  });
  it("a known customer's invoice balance question goes to Service; a haggle or payment plan on the invoice keeps the money hold", async () => {
    const r = () => reading({ ...readingFor('service'), turnKind: 'question' });
    const known = async (text: string) => {
      const file = fixture(text);
      file.turns[0]!.customerId = 'c1';
      return route(file, file.turns[0]!, new FakeModelClient({ router: r }));
    };
    const owe = await known('how much do I still owe on my invoice?');
    expect(owe.moneyToService).toBe(true);
    expect(owe.exceptions).toEqual([]);
    for (const text of [
      'Will you take £60 cash for the invoice balance?',
      'Can I go on a payment plan for my invoice?',
      "can I pay it in parts, it's for my invoice",
    ]) {
      const out = await known(text);
      expect(out.moneyToService, text).toBe(false);
      expect(out.exceptions, text).toContain('money');
    }
  });
  it('reads a request for a call from the router itself: there is no callback belt', async () => {
    const call = fixture('Can you ring me about it?');
    const r = await route(
      call,
      call.turns[0]!,
      new FakeModelClient({
        router: () => reading({ ...asks('asking_for_call'), exception: 'callback', turnKind: 'question' }),
      }),
    );
    expect(r.exceptions).toEqual(['callback']);
    const visit = fixture('Can you call round tomorrow to look at it?');
    const r2 = await route(
      visit,
      visit.turns[0]!,
      new FakeModelClient({ router: () => reading({ turnKind: 'question' }) }),
    );
    expect(r2.exceptions).toEqual([]);
  });
  it('a company name longer than eighty characters is cut to eighty and never fails the reading', async () => {
    const file = fixture('Invoice it to the company please');
    const long = `${'Example Joinery and Property Maintenance Services '.repeat(3)}Ltd`;
    const r = await route(
      file,
      file.turns[0]!,
      new FakeModelClient({ router: () => reading({ companyName: `  ${long}  ` }) }),
    );
    expect(r.fallback).toBe(false);
    expect(r.companyName).toBe(long.slice(0, 80).trim());
  });
  it("the router's schema converts to a JSON Schema for the live structured-output call (a zod transform cannot, and breaks every call)", async () => {
    const { zodOutputFormat } = await import('@anthropic-ai/sdk/helpers/zod');
    expect(() =>
      zodOutputFormat(routerOutputSchema as unknown as Parameters<typeof zodOutputFormat>[0]),
    ).not.toThrow();
  });
});

describe('keepRoute: the route and the intent kept on the conversation (step 5)', () => {
  it('stores the intent, the continuity, the party and the lanes, and changes the intent with the turn that caused it', async () => {
    const file = fixture('Can I get a quote for a leaking tap?');
    const first = await route(
      file,
      file.turns[0]!,
      new FakeModelClient({ router: () => reading(asks('quote_request')) }),
    );
    keepRoute(file, file.turns[0]!, first);
    const next = appendTurn(file, {
      partyId: 'p1',
      direction: 'inbound',
      at: '2026-09-11T10:05:00.000Z',
      channel: 'whatsapp',
      kind: 'text',
      body: 'Does that include parts?',
      media: [],
      runId: null,
      approver: null,
    });
    if (!next.ok) throw new Error(next.reason);
    const second = await route(
      file,
      next.value,
      new FakeModelClient({
        router: () => reading({ continuity: 'shift', ...asks('after_quote'), turnKind: 'question' }),
      }),
    );
    keepRoute(file, next.value, second);
    expect(file.routes.map((r) => [r.intent, r.continuity, r.lanes])).toEqual([
      ['quote_request', 'new_job', ['scoping']],
      ['after_quote', 'shift', ['quoting']],
    ]);
    expect(file.routes[0]!.party).toBe('customer');
    expect(file.intent).toBe('after_quote');
    expect(file.intentHistory.map((c) => [c.from, c.to, c.turnId])).toEqual([
      [null, 'quote_request', file.turns[0]!.id],
      ['quote_request', 'after_quote', next.value.id],
    ]);
  });
  it('"more to follow" and an unclassified turn leave the conversation\'s intent where it was; a fallback route is marked', async () => {
    const file = fixture('Leaking tap');
    keepRoute(
      file,
      file.turns[0]!,
      await route(
        file,
        file.turns[0]!,
        new FakeModelClient({ router: () => reading(asks('quote_request')) }),
      ),
    );
    for (const [body, handler] of [
      ['one sec', () => reading({ ...asks('not_ready_or_more'), turnKind: 'short_pause' })],
      ['???', () => reading({ intent: null, asks: [] })],
      ['x', () => ({ error: 'down' })],
    ] as const) {
      const t = appendTurn(file, {
        partyId: 'p1',
        direction: 'inbound',
        at: new Date(Date.parse(file.turns[file.turns.length - 1]!.at) + 60_000).toISOString(),
        channel: 'whatsapp',
        kind: 'text',
        body,
        media: [],
        runId: null,
        approver: null,
      });
      if (!t.ok) throw new Error(t.reason);
      keepRoute(file, t.value, await route(file, t.value, new FakeModelClient({ router: handler })));
    }
    expect(file.intent).toBe('quote_request');
    expect(file.intentHistory).toHaveLength(1);
    expect(file.routes.map((r) => r.continuity)).toEqual(['new_job', 'continue', 'continue', 'continue']);
    expect(file.routes[3]!.fallback).toEqual({ error: 'down', failed: null, pagedAt: null });
    expect(file.routes[3]!.lanes).toEqual(['scoping']);
  });
});

describe("the composer's brief", () => {
  it('carries the thread, the facts by id, the proposal, the never-ask list and the fixed lines', async () => {
    const file = fixture('Text only please');
    file.parties[0]!.prefersText = true;
    file.facts.push({
      id: 'fact_1',
      key: 'job_type',
      value: 'fence panel',
      source: { kind: 'thread', turnId: file.turns[0]!.id },
      at: 'x',
      by: 'scoping',
    });
    file.facts.push({
      id: 'fact_old',
      key: 'booked_date',
      value: '25 September 2026',
      source: { kind: 'diary', rowId: 'booking:bk1' },
      at: 'x',
      by: 'scheduling',
    });
    file.facts.push({
      id: 'fact_now',
      key: 'lead_time',
      value: 'about 3 days',
      source: { kind: 'diary', rowId: 'lead-time:x' },
      at: 'x',
      by: 'scheduling',
    });
    file.ledger.push({ subject: 'media', askedAt: 'x', answeredAt: null, thankedAt: null, askCount: 1 });
    const user = buildComposerUser({
      file,
      party: file.parties[0]!,
      turn: file.turns[0]!,
      route: { subjects: ['scoping', 'scheduling'], exceptions: ['money'], turnKind: 'question' },
      specialists: [
        {
          specialist: 'scoping',
          factIds: ['fact_1'],
          proposal: {
            nextQuestion: { subject: 'postcode', unknowns: [] },
            offerCall: false,
            mentionPhotos: false,
            thankForMedia: false,
            ready: false,
            holds: [],
          },
          calls: [],
          error: null,
        },
        {
          specialist: 'scheduling',
          factIds: ['fact_now'],
          proposal: {
            nextQuestion: null,
            offerCall: false,
            mentionPhotos: false,
            thankForMedia: false,
            ready: false,
            holds: [],
          },
          notes: [{ kind: 'dates_with_quote' }],
          calls: [],
          error: null,
        },
      ],
      fixedLines: [
        {
          kind: 'callback_to_ben',
          text: 'Let me check on the price and come straight back to you.',
          kbId: null,
        },
        { kind: 'dates_with_quote', text: 'Dates come with your quote.', kbId: null },
      ],
      failures: ['figure: a figure appears'],
    });
    expect(user).toContain('fact_1: job_type = fence panel');
    expect(user).toContain('Prefers text only: yes');
    expect(user).toContain('this turn: ask one question about their location (postcode)');
    expect(user).toContain('offer a call: no, do not mention calling');
    expect(user).toContain('Never ask again (already asked or declined): photos or video');
    expect(user).toContain('Notes from scheduling');
    expect(user).toContain('dates come with the quote');
    expect(user).toContain('Dates come with your quote.');
    expect(user).toContain('Let me check on the price and come straight back to you.');
    expect(user).toContain('figure: a figure appears');
    // A diary fact this run looked up is citable; one from an earlier turn is not offered at all, because the date guard would refuse it.
    expect(user).toContain('fact_now: lead_time = about 3 days');
    expect(user).not.toContain('fact_old');
    expect(user).not.toContain('25 September 2026');
  });

  const brief = (over: Partial<Parameters<typeof buildComposerUser>[0]>) => {
    const file = fixture('New bathroom tap, please quote');
    return buildComposerUser({
      file,
      party: file.parties[0]!,
      turn: file.turns[0]!,
      route: { subjects: ['scoping'], exceptions: [], turnKind: 'enquiry' },
      specialists: [
        {
          specialist: 'scoping',
          factIds: [],
          proposal: {
            nextQuestion: { subject: 'postcode', unknowns: [] },
            offerCall: false,
            mentionPhotos: false,
            thankForMedia: false,
            ready: false,
            holds: [],
          },
          calls: [],
          error: null,
        },
      ],
      fixedLines: [],
      ...over,
    } as Parameters<typeof buildComposerUser>[0]);
  };

  it("tells a form enquiry answered off WhatsApp to quote the enquiry back as well as the channel's shape", () => {
    const file = fixture('Fence panel down');
    file.turns[0]!.kind = 'form';
    file.turns[0]!.channel = 'form';
    file.parties[0]!.channels = [
      { kind: 'sms', address: '+447700900942', lastInboundAt: null },
      { kind: 'email', address: 'sam@example.invalid', lastInboundAt: null },
    ];
    const onSms = brief({ file, party: file.parties[0]!, turn: file.turns[0]! });
    expect(onSms).toContain('This reply goes by SMS');
    expect(onSms).toContain('quote their enquiry back in your own words before anything else');
    file.parties[0]!.channels = [{ kind: 'email', address: 'sam@example.invalid', lastInboundAt: null }];
    const onEmail = brief({ file, party: file.parties[0]!, turn: file.turns[0]! });
    expect(onEmail).toContain('This reply goes by email');
    expect(onEmail).toContain('quote their enquiry back in your own words before anything else');
  });

  it("names the channel by the desk's clock, not the wall clock: a known customer's SMS answered inside the WhatsApp window gets no SMS line", () => {
    const file = fixture('Leaking tap');
    file.turns[0]!.channel = 'sms';
    // Only a known customer's open window is preferred over SMS (the page's `§drift` row 34).
    file.parties[0]!.role = 'known_customer';
    file.parties[0]!.channels = [
      { kind: 'sms', address: '+447700900942', lastInboundAt: null },
      { kind: 'whatsapp', address: '+447700900942', lastInboundAt: '2020-01-01T10:00:00.000Z' },
    ];
    const inside = brief({
      file,
      party: file.parties[0]!,
      turn: file.turns[0]!,
      now: new Date('2020-01-01T12:00:00.000Z'),
    });
    expect(inside).not.toContain('This reply goes by SMS');
    const after = brief({
      file,
      party: file.parties[0]!,
      turn: file.turns[0]!,
      now: new Date('2020-01-03T12:00:00.000Z'),
    });
    expect(after).toContain('This reply goes by SMS');
  });

  it('asks an over-long SMS to shorten in segments, never in WhatsApp bubbles', () => {
    const file = fixture('Leaking tap');
    file.turns[0]!.channel = 'sms';
    file.parties[0]!.channels = [{ kind: 'sms', address: '+447700900942', lastInboundAt: null }];
    const long = 'word '.repeat(80).trim();
    const onSms = brief({
      file,
      party: file.parties[0]!,
      turn: file.turns[0]!,
      shorten: shortenBriefFor('sms', long, renderSms(long).bubbles),
    });
    expect(onSms).toContain('came to 3 SMS segments, over the 2 one text message may use');
    expect(onSms).toContain('one text message under 306 characters');
    expect(onSms).not.toContain('bubbles, over the ceiling of');
    // One emoji makes the text UCS-2: the retry is told which character it was and the room it gets back without it (round 25).
    const warm = `${'word '.repeat(30).trim()} \u{1F44D}`;
    const onSmsWide = brief({
      file,
      party: file.parties[0]!,
      turn: file.turns[0]!,
      shorten: shortenBriefFor('sms', warm, renderSms(warm).bubbles),
    });
    expect(onSmsWide).toContain(
      'because it carries \u{1F44D}: one character like that halves what a text message holds',
    );
    expect(onSmsWide).toContain('without that character (no emoji or symbols), under 306 characters');
    const whatsapp = fixture('Leaking tap');
    const wall = Array.from({ length: 6 }, (_, i) => `bubble ${i}`).join('\n\n');
    const onWhatsApp = brief({
      file: whatsapp,
      party: whatsapp.parties[0]!,
      turn: whatsapp.turns[0]!,
      shorten: shortenBriefFor('whatsapp', wall, renderWhatsApp(wall).bubbles),
    });
    expect(onWhatsApp).toContain(`came to 6 bubbles, over the ceiling of ${BUBBLE_CEILING}`);
    // The retry is told the width the splitter holds each bubble to, or three long paragraphs split to four again.
    expect(onWhatsApp).toContain(`each one or two sentences of at most ${BUBBLE_MAX_CHARS} characters`);
  });
});

describe('a photo and a video in one customer turn', () => {
  // Round 8: the customer sends a photo, then a video of the leak, inside the quiet window, so the desk reads one turn.
  // The thread named only the first kind ("[2 images: ...]"), so the reply thanked for two photos.
  const shot = (id: string, kind: 'image' | 'video', description: string): TurnMedia => ({
    id,
    kind,
    mime: kind === 'image' ? 'image/jpeg' : 'video/mp4',
    path: `/tmp/${id}`,
    url: null,
    description: { kind, description, confidence: 'high', model: 'gemini', at: '2026-09-11T10:01:00.000Z' },
  });
  function burst() {
    const file = fixture('Hi, the pipe under my kitchen sink is leaking, NG9 2AB');
    const photo = appendTurn(file, {
      partyId: 'p1',
      direction: 'inbound',
      at: '2026-09-11T10:01:00.000Z',
      channel: 'whatsapp',
      kind: 'media',
      body: 'Here it is',
      media: [
        shot(
          'm1',
          'image',
          'A cupboard under a kitchen sink with a wet base. Defects: water stain. (confidence high)',
        ),
      ],
      runId: null,
      approver: null,
    });
    const video = appendTurn(file, {
      partyId: 'p1',
      direction: 'inbound',
      at: '2026-09-11T10:01:05.000Z',
      channel: 'whatsapp',
      kind: 'media',
      body: '',
      media: [shot('m2', 'video', 'Water dripping from a pipe joint under a sink. (confidence medium)')],
      runId: null,
      approver: null,
    });
    if (!photo.ok || !video.ok) throw new Error('append failed');
    return { file, turn: customerTurnOf([photo.value, video.value]) };
  }

  it('shows the router one photo and one video', async () => {
    const { file, turn } = burst();
    const client = new FakeModelClient({ router: () => reading({ turnKind: 'answer' }) });
    await route(file, turn, client);
    expect(client.calls[0]!.user).toContain('The marked turn carries 1 photo and 1 video.');
    expect(client.calls[0]!.user).toContain('customer: [1 video]');
    expect(client.calls[0]!.user).not.toMatch(/\bimages?\b/);
  });

  it('shows the composer each kind with what it shows', () => {
    const { file, turn } = burst();
    const user = buildComposerUser({
      file,
      party: file.parties[0]!,
      turn,
      route: { turnKind: 'answer', subjects: ['scoping'], exceptions: [] },
      specialists: [],
      fixedLines: [],
    });
    expect(user).toContain('>> Sam: Here it is [1 photo: A cupboard under a kitchen sink with a wet base]');
    expect(user).toContain('>> Sam: [1 video: Water dripping from a pipe joint under a sink]');
    // A web form carries both on the one stored turn.
    const form = fixture('Leaking pipe under the sink, NG9 2AB');
    const sent = appendTurn(form, {
      partyId: 'p1',
      direction: 'inbound',
      at: '2026-09-11T10:02:00.000Z',
      channel: 'form',
      kind: 'form',
      body: 'Photo and video attached',
      media: [
        shot('m3', 'image', 'A wet cupboard base.'),
        shot('m4', 'video', 'Water dripping from a pipe joint.'),
      ],
      runId: null,
      approver: null,
    });
    if (!sent.ok) throw new Error(sent.reason);
    const both = buildComposerUser({
      file: form,
      party: form.parties[0]!,
      turn: sent.value,
      route: { turnKind: 'answer', subjects: ['scoping'], exceptions: [] },
      specialists: [],
      fixedLines: [],
    });
    expect(both).toContain(
      '>> Sam: Photo and video attached [1 photo and 1 video: photo, A wet cupboard base; video, Water dripping from a pipe joint]',
    );
    // A video the vision model could not describe is marked as not seen, beside the photo it did.
    const part = appendTurn(form, {
      partyId: 'p1',
      direction: 'inbound',
      at: '2026-09-11T10:03:00.000Z',
      channel: 'form',
      kind: 'form',
      body: 'One more',
      media: [
        shot('m5', 'image', 'A wet cupboard base.'),
        { ...shot('m6', 'video', 'x'), description: null },
      ],
      runId: null,
      approver: null,
    });
    if (!part.ok) throw new Error(part.reason);
    const partUser = buildComposerUser({
      file: form,
      party: form.parties[0]!,
      turn: part.value,
      route: { turnKind: 'answer', subjects: ['scoping'], exceptions: [] },
      specialists: [],
      fixedLines: [],
    });
    expect(partUser).toContain(
      '>> Sam: One more [1 photo and 1 video: photo, A wet cupboard base; 1 video not seen by you]',
    );
  });
});

describe("the safety nets, stored with the route (the page's `§nets`)", () => {
  it('R3, retired as a net: an areas question is a general question the areas row answers; named as one only where no routed lane reads the row, and stored either way', async () => {
    const early = fixture('Do you cover NG5? My gutter is leaking');
    const r1 = await route(early, early.turns[0]!, new FakeModelClient({ router: () => reading() }));
    expect(r1.subjects).toEqual(['scoping']);
    expect(r1.nets).toEqual([
      'R3: an areas question ("Do you cover NG5? My gutter is leaking"): the areas row is read by the routed lane',
    ]);
    const later = fixture('Do you cover NG5?');
    later.stage = 'quoted';
    const r2 = await route(
      later,
      later.turns[0]!,
      new FakeModelClient({ router: () => reading({ ...readingFor('quoting'), turnKind: 'question' }) }),
    );
    expect(r2.subjects).toEqual(['quoting', 'service']);
    expect(r2.asks.map((a) => a.intent)).toEqual(['after_quote', 'general_question']);
    expect(r2.nets).toEqual([
      'R3: an areas question ("Do you cover NG5?"), answered from the areas row: general_question added to the turn\'s subjects',
    ]);
  });
  it('R4: a change of details adds Service inside the two-lane cap and is stored, whether the router read it or the net added it (answer 138)', async () => {
    const file = fixture('Fence panel down. Also can you change my email address to sam@new.invalid?');
    const added = await route(file, file.turns[0]!, new FakeModelClient({ router: () => reading() }));
    expect(added.subjects).toEqual(['scoping', 'service']);
    expect(
      added.nets.some(
        (n) => n.startsWith('R4:') && n.endsWith("change_of_details added to the turn's subjects"),
      ),
    ).toBe(true);
    const read = await route(
      file,
      file.turns[0]!,
      new FakeModelClient({ router: () => reading({ ...asks('change_of_details'), turnKind: 'question' }) }),
    );
    expect(read.subjects).toEqual(['service']);
    expect(
      read.nets.some((n) => n.startsWith('R4:') && n.endsWith('the router read it as change_of_details')),
    ).toBe(true);
    // A third subject is held, never a third lane (X31).
    const full = fixture(
      'How is the quote looking, when can you come, and can you change my email address to sam@new.invalid?',
    );
    full.stage = 'quoted';
    const third = await route(
      full,
      full.turns[0]!,
      new FakeModelClient({
        router: () => reading({ ...asks('after_quote', 'booking'), turnKind: 'question' }),
      }),
    );
    expect(third.subjects).toEqual(['quoting', 'scheduling']);
    expect(third.held).toEqual([
      {
        intent: 'change_of_details',
        asked:
          'How is the quote looking, when can you come, and can you change my email address to sam@new.invalid?',
        why: 'third_subject',
      },
    ]);
    expect(netFired(third, 'R4')).toBe(true);
  });
  it('R5: invoice or receipt words from a customer bound through a proven channel add Service, which reads their invoice row; an unbound sender gets no such net (answer 126)', async () => {
    const bound = fixture('Can you send me a copy of my receipt?');
    bound.turns[0]!.customerId = 'c1';
    const r = await route(bound, bound.turns[0]!, new FakeModelClient({ router: () => reading() }));
    expect(r.subjects).toEqual(['scoping', 'service']);
    expect(r.nets.some((n) => n.startsWith('R5:') && n.includes('paying added'))).toBe(true);
    const unbound = fixture('Can you send me a copy of my receipt?');
    const r2 = await route(unbound, unbound.turns[0]!, new FakeModelClient({ router: () => reading() }));
    expect(r2.subjects).toEqual(['scoping']);
    expect(netFired(r2, 'R5')).toBe(false);
  });
  it('R7: date words from a person with a live quote add Scheduling where the router left it out; before any quote the words alone add nothing', async () => {
    const quoted = fixture('When can you come?');
    quoted.stage = 'quoted';
    quoted.job.quoteRef = 'q1';
    const r = await route(
      quoted,
      quoted.turns[0]!,
      new FakeModelClient({ router: () => reading({ ...readingFor('quoting'), turnKind: 'question' }) }),
    );
    expect(r.subjects).toEqual(['quoting', 'scheduling']);
    expect(r.nets.some((n) => n.startsWith('R7:') && n.includes('booking added'))).toBe(true);
    const early = fixture('When can you come?');
    const r2 = await route(
      early,
      early.turns[0]!,
      new FakeModelClient({ router: () => reading({ turnKind: 'question' }) }),
    );
    expect(r2.subjects).toEqual(['scoping']);
    expect(netFired(r2, 'R7')).toBe(false);
  });
  it('R10: "can you help me book?" goes to Scheduling, which makes it a callback while the picker shows no dates (answer 172); R7 does not also fire on it', async () => {
    const file = fixture('Can you help me book?');
    file.stage = 'quoted';
    file.job.quoteRef = 'q1';
    const r = await route(
      file,
      file.turns[0]!,
      new FakeModelClient({ router: () => reading({ ...readingFor('quoting'), turnKind: 'question' }) }),
    );
    expect(r.subjects).toEqual(['quoting', 'scheduling']);
    expect(netFired(r, 'R10')).toBe(true);
    expect(netFired(r, 'R7')).toBe(false);
  });
  it('R8: a person with an open booking or job never has Scoping lead; the lanes are the ones the turn asked for, new work is scoped and Scheduling runs only on timing (answers 156, 183; X31)', async () => {
    const carried = () => {
      const f = fixture('Can you also fix the gate while you are here?');
      startFromPerson(f, {
        personId: 'p1',
        viaKey: 'phone:+447700900942',
        viaChannel: 'whatsapp',
        items: [
          {
            kind: 'booking',
            ref: 'b1',
            label: 'bathroom sealant',
            status: 'booked',
            at: '2026-09-01T10:00:00.000Z',
          },
        ],
      });
      return f;
    };
    // New work alone from a person with a carried booking: scoped, nothing held, Scheduling not forced.
    const booked = carried();
    const r = await route(booked, booked.turns[0]!, new FakeModelClient({ router: () => reading() }));
    expect(r.subjects).toEqual(['scoping']);
    expect(r.held).toEqual([]);
    // New work beside a timing question: Scheduling leads and the new work is still scoped, two lanes only.
    const timing = await route(
      booked,
      booked.turns[0]!,
      new FakeModelClient({
        router: () => reading({ ...asks('quote_request', 'booking'), turnKind: 'question' }),
      }),
    );
    expect(timing.subjects).toEqual(['scheduling', 'scoping']);
    expect(timing.held).toEqual([]);
    expect(timing.nets).toEqual([
      'R8: an earlier job on this number is booked (b1): scheduling leads, Scoping never first, the new work still scoped',
    ]);
    // A turn nobody classified, or the fallback route, is never scoped on that guess: Scheduling and Service take it.
    for (const router of [
      () => reading({ intent: null, asks: [], turnKind: 'other' }),
      () => ({ error: 'boom' }),
    ]) {
      const unread = carried();
      const guess = await route(unread, unread.turns[0]!, new FakeModelClient({ router }));
      expect(guess.subjects).toEqual(['scheduling', 'service']);
      expect(guess.nets).toEqual([
        'R8: an earlier job on this number is booked (b1): an unclassified turn goes to scheduling and service, never Scoping',
      ]);
    }
    // A turn Service already leads is left alone.
    const paying = await route(
      booked,
      booked.turns[0]!,
      new FakeModelClient({ router: () => reading({ ...asks('paying'), turnKind: 'question' }) }),
    );
    expect(paying.subjects).toEqual(['service']);
    expect(netFired(paying, 'R8')).toBe(false);
    // "How much?" about the new work holds nothing: a carried booking is not a quote for it (answer 164).
    const much = carried();
    recordFact(much, {
      key: 'job_type',
      value: 'gate',
      source: { kind: 'thread', turnId: much.turns[0]!.id },
      by: 'scoping',
    });
    const priced = await route(
      much,
      much.turns[0]!,
      new FakeModelClient({ router: () => reading({ exception: 'money', turnKind: 'question' }) }),
    );
    expect(priced.exceptions).toEqual([]);
    expect(priced.subjects).toEqual(['scoping']);
    expect(netFired(priced, 'R2')).toBe(true);
  });
  it('a quote exists for R2 once one went to the customer, or a booking exists; a draft with Ben is none', () => {
    const file = fixture('hi');
    expect(quoteExistsOn(file, new Set(), new Set())).toBe(false);
    file.job.quoteRef = 'q-draft';
    file.stage = 'ready';
    expect(quoteExistsOn(file, new Set(), new Set())).toBe(false);
    expect(quoteExistsOn(file, new Set(['q-draft']), new Set())).toBe(true);
    expect(quoteExistsOn(file, new Set(), new Set(['q-draft']))).toBe(true);
    file.stage = 'quoted';
    expect(quoteExistsOn(file, new Set(), new Set())).toBe(true);
    const booked = fixture('hi');
    booked.job.bookingRef = 'b1';
    expect(quoteExistsOn(booked, new Set(), new Set())).toBe(true);
    const carried = fixture('hi');
    startFromPerson(carried, {
      personId: 'p1',
      viaKey: 'phone:+447700900942',
      viaChannel: 'whatsapp',
      items: [
        {
          kind: 'booking',
          ref: 'b1',
          label: 'bathroom sealant',
          status: 'booked',
          at: '2026-09-01T10:00:00.000Z',
        },
      ],
    });
    expect(quoteExistsOn(carried, new Set(), new Set())).toBe(false);
  });
  it('a net that fires after the route is kept is noted onto the stored route, once, and read back by name', async () => {
    const file = fixture('hello');
    const r = await route(file, file.turns[0]!, new FakeModelClient({ router: () => reading() }));
    keepRoute(file, file.turns[0]!, r);
    noteNet(
      file,
      file.turns[0]!,
      r,
      'R6',
      'the composer wrote "I will check": refused, the part held as no_source',
    );
    noteNet(
      file,
      file.turns[0]!,
      r,
      'R6',
      'the composer wrote "I will check": refused, the part held as no_source',
    );
    expect(file.routes?.[0]?.nets).toEqual([
      'R6: the composer wrote "I will check": refused, the part held as no_source',
    ]);
    expect(r.nets).toEqual(file.routes?.[0]?.nets);
    expect(netFired(file.routes?.[0], 'R6')).toBe(true);
    expect(netFired(file.routes?.[0], 'R9')).toBe(false);
  });
});

describe('the R13 belts: a complaint, a refund, a trust doubt, anger and stress re-read in code beside the model (answers 212, 238)', () => {
  it('a model reading that misses a complaint still raises it, with its subject added, and the firing stored with the route', async () => {
    const file = fixture('The shelf you fitted last month fell down and I am not happy about it.');
    // The model read a plain quote request and named no exception: the reading answer 212 was written for.
    const r = await route(
      file,
      file.turns[0]!,
      new FakeModelClient({ router: () => reading({ intent: 'quote_request', turnKind: 'question' }) }),
    );
    expect(r.fallback).toBe(false);
    expect(r.exceptions).toEqual(['complaint']);
    expect(r.belts.complaint).toBe('not happy about');
    expect(r.asks.map((a) => a.intent)).toContain('complaint_refund_trust');
    expect(
      r.nets.some(
        (n) => n.startsWith('R13: complaint words in the turn') && n.includes("added to the turn's subjects"),
      ),
    ).toBe(true);
    expect(netFired(r, 'R13')).toBe(true);
    const kept = keepRoute(file, file.turns[0]!, r);
    expect(kept?.exceptions).toEqual(['complaint']);
    expect(kept?.nets.some((n) => n.startsWith('R13:'))).toBe(true);
    expect(kept?.asks).toContain('complaint_refund_trust');
    // The router holds nothing itself.
    expect(file.held).toEqual([]);
  });
  it('a refund and a trust doubt the model missed are raised the same way, the refund first where both are in the words', async () => {
    const refund = fixture('I want my money back for the tap job.');
    const r = await route(
      refund,
      refund.turns[0]!,
      new FakeModelClient({
        router: () =>
          reading({
            intent: 'aftercare',
            asks: [{ intent: 'aftercare', words: 'the tap job' }],
            turnKind: 'question',
          }),
      }),
    );
    expect(r.exceptions).toEqual(['refund']);
    expect(r.belts.refund).toBe('my money back');
    const doubt = fixture('Is this a scam? How do I know you are legit');
    const d = await route(
      doubt,
      doubt.turns[0]!,
      new FakeModelClient({
        router: () =>
          reading({
            intent: 'general_question',
            asks: [{ intent: 'general_question', words: 'how do I know you are legit' }],
            turnKind: 'question',
          }),
      }),
    );
    expect(d.exceptions).toEqual(['trust_doubt']);
    expect(d.belts.trust_doubt).toBe('scam');
    // Both in one message: the refund names the remedy, so it takes Ben's line, and the complaint words are recorded beside it.
    const both = fixture('The fence you put up was shoddy work and I want a refund');
    const b = await route(
      both,
      both.turns[0]!,
      new FakeModelClient({ router: () => reading({ intent: 'quote_request', turnKind: 'question' }) }),
    );
    expect(b.exceptions).toEqual(['refund']);
    expect(b.belts.complaint).toBeTruthy();
    expect(
      b.nets.some((n) => n.startsWith('R13: complaint words') && n.includes('beside refund words')),
    ).toBe(true);
    expect(b.nets.some((n) => n.startsWith('R13: refund words') && n.includes("Ben's refund line"))).toBe(
      true,
    );
  });
  it("the model's own complaint-family reading stands over the belt: the belt is a floor, never an override", async () => {
    const file = fixture(
      'The shelf you fitted last month fell down and I am not happy about it. I want it sorted.',
    );
    const r = await route(
      file,
      file.turns[0]!,
      new FakeModelClient({
        router: () =>
          reading({
            exception: 'refund',
            intent: 'complaint_refund_trust',
            asks: [{ intent: 'complaint_refund_trust', words: 'the shelf fell down' }],
            turnKind: 'other',
          }),
      }),
    );
    expect(r.exceptions).toEqual(['refund']);
    expect(r.belts.complaint).toBeTruthy();
    expect(
      r.nets.some(
        (n) =>
          n.startsWith('R13: complaint words') && n.includes('the router read it as refund, which stands'),
      ),
    ).toBe(true);
    // Where the model read the complaint itself, no subject is added twice and the record says the router read it.
    const same = fixture('Your last job was rubbish work, I am not happy with it');
    const m = await route(
      same,
      same.turns[0]!,
      new FakeModelClient({
        router: () =>
          reading({
            exception: 'complaint',
            intent: 'complaint_refund_trust',
            asks: [{ intent: 'complaint_refund_trust', words: 'your last job was rubbish' }],
            turnKind: 'other',
          }),
      }),
    );
    expect(m.exceptions).toEqual(['complaint']);
    expect(m.asks.filter((a) => a.intent === 'complaint_refund_trust')).toHaveLength(1);
  });
  it('a reading that names stress on words that carry none holds nothing: the job being urgent is not stress (ranked fix 2)', async () => {
    for (const words of [
      "Water is pouring out from under the sink and I can't stop it",
      'Sorry for the slow reply, things are hectic at the moment',
    ]) {
      const file = fixture(words);
      const r = await route(
        file,
        file.turns[0]!,
        new FakeModelClient({ router: () => reading({ turnKind: 'enquiry', exception: 'stress' }) }),
      );
      expect(r.belts.stress, words).toBeNull();
      expect(r.exceptions, words).toEqual([]);
      expect(r.nets.join(' '), words).toMatch(/read stress in words that carry none/);
    }
    // Said in their own words, it is held whatever the model read.
    const said = fixture('I am so stressed about this leak');
    const s = await route(
      said,
      said.turns[0]!,
      new FakeModelClient({ router: () => reading({ turnKind: 'enquiry', exception: 'stress' }) }),
    );
    expect(s.exceptions).toEqual(['stress']);
  });
  it('anger and stress are each a belt of their own (answer 238), raised whatever the model read, as a subject of nothing', async () => {
    const angry = fixture('This is an absolute joke, when are you actually coming?');
    const a = await route(
      angry,
      angry.turns[0]!,
      new FakeModelClient({ router: () => reading({ ...readingFor('scheduling'), turnKind: 'question' }) }),
    );
    expect(a.exceptions).toEqual(['anger']);
    expect(a.belts.anger).toBe('This is an absolute joke');
    expect(a.subjects).toEqual(['scheduling']);
    expect(a.asks.map((x) => x.intent)).toEqual(['booking']);
    expect(
      a.nets.some(
        (n) => n.startsWith('R13: anger words in the turn') && n.includes('the router did not read it'),
      ),
    ).toBe(true);
    const stressed = fixture(
      'I am so stressed about this, the tenants move in Friday. Can you fit the lock?',
    );
    const st = await route(
      stressed,
      stressed.turns[0]!,
      new FakeModelClient({ router: () => reading({ turnKind: 'enquiry' }) }),
    );
    expect(st.exceptions).toEqual(['stress']);
    expect(st.belts.stress).toBe('stressed');
    expect(st.subjects).toEqual(['scoping']);
    // The model can name them too now, and the belt's firing says so.
    const readToo = fixture('I am absolutely furious with you lot');
    const rt = await route(
      readToo,
      readToo.turns[0]!,
      new FakeModelClient({
        router: () =>
          reading({
            exception: 'anger',
            intent: 'aftercare',
            asks: [{ intent: 'aftercare', words: 'furious with you lot' }],
            turnKind: 'other',
          }),
      }),
    );
    expect(rt.exceptions).toEqual(['anger']);
    expect(
      rt.nets.some((n) => n.startsWith('R13: anger words') && n.includes('the router read it too')),
    ).toBe(true);
    // Anger beside a complaint: both raised, the complaint first, so the desk takes his line for it.
    const bothOf = fixture(
      'The shelf you fitted fell down, I am not happy about it, this is an absolute joke',
    );
    const bo = await route(
      bothOf,
      bothOf.turns[0]!,
      new FakeModelClient({ router: () => reading({ intent: 'quote_request', turnKind: 'question' }) }),
    );
    expect(bo.exceptions).toEqual(['complaint', 'anger']);
  });
  it('the belts stand down on a portal action and on a turn nothing is sent on, and a plain enquiry fires none', async () => {
    const pitch = fixture(
      'We can get your business to the top of Google, are you not happy with your leads?',
    );
    const p = await route(
      pitch,
      pitch.turns[0]!,
      new FakeModelClient({
        router: () =>
          reading({
            intent: 'sales',
            asks: [{ intent: 'sales', words: 'top of Google' }],
            turnKind: 'other',
          }),
      }),
    );
    expect(p.sendNothing).toBe(true);
    expect(p.exceptions).toEqual([]);
    expect(p.nets).toEqual([]);
    const plain = fixture('Hi, can you quote for a fence panel? The old one is in a terrible state. NG7 1AA');
    const r = await route(plain, plain.turns[0]!, new FakeModelClient({ router: () => reading() }));
    expect(r.exceptions).toEqual([]);
    expect(r.nets).toEqual([]);
    expect(r.belts).toEqual({ ...NO_BELTS });
  });
});

describe('when an opt-out classification holds the conversation for a person', () => {
  const unsure = (kind: 'none' | 'call_only' | 'all_contact') => ({ kind, confidence: 0.6 });
  it('holds no reading, any all_contact, and an unsure preference or withdrawal', () => {
    expect(communicationBlocks(null, 0.9, 'Hi')).toBe(true);
    expect(communicationBlocks({ kind: 'none', confidence: Number.NaN }, 0.9, 'Hi')).toBe(true);
    expect(communicationBlocks({ kind: 'all_contact', confidence: 1 }, 0.9, 'stop')).toBe(true);
    expect(communicationBlocks(unsure('call_only'), 0.9, 'Not great with my phone')).toBe(true);
    expect(communicationBlocks(unsure('none'), 0.9, 'Maybe stop the messages for now')).toBe(true);
    expect(communicationBlocks(unsure('none'), 0.9, "I'd rather just text")).toBe(true);
    expect(communicationBlocks(unsure('none'), 0.9, "Don't ring me after six")).toBe(true);
  });

  it.each([
    "Please don't send me any more messages",
    'no more messages',
    "don't message me again",
    'stop texting me',
    'take me off your list',
  ])('holds an unsure none on %s', (text) => {
    expect(communicationBlocks(unsure('none'), 0.9, text)).toBe(true);
  });

  // Golden conversations 107 and 108: an ordinary question read as an unsure none silenced the desk.
  it('lets an unsure none through when its words could not withdraw anything', () => {
    for (const text of [
      'How much would the fan be?',
      'Do I have to? Not great with my phone',
      'Hi, can you service my boiler?',
    ])
      expect(communicationBlocks(unsure('none'), 0.9, text), text).toBe(false);
    expect(communicationBlocks({ kind: 'none', confidence: 0.95 }, 0.9, 'stop by on Friday')).toBe(false);
  });

  // The sweep's s016: an unsure no-call reading of a question about the job held it as a possible stop.
  it('lets an unsure no-call preference through when its words name no way of being contacted', () => {
    expect(communicationBlocks(unsure('call_only'), 0.9, 'Is that ok for satinwood over the top?')).toBe(
      false,
    );
    expect(communicationBlocks(unsure('call_only'), 0.9, 'Would text be better than calls?')).toBe(true);
  });
});

// The stated intent: words unrelated to contact are never read confidently as a call preference.
describe('what a sure channel preference needs to stand', () => {
  const sure = { kind: 'call_only' as const, confidence: 0.99 };

  it('drops one read from words that are not about being contacted', () => {
    expect(
      withPreferenceEvidence(sure, 'Keeping it is fine', 'Shall we take the old tap away?', 0.9),
    ).toEqual({ kind: 'none', confidence: 0.99 });
    expect(
      withPreferenceEvidence({ kind: 'calls_allowed', confidence: 0.97 }, 'Yes that works', null, 0.9),
    ).toEqual({ kind: 'none', confidence: 0.97 });
  });

  it.each(['The sink is blocked again', 'The extractor fan has stopped working'])(
    'drops one read from job words that could also end contact: %s',
    (words) => {
      expect(withPreferenceEvidence(sure, words, null, 0.9)).toEqual({ kind: 'none', confidence: 0.99 });
    },
  );

  it('drops one at exactly the threshold', () => {
    expect(
      withPreferenceEvidence({ kind: 'call_only', confidence: 0.9 }, 'Keeping it is fine', null, 0.9),
    ).toEqual({ kind: 'none', confidence: 0.9 });
  });

  it.each(['Text is easier for me', "Please don't ring me", 'WhatsApp is better.'])(
    'keeps one in the customer’s own words about contact: %s',
    (words) => {
      expect(withPreferenceEvidence(sure, words, null, 0.9)).toBe(sure);
    },
  );

  it('keeps one answering our own message about calling', () => {
    expect(withPreferenceEvidence(sure, 'No thanks', 'Shall we give you a ring tomorrow?', 0.9)).toBe(sure);
  });

  it('leaves unsure readings, other kinds and a failed reading alone', () => {
    const unsure = { kind: 'calls_allowed' as const, confidence: 0.4 };
    expect(withPreferenceEvidence(unsure, 'Keeping it is fine', null, 0.9)).toBe(unsure);
    const stop = { kind: 'all_contact' as const, confidence: 0.99 };
    expect(withPreferenceEvidence(stop, 'Keeping it is fine', null, 0.9)).toBe(stop);
    expect(withPreferenceEvidence(null, 'Keeping it is fine', null, 0.9)).toBeNull();
  });

  it.each(['NO REMINDERS', 'Could you stop the reminder texts?', 'ＮＯ ＲＥＭＩＮＤＥＲＳ'])(
    'keeps a refusal of reminders, sure or unsure, in words naming a reminder: %s',
    (words) => {
      for (const confidence of [0.98, 0.6]) {
        const refusal = { kind: 'marketing_only' as const, confidence };
        expect(withPreferenceEvidence(refusal, words, null, 0.9)).toBe(refusal);
      }
    },
  );

  it.each(['opt out', 'Stop.', 'Pas de rappels, merci'])(
    'reads a refusal of reminders in words naming none as an unsure stop: %s',
    (words) => {
      for (const confidence of [0.98, 0.6]) {
        const read = withPreferenceEvidence({ kind: 'marketing_only', confidence }, words, null, 0.9);
        expect(read.kind).toBe('all_contact');
        expect(read.confidence).toBeLessThan(0.9);
        expect(read.confidence).toBeLessThanOrEqual(confidence);
      }
    },
  );
});
