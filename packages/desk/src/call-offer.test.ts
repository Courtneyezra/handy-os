/**
 * The call offer's own rules (rulings 250, 258, 259; call-offer.ts): who is offered and when, the
 * words, what an answer says, and when the one nudge is due. The desk's use of them is driven
 * through the turn loop's own tests (@handy-os/agents).
 *
 * Lifted from handyservices-app `server/comms-v2/desk/call-offer.test.ts`. The cases on when the offer
 * is made were rewritten for ruling 258, which the old file predates, and those on answers for the
 * captain unticking callbacks as a reason for Ben (5 Dec 2026): no call time is offered or booked.
 */
import { describe, expect, it } from 'vitest';
import {
  asksRingElsewhere,
  customerMissedLine,
  CUSTOMER_MISSED_LINE,
  recordCustomerMissed,
  reopenedByMissedCall,
  CALL_OFFER_NUDGE_AFTER_MS,
  CALL_OFFER_NUDGE_LINE,
  CALL_HOLDING_LINE,
  CALL_OFFER_NUDGE_WITHIN_MS,
  realPersonLineText,
  emergencyCallNeeded,
  emergencySafetyAdvice,
  breakInAdvice,
  EMERGENCY_ADVICE,
  hasRung,
  notTheMoment,
  nudgeNeverDue,
  nudgeNotDue,
  offerLineText,
  offerableConversation,
  photosWaitForOffer,
  priceBeforeCall,
  offerAnswerOf,
  plainCallReply,
  recordOffer,
  type OfferMoment,
} from './call-offer';
import { recordFact, type CaseFile, type Party, type Turn } from './case-file';

// Tuesday 29 September 2026, 10:10 BST.
const TUESDAY = new Date('2026-09-29T09:10:00.000Z');

const party: Party = {
  personId: 'p1',
  role: 'new_person',
  name: 'Sam',
  canonical: 'phone:+447700900942',
  channels: [{ kind: 'whatsapp', address: '+447700900942', lastInboundAt: TUESDAY.toISOString() }],
  prefersText: false,
  alreadyRung: false,
  callOffered: false,
};
const turn = (over: Partial<Turn> = {}): Turn => ({
  id: 't2',
  at: TUESDAY.toISOString(),
  channel: 'whatsapp',
  direction: 'inbound',
  partyId: 'p1',
  kind: 'text',
  body: 'NG9 2AB',
  media: [],
  runId: null,
  approver: null,
  ...over,
});
const fileWith = (over: Partial<CaseFile> = {}): CaseFile => ({
  id: 'c1',
  openedAt: TUESDAY.toISOString(),
  parties: [party],
  stage: 'scoping',
  stageHistory: [],
  facts: [],
  ledger: [],
  held: [],
  releases: [],
  flags: [],
  intent: 'quote_request',
  intentHistory: [],
  routes: [],
  amendments: [],
  scopingFrom: null,
  job: { type: 'leaking tap', location: 'NG9 2AB', quoteRef: null, bookingRef: null },
  sends: [],
  sentRunIds: [],
  turns: [
    {
      id: 't1',
      at: '2026-09-29T09:00:00.000Z',
      channel: 'whatsapp',
      direction: 'inbound',
      partyId: 'p1',
      kind: 'text',
      body: 'my tap is leaking',
      media: [],
      runId: null,
      approver: null,
    },
    {
      id: 'o1',
      at: '2026-09-29T09:01:00.000Z',
      channel: 'whatsapp',
      direction: 'outbound',
      partyId: 'p1',
      kind: 'text',
      body: 'Where are you based?',
      media: [],
      runId: 'run_1',
      approver: 'agent:desk',
    },
  ],
  ...over,
});
const moment: OfferMoment = {
  jobDescribed: true,
  locationKnown: true,
  scoped: true,
  stillListing: false,
  turnKind: 'answer',
  busy: false,
};

