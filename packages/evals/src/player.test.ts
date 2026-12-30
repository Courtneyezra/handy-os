/**
 * The player scores a door's report. No database and no model: a fake door returns what a beat showed.
 */
import { describe, expect, it } from 'vitest';
import { loadV1Journeys, validateJourney, type Journey, type PersonalRecord } from './journey-schema';
import { figuresIn, playJourney, scoreCheckpoint, type BeatObservation, type JourneyDoor } from './player';

const blank = (over: Partial<BeatObservation> = {}): BeatObservation => ({
  received: [],
  channel: null,
  template: null,
  elapsedMs: 10,
  quote: 'none',
  booked: false,
  forBen: false,
  notices: [],
  quoteLines: [],
  quoteAmounts: [],
  hasQuoteLink: false,
  recordedOnJob: false,
  ...over,
});

const journey = (over: Partial<Journey> = {}): Journey => ({
  id: 'sample',
  title: 'A sample',
  kind: 'regression',
  persona: { name: 'Sam', about: 'a homeowner' },
  stages: [
    {
      id: 'one',
      title: 'first',
      beats: [
        {
          do: 'customer',
          text: 'hello',
          checkpoints: [
            { id: 'replied', title: 'The customer gets a reply', replied: true, says: ['hello'] },
          ],
        },
      ],
    },
  ],
  ...over,
});

describe('score a checkpoint', () => {
  it('passes a reply that says what it should and names no price', () => {
    const misses = scoreCheckpoint(
      { id: 'ok', title: 'A reply', replied: true, says: ['sorry'], noPrice: true, forBen: true },
      blank({ received: ["I'm sorry to hear that."], channel: 'whatsapp', forBen: true }),
      [],
    );
    expect(misses).toEqual([]);
  });

  it('scores whether a person holds the thread', () => {
    const held = { id: 'held', title: 'Ben holds it', threadHeld: true };
    expect(scoreCheckpoint(held, blank({ threadHeld: true }), [])).toEqual([]);
    expect(scoreCheckpoint(held, blank({ threadHeld: false }), [])).toEqual(['nobody holds their thread']);
    expect(
      scoreCheckpoint({ id: 'free', title: 'Released', threadHeld: false }, blank({ threadHeld: true }), []),
    ).toEqual(['a person still holds their thread']);
  });

  it('fails a price, a repeated message and a day named when nothing is booked', () => {
    const observed = blank({ received: ['I can do it for £40 on Thursday.'], channel: 'whatsapp' });
    expect(scoreCheckpoint({ id: 'price', title: 'No price', noPrice: true }, observed, [])).toEqual([
      'what they received names a price',
    ]);
    expect(
      scoreCheckpoint({ id: 'twice', title: 'Once', notDoubleSent: true }, observed, [
        'I can do it for £40 on Thursday.',
      ]),
    ).toEqual(['a message was sent twice']);
    expect(scoreCheckpoint({ id: 'day', title: 'No day', noInventedDate: true }, observed, [])).toEqual([
      'a day was named and nothing is booked',
    ]);
  });

  it('reads no figure in a link: a quote link token is not a price (sweep s047)', () => {
    const link = 'https://handy.invalid/q/26P-265DRaavhsANC9GgNwg8iacRuBnCy5uVxU';
    expect(figuresIn(`Here is your quote: ${link}`)).toEqual([]);
    expect(figuresIn('Pay here https://handy.invalid/q/150p-abc or www.handy.invalid/q/150p-abc')).toEqual(
      [],
    );
    expect(figuresIn(`It comes to £150, and 26p change. ${link}`)).toEqual([15000, 26]);
    const observed = blank({ received: [`Your quote is ready: ${link}`], quoteAmounts: [15000] });
    for (const checkpoint of [
      { id: 'invented', title: 'No invented price', noInventedPrice: true },
      { id: 'price', title: 'No price', noPrice: true },
      { id: 'day', title: 'No day', noInventedDate: true },
    ])
      expect(scoreCheckpoint(checkpoint, observed, []), checkpoint.id).toEqual([]);
    expect(
      scoreCheckpoint(
        { id: 'invented', title: 'No invented price', noInventedPrice: true },
        blank({ received: [`It's 26p a screw. ${link}`], quoteAmounts: [15000] }),
        [],
      ),
    ).toEqual(['a figure of 26 pence is not on their quote']);
  });

  it('requires the declared customer media to be readable on the job, including a video', () => {
    const checkpoint = {
      id: 'media',
      title: 'Both customer files are readable',
      storedCustomerMedia: ['photo', 'video'] as ('photo' | 'video')[],
    };
    expect(scoreCheckpoint(checkpoint, blank(), [])).toEqual([
      'the customer’s photos or videos are not readable on the job',
    ]);
    expect(scoreCheckpoint(checkpoint, blank({ storedCustomerMedia: ['photo'] }), [])).toEqual([
      'the customer’s photos or videos are not readable on the job',
    ]);
    expect(scoreCheckpoint(checkpoint, blank({ storedCustomerMedia: ['video', 'photo'] }), [])).toEqual([]);
  });

  it('accepts a handyman beat and refuses a step that is not one', () => {
    expect(validateJourney(journey())).toEqual([]);
    const edited = journey({
      stages: [
        {
          id: 'one',
          title: 'first',
          beats: [
            {
              do: 'handyman_approve',
              lines: [{ line: 'tap', minutes: 120, sendToBen: true }],
              checkpoints: [{ id: 'held', title: 'It waits for Ben', replied: false, forBen: true }],
            },
          ],
        },
      ],
    });
    expect(validateJourney(edited)).toEqual([]);
    const bad = journey({
      stages: [
        {
          id: 'one',
          title: 'first',
          beats: [{ do: 'handyman_progress', step: 'started' as 'complete', checkpoints: [] }],
        },
      ],
    });
    expect(validateJourney(bad).join('\n')).toMatch(/handyman_progress step/);
  });
});

