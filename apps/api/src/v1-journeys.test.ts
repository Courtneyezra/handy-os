/** V1 customer journeys through the real quote routes and job services, with fake providers only. */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import {
  notifyCustomerOfHandyman,
  sendMessage,
  sendPicksAlert,
  sendPicksCustomerNotice,
} from '@handy-os/comms';
import { createFakeProviders } from '@handy-os/comms/testing';
import {
  API_ROUTES,
  BUSINESS_HEADER,
  HandymanWorkView,
  HandymanStatementsView,
  JobPayView,
  DeskJobMoneyView,
  DeskPayoutRunsView,
  DeskPayoutsView,
  partyActor,
  systemActor,
  FeedView,
  QUOTE_PAGE_ROUTES,
  QuoteCheckoutStarted,
  QuotePageView,
  QuotePicksView,
  type PicksCustomerNoticeKind,
} from '@handy-os/contracts';
import { appendEvent, schema, withBusiness, writeSetting } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type TestDatabase,
  type SeededBusiness,
} from '@handy-os/db/testing';
import {
  loadV1Journeys,
  playJourney,
  JOURNEY_MEDIA_DIR,
  type JourneyDoor,
  type BeatObservation,
} from '@handy-os/evals';
import { createStubAuthProvider, linkLogin, recordOptOut } from '@handy-os/identity';
import {
  acceptContractorAgreement,
  completeJob as presentBalance,
  createFakeDocumentStore,
  createFakePaymentProvider,
  createRecordedBankProvider,
  jobsRecordedOnProperty,
  readBankRecording,
  runInvoiceReminder,
  runWeeklyPayouts,
  type BalanceNotice,
  setContractorTaxProfile,
  setMoneySetting,
  setPayoutRecipient,
} from '@handy-os/money';
import {
  choosePicksAlerts,
  confirmJobFile,
  memoryObjectStore,
  postJobToFeed,
  prepareJobFile,
  recordFoundPrice,
  reportProgress,
  setContractorProfile,
  raiseIfNothingToBook,
  vetHandyman,
} from '@handy-os/orchestration';
import { customerSaidYes } from '@handy-os/orchestration/testing';
import { judgeInstantPrice, retryApprovedQuoteLink } from '@handy-os/quoting';
import { addDays, setTypedDay, ukDay } from '@handy-os/scheduling';
import { and, eq } from 'drizzle-orm';
import { createApp } from './app';
import { seedFixtureHandyman, seedQuoteFixture, type QuoteFixture } from './quote-fixtures';
import { createQuotePageRoutes, PAYMENT_SIGNATURE_HEADER } from './quote-page';

const API = 'https://api.handy.example.invalid';
const NOW = new Date('2026-10-06T10:00:00Z');
const SECRET = 'v1_test_only_webhook_secret';
const BY = systemActor('v1-journey');
let t: TestDatabase;
let business: SeededBusiness;
let otherBusiness: SeededBusiness;
beforeAll(async () => {
  // Booking re-walks also read Date: keep them on the quote door's October clock.
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  t = await createTestDatabase();
  const seeded = await seedTestBusinesses(t.db);
  business = seeded.first;
  otherBusiness = seeded.second;
}, 120_000);
afterAll(async () => {
  try {
    await t?.close();
  } finally {
    vi.useRealTimers();
  }
});

/** What this door reads back: the customer's messages and their quote page. Any other checkpoint is refused. */
const OBSERVED = new Set<string>([
  'id',
  'title',
  'judge',
  'rulings',
  'replied',
  'channel',
  'asksQuestion',
  'maxQuestions',
  'says',
  'saysAny',
  'neverSays',
  'noPrice',
  'notDoubleSent',
  'hasQuoteLink',
  'quote',
  'booked',
  'handymanPay',
  'payoutRun',
  'deductionStatement',
  'priceShown',
  'namedOffers',
  'heldBy',
  'payShareOf',
  'refusedWithReason',
]);

const IDS = [
  'balance-invoice-close-recorded-on-property',
  'booking-from-handyman-diary',
  'completion-to-manual-bank-transfer',
  'deduction-statement-issued',
  'invoice-under-stop',
  'progress-tracked-to-completion-with-photos',
  'quote-to-booking',
  'scope-change-mid-job-requote-reapprove',
  'weekly-payout-run-reconciles-to-ledger',
];
const DAY = 86_400_000;
/** The journeys the week's run pays: the bank is the recorded fake, and the handyman is known to it. */
const PAYOUT_RUN_IDS = new Set(['deduction-statement-issued', 'weekly-payout-run-reconciles-to-ledger']);

/** Queue work this door has run, across its journeys: each piece once, as the worker runs it. */
const ran = new Set<string>();

