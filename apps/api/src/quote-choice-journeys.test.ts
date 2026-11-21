/**
 * The WP7 journeys through the real quote routes: the customer keeps some of the quote's lines,
 * picks a date tier, and the place held while she pays is booked by the deposit. The quote is drafted
 * as the quote agent drafts it, and the line answers and tiers are WP5's own records.
 */
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createFakeProviders } from '@handy-os/comms/testing';
import { QUOTE_PAGE_ROUTES, QuoteCheckoutStarted, QuotePageView } from '@handy-os/contracts';
import { schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { loadV1Journeys, playJourney, type BeatObservation, type JourneyDoor } from '@handy-os/evals';
import { createFakeDocumentStore, createFakePaymentProvider } from '@handy-os/money';
import { approveOrEditQuote, deliverApprovedQuote } from '@handy-os/quoting';
import { addDays, loadJobBooking, ukDay } from '@handy-os/scheduling';
import { and, eq } from 'drizzle-orm';
import { offerFlexDays, seedFixtureHandyman, seedQuoteFixture, type QuoteFixture } from './quote-fixtures';
import { createQuotePageRoutes, PAYMENT_SIGNATURE_HEADER } from './quote-page';

const API = 'https://api.handy.example.invalid';
const NOW = new Date('2026-10-06T10:00:00Z');
const SECRET = 'wp7_test_only_webhook_secret';
const IDS = ['customer-accepts-two-of-three-lines-and-pays-deposit', 'customer-picks-flex-and-hold-confirms'];

/** What this door reads back. Any other checkpoint is refused, so a journey cannot pass on what nobody looked at. */
const OBSERVED = new Set([
  'id',
  'title',
  'replied',
  'hasQuoteLink',
  'quote',
  'booked',
  'held',
  'jobLines',
  'tierDiscount',
]);

let t: TestDatabase;
let business: SeededBusiness;
beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
}, 120_000);
afterAll(() => t.close());

