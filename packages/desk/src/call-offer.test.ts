/**
 * The call offer's own rules (rulings 250, 258, 259; call-offer.ts): who is offered and when, the
 * words, what an answer says, and when the one nudge is due. The desk's use of them is driven
 * through the turn loop's own tests (@handy-os/agents).
 *
 * Lifted from handyservices-app `server/comms-v2/desk/call-offer.test.ts`. The slots are written out
 * by hand here: working out when anybody is free is the availability resolver's, not this file's.
 * The cases on when the offer is made were rewritten for ruling 258, which the old file predates.
 */
import { describe, expect, it } from 'vitest';
import {
  CALL_OFFER_NUDGE_AFTER_MS,
  CALL_OFFER_NUDGE_LINE,
  CALL_HOLDING_LINE,
  CALL_OFFER_NUDGE_WITHIN_MS,
  nextCallMorning,
  morningSlot,
  bookedLineText,
  realPersonLineText,
  benOnAJobLineText,
  emergencyCallNeeded,
  emergencySafetyAdvice,
  breakInAdvice,
  EMERGENCY_ADVICE,
  hasRung,
  notTheMoment,
  nudgeNeverDue,
  nudgeNotDue,
  offerLineText,
  offerTimes,
  offerableConversation,
  photosWaitForOffer,
  priceBeforeCall,
  pickLineText,
  pickedSlot,
  offerAnswerOf,
  plainCallReply,
  recordOffer,
  recordSlotBooked,
  recordTimesAgain,
  recordBenMissed,
  recordSlotsShown,
  nearLineText,
  slotsNear,
  slotsInWords,
  type CallOfferDeps,
  type CallSlot,
  type OfferMoment,
} from './call-offer';
import { recordFact, type CaseFile, type Party, type Turn } from './case-file';

// Tuesday 29 September 2026, 10:10 BST.
const TUESDAY = new Date('2026-09-29T09:10:00.000Z');
// Friday 2 October 2026, 16:40 BST.
const FRIDAY = new Date('2026-10-02T15:40:00.000Z');