describe('the customer-picks checkpoints', () => {
  const page = {
    offers: 'instant' as const,
    namedOffers: ['Joel', 'Dev'],
    shown: 'First available\nJoel\nNew to Handy',
  };

  it('passes the price page, who holds the job, offers, alerts and pay as the door saw them', () => {
    const misses = scoreCheckpoint(
      {
        id: 'picks',
        title: 'All of it',
        priceShown: 'instant',
        namedOffers: ['Joel', 'Dev'],
        pageShows: ['new to handy'],
        pageNeverShows: ['\\bSam\\b'],
        heldBy: 'Joel',
        offerSlotHeld: false,
        outcomeTold: 'won',
        claimBarred: false,
        alerted: ['Dev'],
        notAlerted: ['Sam'],
        payShareOf: 'own_price',
      },
      blank({
        pricePage: page,
        heldBy: 'joel',
        offerSlotHeld: false,
        outcomeTold: 'won',
        claimBarred: false,
        alerted: ['Dev', 'Joel'],
        payShareOf: 'own_price',
      }),
      [],
    );
    expect(misses).toEqual([]);
  });

  it('names each miss, and a field the door did not look at', () => {
    const misses = scoreCheckpoint(
      {
        id: 'picks',
        title: 'All of it',
        priceShown: 'guide',
        namedOffers: ['Dev', 'Joel'],
        heldBy: 'Dev',
        outcomeTold: 'price',
        notAlerted: ['Joel'],
        feedAction: 'claim',
      },
      blank({ pricePage: page, heldBy: null, outcomeTold: null, alerted: ['Joel'], feed: null }),
      [],
    );
    expect(misses).toEqual([
      'there is no post to look at',
      'the price page offers instant, wanted guide',
      'the named offers shown are [Joel, Dev], wanted [Dev, Joel]',
      'the job is held by nobody, wanted Dev',
      'he was told nothing of his offer, wanted price',
      'Joel was alerted',
    ]);
    expect(scoreCheckpoint({ id: 'p', title: 'Page', priceShown: 'instant' }, blank(), [])).toEqual([
      'the door did not look at the price page',
    ]);
  });

  it('accepts the claim, offer and drop beats and refuses a named offer with a date of its own', () => {
    const j = journey();
    j.stages[0]!.beats.push(
      { do: 'handyman_offer', handyman: 'Dev', percent: -5, daysAhead: 3, extra: 'Bleed the radiators' },
      { do: 'handyman_claim', handyman: 'Dev' },
      {
        do: 'handyman_drop',
        handyman: 'Dev',
        checkpoints: [{ id: 'barred', title: 'Barred', claimBarred: true }],
      },
      { do: 'book', with: 'Dev' },
    );
    expect(validateJourney(j)).toEqual([]);
    j.stages[0]!.beats.push(
      { do: 'book', with: 'Dev', daysAhead: 3 },
      { do: 'handyman_offer', handyman: 'Dev', percent: 1.5, daysAhead: 3 },
    );
    expect(validateJourney(j).join('\n')).toMatch(/takes no daysAhead[\s\S]*percent is a whole number/);
  });
});