it('keeps the signed 999 advice for a break-in, beside the reply rather than in place of it (ruling 283)', () => {
  expect(breakInAdvice("Someone's tried to break in and the back door won't lock")).toBe(
    "If anyone's still around, ring 999 first. Stay somewhere secure and we'll talk you through the next steps.",
  );
  expect(emergencySafetyAdvice("Someone's tried to break in and the back door won't lock")).toBeNull();
  for (const body of ['We have been burgled', 'Our house was broken into'])
    expect(breakInAdvice(body), body).toBe(EMERGENCY_ADVICE.security);
  for (const body of ["The back door won't lock since the frame split", 'Can you fit a burglar alarm?'])
    expect(breakInAdvice(body), body).toBeNull();
});

describe('the words', () => {
  it('keeps the one nudge and the connected-call acknowledgement short', () => {
    expect(CALL_OFFER_NUDGE_LINE).toBe('Just checking, fancy a quick call?');
    expect(CALL_HOLDING_LINE).toBe('Lovely, just grabbing someone for you, give us a couple of minutes.');
    expect(CALL_HOLDING_LINE).not.toMatch(/\bnow\b/);
  });

  it('offers only a call now, with no time to pick', () => {
    expect(offerLineText()).toBe('Fancy a quick call? We can ring you now if that suits.');
    expect(realPersonLineText()).toBe('Want a quick call with Ben? He can ring now if that suits.');
  });
});