/** One half-hour slot as the availability resolver hands it over: its start, its end and the words a customer reads. */
const slot = (startsAt: string, label: string): CallSlot => ({
  startsAt,
  endsAt: new Date(Date.parse(startsAt) + 30 * 60_000).toISOString(),
  label,
});
/** The next three free slots after each instant the tests stand at, as the resolver would read them. */
const SLOTS: Record<string, CallSlot[]> = {
  [TUESDAY.toISOString()]: [
    slot('2026-09-29T09:30:00.000Z', 'Tuesday 29 September, 10:30am'),
    slot('2026-09-29T10:00:00.000Z', 'Tuesday 29 September, 11:00am'),
    slot('2026-09-29T10:30:00.000Z', 'Tuesday 29 September, 11:30am'),
  ],
  [FRIDAY.toISOString()]: [
    slot('2026-10-02T16:00:00.000Z', 'Friday 2 October, 5:00pm'),
    slot('2026-10-02T16:30:00.000Z', 'Friday 2 October, 5:30pm'),
    slot('2026-10-05T07:00:00.000Z', 'Monday 5 October, 8:00am'),
  ],
};
const slots = (at: Date): CallSlot[] => SLOTS[at.toISOString()] ?? [];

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
  it('names a day once and drops ":00" from a time on the hour', () => {
    expect(slotsInWords(slots(TUESDAY))).toBe('Tuesday 29 September about 10:30am, 11am or 11:30am');
    // Friday late afternoon runs over the weekend into Monday.
    expect(slotsInWords(slots(FRIDAY))).toBe(
      'Friday 2 October about 5pm or 5:30pm, or Monday 5 October about 8am',
    );
  });

  it('keeps the one nudge and the connected-call acknowledgement short', () => {
    expect(CALL_OFFER_NUDGE_LINE).toBe('Just checking, fancy a quick call?');
    expect(CALL_HOLDING_LINE).toBe('Lovely, just grabbing someone for you, give us a couple of minutes.');
    expect(CALL_HOLDING_LINE).not.toMatch(/\bnow\b/);
  });

  it('offers a call without a slot menu', () => {
    const s = slots(TUESDAY);
    expect(offerLineText(true, s)).toBe('Fancy a quick call? We can ring you now if that suits.');
    expect(offerLineText(false, s)).toBe('Fancy a quick call?');
    expect(pickLineText(s, true)).toBe(
      'Sorry, that time has just gone. When would suit you for a quick call?',
    );
    expect(realPersonLineText(true, s)).toBe('Want a quick call with Ben? He can ring now if that suits.');
    expect(realPersonLineText(false, s)).toBe('Want a quick call with Ben?');
    expect(pickLineText(s, false)).toBe('When would suit you for a quick call?');
    expect(benOnAJobLineText(s)).toBe(
      "Sorry, we're on a job right now. When would suit you for a quick call?",
    );
    expect(bookedLineText(s[1]!)).toBe("OK, we'll ring you on Tuesday 29 September about 11am.");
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
    recordOffer(offered, { at: TUESDAY, turnId: 'o2', nowOffered: true, slots: slots(TUESDAY) });
    expect(photosWaitForOffer(offered, party, turn())).toBe(true);
    offered.callOffer!.state = 'declined';
    expect(photosWaitForOffer(offered, party, turn())).toBe(false);
  });

  it('once offered, never again on the conversation', () => {
    const file = fileWith();
    recordOffer(file, { at: TUESDAY, turnId: 'o2', nowOffered: true, slots: slots(TUESDAY) });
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
  const offer = { slots: slots(TUESDAY), nowOffered: true };

  it('leaves the offer standing on no answer, job information included', () => {
    expect(offerAnswerOf(null, 'The leak is around the base', offer)).toBeNull();
    expect(offerAnswerOf(read('not_an_answer'), 'The leak is around the base', offer)).toBeNull();
  });

  it('declines on a no', () => {
    expect(offerAnswerOf(read('declined'), 'no thanks', offer)).toMatchObject({ kind: 'declined' });
  });

  it('rings now where the turn says now, else takes the call as offered', () => {
    expect(offerAnswerOf(read('now'), 'yes please, now is good', offer)).toEqual({ kind: 'now' });
    expect(offerAnswerOf(read('now'), 'Give me a buzz. Found the stopcock', offer)).toEqual({ kind: 'yes' });
  });

  it('asks when suits on a deferral with no time it can book', () => {
    expect(offerAnswerOf(read('later'), "Yes please, it's not a good time", offer)).toEqual({
      kind: 'later',
    });
    expect(
      offerAnswerOf(read('later', 'after I finish dinner'), 'Yes ring me after I finish dinner', offer),
    ).toEqual({ kind: 'later' });
  });

  it('books the free slot a stated time names, and hands a time it cannot book to a person', () => {
    expect(offerAnswerOf(read('at_time', '11am'), '11am works', offer)).toMatchObject({
      kind: 'slot',
      slot: { label: 'Tuesday 29 September, 11:00am' },
    });
    expect(offerAnswerOf(read('at_time', '10.30'), '10.30 please', offer)).toMatchObject({
      kind: 'slot',
      slot: { label: 'Tuesday 29 September, 10:30am' },
    });
    expect(offerAnswerOf(read('at_time', 'Tuesday at 11'), 'Tuesday at 11 works', offer)).toMatchObject({
      kind: 'slot',
      slot: { label: 'Tuesday 29 September, 11:00am' },
    });
    expect(offerAnswerOf(read('at_time', 'at 4'), 'can you call me at 4?', offer)).toEqual({
      kind: 'another_time',
    });
    expect(offerAnswerOf(read('at_time', 'the last one'), 'the last one', offer)).toEqual({
      kind: 'another_time',
    });
    expect(offerAnswerOf(read('at_time', '2'), '2', offer)).toEqual({ kind: 'another_time' });
    const afternoon = {
      ...offer.slots[0]!,
      startsAt: '2026-09-29T13:00:00Z',
      endsAt: '2026-09-29T13:30:00Z',
    };
    expect(
      offerAnswerOf(read('at_time', '2'), '2', { ...offer, slots: [...offer.slots, afternoon] }),
    ).toEqual({
      kind: 'slot',
      slot: afternoon,
    });
    expect(pickedSlot('at 4', offer.slots)).toBeNull();
    expect(pickedSlot('2', offer.slots)).toBeNull();
    expect(pickedSlot('the second one', offer.slots)).toBeNull();
  });

  it.each([
    'before 3pm',
    'before 11am',
    'after 11am',
    'until 11am',
    'by 11am',
    'not 11am',
    'Tuesday next week',
    'this weekend',
    'weekend',
    'tonight',
    'in two days at 11am',
    'Christmas morning',
    'this time tomorrow at 11am',
    'Tuesday 6 October at 11am',
    'Tuesday 6th at 11am',
  ])('hands unsupported time qualifiers to a person: %s', (time) => {
    expect(pickedSlot(time, offer.slots, TUESDAY)).toBeNull();
    expect(offerAnswerOf(read('at_time', time), time, offer, TUESDAY)).toEqual({ kind: 'another_time' });
  });

  it('keeps this morning on today and never selects tomorrow morning after it has passed', () => {
    const morning = offer.slots[0]!;
    const tomorrow = {
      ...morning,
      startsAt: '2026-09-30T09:30:00Z',
      endsAt: '2026-09-30T10:00:00Z',
    };
    const morningOffer = { ...offer, slots: [morning, tomorrow], slotMenuShown: true };
    expect(offerAnswerOf(read('at_time', 'this morning'), 'this morning', morningOffer, TUESDAY)).toEqual({
      kind: 'slot',
      slot: morning,
    });
    const afternoon = new Date('2026-09-29T14:00:00Z');
    for (const kind of ['at_time', 'later'] as const) {
      expect(offerAnswerOf(read(kind, 'this morning'), 'this morning', morningOffer, afternoon)).toEqual({
        kind: kind === 'at_time' ? 'another_time' : 'later',
      });
    }
  });

  it('carries a failed-reading callback requirement through the offer answer', () => {
    expect(
      offerAnswerOf({ kind: 'later', time: '', needsCallback: true }, 'Call me later', offer, TUESDAY),
    ).toEqual({ kind: 'later', needsCallback: true });
    expect(offerAnswerOf(read('later'), 'Call me later', offer, TUESDAY)).toEqual({ kind: 'later' });
  });

  it('picks a slot only on the day the customer names', () => {
    const at = (time: string) => offerAnswerOf(read('at_time', time), time, offer, TUESDAY);
    for (const said of ['Wednesday at 11am', 'tomorrow at 11am', 'Thursday at 1pm', '4pm'])
      expect(at(said), said).toEqual({ kind: 'another_time' });
    expect(at('today at 11am')).toMatchObject({
      kind: 'slot',
      slot: { label: 'Tuesday 29 September, 11:00am' },
    });
    const acrossTheWeekend = { slots: slots(FRIDAY), nowOffered: false };
    expect(
      offerAnswerOf(read('at_time', 'Monday at 5pm'), 'Monday at 5pm', acrossTheWeekend, FRIDAY),
    ).toEqual({
      kind: 'another_time',
    });
    expect(
      offerAnswerOf(read('at_time', 'Monday at 8am'), 'Monday at 8am', acrossTheWeekend, FRIDAY),
    ).toMatchObject({ kind: 'slot', slot: { label: 'Monday 5 October, 8:00am' } });
  });

  it('hands unseen ordinal choices to a person, but can book a customer-nominated free time', () => {
    const softOffer = { ...offer, slotMenuShown: false };
    for (const body of ['second', 'the first one', 'third please', '1'])
      expect(offerAnswerOf(read('at_time', body), body, softOffer, TUESDAY), body).toEqual({
        kind: 'another_time',
      });
    expect(offerAnswerOf(read('at_time', '11am'), '11am please', softOffer, TUESDAY)).toEqual({
      kind: 'slot',
      slot: offer.slots[1],
    });
  });

  it.each(['initial', 'refreshed', 'missed'] as const)(
    'requires a selected day for unseen future slots on a %s offer',
    (state) => {
      const file = fileWith();
      const offer = recordOffer(file, {
        at: FRIDAY,
        turnId: 'invitation',
        nowOffered: false,
        slots: slots(FRIDAY),
      });
      if (state === 'refreshed') recordTimesAgain(offer, FRIDAY, slots(FRIDAY), 'another time', 'reply');
      if (state === 'missed') recordBenMissed(offer, FRIDAY, slots(FRIDAY), 'reply');
      const at = (time: string) => offerAnswerOf(read('at_time', time), time, offer, FRIDAY);
      for (const body of ['8am', 'at 8am', 'today at 8am', 'tomorrow at 8am'])
        expect(at(body), body).toEqual({ kind: 'another_time' });
      expect(at('Monday at 8am')).toEqual({ kind: 'slot', slot: slots(FRIDAY)[2] });
      expect(at('5pm')).toEqual({ kind: 'slot', slot: slots(FRIDAY)[0] });
    },
  );
});