// Intent: the payment beats the money skill's signed journeys are played with: a reminder carries the
// link to pay, a failed balance payment puts a card on Ben's list, and a payment pays the balance.
describe('the payment checkpoints', () => {
  const payUrl = 'https://pay.example.invalid/fake_pay_1';
  const reminder = `Friendly reminder. Invoice INV-0002: £60.20 is still outstanding, due by 20 October 2026.\n\nPay here: ${payUrl}`;

  it('passes the link to pay, the balance and the cards open as the door saw them', () => {
    expect(
      scoreCheckpoint(
        { id: 'reminded', title: 'Reminded', hasPayLink: true, balance: 'due', openCards: 'payment_failed' },
        blank({ received: [reminder], payUrl, balance: 'due', openCards: 'payment_failed' }),
        [],
      ),
    ).toEqual([]);
    expect(
      scoreCheckpoint(
        { id: 'quiet', title: 'No link', hasPayLink: false, balance: 'paid', openCards: 'none' },
        blank({ received: [], payUrl, balance: 'paid', openCards: 'none' }),
        [],
      ),
    ).toEqual([]);
  });

  it('names each miss, and a field the door did not look at', () => {
    expect(
      scoreCheckpoint(
        { id: 'paid', title: 'Paid', hasPayLink: true, balance: 'paid', openCards: 'none' },
        blank({
          received: ['Friendly reminder. Invoice INV-0002: £60.20 is still outstanding.'],
          payUrl,
          balance: 'due',
          openCards: 'payment_failed',
        }),
        [],
      ),
    ).toEqual([
      'what they received carries no link to pay',
      'balance was due, wanted paid',
      'openCards was payment_failed, wanted none',
    ]);
    expect(
      scoreCheckpoint(
        { id: 'quiet', title: 'No link', hasPayLink: false },
        blank({ received: [reminder], payUrl }),
        [],
      ),
    ).toEqual(['what they received carries the link to pay']);
    expect(
      scoreCheckpoint(
        { id: 'unlinked', title: 'Linked', hasPayLink: true },
        blank({ received: ['Invoice INV-0002: £60.20 is still outstanding.'], payUrl: null }),
        [],
      ),
    ).toEqual(['what they received carries no link to pay']);
    expect(
      scoreCheckpoint(
        { id: 'unseen', title: 'Unseen', hasPayLink: true, balance: 'due', openCards: 'none' },
        blank({ received: [reminder] }),
        [],
      ),
    ).toEqual([
      'the door did not look at the link to pay',
      'the door did not look at balance',
      'the door did not look at openCards',
    ]);
  });

  it('takes a failed balance payment and the payment checkpoints, and refuses the wrong shapes of each', () => {
    const j = journey();
    j.stages[0]!.beats.push(
      {
        do: 'pay_balance',
        fails: true,
        checkpoints: [
          { id: 'carded', title: "On Ben's list", openCards: 'payment_failed', balance: 'due', forBen: true },
        ],
      },
      {
        do: 'pay_balance',
        checkpoints: [{ id: 'paid', title: 'Paid', openCards: 'none', balance: 'paid', hasPayLink: false }],
      },
    );
    expect(validateJourney(j)).toEqual([]);
    const wrong = journey();
    wrong.stages[0]!.beats.push({
      do: 'pay_balance',
      fails: false,
      checkpoints: [
        { id: 'owed', title: 'Owed', balance: 'owed' },
        { id: 'unsorted', title: 'Unsorted', openCards: 'payment_failed,anomaly' },
        { id: 'unknown', title: 'Unknown kind', openCards: 'late_fee' },
        { id: 'twice', title: 'Twice', openCards: 'anomaly,anomaly' },
        { id: 'said', title: 'Said', hasPayLink: 'yes' },
      ],
    } as unknown as Journey['stages'][number]['beats'][number]);
    expect(validateJourney(wrong)).toEqual([
      'sample stage 1 beat 2: pay_balance fails can only be true',
      'sample stage 1 beat 2 checkpoint owed: balance must be due or paid',
      'sample stage 1 beat 2 checkpoint unsorted: openCards names card kinds, sorted and comma-joined, or none',
      'sample stage 1 beat 2 checkpoint unknown: openCards names card kinds, sorted and comma-joined, or none',
      'sample stage 1 beat 2 checkpoint twice: openCards names card kinds, sorted and comma-joined, or none',
      'sample stage 1 beat 2 checkpoint said: hasPayLink must be true or false',
    ]);
  });
});

