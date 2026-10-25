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
  CALL_NOW_LINE,
  CALL_OFFER_NUDGE_WITHIN_MS,
  nextCallMorning,
  morningSlot,
  bookedLineText,
  realPersonLineText,
  benOnAJobLineText,
  emergencyCallNeeded,
  emergencySafetyAdvice,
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
  readOfferAnswer,
  recordOffer,
  recordSlotBooked,
  recordTimesAgain,
  recordBenMissed,
  slotsInWords,
  type CallOfferDeps,
  type CallSlot,
  type OfferMoment,
  callRequestOf,
  requestedSlot,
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
    expect(CALL_NOW_LINE).toBe("OK, we'll give you a ring now.");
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
    ["I can't secure my home because the front door is broken", 'secure'],
    ['The socket is sparking with exposed wires', 'electrician'],
    ['We have no running water', 'phone'],
    ['The only toilet is blocked', 'phone'],
    ['The only toilet is not working', 'phone'],
    ['There is no sparking, but water is pouring from the sink', 'stopcock'],
    ['This is not an emergency, but the socket is sparking', 'electrician'],
    ['My home is flooding which I cannot stop', 'stopcock'],
    ['The flooding is not stopping', 'stopcock'],
    ["The flooding isn't stopping", 'stopcock'],
    ['The water leak is not going away', 'stopcock'],
    ['The burning smell is not going away', 'electrician'],
    ['The sparking is not stopping', 'electrician'],
    ['The exposed wires are not getting repaired', 'electrician'],
    ['I cannot lock my home which is not getting fixed', 'secure'],
    ['We have no water which is not getting restored', 'phone'],
    ['The only toilet is blocked which is not getting cleared', 'phone'],
    ['This emergency is not going away', 'phone'],
    ['A burst pipe is leaking which I cannot stop', 'stopcock'],
    ['Water is pouring out which I cannot stop', 'stopcock'],
    ['The socket is sparking which I cannot stop', 'electrician'],
    ['There are exposed wires which I cannot make safe', 'electrician'],
    ['There is a burning smell which I cannot locate', 'electrician'],
    ['I cannot lock my front door because I do not have a working key', 'secure'],
    ['We have no running water which I cannot restore', 'phone'],
    ['The only toilet is blocked which I cannot clear', 'phone'],
    ['The only toilet is not working which I cannot fix', 'phone'],
    ['This is an emergency which I cannot handle', 'phone'],
    ['I cannot stop it: my home is flooding', 'stopcock'],
    ['There is no flooding but the socket is sparking which I cannot stop', 'electrician'],
    ["Sorry it's so late, water's coming through the kitchen ceiling from the bathroom", 'stopcock'],
    ["Someone's tried to break in, the back door lock's smashed and it won't lock. NG6 8AA", 'secure'],
    ["The back door won't lock since the frame split", 'secure'],
    ['We have been burgled', 'secure'],
    ['Our house was broken into', 'secure'],
    ["Our only toilet won't flush, the handle just spins. NG2 6AB, 3 kids in the house!", 'phone'],
    ["I'm locked out, the front door latch has jammed and I'm stood outside with the kids.", 'phone'],
  ])('bridges an emergency early with safety advice: %s', (body, advice) => {
    expect(emergencyCallNeeded(body)).toBe(true);
    expect(emergencySafetyAdvice(body)).toContain(advice);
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

describe('what an answer says', () => {
  const offer = { slots: slots(TUESDAY), nowOffered: true };

  it.each([
    ['Yes please, In five minutes would be ideal.', false],
    ['Yes please, At 3pm if possible.', false],
    ['Yes please, In five minutes if possible.', false],
    ['Yes please, In an hour with whatever qualifier I add.', false],
    ['Yes please, Tomorrow once I am free.', false],
    ['Yes please, Tomorrow would be better because I was at work today.', false],
    ['Yes please, Later please, I was busy.', false],
    ['Yes please, Tonight would be ideal because it started this morning.', false],
    ['Yes please, This evening please, it began earlier.', false],
    ['Yes please, After work please because I was busy.', false],
    ['Yes please, When I get home, since I was away.', false],
    ['Yes please, In five minutes please because it started earlier.', false],
    ['Yes please, At 3pm please because it began earlier.', false],
    ['Yes please, Friday please because I was busy.', false],
    ['Yes please, Another time, because I was busy.', false],
    ['Yes please, Not now because I was busy.', false],

    ['Yes please. The leak started this afternoon.', true],
    ['Yes please. It began an hour ago.', true],
    ['Yes please. It was dripping this afternoon.', true],
    ['Yes please. Since this morning.', true],
    ['Yes please', true],
    ["Yes please, In five minutes since I'm at work.", false],
  ])('reads routine consent conservatively: %s', (text, ring) => {
    const answer = readOfferAnswer(text, offer, { now: TUESDAY });
    expect(answer).not.toBeNull();
    expect(answer?.kind === 'yes' || answer?.kind === 'now').toBe(ring);
  });

  it.each([
    "Yes please, In five minutes since I'm at work.",
    'Yes please, Tomorrow would be better because I was at work today.',
  ])('defers consent carrying timing: %s', (text) => {
    expect(readOfferAnswer(text, offer)).toMatchObject({ kind: 'later' });
  });

  it.each(['No thanks', "Yes please. Don't call me, I'd rather text."])(
    'honours an emergency decline: %s',
    (text) => {
      expect(readOfferAnswer(text, offer)).toMatchObject({ kind: 'declined' });
    },
  );

  it('hands unseen ordinal choices to Ben, but can book a customer-nominated free time', () => {
    const softOffer = { ...offer, slotMenuShown: false };
    for (const body of ['second', 'the first one', 'third please'])
      expect(readOfferAnswer(body, softOffer), body).toEqual({ kind: 'another_time' });
    expect(readOfferAnswer('1', softOffer, { now: TUESDAY })).toEqual({ kind: 'another_time' });
    expect(readOfferAnswer('11am please', softOffer, { now: TUESDAY })).toEqual({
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
      for (const body of ['8am please', 'call me at 8am', 'today at 8am', 'tomorrow at 8am'])
        expect(readOfferAnswer(body, offer, { now: FRIDAY }), body).toEqual({ kind: 'another_time' });
      expect(readOfferAnswer('Monday at 8am please', offer, { now: FRIDAY })).toEqual({
        kind: 'slot',
        slot: slots(FRIDAY)[2],
      });
      expect(readOfferAnswer('5pm please', offer, { now: FRIDAY })).toEqual({
        kind: 'slot',
        slot: slots(FRIDAY)[0],
      });
    },
  );
  it('reads photos or a no as a decline', () => {
    for (const said of [
      'Photos are easier',
      "I'll send some pictures",
      'no thanks',
      'Rather just send photos',
      'no need to call',
      "don't ring me, I'm at work",
    ]) {
      expect(readOfferAnswer(said, offer)?.kind, said).toBe('declined');
    }
    expect(readOfferAnswer('here you go', offer, { media: true })?.kind).toBe('declined');
  });

  it('reads attached media across the whole message conservatively', () => {
    const opts = { media: true };
    expect(readOfferAnswer('Yes please ring me. Here is the leak.', offer, opts)).toMatchObject({
      kind: 'yes',
    });
    expect(readOfferAnswer('Here is the leak. Yes please.', offer, opts)).toMatchObject({ kind: 'yes' });
    expect(readOfferAnswer('Ring me. Here is the leak.', offer, opts)).toMatchObject({ kind: 'yes' });
    expect(readOfferAnswer('Here you go', offer, opts)).toEqual({
      kind: 'declined',
      why: 'they sent photos instead',
    });
    expect(readOfferAnswer('Yes please ring me. No thanks.', offer, opts)).toMatchObject({
      kind: 'declined',
    });
  });

  it('accepts clear call consent alongside job news', () => {
    const text = "Yes please ring me. Found the stopcock, it's off";
    expect(callRequestOf(text)).toBe('now');
    expect(readOfferAnswer(text, offer)).toMatchObject({ kind: 'yes' });
  });

  it('books named times and leaves menu positions for a person', () => {
    expect(readOfferAnswer('11am works', offer)).toMatchObject({
      kind: 'slot',
      slot: { label: 'Tuesday 29 September, 11:00am' },
    });
    expect(readOfferAnswer('10.30 please', offer)).toMatchObject({
      kind: 'slot',
      slot: { label: 'Tuesday 29 September, 10:30am' },
    });
    expect(readOfferAnswer('the last one', offer)).toEqual({ kind: 'another_time' });
    expect(readOfferAnswer('2', offer)).toEqual({ kind: 'another_time' });
    expect(pickedSlot('at 4', offer.slots)).toBeNull();
    expect(pickedSlot('2', offer.slots)).toBeNull();
    const afternoon = {
      ...offer.slots[0]!,
      startsAt: '2026-09-29T13:00:00Z',
      endsAt: '2026-09-29T13:30:00Z',
    };
    expect(readOfferAnswer('2', { ...offer, slots: [...offer.slots, afternoon] })).toEqual({
      kind: 'slot',
      slot: afternoon,
    });
    expect(pickedSlot('the second one', offer.slots)).toBeNull();
    expect(readOfferAnswer('11am please', offer)).toMatchObject({
      kind: 'slot',
      slot: { label: 'Tuesday 29 September, 11:00am' },
    });
    expect(readOfferAnswer('11am works for me', offer)).toMatchObject({
      kind: 'slot',
      slot: { label: 'Tuesday 29 September, 11:00am' },
    });
    expect(readOfferAnswer('Tuesday at 11 works', offer)).toMatchObject({
      kind: 'slot',
      slot: { label: 'Tuesday 29 September, 11:00am' },
    });
    expect(readOfferAnswer('the first one', offer)).toEqual({ kind: 'another_time' });
    expect(readOfferAnswer('call me at 11am', offer)).toMatchObject({
      kind: 'slot',
      slot: { label: 'Tuesday 29 September, 11:00am' },
    });
    expect(readOfferAnswer('ring me at 11:30 please', offer)).toMatchObject({
      kind: 'slot',
      slot: { label: 'Tuesday 29 September, 11:30am' },
    });
    for (const said of ['11am would be great', 'Can you do 11am?', 'Speak at 11am?']) {
      expect(readOfferAnswer(said, offer), said).toMatchObject({
        kind: 'slot',
        slot: { label: 'Tuesday 29 September, 11:00am' },
      });
    }
    expect(readOfferAnswer("I'll take the first one", offer)).toEqual({ kind: 'another_time' });
  });

  it('picks a slot only on the day the customer names', () => {
    for (const said of ['Wednesday at 11am', 'tomorrow at 11am'])
      expect(readOfferAnswer(said, offer, { now: TUESDAY })?.kind, said).not.toBe('slot');
    expect(readOfferAnswer('today at 11am', offer, { now: TUESDAY })).toMatchObject({
      kind: 'slot',
      slot: { label: 'Tuesday 29 September, 11:00am' },
    });
    const friday = FRIDAY;
    const acrossTheWeekend = { slots: slots(friday), nowOffered: false };
    expect(readOfferAnswer('Monday at 5pm', acrossTheWeekend, { now: friday })?.kind).not.toBe('slot');
    expect(readOfferAnswer('Monday at 8am', acrossTheWeekend, { now: friday })).toMatchObject({
      kind: 'slot',
      slot: { label: 'Monday 5 October, 8:00am' },
    });
    // A short pick of a day or time none of the slots fall on is answered with the slots again, never silence.
    for (const said of [
      'Thursday at 10:30am works',
      'Thursday at 1pm',
      'Wednesday at 11am',
      'tomorrow at 11am',
      '4pm please',
    ]) {
      expect(readOfferAnswer(said, offer, { now: TUESDAY })?.kind, said).toBe('another_time');
    }
    expect(readOfferAnswer('Monday at 5pm', acrossTheWeekend, { now: friday })?.kind).toBe('another_time');
  });

  it('books no slot and declines nothing from words about the job', () => {
    for (const said of [
      "Yes give me a ring, it's the first floor flat",
      'Call me please, it started last week',
      'Ring me, the leak started at 11am yesterday',
      'Call me, the second radiator is cold too',
    ]) {
      expect(readOfferAnswer(said, offer)?.kind, said).not.toBe('slot');
    }
    for (const said of [
      "It's the first floor flat",
      'It started last week',
      'The leak started at 11am yesterday',
      'The leak started this afternoon',
      'This afternoon the leak started',
      'The leak started five minutes ago',
      'The door broke after work',
      'The second radiator is cold too',
      'Is there no call out charge?',
      'no callout fee I hope',
      'Is there no call-out charge?',
    ]) {
      expect(['yes', 'now', 'slot'], said).not.toContain(readOfferAnswer(said, offer)?.kind);
    }
  });

  it('reads now, a yes, and not now', () => {
    expect(readOfferAnswer('yes please, now is good', offer)?.kind).toBe('now');
    expect(readOfferAnswer('Yes please', offer)?.kind).toBe('yes');
    expect(readOfferAnswer('can you ring me', offer, { callRead: true })?.kind).toBe('yes');
    expect(readOfferAnswer("yes but not now, I'm out", offer)?.kind).toBe('later');
    expect(readOfferAnswer('It is the kitchen one', offer)).toBeNull();
    expect(readOfferAnswer("I'm free now", offer)?.kind).toBe('later');
    for (const said of ['now', 'Now please', 'now is good', 'Ok, now'])
      expect(readOfferAnswer(said, offer)?.kind, said).toBe('now');
  });

  it('reads neither now nor a yes from words about the job, so nobody is rung on them', () => {
    for (const said of [
      "It's leaking right now, water everywhere",
      "I'm home now",
      "Ok, it's 12 High Street NG5",
      "Fine, it's under the sink",
      "It's been dripping for a long time and now it's pouring",
      'Fine, the phone socket in the hall is dead',
      "Ok, it's been like that for a long time",
    ]) {
      expect(readOfferAnswer(said, offer), said).toBeNull();
    }
    expect(readOfferAnswer('Sent the photos now', offer, { media: true })).toMatchObject({
      kind: 'declined',
    });
    expect(readOfferAnswer('sent these from my phone now', offer, { media: true })).toMatchObject({
      kind: 'declined',
    });
    expect(readOfferAnswer("I'll take a picture on my phone now", offer)).toMatchObject({ kind: 'declined' });
    for (const said of ["There's a ring of mould on the ceiling", 'the slot on the letterbox is stuck'])
      expect(readOfferAnswer(said, offer), said).toBeNull();
    for (const said of [
      'Sorry, not a good time',
      "No, it's not a good time for me",
      'Can you call me after 6?',
      'Ring me after lunch',
      "call me when I'm home",
      "don't ring now, I'm driving",
    ]) {
      expect(['later', 'another_time', 'declined'], said).toContain(readOfferAnswer(said, offer)?.kind);
    }
    for (const deferral of [
      'in an hour',
      'in five minutes',
      'in five minutes if possible',
      'in five minutes if you can',
      'in five minutes if that works for you',
      'in five minutes or so',
      'in five minutes from now',
      'could we do later',
      'in twenty-five minutes',
      'in forty minutes',
      'later',
      'when I get home',
      'after work',
      'tonight',
      'this afternoon',
      'In an hour, when I get home.',
    ]) {
      for (const text of [deferral, `Yes please, ${deferral}`])
        expect(['later', 'another_time'], text).toContain(readOfferAnswer(text, offer)?.kind);
    }
    expect(readOfferAnswer('ok go on', offer)?.kind).toBe('yes');
    expect(readOfferAnswer('give me a ring', offer)?.kind).toBe('yes');
    expect(readOfferAnswer('yes please', offer, { media: true })).toMatchObject({ kind: 'yes' });
    expect(readOfferAnswer('here are the photos, but ring me now', offer, { media: true })?.kind).toBe('now');
  });

  it('rings only on an unambiguous yes to a call now: a time, a day or a deferral with the call is answered with the slots, thanks alone or words about the job leave the offer standing', () => {
    for (const said of [
      'yes please',
      'now please',
      'now is good',
      'ok go on',
      'go ahead',
      'Yes please, now is good',
      'call me now',
      'Can you call me now?',
    ]) {
      expect(['now', 'yes'], said).toContain(readOfferAnswer(said, offer)?.kind);
    }
    for (const said of [
      'Ring me in an hour',
      'Can you call me in 10 minutes?',
      'call me around 3',
      'call me before 5',
      'Call me next week',
      'ring me weds',
      'Ring me at lunchtime',
      'call me this eve',
      "Ring me when my husband's home",
    ]) {
      expect(['later', 'another_time'], said).toContain(readOfferAnswer(said, offer)?.kind);
    }
    for (const said of [
      'No worries',
      'No worries, thanks',
      'No problem, thanks',
      'ok no worries',
      'ok thanks',
      'Great, thanks',
      'lovely thank you',
      'fine',
      'ok',
      "The doorbell won't ring",
      "The phone line isn't working",
      "Ok, it's not leaking any more",
      'Can you fix the phone socket tomorrow?',
      "Great, I'm off tomorrow so any time",
    ]) {
      expect(readOfferAnswer(said, offer), said).toBeNull();
    }
    for (const said of ['not now', 'yes but later', 'not a good time', 'maybe later'])
      expect(readOfferAnswer(said, offer)?.kind, said).toBe('later');
  });

  it('reads a no as a decline only standing alone or with thanks, never "no problem" or "no worries"', () => {
    for (const said of ['no', 'No.', 'nah', 'nope', 'No thank you', 'no, thanks!', 'not really']) {
      expect(readOfferAnswer(said, offer)?.kind, said).toBe('declined');
    }
    expect(readOfferAnswer('No problem, ring me now', offer)?.kind).toBe('now');
    expect(readOfferAnswer('No worries, 11am is fine', offer)).toMatchObject({
      kind: 'slot',
      slot: { label: 'Tuesday 29 September, 11:00am' },
    });
    expect(readOfferAnswer('No worries, 4pm is fine', offer, { callRead: true })?.kind).toBe('another_time');
    expect(readOfferAnswer('No rush, whenever suits', offer)?.kind).not.toBe('declined');
  });

  it('reads a time or a day not among the slots shown as another time, never a yes to ring now', () => {
    expect(readOfferAnswer('can you call me at 4?', offer)?.kind).toBe('another_time');
    expect(readOfferAnswer('ring me tomorrow', offer)?.kind).toBe('another_time');
    expect(readOfferAnswer('yes, friday please', offer)?.kind).toBe('later');
    expect(readOfferAnswer('the house is at 5 Elm Road', offer)).toBeNull();
    expect(readOfferAnswer('Yes, go ahead', offer)?.kind).toBe('yes');
    expect(readOfferAnswer('No worries, go ahead', offer)?.kind).toBe('yes');
    expect(readOfferAnswer('call me asap', offer)?.kind).toBe('yes');
  });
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

describe('saying when they are free is an answer to the offer (ranked fix 7)', () => {
  const offer = {
    nowOffered: false,
    slots: [
      {
        startsAt: '2026-10-07T09:30:00.000Z',
        endsAt: '2026-10-07T10:00:00.000Z',
        label: 'Wednesday 7 October, 10:30am',
      },
    ],
  };
  it('reads "I\'m free this evening" as a time for the call that is not among the slots, never as silence', () => {
    for (const words of [
      "I'm free this evening",
      'Tomorrow morning works for me',
      'after 5pm is good for me',
      "I'm around this afternoon",
    ]) {
      expect(readOfferAnswer(words, offer), words).toEqual({ kind: 'another_time' });
    }
  });
  it('leaves the offer standing on words about the job that happen to name a day', () => {
    expect(
      readOfferAnswer(
        'The tap has been dripping since Monday and the cupboard underneath is now soaked through',
        offer,
      ),
    ).toBeNull();
    expect(readOfferAnswer('It is the kitchen one', offer)).toBeNull();
  });
});

describe('casual hour replies', () => {
  it('reads exact hours as offered slots and defers approximate hours', () => {
    const ten = slot('2026-09-29T09:00:00.000Z', 'Tuesday 29 September, 10:00am');
    const file = fileWith();
    recordOffer(file, { at: TUESDAY, turnId: 'outbound', nowOffered: true, slots: [ten] });
    for (const answer of ['10am', '10'])
      expect(readOfferAnswer(answer, file.callOffer!, { now: TUESDAY })).toEqual({ kind: 'slot', slot: ten });
    for (const answer of ['about 10', 'about ten'])
      expect(readOfferAnswer(answer, file.callOffer!)).toEqual({ kind: 'another_time' });
    for (const answer of ['ten', 'ten am']) expect(readOfferAnswer(answer, file.callOffer!)).toBeNull();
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
      expect(readOfferAnswer(answer, { slots: hidden, nowOffered: false })).toEqual({ kind: 'another_time' });
      const afternoon = slot('2026-09-29T14:00:00.000Z', 'Tuesday 29 September, 3:00pm');
      expect(readOfferAnswer(answer, { slots: [...hidden, afternoon], nowOffered: false })).toEqual({
        kind: 'slot',
        slot: afternoon,
      });
    }
  });
});

it('keeps the named morning and callback date together across the autumn clock change', () => {
  const morning = nextCallMorning(new Date('2026-10-24T23:30:00Z'));
  expect(morning).toEqual({ ahead: 1, weekday: 1, day: '2026-10-26' });
  const monday = slot('2026-10-26T08:00:00Z', 'Monday morning');
  expect(morningSlot([monday], morning.day)).toEqual(monday);
});

// The captain, 25 Oct 2026 (ruling 269): a customer who asks for a call is always rung.
describe('a call request with no offer standing', () => {
  it('reads a request to ring now, a request for a named time, and no request', () => {
    expect(callRequestOf('Can you give me a ring instead? Easier to explain')).toBe('now');
    expect(callRequestOf('Could you ring me at 3 instead?')).toBe('timed');
    expect(callRequestOf('Call me tomorrow morning please')).toBe('timed');
    expect(callRequestOf("Please don't call me, text is fine")).toBeNull();
    expect(callRequestOf('My tap drips')).toBeNull();
  });

  it('finds the one free slot at the time named, today unless another day is named', () => {
    const now = new Date('2026-10-23T09:15:00Z');
    const today = slot('2026-10-23T14:00:00Z', 'Friday 23 October, 3pm');
    const monday = slot('2026-10-26T15:00:00Z', 'Monday 26 October, 3pm');
    expect(requestedSlot('Could you ring me at 3?', [today, monday], now)).toEqual(today);
    expect(requestedSlot('Ring me at 3 on Monday', [today, monday], now)).toEqual(monday);
    expect(requestedSlot('Ring me at 5', [today, monday], now)).toBeNull();
    expect(requestedSlot('Ring me later', [today, monday], now)).toBeNull();
  });
});

it.each([
  'after 3',
  'after 3pm',
  'before 3pm',
  'between 3pm and 4pm',
  'around 3pm',
  'about 3pm',
  'not at 3pm',
])('defers a qualified call time (%s) without selecting an exact slot', (timing) => {
  const now = new Date('2026-10-23T09:15:00Z');
  const today = slot('2026-10-23T14:00:00Z', 'Friday 23 October, 3pm');
  const text = `Could you call me ${timing}?`;
  expect(callRequestOf(text)).toBe('timed');
  expect(requestedSlot(text, [today], now)).toBeNull();
  expect(pickedSlot(text, [today], now)).toBeNull();
  expect(readOfferAnswer(text, { slots: [today], nowOffered: true }, { now })?.kind).toMatch(
    /^(later|another_time)$/,
  );
  expect(readOfferAnswer(`Yes please, ${text}`, { slots: [today], nowOffered: true }, { now })).toEqual({
    kind: 'later',
  });
});

it.each([
  'at noon',
  'at lunchtime',
  'at lunch',
  'at midday',
  'at midnight',
  'at three',
  'at half past three',
  'quarter to four',
  'later',
  'tonight',
])('keeps an unplaceable requested time out of the immediate and exact-slot paths: %s', (timing) => {
  const now = new Date('2026-10-23T09:15:00Z');
  const today = slot('2026-10-23T14:00:00Z', 'Friday 23 October, 3pm');
  const text = `Could you call me ${timing}?`;
  expect(callRequestOf(text)).toBe('timed');
  expect(requestedSlot(text, [today], now)).toBeNull();
  expect(pickedSlot(text, [today], now)).toBeNull();
  for (const reply of [text, `Yes please, ${text}`]) {
    expect(readOfferAnswer(reply, { slots: [today], nowOffered: true }, { now })?.kind).toMatch(
      /^(later|another_time)$/,
    );
  }
});

it('preserves the supported half-hour clock format', () => {
  const now = new Date('2026-10-23T08:15:00Z');
  const morning = slot('2026-10-23T09:30:00Z', 'Friday 23 October, 10:30am');
  const text = 'Could you call me at half 10?';
  expect(callRequestOf(text)).toBe('timed');
  expect(requestedSlot(text, [morning], now)).toEqual(morning);
  expect(pickedSlot(text, [morning], now)).toEqual(morning);
  expect(readOfferAnswer(text, { slots: [morning], nowOffered: true }, { now })).toEqual({
    kind: 'slot',
    slot: morning,
  });
});

it.each([
  "once I'm home",
  'at lunchtime',
  'after 3',
  'after 3pm',
  "when I'm free",
  'when I get back',
  'once I finish',
  'if I am available',
  'as soon as I arrive',
  'provided I have finished',
  'upon my return',
  'at 3pm once I am home',
  'at 3pm if I finish',
  'at 3pm now',
  'at 3pm asap',
  'after breakfast',
  'on Wednesday at 3 if possible',
])('defers the complete qualification across requests, slots and consent: %s', (qualification) => {
  const now = new Date('2026-10-23T09:15:00Z');
  const candidate = slot('2026-10-23T14:00:00Z', 'Friday 23 October, 3pm');
  const offer = { slots: [candidate], nowOffered: true };
  const request = `Could you call me ${qualification}?`;
  expect(callRequestOf(request)).toBe('timed');
  expect(requestedSlot(request, [candidate], now)).toBeNull();
  expect(pickedSlot(request, [candidate], now)).toBeNull();
  expect(readOfferAnswer(request, offer, { now })?.kind).toMatch(/^(later|another_time)$/);
  expect(readOfferAnswer(`Yes please, ${request}`, offer, { now })?.kind).toMatch(/^(later|another_time)$/);
});

it.each([
  ["Yes please ring me. Found the stopcock, it's off", true],
  ["Yes please ring me, I've turned it off at the stopcock", true],
  ["Yes call me, I'm free now", true],
  ["Yes I'm home now", true],
  ["Yes ring me, it's flat 2", true],
  ['Can you ring me, the tap at the back is leaking', true],
  ['Please can you also quote for a shelf', false],
  ['Now the tap is dripping too', false],
  ['Works on the bathroom are finished', false],
  ['Please find the photos attached', false],
  ['Yes call me after 3', false],
  ["Yes call me once I'm home", false],
  ['Yes call me later', false],
  ['Yes call me tomorrow', false],
  ['That works. The leak started this afternoon.', true],
])('reads consent independently of job news: %s', (text, ring) => {
  const offer = { slots: [], nowOffered: true };
  const answer = readOfferAnswer(text, offer);
  expect(answer?.kind === 'yes' || answer?.kind === 'now').toBe(ring);
  const withMedia = readOfferAnswer(text, offer, { media: true });
  expect(withMedia?.kind === 'yes' || withMedia?.kind === 'now').toBe(ring);
  if (callRequestOf(text) !== null) expect(callRequestOf(text)).toBe(ring ? 'now' : 'timed');
  if (text === 'Please find the photos attached') expect(withMedia?.kind).toBe('declined');
});

it.each([
  ["Yes please ring me. Found the stopcock, it's off", true],
  ["Yes please, it's not a good time", false],
  ['Yes ring me, I switched it off before messaging', true],
  ['This is a mixer tap', false],
  ['Give me a buzz. Found the stopcock', true],
])('uses supported consent without treating job information as timing: %s', (text, ring) => {
  const offer = { slots: [], nowOffered: true };
  for (const media of [false, true]) {
    const answer = readOfferAnswer(text, offer, { media });
    expect(answer?.kind === 'yes' || answer?.kind === 'now').toBe(ring);
    if (text === 'This is a mixer tap' && !media) expect(answer).toBeNull();
  }
  if (text.startsWith('Give me') || text.startsWith('Yes ring') || text.startsWith('Yes please ring'))
    expect(callRequestOf(text)).toBe('now');
});