describe('the one nudge', () => {
  it('is due two quiet hours after an unanswered offer, between 8am and 8pm, once', () => {
    const file = fileWith();
    recordOffer(file, { at: TUESDAY, turnId: 'o2', nowOffered: true, slots: slots(TUESDAY) });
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
    recordOffer(file, { at: TUESDAY, turnId: 'o2', nowOffered: true, slots: slots(TUESDAY) });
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
    recordOffer(file, { at: TUESDAY, turnId: 'o2', nowOffered: true, slots: slots(TUESDAY) });
    // Wednesday 30 September, 10:11 BST: a day and a minute on, within 8am to 8pm.
    const late = new Date(TUESDAY.getTime() + CALL_OFFER_NUDGE_WITHIN_MS + 60_000);
    expect(nudgeNotDue(file, late)).toMatch(/more than a day old/);
    expect(nudgeNeverDue(file, late)).toMatch(/more than a day old/);
  });

  it('can still be due while the offer stands unanswered and unnudged, and never once it is answered or spent', () => {
    const at = new Date(TUESDAY.getTime() + 60_000);
    expect(nudgeNeverDue(fileWith(), at)).toMatch(/no offer stands/);
    const file = fileWith();
    recordOffer(file, { at: TUESDAY, turnId: 'o2', nowOffered: true, slots: slots(TUESDAY) });
    expect(nudgeNeverDue(file, at)).toBeNull();
    file.callOffer!.nudgeNotSent = 'call-first is off';
    expect(nudgeNeverDue(file, at)).toMatch(/already been spent/);
    const declined = fileWith();
    recordOffer(declined, { at: TUESDAY, turnId: 'o2', nowOffered: true, slots: slots(TUESDAY) });
    declined.callOffer!.state = 'declined';
    expect(nudgeNeverDue(declined, at)).toMatch(/no offer stands/);
  });
});