describe('the call-first checkpoints (WP2)', () => {
  const call = {
    id: 'call',
    title: 'Ben calls the lead',
    callTaskDueWithinMinutes: 15,
    pressOneToConnect: true,
    recordingNotice: true,
    briefSeeded: true,
    afterCallWithinSeconds: 120,
  };

  it('passes a call task due in time, a press-1 connect with the notice, and a brief seeded inside two minutes of the call', () => {
    expect(
      scoreCheckpoint(
        call,
        blank({
          callTaskDueMinutes: 15,
          pressOneToConnect: true,
          recordingNotice: true,
          briefSeeded: true,
          afterCallSeconds: 54,
        }),
        [],
      ),
    ).toEqual([]);
  });

  it('names each miss: no task, a late task, no key press, no notice, no brief, too slow, or never', () => {
    expect(scoreCheckpoint(call, blank({ callTaskDueMinutes: null, afterCallSeconds: null }), [])).toEqual([
      'no call to them is waiting on Ben’s list',
      'someone on the call was not told it is recorded',
      'Ben was not asked to press 1 before the customer was dialled',
      'what was said on the call is not on their case',
      'the brief was not seeded and the follow-up sent after the call ended',
    ]);
    expect(
      scoreCheckpoint(
        call,
        blank({
          callTaskDueMinutes: 30,
          pressOneToConnect: true,
          recordingNotice: true,
          briefSeeded: true,
          afterCallSeconds: 300,
        }),
        [],
      ),
    ).toEqual([
      'Ben’s call is due 30 minutes after they wrote, past 15',
      'the brief and the follow-up took 300s after the call ended, past 120s',
    ]);
    expect(
      scoreCheckpoint(
        { id: 'done', title: 'Off the list', callTaskWaiting: false },
        blank({ callTaskDueMinutes: 15 }),
        [],
      ),
    ).toEqual(['Ben’s call is still on his list']);
  });

  it('refuses a recorded call that names no recorded exchange', () => {
    const bad = journey({
      stages: [
        {
          id: 'one',
          title: 'first',
          beats: [{ do: 'ben_call', recording: 'no-such-exchange', checkpoints: [] }],
        },
      ],
    });
    expect(validateJourney(bad).join('\n')).toMatch(/no-such-exchange has no twilio\.json/);
  });
});

describe('play a journey', () => {
  it('scores the door and does not play a pending journey', async () => {
    const seen: string[] = [];
    const door: JourneyDoor = {
      prepare: async () => undefined,
      play: async (beat) => {
        seen.push(beat.do);
        return blank({ received: ['hello there'], channel: 'whatsapp' });
      },
    };
    const played = await playJourney(door, journey());
    expect(played.failures).toEqual([]);
    expect(seen).toEqual(['customer']);

    const pending = await playJourney(door, journey({ pending: 'not built' }));
    expect(pending).toEqual({ id: 'sample', pending: 'not built', failures: [] });
    expect(seen).toEqual(['customer']);
  });

  it('names the checkpoint a reply missed', async () => {
    const door: JourneyDoor = {
      prepare: async () => undefined,
      play: async () => blank(),
    };
    const played = await playJourney(door, journey());
    expect(played.failures).toEqual([
      'sample replied: the customer received nothing',
      'sample replied: what they received does not match /hello/',
    ]);
  });
});