describe('who is offered, and when', () => {
  it.each([
    ['Water is pouring from the sink and the floor is flooding', 'stopcock'],
    ['Water is leaking through my ceiling and I cannot stop it', 'stopcock'],
    ['There is a water leak through my ceiling', 'stopcock'],
    ['Leaking water is coming through my ceiling', 'stopcock'],
    ['Water is gushing through my ceiling', 'stopcock'],
    ['The socket is sparking with exposed wires', 'electrician'],
    ['There is no sparking, but water is pouring from the sink', 'stopcock'],
    ['This is not an emergency, but the socket is sparking', 'electrician'],
    ['My home is flooding which I cannot stop', 'stopcock'],
    ['The flooding is not stopping', 'stopcock'],
    ["The flooding isn't stopping", 'stopcock'],
    ['The burning smell is not going away', 'electrician'],
    ['The sparking is not stopping', 'electrician'],
    ['The exposed wires are not getting repaired', 'electrician'],
    ['A burst pipe is leaking which I cannot stop', 'stopcock'],
    ['Water is pouring out which I cannot stop', 'stopcock'],
    ['The socket is sparking which I cannot stop', 'electrician'],
    ['There are exposed wires which I cannot make safe', 'electrician'],
    ['There is a burning smell which I cannot locate', 'electrician'],
    ['I cannot stop it: my home is flooding', 'stopcock'],
    ['There is no flooding but the socket is sparking which I cannot stop', 'electrician'],
    ["Sorry it's so late, water's coming through the kitchen ceiling from the bathroom", 'stopcock'],
  ])('bridges an emergency early with safety advice: %s', (body, advice) => {
    expect(emergencyCallNeeded(body)).toBe(true);
    expect(emergencySafetyAdvice(body)).toContain(advice);
  });

  // Ruling 283 (the captain, 28 Oct 2026): only danger now stops scoping. A home that cannot be
  // secured, a break-in, no water, the only toilet, a lock-out, a leak that is not pouring and the word
  // "emergency" are urgent at most: answered and scoped, with the Priority tier on the quote.
  it.each([
    "I can't secure my home because the front door is broken",
    'We have no running water',
    'The only toilet is blocked',
    'The only toilet is not working',
    'The water leak is not going away',
    'I cannot lock my home which is not getting fixed',
    'We have no water which is not getting restored',
    'The only toilet is blocked which is not getting cleared',
    'This emergency is not going away',
    'I cannot lock my front door because I do not have a working key',
    'We have no running water which I cannot restore',
    'The only toilet is blocked which I cannot clear',
    'The only toilet is not working which I cannot fix',
    'This is an emergency which I cannot handle',
    "Someone's tried to break in, the back door lock's smashed and it won't lock. NG6 8AA",
    "The back door won't lock since the frame split",
    'We have been burgled',
    'Our house was broken into',
    "Our only toilet won't flush, the handle just spins. NG2 6AB, 3 kids in the house!",
    "I'm locked out, the front door latch has jammed and I'm stood outside with the kids.",
  ])('keeps urgent work that is no danger now in normal intake: %s', (body) => {
    expect(emergencyCallNeeded(body)).toBe(false);
    expect(emergencySafetyAdvice(body)).toBeNull();
  });

  it.each([
    'A gate repair asap',
    'Can you fit a burglar alarm?',
    'Can you fit a break-in alarm?',
    'Can you replace my burglar alarm battery?',
    'My kitchen tap is dripping',
    'This is not an emergency',
    'The tap needs replacing; there is no water leaking',
    'No water is leaking from the tap',
    'There is no water dripping from the tap',
    'The socket is not sparking',
    'There is no flooding',
    'It is not a burst pipe',
    'There are no exposed wires',
    'There is no burning smell',
    'It is not true that I cannot lock my front door',
    'It is not true that we have no running water',
    'The only toilet is not blocked',
    "The only toilet isn't broken",
    'There is no emergency',
    'The water leak is not happening',
    'The burning smell is not present',
    'I cannot lock my home is not true',
    'We have no water is not true',
    'The only toilet is blocked is not true',
    'The emergency is not real',
    'My home is not currently flooding',
    'The only toilet is not actually blocked',
    'The only toilet is not out of order',
    'The flooding is not happening',
    "The sparking isn't happening",
    "The only toilet being blocked isn't true",
    'There is no flooding but there is not any sparking',
    "My back gate's hanging off its hinges, can you fix it asap? NG7 2QT",
    "The bathroom door won't lock",
    'The ceiling needs painting',
    "I'm not locked out, I just need a new key cut",
    // The sweep's s012: a negation reaches every hazard it lists.
    "Front plate's cracked, still works fine, not hot or sparking.",
    "The front plate's cracked, socket still works, nothing hot or sparking.",
  ])('keeps an ordinary or negated emergency in normal intake: %s', (body) => {
    expect(emergencyCallNeeded(body)).toBe(false);
    expect(emergencySafetyAdvice(body)).toBeNull();
  });

  it('a new job enquiry on WhatsApp or SMS, never a question about an existing job, a web form or someone who prefers text', () => {
    expect(offerableConversation(fileWith(), party, turn())).toBe(true);
    expect(offerableConversation(fileWith(), party, turn({ channel: 'sms' }))).toBe(true);
    expect(offerableConversation(fileWith({ intent: 'booking' }), party, turn())).toBe(false);
    // A quote drafted for Ben to price is not one the customer has; one sent moves the stage on.
    expect(
      offerableConversation(
        fileWith({ job: { type: 'leaking tap', location: 'NG9 2AB', quoteRef: 'q1', bookingRef: null } }),
        party,
        turn(),
      ),
    ).toBe(true);
    expect(
      offerableConversation(
        fileWith({ job: { type: 'leaking tap', location: 'NG9 2AB', quoteRef: 'q1', bookingRef: 'b1' } }),
        party,
        turn(),
      ),
    ).toBe(false);
    expect(offerableConversation(fileWith({ stage: 'quoted' }), party, turn())).toBe(false);
    expect(offerableConversation(fileWith(), party, turn({ channel: 'form' }))).toBe(false);
    expect(offerableConversation(fileWith(), { ...party, prefersText: true }, turn())).toBe(false);
    expect(offerableConversation(fileWith(), { ...party, alreadyRung: true }, turn())).toBe(false);
  });

  it('after basic what and where, including the first reply, but not while they are still listing', () => {
    expect(notTheMoment(fileWith(), party, turn(), moment)).toBeNull();
    expect(notTheMoment(fileWith({ turns: [fileWith().turns[0]!] }), party, turn(), moment)).toBeNull();
    expect(notTheMoment(fileWith(), party, turn(), { ...moment, jobDescribed: false })).toMatch(
      /not yet described/,
    );
    expect(notTheMoment(fileWith(), party, turn(), { ...moment, scoped: false })).toMatch(
      /Scoping did not read/,
    );
    expect(notTheMoment(fileWith(), party, turn(), { ...moment, stillListing: true })).toMatch(
      /still listing/,
    );
    for (const turnKind of ['promise_of_more', 'short_pause', 'not_ready'])
      expect(notTheMoment(fileWith(), party, turn(), { ...moment, turnKind }), turnKind).toMatch(/wait/);
    expect(notTheMoment(fileWith(), party, turn(), { ...moment, busy: true })).toMatch(/something else/);
  });

  it.each([
    'Just need a price please',
    'Price to remove a TV bracket please?',
    'Can I get a quote for removing a TV bracket?',
    'Could you quote me for this?',
    'I only want an estimate',
    'How much would this cost?',
    'What would it cost to remove this bracket?',
    'Quote please',
    'Kitchen tap dripping, please quote.',
  ])('lets a clear price request proceed without a call: %s', (body) => {
    const file = fileWith();
    const newest = turn({ body });
    expect(priceBeforeCall(file, newest)).toBe(true);
    expect(offerableConversation(file, party, newest)).toBe(false);
    expect(photosWaitForOffer(file, party, newest)).toBe(false);
  });

  it('remembers a price request when the location or media follows on another turn', () => {
    const file = fileWith();
    file.turns[0]!.body = 'Price to remove a TV bracket please?';
    file.job.location = null;
    expect(priceBeforeCall(file, turn())).toBe(false);
    file.job.location = 'NG3 3EG';
    expect(priceBeforeCall(file, turn())).toBe(true);
    expect(offerableConversation(file, party, turn())).toBe(false);
    expect(photosWaitForOffer(file, party, turn())).toBe(false);
    file.job.type = null;
    expect(priceBeforeCall(file, turn())).toBe(false);
    const photo = turn({
      media: [
        { id: 'photo', kind: 'image', mime: 'image/jpeg', path: 'test/photo', url: null, description: null },
      ],
    });
    expect(priceBeforeCall(file, photo)).toBe(true);
    expect(offerableConversation(file, party, photo)).toBe(false);
  });

  it('honours a later explicit call request through its acceptance, and can return to the price path', () => {
    const file = fileWith();
    file.turns[0]!.body = 'Just need a price please';
    expect(priceBeforeCall(file, turn())).toBe(true);
    file.turns.push(turn({ id: 'call-request', body: 'Could you call me?' }));
    expect(priceBeforeCall(file, turn({ body: 'Now please' }))).toBe(false);
    expect(priceBeforeCall(file, turn({ body: 'Actually, just need a price please' }))).toBe(true);
  });

  it.each([
    'Just need a price, could you call me?',
    'I want a quote. Can I speak to Ben?',
    'I need a quote, water is pouring out',
    'How much to repair this? My socket is sparking',
  ])('keeps the call path for explicit talk requests and emergencies: %s', (body) => {
    const newest = turn({ body });
    expect(priceBeforeCall(fileWith(), newest)).toBe(false);
    expect(offerableConversation(fileWith(), party, newest)).toBe(true);
  });

  it.each(['I already have a quote', "I don't need a price", 'How much space does the bracket need?'])(
    'does not infer a price request from unrelated or negated words: %s',
    (body) => {
      expect(priceBeforeCall(fileWith(), turn({ body }))).toBe(false);
    },
  );

  it('keeps the call path when the scope has an unresolved safety issue', () => {
    const file = fileWith();
    recordFact(file, {
      key: 'scoping_assessment',
      value: JSON.stringify({
        assessment: {
          decision: 'ask_one_question',
          reasons: ['Safety is not established'],
          lines: [],
          unknowns: [{ key: 'electrical-safety', detail: 'whether wires are live', affects: ['safety'] }],
        },
        scopeFactIds: [],
        evaluatedTurnId: 't1',
      }),
      source: { kind: 'thread', turnId: 't1' },
      by: 'scoping',
    });
    expect(priceBeforeCall(file, turn({ body: 'Just need a price please' }))).toBe(false);
    expect(offerableConversation(file, party, turn({ body: 'Just need a price please' }))).toBe(true);
  });

  it('does not wait for Scoping to run out of questions: job details may remain, but basic where must be known', () => {
    // The job is described and the postcode is not on the file yet: the old rule waited here, and the offer never fired live.
    const noPostcode = fileWith({
      job: { type: 'leaking tap', location: null, quoteRef: null, bookingRef: null },
    });
    expect(
      notTheMoment(noPostcode, party, turn({ body: 'it drips all night' }), {
        ...moment,
        locationKnown: false,
      }),
    ).toMatch(/location/);
    // A detail of the job still unknown is for the call, or later scoping.
    expect(notTheMoment(fileWith(), party, turn({ body: 'the kitchen one' }), moment)).toBeNull();
    expect(notTheMoment(fileWith({ stage: 'ready' }), party, turn(), moment)).toBeNull();
    // At ready the job is described: Scoping need not have read the turn (ruling 258).
    expect(
      notTheMoment(fileWith({ stage: 'ready' }), party, turn(), { ...moment, scoped: false }),
    ).toBeNull();
  });

  it('is never made to a customer who has already rung us: the call is the human touch point, not a scoping tool (ruling 259)', () => {
    expect(hasRung(fileWith(), party)).toBe(false);
    expect(hasRung(fileWith(), { ...party, alreadyRung: true })).toBe(true);
    // A call of theirs on the conversation, however the party was first recorded.
    const rang = fileWith();
    rang.turns.push({
      id: 'call1',
      at: '2026-09-29T09:05:00.000Z',
      channel: 'call',
      direction: 'inbound',
      partyId: 'p1',
      kind: 'call_transcript',
      body: 'Caller: I need a tap looking at.',
      media: [],
      runId: null,
      approver: null,
    });
    expect(hasRung(rang, party)).toBe(true);
    expect(offerableConversation(rang, party, turn())).toBe(false);
    expect(notTheMoment(rang, party, turn(), moment)).toMatch(/not a new job enquiry/);
    // Someone else's call on the conversation is not theirs.
    const other = fileWith();
    other.turns.push({
      id: 'call2',
      at: '2026-09-29T09:05:00.000Z',
      channel: 'call',
      direction: 'inbound',
      partyId: 'p2',
      kind: 'call_transcript',
      body: 'Caller: hello.',
      media: [],
      runId: null,
      approver: null,
    });
    expect(hasRung(other, party)).toBe(false);
    // A call we placed to them is not them ringing us.
    const ours = fileWith();
    ours.turns.push({
      id: 'call3',
      at: '2026-09-29T09:05:00.000Z',
      channel: 'call',
      direction: 'outbound',
      partyId: 'p1',
      kind: 'call_transcript',
      body: 'Desk: hello.',
      media: [],
      runId: 'run_2',
      approver: 'agent:desk',
    });
    expect(hasRung(ours, party)).toBe(false);
  });

  it('holds a photo ask back while an offer is still to come or stands unanswered', () => {
    expect(photosWaitForOffer(fileWith(), party, turn())).toBe(true);
    expect(photosWaitForOffer(fileWith(), { ...party, alreadyRung: true }, turn())).toBe(false);
    const offered = fileWith();
    recordOffer(offered, { at: TUESDAY, turnId: 'o2', nowOffered: true });
    expect(photosWaitForOffer(offered, party, turn())).toBe(true);
    offered.callOffer!.state = 'declined';
    expect(photosWaitForOffer(offered, party, turn())).toBe(false);
  });

  it('once offered, never again on the conversation', () => {
    const file = fileWith();
    recordOffer(file, { at: TUESDAY, turnId: 'o2', nowOffered: true });
    file.callOffer!.state = 'declined';
    expect(offerableConversation(file, party, turn())).toBe(false);
  });
});