it('plays the V1 payment, diary, visit, extra-work and close journeys through the quote door under customer picks', async () => {
  const loaded = loadV1Journeys();
  expect(loaded.problems).toEqual([]);
  const journeys = loaded.journeys.filter((journey) => journey.fixture === 'quote-page');
  expect(journeys.map((journey) => journey.id).sort()).toEqual(IDS);
  const providers = createFakeProviders();
  /** The door's clock. Fixed at NOW until a journey's `clock` beat moves it; the payout run moves it to a fresh run day. */
  let clock = NOW;
  const payments = createFakePaymentProvider({ now: () => clock });
  const documents = createFakeDocumentStore();
  for (const journey of journeys) {
    clock = NOW;
    const bank = createRecordedBankProvider(readBankRecording('weekly-run'), { now: () => clock });
    let runsAtStart = 0;
    const store = memoryObjectStore();
    const notices = { providers, now: () => NOW };
    let app: ReturnType<typeof createApp>;
    const routes = createQuotePageRoutes({
      db: t.db,
      payments,
      documents,
      photos: store,
      notices,
      paymentWebhookSecretFor: () => SECRET,
      publicBaseUrl: API,
      webBaseUrl: 'https://app.handy.example.invalid',
      now: () => NOW,
    });
    let fixture: QuoteFixture;
    let handyman: string;
    let extraWorkId: string | null = null;
    let invoiceId: string | null = null;
    let balanceReference: string | null = null;
    let receiptDocumentId: string | null = null;
    let receiptRepaid = false;
    const commandPath = (key: keyof typeof API_ROUTES) =>
      API_ROUTES[key].path.replace(':jobId', fixture.jobId);
    const ask = (
      key: keyof typeof API_ROUTES,
      as = 'handyman',
      body?: unknown,
      inBusiness = business.businessId,
    ) =>
      app.request(`${API}${commandPath(key)}`, {
        method: body === undefined ? 'GET' : 'POST',
        headers: {
          authorization: `Bearer ${as}`,
          [BUSINESS_HEADER]: inBusiness,
          'content-type': 'application/json',
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    const readPay = async () => {
      const response = await ask('jobPay');
      expect(response.status).toBe(200);
      return JobPayView.parse(await response.json());
    };
    const readDesk = async () => {
      const response = await ask('deskJobMoney', 'operator');
      expect(response.status).toBe(200);
      return DeskJobMoneyView.parse(await response.json());
    };
    const readQueue = async (inBusiness = business.businessId) => {
      const response = await ask('deskPayouts', 'operator', undefined, inBusiness);
      expect(response.status).toBe(200);
      return DeskPayoutsView.parse(await response.json()).jobs;
    };
    const readRuns = async () => {
      const response = await ask('deskPayoutRuns', 'operator');
      expect(response.status).toBe(200);
      return DeskPayoutRunsView.parse(await response.json());
    };
    const readStatements = async () => {
      const response = await ask('handymanStatements');
      expect(response.status).toBe(200);
      return HandymanStatementsView.parse(await response.json());
    };
    const photoIds: string[] = [];
    const path = (route: keyof typeof QUOTE_PAGE_ROUTES) =>
      QUOTE_PAGE_ROUTES[route].replace(':token', fixture.token);
    const post = (address: string, body: unknown) =>
      routes(
        new Request(`${API}${address}`, {
          method: 'POST',
          body: JSON.stringify(body),
          headers: { 'content-type': 'application/json' },
        }),
      );
    const page = async () => {
      const response = await routes(new Request(`${API}${path('view')}`));
      expect(response.status).toBe(200);
      return QuotePageView.parse(await response.json());
    };
    const deliver = async (outbound: BalanceNotice[]) => {
      for (const notice of outbound) {
        const sent = await sendMessage(
          t.db,
          business,
          {
            preparedThrough: notice.preparedThrough,
            sender: notice.sender,
            approver: systemActor(notice.sender === 'system.invoice' ? 'invoice' : 'invoice_reminder'),
            channel: notice.channel,
            toPartyId: notice.toPartyId,
            body: notice.body,
            subject: notice.subject,
            jobId: notice.jobId,
            idempotencyKey: notice.idempotencyKey,
          },
          notices,
        );
        if (notice.channel === 'email') expect(sent, journey.id).toMatchObject({ outcome: 'sent' });
      }
    };
    const paperwork = async (agreement = false) =>
      withBusiness(t.db, business, async (scope) => {
        if (agreement)
          await acceptContractorAgreement(scope, {
            partyId: handyman,
            by: partyActor(handyman),
            acceptedAt: NOW,
          });
        else
          await setContractorTaxProfile(scope, {
            partyId: handyman,
            legalName: 'Sam Sample',
            address: { line1: '1 Example Lane', town: 'Nottingham', postcode: 'NG1 1AA' },
            cisStatus: 'registered_net',
            cisVerificationReference: 'V0000000000',
            cisVerifiedAt: NOW,
            utr: '0000000000',
            by: BY,
          });
      });
    const share = async (value: number) =>
      withBusiness(t.db, business, async (scope) => {
        const key = 'pricing.handyman_labour_share_percent';
        await writeSetting(scope, { key, value, by: BY });
      });
    /** The worker's turn for this job: its due queue work, each piece once, as the worker runs it. */
    const runQueue = async () => {
      for (let round = 0; round < 5; round += 1) {
        const due = await t.admin<{ id: string; type: string; payload: Record<string, string> }>(
          `select id, type, payload from queue.jobs where business_id = $1 and run_at <= $2 order by run_at, created_at`,
          [business.businessId, clock],
        );
        const fresh = due.filter((work) => !ran.has(work.id) && work.payload.jobId === fixture.jobId);
        const assigned = due.filter(
          (work) => !ran.has(work.id) && work.type === 'customer.handyman_assigned',
        );
        if (!fresh.length && !assigned.length) return;
        for (const work of [...fresh, ...assigned]) {
          ran.add(work.id);
          const p = work.payload;
          const deps = { providers, now: () => clock };
          switch (work.type) {
            case 'quote.send_link':
              await retryApprovedQuoteLink(t.db, business, {
                jobId: p.jobId!,
                quoteId: p.quoteId!,
                versionId: p.versionId!,
                providers,
                now: clock,
                publicSiteOrigin: 'https://quotes.example.invalid',
              });
              break;
            case 'feed.post_job':
              await withBusiness(t.db, business, async (scope) => {
                if ((await postJobToFeed(scope, p.jobId!, clock)) === 'posted')
                  await raiseIfNothingToBook(scope, p.jobId!, clock);
              });
              break;
            case 'picks.alert': {
              const input = {
                jobId: p.jobId!,
                kind: p.kind as 'claimable',
                subjectId: p.subjectId!,
              };
              const chosen = await withBusiness(t.db, business, (scope) =>
                choosePicksAlerts(scope, input, clock),
              );
              for (const alert of chosen) await sendPicksAlert(t.db, business, alert.alertId, deps);
              break;
            }
            case 'picks.tell_customer':
              await sendPicksCustomerNotice(
                t.db,
                business,
                {
                  jobId: p.jobId!,
                  kind: p.kind as PicksCustomerNoticeKind,
                  subjectId: p.subjectId!,
                },
                deps,
              );
              break;
            case 'customer.handyman_assigned':
              await notifyCustomerOfHandyman(t.db, business, p.assignmentId!, deps);
              break;
            default:
              break;
          }
        }
      }
    };
    const picks = async () => {
      const response = await routes(new Request(`${API}${path('picks')}`));
      expect(response.status).toBe(200);
      return QuotePicksView.parse(await response.json());
    };
    const pay = async (started: Response) => {
      expect([started.status, started.status === 200 ? null : await started.clone().json()]).toEqual([
        200,
        null,
      ]);
      const { payUrl } = QuoteCheckoutStarted.parse(await started.json());
      const reference = payUrl.split('/').at(-1)!;
      payments.settlePayment(reference, clock);
      const delivery = payments.webhookFor(reference, SECRET, clock);
      const settled = await routes(
        new Request(`${API}/webhooks/payments/${business.businessId}`, {
          method: 'POST',
          body: delivery.rawBody,
          headers: { [PAYMENT_SIGNATURE_HEADER]: delivery.signature },
        }),
      );
      expect(settled.status).toBe(200);
    };
    const postId = async () => {
      const [row] = await t.admin<{ id: string }>(
        'select id from feed_posts where business_id = $1 and job_id = $2',
        [business.businessId, fixture.jobId],
      );
      expect(row, 'the job has its Feed post').toBeDefined();
      return row!.id;
    };
    const feedSees = async () => {
      const response = await ask('feed');
      expect(response.status).toBe(200);
      return FeedView.parse(await response.json());
    };
    const refused = async (response: Response) => {
      if (response.ok) return false;
      expect([409, 422]).toContain(response.status);
      expect((await response.json()) as { error: string }).toMatchObject({ error: expect.any(String) });
      return true;
    };
    /** Who holds the job, as a first name; whoever does is paid his share of Handy's price. */
    const holder = async () => {
      const [lead] = await t.admin<{ party: string }>(
        `select contractor_party_id as party from assignments where business_id = $1 and job_id = $2 and role = 'lead' and released_at is null`,
        [business.businessId, fixture.jobId],
      );
      if (!lead) return { heldBy: null, payShareOf: null };
      return {
        heldBy: lead.party === handyman ? 'Sam' : 'someone else',
        payShareOf: 'handy_price' as const,
      };
    };
    let lastRefused: boolean | undefined;
    const door: JourneyDoor = {
      prepare: async () => {
        for (const stage of journey.stages)
          for (const beat of stage.beats)
            for (const checkpoint of beat.checkpoints ?? []) {
              const unobserved = Object.keys(checkpoint).filter((key) => !OBSERVED.has(key));
              if (unobserved.length)
                throw new Error(`the quote door cannot observe ${unobserved.join(', ')} in ${journey.id}`);
            }
        handyman = await seedFixtureHandyman(t.db, business, 'Sam Sample', NOW);
        await withBusiness(t.db, business, async (scope) => {
          const [property] = await scope.tx
            .select({ latitude: schema.properties.latitude, longitude: schema.properties.longitude })
            .from(schema.properties)
            .where(
              and(
                eq(schema.properties.businessId, scope.businessId),
                eq(schema.properties.id, business.propertyId),
              ),
            );
          // Sam is approved by Ben, insured, does the job's trades and lives round it: the price
          // goes to her only when someone can take the job.
          await setContractorProfile(
            scope,
            {
              partyId: handyman,
              skills: ['plumbing', 'shelving', 'plumbing_minor', 'silicone_sealant'],
              radiusMiles: 10,
              base:
                property?.latitude != null && property.longitude != null
                  ? { latitude: property.latitude, longitude: property.longitude }
                  : null,
              by: BY,
            },
            new Date(NOW.getTime() + 60_000),
          );
          await vetHandyman(
            scope,
            { partyId: handyman, approved: true, insuredUntil: '2027-11-01', by: BY },
            NOW,
          );
        });
        // Customer picks: nobody holds the job; Handy's price goes out with no handyman approving it.
        fixture = await seedQuoteFixture(t.db, business, { handyman, lead: false });
        await withBusiness(t.db, business, async (scope) => {
          await judgeInstantPrice(scope, {
            quoteId: fixture.quoteId,
            jobId: fixture.jobId,
            scopeVersion: 1,
            modelConfident: true,
            note: null,
            lineConfidences: [0.95, 0.95],
            openQuestionImpacts: [],
            by: BY,
            attemptKey: `v1-quote-door:${fixture.jobId}`,
            now: NOW,
          });
        });
        await withBusiness(t.db, business, async (scope) => {
          await linkLogin(scope, { partyId: handyman, provider: 'clerk', subject: handyman, by: BY });
          await linkLogin(scope, {
            partyId: business.parties.contractor,
            provider: 'clerk',
            subject: 'other_handyman',
            by: BY,
          });
        });
        app = createApp({
          auth: {
            db: t.db,
            provider: createStubAuthProvider({
              handyman: {
                provider: 'clerk',
                subject: handyman,
                expiresAt: new Date(NOW.getTime() + 400 * DAY),
              },
              other: {
                provider: 'clerk',
                subject: 'other_handyman',
                expiresAt: new Date(NOW.getTime() + 400 * DAY),
              },
              operator: {
                provider: 'clerk',
                subject: 'user_seedoperator',
                expiresAt: new Date(NOW.getTime() + 400 * DAY),
              },
            }),
            clerkWebhookSigningSecret: null,
            now: () => clock,
          },
          photos: store,
          notices,
          quotePage: {
            payments,
            documents,
            paymentWebhookSecretFor: () => SECRET,
            publicBaseUrl: API,
            webBaseUrl: 'https://app.handy.example.invalid',
          },
        });
        await withBusiness(t.db, business, async (scope) => {
          await setTypedDay(scope, { partyId: handyman, day: '2026-10-07', isAvailable: false, by: BY }, NOW);
          if (journey.id !== 'completion-to-manual-bank-transfer') {
            await setContractorTaxProfile(scope, {
              partyId: handyman,
              legalName: 'Sam Sample',
              address: { line1: '1 Example Lane', town: 'Nottingham', postcode: 'NG1 1AA' },
              cisStatus: 'registered_net',
              cisVerificationReference: 'V0000000000',
              cisVerifiedAt: NOW,
              utr: '0000000000',
              by: BY,
            });
            await acceptContractorAgreement(scope, {
              partyId: handyman,
              by: partyActor(handyman),
              acceptedAt: NOW,
            });
          }
          await setMoneySetting(scope, 'cis.employer_reference', '000/XX00000', BY);
          if (PAYOUT_RUN_IDS.has(journey.id)) {
            await setPayoutRecipient(scope, {
              partyId: handyman,
              provider: bank.name,
              recipientReference: 'cp_sam_sample_0001',
              by: BY,
            });
            // The seeded handyman's own due payout goes with the first run too; the bank knows him.
            await setPayoutRecipient(scope, {
              partyId: business.parties.contractor,
              provider: bank.name,
              recipientReference: 'cp_test_handyman_0003',
              by: BY,
            });
          }
        });
        runsAtStart = (await readRuns()).runs.length;
        // The price link goes, and the job posts to the Feed: the worker's first turn.
        await runQueue();
      },
      play: async (beat) => {
        const smsAt = providers.messaging.sent.length;
        const emailAt = providers.email.sent.length;
        switch (beat.do) {
          case 'book': {
            if ('with' in beat && beat.with) throw new Error('there is no named offer to book');
            const view = await picks();
            expect(view.instant, journey.id).not.toBeNull();
            // Sam's day off is not offered.
            expect(view.instant!.days.some((day) => day.day === '2026-10-07')).toBe(false);
            const earliest = addDays(ukDay(NOW), beat.daysAhead ?? 0);
            const choice = view.instant!.days.find((day) => day.day >= earliest);
            expect(choice, journey.id).toBeDefined();
            await pay(
              await post(path('bookInstant'), {
                day: choice!.day,
                slot: choice!.slots[0],
                paymentOption: 'deposit_then_balance',
              }),
            );
            await runQueue();
            break;
          }
          case 'handyman_claim': {
            const response = await app.request(
              `${API}${API_ROUTES.feedClaim.path.replace(':postId', await postId())}`,
              {
                method: 'POST',
                headers: {
                  authorization: 'Bearer handyman',
                  [BUSINESS_HEADER]: business.businessId,
                  'content-type': 'application/json',
                },
                body: '{}',
              },
            );
            lastRefused = await refused(response);
            await runQueue();
            // He sees it on his Feed as his.
            const post = (await feedSees()).posts.find((p) => p.picks?.jobId === fixture.jobId);
            if (!lastRefused) expect(post?.picks?.state, journey.id).toBe('claimed');
            break;
          }
          case 'handyman_progress': {
            const input = { jobId: fixture.jobId, byPartyId: handyman };
            if (beat.step === 'on_my_way' || beat.step === 'arrived') {
              if (beat.step === 'arrived')
                await customerSaidYes(t.db, business, fixture.jobId, new Date('2026-10-06T10:00:00Z'));
              await reportProgress(t.db, business, { ...input, step: beat.step }, notices);
            } else if (beat.step === 'photo') {
              const tasks = await t.admin<{ id: string }>(
                'select id from tasks where business_id = $1 and job_id = $2',
                [business.businessId, fixture.jobId],
              );
              const bytes = readFileSync(`${JOURNEY_MEDIA_DIR}/dripping-tap.jpg`);
              for (const taskId of tasks.length ? tasks.map((task) => task.id) : [null]) {
                for (const phase of ['before', 'after'] as const) {
                  const prepared = await prepareJobFile(
                    t.db,
                    business,
                    {
                      ...input,
                      kind: phase,
                      taskId,
                      contentType: 'image/jpeg',
                      byteLength: bytes.byteLength,
                      sha256: createHash('sha256').update(bytes).digest('hex'),
                    },
                    store,
                  );
                  if ('durability' in prepared) throw new Error('the photo was already filed');
                  const token = prepared.url.slice('/object-uploads/'.length);
                  expect(await store.receive(token, bytes, 'image/jpeg')).toBe(true);
                  const photo = await confirmJobFile(
                    t.db,
                    business,
                    { ...input, documentId: prepared.documentId },
                    store,
                  );
                  photoIds.push(photo.documentId);
                }
              }
              if (journey.id === 'completion-to-manual-bank-transfer') {
                const receipt = await prepareJobFile(
                  t.db,
                  business,
                  {
                    ...input,
                    kind: 'receipt',
                    taskId: null,
                    contentType: 'image/jpeg',
                    byteLength: bytes.byteLength,
                    sha256: createHash('sha256').update(bytes).digest('hex'),
                  },
                  store,
                );
                if ('durability' in receipt) throw new Error('the receipt was already filed');
                expect(
                  await store.receive(receipt.url.slice('/object-uploads/'.length), bytes, 'image/jpeg'),
                ).toBe(true);
                await confirmJobFile(t.db, business, { ...input, documentId: receipt.documentId }, store);
                receiptDocumentId = receipt.documentId;
                const filed = await ask('jobReceipt', 'handyman', {
                  documentId: receiptDocumentId,
                  name: 'Example plugs',
                  quantity: 3,
                  receiptUnitPence: 200,
                });
                expect(filed.status).toBe(200);
                // Within what the quote allowed for materials it is repaid with no check of Ben's.
                receiptRepaid = API_ROUTES.jobReceipt.response.parse(await filed.json()).outcome === 'repaid';
              }
            } else {
              if (journey.id === 'invoice-under-stop')
                await withBusiness(t.db, business, (scope) =>
                  recordOptOut(scope, {
                    identifierId: business.customerPhoneIdentifierId,
                    partyId: business.parties.customer,
                    scope: 'marketing',
                    by: BY,
                  }),
                );
              const completion = { verdict: 'happy', nothingToReport: true };
              const response = await ask('jobComplete', 'handyman', completion);
              expect([response.status, await response.json()]).toEqual([
                200,
                expect.objectContaining({ step: 'complete' }),
              ]);
              // Both parties now confirm independently before the balance is presented.
              if (receiptDocumentId) {
                const checked = await app.request(
                  `${API}${API_ROUTES.resolveException.path.replace(':exceptionId', encodeURIComponent(`receipt_to_check:${receiptDocumentId}`))}`,
                  {
                    method: 'POST',
                    body: JSON.stringify({ resolution: 'checked' }),
                    headers: {
                      authorization: 'Bearer operator',
                      [BUSINESS_HEADER]: business.businessId,
                      'content-type': 'application/json',
                    },
                  },
                );
                // An overspend is Ben's to check; a receipt within the quote has no open card to close.
                expect(checked.status).toBe(receiptRepaid ? 404 : 200);
              }
              const confirmed = await post(path('completion'), { verdict: 'happy' });
              expect(confirmed.status).toBe(200);
              expect(QuotePageView.parse(await confirmed.json()).completion?.status).toBe('passed');
              const balance = await readDesk();
              expect(balance.customerPaid).toBe(false);
              const row = await t.admin<{ id: string; balance_provider_reference: string }>(
                'select id, balance_provider_reference from invoices where business_id = $1 and job_id = $2',
                [business.businessId, fixture.jobId],
              );
              invoiceId = row[0]!.id;
              balanceReference = row[0]!.balance_provider_reference;
              expect(balanceReference).toBeTruthy();
              if (journey.id === 'completion-to-manual-bank-transfer') {
                const attempts = providers.email.sent.length;
                expect((await ask('jobComplete', 'handyman', completion)).status).toBe(200);
                expect(providers.email.sent.length).toBe(attempts);
                expect((await ask('signOffJob', 'operator', {})).status).toBe(422);
                expect((await ask('signOffJob', 'handyman', {})).status).toBe(403);
                expect((await ask('signOffJob', 'operator', {}, otherBusiness.businessId)).status).toBe(404);
                expect((await ask('jobPay', 'other')).status).toBe(404);
                expect((await ask('deskJobMoney', 'handyman')).status).toBe(403);
                expect((await ask('deskPayouts', 'handyman')).status).toBe(403);
                expect(
                  (await readQueue()).find((job) => job.jobId === fixture.jobId)?.money.blockers,
                ).toContain('balance_unpaid');
                expect(
                  (await readQueue(otherBusiness.businessId)).some((job) => job.jobId === fixture.jobId),
                ).toBe(false);
                expect(
                  (
                    await ask('recordManualPayout', 'operator', {
                      reference: 'EARLY',
                      paidOn: '2026-10-06',
                      amountPence: 5000,
                      verified: true,
                    })
                  ).status,
                ).toBe(422);
                const invoices = await t.admin(
                  'select id from invoices where business_id = $1 and job_id = $2',
                  [business.businessId, fixture.jobId],
                );
                expect(invoices).toHaveLength(1);
                const queued = await t.admin(
                  'select id from queue.jobs where business_id = $1 and dedupe_key = $2',
                  [business.businessId, `invoice.present:${fixture.jobId}`],
                );
                expect(queued).toHaveLength(1);

                // His agreed pay is the same on every screen, but nothing is owed until sign-off makes a payout,
                // and the unpaid balance holds that back (HAO-1274: agreed, owed and paid stay separate).
                const work = HandymanWorkView.parse(await (await ask('handymanWork')).json());
                const pay = work.completed?.find((job) => job.jobId === fixture.jobId)?.pay;
                expect(pay?.approvedPayPence).toBe((await readPay()).approvedPayPence);
                expect(pay?.owedPence).toBe(0);
              }
              expect((await page()).visit).toBe('done');
              const photos = await t.admin<{ id: string }>(
                "select id from documents where business_id = $1 and job_id = $2 and kind in ('before', 'after')",
                [business.businessId, fixture.jobId],
              );
              expect(photos.map((photo) => photo.id).sort()).toEqual([...photoIds].sort());
              expect(photoIds.length).toBeGreaterThan(0);
            }
            break;
          }
          case 'handyman_extra': {
            // Stand-in bytes under a video's type: the reading of it is proved in apps/worker.
            const footage = Buffer.from('synthetic video of a hole behind a unit');
            const video = await prepareJobFile(
              t.db,
              business,
              {
                jobId: fixture.jobId,
                byPartyId: handyman,
                kind: 'extra_work_video',
                taskId: null,
                contentType: 'video/mp4',
                byteLength: footage.byteLength,
                sha256: createHash('sha256').update(footage).digest('hex'),
              },
              store,
            );
            if ('durability' in video) throw new Error('the video was already filed');
            expect(
              await store.receive(video.url.slice('/object-uploads/'.length), footage, 'video/mp4'),
            ).toBe(true);
            await confirmJobFile(
              t.db,
              business,
              { jobId: fixture.jobId, byPartyId: handyman, documentId: video.documentId },
              store,
            );
            const found = await ask('jobExtraWork', 'handyman', {
              videoId: video.documentId,
              description: 'There is a hole behind the unit that needs boarding over',
            });
            expect(found.status, `${journey.id}: ${await found.clone().text()}`).toBe(200);
            extraWorkId = ((await found.json()) as { extraWorkId: string }).extraWorkId;
            // The worker's pricing run is proved in apps/worker; here its draft goes to the price writer.
            await recordFoundPrice(
              t.db,
              business,
              {
                extraWorkId,
                round: 0,
                lines: [
                  {
                    lineKey: 'drafted',
                    description: 'Board over the hole',
                    category: 'general_fixing',
                    minutes: 20,
                    materials: [],
                    confidence: 0.9,
                    assumptions: [],
                  },
                ],
              },
              NOW,
            );
            // Captain's ask (video for the record and the customer): nothing is theirs to watch before
            // they are asked, then the video plays behind their own link, and stays on the record.
            const watch = `${API}${path('customerMedia').replace(':documentId', video.documentId)}`;
            expect((await app.request(watch)).status).toBe(404);
            expect((await page()).extraWork).toBeNull();
            const sent = await ask('jobExtraWorkSend', 'handyman', { extraWorkId });
            expect(sent.status, `${journey.id}: ${await sent.clone().text()}`).toBe(200);
            expect((await page()).extraWork).toMatchObject({ extraWorkId, videoUrl: watch });
            expect((await app.request(watch)).status).toBe(302);
            break;
          }
          case 'accept': {
            expect(extraWorkId).not.toBeNull();
            const before = await page();
            const response = await post(path('acceptExtraWork'), { extraWorkId });
            expect(response.status, `${journey.id}: ${await response.clone().text()}`).toBe(200);
            const after = await page();
            expect(after.extraWork).toBeNull();
            expect(after.extraWorkRecord).toMatchObject([
              { extraWorkId, outcome: 'accepted', videoUrl: before.extraWork!.videoUrl },
            ]);
            expect((await app.request(before.extraWork!.videoUrl!)).status).toBe(302);
            expect(after.quote?.totalPence).toBe(before.extraWork?.totalPence);
            expect(after.quote?.totalPence).toBeGreaterThan(before.quote!.totalPence);
            break;
          }
          case 'run': {
            await runQueue();
            const [job] = await t.admin<{ stage: string }>(
              'select stage from jobs where business_id = $1 and id = $2',
              [business.businessId, fixture.jobId],
            );
            // Before the visit the worker's turn is all a run is; after it, the balance is presented.
            if (!['done', 'closed'].includes(job!.stage)) break;
            if (journey.id === 'invoice-under-stop') {
              await withBusiness(t.db, business, (scope) =>
                recordOptOut(scope, {
                  identifierId: business.customerPhoneIdentifierId,
                  partyId: business.parties.customer,
                  scope: 'marketing',
                  by: BY,
                }),
              );
            }
            const presented = await presentBalance(
              t.db,
              business,
              { jobId: fixture.jobId, by: BY },
              {
                provider: payments,
                pdf: { documents, publicBaseUrl: API },
                at: NOW,
                deliver,
              },
            );
            invoiceId = presented.invoiceId;
            balanceReference = presented.providerReference;
            expect(presented.payUrl).not.toBeNull();
            if (journey.id === 'invoice-under-stop') {
              const remindersAt = providers.email.sent.length;
              for (const step of [7, 14, 21] as const) {
                const reminder = await runInvoiceReminder(
                  t.db,
                  business,
                  { invoiceId, step, now: new Date(NOW.getTime() + step * 86_400_000) },
                  { deliver },
                );
                expect(reminder).toEqual({ sent: 1, skipped: null });
              }
              expect(providers.messaging.sent.slice(smsAt)).toEqual([]);
              expect(providers.email.sent.slice(remindersAt)).toHaveLength(3);
              break;
            }
            break;
          }
          case 'pay_balance': {
            // A failed payment is played by the worker's door, on its balance-due fixture.
            if (beat.fails) throw new Error('the quote door does not play a failed balance payment');
            expect(balanceReference).not.toBeNull();
            payments.settlePayment(balanceReference!, NOW);
            const delivery = payments.webhookFor(balanceReference!, SECRET, NOW);
            for (let retry = 0; retry < 2; retry++) {
              const response = await app.request(`${API}/webhooks/payments/${business.businessId}`, {
                method: 'POST',
                body: delivery.rawBody,
                headers: { [PAYMENT_SIGNATURE_HEADER]: delivery.signature },
              });
              expect(response.status).toBe(200);
            }
            expect((await readDesk()).customerPaid).toBe(true);
            if (journey.id === 'completion-to-manual-bank-transfer') {
              // A completed job already on the property must not need Ben to close it again.
              await withBusiness(t.db, business, async (scope) => {
                await scope.tx
                  .update(schema.jobs)
                  .set({ stage: 'closed', closedAt: NOW })
                  .where(
                    and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, fixture.jobId)),
                  );
                await appendEvent(scope, {
                  type: 'job.stage_changed',
                  actor: BY,
                  subjectId: fixture.jobId,
                  payload: { from: 'done', to: 'closed' },
                  idempotencyKey: `job.stage_changed:${fixture.jobId}:closed`,
                  jobId: fixture.jobId,
                  occurredAt: NOW,
                });
              });
              expect(
                (await readQueue()).find((job) => job.jobId === fixture.jobId)?.money.blockers,
              ).toContain('tax_profile_missing');
            }
            break;
          }
          case 'ben_sign_off': {
            let approvedPay = (await readPay()).approvedPayPence;
            if (journey.id === 'completion-to-manual-bank-transfer') {
              expect((await ask('signOffJob', 'operator', {})).status).toBe(422);
              await paperwork();
              expect((await ask('signOffJob', 'operator', {})).status).toBe(422);
              await paperwork(true);
              expect((await readPay()).materialsPence).toBe(600);
              const ready = (await readQueue()).find((job) => job.jobId === fixture.jobId);
              expect(ready?.money).toMatchObject({ customerPaid: true, materialsPence: 600, blockers: [] });
              approvedPay = (await readPay()).approvedPayPence;
              await share(10);
              expect((await readPay()).approvedPayPence).toBe(approvedPay);
            }
            const response = await ask('signOffJob', 'operator', {});
            expect(response.status).toBe(200);
            const signed = DeskJobMoneyView.parse(await response.json());
            expect(signed.payoutId).toBeTruthy();
            expect(signed.approvedPayPence).toBe(approvedPay);
            expect((await ask('signOffJob', 'operator', {})).status).toBe(200);
            const recorded = await withBusiness(t.db, business, (scope) =>
              jobsRecordedOnProperty(scope, business.propertyId),
            );
            expect(recorded.some((job) => job.jobId === fixture.jobId)).toBe(true);
            break;
          }
          case 'ben_record_transfer': {
            const queued = (await readQueue()).find((job) => job.jobId === fixture.jobId);
            expect(queued?.money.status).toBe('owed');
            const owed = (await readDesk()).owedPence;
            const input = {
              reference: beat.reference,
              paidOn: beat.paidOn,
              amountPence: owed,
              verified: true,
            };
            expect((await ask('recordManualPayout', 'handyman', input)).status).toBe(403);
            expect((await ask('recordManualPayout', 'operator', { ...input, verified: false })).status).toBe(
              400,
            );
            expect(
              (await ask('recordManualPayout', 'operator', { ...input, amountPence: owed + 1 })).status,
            ).toBe(422);
            expect((await ask('recordManualPayout', 'operator', input)).status).toBe(200);
            expect((await ask('recordManualPayout', 'operator', input)).status).toBe(200);
            expect(
              (await ask('recordManualPayout', 'operator', { ...input, reference: 'DIFFERENT' })).status,
            ).toBe(422);
            expect(await readPay()).toMatchObject({ owedPence: 0, paidPence: owed, paidOn: beat.paidOn });
            expect((await readQueue()).some((job) => job.jobId === fixture.jobId)).toBe(false);
            const work = HandymanWorkView.parse(await (await ask('handymanWork')).json());
            expect(work.completed?.find((job) => job.jobId === fixture.jobId)?.pay).toMatchObject({
              owedPence: 0,
              paidPence: owed,
            });
            const posted = await t.admin(
              'select id from ledger_entries where business_id = $1 and job_id = $2 and kind = $3',
              [business.businessId, fixture.jobId, 'contractor_payout_paid'],
            );
            expect(posted).toHaveLength(1);
            await share(50);
            break;
          }
          case 'clock': {
            const ms = (beat.days ?? 0) * DAY + (beat.hours ?? 0) * 3_600_000 + (beat.minutes ?? 0) * 60_000;
            clock = new Date(clock.getTime() + ms);
            break;
          }
          case 'payout_run': {
            // A run is a day's run. The business has had earlier journeys' runs; this one goes on
            // the next free day, as next week's would.
            const finished = new Set(
              (await readRuns()).runs
                .filter((run) => run.status !== 'running')
                .map((run) => run.weekEndingOn),
            );
            while (finished.has(ukDay(clock))) clock = new Date(clock.getTime() + DAY);
            const before = await readPay();
            const report = await runWeeklyPayouts(
              t.db,
              business,
              { weekEndingOn: ukDay(clock), now: clock },
              { provider: bank },
            );
            expect(report.status, journey.id).toBe('reconciled');
            // Other journeys' handymen may be owed and unknown to the bank; this one's is never left out.
            expect(
              report.skipped.filter((skipped) => skipped.partyId === handyman),
              journey.id,
            ).toEqual([]);
            expect(report.failed, journey.id).toEqual([]);
            expect(report.unknown, journey.id).toEqual([]);
            if (before.status === 'owed') {
              const sent = report.sent.find((paid) => paid.partyId === handyman);
              expect(sent, journey.id).toMatchObject({ netPence: before.owedPence, jobId: fixture.jobId });
              expect(bank.requests.find((request) => request.payoutId === sent!.payoutId)).toMatchObject({
                amountPence: before.owedPence,
                recipient: 'cp_sam_sample_0001',
                currency: 'GBP',
              });
              const posted = await t.admin<{ amount_pence: number; account: string }>(
                `select p.amount_pence, p.account from ledger_postings p join ledger_entries e on e.business_id = p.business_id and e.id = p.entry_id
                 where e.business_id = $1 and e.job_id = $2 and e.kind = 'contractor_payout_paid' and p.direction = 'credit'`,
                [business.businessId, fixture.jobId],
              );
              expect(posted).toEqual([{ amount_pence: before.owedPence, account: 'bank' }]);
            }
            break;
          }
          default:
            throw new Error(`the quote door does not play ${beat.do}`);
        }
        const refusedNow = lastRefused;
        lastRefused = undefined;
        const view = await page();
        const shown = await picks();
        const held = await holder();
        const [jobRow] = await t.admin<{ stage: string }>(
          'select stage from jobs where business_id = $1 and id = $2',
          [business.businessId, fixture.jobId],
        );
        const accepted = ['accepted', 'scheduled', 'in_progress', 'done', 'closed'].includes(jobRow!.stage);
        if (view.state === 'expired')
          throw new Error(`the quote door cannot report an expired quote in ${journey.id}`);
        const email = providers.email.sent
          .slice(emailAt)
          .filter((message) => message.to === business.customerEmail);
        const messages = providers.messaging.sent
          .slice(smsAt)
          .filter((message) => message.to.replace('whatsapp:', '') === business.customerPhone);
        const received = [
          ...messages.map((message) => message.body),
          ...email.map((message) => message.text),
        ];
        const hasQuoteLink = received.some((body) => /\/q\//.test(body));
        const runs = PAYOUT_RUN_IDS.has(journey.id) ? (await readRuns()).runs : [];
        const latestRun = runs.length > runsAtStart ? runs[0] : undefined;
        const statements = PAYOUT_RUN_IDS.has(journey.id) ? (await readStatements()).monthly : [];
        return {
          received,
          // His pay is his to read once he holds the job.
          handymanPay:
            held.heldBy !== 'Sam' || (await readPay()).status === 'not_approved'
              ? undefined
              : ((await readPay()).status as 'awaiting_sign_off' | 'owed' | 'paid'),
          payoutRun: latestRun ? (latestRun.status === 'running' ? 'none' : latestRun.status) : 'none',
          deductionStatement: statements.length ? 'issued' : 'none',
          channel: email.length ? 'email' : (messages.at(-1)?.channel ?? null),
          template: null,
          elapsedMs: 0,
          quote: accepted || view.state === 'accepted' ? 'accepted' : view.state !== 'open' ? 'none' : 'sent',
          booked: (view.booking?.days.length ?? 0) > 0 || shown.booked !== null,
          pricePage: {
            offers: shown.instant ? 'instant' : shown.mode === 'guide' ? 'guide' : null,
            namedOffers: [],
            shown: '',
          },
          heldBy: held.heldBy,
          payShareOf: held.payShareOf,
          ...(refusedNow === undefined ? {} : { refusedWithReason: refusedNow }),
          forBen: false,
          notices: [],
          quoteLines: [],
          quoteAmounts: [],
          hasQuoteLink,
          recordedOnJob: false,
        } satisfies BeatObservation;
      },
    };
    const report = await playJourney(door, { ...journey, pending: undefined });
    expect(report.failures, journey.id).toEqual([]);
    expect(journey.pending, `${journey.id} plays green: remove its pending mark`).toBeUndefined();
  }
}, 180_000);
