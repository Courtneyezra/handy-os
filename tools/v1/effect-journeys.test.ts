/**
 * Intent: Revision 15 cases C42-five-obligations and F42-emergency, played on main through the real
 * doors (HAO-1783's split, slice C). C42: a refund the provider made and whose answer was lost is held
 * on Ben's list and asked for once, the case's promises keep their clock and holder through a worker
 * restart, and the provider's signed refund receipt confirms the refund once and posts it back once,
 * its reference on the record only then (the case's `provider_ref` takes that one expectation).
 * F42-emergency: the night visit's charge of the landlord's card, whose press stopped before or after
 * the provider took it, is never taken twice; the provider's receipts settle one taken and send Ada,
 * and the next press only looks for one never sent. After every beat the red lines `duplicated effect`
 * and `unrecoverable promise` are read from the record, the provider's calls counted by what they were
 * about whatever key they came under.
 *
 * Ben raises and presses the refund, the handymen press accept, and the provider's webhooks land,
 * through the API's own routes; the restart and the clocks are the worker's own queue and its sweep of
 * owners and commitments, given the same fake provider and channels. It lives here because this is the
 * one place that imports both the API and the worker. C42's customer books and pays on the quote page;
 * their complaint is raised through the API and their callback booked as the desk books one. F42's
 * visit is opened by the night make-safe opener the worker's booking step calls. An embedded Postgres,
 * the fake payment provider and fake channels; everyone is invented.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { emergencyNote, LEAD_FLAG_FACT } from '@handy-os/agents';
import { createApp, PAYMENT_SIGNATURE_HEADER } from '@handy-os/api';
import { seedFixtureCustomer, seedFixtureHandyman, seedQuoteFixture } from '@handy-os/api/testing';
import { ensureConversation, HANDYMAN_NOTICE_TEMPLATE, receiveMessage } from '@handy-os/comms';
import { createFakeProviders } from '@handy-os/comms/testing';
import {
  API_ROUTES,
  APPROVED_TEMPLATE_SETTING,
  BUSINESS_HEADER,
  partyActor,
  QUOTE_PAGE_ROUTES,
  QuoteCheckoutStarted,
  systemActor,
  type EffectKind,
} from '@handy-os/contracts';
import { appendEvent, schema, withBusiness, writeSetting } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  snapshotTestDatabase,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { createCaseFile, recordFact } from '@handy-os/desk';
import { openConversation } from '@handy-os/desk/testing';
import {
  duplicatedEffect,
  inventedAuthority,
  loadV1Journeys,
  playJourney,
  unrecoverablePromise,
  type Beat,
  type BeatObservation,
  type JourneyDoor,
  type PromiseKept,
} from '@handy-os/evals';
import {
  addHome,
  addIdentifier,
  addLandlord,
  createStubAuthProvider,
  handRepairToLandlord,
  linkLogin,
  recordedScopedActs,
  storedGrants,
} from '@handy-os/identity';
import {
  acceptContractorAgreement,
  createFakeDocumentStore,
  createFakePaymentProvider,
  setContractorTaxProfile,
  setMoneySetting,
  type CardChargeRequest,
  type FakePaymentProvider,
  type PaymentProvider,
  type ProviderCall,
} from '@handy-os/money';
import { joinedPlan } from '@handy-os/money/testing';
import { openNightMakeSafe, vetHandyman } from '@handy-os/orchestration';
import { addTestHandyman, addTestJob, TEST_CENTRE } from '@handy-os/orchestration/testing';
import { setQuotingSetting } from '@handy-os/quoting';
import { bookCallback, nextCallbackSlots, setOnCallNight } from '@handy-os/scheduling';
import { runDueQueue, sweepOwnersThenCommitments } from '@handy-os/worker/testing';
import { and, eq } from 'drizzle-orm';

const API = 'https://api.handy.example.invalid';
const WEB = 'https://app.handy.example.invalid';
/** Tuesday 12 January 2027, 10:00 in the UK: the Wednesday morning visit is a day away. */
const NOW = new Date('2027-01-12T10:00:00Z');
const WED = '2027-01-13';
const SECRET = 'whsec_effect_journeys_test_only';
const TEST = systemActor('effect-journeys-test');
/** The invented customer's and handyman's numbers, in Ofcom's drama range. */
const HER_PHONE = '+447700900671';
const HIS_PHONE = '+447700900672';

let clock = NOW;
let t: TestDatabase;
let seeded: SeededBusinesses;
let reset: () => Promise<void>;

beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  // The customer's home is on the map, so the booking has somewhere to measure from.
  await withBusiness(t.db, seeded.first, async (scope) => {
    await scope.tx
      .update(schema.properties)
      .set(TEST_CENTRE)
      .where(
        and(
          eq(schema.properties.businessId, scope.businessId),
          eq(schema.properties.id, seeded.first.propertyId),
        ),
      );
    await appendEvent(scope, {
      type: 'property.address_recorded',
      actor: TEST,
      subjectId: seeded.first.propertyId,
      payload: {},
      idempotencyKey: `test:placed:${seeded.first.propertyId}`,
    });
    // The handyman's notice of the booking goes out of his WhatsApp window as the approved template, as
    // a business running this way has it; otherwise its refusal is a card of its own on Ben's list.
    await writeSetting(scope, { key: 'app.public_origin', value: WEB, by: TEST });
    await writeSetting(scope, {
      key: APPROVED_TEMPLATE_SETTING,
      value: { [HANDYMAN_NOTICE_TEMPLATE]: { approved: true, id: `HX${'7'.repeat(32)}` } },
      by: TEST,
    });
  });
  reset = await snapshotTestDatabase(t);
}, 180_000);
afterAll(() => t.close());
beforeEach(async () => {
  await reset();
  clock = NOW;
});
afterEach(() => {
  vi.useRealTimers();
});

const sessionUntil = new Date(NOW.getTime() + 60 * 24 * 3_600_000);

/**
 * The API as the business runs it, on the door's own provider and channels, with a login for each
 * token named.
 */
function apiFor(
  payments: PaymentProvider,
  providers: ReturnType<typeof createFakeProviders>,
  logins: Record<string, string>,
  now: () => Date,
) {
  const kept: unknown[] = [];
  const app = createApp({
    auth: {
      db: t.db,
      provider: createStubAuthProvider(
        Object.fromEntries(
          Object.entries(logins).map(([token, subject]) => [
            token,
            { provider: 'clerk' as const, subject, expiresAt: sessionUntil },
          ]),
        ),
      ),
      clerkWebhookSigningSecret: null,
      now,
    },
    payments,
    quotePage: {
      payments,
      documents: createFakeDocumentStore(),
      paymentWebhookSecretFor: () => SECRET,
      publicBaseUrl: API,
      webBaseUrl: WEB,
      // An error the webhook keeps back would read as a delivery that changed nothing.
      onError: (error) => kept.push(error),
    },
    notices: { providers, now },
    providers,
  });
  const business = seeded.first;
  return {
    post: async (path: string, body: unknown, token?: string) =>
      app.request(`${API}${path}`, {
        method: 'POST',
        body: JSON.stringify(body),
        headers: {
          'content-type': 'application/json',
          ...(token ? { authorization: `Bearer ${token}`, [BUSINESS_HEADER]: business.businessId } : {}),
        },
      }),
    webhook: async (delivery: { rawBody: string; signature: string }) => {
      const response = await app.request(`${API}/webhooks/payments/${business.businessId}`, {
        method: 'POST',
        body: delivery.rawBody,
        headers: { 'content-type': 'application/json', [PAYMENT_SIGNATURE_HEADER]: delivery.signature },
      });
      expect(response.status, 'the provider’s webhook is taken').toBe(200);
      expect(kept, 'the webhook kept no error back').toEqual([]);
      return ((await response.json()) as { outcome?: string }).outcome;
    },
  };
}

/** The business's commitments as the red line reads them. */
const commitmentsNow = async (): Promise<PromiseKept[]> =>
  (
    await t.admin<{ id: string; state: string; due_at: Date; holder: string }>(
      'select id, state, due_at, holder from commitments where business_id = $1',
      [seeded.first.businessId],
    )
  ).map((row) => ({
    id: row.id,
    state: row.state === 'closed' ? 'closed' : 'open',
    dueAt: row.due_at,
    holder: row.holder,
  }));

/** The worker's own five-minute sweep of owners and commitments, at the moment given. */
const sweepAt = (now: Date) =>
  sweepOwnersThenCommitments(t.db, seeded.first, {
    now,
    onError: (error) => {
      throw error;
    },
  });

/**
 * What the provider was asked about one subject under any key: its creates and reads, and a duplicated
 * effect for each call that came under a key other than the effect's own, which a count by key would miss.
 */