/** What the model read, as `readCallReply` hands it over: the kind, and the customer's own words for when. */
const read = (kind: 'now' | 'later' | 'at_time' | 'declined' | 'not_an_answer', time = '') => ({
  kind,
  time,
});

describe('the plain reply, the only one code reads (the captain, 26 Oct 2026)', () => {
  it('reads an unambiguous yes or "ring me now" as now', () => {
    for (const said of [
      'yes please',
      'Yes please',
      'now please',
      'now is good',
      'ok go on',
      'go ahead',
      'Yes, go ahead',
      'call me now',
      'Can you call me now?',
      'give me a ring',
      'call me asap',
      'No problem, ring me now',
      "I'm free now",
      'Ok, now',
    ])
      expect(plainCallReply(said, { offered: 'now' }), said).toEqual({ kind: 'now', time: '' });
  });

  it('reads an unambiguous no or text only as a decline, and photos with no words as photos instead', () => {
    for (const said of [
      'no',
      'No.',
      'nah',
      'nope',
      'No thank you',
      'no, thanks!',
      'not really',
      'No calls please',
      'Text is fine',
      'text only',
    ])
      expect(plainCallReply(said, { offered: 'now' })?.kind, said).toBe('declined');
    expect(plainCallReply('', { offered: 'now', media: true })).toMatchObject({
      kind: 'declined',
      why: 'they sent photos instead',
    });
  });

  it('leaves everything else to the model, the replies eleven rounds of word rules misread among them', () => {
    for (const said of [
      'Yes ring me after I finish dinner',
      'Give me a buzz. Found the stopcock',
      "Yes please, it's not a good time",
      'The leak is around the base',
      "Yes please ring me. Found the stopcock, it's off",
      "Can you ring me please? Found the stopcock, it's off",
      'Yes ring me, I switched it off before messaging',
      'This is a mixer tap',
      'The stopcock works',
      'Could you call me after 3?',
      'Ring me at lunchtime',
      'Yes please. In five minutes would be ideal.',
      'Photos are easier',
      'No worries',
      'ok thanks',
      'ok',
      "The doorbell won't ring",
    ])
      expect(plainCallReply(said, { offered: 'now' }), said).toBeNull();
  });

  it('takes a bare yes for nothing where no call was offered: only words asking us to ring', () => {
    for (const offered of ['none', 'ring_us'] as const) {
      expect(plainCallReply('Yes please', { offered })).toBeNull();
      expect(plainCallReply('no', { offered })).toBeNull();
      expect(plainCallReply('', { offered, media: true })).toBeNull();
      expect(plainCallReply('Can you ring me please?', { offered })).toEqual({ kind: 'now', time: '' });
    }
  });
});