// Pending under customer picks (21 Nov 2026): the journey is rewritten and this door does not play it yet.
it.skipIf(loadV1Journeys().journeys.some((j) => j.fixture === 'quote-choice' && !!j.pending))(
  'plays the WP7 journeys: lines kept, a date tier, the hold and the deposit',
  async () => {
    const loaded = loadV1Journeys();
    expect(loaded.problems).toEqual([]);
    const journeys = loaded.journeys.filter((journey) => journey.fixture === 'quote-choice');
    expect(journeys.map((journey) => journey.id).sort()).toEqual(IDS);
    const providers = createFakeProviders();
    const payments = createFakePaymentProvider({ now: () => NOW });

    for (const journey of journeys) {
      let fixture: QuoteFixture;
      let handyman: string;
      let reference: string | null = null;
      const routes = createQuotePageRoutes({
        db: t.db,
        payments,
        documents: createFakeDocumentStore(),
        notices: { providers, now: () => NOW },
        paymentWebhookSecretFor: () => SECRET,
        publicBaseUrl: API,
        webBaseUrl: 'https://app.handy.example.invalid',
        now: () => NOW,
      });
      const path = (route: keyof typeof QUOTE_PAGE_ROUTES) =>
        QUOTE_PAGE_ROUTES[route].replace(':token', fixture.token);
      const page = async () => {
        const response = await routes(new Request(`${API}${path('view')}`));
        expect(response.status).toBe(200);
        return QuotePageView.parse(await response.json());
      };
      const settle = async () => {
        expect(reference, journey.id).not.toBeNull();
        payments.settlePayment(reference!, NOW);
        const delivery = payments.webhookFor(reference!, SECRET, NOW);
        const settled = await routes(
          new Request(`${API}/webhooks/payments/${business.businessId}`, {
            method: 'POST',
            body: delivery.rawBody,
            headers: { [PAYMENT_SIGNATURE_HEADER]: delivery.signature },
          }),
        );
        expect([settled.status, await settled.json()]).toEqual([200, { ok: true, outcome: 'booked' }]);
        reference = null;
      };
      const tasks = () =>
        withBusiness(t.db, business, (scope) =>
          scope.tx
            .select({ id: schema.tasks.id })
            .from(schema.tasks)
            .where(and(eq(schema.tasks.businessId, scope.businessId), eq(schema.tasks.jobId, fixture.jobId))),
        );

      const door: JourneyDoor = {
        prepare: async () => {
          for (const stage of journey.stages)
            for (const beat of stage.beats)
              for (const checkpoint of beat.checkpoints ?? []) {
                const unobserved = Object.keys(checkpoint).filter((key) => !OBSERVED.has(key));
                if (unobserved.length) throw new Error(`the door cannot observe ${unobserved.join(', ')}`);
              }
          handyman = await seedFixtureHandyman(t.db, business, 'Sam Sample', NOW);
          fixture = await seedQuoteFixture(t.db, business, {
            handyman,
            approve: false,
            choice: { explanation: 'Three small jobs in one visit.', now: NOW },
          });
        },
        play: async (beat) => {
          const sentAt = providers.messaging.sent.length;
          switch (beat.do) {
            case 'handyman_approve': {
              const approved = await approveOrEditQuote(
                t.db,
                business,
                { versionId: fixture.versionId, byPartyId: handyman },
                NOW,
              );
              expect(
                await deliverApprovedQuote(t.db, business, {
                  publicSiteOrigin: 'https://quotes.example.invalid',
                  providers,
                  now: NOW,
                  quoteId: approved.quoteId,
                  versionId: approved.versionId,
                  jobId: approved.jobId,
                }),
              ).toBe(true);
              fixture = { ...fixture, versionId: approved.versionId };
              // The route suggests the diary's first days as Flex's and Relax's, as suggest_slots does.
              const routeDays = (await page()).dates.map((date) => date.day);
              await offerFlexDays(
                t.db,
                business,
                fixture,
                {
                  flex: routeDays
                    .slice(0, 3)
                    .map((date) => ({ date, routeReason: 'He is already nearby that morning' })),
                  relax: routeDays
                    .slice(0, 5)
                    .map((date) => ({ date, routeReason: 'On his round that day' })),
                },
                NOW,
              );
              break;
            }
            case 'book': {
              const offered = await page();
              const quote = offered.quote!;
              const declined = (beat.declineLines ?? []).map((pattern) => {
                const line = quote.lines.find((l) => new RegExp(pattern, 'i').test(l.description));
                if (!line) throw new Error(`no line matching ${pattern}`);
                return line.key;
              });
              const tier = beat.tier
                ? quote.dateTiers.find((option) => option.tier === beat.tier)
                : undefined;
              if (beat.tier && !tier) throw new Error(`the page offers no ${beat.tier} tier`);
              let request: Record<string, unknown> = { paymentOption: 'deposit_then_balance', declined };
              if (!tier || tier.chooser === 'exact_date') {
                const earliest = addDays(ukDay(NOW), beat.daysAhead ?? 0);
                // No tier named is Pick a Day: its own days, which begin past Priority's reach.
                const pickADay = quote.dateTiers.find((option) => option.tier === 'pick_a_day');
                const choice = (tier?.days ?? pickADay?.days ?? offered.dates).find(
                  (day) => day.day >= earliest,
                )!;
                request = {
                  ...request,
                  day: choice.day,
                  slot: choice.slots[0],
                  ...(tier ? { tier: tier.tier } : {}),
                };
              } else if (tier.chooser === 'up_to_dates') {
                request = {
                  ...request,
                  tier: tier.tier,
                  days: tier.days.slice(0, beat.offerDays ?? 1).map((d) => d.day),
                };
              } else request = { ...request, tier: tier.tier };
              const response = await routes(
                new Request(`${API}${path('checkout')}`, {
                  method: 'POST',
                  body: JSON.stringify(request),
                  headers: { 'content-type': 'application/json' },
                }),
              );
              expect(response.status, journey.id).toBe(200);
              reference = QuoteCheckoutStarted.parse(await response.json())
                .payUrl.split('/')
                .at(-1)!;
              if (beat.pay !== false) await settle();
              break;
            }
            case 'pay_deposit':
              await settle();
              break;
            default:
              throw new Error(`the WP7 door does not play ${beat.do}`);
          }
          const view = await page();
          const booking = await withBusiness(t.db, business, (scope) => loadJobBooking(scope, fixture.jobId));
          const received = providers.messaging.sent
            .slice(sentAt)
            .filter((message) => message.to.replace('whatsapp:', '') === business.customerPhone)
            .map((message) => message.body);
          const kept = (view.quote?.lines ?? []).filter((line) => line.answer !== 'declined');
          const full = kept.reduce((sum, line) => sum + line.pricePence, 0);
          const charged = view.state === 'accepted' || view.checkout ? view.quote?.totalPence : undefined;
          const booked = booking?.status === 'confirmed';
          return {
            received,
            channel: null,
            template: null,
            elapsedMs: 0,
            quote: view.state === 'accepted' ? 'accepted' : 'sent',
            booked,
            held: booking?.status === 'held' && booking.holdExpiresAt > NOW,
            ...(booked ? { jobLines: (await tasks()).length } : {}),
            ...(charged !== undefined ? { tierDiscountPence: full - charged } : {}),
            forBen: false,
            notices: [],
            quoteLines: [],
            quoteAmounts: [],
            hasQuoteLink: received.some((body) => /\/q\//.test(body)),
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
