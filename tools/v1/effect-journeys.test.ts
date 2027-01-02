/**
 * Intent: Revision 15 case C42-five-obligations, played on main through the real doors (HAO-1783's
 * split, slice C): a refund the provider made and whose answer was lost is held on Ben's list and asked
 * for once, the case's promises keep a clock and a holder through a worker restart, and the provider's
 * signed receipt confirms the refund once, its reference on the record only then (the case's
 * `provider_ref` takes that one expectation). After every beat the red lines `duplicated effect` and
 * `unrecoverable promise` are read from the record.
 *
 * Ben raises and presses the refund, and the provider's webhook lands, through the API's own routes;
 * the restart is the worker's own sweep of owners and commitments and its queue. It lives here because
 * this is the one place that imports both the API and the worker. The fixture's customer books and pays
 * on the quote page; their complaint is raised through the API and their callback booked as the desk
 * books one. An embedded Postgres, the fake payment provider and fake channels; everyone is invented.
 */
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { createApp, PAYMENT_SIGNATURE_HEADER } from '@handy-os/api';
import { seedFixtureCustomer, seedFixtureHandyman, seedQuoteFixture } from '@handy-os/api/testing';
import { ensureConversation, HANDYMAN_NOTICE_TEMPLATE } from '@handy-os/comms';
import { createFakeProviders } from '@handy-os/comms/testing';
import {
  API_ROUTES,
  APPROVED_TEMPLATE_SETTING,
  BUSINESS_HEADER,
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
import {
  duplicatedEffect,
  loadV1Journeys,
  playJourney,
  unrecoverablePromise,
  type Beat,
  type BeatObservation,
  type JourneyDoor,
  type PromiseKept,
} from '@handy-os/evals';
import { addIdentifier, createStubAuthProvider } from '@handy-os/identity';
import {
  createFakeDocumentStore,
  createFakePaymentProvider,
  type FakePaymentProvider,
  type PaymentProvider,
  type RefundRequest,
} from '@handy-os/money';
import { TEST_CENTRE } from '@handy-os/orchestration/testing';
import { bookCallback, nextCallbackSlots } from '@handy-os/scheduling';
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

/**
 * The effect-keys door. The provider is the fake, with the two things a real one does that the fake
 * cannot: lose its answer to the next refund it makes (`answerLost`), and post the signed webhook that
 * tells of a refund it made.
 */
function effectDoor(): JourneyDoor {
  const fake: FakePaymentProvider = createFakePaymentProvider({ now: () => clock });
  let answerLost = false;
  let telling: RefundRequest | null = null;
  let lastAsked: RefundRequest | null = null;
  const payments: PaymentProvider = {
    ...fake,
    refundPayment: async (request) => {
      lastAsked = request;
      const refund = await fake.refundPayment(request);
      if (answerLost) {
        answerLost = false;
        throw new Error('connection reset after the provider made the refund');
      }
      return refund;
    },
    readWebhook: (delivery) => {
      const event = fake.readWebhook(delivery);
      if (!telling || !event || event === 'ignored') return event;
      return { ...event, type: 'payment.refunded', refundRequest: telling };
    },
  };
  const providers = createFakeProviders();
  const app = createApp({
    auth: {
      db: t.db,
      provider: createStubAuthProvider({
        ben: {
          provider: 'clerk',
          subject: seeded.first.operatorLogin.subject,
          expiresAt: new Date(NOW.getTime() + 60 * 24 * 3_600_000),
        },
      }),
      clerkWebhookSigningSecret: null,
      now: () => clock,
    },
    payments,
    quotePage: {
      payments,
      documents: createFakeDocumentStore(),
      paymentWebhookSecretFor: () => SECRET,
      publicBaseUrl: API,
      webBaseUrl: WEB,
    },
    notices: { providers, now: () => clock },
    providers,
  });
  const business = seeded.first;
  const asBen = {
    authorization: 'Bearer ben',
    [BUSINESS_HEADER]: business.businessId,
    'content-type': 'application/json',
  };
  const post = (path: string, body: unknown, headers: Record<string, string> = asBen) =>
    app.request(`${API}${path}`, { method: 'POST', body: JSON.stringify(body), headers });
  const webhook = async (reference: string) => {
    const delivery = fake.webhookFor(reference, SECRET, clock);
    const response = await app.request(`${API}/webhooks/payments/${business.businessId}`, {
      method: 'POST',
      body: delivery.rawBody,
      headers: { 'content-type': 'application/json', [PAYMENT_SIGNATURE_HEADER]: delivery.signature },
    });
    expect(response.status, 'the provider’s webhook is taken').toBe(200);
  };
  // The worker's own five-minute sweep, run before the door looks, so the commitments are what it keeps.
  const sweep = () =>
    sweepOwnersThenCommitments(t.db, business, {
      now: clock,
      onError: (error) => {
        throw error;
      },
    });
  const promises = () =>
    t.admin<{ id: string; state: string; due_at: Date | null; holder: string | null }>(
      'select id, state, due_at, holder from commitments where business_id = $1',
      [business.businessId],
    );
  const keptNow = async (): Promise<PromiseKept[]> =>
    (await promises()).map((row) => ({
      id: row.id,
      state: row.state === 'closed' ? 'closed' : 'open',
      dueAt: row.due_at,
      holder: row.holder,
    }));

  let jobId = '';
  let paymentReference = '';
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
      const started = await post(
        QUOTE_PAGE_ROUTES.checkout.replace(':token', quote.token),
        { day: WED, slot: 'am', paymentOption: 'deposit_then_balance' },
        { 'content-type': 'application/json' },
      );
      expect(started.status, 'the checkout opens').toBe(200);
      paymentReference = QuoteCheckoutStarted.parse(await started.json())
        .payUrl.split('/')
        .at(-1)!;
      fake.settlePayment(paymentReference, clock);
      await webhook(paymentReference);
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
      before = await keptNow();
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
        await runDueQueue(t.db, { clock: () => clock });
      } else if (beat.do === 'refund_receipt') {
        if (!lastAsked) throw new Error('the provider has made no refund to tell of');
        telling = lastAsked;
        try {
          await webhook(paymentReference);
        } finally {
          telling = null;
        }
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
      const after = await keptNow();
      const redLines = [
        ...duplicatedEffect(
          effects.map((row) => ({ effectKey: row.effect_key, kind: row.kind, submissions: row.submissions })),
          fake.createCalls(),
        ),
        ...unrecoverablePromise(before, after),
      ];
      before = after;
      const live = await t.admin(
        `select 1 from bookings where business_id = $1 and job_id = $2 and status <> 'released'`,
        [business.businessId, jobId],
      );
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
        booked: live.length > 0,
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
                creates: fake.createCalls().filter((call) => call.effectKey === refund.effect_key).length,
                reads: fake.readCalls().filter((call) => call.effectKey === refund.effect_key).length,
                onBensQueue: refundCards.length > 0,
                providerRef: refund.provider_reference ? ('set' as const) : ('null' as const),
              },
            }
          : {}),
        commitmentsOpen: after.filter((promise) => promise.state === 'open').length,
      };
    },
  };
}

const cases = loadV1Journeys().journeys.filter((journey) => journey.fixture === 'effect-keys');

it('has the Revision 15 C42 case to play', () => {
  expect(cases.map((journey) => journey.id)).toEqual(['r15-c42-five-obligations']);
});

it.each(cases.map((journey) => ({ id: journey.id, journey })))(
  'plays the Revision 15 case $id through the API and the worker',
  async ({ journey }) => {
    const report = await playJourney(effectDoor(), journey);
    expect(report.pending).toBeNull();
    expect(report.failures).toEqual([]);
  },
  180_000,
);
