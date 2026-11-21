/** V1 customer journeys through the real quote routes and job services, with fake providers only. */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { sendMessage } from '@handy-os/comms';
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
  QUOTE_PAGE_ROUTES,
  QuoteCheckoutStarted,
  QuotePageView,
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
  confirmJobFile,
  memoryObjectStore,
  prepareJobFile,
  proposeExtraWork,
  reportProgress,
} from '@handy-os/orchestration';
import { approveOrEditQuote, deliverApprovedQuote, loadQuoteVersion } from '@handy-os/quoting';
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

// Pending under customer picks (21 Nov 2026): the journey is rewritten and this door does not play it yet.
it.skipIf(loadV1Journeys().journeys.some((j) => j.fixture === 'quote-page' && j.pending))(
  'plays the V1 payment, diary, visit, extra-work and close journeys through the quote door',
  async () => {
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
      let linkSeen = false;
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
          fixture = await seedQuoteFixture(t.db, business, { handyman, approve: false });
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
            await setTypedDay(
              scope,
              { partyId: handyman, day: '2026-10-07', isAvailable: false, by: BY },
              NOW,
            );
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
        },
        play: async (beat) => {
          const smsAt = providers.messaging.sent.length;
          const emailAt = providers.email.sent.length;
          switch (beat.do) {
            case 'handyman_approve': {
              const base = await withBusiness(t.db, business, (scope) =>
                loadQuoteVersion(scope, fixture.versionId),
              );
              const edit = beat.lines
                ? {
                    lines: beat.lines.map((change) => {
                      const line = base!.lines.find((line) =>
                        new RegExp(change.line, 'i').test(line.description),
                      );
                      if (!line) throw new Error(`no line matching ${change.line}`);
                      return { lineKey: line.lineKey, minutes: change.minutes };
                    }),
                  }
                : undefined;
              const approved = await approveOrEditQuote(
                t.db,
                business,
                { versionId: fixture.versionId, byPartyId: handyman, edit },
                NOW,
              );
              expect(approved.status).toBe('approved');
              const delivered = await deliverApprovedQuote(t.db, business, {
                publicSiteOrigin: 'https://quotes.example.invalid',
                providers,
                now: NOW,
                quoteId: approved.quoteId,
                versionId: approved.versionId,
                jobId: approved.jobId,
              });
              expect(delivered).toBe(true);
              break;
            }
            case 'book': {
              const offered = await page();
              expect(offered.dates.some((day) => day.day === '2026-10-07')).toBe(false);
              const earliest = addDays(ukDay(NOW), beat.daysAhead ?? 0);
              const choice = offered.dates.find((day) => day.day >= earliest);
              expect(choice).toBeDefined();
              const response = await post(path('checkout'), {
                day: choice!.day,
                slot: choice!.slots[0],
                paymentOption: 'deposit_then_balance',
              });
              expect(response.status).toBe(200);
              const started = QuoteCheckoutStarted.parse(await response.json());
              const reference = started.payUrl.split('/').at(-1)!;
              payments.settlePayment(reference, NOW);
              const delivery = payments.webhookFor(reference, SECRET, NOW);
              const settled = await routes(
                new Request(`${API}/webhooks/payments/${business.businessId}`, {
                  method: 'POST',
                  body: delivery.rawBody,
                  headers: { [PAYMENT_SIGNATURE_HEADER]: delivery.signature },
                }),
              );
              expect([settled.status, await settled.json()]).toEqual([200, { ok: true, outcome: 'booked' }]);
              expect((await page()).booking?.days[0]).toBe(choice!.day);
              break;
            }
            case 'handyman_progress': {
              const input = { jobId: fixture.jobId, byPartyId: handyman };
              if (beat.step === 'on_my_way' || beat.step === 'arrived') {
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
                  expect(
                    (
                      await ask('jobReceipt', 'handyman', {
                        documentId: receiptDocumentId,
                        name: 'Example plugs',
                        quantity: 3,
                        receiptUnitPence: 200,
                      })
                    ).status,
                  ).toBe(200);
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
                  expect(checked.status).toBe(200);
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
                  expect((await ask('signOffJob', 'operator', {}, otherBusiness.businessId)).status).toBe(
                    404,
                  );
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

                  const work = HandymanWorkView.parse(await (await ask('handymanWork')).json());
                  expect(work.completed?.find((job) => job.jobId === fixture.jobId)?.pay?.owedPence).toBe(
                    (await readPay()).approvedPayPence,
                  );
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
              const extra = await proposeExtraWork(
                t.db,
                business,
                {
                  jobId: fixture.jobId,
                  byPartyId: handyman,
                  line: { title: 'Board over the hole', category: 'general_fixing', minutes: 20 },
                },
                { ...notices, quoteLinkUrl: (token) => `${API}/q/${token}` },
              );
              expect(extra.status).toBe('proposed');
              extraWorkId = extra.extraWorkId;
              expect((await page()).extraWork?.extraWorkId).toBe(extraWorkId);
              break;
            }
            case 'accept': {
              expect(extraWorkId).not.toBeNull();
              const before = await page();
              const response = await post(path('acceptExtraWork'), { extraWorkId });
              expect(response.status, `${journey.id}: ${await response.clone().text()}`).toBe(200);
              const after = await page();
              expect(after.extraWork).toBeNull();
              expect(after.quote?.totalPence).toBe(before.extraWork?.totalPence);
              expect(after.quote?.totalPence).toBeGreaterThan(before.quote!.totalPence);
              break;
            }
            case 'run': {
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
              expect(
                (await ask('recordManualPayout', 'operator', { ...input, verified: false })).status,
              ).toBe(400);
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
              const ms =
                (beat.days ?? 0) * DAY + (beat.hours ?? 0) * 3_600_000 + (beat.minutes ?? 0) * 60_000;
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
          const view = await page();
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
          linkSeen ||= hasQuoteLink;
          const runs = PAYOUT_RUN_IDS.has(journey.id) ? (await readRuns()).runs : [];
          const latestRun = runs.length > runsAtStart ? runs[0] : undefined;
          const statements = PAYOUT_RUN_IDS.has(journey.id) ? (await readStatements()).monthly : [];
          return {
            received,
            handymanPay:
              (await readPay()).status === 'not_approved'
                ? undefined
                : ((await readPay()).status as 'awaiting_sign_off' | 'owed' | 'paid'),
            payoutRun: latestRun ? (latestRun.status === 'running' ? 'none' : latestRun.status) : 'none',
            deductionStatement: statements.length ? 'issued' : 'none',
            channel: email.length ? 'email' : (messages.at(-1)?.channel ?? null),
            template: null,
            elapsedMs: 0,
            quote:
              view.state === 'accepted'
                ? 'accepted'
                : view.state !== 'open'
                  ? 'none'
                  : linkSeen
                    ? 'sent'
                    : 'draft',
            booked: (view.booking?.days.length ?? 0) > 0,
            forBen: false,
            notices: [],
            quoteLines: [],
            quoteAmounts: [],
            hasQuoteLink,
            recordedOnJob: false,
          } satisfies BeatObservation;
        },
      };
      const report = await playJourney(door, journey);
      expect(report.pending, journey.id).toBeNull();
      expect(report.failures, journey.id).toEqual([]);
    }
  },
  180_000,
);