describe('the times an offer may put to the customer', () => {
  const deps = (over: Partial<CallOfferDeps['times']> = {}): CallOfferDeps => ({
    enabled: async () => null,
    times: {
      nowCanRing: async () => true,
      nextSlots: async (at) => ({ ok: true, slots: slots(at) }),
      ...over,
    },
  });

  it('reads now and the free slots from the times it is given, never working them out itself', async () => {
    expect(await offerTimes(TUESDAY, deps())).toEqual({
      nowOk: true,
      slots: slots(TUESDAY),
      slotsUnread: null,
    });
    expect(await offerTimes(TUESDAY, deps({ nowCanRing: async () => false }))).toMatchObject({
      nowOk: false,
      slots: slots(TUESDAY),
    });
  });

  it('says why when the slots could not be read, and offers none', async () => {
    const t = await offerTimes(
      TUESDAY,
      deps({ nextSlots: async () => ({ ok: false, reason: 'the diary could not be read' }) }),
    );
    expect(t).toEqual({ nowOk: true, slots: [], slotsUnread: 'the diary could not be read' });
  });

  it('records a booked slot by the slot the customer picked', () => {
    const file = fileWith();
    const offer = recordOffer(file, { at: TUESDAY, turnId: 'o2', nowOffered: false, slots: slots(TUESDAY) });
    const picked = slots(TUESDAY)[1]!;
    recordSlotBooked(offer, TUESDAY, picked, 't2');
    expect(offer).toMatchObject({ state: 'taken', takenAs: 'slot', slotStartsAt: picked.startsAt });
    expect(offer.history.at(-1)).toMatchObject({
      event: 'slot_booked',
      detail: 'Tuesday 29 September, 11:00am',
      turnId: 't2',
    });
  });
});