describe('what a reply does to the offer', () => {
  it('leaves the offer standing on no answer, job information included', () => {
    expect(offerAnswerOf(null, 'The leak is around the base')).toBeNull();
    expect(offerAnswerOf(read('not_an_answer'), 'The leak is around the base')).toBeNull();
  });

  it('declines on a no', () => {
    expect(offerAnswerOf(read('declined'), 'no thanks')).toMatchObject({ kind: 'declined' });
  });

  it('rings now where the turn says now, else takes the call as offered', () => {
    expect(offerAnswerOf(read('now'), 'yes please, now is good')).toEqual({ kind: 'now' });
    expect(offerAnswerOf(read('now'), 'Give me a buzz. Found the stopcock')).toEqual({ kind: 'yes' });
  });

  // HAO-952 part 7: only a stated time is a time. "Not a good time" or "after dinner" names none, so
  // "we don't book times" would be false of it and the callback is owed instead.
  it.each([
    ['later', '', "Yes please, it's not a good time", false],
    ['later', 'after I finish dinner', 'Yes ring me after I finish dinner', false],
    ['later', '', "Yes please. In five minutes since I'm at work.", true],
    ['at_time', '11am', '11am works', true],
    ['at_time', 'Tuesday at 11', 'Tuesday at 11 works', true],
  ] as const)(
    'takes a deferral or a stated time as later, booking nothing: %s %s',
    (kind, time, body, timed) => {
      expect(offerAnswerOf(read(kind, time), body)).toEqual({ kind: 'later', timed });
    },
  );
});

