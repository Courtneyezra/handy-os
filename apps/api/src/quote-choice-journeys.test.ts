/**
 * The WP7 journeys through the real quote routes, under customer picks: Handy's price is bookable
 * now, the customer keeps some of the quote's lines and picks a date tier, the booking waits for her
 * deposit as a claim, and the handyman who does it claims it from the Feed. The quote is drafted as
 * the quote agent drafts it, and the line answers and tiers are WP5's own records.
 */
import { afterAll, beforeAll, expect, it } from 'vitest';
import { notifyCustomerOfHandyman, sendPicksCustomerNotice } from '@handy-os/comms';
import { createFakeProviders } from '@handy-os/comms/testing';
import {
  QUOTE_PAGE_ROUTES,
  QuoteCheckoutStarted,
  QuotePageView,
  QuotePicksView,
  systemActor,
  type PicksCustomerNoticeKind,
} from '@handy-os/contracts';
import { schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { loadV1Journeys, playJourney, type BeatObservation, type JourneyDoor } from '@handy-os/evals';
import { createFakeDocumentStore, createFakePaymentProvider } from '@handy-os/money';
import {
  claimJob,
  postJobToFeed,
  setContractorProfile,
  startPicksClocks,
  vetHandyman,
} from '@handy-os/orchestration';
import { judgeInstantPrice, retryApprovedQuoteLink } from '@handy-os/quoting';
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
  'priceShown',
  'heldBy',
  'payShareOf',
]);
const BY = systemActor('wp7-journey');

let t: TestDatabase;
let business: SeededBusiness;
beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
}, 120_000);
afterAll(() => t.close());