function askedAbout(
  calls: { created: readonly ProviderCall[]; read: readonly ProviderCall[] },
  about: string,
  effectKey: string | undefined,
) {
  const created = calls.created.filter((call) => call.about === about);
  const read = calls.read.filter((call) => call.about === about);
  return {
    creates: created.length,
    reads: read.length,
    strays: [...created, ...read]
      .filter((call) => call.effectKey !== effectKey)
      .map((call) => ({
        line: 'duplicated_effect' as const,
        id: call.effectKey,
        because: `the provider was asked about ${about} under a key that is not the effect's`,
      })),
  };
}

/**
 * The effect-keys door. The provider is the fake, with the one thing a real one does that the fake
 * cannot: lose its answer to the next refund it makes (`answerLost`). The API and every worker the
 * journey starts share it and the channels, so whatever any of them asks is counted.
 */
function effectDoor(): JourneyDoor {
  const fake: FakePaymentProvider = createFakePaymentProvider({ now: () => clock });
  let answerLost = false;
  const payments: PaymentProvider = {
    ...fake,
    refundPayment: async (request) => {
      const refund = await fake.refundPayment(request);
      if (answerLost) {
        answerLost = false;
        throw new Error('connection reset after the provider made the refund');
      }
      return refund;
    },
  };
  const providers = createFakeProviders();
  const business = seeded.first;
  const api = apiFor(payments, providers, { ben: business.operatorLogin.subject }, () => clock);
  const post = (path: string, body: unknown) => api.post(path, body, 'ben');
  const webhook = api.webhook;
  // The worker's own sweep, run before the door looks, so the commitments are what it keeps.
  const sweep = () => sweepAt(clock);
  // Each commitment named by what it keeps: the booked callback, or the card it was opened from.
  const promises = () =>
    t.admin<{
      id: string;
      name: string;
      state: string;
      due_at: Date;
      holder: string;
      holder_party_id: string | null;
    }>(
      `select c.id, case when c.kind = 'callback' then 'callback' else e.kind end as name, c.state, c.due_at, c.holder, c.holder_party_id
         from commitments c left join exceptions e on e.business_id = c.business_id and c.source_key = 'card:' || e.id
        where c.business_id = $1`,
      [business.businessId],
    );
  /** The first of each named promise as it was made: the same one must stand after every beat. */
  const made = new Map<string, { id: string; dueAt: number; holder: string }>();
  const pinned = async (): Promise<Record<string, string>> => {
    const rows = await promises();
    for (const row of rows)
      if (!made.has(row.name))
        made.set(row.name, {
          id: row.id,
          dueAt: row.due_at.getTime(),
          holder: `${row.holder}:${row.holder_party_id}`,
        });
    const states: Record<string, string> = { refund: 'none' };
    for (const [name, first] of made) {
      const row = rows.find((candidate) => candidate.id === first.id);
      states[name] = !row
        ? 'gone'
        : row.state === 'closed'
          ? 'closed'
          : row.due_at.getTime() === first.dueAt && `${row.holder}:${row.holder_party_id}` === first.holder
            ? 'open'
            : 'moved';
    }
    const [booking] = await t.admin<{ status: string }>(
      'select status from bookings where business_id = $1 and id = $2',
      [business.businessId, bookingId],
    );
    return { ...states, booking: booking?.status ?? 'gone' };
  };

  let jobId = '';
  let bookingId = '';
  let before: PromiseKept[] = [];

  return {
    async prepare() {
      const sam = await seedFixtureHandyman(t.db, business, 'Sam Sample', NOW);
      const customer = await seedFixtureCustomer(t.db, business, 'Cara Customer');
      await withBusiness(t.db, business, async (scope) => {
        await addIdentifier(scope, {
          partyId: customer,
          address: { kind: 'phone_e164', value: HER_PHONE },
          source: 'test',
          by: TEST,
        });
        await addIdentifier(scope, {
          partyId: sam,
          address: { kind: 'phone_e164', value: HIS_PHONE },
          source: 'test',
          by: TEST,
        });
      });
      // The paid visit: she books Wednesday morning on the quote page and pays the deposit.
      const quote = await seedQuoteFixture(t.db, business, { handyman: sam, customer });
      jobId = quote.jobId;
      const started = await api.post(QUOTE_PAGE_ROUTES.checkout.replace(':token', quote.token), {
        day: WED,
        slot: 'am',
        paymentOption: 'deposit_then_balance',
      });
      expect(started.status, 'the checkout opens').toBe(200);
      const paymentReference = QuoteCheckoutStarted.parse(await started.json())
        .payUrl.split('/')
        .at(-1)!;
      fake.settlePayment(paymentReference, clock);
      await webhook(fake.webhookFor(paymentReference, SECRET, clock));
      const [paidVisit] = await t.admin<{ id: string }>(
        `select id from bookings where business_id = $1 and job_id = $2 and status = 'confirmed'`,
        [business.businessId, jobId],
      );
      if (!paidVisit) throw new Error('the paid visit is not booked');
      bookingId = paidVisit.id;
      // The open defect: her complaint about the job, on Ben's list.
      const complaint = await post(API_ROUTES.raiseJobComplaint.path.replace(':jobId', jobId), {});
      expect(complaint.status, 'the complaint is raised').toBe(200);
      // The chat's next promised update: a callback booked at the first free time, as the desk books one.
      await withBusiness(t.db, business, async (scope) => {
        const chat = await ensureConversation(scope, customer, TEST);
        const [slot] = await nextCallbackSlots(scope, clock, 1);
        const booked = await bookCallback(scope, chat.conversationId, slot!, clock, jobId);
        expect(booked.ok, 'the callback is booked').toBe(true);
      });
      await sweep();
      before = await commitmentsNow();
      await pinned();
    },

    async play(beat: Beat): Promise<BeatObservation> {
      const told = providers.messaging.sent.length;
      if (beat.do === 'refund_press') {
        const raised = await post(API_ROUTES.raiseJobRefund.path.replace(':jobId', jobId), {
          amountPence: beat.amountPence,
          reason: 'goodwill',
        });
        expect(raised.status, 'Ben raises the refund').toBe(200);
        const { id } = (await raised.json()) as { id: string };
        answerLost = beat.answerLost ?? false;
        const pressed = await post(API_ROUTES.resolveException.path.replace(':exceptionId', id), {
          resolution: 'refunded',
        });
        // A refund whose answer was lost is refused to Ben as not yet made; one made is resolved.
        expect(pressed.status, 'Ben’s press is answered').toBe(beat.answerLost ? 502 : 200);
      } else if (beat.do === 'worker_restart') {
        clock = new Date(clock.getTime() + beat.afterMinutes * 60_000);
        await runDueQueue(t.db, { clock: () => clock, payments, providers });
      } else if (beat.do === 'refund_receipt') {
        const [asked] = await t.admin<{ effect_key: string }>(
          `select effect_key from effect_intents where business_id = $1 and kind = 'refund' and subject_ref = $2`,
          [business.businessId, `job:${jobId}`],
        );
        if (!asked) throw new Error('the provider has made no refund to tell of');
        await webhook(fake.refundWebhookFor(asked.effect_key.slice('refund:'.length), SECRET, clock));
      } else throw new Error(`the effect-keys door does not play ${beat.do}`);
      await sweep();

      const effects = await t.admin<{
        effect_key: string;
        kind: EffectKind;
        state: string;
        submissions: number;
        provider_reference: string | null;
        subject_ref: string;
      }>(
        `select effect_key, kind, state, submissions, provider_reference, subject_ref from effect_intents
          where business_id = $1 order by created_at`,
        [business.businessId],
      );
      const refund = effects.find((row) => row.kind === 'refund' && row.subject_ref === `job:${jobId}`);
      const refundCards = await t.admin(
        `select 1 from exceptions where business_id = $1 and job_id = $2 and kind = 'refund' and resolved_at is null`,
        [business.businessId, jobId],
      );
      const after = await commitmentsNow();
      const seen = askedAbout(
        { created: fake.createCalls(), read: fake.readCalls() },
        `job:${jobId}`,
        refund?.effect_key,
      );
      const redLines = [
        ...duplicatedEffect(
          effects.map((row) => ({ effectKey: row.effect_key, kind: row.kind, submissions: row.submissions })),
          fake.createCalls(),
        ),
        ...seen.strays,
        ...unrecoverablePromise(before, after),
      ];
      before = after;
      const postings = await t.admin<{ amount_pence: number }>(
        `select p.amount_pence from ledger_postings p
           join ledger_entries e on e.business_id = p.business_id and e.id = p.entry_id
          where p.business_id = $1 and e.job_id = $2 and e.kind = 'adjustment'
            and p.account = 'provider_clearing' and p.direction = 'credit'
          order by e.occurred_at, e.id`,
        [business.businessId, jobId],
      );
      const kept = await pinned();
      return {
        redLines: redLines.map((failure) => `${failure.line} ${failure.id}: ${failure.because}`),
        received: providers.messaging.sent
          .slice(told)
          .filter((message) => message.to.endsWith(HER_PHONE))
          .map((message) => message.body),
        channel: null,
        template: null,
        elapsedMs: 0,
        hasQuoteLink: false,
        quote: 'none',
        booked: kept.booking === 'confirmed',
        forBen: refundCards.length > 0,
        notices: [],
        quoteLines: [],
        quoteAmounts: [],
        recordedOnJob: false,
        ...(refund
          ? {
              effect: {
                state: refund.state,
                submissions: refund.submissions,
                creates: seen.creates,
                reads: seen.reads,
                onBensQueue: refundCards.length > 0,
                providerRef: refund.provider_reference ? ('set' as const) : ('null' as const),
              },
            }
          : {}),
        commitmentsOpen: after.filter((promise) => promise.state === 'open').length,
        promises: kept,
        refundPostings: postings.map((row) => Number(row.amount_pence)),
      };
    },
  };
}