describe('the one nudge', () => {
  it('is due two quiet hours after an unanswered offer, between 8am and 8pm, once', () => {
    const file = fileWith();
    recordOffer(file, { at: TUESDAY, turnId: 'o2', nowOffered: true });
    expect(nudgeNotDue(file, new Date(TUESDAY.getTime() + CALL_OFFER_NUDGE_AFTER_MS - 60_000))).toMatch(
      /two quiet hours/,
    );
    expect(nudgeNotDue(file, new Date(TUESDAY.getTime() + CALL_OFFER_NUDGE_AFTER_MS))).toBeNull();
    // 21:10 BST.
    expect(nudgeNotDue(file, new Date('2026-09-29T20:10:00.000Z'))).toMatch(/8am to 8pm/);
    file.callOffer!.nudgedAt = TUESDAY.toISOString();
    expect(nudgeNotDue(file, new Date(TUESDAY.getTime() + 3 * 3_600_000))).toMatch(/already been spent/);
  });

  it('is not due once the customer has written since the offer', () => {
    const file = fileWith();
    recordOffer(file, { at: TUESDAY, turnId: 'o2', nowOffered: true });
    file.turns.push({
      id: 't3',
      at: new Date(TUESDAY.getTime() + 60_000).toISOString(),
      channel: 'whatsapp',
      direction: 'inbound',
      partyId: 'p1',
      kind: 'text',
      body: 'one sec',
      media: [],
      runId: null,
      approver: null,
    });
    expect(nudgeNotDue(file, new Date(TUESDAY.getTime() + 3 * 3_600_000))).toMatch(/written since/);
  });
});