describe('the V1 journeys', () => {
  const loaded = loadV1Journeys();

  it('every file is valid, and every V1 journey not waiting on customer picks is ready to play', () => {
    expect(loaded.problems).toEqual([]);
    expect(loaded.journeys.map((item) => item.id).sort()).toEqual(
      [
        'ben-call-facts-to-scoping',
        'ben-call-missing-transcript',
        'call-first-lead-reaches-chat-scoping',
        'ben-manual-quote-to-deposit',
        'ben-marks-case-scoped',
        'ben-takes-thread-agent-muted-releases',
        'balance-invoice-close-recorded-on-property',
        'balance-payment-fails-then-lands',
        'booking-from-handyman-diary',
        'completion-to-manual-bank-transfer',
        'completed-job-rebooking',
        'customer-accepts-two-of-three-lines-and-pays-deposit',
        'customer-photo-video-readable',
        'customer-asks-about-a-sent-quote',
        'customer-picks-flex-and-hold-confirms',
        'web-form-lead',
        'weekly-payout-run-reconciles-to-ledger',
        'handyman-calls-through-bridge',
        'inbound-call-routed-to-assignee-then-missed-call-text',
        'erasure-request-forgets-the-customer',
        'retention-ages-out-recordings-and-media',
        'deduction-statement-issued',
        'e2e-call-answered-by-ben-to-diary',
        'e2e-sms-to-diary',
        'e2e-web-form-to-diary',
        'e2e-whatsapp-photo-to-diary',
        'e2e-whatsapp-photo-only-to-diary',
        'e2e-whatsapp-text-to-diary',
        'fresh-enquiry-job-pack',
        'fresh-enquiry-attaches-and-opens-a-case',
        'fresh-enquiry-unplaced-location',
        'gate-reopens-on-quoter-questions',
        'urgent-enquiry-to-ben-first',
        'handyman-messages-through-business-number',
        'invoice-under-stop',
        'progress-tracked-to-completion-with-photos',
        'quote-to-booking',
        'scope-change-mid-job-requote-reapprove',
        'scoping-clear-photo',
        'scoping-one-useful-question',
        'scoping-bed-and-tap-next-question',
        'scoping-stalled-to-ben',
        'scoping-to-gate-pass',
        'ben-takes-thread-agent-muted',
        'customer-reaches-handyman-on-his-number',
        'tenant-repair-landlord-approves',
        'pre-quote-correction-gets-a-reply',
        'scoping-follow-ups-get-replies',
        'goes-quiet-then-returns',
        'greeting-then-enquiry-opens-one-case',
        'ben-lifts-a-stop-messages-flow-again',
        'two-small-jobs-one-visit',
      ].sort(),
    );
    // Customer picks (21 Nov 2026): the journeys rewritten from the offer chain wait for their doors.
    for (const item of loaded.journeys.filter((row) => row.pending))
      expect(item.pending, item.id).toMatch(/^Customer picks: /);
    expect(loaded.journeys.find((item) => item.id === 'customer-asks-about-a-sent-quote')?.kind).toBe(
      'capability',
    );
    const targets = [
      'ben-manual-quote-to-deposit',
      'customer-asks-about-a-sent-quote',
      'tenant-repair-landlord-approves',
    ];
    for (const item of loaded.journeys.filter((row) => !targets.includes(row.id)))
      expect(item.kind).toBe('regression');
  });
});

describe('scoring what can still be read of a customer', () => {
  const observed = (readable?: PersonalRecord[], eventRecordIntact?: boolean): BeatObservation => ({
    received: [],
    channel: null,
    template: null,
    elapsedMs: 0,
    quote: 'none',
    booked: false,
    forBen: false,
    notices: [],
    quoteLines: [],
    quoteAmounts: [],
    hasQuoteLink: false,
    recordedOnJob: false,
    ...(readable ? { readable } : {}),
    ...(eventRecordIntact === undefined ? {} : { eventRecordIntact }),
  });

  it('holds readable and erased records, and the event record, against what the door saw', () => {
    const checkpoint = {
      id: 'c',
      title: 'Only the invoice is left',
      readable: ['invoices'] as PersonalRecord[],
      erased: ['photos', 'messages'] as PersonalRecord[],
      eventRecordIntact: true,
    };
    expect(scoreCheckpoint(checkpoint, observed(['invoices'], true), [])).toEqual([]);
    expect(scoreCheckpoint(checkpoint, observed(['photos'], false), [])).toEqual([
      'their invoices can no longer be read',
      'their photos can still be read',
      'the event record changed',
    ]);
    expect(scoreCheckpoint(checkpoint, observed(undefined, true), [])).toEqual([
      'the door did not look at the customer’s records',
    ]);
  });
});