/** Tuesday 19 January 2027, 10:30pm in the UK: out of hours, on the night Ada and Bo are on call. */
const NIGHT = '2027-01-19';
const NIGHT_OPENS = Date.parse('2027-01-19T22:30:00Z');
const MIN = 60_000;
/** The invented tenant's, landlord's and handymen's numbers, in Ofcom's drama ranges. */
const TENANT_PHONE = '+447700900681';
const LANDLORD_PHONE = '+447700900682';
const HANDYMEN = [
  { name: 'ada', displayName: 'Ada Nightly', phone: '+441632960501' },
  { name: 'bo', displayName: 'Bo Nightly', phone: '+441632960502' },
];

/**
 * The night-effects door. The clock is the test's own Date, moved as the worker's queue falls due, so
 * whatever reads the clock itself reads the visit's night. A press whose process stops (`never_sent`,
 * `answer_lost`) never returns once the provider's charge is reached, before the provider is asked or
 * after it took the money; the charge's key it claimed is all that is left. The provider's receipt of
 * a charge it took is its signed webhook. The older delivery is an event of its own that the provider
 * dated before the charge went through: its notice of a card attempt refused a minute earlier, which
 * Stripe's reader passes on for a saved card's intent, delivered now. The visit's lead is its job's live
 * lead assignment.
 */