describe('the one nudge, never', () => {
  it('never goes on an offer more than a day old', () => {
    const file = fileWith();
    recordOffer(file, { at: TUESDAY, turnId: 'o2', nowOffered: true });
    // Wednesday 30 September, 10:11 BST: a day and a minute on, within 8am to 8pm.
    const late = new Date(TUESDAY.getTime() + CALL_OFFER_NUDGE_WITHIN_MS + 60_000);
    expect(nudgeNotDue(file, late)).toMatch(/more than a day old/);
    expect(nudgeNeverDue(file, late)).toMatch(/more than a day old/);
  });

  it('can still be due while the offer stands unanswered and unnudged, and never once it is answered or spent', () => {
    const at = new Date(TUESDAY.getTime() + 60_000);
    expect(nudgeNeverDue(fileWith(), at)).toMatch(/no offer stands/);
    const file = fileWith();
    recordOffer(file, { at: TUESDAY, turnId: 'o2', nowOffered: true });
    expect(nudgeNeverDue(file, at)).toBeNull();
    file.callOffer!.nudgeNotSent = 'call-first is off';
    expect(nudgeNeverDue(file, at)).toMatch(/already been spent/);
    const declined = fileWith();
    recordOffer(declined, { at: TUESDAY, turnId: 'o2', nowOffered: true });
    declined.callOffer!.state = 'declined';
    expect(nudgeNeverDue(declined, at)).toMatch(/no offer stands/);
  });
});

// HAO-658: Anubhav asked to be rung on WhatsApp or a UK mobile after a missed call, and had already sent a video.
describe('after a missed call', () => {
  it('recognises a request to be rung elsewhere, and only after the call missed', () => {
    const file = fileWith();
    const offer = recordOffer(file, { at: TUESDAY, turnId: 'o2', nowOffered: true });
    expect(reopenedByMissedCall(offer)).toBe(false);
    offer.state = 'taken';
    offer.takenAs = 'now';
    offer.bridgeId = 'b1';
    expect(recordCustomerMissed(offer, TUESDAY, 'b1')).toBe(true);
    expect(reopenedByMissedCall(offer)).toBe(true);
    expect(asksRingElsewhere('Can you ring me on whatsapp or on a uk mobile')).toBe(true);
    expect(asksRingElsewhere('The handle is loose on two doors')).toBe(false);
  });

  it('asks for a video only of a customer who has sent none', () => {
    expect(customerMissedLine(false)).toBe(CUSTOMER_MISSED_LINE);
    expect(customerMissedLine(false)).toMatch(/video/);
    expect(customerMissedLine(true)).not.toMatch(/photo|video/);
  });
});