it('plays the WP7 journeys under customer picks: lines kept, a date tier, the claim held and the deposit', async () => {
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
      expect(settled.status, journey.id).toBe(200);
      reference = null;
      await runQueue();
    };
    const ran = new Set<string>();
    /** The worker's turn for this job: its due queue work, each piece once. */
    const runQueue = async () => {
      for (let round = 0; round < 5; round += 1) {
        const due = await t.admin<{ id: string; type: string; payload: Record<string, string> }>(
          `select id, type, payload from queue.jobs where business_id = $1 and run_at <= $2 order by run_at, created_at`,
          [business.businessId, NOW],
        );
        const fresh = due.filter(
          (work) =>
            !ran.has(work.id) &&
            (work.payload.jobId === fixture.jobId || work.type === 'customer.handyman_assigned'),
        );
        if (!fresh.length) return;
        for (const work of fresh) {
          ran.add(work.id);
          const p = work.payload;
          const deps = { providers, now: () => NOW };
          if (work.type === 'quote.send_link')
            await retryApprovedQuoteLink(t.db, business, {
              jobId: p.jobId!,
              quoteId: p.quoteId!,
              versionId: p.versionId!,
              providers,
              now: NOW,
              publicSiteOrigin: 'https://quotes.example.invalid',
            });
          else if (work.type === 'feed.post_job')
            await withBusiness(t.db, business, async (scope) => {
              if ((await postJobToFeed(scope, p.jobId!, NOW)) === 'posted')
                await startPicksClocks(scope, p.jobId!, NOW);
            });
          else if (work.type === 'picks.tell_customer')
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
          else if (work.type === 'customer.handyman_assigned')
            await notifyCustomerOfHandyman(t.db, business, p.assignmentId!, deps);
        }
      }
    };
    const picks = async () => {
      const response = await routes(new Request(`${API}${path('picks')}`));
      expect(response.status).toBe(200);
      return QuotePicksView.parse(await response.json());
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
          // Sam is approved by Ben, insured, does the job's trades and lives round it.
          await setContractorProfile(
            scope,
            {
              partyId: handyman,
              skills: [
                'plumbing',
                'shelving',
                'plumbing_minor',
                'silicone_sealant',
                'door_fitting',
                'general',
              ],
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
        // Customer picks: nobody holds the job, and the draft goes out as Handy's price.
        fixture = await seedQuoteFixture(t.db, business, {
          handyman,
          lead: false,
          choice: { explanation: 'Three small jobs in one visit.', now: NOW },
        });
        await withBusiness(t.db, business, (scope) =>
          judgeInstantPrice(scope, {
            quoteId: fixture.quoteId,
            jobId: fixture.jobId,
            scopeVersion: 1,
            modelConfident: true,
            note: null,
            lineConfidences: [0.95, 0.95, 0.95],
            openQuestionImpacts: [],
            by: BY,
            attemptKey: `wp7-journey:${fixture.jobId}`,
            now: NOW,
          }),
        );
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
            relax: routeDays.slice(0, 5).map((date) => ({ date, routeReason: 'On his round that day' })),
          },
          NOW,
        );
        // The price link goes, and the job posts to the Feed.
        await runQueue();
      },
      play: async (beat) => {
        const sentAt = providers.messaging.sent.length;
        switch (beat.do) {
          case 'run':
            await runQueue();
            break;
          case 'handyman_claim': {
            await withBusiness(t.db, business, (scope) =>
              claimJob(scope, { jobId: fixture.jobId, contractorPartyId: handyman }, NOW),
            );
            await runQueue();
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
            const tier = beat.tier ? quote.dateTiers.find((option) => option.tier === beat.tier) : undefined;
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
            // Handy's price, booked as the first available handyman, with her lines and her tier.
            const response = await routes(
              new Request(`${API}${path('bookInstant')}`, {
                method: 'POST',
                body: JSON.stringify(request),
                headers: { 'content-type': 'application/json' },
              }),
            );
            expect(
              [response.status, response.status === 200 ? null : await response.clone().text()],
              journey.id,
            ).toEqual([200, null]);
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
        const shown = await picks();
        // Her checkout, open or paid: what it charges for the lines she kept, at the tier she chose.
        const [checkout] = await t.admin<{
          lines: { grossPence: number }[];
          status: string;
          expires_at: Date;
        }>(
          `select lines, status, expires_at from checkouts where business_id = $1 and job_id = $2 and status in ('open', 'paid') order by created_at desc limit 1`,
          [business.businessId, fixture.jobId],
        );
        const charged = checkout ? checkout.lines.reduce((sum, line) => sum + line.grossPence, 0) : undefined;
        const [claim] = await t.admin<{ status: string }>(
          `select status from job_claims where business_id = $1 and job_id = $2 order by created_at desc limit 1`,
          [business.businessId, fixture.jobId],
        );
        const [job] = await t.admin<{ stage: string }>(
          'select stage from jobs where business_id = $1 and id = $2',
          [business.businessId, fixture.jobId],
        );
        const [lead] = await t.admin<{ party: string }>(
          `select contractor_party_id as party from assignments where business_id = $1 and job_id = $2 and role = 'lead' and released_at is null`,
          [business.businessId, fixture.jobId],
        );
        const [approved] = await t.admin<{ own: boolean }>(
          `select (v.pricing ? 'ownPrice') as own from quote_versions v join quotes q on q.business_id = v.business_id and q.id = v.quote_id
              where q.business_id = $1 and q.job_id = $2 and v.status = 'approved' order by v.version_no desc limit 1`,
          [business.businessId, fixture.jobId],
        );
        const booked = booking?.status === 'confirmed' || shown.booked !== null;
        // Her place is held while she pays: a day in a diary, or, before anyone holds the job, her
        // claim on Handy's price waiting for her payment. Once paid, the day kept in a diary until a
        // handyman claims the job is no longer a place waiting on her.
        const held =
          (booking?.status === 'held' && booking.holdExpiresAt > NOW && checkout?.status !== 'paid') ||
          (claim?.status === 'awaiting_payment' && checkout?.status === 'open' && checkout.expires_at > NOW);
        const jobTasks = booked ? (await tasks()).length : 0;
        return {
          received,
          channel: null,
          template: null,
          elapsedMs: 0,
          quote:
            view.state === 'accepted' || ['accepted', 'scheduled', 'in_progress', 'done'].includes(job!.stage)
              ? 'accepted'
              : 'sent',
          booked,
          held,
          // The job's lines: its tasks once someone holds it, the lines she kept and paid for before.
          ...(booked ? { jobLines: jobTasks || kept.length } : {}),
          ...(charged !== undefined ? { tierDiscountPence: full - charged } : {}),
          pricePage: {
            offers: shown.instant ? 'instant' : shown.mode === 'guide' ? 'guide' : null,
            namedOffers: shown.offers.map((o) => o.handyman.firstName),
            shown: '',
          },
          heldBy: lead ? (lead.party === handyman ? 'Sam' : 'someone else') : null,
          payShareOf: lead ? (approved?.own ? 'own_price' : 'handy_price') : null,
          forBen: false,
          notices: [],
          quoteLines: [],
          quoteAmounts: [],
          hasQuoteLink: received.some((body) => /\/q\//.test(body)),
          recordedOnJob: false,
        } satisfies BeatObservation;
      },
    };
    const report = await playJourney(door, { ...journey, pending: undefined });
    expect(report.failures, journey.id).toEqual([]);
    expect(journey.pending, `${journey.id} plays green: remove its pending mark`).toBeUndefined();
  }
}, 180_000);