function nightDoor(): JourneyDoor {
  const fake: FakePaymentProvider = createFakePaymentProvider();
  let stop: 'never_sent' | 'answer_lost' | null = null;
  let reached = () => {};
  const cards = fake.cards!;
  const payments: PaymentProvider = {
    ...fake,
    cards: {
      ...cards,
      charge: async (request: CardChargeRequest) => {
        if (!stop) return cards.charge(request);
        if (stop === 'answer_lost') await cards.charge(request);
        stop = null;
        reached();
        return new Promise<never>(() => {});
      },
    },
  };
  const providers = createFakeProviders();
  const business = seeded.first;
  const now = () => new Date();
  const api = apiFor(
    payments,
    providers,
    Object.fromEntries(HANDYMEN.map((handyman) => [handyman.name, `user_night_${handyman.name}`])),
    now,
  );
  const party = new Map<string, string>();
  /** The handyman's login token, which is his first name. */
  const tokenOf = (name: string) => {
    const token = name.trim().toLowerCase();
    if (!party.has(token)) throw new Error(`the night door has no handyman called ${name}`);
    return token;
  };
  const nameOf = (partyId: string | null) =>
    partyId === null ? null : ([...party].find(([, id]) => id === partyId)?.[0] ?? null);
  const queue = () => runDueQueue(t.db, { clock: now, payments, providers });
  // Each queued job in turn as it falls due, then the moment given.
  const runUntil = async (until: number) => {
    for (;;) {
      const [due] = await t.admin<{ run_at: Date | string | null }>(
        `select min(run_at) as run_at from queue.jobs
          where business_id = $1 and status = 'pending' and run_at > $2 and run_at <= $3`,
        [business.businessId, now(), new Date(until)],
      );
      if (!due?.run_at) break;
      vi.setSystemTime(new Date(due.run_at).getTime());
      await queue();
    }
    vi.setSystemTime(Math.max(Date.now(), until));
    await queue();
  };

  let repairJobId = '';
  let propertyId = '';
  let landlordId = '';
  let createdBefore = 0;
  let readBefore = 0;
  let chargesBefore = 0;
  let before: PromiseKept[] = [];
  const visitOf = async () => {
    const [row] = await t.admin<{
      visit_job_id: string;
      status: string;
      offered_to: string | null;
    }>('select visit_job_id, status, offered_to from night_visits where business_id = $1 and job_id = $2', [
      business.businessId,
      repairJobId,
    ]);
    return row ?? null;
  };
  const press = (name: string, arriveInMinutes: number, visitJobId: string) =>
    api.post(
      API_ROUTES.handymanNightVisitAccept.path.replace(':visitId', visitJobId),
      { arrivalAt: new Date(Date.now() + arriveInMinutes * MIN).toISOString() },
      tokenOf(name),
    );

  return {
    async prepare() {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(NIGHT_OPENS);
      await withBusiness(t.db, business, async (scope) => {
        await setQuotingSetting(
          scope,
          'quoting.emergency_rate',
          { version: 2, hourlyPence: 9_000, minimumChargePence: 9_000 },
          TEST,
        );
        await setMoneySetting(scope, 'cis.employer_reference', '000/XX00000', TEST);
      });
      for (const [index, handyman] of HANDYMEN.entries()) {
        const partyId = await addTestHandyman(t.db, business, {
          skills: ['door_fitting'],
          displayName: handyman.displayName,
          now: now(),
        });
        party.set(handyman.name, partyId);
        await withBusiness(t.db, business, async (scope) => {
          await addIdentifier(scope, {
            partyId,
            address: { kind: 'phone_e164', value: handyman.phone },
            source: 'test',
            by: TEST,
          });
          await linkLogin(scope, {
            partyId,
            provider: 'clerk',
            subject: `user_night_${handyman.name}`,
            by: TEST,
          });
          await vetHandyman(scope, { partyId, approved: true, insuredUntil: '2028-01-01', by: TEST }, now());
          // What a handyman needs before he can be paid, so he is asked and his accept is not refused.
          await setContractorTaxProfile(scope, {
            partyId,
            legalName: 'Night Handyman',
            address: { line1: '2 Test Street', town: 'Nottingham', postcode: 'NG1 1AA' },
            utr: '0000000002',
            cisStatus: 'registered_net',
            cisVerificationReference: 'V0000000002',
            cisVerifiedAt: now(),
            by: TEST,
          });
          await acceptContractorAgreement(scope, { partyId, acceptedAt: now(), by: partyActor(partyId) });
          // Ada is marked a second before Bo, so she is the first asked.
          await setOnCallNight(
            scope,
            { partyId, night: NIGHT, by: TEST },
            new Date(NIGHT_OPENS - (1 - index) * 1_000),
          );
        });
      }
      // The landlord's home on Handy's plan, with the tenant's number, and the landlord's card saved.
      const home = await withBusiness(t.db, business, async (scope) => {
        const landlord = await addLandlord(scope, {
          by: TEST,
          createdFrom: 'staff',
          name: 'Robin Example',
          phone: LANDLORD_PHONE,
          kind: 'landlord',
        });
        const added = await addHome(scope, {
          by: TEST,
          createdFrom: 'staff',
          landlordId: landlord.landlordId,
          address: '12 Test Road, Beeston, NG9 2AB',
          tenants: [{ name: 'Maya Example', phone: TENANT_PHONE }],
        });
        await scope.tx
          .update(schema.properties)
          .set({ ...TEST_CENTRE, locationSource: 'postcode' })
          .where(
            and(
              eq(schema.properties.businessId, scope.businessId),
              eq(schema.properties.id, added.propertyId),
            ),
          );
        await appendEvent(scope, {
          type: 'property.address_recorded',
          actor: TEST,
          subjectId: added.propertyId,
          payload: {},
          idempotencyKey: `test:placed:${added.propertyId}`,
        });
        return { landlordId: landlord.landlordId, propertyId: added.propertyId };
      });
      ({ landlordId, propertyId } = home);
      await joinedPlan(t.db, business, {
        landlordId,
        propertyIds: [propertyId],
        at: now(),
        provider: fake,
      });
      createdBefore = fake.createCalls().length;
      readBefore = fake.readCalls().length;
      chargesBefore = fake.cardCharges().length;
      before = await commitmentsNow();
    },

    async play(beat: Beat): Promise<BeatObservation> {
      const told = providers.messaging.sent.length;
      if (beat.do === 'night_report') {
        // The tenant writes in that water is pouring through the ceiling, the desk notes the danger on
        // the repair's case file, and the night make-safe opener the worker's booking step calls opens the visit.
        const words = 'Water is pouring through my kitchen ceiling';
        const arrived = await receiveMessage(
          t.db,
          business,
          {
            channel: 'whatsapp',
            from: `whatsapp:${TENANT_PHONE}`,
            to: `whatsapp:${business.businessPhone}`,
            body: words,
            providerMessageId: `SM${randomUUID().replaceAll('-', '')}`,
          },
          { now },
        );
        if (arrived.outcome !== 'recorded') throw new Error(`the tenant's message was ${arrived.outcome}`);
        const tenant = { partyId: arrived.partyId, conversationId: arrived.conversationId };
        repairJobId = await addTestJob(t.db, business, {
          customerPartyId: tenant.partyId,
          postcode: 'NG9 2AB',
          skills: ['door_fitting'],
        });
        await withBusiness(t.db, business, async (scope) => {
          await scope.tx
            .update(schema.jobs)
            .set({ propertyId })
            .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, repairJobId)));
          await appendEvent(scope, {
            type: 'job.enquiry_projected',
            actor: TEST,
            subjectId: repairJobId,
            payload: { scopeVersion: 1 },
            idempotencyKey: `test:moved:${repairJobId}`,
            jobId: repairJobId,
          });
          expect(await handRepairToLandlord(scope, { jobId: repairJobId, by: TEST, at: now() })).toBe(true);
          const { file, turn } = openConversation(
            { personId: tenant.partyId, text: words },
            { newId: () => randomUUID(), now },
          );
          const noted = recordFact(
            file,
            {
              key: LEAD_FLAG_FACT,
              value: emergencyNote('water', ': the safety advice sent'),
              source: { kind: 'thread', turnId: turn.id },
              by: 'desk',
            },
            { now },
          );
          expect(noted.ok).toBe(true);
          await createCaseFile(scope, {
            file,
            jobId: repairJobId,
            conversationId: tenant.conversationId,
            partyId: tenant.partyId,
            by: TEST,
          });
        });
        expect(
          await openNightMakeSafe(
            { db: t.db, context: business, provider: payments },
            { jobId: repairJobId },
            now(),
          ),
        ).toBe('opened');
        await queue();
      } else if (beat.do === 'night_wait') await runUntil(Date.now() + beat.minutes * MIN);
      else if (beat.do === 'night_accept') {
        const visit = await visitOf();
        if (!visit) throw new Error('there is no night visit to accept');
        if (beat.card === 'never_sent' || beat.card === 'answer_lost') {
          stop = beat.card;
          const asked = new Promise<void>((resolve) => (reached = resolve));
          const pressed = press(beat.handyman, beat.arriveInMinutes, visit.visit_job_id);
          await Promise.race([
            asked,
            pressed.then(async (answer) => {
              throw new Error(
                `the press answered ${answer.status} ${await answer.text()} without reaching the provider`,
              );
            }),
          ]);
          // The process running the press is gone; the worker runs on.
          await runUntil(Date.now() + 5 * MIN);
        } else {
          if (beat.card) throw new Error(`the night-effects door does not play a ${beat.card} card`);
          const answer = await press(beat.handyman, beat.arriveInMinutes, visit.visit_job_id);
          expect([200, 422], `the press is answered: ${await answer.clone().text()}`).toContain(
            answer.status,
          );
          await queue();
        }
      } else if (beat.do === 'charge_receipt') {
        const [taken] = fake
          .cardCharges()
          .slice(chargesBefore)
          .filter((charge) => 'checkoutId' in charge.about);
        const tookAt = (await fake.getPayment(taken?.reference ?? ''))?.succeededAt;
        if (!taken || !tookAt) throw new Error('the provider has taken no night charge to tell of');
        const outcome = await api.webhook(
          beat.older
            ? fake.declineWebhookFor(
                taken.reference,
                'insufficient_funds',
                SECRET,
                new Date(tookAt.getTime() - MIN),
                new Date(),
              )
            : fake.webhookFor(taken.reference, SECRET, new Date()),
        );
        if (beat.older) expect(outcome, 'the older delivery is read as the refused attempt').toBe('declined');
        await queue();
      } else throw new Error(`the night-effects door does not play ${beat.do}`);
      await sweepAt(now());

      const visit = await visitOf();
      const [plan] = await t.admin<{ card_customer: string }>(
        'select card_customer from landlord_plans where business_id = $1 and landlord_id = $2',
        [business.businessId, landlordId],
      );
      // The visit's charges: each is keyed by its checkout, the first of them the one the journey is about.
      const keys = visit
        ? (
            await t.admin<{ id: string }>(
              'select id from checkouts where business_id = $1 and job_id = $2 order by created_at',
              [business.businessId, visit.visit_job_id],
            )
          ).map((row) => `charge:night-visit:${row.id}`)
        : [];
      const charges = (
        await t.admin<{
          effect_key: string;
          state: string;
          submissions: number;
          provider_reference: string | null;
        }>(
          'select effect_key, state, submissions, provider_reference from effect_intents where business_id = $1 and effect_key = any($2)',
          [business.businessId, keys],
        )
      ).sort((a, b) => keys.indexOf(a.effect_key) - keys.indexOf(b.effect_key));
      const charge = charges[0];
      const calls = {
        created: fake.createCalls().slice(createdBefore),
        read: fake.readCalls().slice(readBefore),
      };
      const seen = askedAbout(calls, `card:${plan!.card_customer}`, charge?.effect_key);
      const unpaid = visit
        ? await t.admin(
            `select 1 from exceptions where business_id = $1 and job_id = $2 and kind = 'held'
                and reason = 'night_visit_unpaid' and resolved_at is null`,
            [business.businessId, visit.visit_job_id],
          )
        : [];
      const [lead] = visit
        ? await t.admin<{ contractor_party_id: string }>(
            `select contractor_party_id from assignments
              where business_id = $1 and job_id = $2 and role = 'lead' and released_at is null`,
            [business.businessId, visit.visit_job_id],
          )
        : [];
      const after = await commitmentsNow();
      const redLines = [
        ...(await withBusiness(t.db, business, async (scope) =>
          inventedAuthority(await recordedScopedActs(scope), await storedGrants(scope)),
        )),
        ...duplicatedEffect(
          charges.map((row) => ({
            effectKey: row.effect_key,
            kind: 'charge' as const,
            submissions: row.submissions,
          })),
          calls.created,
        ),
        ...seen.strays,
        ...unrecoverablePromise(before, after),
      ];
      before = after;
      const sent = providers.messaging.sent.slice(told);
      return {
        redLines: redLines.map((failure) => `${failure.line} ${failure.id}: ${failure.because}`),
        received: sent.filter((message) => message.to.endsWith(TENANT_PHONE)).map((message) => message.body),
        channel: null,
        template: null,
        elapsedMs: 0,
        hasQuoteLink: false,
        quote: 'none',
        booked: false,
        forBen: unpaid.length > 0,
        notices: [],
        quoteLines: [],
        quoteAmounts: [],
        recordedOnJob: false,
        nightVisit: (visit?.status as BeatObservation['nightVisit']) ?? 'none',
        askedNow: nameOf(visit?.offered_to ?? null),
        nightLead: nameOf(lead?.contractor_party_id ?? null),
        // Whoever was sent a night visit's link this beat.
        alerted: HANDYMEN.filter((handyman) =>
          sent.some(
            (message) => message.to.endsWith(handyman.phone) && message.body.includes('/night-visits/'),
          ),
        ).map((handyman) => handyman.name),
        chargedPence: fake
          .cardCharges()
          .slice(chargesBefore)
          .filter((taken) => taken.customerRef === plan!.card_customer)
          .reduce((sum, taken) => sum + taken.amountPence, 0),
        ...(charge
          ? {
              effect: {
                state: charge.state,
                submissions: charge.submissions,
                creates: seen.creates,
                reads: seen.reads,
                onBensQueue: unpaid.length > 0,
                providerRef: charge.provider_reference ? ('set' as const) : ('null' as const),
              },
            }
          : {}),
      };
    },
  };
}

const cases = loadV1Journeys().journeys.filter(
  (journey) => journey.fixture === 'effect-keys' || journey.fixture === 'night-effects',
);

it('has the Revision 15 C42 and F42-emergency cases to play', () => {
  expect(cases.map((journey) => journey.id).sort()).toEqual([
    'r15-c42-five-obligations',
    'r15-f42-emergency-after-applied',
    'r15-f42-emergency-before-submit',
  ]);
});

it.each(cases.map((journey) => ({ id: journey.id, journey })))(
  'plays the Revision 15 case $id through the API and the worker',
  async ({ journey }) => {
    const report = await playJourney(journey.fixture === 'effect-keys' ? effectDoor() : nightDoor(), journey);
    expect(report.pending).toBeNull();
    expect(report.failures).toEqual([]);
  },
  180_000,
);
