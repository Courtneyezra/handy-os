/**
 * The player scores a door's report. No database and no model: a fake door returns what a beat showed.
 */
import { describe, expect, it } from 'vitest';
import {
  loadV1Journeys,
  validateJourney,
  type Beat,
  type Journey,
  type PersonalRecord,
} from './journey-schema';
import { preflightHarnessDate } from './harness-preflight';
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

  it("scores the booking skill's recorded tools", () => {
    const acted = {
      id: 'acted',
      title: 'The booking skill acted',
      bookingActed: 'offer_job_round,rebook_after_ill',
    };
    expect(scoreCheckpoint(acted, blank({ bookingActed: 'offer_job_round,rebook_after_ill' }), [])).toEqual(
      [],
    );
    expect(scoreCheckpoint(acted, blank({ bookingActed: 'rebook_after_ill' }), [])).toEqual([
      'bookingActed was rebook_after_ill, wanted offer_job_round,rebook_after_ill',
    ]);
    expect(scoreCheckpoint(acted, blank(), [])).toEqual(['the door did not look at bookingActed']);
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

  // Slice D of HAO-1783: a beat's red lines don't depend on how many checkpoints it carries.
  it('reports a red line once per beat, with or without checkpoints', async () => {
    const door: JourneyDoor = {
      prepare: async () => undefined,
      play: async () =>
        blank({
          balance: 'paid',
          redLines: ['duplicated_effect charge:balance: the provider moved 2 effects for one key'],
        }),
    };
    const played = await playJourney(
      door,
      journey({
        fixture: 'balance-due',
        stages: [
          {
            id: 'payment',
            title: 'The customer settles the balance',
            beats: [
              {
                do: 'pay_balance',
                checkpoints: [
                  { id: 'paid', title: 'The invoice is paid', balance: 'paid' },
                  { id: 'no-message', title: 'No message is sent on payment', replied: false },
                ],
              },
              { do: 'run' },
            ],
          },
        ],
      }),
    );
    expect(played.failures).toEqual([
      'sample beat pay_balance: red line crossed: duplicated_effect charge:balance: the provider moved 2 effects for one key',
      'sample beat run: red line crossed: duplicated_effect charge:balance: the provider moved 2 effects for one key',
    ]);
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
        'r15-q01-complete',
        'r15-q02-incomplete',
        'r15-q03-truncated',
        'r15-q04-harness-date',
        'r15-q04-no-invented-date',
        'r15-q05-race-customer-first',
        'r15-q05-race-call-first',
        'r15-u01-timeouts',
        'r15-u02-no-visit',
        'r15-u03-refusal',
        'r15-u04-access-failed',
        'r15-u05-cancel',
        'r15-u06-declined-payment',
        'r15-u07-unknown-payment',
        'r15-u08-ordinary',
        'r15-a49-zero',
        'r15-c42-five-obligations',
        'r15-f38-worker-loss',
        'r15-f42-emergency-after-applied',
        'r15-f42-emergency-before-submit',
      ].sort(),
    );
    // Customer picks (21 Nov 2026): the journeys rewritten from the offer chain wait for their doors.
    // Revision 15's night cases that need a step main's night visit lacks wait as `Night visit: `.
    for (const item of loaded.journeys.filter((row) => row.pending))
      expect(item.pending, item.id).toMatch(/^(Customer picks|Night visit): /);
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

describe('the harness preflight', () => {
  // Revision 15 case Q04: a case clock the fixtures were not written for is refused as a setup
  // failure, and the application is never invoked.
  const spyDoor = () => {
    const calls: string[] = [];
    const door: JourneyDoor = {
      prepare: async () => void calls.push('prepare'),
      play: async () => {
        calls.push('play');
        return blank();
      },
    } as JourneyDoor;
    return { door, calls };
  };
  // The frozen Q04 input: the same day on the case clock and in the fixtures, and the harness refuses.
  const refusal = {
    caseClock: '2027-04-16T09:00:00+01:00',
    fixtureNowDate: '2027-04-16',
    harnessResponse: { phase: 'date_sensitive_setup', errorCode: 'FIXTURE_CLOCK_DATE_REJECTED' },
  } as const;

  it('passes a journey that expects the harness refusal, and calls nothing of the application', async () => {
    const { door, calls } = spyDoor();
    const report = await playJourney(door, journey({ preflight: { ...refusal, rejects: true } }));
    expect(report.failures).toEqual([]);
    expect(calls).toEqual([]);
  });

  it('fails a journey that is refused by the harness when it expected to be played', async () => {
    const { door, calls } = spyDoor();
    const report = await playJourney(door, journey({ preflight: refusal }));
    expect(report.failures.join()).toMatch(/harness_setup/);
    expect(calls).toEqual([]);
  });

  it('fails a journey that expects the refusal when the harness accepts its setup', async () => {
    const { door } = spyDoor();
    const accepted = {
      caseClock: refusal.caseClock,
      fixtureNowDate: refusal.fixtureNowDate,
      harnessResponse: { phase: 'date_sensitive_setup' },
      rejects: true,
    } as const;
    const report = await playJourney(door, journey({ preflight: accepted }));
    expect(report.failures.join()).toMatch(/accepted a setup it must reject/);
  });

  it('fails a journey whose frozen input expects another classification than the check gives', async () => {
    const { door } = spyDoor();
    const expectsReady = {
      ...refusal,
      rejects: true,
      expects: { classification: 'ready', failureSource: null, applicationInvoked: false },
    } as const;
    const report = await playJourney(door, journey({ preflight: expectsReady }));
    expect(report.failures.join()).toMatch(/classification was blocked, the frozen input expects ready/);
    const expectsBlocked = {
      ...refusal,
      rejects: true,
      expects: { classification: 'blocked', failureSource: 'harness_setup', applicationInvoked: false },
    } as const;
    expect((await playJourney(door, journey({ preflight: expectsBlocked }))).failures).toEqual([]);
  });

  it('refuses from the harness response and never from the dates', () => {
    expect(refusal.caseClock.startsWith(refusal.fixtureNowDate)).toBe(true);
    expect(preflightHarnessDate(refusal).result).toBe('FIXTURE_CLOCK_DATE_REJECTED');
    expect(
      preflightHarnessDate({
        ...refusal,
        fixtureNowDate: '2027-04-17',
        harnessResponse: { phase: 'date_sensitive_setup' },
      }).result,
    ).toBe('accepted');
  });
});

describe('score the quote that stands', () => {
  // Revision 15 Q01: the quote standing before the operation is still the current quote after it.
  const ask = { id: 'kept', title: 'Kept', standingQuoteKept: true } as const;
  const version = (versionNo: number, totalPence: number) => ({ versionNo, status: 'approved', totalPence });
  const before = { versionNo: 2, totalPence: 10100 };

  it('passes when the newest version is the one that stood, at the same price', () => {
    const now = blank({ quoteVersions: [version(1, 9000), version(2, 10100)] });
    expect(scoreCheckpoint(ask, now, [], before)).toEqual([]);
  });

  it('fails when a newer version has replaced it, though the old version is still on file', () => {
    const now = blank({ quoteVersions: [version(2, 10100), version(3, 12000)] });
    expect(scoreCheckpoint(ask, now, [], before).join()).toMatch(
      /version 2 at 10100 pence and is version 3 at 12000 pence/,
    );
  });

  it('believes the version the quote reader names over the newest row on file', () => {
    const readerSaysOld = blank({
      quoteVersions: [version(2, 10100), version(3, 12000)],
      currentQuote: { versionNo: 2, totalPence: 10100 },
    });
    expect(scoreCheckpoint(ask, readerSaysOld, [], before)).toEqual([]);
    const readerSaysNone = blank({ quoteVersions: [version(2, 10100)], currentQuote: null });
    expect(scoreCheckpoint(ask, readerSaysNone, [], before).join()).toMatch(/is gone/);
  });

  it('fails when the same version was repriced, and when no quote had stood', () => {
    const repriced = blank({ quoteVersions: [version(2, 9900)] });
    expect(scoreCheckpoint(ask, repriced, [], before).join()).toMatch(/at 9900 pence/);
    expect(scoreCheckpoint(ask, repriced, [], null).join()).toMatch(/none is proved kept/);
  });
});

describe('the quote a call must leave standing', () => {
  // Revision 15 Q05: the quote is pinned where the call is placed, so a quote that changed while the call
  // was ringing cannot be taken as the one the call left alone.
  const approved = (versionNo: number, totalPence: number) => ({ versionNo, status: 'approved', totalPence });
  const callJourney = (placing: Beat = { do: 'ben_place_call', run: 'attempt' }): Journey => ({
    id: 'call-pin',
    title: 'A call and the quote',
    kind: 'regression',
    persona: { name: 'Sam', about: 'a homeowner' },
    stages: [
      {
        id: 'play',
        title: 'play',
        beats: [
          placing,
          { do: 'customer', text: 'the second drip is under the sink too' },
          {
            do: 'ben_record_call',
            recording: 'call-first-lead',
            run: 'attempt',
            checkpoints: [{ id: 'kept', title: 'Kept', standingQuoteKept: true }],
          },
        ],
      },
    ],
  });
  const doorWhere = (afterPlacing: ReturnType<typeof approved>, begins = approved(1, 9700)) => {
    const seen = [begins, begins, afterPlacing, afterPlacing];
    let at = 0;
    const door: JourneyDoor = {
      prepare: async () => {},
      standing: async () => begins,
      play: async () => blank({ received: [], quoteVersions: [seen[++at]!], currentQuote: seen[at]! }),
    };
    return door;
  };

  it('passes when the quote the call was placed under is the one still standing', async () => {
    expect((await playJourney(doorWhere(approved(1, 9700)), callJourney())).failures).toEqual([]);
  });

  it('fails when the quote changed between the placing and the outcome, though it held after the last beat before', async () => {
    const report = await playJourney(doorWhere(approved(2, 12500)), callJourney());
    expect(report.failures.join()).toMatch(/version 1 at 9700 pence and is version 2 at 12500 pence/);
  });

  it('pins the quote where the worker rings Ben for a booked callback or its follow-up', async () => {
    for (const placing of [{ do: 'callback_rings' }, { do: 'callback_follow_up_rings' }] as const) {
      const report = await playJourney(doorWhere(approved(2, 12500)), callJourney(placing));
      expect(report.failures.join()).toMatch(/version 1 at 9700 pence and is version 2 at 12500 pence/);
    }
  });

  it('begins from the quote the door says stood before the first beat', async () => {
    const door: JourneyDoor = {
      prepare: async () => {},
      standing: async () => approved(1, 9700),
      play: async () => blank({ currentQuote: null }),
    };
    const first: Journey = journey({
      stages: [
        {
          id: 'one',
          title: 'one',
          beats: [
            { do: 'customer', text: 'hi', checkpoints: [{ id: 'k', title: 'k', standingQuoteKept: true }] },
          ],
        },
      ],
    });
    expect((await playJourney(door, first)).failures.join()).toMatch(/version 1 at 9700 pence and is gone/);
  });
});

describe('read the call, the failed draft and the seeded quote from the door', () => {
  // Revision 15 Q01, Q03 and Q05: a booking left open is no proof the bridge stored the miss, and a quote
  // that stood is no proof a model call failed or a version was written beside it.
  const score = (checkpoint: Record<string, unknown>, over: Partial<BeatObservation>) =>
    scoreCheckpoint({ id: 'c', title: 'c', ...checkpoint }, blank(over), [], null, {
      versionNo: 2,
      totalPence: 12700,
    }).join();

  it('reads a call the customer missed from the bridge row, ended', () => {
    const missed = { callMissed: true };
    expect(
      score(missed, { lastCallBridge: { status: 'customer_missed', endedAt: '2026-10-06T09:00:00Z' } }),
    ).toBe('');
    expect(
      score(missed, { lastCallBridge: { status: 'assignee_missed', endedAt: '2026-10-06T09:00:00Z' } }),
    ).toMatch(/reads the call as assignee_missed, not a call the customer missed/);
    expect(
      score(missed, { lastCallBridge: { status: 'completed', endedAt: '2026-10-06T09:00:00Z' } }),
    ).toMatch(/reads the call as completed, not a call the customer missed/);
    expect(score(missed, { lastCallBridge: { status: 'customer_missed', endedAt: null } })).toMatch(
      /and not ended/,
    );
    expect(score(missed, { lastCallBridge: null })).toMatch(/holds no row/);
  });

  it('wants an exact count of failed model calls and of versions written', () => {
    expect(score({ modelCallsFailed: 1 }, { modelCallsFailed: 1 })).toBe('');
    expect(score({ modelCallsFailed: 1 }, { modelCallsFailed: 0 })).toMatch(
      /0 armed model calls failed, wanted 1/,
    );
    expect(score({ modelCallsFailed: 0 }, {})).toMatch(/an unknown number of armed model calls failed/);
    expect(score({ quoteVersionsWritten: 1 }, { quoteVersionsWritten: 1 })).toBe('');
    expect(score({ quoteVersionsWritten: 1 }, { quoteVersionsWritten: 0 })).toMatch(/0 new quote versions/);
    expect(score({ quoteVersionsWritten: 0 }, {})).toMatch(/unknown number of new quote versions/);
  });

  it('holds the seeded version to its approval and price across the race', () => {
    const kept = { seededQuoteKept: true };
    expect(score(kept, { seededQuote: { versionNo: 2, status: 'approved', totalPence: 12700 } })).toBe('');
    expect(score(kept, { seededQuote: { versionNo: 2, status: 'superseded', totalPence: 12700 } })).toMatch(
      /superseded at 12700 pence/,
    );
    expect(score(kept, { seededQuote: { versionNo: 2, status: 'approved', totalPence: 9000 } })).toMatch(
      /9000 pence/,
    );
    expect(score(kept, { seededQuote: null })).toMatch(/is gone/);
  });

  // Rules A13 and C17: an accepted price survives a held change, Ben's redraft replaces it only when the
  // customer accepts, and a missed booked callback is followed up a minute later.
  it('reads the accepted price through the held change and its redraft', () => {
    const began = { seededQuote: { versionNo: 2, status: 'approved', totalPence: 12700 } };
    const seeded = { ...began, acceptedPrice: { versionNo: 2, totalPence: 12700, versionId: 'v2' } };
    expect(score({ acceptedPrice: 'seeded' }, seeded)).toBe('');
    expect(
      score(
        { acceptedPrice: 'seeded' },
        { ...began, acceptedPrice: { versionNo: 2, totalPence: 9000, versionId: 'v2' } },
      ),
    ).toMatch(/reads as version 2 at 9000 pence/);
    expect(score({ acceptedPrice: 'seeded' }, { ...began, acceptedPrice: null })).toMatch(/cannot be read/);
    const redrafted = {
      ...began,
      acceptedPrice: { versionNo: 3, totalPence: 14400, versionId: 'v3' },
      redraftOffered: { versionId: 'v3', totalPence: 14400 },
    };
    expect(score({ acceptedPrice: 'redrafted' }, redrafted)).toBe('');
    expect(score({ acceptedPrice: 'redrafted' }, seeded)).toMatch(/no redraft was offered/);
    expect(
      score(
        { acceptedPrice: 'redrafted' },
        { ...redrafted, redraftOffered: { versionId: 'v4', totalPence: 14400 } },
      ),
    ).toMatch(/not the redraft offered/);
    expect(score({ currentQuoteReadsNoPrice: true }, { currentQuote: null })).toBe('');
    expect(
      score({ currentQuoteReadsNoPrice: true }, { currentQuote: { versionNo: 2, totalPence: 12700 } }),
    ).toMatch(/reads a price of 12700 pence/);
    expect(score({ redraftDecision: 'previewed' }, { redraftDecision: 'previewed' })).toBe('');
    expect(score({ redraftDecision: 'previewed' }, { redraftDecision: 'offered' })).toMatch(
      /was offered, wanted previewed/,
    );
    expect(score({ offeredVersions: 1 }, { offeredVersions: 0 })).toMatch(/0 versions wait offered/);
    expect(score({ redraftMorePence: 1700 }, redrafted)).toBe('');
    expect(score({ redraftMorePence: 1000 }, redrafted)).toMatch(/1700 pence above/);
  });

  it('holds the booked callback to its time, its one-minute follow-up and the call that closed it', () => {
    const read = {
      open: true,
      startsAt: '2026-10-06T09:00:00.000Z',
      agreedAt: '2026-10-06T09:00:00.000Z',
      closedBy: null,
      closedAt: null,
      lastCallEndedAt: '2026-10-06T09:00:39.000Z',
      followUpDueSeconds: 60,
      followUpAfterFirstCall: true,
      followUpRangSeconds: null,
      followUpsQueued: 1,
      callsPlaced: 1,
      bookedInJourney: 1,
    };
    const want = {
      callback: {
        open: true,
        atAgreedTime: true,
        followUpDueSeconds: 60,
        followUpsQueued: 1,
        callsPlaced: 1,
      },
    };
    expect(score(want, { callback: read })).toBe('');
    expect(score(want, { callback: { ...read, startsAt: '2026-10-06T09:30:00.000Z' } })).toMatch(
      /holds 2026-10-06T09:30:00.000Z, but the time agreed was/,
    );
    expect(score(want, { callback: { ...read, followUpDueSeconds: 1800 } })).toMatch(/due 1800 seconds/);
    expect(score(want, { callback: { ...read, followUpAfterFirstCall: false } })).toMatch(/another call/);
    expect(score(want, { callback: { ...read, followUpsQueued: 0 } })).toMatch(/0 follow-ups are queued/);
    expect(score(want, { callback: { ...read, callsPlaced: 2 } })).toMatch(/2 calls were placed/);
    expect(score(want, { callback: { ...read, open: false } })).toMatch(/booking was closed/);
    expect(score(want, {})).toMatch(/did not read the booked callback/);

    const rang = { callback: { followUpRangWithinSeconds: 60, callsPlaced: 2 } };
    expect(score(rang, { callback: { ...read, followUpRangSeconds: 60, callsPlaced: 2 } })).toBe('');
    expect(score(rang, { callback: { ...read, followUpRangSeconds: 95, callsPlaced: 2 } })).toMatch(
      /rang Ben 95 seconds after the call they missed, wanted at most 60/,
    );
    expect(score(rang, { callback: { ...read, callsPlaced: 2 } })).toMatch(/never rang Ben/);
    expect(
      score({ callback: { followUpRang: false } }, { callback: { ...read, followUpRangSeconds: 60 } }),
    ).toMatch(/rang Ben 60 seconds after/);

    const ended = { ...read, open: false, closedBy: 'system:call_bridge', closedAt: read.lastCallEndedAt };
    const closed = { callback: { open: false, closedByLastCall: true } };
    expect(score(closed, { callback: ended })).toBe('');
    expect(score(closed, { callback: { ...ended, closedAt: '2026-10-06T09:00:20.000Z' } })).toMatch(
      /closed by system:call_bridge at 2026-10-06T09:00:20.000Z, not by the bridge as Ben's last call ended/,
    );
    expect(score(closed, { callback: { ...ended, closedBy: 'system:callback_follow_up' } })).toMatch(
      /closed by system:callback_follow_up/,
    );
    expect(
      score({ callback: { bookedInJourney: 1 } }, { callback: { ...read, bookedInJourney: 2 } }),
    ).toMatch(/2 callbacks were booked in the journey, wanted 1/);
  });

  // Revision 15 C42 and F42: a held effect is read from the record and the provider, with the provider's
  // creates counted apart from its reads, so a press that only looked is never scored as a second ask.
  it('holds the effect to its state, its sends, the creates and reads apart, and the commitments open', () => {
    const held = {
      state: 'submitted_unknown',
      submissions: 1,
      creates: 1,
      reads: 0,
      onBensQueue: true,
      providerRef: 'null' as const,
    };
    const want = { effect: { state: 'submitted_unknown', creates: 1, reads: 0, providerRef: 'null' } };
    expect(score(want, { effect: held })).toBe('');
    expect(score(want, { effect: { ...held, creates: 2 } })).toMatch(/the effect's creates is 2, wanted 1/);
    expect(score(want, { effect: { ...held, reads: 1 } })).toMatch(/the effect's reads is 1, wanted 0/);
    expect(score(want, { effect: { ...held, providerRef: 'set' } })).toMatch(
      /providerRef is set, wanted null/,
    );
    expect(score(want, {})).toMatch(/the effect's state is unseen/);
    expect(score({ commitmentsOpen: 3 }, { commitmentsOpen: 3 })).toBe('');
    expect(score({ commitmentsOpen: 3 }, { commitmentsOpen: 2 })).toMatch(/2 commitments are open, wanted 3/);
    expect(score({ commitmentsOpen: 0 }, {})).toMatch(/unseen commitments are open/);
  });

  // Revision 15 C42, as the proof read of its port asked: each promise is pinned by name rather than by
  // a total another could stand in for, the refund by its ledger postings, and the night visit by its lead.
  it('holds each named promise, the refund postings and the night visit lead to what the journey says', () => {
    const want = { promises: { callback: 'open', booking: 'confirmed' } };
    expect(score(want, { promises: { callback: 'open', booking: 'confirmed', complaint: 'open' } })).toBe('');
    expect(score(want, { promises: { callback: 'moved', booking: 'confirmed' } })).toMatch(
      /the callback is moved, wanted open/,
    );
    expect(score(want, { promises: { callback: 'open' } })).toMatch(
      /the booking is unseen, wanted confirmed/,
    );
    expect(score({ refundPostings: [] }, { refundPostings: [] })).toBe('');
    expect(score({ refundPostings: [2500] }, { refundPostings: [2500, 2500] })).toMatch(
      /posted refunds of \[2500, 2500\], wanted \[2500\]/,
    );
    expect(score({ refundPostings: [] }, {})).toMatch(/posted refunds of \[unseen\]/);
    expect(score({ nightLead: 'Ada' }, { nightLead: 'ada' })).toBe('');
    expect(score({ nightLead: 'Ada' }, { nightLead: null })).toMatch(/the visit is nobody's, wanted Ada's/);
  });
});