describe('casual hour replies', () => {
  it('reads about 10, 10am and 10 as the offered hour without ringing now', () => {
    const ten = slot('2026-09-29T09:00:00.000Z', 'Tuesday 29 September, 10:00am');
    const file = fileWith();
    recordOffer(file, { at: TUESDAY, turnId: 'outbound', nowOffered: true, slots: [ten] });
    for (const answer of ['about 10', '10am', '10'])
      expect(offerAnswerOf(read('at_time', answer), answer, file.callOffer!, TUESDAY)).toEqual({
        kind: 'slot',
        slot: ten,
      });
    for (const answer of ['ten', 'about ten', 'ten am'])
      expect(offerAnswerOf(read('at_time', answer), answer, file.callOffer!, TUESDAY)).toEqual({
        kind: 'another_time',
      });
  });
});

describe('unlisted callback hours', () => {
  it('never treats 3 as the third slot and matches it only to 3pm', () => {
    const hidden = [10, 11, 12].map((hour) =>
      slot(
        `2026-09-29T${String(hour - 1).padStart(2, '0')}:00:00.000Z`,
        `Tuesday 29 September, ${hour}:00am`,
      ),
    );
    for (const answer of ['3', '3pm']) {
      expect(offerAnswerOf(read('at_time', answer), answer, { slots: hidden, nowOffered: false })).toEqual({
        kind: 'another_time',
      });
      const afternoon = slot('2026-09-29T14:00:00.000Z', 'Tuesday 29 September, 3:00pm');
      expect(
        offerAnswerOf(read('at_time', answer), answer, { slots: [...hidden, afternoon], nowOffered: false }),
      ).toEqual({ kind: 'slot', slot: afternoon });
    }
  });
});

it('keeps the named morning and callback date together across the autumn clock change', () => {
  const morning = nextCallMorning(new Date('2026-10-24T23:30:00Z'));
  expect(morning).toEqual({ ahead: 1, weekday: 1, day: '2026-10-26' });
  const monday = slot('2026-10-26T08:00:00Z', 'Monday morning');
  expect(morningSlot([monday], morning.day)).toEqual(monday);
});

