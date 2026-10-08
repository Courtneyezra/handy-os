/** V1 customer journeys through the real quote routes and job services, with fake providers only. */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { sendMessage } from '@handy-os/comms';
import { createFakeProviders } from '@handy-os/comms/testing';
import {
  partyActor,
  systemActor,
  QUOTE_PAGE_ROUTES,
  QuoteCheckoutStarted,
  QuotePageView,
} from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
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
import { recordOptOut } from '@handy-os/identity';
import {
  acceptContractorAgreement,
  completeJob as presentBalance,
  createFakeDocumentStore,
  createFakePaymentProvider,
  jobsRecordedOnProperty,
  settleBalancePayment,
  runInvoiceReminder,
  type BalanceNotice,
  setContractorTaxProfile,
  setMoneySetting,
  signOffJob,
} from '@handy-os/money';
import {
  completeJob,
  confirmJobFile,
  memoryObjectStore,
  prepareJobFile,
  proposeExtraWork,
  reportProgress,
} from '@handy-os/orchestration';
import { approveOrEditQuote, deliverApprovedQuote } from '@handy-os/quoting';
import { addDays, setTypedDay, ukDay } from '@handy-os/scheduling';
import { seedFixtureHandyman, seedQuoteFixture, type QuoteFixture } from './quote-fixtures';
import { createQuotePageRoutes, PAYMENT_SIGNATURE_HEADER } from './quote-page';

const API = 'https://api.handy.example.invalid';
const NOW = new Date('2026-10-06T10:00:00Z');
const SECRET = 'v1_test_only_webhook_secret';
const BY = systemActor('v1-journey');
let t: TestDatabase;
let business: SeededBusiness;
beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
}, 120_000);
afterAll(() => t.close());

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
]);

const IDS = [
  'balance-invoice-close-recorded-on-property',
  'booking-from-handyman-diary',
  'invoice-under-stop',
  'progress-tracked-to-completion-with-photos',
  'quote-to-booking',
  'scope-change-mid-job-requote-reapprove',
];

it('plays the V1 payment, diary, visit, extra-work and close journeys through the quote door', async () => {
  const loaded = loadV1Journeys();
  expect(loaded.problems).toEqual([]);
  const journeys = loaded.journeys.filter((journey) => journey.fixture === 'quote-page');
  expect(journeys.map((journey) => journey.id).sort()).toEqual(IDS);
  const providers = createFakeProviders();
  const payments = createFakePaymentProvider({ now: () => NOW });
  const documents = createFakeDocumentStore();
  for (const journey of journeys) {
    const store = memoryObjectStore();
    const notices = { providers, now: () => NOW };
    const routes = createQuotePageRoutes({
      db: t.db,
      payments,
      documents,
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
          await setTypedDay(scope, { partyId: handyman, day: '2026-10-07', isAvailable: false, by: BY }, NOW);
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
          await setMoneySetting(scope, 'cis.employer_reference', '000/XX00000', BY);
        });
      },
      play: async (beat) => {
        const smsAt = providers.messaging.sent.length;
        const emailAt = providers.email.sent.length;
        switch (beat.do) {
          case 'handyman_approve': {
            const approved = await approveOrEditQuote(
              t.db,
              business,
              { versionId: fixture.versionId, byPartyId: handyman },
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
            } else {
              await completeJob(
                t.db,
                business,
                {
                  ...input,
                  verdict: 'happy',
                  reason: null,
                  signature: null,
                  nothingToReport: true,
                  snags: null,
                  extras: null,
                  accessNotes: null,
                },
                store,
                notices,
              );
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
            expect(response.status).toBe(200);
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
              expect(providers.email.sent.slice(emailAt)).toHaveLength(4);
            }
            break;
          }
          case 'pay_balance': {
            expect(balanceReference).not.toBeNull();
            payments.settlePayment(balanceReference!, NOW);
            const payment = await payments.getPayment(balanceReference!);
            const settled = await withBusiness(t.db, business, (scope) =>
              settleBalancePayment(scope, {
                invoiceId: invoiceId!,
                by: BY,
                provider: payments.name,
                payment,
              }),
            );
            expect(settled.outcome).toBe('recorded');
            break;
          }
          case 'ben_sign_off': {
            const signed = await withBusiness(t.db, business, (scope) =>
              signOffJob(scope, {
                jobId: fixture.jobId,
                contractorPartyId: handyman,
                labourPence: 5000,
                materialsPence: 1200,
                signedOffAt: NOW,
                by: partyActor(business.parties.operator),
              }),
            );
            expect(signed.closed).toBe(true);
            const recorded = await withBusiness(t.db, business, (scope) =>
              jobsRecordedOnProperty(scope, business.propertyId),
            );
            expect(recorded.some((job) => job.jobId === fixture.jobId)).toBe(true);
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
        return {
          received,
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
}, 180_000);