describe('a stated call time that names no slot they were shown (the founder, 23 Nov 2026)', () => {
  // Ben's diary on the hour, Tuesday 29 and Wednesday 30 September 2026, BST; Tuesday 2pm is taken.
  const diary = [
    slot('2026-09-29T10:00:00.000Z', 'Tuesday 29 September, 11:00am'),
    slot('2026-09-29T12:00:00.000Z', 'Tuesday 29 September, 1:00pm'),
    slot('2026-09-29T14:00:00.000Z', 'Tuesday 29 September, 3:00pm'),
    slot('2026-09-30T08:00:00.000Z', 'Wednesday 30 September, 9:00am'),
    slot('2026-09-30T13:00:00.000Z', 'Wednesday 30 September, 2:00pm'),
  ];
  const labels = (text: string) => slotsNear(text, diary, TUESDAY).slots.map((s) => s.label);

  it('finds the free slot at the very time, on the day they meant', () => {
    expect(slotsNear('at 3pm please', diary, TUESDAY).exact).toBe(diary[2]);
    expect(slotsNear('Wednesday at 2pm', diary, TUESDAY).exact).toBe(diary[4]);
    expect(slotsNear('tomorrow at 9am', diary, TUESDAY).exact).toBe(diary[3]);
  });

  it('offers the nearest free times when theirs is taken or outside call hours', () => {
    expect(slotsNear('2pm today', diary, TUESDAY).exact).toBeNull();
    expect(labels('2pm today')).toEqual(['Tuesday 29 September, 1:00pm', 'Tuesday 29 September, 3:00pm']);
    expect(labels('ring me at 7pm tonight')).toEqual([
      'Tuesday 29 September, 1:00pm',
      'Tuesday 29 September, 3:00pm',
    ]);
    expect(labels('2:30pm tomorrow')).toEqual([
      'Wednesday 30 September, 9:00am',
      'Wednesday 30 September, 2:00pm',
    ]);
  });

  it('never books on a guess: a bare number, a day it had to assume, or two times', () => {
    // "3" may answer anything, 9am today has gone, and "1 or 3" is a choice of theirs to make.
    expect(slotsNear('3', diary, TUESDAY).exact).toBeNull();
    expect(slotsNear('9am', diary, TUESDAY).exact).toBeNull();
    expect(labels('9am')[0]).toBe('Wednesday 30 September, 9:00am');
    expect(slotsNear('1pm or 3pm', diary, TUESDAY).exact).toBeNull();
    // A range or a week we cannot see is not a time: "before 3pm" is not 3pm.
    expect(slotsNear('before 3pm', diary, TUESDAY).exact).toBeNull();
    expect(slotsNear('Wednesday next week at 2pm', diary, TUESDAY).exact).toBeNull();
    expect(slotsNear('3ish', diary, TUESDAY).exact).toBeNull();
  });

  it('offers the first free times on the day named when the words hold no clock time', () => {
    expect(labels('sometime Wednesday')).toEqual([
      'Wednesday 30 September, 9:00am',
      'Wednesday 30 September, 2:00pm',
    ]);
    expect(labels('after the school run')).toEqual([
      'Tuesday 29 September, 11:00am',
      'Tuesday 29 September, 1:00pm',
    ]);
    expect(slotsNear('sometime Wednesday', diary, TUESDAY).timed).toBe(false);
    expect(slotsNear('at 3pm', [], TUESDAY)).toEqual({ exact: null, slots: [], timed: true });
  });

  it('says the times in one line, and records them as a menu the customer saw', () => {
    expect(nearLineText(diary.slice(1, 3))).toBe(
      "Sorry, we can't ring you then. We could ring you on Tuesday 29 September about 1pm or 3pm. Which suits?",
    );
    expect(nearLineText(diary.slice(3), false)).toBe(
      'We could ring you on Wednesday 30 September about 9am or 2pm. Which suits?',
    );
    const file = fileWith();
    const offer = recordOffer(file, { at: TUESDAY, turnId: null, nowOffered: true, slots: [] });
    recordSlotsShown(offer, TUESDAY, diary.slice(1, 3), 'the requested call time is not free', 'turn_1');
    expect(offer).toMatchObject({ state: 'offered', slotMenuShown: true, nowOffered: false });
    // A bare time now picks from what they were shown, whatever the day.
    expect(offerAnswerOf(read('at_time', '3pm'), '3pm', offer, TUESDAY)).toEqual({
      kind: 'slot',
      slot: diary[2],
    });
  });
});
