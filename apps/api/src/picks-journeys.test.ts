/**
 * The customer-picks journeys on their door: `instant-booking-claimed`, `named-offers-and-pick`,
 * `unclear-job-no-offers`, `offer-lapses-after-a-day`, `dropped-claim` and `flexible-job-picked` (fixtures
 * `picks-confident`, `picks-unclear`, `picks-claimed`).
 *
 * Everything the customer and the handymen do goes through the real routes: the price page's picks
 * routes and the payment webhook, and the Feed's offer, claim and drop. The worker's part (the Feed
 * posting, picks' clocks, the customer's notices) is the queue's own work, run as the worker runs
 * it when its time has come. Fakes only: the fake payment provider, the fake channel providers and
 * the memory object store; no model call.
 *
 * These journeys are signed as pending: other sessions build parts of them (the price link, the
 * WhatsApp alerts to handymen). The door plays them in full and holds every checkpoint to green
 * except the ones named in `WAITING`, each with whose build it waits on.
 */
import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  notifyCustomerOfHandyman,
  receiveMessage,
  sendPicksAlert,
  sendPicksCustomerNotice,
} from '@handy-os/comms';
import { createFakeProviders } from '@handy-os/comms/testing';
import {
  API_ROUTES,
  partyActor,
  APPROVED_TEMPLATE_SETTING,
  BUSINESS_HEADER,
  EARLY_START_REQUEST,
  PICKS_JOB_ALERT_TEMPLATE,
  exceptionKey,
  FeedView,
  QUOTE_PAGE_ROUTES,
  QuoteCheckoutStarted,
  QuoteChoicePrice,
  QuotePageView,
  QuotePicksView,
  systemActor,
  type PricedLine,
  type ApiRouteKey,
  type AvailabilityChangeRequest,
  type AvailabilityChangeView,
  type FeedPostView,
  type HandymanAvailabilityView,
  type PicksCustomerNoticeKind,
  type QueueJobPayload,
  type QuoteAvailabilityNotice,
  TREE_WORK_ACCREDITATION,
  TREE_WORK_SCOPE_KEY,
} from '@handy-os/contracts';
import { appendEvent, schema, withBusiness, writeSetting } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  snapshotTestDatabase,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import {
  loadJourneys,
  playJourney,
  type Beat,
  type BeatObservation,
  type Journey,
  type JourneyDoor,
  type ObservedFeedPost,
  type ObservedPricePage,
} from '@handy-os/evals';
import { lineMaterialsAtMarkup, priceBand } from '@handy-os/domain';
import { raiseUnassigned } from '@handy-os/desk';
import { HANDYMAN_NOTICE_TEMPLATE, notifyHandyman } from '@handy-os/comms';
import { addIdentifier, createStubAuthProvider, linkLogin, loadPrincipal } from '@handy-os/identity';
import {
  createFakeDocumentStore,
  CHECKOUT_CLOCK,
  createFakePaymentProvider,
  expireCheckout,
  type FakePaymentProvider,
} from '@handy-os/money';
import {
  alertUnclaimed,
  assignByOperator,
  confirmJobFile,
  prepareJobFile,
  bookUnpickedFlexible,
  holdsOrMayTake,
  barredUntil,
  choosePicksAlerts,
  closeInstantCheckout,
  dropClaim,
  feedMine,
  lapseGap,
  lapseOffer,
  memoryObjectStore,
  postJobToFeed,
  runDayMove,
  suggestedDay,
  raiseIfNothingToBook,
  sendGapAsk,
  sendAvailabilityNotice,
  setAllocationSetting,
  setContractorProfile,
  setHandBackMinutes,
  vetHandyman,
  watchUnsentQuotes,
  offerGap,
  placeVisit,
  recordEarlyStartRequest,
  recheckLonePay,
  assignLead,
  instantPageFlexible,
} from '@handy-os/orchestration';
import { addTestHandyman, addTestJob } from '@handy-os/orchestration/testing';
import {
  approveOrEditQuote,
  DEFAULT_COST_ASSUMPTIONS,
  setCostAssumptions,
  draftAgentQuote,
  flexibleSaleAllowed,
  guideRangeOf,
  keptLinesPriced,
  setLoneVisitSetting,
  letUsPickCost,
  judgeInstantPrice,
  loadQuoteForJob,
  loadQuoteVersion,
  overrideInstantPrice,
  retryApprovedQuoteLink,
  setOffers,
  setLoneVisitSetting,
  setQuotingSetting,
  QUOTE_LINK_RETRY_DELAY_MS,
  tagJobWithOffer,
} from '@handy-os/quoting';
import {
  acceptContractorAgreement,
  jobStatementFor,
  liveAgreedPayOf,
  payoutLines,
  pricedLinesOfQuote,
  setContractorTaxProfile,
  setMoneySetting,
} from '@handy-os/money';
import { handymanWork } from './views/handyman';
import { quoteForHandyman } from './views/quotes';
import {
  capacityOverDays,
  holdSlot,
  retryBookingConfirmation,
  setStandingDay,
  ukDay,
} from '@handy-os/scheduling';
import { and, eq, sql, type AnyColumn, type SQL } from 'drizzle-orm';
import { founderView } from './views/founder';
import { founderBookings } from './views/founder-bookings';
import { createApp } from './app';
import { PAYMENT_SIGNATURE_HEADER } from './quote-page';
import { seedQuoteFixture, useEachTaskMinimum } from './quote-fixtures';

const API = 'https://api.handy.example.invalid';
const WEB = 'https://app.handy.example.invalid';
const SECRET = 'whsec_picks_test_only';
/** Monday 23 November 2026, 17:00 in the UK: a Wednesday morning job is 40 hours away. */
const NOW = new Date('2026-11-23T17:00:00Z');
const DAY = 86_400_000;
const BY = systemActor('picks-journey');
/** The job, in Beeston; the handymen live round it, and Nina in London. */
const BEESTON = { latitude: 52.9254, longitude: -1.2155 };
/** About two thirds of a mile north of her job. */
const UP_THE_ROAD = { latitude: 52.9354, longitude: -1.2155 };
const LONDON = { latitude: 51.5072, longitude: -0.1276 };
const SKILLS = ['plumbing', 'shelving'];
const CUSTOMER_PHONE = '+447700900712';

/**
 * Checkpoints this door cannot yet turn green, with the build each waits on. Everything else must
 * pass. None wait now.
 */
const WAITING: Record<string, string> = {};
/** The app's public origin, so a handyman's alert carries the Feed's full link. */
const APP_ORIGIN = 'https://app.handy.example.invalid';
/** A stand-in ContentSid: the door plays the alert template as if Meta had approved it. */
const NOTICE_SID = 'HX00000000000000000000000000000002';
const ALERT_SID = `HX${'7'.repeat(32)}`;

interface Cast {
  name: string;
  rating?: number | null;
  approved?: boolean;
  insured?: boolean;
  far?: boolean;
  phone: string;
}
const CAST: Cast[] = [
  { name: 'Callum Reid', rating: 4.8, phone: '+447700900721' },
  { name: 'Dev Patel', rating: 4.9, phone: '+447700900722' },
  { name: 'Tariq Hussain', rating: 4.7, phone: '+447700900723' },
  { name: 'Joel Mensah', rating: null, phone: '+447700900724' },
  { name: 'Sam Lowe', rating: 4.5, insured: false, phone: '+447700900725' },
  { name: 'Nina Ford', rating: 4.6, far: true, phone: '+447700900726' },
  { name: 'Owen Hart', rating: 4.4, approved: false, phone: '+447700900727' },
];

let t: TestDatabase;
let business: SeededBusiness;
let reset: () => Promise<void>;
beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
  await useEachTaskMinimum(t.db, business);
  reset = await snapshotTestDatabase(t);
}, 300_000);
beforeEach(async () => {
  vi.setSystemTime(NOW);
  await reset();
});
afterAll(async () => {
  try {
    await t?.close();
  } finally {
    vi.useRealTimers();
  }
});

const firstName = (name: string) => name.split(' ')[0]!;
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** The door, and what a test past the journeys reaches through it. */
type PicksDoor = JourneyDoor & {
  probe: () => {
    app: ReturnType<typeof createApp>;
    jobId: string;
    quotePath: (route: keyof typeof QUOTE_PAGE_ROUTES, extra?: Record<string, string>) => string;
    publicPost: (path: string, body?: unknown) => Response | Promise<Response>;
    pay: (started: Response) => Promise<void>;
    /** She pays at the provider; its webhook is not delivered yet. Answers the payment's reference. */
    settle: (started: Response) => Promise<string>;
    /** The payment a started checkout asks of the provider. */
    referenceOf: (started: Response) => Promise<string>;
    /** The provider's webhook for that payment arrives. Answers what the API made of it. */
    deliver: (reference: string) => Promise<string>;
    /** The provider reports that payment's session expired unpaid. */
    deliverExpired: (reference: string) => Promise<string>;
    /** She tells the provider's page her card, and it is refused. */
    refuseCard: (reference: string) => Promise<string>;
    runQueue: () => Promise<void>;
    claim: (as: string) => Promise<Response>;
    drop: (as: string) => Promise<Response>;
    /** He taps on my way or arrived on the job, as his job sheet does. */
    tap: (as: string, step: 'on_my_way' | 'arrived') => Promise<Response>;
    /** Ben, at the desk. */
    desk: (key: ApiRouteKey, params: Record<string, string>, body: unknown) => Promise<Response>;
    /** A handyman's own command on this job, as his job sheet sends it. */
    command: (as: string, key: ApiRouteKey, body: unknown) => Promise<Response>;
    /** The first name a handyman logs in as. */
    nameOf: (partyId: string) => string;
    photos: ReturnType<typeof memoryObjectStore>;
    /** She pays the balance at the provider, and its webhook arrives. */
    settleBalance: (reference: string) => Promise<string>;
    handymanId: (first: string) => string;
    /** A handyman's own diary, as their screen reads it. */
    ownDiary: (first: string) => Promise<HandymanAvailabilityView>;
    /** A handyman changes their own diary, as their screen does. */
    changeOwnDiary: (first: string, change: AvailabilityChangeRequest) => Promise<AvailabilityChangeView>;
    feedPost: (as: string) => Promise<{ post: FeedPostView | null }>;
    /** Ben assigns him from the job's `unassigned` card, as the desk does. */
    assign: (name: string) => Promise<Response>;
    toHer: () => string[];
    /** Every message sent to this handyman, oldest first. */
    toHandyman: (name: string) => string[];
  };
};

/**
 * `fastTrack`: fast-track is on, at this premium, when the job's price is first sold at once.
 * `unsure`: the quote agent is unsure of the scope, and Ben leaves it to the verdict (Handy AI checked
 * first, at the same price). `nobodyVetted`: no handyman the business has is
 * approved when the job's price is drafted. `noneFits`: the cast is vetted, but does plumbing only
 * (`trade`: her shelves are nobody's) or lives in London (`area`: Beeston is outside everyone's radius).
 * `drafted`: the quote agent drafts her price, as it does a job nobody holds: the date tiers from config
 * (Priority among them) and a third line, her sticking back door, which the cast can ease.
 * `travelPence`: what the business records as each job's other travel cost before her price is drafted.
 */
function picksDoor(
  options: {
    fastTrack?: { premiumBps: number };
    unsure?: boolean;
    nobodyVetted?: boolean;
    noneFits?: 'trade' | 'area';
    drafted?: boolean;
    /** With `drafted`: the tap alone, a one-hour general-fixing job at the business's tariff. */
    oneHour?: boolean;
    travelPence?: number;
  } = {},
): PicksDoor {
  const providers = createFakeProviders();
  const notices = { providers, now: () => new Date() };
  const store = memoryObjectStore();
  let payments!: FakePaymentProvider;
  const handymen = new Map<string, string>();
  const names = new Map<string, string>();
  /** Each handyman's phone, to his first name. */
  const phones = new Map<string, string>();
  let jobId = '';
  let token = '';
  let app!: ReturnType<typeof createApp>;
  const ran = new Set<string>();

  const scoped = <T>(work: Parameters<typeof withBusiness<T>>[2]) => withBusiness(t.db, business, work);

  const call = (key: ApiRouteKey, as: string, params: Record<string, string> = {}, body?: unknown) => {
    let path: string = API_ROUTES[key].path;
    for (const [name, value] of Object.entries(params)) path = path.replace(`:${name}`, value);
    return app.request(`${API}${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        authorization: `Bearer ${as}`,
        [BUSINESS_HEADER]: business.businessId,
        'content-type': 'application/json',
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  };
  const publicPost = (path: string, body?: unknown) =>
    app.request(`${API}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const quotePath = (route: keyof typeof QUOTE_PAGE_ROUTES, extra: Record<string, string> = {}) => {
    let path: string = QUOTE_PAGE_ROUTES[route].replace(':token', token);
    for (const [name, value] of Object.entries(extra)) path = path.replace(`:${name}`, value);
    return path;
  };

  const isThisJobs = async (bookingId: string) =>
    (await t.admin('select 1 from bookings where id = $1 and job_id = $2', [bookingId, jobId])).length > 0;

  /** The worker's turn: every piece of queue work this door plays whose time has come, once each. */
  async function runQueue(): Promise<void> {
    for (let round = 0; round < 5; round += 1) {
      const due = await t.admin<{ id: string; type: string; payload: Record<string, string> }>(
        `select id, type, payload from queue.jobs where business_id = $1
           and (run_at <= $2 or (type = 'quote.send_link' and run_at <= $3)) order by run_at, created_at`,
        // A quote link waits behind the desk's own reply (HAO-746); these journeys have no desk reply to wait for.
        [business.businessId, new Date(), new Date(Date.now() + QUOTE_LINK_RETRY_DELAY_MS)],
      );
      const fresh = due.filter((work) => !ran.has(work.id));
      if (!fresh.length) return;
      for (const work of fresh) {
        ran.add(work.id);
        const now = new Date();
        const p = work.payload;
        switch (work.type) {
          // The worker's own handler for it is this call (apps/worker/src/handlers.ts).
          case 'lone_pay.recheck':
            await scoped((scope) => recheckLonePay(scope, { jobId: p.jobId!, now }));
            break;
          case 'feed.post_job':
            if (p.jobId !== jobId) break;
            await scoped(async (scope) => {
              if ((await postJobToFeed(scope, p.jobId!, now)) === 'posted')
                await raiseIfNothingToBook(scope, p.jobId!, now);
            });
            break;
          case 'quote.send_link':
            if (p.jobId !== jobId) break;
            await retryApprovedQuoteLink(t.db, business, {
              jobId: p.jobId!,
              quoteId: p.quoteId!,
              versionId: p.versionId!,
              providers,
              now,
              publicSiteOrigin: `${WEB}/`,
            });
            break;
          case 'checkout.expire':
            await scoped(async (scope) => {
              await expireCheckout(scope, p.checkoutId!, now);
              await closeInstantCheckout(scope, { checkoutId: p.checkoutId!, by: CHECKOUT_CLOCK }, now);
            });
            break;
          case 'booking.day_move':
            await runDayMove(t.db, business, work.payload as unknown as QueueJobPayload<'booking.day_move'>, {
              gate: null,
              now,
            });
            break;
          case 'picks.unclaimed':
            await scoped((scope) => alertUnclaimed(scope, p.claimId!, now));
            break;
          case 'picks.flex_due':
            await scoped((scope) => bookUnpickedFlexible(scope, p.claimId!, now));
            break;
          case 'picks.gap_ask':
            await sendGapAsk(t.db, business, p.offerId!, { providers, now: () => now, webBaseUrl: WEB });
            break;
          case 'picks.gap_lapse':
            await scoped((scope) => lapseGap(scope, p.offerId!, now));
            break;
          case 'picks.offer_lapse':
            await scoped((scope) => lapseOffer(scope, p.offerId!, now));
            break;
          case 'picks.alert': {
            const input = {
              jobId: p.jobId!,
              kind: p.kind as 'claimable',
              subjectId: p.subjectId!,
            };
            const chosen = await scoped((scope) => choosePicksAlerts(scope, input, now));
            for (const alert of chosen)
              await sendPicksAlert(t.db, business, alert.alertId, { providers, now: () => now });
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
              { providers, now: () => now },
            );
            break;
          case 'quote.tell_availability':
            if (p.jobId !== jobId) break;
            await sendAvailabilityNotice(
              t.db,
              business,
              { jobId: p.jobId!, versionId: p.versionId!, about: p.about as QuoteAvailabilityNotice },
              { providers, now: () => now },
            );
            break;
          case 'customer.handyman_assigned':
            await notifyCustomerOfHandyman(t.db, business, p.assignmentId!, { providers, now: () => now });
            break;
          case 'handyman.notify':
            if (!['booked', 'gap_booked', 'gap_kept'].includes(p.kind!) && p.about !== 'check_photos') break;
            await notifyHandyman(
              t.db,
              business,
              {
                jobId: p.jobId!,
                contractorPartyId: p.contractorPartyId!,
                kind: p.kind as 'booked',
                ...(p.about ? { about: p.about as 'check_photos' } : {}),
                idempotencyKey: `handyman.${p.kind}:${p.subjectId}`,
              },
              { providers, now: () => now },
            );
            break;
          case 'booking.confirm_notice':
            if (!(await isThisJobs(p.bookingId!))) break;
            await retryBookingConfirmation(t.db, business, p.bookingId!, { providers, now: () => now });
            break;
          default:
            break;
        }
      }
    }
  }

  async function referenceOf(started: Response): Promise<string> {
    expect([started.status, started.status === 200 ? null : await started.clone().json()]).toEqual([
      200,
      null,
    ]);
    return QuoteCheckoutStarted.parse(await started.json())
      .payUrl.split('/')
      .at(-1)!;
  }

  async function webhook(delivery: { rawBody: string; signature: string }): Promise<string> {
    const answer = await app.request(`${API}/webhooks/payments/${business.businessId}`, {
      method: 'POST',
      body: delivery.rawBody,
      headers: { 'content-type': 'application/json', [PAYMENT_SIGNATURE_HEADER]: delivery.signature },
    });
    expect(answer.status).toBe(200);
    return ((await answer.json()) as { outcome: string }).outcome;
  }

  async function settle(started: Response): Promise<string> {
    const reference = await referenceOf(started);
    payments.settlePayment(reference, new Date());
    return reference;
  }

  const deliver = (reference: string) => webhook(payments.webhookFor(reference, SECRET, new Date()));

  async function pay(started: Response): Promise<void> {
    await deliver(await settle(started));
  }

  const deliverExpired = (reference: string) =>
    webhook(payments.expiryWebhookFor(reference, SECRET, new Date()));

  async function refuseCard(reference: string): Promise<string> {
    payments.failPayment(reference);
    return deliver(reference);
  }

  async function pricePage(): Promise<ObservedPricePage> {
    const response = await app.request(`${API}${quotePath('picks')}`);
    expect(response.status).toBe(200);
    const view = QuotePicksView.parse(await response.json());
    // Nobody approved this price but the system, and no handyman holds the job: the picks page.
    if (!view.booked) expect(view.held).toBe(false);
    const pounds = (pence: number) => `£${(pence / 100).toFixed(0)}`;
    const lines: string[] = [];
    if (view.instant)
      lines.push(`Book now with the first available handyman: ${pounds(view.instant.totalPence)}`);
    if (view.instant?.flexible)
      lines.push(
        `Let us pick, done by ${view.instant.flexible.through}: ${pounds(view.instant.flexible.totalPence)}`,
      );
    if (view.guide)
      lines.push(`Guide price ${pounds(view.guide.lowPence)} to ${pounds(view.guide.highPence)}`);
    return {
      offers: view.instant ? 'instant' : view.mode === 'guide' ? 'guide' : null,
      namedOffers: [],
      shown: lines.join('\n'),
    };
  }

  /** The job's post as this handyman's Feed shows it, every page. */
  async function feedPost(
    as: string,
  ): Promise<{ post: FeedPostView | null; observed: ObservedFeedPost | null }> {
    const posts: FeedPostView[] = [];
    let before: string | null = null;
    do {
      const response = await app.request(
        `${API}${API_ROUTES.feed.path}?limit=20${before ? `&before=${encodeURIComponent(before)}` : ''}`,
        { headers: { authorization: `Bearer ${as}`, [BUSINESS_HEADER]: business.businessId } },
      );
      expect(response.status).toBe(200);
      const page = FeedView.parse(await response.json());
      posts.push(...page.posts);
      before = page.next;
    } while (before);
    const [row] = await t.admin<{ id: string }>(
      'select id from feed_posts where business_id = $1 and job_id = $2',
      [business.businessId, jobId],
    );
    const post = posts.find((p) => p.id === row?.id) ?? null;
    if (!post) return { post: null, observed: null };
    const picks = post.picks ?? null;
    // A paid job shows him his pay, never the price the customer paid; an unbooked one no day.
    if (picks?.state === 'claimable' || picks?.state === 'claimed')
      expect(picks.handyPayPence).toBeGreaterThan(0);
    if (picks?.state === 'open') expect(picks.day).toBeNull();
    const shown = [
      post.title,
      post.district,
      ...post.parts.map((p) => p.title),
      // A job up for grabs, or booked for him, shows his pay; an unbooked one, nothing of it.
      picks && picks.action !== 'none' ? `£${(picks.handyPayPence / 100).toFixed(0)} for you` : null,
      picks?.urgent ? 'URGENT' : null,
      picks?.day ?? null,
    ]
      .filter((line): line is string => typeof line === 'string')
      .join('\n');
    return {
      post,
      observed: {
        shown,
        media: post.media.length,
        parts: post.parts.length,
        realMinutes: post.actualMinutes,
        action: picks?.action ?? 'none',
      },
    };
  }

  async function postId(): Promise<string> {
    const [row] = await t.admin<{ id: string }>(
      'select id from feed_posts where business_id = $1 and job_id = $2',
      [business.businessId, jobId],
    );
    expect(row, 'the job has its post').toBeDefined();
    return row!.id;
  }

  async function leadName(): Promise<string | null> {
    const [lead] = await t.admin<{ party: string }>(
      `select contractor_party_id as party from assignments where business_id = $1 and job_id = $2 and role = 'lead' and released_at is null`,
      [business.businessId, jobId],
    );
    return lead ? (names.get(lead.party) ?? 'someone else') : null;
  }

  async function unassigned(): Promise<{ reason: string; open: boolean } | null> {
    const [row] = await t.admin<{ reason: string; resolved_at: Date | null }>(
      `select reason, resolved_at from exceptions where business_id = $1 and job_id = $2 and kind = 'unassigned' order by raised_at desc limit 1`,
      [business.businessId, jobId],
    );
    return row ? { reason: row.reason, open: row.resolved_at === null } : null;
  }

  async function handymanFacts(name: string) {
    const partyId = handymen.get(name)!;
    const bar = await scoped((scope) => barredUntil(scope, partyId, new Date()));
    const lead = await leadName();
    let payShareOf: BeatObservation['payShareOf'] = null;
    if (lead && same(lead, name)) {
      payShareOf = 'handy_price';
    }
    return {
      claimBarred: bar !== null,
      payShareOf,
    };
  }

  async function refusal(response: Response): Promise<boolean> {
    if (response.ok) return false;
    expect([409, 422]).toContain(response.status);
    expect((await response.json()) as { error: string }).toMatchObject({ error: expect.any(String) });
    return true;
  }

  /** A payment books the nearest diary, so each paid fixture says who lives nearest; the rest tie. */
  async function seedCast(nearest: string | null): Promise<void> {
    for (const member of CAST) {
      const partyId = await addTestHandyman(t.db, business, {
        skills:
          options.noneFits === 'trade'
            ? ['plumbing']
            : options.drafted
              ? [...SKILLS, 'door_fitting', ...(options.oneHour ? ['general_fixing'] : [])]
              : SKILLS,
        base:
          member.far || options.noneFits === 'area'
            ? LONDON
            : nearest && firstName(member.name) !== nearest
              ? UP_THE_ROAD
              : BEESTON,
        radiusMiles: 10,
        rating: member.rating ?? null,
        days: [0, 1, 2, 3, 4, 5, 6],
        now: NOW,
        displayName: member.name,
      });
      const first = firstName(member.name);
      handymen.set(first, partyId);
      names.set(partyId, first);
      await scoped(async (scope) => {
        await vetHandyman(
          scope,
          {
            partyId,
            approved: !options.nobodyVetted && member.approved !== false,
            insuredUntil: member.insured === false ? ukDay(new Date(NOW.getTime() - DAY)) : '2027-11-01',
            by: BY,
          },
          NOW,
        );
        await linkLogin(scope, { partyId, provider: 'clerk', subject: `picks_${first}`, by: BY });
        await addIdentifier(scope, {
          partyId,
          address: { kind: 'phone_e164', value: member.phone },
          source: 'test',
          by: BY,
        });
      });
      phones.set(member.phone, first);
    }
  }

  /**
   * Her job: two lines priced by Handy's engine, nobody holding it, and the verdict on its scope. The
   * draft goes the real way: with customer picks on, the system approves it and queues its link.
   */
  async function seedJob(journey: Journey, verdict: 'confident' | 'unsure' | 'guide'): Promise<void> {
    const confident = verdict === 'confident';
    const customer = await scoped(async (scope) => {
      const partyId = randomUUID();
      await scope.tx.insert(schema.parties).values({
        id: partyId,
        businessId: scope.businessId,
        kind: 'person',
        displayName: journey.persona.name,
        createdFrom: 'seed',
      });
      await appendEvent(scope, {
        type: 'party.created',
        actor: BY,
        subjectId: partyId,
        payload: { kind: 'person', createdFrom: 'seed' },
        idempotencyKey: `picks-journey:party:${partyId}`,
        partyId,
      });
      await addIdentifier(scope, {
        partyId,
        address: { kind: 'phone_e164', value: CUSTOMER_PHONE },
        source: 'test',
        by: BY,
      });
      // Her job is in Beeston.
      await scope.tx
        .update(schema.properties)
        .set({
          latitude: BEESTON.latitude,
          longitude: BEESTON.longitude,
          locationSource: 'postcode',
          postcode: 'NG9 1AA',
        })
        .where(and_(scope.businessId, business.propertyId));
      await appendEvent(scope, {
        type: 'property.address_recorded',
        actor: BY,
        subjectId: business.propertyId,
        payload: {},
        idempotencyKey: `picks-journey:property:${business.propertyId}`,
      });
      return partyId;
    });
    const { travelPence } = options;
    if (travelPence !== undefined)
      await scoped((scope) =>
        setCostAssumptions(scope, { ...DEFAULT_COST_ASSUMPTIONS, additionalTravelPence: travelPence }, BY),
      );
    const fixture = await seedQuoteFixture(t.db, business, {
      handyman: '',
      customer,
      lead: false,
      ...(options.drafted
        ? {
            choice: {
              explanation: 'Three small jobs in one visit.',
              now: NOW,
              ...(options.oneHour ? { generalFixing: true } : {}),
            },
          }
        : {}),
    });
    jobId = fixture.jobId;
    token = fixture.token;
    const lines = options.oneHour ? 1 : options.drafted ? 3 : 2;
    await scoped((scope) =>
      judgeInstantPrice(scope, {
        quoteId: fixture.quoteId,
        jobId,
        scopeVersion: 1,
        modelConfident: confident,
        note: null,
        lineConfidences: Array<number>(lines).fill(confident ? 0.95 : 0.6),
        openQuestionImpacts: confident ? [] : ['high'],
        by: BY,
        attemptKey: `picks-journey:${jobId}`,
        now: NOW,
      }),
    );
    // Handy AI is always bookable since 22 Nov 2026: an unsure scope is sold at once, checked first.
    // The signed `picks-unclear` journeys predate that and play a range-only quote, which is now
    // Ben's guide override.
    if (verdict === 'guide')
      await scoped((scope) => overrideInstantPrice(scope, { jobId, instant: false, by: BY }, NOW));
    // She wrote to us on WhatsApp: her window is open.
    const arrived = await receiveMessage(
      t.db,
      business,
      {
        channel: 'whatsapp',
        from: CUSTOMER_PHONE,
        to: business.businessPhone,
        body: 'Hi, can you fix my tap and put up some shelves?',
        providerMessageId: `SM${randomUUID()}`,
      },
      { now: () => NOW },
    );
    expect(arrived.outcome).toBe('recorded');
  }

  const toHer = () =>
    providers.messaging.sent.filter((wire) => wire.to === CUSTOMER_PHONE).map((w) => w.body);

  const blank = (): BeatObservation => ({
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
  });

  /** Every WhatsApp message to a handyman so far, as his first name. */
  const toHandymen = () =>
    providers.messaging.sent
      .filter((wire) => wire.channel === 'whatsapp')
      .map((wire) => [...phones].find(([phone]) => wire.to.includes(phone))?.[1])
      .filter((name): name is string => !!name);

  async function observe(before: {
    sent: number;
    alerts: number;
    card: { reason: string; open: boolean } | null;
  }) {
    const observed = blank();
    observed.alerted = [...new Set(toHandymen().slice(before.alerts))];
    const sent = toHer().slice(before.sent);
    observed.received = sent;
    observed.channel = sent.length ? 'whatsapp' : null;
    observed.template = sent.length ? false : null;
    const [job] = await t.admin<{ stage: string }>(
      'select stage from jobs where business_id = $1 and id = $2',
      [business.businessId, jobId],
    );
    const accepted = ['accepted', 'scheduled', 'in_progress', 'done'].includes(job!.stage);
    observed.quote = accepted ? 'accepted' : 'sent';
    const [paid] = await t.admin<{ n: number }>(
      `select count(*)::int as n from checkouts where business_id = $1 and job_id = $2 and status = 'paid'`,
      [business.businessId, jobId],
    );
    observed.booked = paid!.n > 0;
    const [open] = await t.admin<{ n: number }>(
      'select count(*)::int as n from exceptions where business_id = $1 and job_id = $2 and resolved_at is null',
      [business.businessId, jobId],
    );
    observed.forBen = open!.n > 0;
    const card = await unassigned();
    if (card?.open && (!before.card?.open || before.card.reason !== card.reason))
      observed.notices.push(card.reason);
    const lead = await leadName();
    observed.handymanHolds = lead !== null;
    observed.heldBy = lead;
    observed.pricePage = await pricePage();
    const [booking] = await t.admin<{ first_day: string }>(
      `select to_char(first_day, 'YYYY-MM-DD') as first_day from bookings where business_id = $1 and job_id = $2 and status = 'confirmed' and not offer_hold`,
      [business.businessId, jobId],
    );
    observed.bookedFor = booking
      ? new Date(`${booking.first_day}T12:00:00Z`).toLocaleDateString('en-GB', {
          weekday: 'long',
          timeZone: 'Europe/London',
        })
      : null;
    return observed;
  }

  return {
    probe: () => ({
      app,
      jobId,
      quotePath: (route, extra) => quotePath(route, extra),
      publicPost,
      pay,
      settle,
      referenceOf,
      deliver,
      deliverExpired,
      refuseCard,
      runQueue,
      claim: async (as) => call('feedClaim', as, { postId: await postId() }, {}),
      drop: async (as) => call('feedDrop', as, { postId: await postId() }, {}),
      tap: async (as, step) => call('jobProgress', as, { jobId }, { step }),
      desk: async (key, params, body) => call(key, 'operator', params, body),
      command: async (as, key, body) => call(key, as, { jobId }, body),
      nameOf: (partyId) => [...handymen].find(([, id]) => id === partyId)![0],
      photos: store,
      settleBalance: async (reference) => {
        payments.settlePayment(reference, new Date());
        return deliver(reference);
      },
      handymanId: (first) => handymen.get(first)!,
      ownDiary: async (first) => {
        const answer = await call('handymanAvailability', first, { partyId: handymen.get(first)! });
        return (await answer.json()) as HandymanAvailabilityView;
      },
      changeOwnDiary: async (first, change) => {
        const params = { partyId: handymen.get(first)! };
        const answer = await call('setHandymanAvailability', first, params, change);
        return (await answer.json()) as AvailabilityChangeView;
      },
      feedPost,
      assign: async (name) =>
        call(
          'reassignException',
          'operator',
          { exceptionId: exceptionKey.unassigned(jobId) },
          { contractorPartyId: handymen.get(name)! },
        ),
      toHer,
      toHandyman: (name) =>
        providers.messaging.sent
          .filter((wire) => [...phones].some(([phone, first]) => first === name && wire.to.includes(phone)))
          .map((wire) => wire.body),
    }),
    async prepare(journey) {
      // Let us pick is a date option of the quote, which the quote agent's draft carries.
      if (journey.fixture === 'picks-flexible') options.drafted = true;
      payments = createFakePaymentProvider({ now: () => new Date() });
      await seedCast(
        journey.fixture === 'picks-claimed' ? 'Dev' : journey.fixture === 'picks-unclear' ? null : 'Joel',
      );
      if (options.nobodyVetted)
        await scoped((scope) =>
          vetHandyman(
            scope,
            { partyId: business.parties.contractor, approved: false, insuredUntil: null, by: BY },
            NOW,
          ),
        );
      await scoped(async (scope) => {
        await writeSetting(scope, { key: 'app.public_origin', value: APP_ORIGIN, by: BY });
        // The founder has had the alert and notice templates approved and configured their ContentSids.
        await writeSetting(scope, {
          key: APPROVED_TEMPLATE_SETTING,
          value: {
            [PICKS_JOB_ALERT_TEMPLATE]: { approved: true, id: ALERT_SID },
            [HANDYMAN_NOTICE_TEMPLATE]: { approved: true, id: NOTICE_SID },
          },
          by: BY,
        });
      });
      if (options.fastTrack)
        await scoped((scope) =>
          setQuotingSetting(scope, 'quoting.fast_track', { mode: 'on', ...options.fastTrack! }, BY),
        );
      await seedJob(
        journey,
        options.unsure ? 'unsure' : journey.fixture === 'picks-unclear' ? 'guide' : 'confident',
      );
      const expiresAt = new Date(NOW.getTime() + 400 * DAY);
      app = createApp({
        auth: {
          db: t.db,
          provider: createStubAuthProvider({
            ...Object.fromEntries(
              [...handymen.keys()].map((name) => [
                name,
                { provider: 'clerk' as const, subject: `picks_${name}`, expiresAt },
              ]),
            ),
            operator: { provider: 'clerk', subject: 'user_seedoperator', expiresAt },
          }),
          clerkWebhookSigningSecret: null,
          now: () => new Date(),
        },
        photos: store,
        notices,
        quotePage: {
          payments,
          documents: createFakeDocumentStore(),
          paymentWebhookSecretFor: () => SECRET,
          publicBaseUrl: `${API}/`,
          webBaseUrl: WEB,
        },
      } as Parameters<typeof createApp>[0]);
      if (journey.fixture === 'picks-claimed') {
        // Ruth booked Handy's price for Wednesday morning, under 48 hours away, and the job is Dev's:
        // her payment booked it to him and his hour to hand it back has passed, from when it stands as
        // a job he claimed does.
        await runQueue();
        await publicPost(quotePath('open'));
        await pay(
          await publicPost(quotePath('bookInstant'), {
            day: '2026-11-25',
            slot: 'am',
            paymentOption: 'deposit_then_balance',
          }),
        );
        await runQueue();
        vi.setSystemTime(Date.now() + 61 * 60_000);
        await runQueue();
        expect(await leadName()).toBe('Dev');
        providers.messaging.sent.length = 0;
      }
    },

    async play(beat: Beat): Promise<BeatObservation> {
      const before = { sent: toHer().length, alerts: toHandymen().length, card: await unassigned() };
      const as = 'handyman' in beat ? beat.handyman : null;
      let extra: Partial<BeatObservation> = {};
      switch (beat.do) {
        case 'clock':
          vi.setSystemTime(
            Date.now() + ((beat.days ?? 0) * 24 * 60 + (beat.hours ?? 0) * 60 + (beat.minutes ?? 0)) * 60_000,
          );
          return blank();
        case 'run':
          break;
        case 'open_quote':
          await publicPost(quotePath('open'));
          break;
        case 'book': {
          if ('with' in beat && beat.with) throw new Error('there is no named offer to book');
          const ahead = (days: number) => ukDay(new Date(Date.now() + days * DAY));
          await pay(
            await publicPost(quotePath('bookInstant'), {
              ...(beat.flexible
                ? { tier: 'relax', notDays: (beat.notDays ?? []).map(ahead) }
                : { day: ahead(beat.daysAhead ?? 1), slot: 'am' }),
              paymentOption: 'deposit_then_balance',
            }),
          );
          break;
        }
        case 'handyman_feed':
          break;
        case 'handyman_claim': {
          const day = (await feedPost(as!)).post?.picks?.flexible?.days[0]?.day;
          const response = await call('feedClaim', as!, { postId: await postId() }, day ? { day } : {});
          extra = { refusedWithReason: await refusal(response) };
          break;
        }
        case 'handyman_drop': {
          const response = await call('feedDrop', as!, { postId: await postId() }, {});
          extra = { refusedWithReason: await refusal(response) };
          break;
        }
        default:
          throw new Error(`the picks door does not play ${beat.do}`);
      }
      await runQueue();
      const observed = await observe(before);
      if (as) {
        const facts = await handymanFacts(as);
        const { observed: feed } = await feedPost(as);
        return { ...observed, ...facts, feed, ...extra };
      }
      return { ...observed, ...extra };
    },
  };
}

const and_ = (businessId: string, propertyId: string) =>
  sqlAnd(schema.properties.businessId, businessId, schema.properties.id, propertyId);
function sqlAnd(a: AnyColumn, av: string, b: AnyColumn, bv: string) {
  return and(eq(a, av), eq(b, bv));
}

const PICKS_JOURNEYS = [
  'instant-booking-claimed',
  'named-offers-and-pick',
  'unclear-job-no-offers',
  'offer-lapses-after-a-day',
  'dropped-claim',
  'flexible-job-picked',
];

for (const id of PICKS_JOURNEYS)
  it(`plays ${id} through the price page, the Feed and picks' clocks`, async () => {
    const { journeys, problems } = loadJourneys();
    expect(problems).toEqual([]);
    const journey = journeys.find((j) => j.id === id);
    expect(journey).toBeDefined();
    const report = await playJourney(picksDoor(), { ...journey!, pending: undefined });
    const failures = report.failures.filter((line) => {
      const key = line.split(':')[0]!;
      return !WAITING[key];
    });
    expect(failures).toEqual([]);
  }, 300_000);

/**
 * A payment that books her day is the moment her dated confirmation falls due and the moment she would
 * be told his name (ruling 276). Intent: she gets one message there, not two.
 */
describe('a payment that books her day', () => {
  it('sends her one message: the confirmation with his name, the day and the arrival window', async () => {
    const { journeys } = loadJourneys();
    const journey = journeys.find((j) => j.id === 'instant-booking-claimed')!;
    const door = picksDoor();
    await door.prepare(journey);
    const { quotePath, publicPost, pay, runQueue, toHer } = door.probe();
    await runQueue();
    await publicPost(quotePath('open'));
    const before = toHer().length;
    await pay(
      await publicPost(quotePath('bookInstant'), {
        day: '2026-11-25',
        slot: 'am',
        paymentOption: 'deposit_then_balance',
      }),
    );
    await runQueue();

    expect(toHer().slice(before)).toEqual([
      "Hi Hannah, you're booked with Joel on Wednesday 25 November 2026, arriving between 9am and 1pm. We'll message you when he sets off.",
    ]);
  }, 300_000);
});

/**
 * The Christmas offer's gift under customer picks (HAO-723, the captain's choice to show it on every
 * quote): nobody holds the job when she pays, so the gift is chosen from the trades any cleared handyman
 * does and goes with the booking to the handyman whose diary holds her day.
 */
describe('the offer’s gift under customer picks', () => {
  it('is taken at Handy’s price, booked with her day to the handyman who holds it, and paid for by the business', async () => {
    const { journeys } = loadJourneys();
    const journey = journeys.find((j) => j.id === 'instant-booking-claimed')!;
    const door = picksDoor();
    await door.prepare(journey);
    const {
      app,
      jobId,
      quotePath,
      publicPost,
      pay,
      runQueue,
      command,
      nameOf,
      photos,
      settleBalance,
      desk,
      claim,
      drop,
    } = door.probe();
    await runQueue();
    await publicPost(quotePath('open'));
    const scoped = <T>(work: Parameters<typeof withBusiness<T>>[2]) => withBusiness(t.db, business, work);
    // The seeded handymen do plumbing and shelving; the business's small jobs are named by their own trades.
    const profiles = await t.admin<{
      party_id: string;
      skills: string[];
      accreditations: string[];
      radius_miles: number;
      base_latitude: number | null;
      base_longitude: number | null;
    }>(
      `select party_id, skills, accreditations, radius_miles, base_latitude, base_longitude from contractor_profiles where business_id = $1`,
      [business.businessId],
    );
    await scoped(async (scope) => {
      for (const profile of profiles)
        await setContractorProfile(
          scope,
          {
            partyId: profile.party_id,
            skills: [...profile.skills, 'silicone_sealant'],
            accreditations: profile.accreditations,
            radiusMiles: profile.radius_miles,
            base:
              profile.base_latitude === null || profile.base_longitude === null
                ? null
                : { latitude: profile.base_latitude, longitude: profile.base_longitude },
            by: BY,
          },
          new Date(Date.now() + 60_000),
        );
      await setOffers(
        scope,
        {
          offers: [
            {
              key: 'christmas-2026',
              name: 'Christmas offer',
              pageWords: 'Book a job over £100 and get one small job on us.',
              whatsappWords: 'Hi Handy, I’d like the Christmas offer',
              start: new Date(Date.now() - DAY).toISOString(),
              end: new Date(Date.now() + 30 * DAY).toISOString(),
              snow: true,
              gift: {
                minQuotePence: 10_000,
                firstTimeOnly: false,
                excludeQuotedCategories: false,
                maxMinutes: 45,
                handymanPayBps: 10_000,
              },
            },
          ],
        },
        BY,
      );
      await tagJobWithOffer(scope, {
        jobId,
        offerKey: 'christmas-2026',
        source: 'form',
        by: BY,
        at: new Date(),
        whileLive: false,
      });
    });

    const view = QuotePageView.parse(await (await app.request(`${API}${quotePath('view')}`)).json());
    expect(view.welcomeGift?.offerName).toBe('Christmas offer');
    const gift = view.welcomeGift!.options[0]!.id;

    const started = await publicPost(quotePath('bookInstant'), {
      day: '2026-11-25',
      slot: 'am',
      paymentOption: 'deposit_then_balance',
      gift,
    });
    expect(started.status).toBe(200);
    expect(
      await t.admin(`select welcome_gift->>'skuId' as sku from checkouts where job_id = $1`, [jobId]),
    ).toEqual([{ sku: gift }]);
    await pay(started);
    await runQueue();

    const [booking] = await t.admin<{ handyman: string }>(
      `select contractor_party_id as handyman from bookings where job_id = $1 and status = 'confirmed' and not offer_hold`,
      [jobId],
    );
    expect(booking?.handyman).toBeTruthy();
    expect(
      await t.admin<{ assignee: string | null }>(
        `select assignee_party_id as assignee from tasks where job_id = $1 and title like 'Welcome gift:%'`,
        [jobId],
      ),
    ).toEqual([{ assignee: booking!.handyman }]);
    const [gifts] = await t.admin<{ pence: string }>(
      `select coalesce(sum(case when direction = 'debit' then amount_pence else -amount_pence end), 0) as pence from ledger_postings where job_id = $1 and account = 'welcome_gifts'`,
      [jobId],
    );
    expect(Math.abs(Number(gifts!.pence))).toBeGreaterThan(0);

    // One figure for the handyman on every screen: the pay he agreed, with the gift's pay in it.
    const handyman = booking!.handyman;
    const agreed = await scoped((scope) => liveAgreedPayOf(scope, jobId));
    expect(agreed).toMatchObject({ contractorPartyId: handyman, basis: 'assigned' });
    // The gift is £65 with £10.83 VAT inside, paid at 100% of his share: half of the £54.17 left, to the whole pound.
    expect(
      await t.admin(
        `select welcome_gift->>'listPricePence' as list, welcome_gift->>'vatPence' as vat from checkouts where job_id = $1`,
        [jobId],
      ),
    ).toEqual([{ list: '6500', vat: '1083' }]);
    expect(agreed!.giftPence).toBe(2_700);
    expect(agreed!.labourPence).toBe(8_800);
    expect(agreed!.totalPence).toBe(11_500);
    expect(agreed!.totalPence).toBe(agreed!.labourPence + agreed!.routeBandPence + agreed!.giftPence);
    const now = new Date();
    expect((await scoped((scope) => quoteForHandyman(scope, handyman, jobId)))?.payPence).toBe(
      agreed!.totalPence,
    );
    const work = await scoped((scope) => handymanWork(scope, handyman));
    const onWork = [
      ...(work.booked ?? []),
      ...work.quoted,
      ...(work.verifying ?? []),
      ...(work.completed ?? []),
    ].find((card) => card.jobId === jobId);
    expect(onWork?.pay?.approvedPayPence).toBe(agreed!.totalPence);
    const day = await scoped((scope) => suggestedDay(scope, handyman, now));
    expect(day.stops.find((stop) => stop.jobId === jobId)?.payPence).toBe(agreed!.totalPence);
    // The Feed after the booking shows the same figure, not the quote's.
    const mine = await scoped((scope) => feedMine(scope, handyman, now));
    const [post] = (await t.admin(`select id from feed_posts where job_id = $1`, [jobId])) as Array<{
      id: string;
    }>;
    const postId = post?.id;
    expect(mine.items.find((item) => item.postId === postId)?.picks.handyPayPence).toBe(agreed!.totalPence);

    // He hands it back inside the hour, and another cleared handyman claims the reopened job. The first
    // handyman's row stays as history; the second gets his own row of the same pay, and sees it on every screen.
    const [hold] = await t.admin<{ id: string }>(
      `select id from job_claims where job_id = $1 and status = 'claimed'`,
      [jobId],
    );
    expect(hold).toBeTruthy();
    expect((await drop(nameOf(handyman))).status).toBe(200);
    expect(await scoped((scope) => liveAgreedPayOf(scope, jobId))).toBeNull();
    const history = await t.admin<{ contractor: string; total: string }>(
      `select contractor_party_id as contractor, (labour_pence + route_band_pence + gift_pence)::text as total from agreed_pay where job_id = $1 order by revision`,
      [jobId],
    );
    expect(history).toEqual([{ contractor: handyman, total: '11500' }]);
    // The first of the other cleared handymen whose diary has the day takes it up.
    const reclaimedAt = new Date();
    let other: string | null = null;
    for (const candidate of profiles.filter((profile) => profile.party_id !== handyman)) {
      // A seeded profile the door never registered by name cannot act through it.
      let name: string;
      try {
        name = nameOf(candidate.party_id);
      } catch {
        continue;
      }
      if ((await claim(name)).status === 200) {
        other = candidate.party_id;
        break;
      }
    }
    expect(other).not.toBeNull();
    await runQueue();
    const second = await scoped((scope) => liveAgreedPayOf(scope, jobId));
    expect(second).toMatchObject({ contractorPartyId: other, totalPence: 11_500 });
    // Each assignment counts its own revisions from 1, so the two rows have no order to read: two distinct rows.
    const rows = await t.admin<{ contractor: string }>(
      `select contractor_party_id as contractor from agreed_pay where job_id = $1`,
      [jobId],
    );
    expect(rows.map((r) => r.contractor).sort()).toEqual([handyman, other!].sort());
    const seen = async (who: string) => {
      const work = await scoped((scope) => handymanWork(scope, who));
      const card = [...(work.booked ?? []), ...work.quoted, ...(work.verifying ?? [])].find(
        (c) => c.jobId === jobId,
      );
      const stop = (await scoped((scope) => suggestedDay(scope, who, reclaimedAt))).stops.find(
        (s) => s.jobId === jobId,
      );
      const feed = (await scoped((scope) => feedMine(scope, who, reclaimedAt))).items.find(
        (item) => item.postId === postId,
      );
      return { work: card?.pay?.approvedPayPence, day: stop?.payPence, feed: feed?.picks.handyPayPence };
    };
    expect(await seen(other!)).toEqual({ work: 11_500, day: 11_500, feed: 11_500 });
    // The handyman who handed it back keeps no pay on his Work or Day, and his Feed shows the job's quote
    // figure (the labour alone, before the gift), never the next handyman's 11,500p.
    expect(await seen(handyman)).toEqual({ work: undefined, day: undefined, feed: agreed!.labourPence });

    // The job goes on to the end with the second handyman alone: his pay, with the gift's in it, is what
    // is signed off, paid out and put on his statement; the one who handed it back is owed nothing.
    const successor = nameOf(other!);
    await scoped((scope) =>
      recordEarlyStartRequest(
        scope,
        { jobId, how: 'message', wording: 'Yes, start as booked', by: BY },
        new Date(),
      ),
    );
    for (const step of ['on_my_way', 'arrived'] as const)
      expect((await command(successor, 'jobProgress', { step })).status).toBe(200);
    const png = Uint8Array.from(
      Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
        'base64',
      ),
    );
    const tasks = await t.admin<{ id: string }>(`select id from tasks where job_id = $1`, [jobId]);
    for (const task of tasks)
      for (const kind of ['before', 'after'] as const) {
        const input = {
          jobId,
          byPartyId: other!,
          taskId: task.id,
          kind,
          contentType: 'image/png',
          byteLength: png.length,
          sha256: createHash('sha256').update(png).digest('hex'),
        };
        const upload = await prepareJobFile(t.db, business, input, photos);
        if (!('durability' in upload))
          expect(await photos.receive(upload.url.slice('/object-uploads/'.length), png, 'image/png')).toBe(
            true,
          );
        await confirmJobFile(t.db, business, { ...input, documentId: upload.documentId }, photos);
      }
    expect((await command(successor, 'jobComplete', { nothingToReport: true })).status).toBe(200);
    const verdict = await publicPost(quotePath('completion'), { verdict: 'happy' });
    expect(verdict.status).toBe(200);
    const balanceRef = QuotePageView.parse(await verdict.json())
      .booking!.balancePayUrl!.split('/')
      .at(-1)!;
    expect(await settleBalance(balanceRef)).toBeTruthy();
    await scoped(async (scope) => {
      await setContractorTaxProfile(scope, {
        partyId: other!,
        legalName: 'Picks Successor',
        address: { line1: '3 Test Street', town: 'Nottingham', postcode: 'NG5 2BB' },
        cisStatus: 'registered_net',
        utr: '1234567890',
        cisVerificationReference: 'V0000000001',
        cisVerifiedAt: new Date(),
        by: BY,
      });
      await setMoneySetting(scope, 'cis.employer_reference', '000/XX00000', BY);
      await acceptContractorAgreement(scope, {
        partyId: other!,
        acceptedAt: new Date(),
        by: partyActor(other!),
      });
    });
    const signed = await desk('signOffJob', { jobId }, {});
    expect(signed.status).toBe(200);
    // The gift's pay is in his labour (11,500p), less the scheme's 20% (9,200p to transfer); nothing is owed to the first handyman.
    const payouts = await t.admin<{ id: string; contractor: string; labour: number; net: number }>(
      `select id, contractor_party_id as contractor, labour_pence as labour, net_pence as net from payouts where job_id = $1`,
      [jobId],
    );
    expect(payouts).toEqual([
      expect.objectContaining({ contractor: other, labour: agreed!.totalPence, net: 9_200 }),
    ]);
    const statement = await scoped((scope) => jobStatementFor(scope, payouts[0]!.id));
    expect(statement.labourPence).toBe(payouts[0]!.labour);
    const transfer = await desk(
      'recordManualPayout',
      { jobId },
      {
        reference: 'PICKS-TRANSFER-1',
        paidOn: new Date().toISOString().slice(0, 10),
        amountPence: payouts[0]!.net,
        verified: true,
      },
    );
    expect(transfer.status).toBe(200);
    expect(await t.admin('select status from payouts where id = $1', [payouts[0]!.id])).toEqual([
      { status: 'paid' },
    ]);
    expect((await scoped((scope) => jobStatementFor(scope, payouts[0]!.id))).labourPence).toBe(
      payouts[0]!.labour,
    );
  }, 300_000);
});

/**
 * Fast-track (the founder's decision of 22 Nov 2026): Handy's instant price sold with a premium for
 * booking now. The page shows the fast-track figure, the checkout charges it with the premium as its
 * own line, and the handyman it goes to is paid his share of the base price: Handy keeps the
 * premium. The handymen's band stays round the base price.
 */
describe('fast-track', () => {
  it('charges the fast-track figure with the premium as its own line, and pays the handyman on the base', async () => {
    const { journeys } = loadJourneys();
    const journey = journeys.find((j) => j.id === 'instant-booking-claimed')!;
    const door = picksDoor({ fastTrack: { premiumBps: 1000 } });
    await door.prepare(journey);
    const { app, jobId, quotePath, publicPost, pay, runQueue, feedPost } = door.probe();
    await runQueue();
    await publicPost(quotePath('open'));

    const scoped = <T>(work: Parameters<typeof withBusiness<T>>[2]) => withBusiness(t.db, business, work);
    const range = (await scoped((scope) => guideRangeOf(scope, jobId)))!;
    const base = range.handyPricePence;
    const premium = Math.round((base * 1000) / 1_000_000) * 100;
    expect(premium).toBeGreaterThan(0);

    const view = QuotePicksView.parse(await (await app.request(`${API}${quotePath('picks')}`)).json());
    expect(view.instant).toMatchObject({ totalPence: base + premium, fastTrack: { premiumPence: premium } });
    // The guide band stays round the base price.
    // The band is on labour only: the materials in the price do not move with it.
    const handyMaterialsPence = range.materials.reduce(
      (sum, line) =>
        sum +
        lineMaterialsAtMarkup(
          line.items.map((item) => ({ ...item, ref: item.ref ?? item.name })),
          range.materialsMarkupBps,
        ),
      0,
    );
    expect(range).toMatchObject(priceBand(base, 10, handyMaterialsPence));
    // The quote page reads the premium back as its own amount, so its rows add up to the total: on
    // the quote, on each date tier, and on the price of a choice.
    const page = QuotePageView.parse(await (await app.request(`${API}${quotePath('view')}`)).json());
    const jobsPence = page.quote!.lines.reduce((sum, line) => sum + line.pricePence, 0);
    expect(page.quote!.fastTrackPence).toBe(premium);
    expect(page.quote!.totalPence).toBe(jobsPence + premium);
    for (const tier of page.quote!.dateTiers) expect(tier.fastTrackPence).toBeGreaterThan(0);
    const choice = QuoteChoicePrice.parse(await (await publicPost(quotePath('price'), {})).json());
    expect(choice.fastTrackPence).toBe(premium);
    expect(choice.totalPence).toBe(jobsPence + premium);

    const started = await publicPost(quotePath('bookInstant'), {
      day: '2026-11-25',
      slot: 'am',
      paymentOption: 'deposit_then_balance',
    });
    expect(started.status).toBe(200);
    const [checkout] = await t.admin<{ lines: PricedLine[]; due: number }>(
      `select lines, amount_pence as due from checkouts where business_id = $1 and job_id = $2 order by created_at desc limit 1`,
      [business.businessId, jobId],
    );
    expect(checkout!.lines.filter((line) => line.category === 'fast_track_fee')).toEqual([
      expect.objectContaining({ kind: 'fee', grossPence: premium }),
    ]);
    expect(checkout!.lines.reduce((sum, line) => sum + line.grossPence, 0)).toBe(view.instant!.totalPence);
    expect(checkout!.due).toBe(view.instant!.depositPence);
    await pay(started);
    await runQueue();

    // The invoice shows the premium as its own line; his labour, and so his pay, is the base price's.
    const [invoice] = await t.admin<{ lines: PricedLine[] }>(
      `select lines from invoices where business_id = $1 and job_id = $2`,
      [business.businessId, jobId],
    );
    expect(invoice!.lines.some((line) => line.category === 'fast_track_fee' && line.kind === 'fee')).toBe(
      true,
    );
    const version = (await scoped((scope) => loadQuoteVersion(scope, range.versionId)))!;
    expect(payoutLines(invoice!.lines).labourPence).toBe(
      payoutLines(pricedLinesOfQuote(version.lines)).labourPence,
    );

    // The paid job on his Feed: his pay at the base price, never the price she paid.
    const { post } = await feedPost('Joel');
    expect(post?.picks).toMatchObject({ state: 'claimed' });
    expect(post!.picks!.handyPayPence).toBe(range.handyPayPence);
  }, 300_000);
});

/**
 * The approved plan for quotes to send themselves (December 2026): a job nobody fits (no handyman
 * approved and insured, or none of those who are doing all its trades and working where it is; the
 * seed's own handyman does plumbing only) raises no card. The customer is told once, and the price
 * goes by itself once a handyman who fits it has joined.
 */
describe('nobody to take it', () => {
  it.each([
    { nobody: 'vetted', options: { nobodyVetted: true }, id: 'instant-booking-claimed' },
    { nobody: 'vetted', options: { nobodyVetted: true }, id: 'unclear-job-no-offers' },
    { nobody: 'doing shelves', options: { noneFits: 'trade' as const }, id: 'instant-booking-claimed' },
    { nobody: 'working in Beeston', options: { noneFits: 'area' as const }, id: 'unclear-job-no-offers' },
  ])(
    'nobody $nobody: tells her once, raises no card and sends the price of $id once a handyman fits',
    async ({ options, id }) => {
      const { journeys } = loadJourneys();
      const door = picksDoor(options);
      await door.prepare(journeys.find((j) => j.id === id)!);
      const { jobId, runQueue, toHer } = door.probe();
      const scoped = <T>(work: Parameters<typeof withBusiness<T>>[2]) => withBusiness(t.db, business, work);
      const held = async () => ({
        cards: await t.admin(
          `select reason from exceptions where business_id = $1 and job_id = $2 and resolved_at is null`,
          [business.businessId, jobId],
        ),
        versions: await t.admin(
          `select v.status from quote_versions v join quotes q on q.business_id = v.business_id and q.id = v.quote_id
            where q.business_id = $1 and q.job_id = $2`,
          [business.businessId, jobId],
        ),
        links: toHer().filter((body) => body.includes(`${WEB}/q/`)).length,
        told: toHer().length,
      });
      // The draft's row takes the database's own clock, so the sweep runs after that, and she writes
      // again to keep her WhatsApp window open.
      const sweep = async (minutes: number) => {
        vi.setSystemTime(new Date(vi.getRealSystemTime() + minutes * 60_000));
        await receiveMessage(
          t.db,
          business,
          {
            channel: 'whatsapp',
            from: CUSTOMER_PHONE,
            to: business.businessPhone,
            body: 'Any news on a price?',
            providerMessageId: `SM${randomUUID()}`,
          },
          { now: () => new Date() },
        );
        await watchUnsentQuotes(t.db, business, { now: new Date() });
        await runQueue();
      };
      await runQueue();
      for (const minutes of [30, 60]) {
        await sweep(minutes);
        expect(await held(), `${minutes} minutes on`).toEqual({
          cards: [],
          versions: [{ status: 'draft' }],
          links: 0,
          told: 1,
        });
      }

      const partyId = await addTestHandyman(t.db, business, {
        skills: SKILLS,
        base: BEESTON,
        radiusMiles: 10,
        rating: null,
        days: [0, 1, 2, 3, 4, 5, 6],
        now: new Date(),
        displayName: 'Asha Cole',
      });
      await scoped((scope) =>
        vetHandyman(scope, { partyId, approved: true, insuredUntil: '2027-11-01', by: BY }, new Date()),
      );
      await sweep(90);
      // The job sold by guide range only has nothing to book, so once somebody fits it is Ben's.
      expect(await held()).toEqual({
        cards: id === 'unclear-job-no-offers' ? [{ reason: 'ben_owns' }] : [],
        versions: [{ status: 'approved' }],
        links: 1,
        told: 2,
      });
    },
    300_000,
  );

  // STRATEGY.md: no quote goes out below the contribution floor. Ben choosing who does the job does
  // not pass its price.
  it('keeps a price under the floor a draft for Ben when he places the job nobody could take', async () => {
    const { journeys } = loadJourneys();
    // Other travel cost the drafted price's contribution cannot cover.
    const door = picksDoor({ nobodyVetted: true, drafted: true, travelPence: 1_000_00 });
    await door.prepare(journeys.find((j) => j.id === 'instant-booking-claimed')!);
    const { jobId, runQueue, toHer, handymanId } = door.probe();
    const held = async () => ({
      cards: await t.admin(
        `select reason from exceptions where business_id = $1 and job_id = $2 and resolved_at is null
          order by reason`,
        [business.businessId, jobId],
      ),
      versions: await t.admin(
        `select v.status from quote_versions v join quotes q on q.business_id = v.business_id and q.id = v.quote_id
          where q.business_id = $1 and q.job_id = $2`,
        [business.businessId, jobId],
      ),
      links: toHer().filter((body) => body.includes(`${WEB}/q/`)).length,
    });
    await runQueue();
    const drafted = { cards: [{ reason: 'quote_economics' }], versions: [{ status: 'draft' }], links: 0 };
    expect(await held()).toEqual(drafted);

    await withBusiness(t.db, business, async (scope) =>
      assignByOperator(
        scope,
        {
          jobId,
          contractorPartyId: handymanId('Joel'),
          by: (await loadPrincipal(scope, business.parties.operator))!,
        },
        new Date(),
      ),
    );
    vi.setSystemTime(new Date(vi.getRealSystemTime() + 30 * 60_000));
    await runQueue();
    expect(await held()).toEqual(drafted);
  }, 300_000);
});

/**
 * Handy AI always bookable (the founder's decision of 22 Nov 2026): a job whose scope the quote agent
 * was unsure of is sold at once all the same, at the price of a sure one (the fixed-price guarantee on
 * top was dropped in December 2026). Paid for, its handyman is asked to check the work, against her
 * photos where there are any. The handyman's pay stays his share of the base price.
 */
describe('check first', () => {
  it('sells an unsure job at its base price with no guarantee line, and asks the handyman to check the work', async () => {
    const { journeys } = loadJourneys();
    const journey = journeys.find((j) => j.id === 'instant-booking-claimed')!;
    const door = picksDoor({ unsure: true });
    await door.prepare(journey);
    const { app, jobId, quotePath, publicPost, pay, runQueue, feedPost, toHandyman } = door.probe();
    await runQueue();
    await publicPost(quotePath('open'));

    const scoped = <T>(work: Parameters<typeof withBusiness<T>>[2]) => withBusiness(t.db, business, work);
    const range = (await scoped((scope) => guideRangeOf(scope, jobId)))!;

    const view = QuotePicksView.parse(await (await app.request(`${API}${quotePath('picks')}`)).json());
    expect(view.mode).toBe('instant');
    expect(view.guide).toBeNull();
    expect(view.instant).toMatchObject({
      totalPence: range.handyPricePence,
      checkFirst: true,
      fastTrack: null,
    });
    const page = QuotePageView.parse(await (await app.request(`${API}${quotePath('view')}`)).json());
    const jobsPence = page.quote!.lines.reduce((sum, line) => sum + line.pricePence, 0);
    expect(page.quote!.fixedPriceCoverPence).toBeUndefined();
    // The jobs add to £204, £4 over a £50 step, so the page opens at £199 with no guarantee line added.
    expect(jobsPence).toBe(range.handyPricePence);
    expect(page.quote!.totalPence).toBe(19_900);
    const choice = QuoteChoicePrice.parse(await (await publicPost(quotePath('price'), {})).json());
    expect(choice.totalPence).toBe(19_900);

    const started = await publicPost(quotePath('bookInstant'), {
      day: '2026-11-25',
      slot: 'am',
      paymentOption: 'deposit_then_balance',
    });
    expect(started.status).toBe(200);
    const [checkout] = await t.admin<{ lines: PricedLine[]; due: number }>(
      `select lines, amount_pence as due from checkouts where business_id = $1 and job_id = $2 order by created_at desc limit 1`,
      [business.businessId, jobId],
    );
    expect(checkout!.lines.filter((line) => line.category === 'fixed_price_cover_fee')).toEqual([]);
    // Charged at the stepped £199 the page showed, not the picks view's £204.
    expect(checkout!.lines.reduce((sum, line) => sum + line.grossPence, 0)).toBe(19_900);
    expect(checkout!.due).toBe(6_700);
    await pay(started);
    await runQueue();

    // The approved plan for quotes to send themselves (December 2026): the job is its handyman's to
    // check, and no card waits on anyone.
    const cards = await t.admin<{ kind: string; reason: string }>(
      `select kind, reason from exceptions where business_id = $1 and job_id = $2 and resolved_at is null`,
      [business.businessId, jobId],
    );
    expect(cards).toEqual([]);
    // This journey's customer sent no photos, so he is not told to look at any.
    expect(
      toHandyman('Joel').filter((body) => body.includes('There are no photos, so check the work')),
    ).toHaveLength(1);

    // No guarantee line is charged: the invoice's labour is the base price's less the £5 the step took off.
    const [invoice] = await t.admin<{ lines: PricedLine[] }>(
      `select lines from invoices where business_id = $1 and job_id = $2`,
      [business.businessId, jobId],
    );
    expect(invoice!.lines.some((l) => l.category === 'fixed_price_cover_fee')).toBe(false);
    const version = (await scoped((scope) => loadQuoteVersion(scope, range.versionId)))!;
    expect(payoutLines(invoice!.lines).labourPence).toBe(
      payoutLines(pricedLinesOfQuote(version.lines)).labourPence - 500,
    );
    const { post } = await feedPost('Joel');
    expect(post!.picks).toMatchObject({ state: 'claimed', handyPayPence: range.handyPayPence });
  }, 300_000);
});

/**
 * The jobs she keeps: with lines crossed off, the picks read prices Handy's instant price and each
 * offer on the kept jobs (`?declined=`), exactly as booking that choice then charges it.
 */
describe('the picks view on the kept jobs', () => {
  it('prices Handy AI on her kept lines as the booking charges them', async () => {
    const { journeys } = loadJourneys();
    const journey = journeys.find((j) => j.fixture === 'picks-confident')!;
    const door = picksDoor();
    await door.prepare(journey);
    const { app, jobId, quotePath, publicPost, runQueue } = door.probe();
    await runQueue();
    await publicPost(quotePath('open'));
    const range = (await withBusiness(t.db, business, (scope) => guideRangeOf(scope, jobId)))!;
    const version = (await withBusiness(t.db, business, (scope) =>
      loadQuoteVersion(scope, range.versionId),
    ))!;
    expect(version.lines.length).toBeGreaterThan(1);
    // She crosses off the smaller job: the larger one kept still clears the business's contribution floor.
    const bySize = [...version.lines].sort((a, b) => a.linePence - b.linePence);
    const crossed = bySize[0]!.lineKey;

    const read = async (query = '') =>
      QuotePicksView.parse(await (await app.request(`${API}${quotePath('picks')}${query}`)).json());
    const whole = await read();
    const kept = await read(`?declined=${encodeURIComponent(crossed)}`);
    expect(kept.instant!.totalPence).toBeLessThan(whole.instant!.totalPence);

    // A key the quote does not have is refused, as the booking would refuse it.
    const unknown = await app.request(`${API}${quotePath('picks')}?declined=no-such-line`);
    expect([unknown.status, await unknown.json()]).toEqual([409, { error: 'lines_fixed' }]);

    const open = kept.instant!.days[0]!;
    const started = await publicPost(quotePath('bookInstant'), {
      day: open.day,
      slot: open.slots[0],
      paymentOption: 'deposit_then_balance',
      declined: [crossed],
    });
    expect([started.status, started.status === 200 ? null : await started.clone().text()]).toEqual([
      200,
      null,
    ]);
    const [checkout] = await t.admin<{ lines: PricedLine[] }>(
      `select lines from checkouts where business_id = $1 and job_id = $2 order by created_at desc limit 1`,
      [business.businessId, jobId],
    );
    expect(checkout!.lines.reduce((sum, line) => sum + line.grossPence, 0)).toBe(kept.instant!.totalPence);
  }, 300_000);
});

/**
 * A paid instant job keeps its day and can always be booked: fixes of a booking at Handy's price that
 * held no day while she paid or after, that Ben could neither place nor offer round, and whose
 * unpaid checkout left its claim in the way of offers and alerts.
 */
describe('a paid instant job keeps its day', () => {
  const scoped = <T>(work: Parameters<typeof withBusiness<T>>[2]) => withBusiness(t.db, business, work);

  /** The job is tree work and every handyman holds the tree surgery accreditation, as the desk and Ben's profile would leave it. */
  const treeTeam = async (probe: { jobId: string }) => {
    await scoped(async (scope) => {
      const profiles = await scope.tx
        .select()
        .from(schema.contractorProfiles)
        .where(eq(schema.contractorProfiles.businessId, scope.businessId));
      for (const profile of profiles)
        await setContractorProfile(
          scope,
          {
            partyId: profile.partyId,
            skills: profile.skills,
            accreditations: [TREE_WORK_ACCREDITATION],
            radiusMiles: profile.radiusMiles,
            base:
              profile.baseLatitude === null || profile.baseLongitude === null
                ? null
                : { latitude: profile.baseLatitude, longitude: profile.baseLongitude },
            rating: profile.rating,
            by: BY,
          },
          new Date(Date.now() + 1_000),
        );
      const mine = and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, probe.jobId));
      const [job] = await scope.tx
        .select({ scope: schema.jobs.scope, scopeVersion: schema.jobs.scopeVersion })
        .from(schema.jobs)
        .where(mine);
      await scope.tx
        .update(schema.jobs)
        .set({ scope: { ...(job!.scope as object), [TREE_WORK_SCOPE_KEY]: true } })
        .where(mine);
      await appendEvent(scope, {
        type: 'job.enquiry_projected',
        actor: BY,
        subjectId: probe.jobId,
        payload: { scopeVersion: job!.scopeVersion },
        idempotencyKey: `test:tree-marked:${probe.jobId}`,
        jobId: probe.jobId,
      });
    });
  };

  /** Tree work whose customer has sent one photo of the tree, so the Feed's post carries media to hide or show. */
  const treeTeamWithPhoto = async (probe: { jobId: string }) => {
    await treeTeam(probe);
    await scoped(async (scope) => {
      const [job] = await scope.tx
        .select({ party: schema.jobs.customerPartyId })
        .from(schema.jobs)
        .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, probe.jobId)));
      const documentId = randomUUID();
      await scope.tx.insert(schema.documents).values({
        id: documentId,
        businessId: scope.businessId,
        jobId: probe.jobId,
        partyId: job!.party,
        kind: 'customer_photo',
        storageKey: `synthetic/tree-${documentId}.png`,
        durability: 'local_only',
        retentionClass: 'job_record',
      });
      await appendEvent(scope, {
        type: 'document.recorded',
        actor: BY,
        subjectId: documentId,
        jobId: probe.jobId,
        payload: { kind: 'customer_photo' },
        idempotencyKey: `test:tree-photo:${documentId}`,
      });
      // The Feed's post was made with the quote, before this photo: it carries it now, as the post of a job whose customer sent one.
      const [post] = await scope.tx
        .select({ id: schema.feedPosts.id, parts: schema.feedPosts.parts })
        .from(schema.feedPosts)
        .where(
          and(eq(schema.feedPosts.businessId, scope.businessId), eq(schema.feedPosts.jobId, probe.jobId)),
        );
      await scope.tx
        .update(schema.feedPosts)
        .set({ media: [{ documentId, media: 'photo' as const }] })
        .where(and(eq(schema.feedPosts.businessId, scope.businessId), eq(schema.feedPosts.id, post!.id)));
      await appendEvent(scope, {
        type: 'feed_post.revised',
        actor: BY,
        subjectId: post!.id,
        payload: { parts: (post!.parts as unknown[]).length },
        idempotencyKey: `test:tree-photo-post:${documentId}`,
        jobId: probe.jobId,
      });
    });
  };

  /** The Wednesday she books, her morning on it, and the minute the 20-minute payment window has passed. */
  const DAY_BOOKED = '2026-11-25';
  /** Her one message when a day is booked: the dated confirmation. */
  const confirmationWith = (name: string, day = 'Wednesday 25 November 2026') =>
    `Hi Hannah, you're booked with ${name} on ${day}, arriving between 9am and 1pm. We'll message you when he sets off.`;
  const HER_CHOICE = { day: DAY_BOOKED, slot: 'am', paymentOption: 'deposit_then_balance' };
  const wait = (minutes: number) => vi.setSystemTime(Date.now() + minutes * 60_000);
  const ELIGIBLE = ['Callum', 'Dev', 'Joel', 'Tariq'];

  /**
   * Her confident job on its price page; with `only`, every other handyman is taken off customer picks.
   * `drafted`: the quote agent drafted her price (`picksDoor`).
   */
  async function herJob(
    options: {
      only?: string;
      drafted?: boolean;
      oneHour?: boolean;
      travelPence?: number;
      /** What happens before she opens her price page, which starts the time her price holds. */
      beforeSheOpens?: (probe: ReturnType<ReturnType<typeof picksDoor>['probe']>) => Promise<void>;
    } = {},
  ) {
    const { journeys } = loadJourneys();
    const journey = journeys.find((j) => j.id === 'instant-booking-claimed')!;
    const door = picksDoor({
      ...(options.drafted ? { drafted: true } : {}),
      ...(options.oneHour ? { oneHour: true } : {}),
      ...(options.travelPence !== undefined ? { travelPence: options.travelPence } : {}),
    });
    await door.prepare(journey);
    const probe = door.probe();
    await probe.runQueue();
    if (options.beforeSheOpens) await options.beforeSheOpens(probe);
    await probe.publicPost(probe.quotePath('open'));
    const unvet = (first: string) =>
      scoped((scope) =>
        vetHandyman(
          scope,
          { partyId: probe.handymanId(first), approved: false, insuredUntil: '2027-11-01', by: BY },
          new Date(),
        ),
      );
    if (options.only) {
      wait(1);
      for (const first of ELIGIBLE.filter((name) => name !== options.only)) await unvet(first);
    }
    const book = (choice: Record<string, unknown> = HER_CHOICE) =>
      probe.publicPost(probe.quotePath('bookInstant'), choice);
    const vet = (first: string) =>
      scoped((scope) =>
        vetHandyman(
          scope,
          { partyId: probe.handymanId(first), approved: true, insuredUntil: '2027-11-01', by: BY },
          new Date(),
        ),
      );
    return { ...probe, book, vet, unvet };
  }

  /** Past a week's bar from `barFor`, and clear of the diaries it writes. */
  const AFTER_THE_BAR = '2026-12-02';
  const PAST_HIS_HOUR = 61;

  /**
   * Another customer's paid job is booked to him, and he gives it back past his hour and inside 48
   * hours of it: he claims nothing for a week. Only he may be on customer picks when it is called.
   */
  async function barFor(
    job: Pick<ReturnType<ReturnType<typeof picksDoor>['probe']>, 'app' | 'pay' | 'handymanId' | 'runQueue'>,
    name: string,
    day = DAY_BOOKED,
  ) {
    const other = await anotherJob(job.app);
    await job.pay(await other.book({ ...HER_CHOICE, day }));
    wait(PAST_HIS_HOUR);
    await scoped((scope) =>
      dropClaim(scope, { jobId: other.jobId, contractorPartyId: job.handymanId(name) }, new Date()),
    );
    await job.runQueue();
  }

  /**
   * Her paid job up to be claimed: the only diary with room for her day is Dev's, and he is barred
   * today, though free again before the day. With `others`, the rest then come back onto picks.
   */
  async function paidWithABarredHolder(options: { others?: boolean } = {}) {
    const job = await herJob({ only: 'Dev' });
    await barFor(job, 'Dev');
    await job.pay(await job.book({ ...HER_CHOICE, day: AFTER_THE_BAR }));
    if (options.others) for (const first of ELIGIBLE.filter((name) => name !== 'Dev')) await job.vet(first);
    return job;
  }

  /** A second customer's confident job on the same street, with its own price page. */
  async function anotherJob(app: ReturnType<typeof createApp>) {
    const customer = await scoped(async (scope) => {
      const partyId = randomUUID();
      await scope.tx.insert(schema.parties).values({
        id: partyId,
        businessId: scope.businessId,
        kind: 'person',
        displayName: 'Priya Nair',
        createdFrom: 'seed',
      });
      await appendEvent(scope, {
        type: 'party.created',
        actor: BY,
        subjectId: partyId,
        payload: { kind: 'person', createdFrom: 'seed' },
        idempotencyKey: `picks-journey:party:${partyId}`,
        partyId,
      });
      await addIdentifier(scope, {
        partyId,
        address: { kind: 'phone_e164', value: '+447700900713' },
        source: 'test',
        by: BY,
      });
      return partyId;
    });
    const fixture = await seedQuoteFixture(t.db, business, { handyman: '', customer, lead: false });
    await scoped((scope) =>
      judgeInstantPrice(scope, {
        quoteId: fixture.quoteId,
        jobId: fixture.jobId,
        scopeVersion: 1,
        modelConfident: true,
        note: null,
        lineConfidences: [0.95, 0.95],
        openQuestionImpacts: [],
        by: BY,
        attemptKey: `picks-journey:${fixture.jobId}`,
        now: new Date(),
      }),
    );
    const post = (route: keyof typeof QUOTE_PAGE_ROUTES, body?: unknown) =>
      app.request(`${API}${QUOTE_PAGE_ROUTES[route].replace(':token', fixture.token)}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    await post('open');
    return {
      jobId: fixture.jobId,
      book: (choice: Record<string, unknown> = HER_CHOICE) => post('bookInstant', choice),
    };
  }

  /**
   * Opens her page, then reads the founder's who-books screen: the way each paid checkout was opened
   * with, whichever payment path it took. Her payment must have landed before this is asked.
   */
  const waysSeen = async (job: Awaited<ReturnType<typeof herJob>>) => {
    expect((await job.publicPost(job.quotePath('interaction'), { name: 'quote_opened' })).status).toBe(200);
    const data = await withBusiness(t.db, business, (scope) =>
      founderBookings(scope, new Date(Date.now() + 60_000)),
    );
    return Object.fromEntries(
      data.ways.filter((w) => w.opened > 0).map((w) => [w.way, [w.opened, w.booked]]),
    );
  };

  /** The job's places in any diary that are not given up: whose, what and until when. */
  const placesOf = (jobId: string) =>
    t.admin<{ who: string; status: string; day: string; slot: string; until: Date }>(
      `select split_part(p.display_name, ' ', 1) as who, b.status, to_char(b.first_day, 'YYYY-MM-DD') as day,
              b.slot, b.hold_expires_at as until
         from bookings b join parties p on p.business_id = b.business_id and p.id = b.contractor_party_id
        where b.business_id = $1 and b.job_id = $2 and b.status in ('held', 'confirmed') and not b.offer_hold`,
      [business.businessId, jobId],
    );
  const claimsOf = (jobId: string) =>
    t.admin<{ status: string; urgent: boolean; booking: string | null }>(
      `select status, urgent, booking_id as booking from job_claims
        where business_id = $1 and job_id = $2 order by created_at, opened_at nulls first`,
      [business.businessId, jobId],
    );
  const stageOf = async (jobId: string) =>
    (
      await t.admin<{ stage: string }>('select stage from jobs where business_id = $1 and id = $2', [
        business.businessId,
        jobId,
      ])
    )[0]!.stage;
  const openCards = async (jobId: string) =>
    (
      await t.admin<{ kind: string }>(
        'select kind from exceptions where business_id = $1 and job_id = $2 and resolved_at is null order by kind',
        [business.businessId, jobId],
      )
    ).map((card) => card.kind);
  const unassignedCard = async (jobId: string) => {
    const [card] = await t.admin<{ key: string }>(
      `select public_key as key from exceptions where business_id = $1 and job_id = $2 and kind = 'unassigned' and resolved_at is null`,
      [business.businessId, jobId],
    );
    expect(card, 'Ben has the job on a card').toBeDefined();
    return card!.key;
  };
  /** Another job takes this handyman's whole day. */
  const takeDay = async (partyId: string, day: string) => {
    const jobId = await addTestJob(t.db, business, {
      customerPartyId: business.parties.customer,
      skills: ['general_fixing'],
    });
    await scoped((scope) =>
      holdSlot(
        scope,
        {
          jobId,
          contractorPartyId: partyId,
          day,
          slot: 'full_day',
          minutes: 480,
          by: BY,
          holdMinutes: 7 * 24 * 60,
        },
        new Date(),
      ),
    );
  };

  // The accepted plan for booking straight in: paying books the held day to its holder.
  const handBackOf = async (jobId: string) =>
    t.admin<{ status: string; until: Date | null; bars: Date | null }>(
      `select status, hand_back_until as until, bars_until as bars from job_claims
        where business_id = $1 and job_id = $2 order by created_at, opened_at nulls first`,
      [business.businessId, jobId],
    );
  const alertsFor = async (jobId: string) =>
    (
      await t.admin<{ who: string }>(
        `select split_part(p.display_name, ' ', 1) as who from picks_alerts a
           join job_claims c on c.business_id = a.business_id and c.id = a.subject_id
           join parties p on p.business_id = a.business_id and p.id = a.contractor_party_id
          where c.business_id = $1 and c.job_id = $2 order by who`,
        [business.businessId, jobId],
      )
    ).map((row) => row.who);

  // Intent: HAO-611 piece 7, the who-books screen counts a paid day she picked under Pick a day.
  it('shows on the who-books screen as one Pick a day booking, paid', async () => {
    const job = await herJob();
    await job.pay(await job.book());
    expect(await waysSeen(job)).toEqual({ pick_a_day: [1, 1] });
  }, 300_000);

  // Intent: HAO-611 piece 7, a checkout opened at Handy's price and never paid is opened, not booked.
  it('shows on the who-books screen a Pick a day checkout never paid as opened and not booked', async () => {
    const job = await herJob();
    expect((await job.book()).status).toBe(200);
    expect(await waysSeen(job)).toEqual({ pick_a_day: [1, 0] });
  }, 300_000);

  it('holds her day in the nearest diary while she pays, and books it to him once paid', async () => {
    const job = await herJob();
    const reference = await job.settle(await job.book());

    const [paying] = await placesOf(job.jobId);
    expect(paying).toMatchObject({ who: 'Joel', status: 'held', day: DAY_BOOKED, slot: 'am' });
    // For the payment window and no longer.
    expect(paying!.until).toEqual(new Date(NOW.getTime() + 20 * 60_000));

    expect(await job.deliver(reference)).toBe('booked');
    await job.runQueue();
    expect(await placesOf(job.jobId)).toEqual([
      expect.objectContaining({ who: 'Joel', status: 'confirmed', day: DAY_BOOKED, slot: 'am' }),
    ]);
    expect(await claimsOf(job.jobId)).toEqual([
      { status: 'claimed', urgent: false, booking: expect.any(String) },
    ]);
    expect(await stageOf(job.jobId)).toBe('scheduled');
    expect(job.toHer().filter((body) => body.includes('Joel'))).toEqual([confirmationWith('Joel')]);
    // An hour from the payment at 17:00.
    expect(job.toHandyman('Joel').join('\n')).toContain(
      'Cannot do it? Hand it back in the app by 18:00 on Monday 23 November.',
    );
    expect((await job.feedPost('Joel')).post!.picks!.yourClaim).toMatchObject({
      handBackUntil: '2026-11-23T18:00:00.000Z',
    });
    // Nothing goes up to claim, and nothing is unclaimed for Ben at 30 minutes.
    wait(31);
    await job.runQueue();
    expect(await alertsFor(job.jobId)).toEqual([]);
    expect(await openCards(job.jobId)).not.toContain('unassigned');
  }, 300_000);

  // Intent: HAO-876 Part 3, review of HAO-913: a team day is bookable through her own page and payment,
  // at the price her page showed, where no single handyman has both trades.
  it('books a team day through her page and payment at the price her page showed, when no one handyman has both trades', async () => {
    await scoped((scope) => setAllocationSetting(scope, 'allocation.team_days', 'only_when_needed', BY));
    const job = await herJob();
    // Joel does the tap, Dev the shelves; the other two are off customer picks.
    wait(1);
    await job.unvet('Callum');
    await job.unvet('Tariq');
    const profiles = await t.admin<{
      party_id: string;
      radius_miles: number;
      base_latitude: number | null;
      base_longitude: number | null;
    }>(
      `select party_id, radius_miles, base_latitude, base_longitude from contractor_profiles where business_id = $1`,
      [business.businessId],
    );
    await scoped(async (scope) => {
      for (const profile of profiles) {
        const skills =
          profile.party_id === job.handymanId('Joel')
            ? ['plumbing']
            : profile.party_id === job.handymanId('Dev')
              ? ['shelving']
              : null;
        if (!skills) continue;
        await setContractorProfile(
          scope,
          {
            partyId: profile.party_id,
            skills,
            accreditations: [],
            radiusMiles: profile.radius_miles,
            base:
              profile.base_latitude === null || profile.base_longitude === null
                ? null
                : { latitude: profile.base_latitude, longitude: profile.base_longitude },
            by: BY,
          },
          new Date(Date.now() + 60_000),
        );
      }
    });
    wait(2);

    const page = QuotePageView.parse(await (await job.app.request(`${API}${job.quotePath('view')}`)).json());
    const offered = page.dates[0];
    expect(offered).toBeDefined();
    const started = await job.book({
      day: offered!.day,
      slot: offered!.slots[0],
      paymentOption: 'deposit_then_balance',
    });
    expect(started.status).toBe(200);

    // The charge is what her page showed for the one visit, in pounds.
    const [checkout] = await t.admin<{ lines: PricedLine[]; due: number }>(
      `select lines, amount_pence as due from checkouts where business_id = $1 and job_id = $2 order by created_at desc limit 1`,
      [business.businessId, job.jobId],
    );
    const chargedPence = checkout!.lines.reduce((sum, line) => sum + line.grossPence, 0);
    expect(chargedPence).toBe(page.quote!.totalPence);
    // £199.00 for the quote, with the deposit as for any single visit at that price.
    expect(chargedPence).toBe(19_900);
    expect(checkout!.due).toBe(6_700);

    // Held for both while she pays: the lead's booking and the partner's part.
    const [held] = await placesOf(job.jobId);
    expect(held).toMatchObject({ status: 'held', day: offered!.day });
    const parts = await t.admin<{ partner: string; lead: string }>(
      `select split_part(pp.display_name, ' ', 1) as partner, split_part(lp.display_name, ' ', 1) as lead
         from job_parts j join parties pp on pp.business_id = j.business_id and pp.id = j.partner_party_id
         join parties lp on lp.business_id = j.business_id and lp.id = j.lead_party_id
        where j.business_id = $1 and j.job_id = $2`,
      [business.businessId, job.jobId],
    );
    expect(parts).toHaveLength(1);
    expect(new Set([parts[0]!.lead, parts[0]!.partner])).toEqual(new Set(['Joel', 'Dev']));

    expect(await job.deliver(await job.settle(started))).toBe('booked');
    await job.runQueue();
    expect(await placesOf(job.jobId)).toEqual([
      expect.objectContaining({ who: parts[0]!.lead, status: 'confirmed', day: offered!.day }),
    ]);
    expect(await stageOf(job.jobId)).toBe('scheduled');
    // Paid, the partner's part stands beside the lead's confirmed booking, on the same day.
    const kept = await t.admin<{ status: string; day: string }>(
      `select b.status, to_char(j.day, 'YYYY-MM-DD') as day
         from job_parts j join bookings b on b.business_id = j.business_id and b.id = j.booking_id
        where j.business_id = $1 and j.job_id = $2`,
      [business.businessId, job.jobId],
    );
    expect(kept).toEqual([{ status: 'confirmed', day: offered!.day }]);
  }, 300_000);

  it('puts a paid tree job up for the vetted tree team and on Ben’s queue, not to the diary holder', async () => {
    const job = await herJob({ beforeSheOpens: treeTeamWithPhoto });
    const reference = await job.settle(await job.book());
    expect(await job.deliver(reference)).toBe('booked');
    await job.runQueue();

    expect(await claimsOf(job.jobId)).toEqual([{ status: 'open', urgent: false, booking: null }]);
    expect(await openCards(job.jobId)).toContain('unassigned');

    // The customer is told the tree team will confirm, not that a handyman will take the job.
    const told = job.toHer().join('\n');
    expect(told).toContain(
      "You're booked and paid. Our qualified tree team will confirm who is coming and the day.",
    );
    expect(told).not.toMatch(/takes the job|get your job done by/);

    // The team is not told to take it and is shown nothing to take.
    expect(await alertsFor(job.jobId)).toEqual([]);
    const seen = (await job.feedPost('Dev')).post!.picks!;
    expect(seen).toMatchObject({ state: 'claimable', action: 'none', gap: null });

    // A qualified handyman cannot take it from the Feed: Ben places the tree team.
    expect((await job.claim('Dev')).status).toBe(409);
    expect(await claimsOf(job.jobId)).toEqual([{ status: 'open', urgent: false, booking: null }]);
    expect(await openCards(job.jobId)).toContain('unassigned');

    // Customer photos go only to the team Ben places: an eligible reader of the open post sees none yet.
    const mayTake = (name: string) =>
      scoped((scope) => holdsOrMayTake(scope, job.jobId, job.handymanId(name), new Date()));
    expect(await mayTake('Dev')).toBe(false);
    expect((await job.feedPost('Dev')).post!.media).toEqual([]);

    // Offering it round again would report a reoffer nobody can take.
    const round = await job.desk(
      'reassignException',
      { exceptionId: await unassignedCard(job.jobId) },
      { reoffer: true },
    );
    expect(round.status).toBe(400);
    expect(await claimsOf(job.jobId)).toEqual([{ status: 'open', urgent: false, booking: null }]);

    await scoped((scope) =>
      placeVisit(
        scope,
        {
          jobId: job.jobId,
          contractorPartyId: job.handymanId('Dev'),
          day: DAY_BOOKED,
          by: BY,
          tellCustomer: false,
        },
        new Date(),
      ),
    );
    expect(await placesOf(job.jobId)).toEqual([expect.objectContaining({ who: 'Dev', status: 'confirmed' })]);
    expect(await mayTake('Dev')).toBe(true);
    expect((await job.feedPost('Dev')).post!.media).toHaveLength(1);
    expect(await mayTake('Tariq')).toBe(false);
    expect((await job.feedPost('Tariq')).post!.media).toEqual([]);
  }, 300_000);

  // Intent: HAO-1716, a paid tree job whose held day is lost is Ben's to place: his card books the team on a day of
  // theirs, and the paid customer is never asked to pick a day the team has no say in.
  it('lets Ben book the tree team when no diary can keep the paid day', async () => {
    const job = await herJob({ beforeSheOpens: treeTeam });
    const reference = await job.settle(await job.book());
    expect(await job.deliver(reference)).toBe('booked');
    await job.runQueue();
    const [held] = await placesOf(job.jobId);
    for (const name of ['Joel', 'Tariq', 'Callum', 'Dev']) {
      const shut = await job.desk(
        'setHandymanAvailability',
        { partyId: job.handymanId(name) },
        { days: [{ day: held!.day, isAvailable: false }], clashes: 'move' },
      );
      expect(shut.status).toBe(200);
    }
    await job.runQueue();

    expect(await claimsOf(job.jobId)).toEqual([{ status: 'cancelled', urgent: false, booking: null }]);
    expect(await placesOf(job.jobId)).toEqual([]);
    const cards = await openCards(job.jobId);
    expect(cards).toContain('unassigned');
    expect(cards).not.toContain('paid_without_date');

    // A later attempt that was never paid also left a cancelled claim, on longer terms: placing books the paid one's.
    const [paidClaim] = await t.admin<{ minutes: number; checkout: string; claim: string }>(
      `select minutes, checkout_id as checkout, id as claim from job_claims where business_id = $1 and job_id = $2`,
      [business.businessId, job.jobId],
    );
    await scoped(async (scope) => {
      const [paid] = await scope.tx
        .select()
        .from(schema.checkouts)
        .where(
          and(
            eq(schema.checkouts.businessId, scope.businessId),
            eq(schema.checkouts.id, paidClaim!.checkout),
          ),
        );
      const [claim] = await scope.tx
        .select()
        .from(schema.jobClaims)
        .where(
          and(eq(schema.jobClaims.businessId, scope.businessId), eq(schema.jobClaims.id, paidClaim!.claim)),
        );
      const checkoutId = randomUUID();
      const claimId = randomUUID();
      await scope.tx.insert(schema.checkouts).values({
        ...paid!,
        id: checkoutId,
        status: 'expired',
        provider: null,
        providerReference: null,
        payUrl: null,
        paymentId: null,
        invoiceId: null,
        paidAt: null,
        closedAt: new Date(),
      });
      await appendEvent(scope, {
        type: 'checkout.closed',
        actor: BY,
        subjectId: checkoutId,
        payload: { status: 'expired' },
        idempotencyKey: `picks-journey:decoy-checkout:${checkoutId}`,
        jobId: job.jobId,
      });
      await scope.tx.insert(schema.jobClaims).values({
        ...claim!,
        id: claimId,
        checkoutId,
        minutes: claim!.minutes + 120,
        createdAt: new Date(Date.now() + 60_000),
      });
      await appendEvent(scope, {
        type: 'job_claim.changed',
        actor: BY,
        subjectId: claimId,
        payload: { status: 'cancelled', contractorPartyId: null, bookingId: null, barsUntil: null },
        idempotencyKey: `picks-journey:decoy-claim:${claimId}`,
        jobId: job.jobId,
      });
    });

    const placed = await job.assign('Dev');
    expect(placed.status).toBe(200);
    await job.runQueue();
    expect(await placesOf(job.jobId)).toEqual([expect.objectContaining({ who: 'Dev', status: 'confirmed' })]);
    expect((await placesOf(job.jobId))[0]!.day).not.toBe(held!.day);
    const claims = await t.admin<{ status: string; minutes: number }>(
      `select status, minutes from job_claims where business_id = $1 and job_id = $2 order by created_at`,
      [business.businessId, job.jobId],
    );
    expect(claims).toEqual([
      { status: 'claimed', minutes: paidClaim!.minutes },
      { status: 'cancelled', minutes: paidClaim!.minutes + 120 },
    ]);
    expect(await openCards(job.jobId)).not.toContain('unassigned');
  }, 300_000);

  it('books the next diary with room where the holder’s day went before her payment landed', async () => {
    const job = await herJob();
    const reference = await job.settle(await job.book());
    wait(21);
    await takeDay(job.handymanId('Joel'), DAY_BOOKED);

    expect(await job.deliver(reference)).toBe('booked');
    const places = await placesOf(job.jobId);
    expect(places).toEqual([expect.objectContaining({ status: 'confirmed', day: DAY_BOOKED })]);
    expect(places[0]!.who).not.toBe('Joel');
    await job.runQueue();
    expect(job.toHer()).toContain(confirmationWith(places[0]!.who));
  }, 300_000);

  // The accepted plan: he has 1 hour to hand it back with no penalty, which reopens the claim on the
  // Feed with today's 30-minute alert to Ben.
  it('reopens the claim, with no bar, when he hands the job back on the last minute of his hour', async () => {
    const job = await herJob();
    await job.pay(await job.book());
    await job.runQueue();
    const paid = () =>
      t.admin<{ amount: number }>(
        'select amount_pence::int as amount from payments where business_id = $1 and job_id = $2',
        [business.businessId, job.jobId],
      );
    const deposit = await paid();
    const herMessages = job.toHer().length;
    wait(60);

    expect((await job.drop('Joel')).status).toBe(200);
    await job.runQueue();
    expect(await handBackOf(job.jobId)).toEqual([
      expect.objectContaining({ status: 'dropped', bars: null }),
      { status: 'open', until: null, bars: null },
    ]);
    expect(await claimsOf(job.jobId)).toEqual([
      expect.objectContaining({ status: 'dropped' }),
      { status: 'open', urgent: false, booking: null },
    ]);
    expect(await alertsFor(job.jobId)).toEqual(['Callum', 'Dev', 'Tariq']);
    expect(job.toHer().slice(herMessages)).toEqual([]);

    wait(29);
    await job.runQueue();
    expect(await openCards(job.jobId)).not.toContain('unassigned');
    wait(1);
    await job.runQueue();
    expect(
      await t.admin(
        `select reason from exceptions where business_id = $1 and job_id = $2 and kind = 'unassigned' and resolved_at is null`,
        [business.businessId, job.jobId],
      ),
    ).toEqual([{ reason: 'unclaimed' }]);

    expect((await job.claim('Dev')).status).toBe(200);
    await job.runQueue();
    expect(await placesOf(job.jobId)).toEqual([
      expect.objectContaining({ who: 'Dev', status: 'confirmed', day: DAY_BOOKED, slot: 'am' }),
    ]);
    expect(job.toHer().slice(herMessages)).toEqual([
      "Good news, Dev's taking your job and will be in touch shortly.",
    ]);
    expect(await paid()).toEqual(deposit);
  }, 300_000);

  // "After that, today's rule for dropping a claimed job applies."
  it('treats a job given back after his hour as a dropped claim: a week’s bar, urgent, and Ben at once', async () => {
    const job = await herJob();
    await job.pay(await job.book());
    wait(PAST_HIS_HOUR);

    expect((await job.drop('Joel')).status).toBe(200);
    expect(await handBackOf(job.jobId)).toEqual([
      expect.objectContaining({ status: 'dropped', bars: new Date(Date.now() + 7 * DAY) }),
      expect.objectContaining({ status: 'open' }),
    ]);
    expect((await claimsOf(job.jobId))[1]).toMatchObject({ urgent: true });
    expect(await openCards(job.jobId)).toContain('unassigned');
  }, 300_000);

  /**
   * The approved plan for a handyman's agreed pay: a job he gives back after setting off and arriving
   * can be taken again, by another handyman's claim or by Ben, and whoever takes it sets off and
   * arrives for himself. Answers the drop after Joel's two taps.
   */
  async function givenBackAfterArriving(job: Awaited<ReturnType<typeof herJob>>) {
    await job.pay(await job.book());
    await job.runQueue();
    await scoped((scope) =>
      recordEarlyStartRequest(
        scope,
        { jobId: job.jobId, how: 'message', wording: 'Yes, start as booked', by: BY },
        new Date(),
      ),
    );
    expect((await job.tap('Joel', 'on_my_way')).status).toBe(200);
    const arrival = await job.tap('Joel', 'arrived');
    expect(arrival.status).toBe(200);
    expect(await arrival.json()).toMatchObject({ step: 'arrived' });
    expect(await stageOf(job.jobId)).toBe('in_progress');
    wait(PAST_HIS_HOUR);
    const dropped = await job.drop('Joel');
    await job.runQueue();
    return dropped;
  }

  it('lets another handyman claim a job given back after its handyman arrived, and tell her he is coming', async () => {
    const job = await herJob();
    expect((await givenBackAfterArriving(job)).status).toBe(200);
    expect(await openCards(job.jobId)).toContain('unassigned');
    const before = job.toHer().length;

    expect((await job.claim('Callum')).status).toBe(200);
    await job.runQueue();
    expect(await placesOf(job.jobId)).toEqual([
      expect.objectContaining({ who: 'Callum', status: 'confirmed', day: DAY_BOOKED, slot: 'am' }),
    ]);
    // Its work has begun, so it is not booked afresh: Callum walks it from on my way.
    expect(await stageOf(job.jobId)).toBe('in_progress');
    expect((await job.tap('Callum', 'arrived')).status).toBe(409);
    expect((await job.tap('Callum', 'on_my_way')).status).toBe(200);
    expect((await job.tap('Callum', 'arrived')).status).toBe(200);
    expect(job.toHer().slice(before)).toEqual([
      "Good news, Callum's taking your job and will be in touch shortly.",
      'Callum Reid is on the way.',
      'Callum Reid has arrived.',
    ]);
  }, 300_000);

  /**
   * The approved plan for a handyman's agreed pay, part 2 (T11): a handyman who set off, arrived and gave
   * the job back gets the part Ben sets of his agreed row, through the real taps, hand-back, claim,
   * completion, desk approval and recorded transfer; the next handyman is paid his own row.
   */
  it('pays a handyman who arrived and left the part Ben sets, and the next his own row (T11)', async () => {
    const job = await herJob();
    expect((await givenBackAfterArriving(job)).status).toBe(200);
    expect((await job.claim('Callum')).status).toBe(200);
    await job.runQueue();
    for (const step of ['on_my_way', 'arrived'] as const)
      expect((await job.tap('Callum', step)).status).toBe(200);
    const joel = job.handymanId('Joel');
    const callum = job.handymanId('Callum');
    const agreed = await t.admin<{ contractor: string; total: number }>(
      `select contractor_party_id as contractor, (labour_pence + route_band_pence + gift_pence)::int as total from agreed_pay where job_id = $1`,
      [job.jobId],
    );
    const joelsRow = agreed.find((row) => row.contractor === joel)!.total;
    const callumsRow = agreed.find((row) => row.contractor === callum)!.total;

    const png = Uint8Array.from(
      Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
        'base64',
      ),
    );
    const tasks = await t.admin<{ id: string }>(`select id from tasks where job_id = $1`, [job.jobId]);
    for (const task of tasks)
      for (const kind of ['before', 'after'] as const) {
        const input = {
          jobId: job.jobId,
          byPartyId: callum,
          taskId: task.id,
          kind,
          contentType: 'image/png',
          byteLength: png.length,
          sha256: createHash('sha256').update(png).digest('hex'),
        };
        const upload = await prepareJobFile(t.db, business, input, job.photos);
        if (!('durability' in upload))
          expect(
            await job.photos.receive(upload.url.slice('/object-uploads/'.length), png, 'image/png'),
          ).toBe(true);
        await confirmJobFile(t.db, business, { ...input, documentId: upload.documentId }, job.photos);
      }
    expect((await job.command('Callum', 'jobComplete', { nothingToReport: true })).status).toBe(200);
    const verdict = await job.publicPost(job.quotePath('completion'), { verdict: 'happy' });
    const balanceRef = QuotePageView.parse(await verdict.json())
      .booking!.balancePayUrl!.split('/')
      .at(-1)!;
    expect(await job.settleBalance(balanceRef)).toBeTruthy();
    await scoped(async (scope) => {
      await setMoneySetting(scope, 'cis.employer_reference', '000/XX00000', BY);
      for (const partyId of [joel, callum]) {
        await setContractorTaxProfile(scope, {
          partyId,
          legalName: 'Picks Handyman',
          address: { line1: '3 Test Street', town: 'Nottingham', postcode: 'NG5 2BB' },
          cisStatus: 'registered_net',
          utr: '1234567890',
          cisVerificationReference: 'V0000000001',
          cisVerifiedAt: new Date(),
          by: BY,
        });
        await acceptContractorAgreement(scope, {
          partyId,
          acceptedAt: new Date(),
          by: partyActor(partyId),
        });
      }
    });

    const part = (partPence: number) =>
      job.desk('approveLeftJobPart', { jobId: job.jobId }, { contractorPartyId: joel, partPence });
    expect((await part(joelsRow + 1)).status).toBe(422);
    expect((await part(4_000)).status).toBe(200);
    expect((await job.desk('signOffJob', { jobId: job.jobId }, {})).status).toBe(200);
    // A second approval for the same handyman is refused.
    expect((await part(1_000)).status).toBe(422);
    const payouts = await t.admin<{ id: string; contractor: string; labour: number; net: number }>(
      `select id, contractor_party_id as contractor, labour_pence as labour, net_pence as net from payouts where job_id = $1 order by labour_pence`,
      [job.jobId],
    );
    expect(payouts).toEqual([
      expect.objectContaining({ contractor: joel, labour: 4_000 }),
      expect.objectContaining({ contractor: callum, labour: callumsRow }),
    ]);
    const settle = await job.desk(
      'recordManualPayout',
      { jobId: job.jobId },
      {
        reference: 'PICKS-PART-1',
        paidOn: new Date().toISOString().slice(0, 10),
        amountPence: payouts[0]!.net,
        verified: true,
        payoutId: payouts[0]!.id,
      },
    );
    expect(settle.status).toBe(200);
    expect(
      await t.admin(
        'select contractor_party_id as c, status from payouts where job_id = $1 order by labour_pence',
        [job.jobId],
      ),
    ).toEqual([
      { c: joel, status: 'paid' },
      { c: callum, status: expect.not.stringMatching(/^paid$/) },
    ]);
  }, 300_000);

  it('lets Ben give a job its handyman gave back after arriving to another, from its card', async () => {
    const job = await herJob();
    expect((await givenBackAfterArriving(job)).status).toBe(200);

    expect((await job.assign('Tariq')).status).toBe(200);
    await job.runQueue();
    expect(await placesOf(job.jobId)).toEqual([
      expect.objectContaining({ who: 'Tariq', status: 'confirmed', day: DAY_BOOKED, slot: 'am' }),
    ]);
    expect(await openCards(job.jobId)).not.toContain('unassigned');
    expect(await stageOf(job.jobId)).toBe('in_progress');
    expect((await job.tap('Tariq', 'on_my_way')).status).toBe(200);
  }, 300_000);

  it('lets Ben place a job its handyman gave back after arriving on another day, with another handyman', async () => {
    const job = await herJob();
    expect((await givenBackAfterArriving(job)).status).toBe(200);

    await scoped((scope) =>
      placeVisit(
        scope,
        {
          jobId: job.jobId,
          contractorPartyId: job.handymanId('Dev'),
          day: AFTER_THE_BAR,
          by: BY,
          tellCustomer: false,
        },
        new Date(),
      ),
    );
    expect(await placesOf(job.jobId)).toEqual([
      expect.objectContaining({ who: 'Dev', status: 'confirmed', day: AFTER_THE_BAR, slot: 'am' }),
    ]);
    expect(await stageOf(job.jobId)).toBe('in_progress');
    expect((await job.tap('Dev', 'on_my_way')).status).toBe(200);
  }, 300_000);

  // The captain's rule: "Each number (14 days, 1 hour, Sunday 6pm) is a setting."
  it('gives the time to hand back that the setting says when the payment lands, and keeps it', async () => {
    const job = await herJob();
    await job.pay(await job.book());
    await scoped((scope) => setHandBackMinutes(scope, 90, BY));
    const second = await anotherJob(job.app);
    await job.pay(await second.book({ ...HER_CHOICE, day: '2026-11-27' }));
    await job.runQueue();

    expect((await handBackOf(job.jobId))[0]!.until).toEqual(new Date(NOW.getTime() + 60 * 60_000));
    expect((await handBackOf(second.jobId))[0]!.until).toEqual(new Date(NOW.getTime() + 90 * 60_000));
    expect(job.toHandyman('Joel').join('\n')).toContain(
      'Hand it back in the app by 18:30 on Monday 23 November.',
    );
  }, 300_000);

  // A man barred from claiming has no job booked straight to him.
  it('books a man free to claim before a nearer one who is barred', async () => {
    const job = await herJob({ only: 'Joel' });
    await barFor(job, 'Joel');
    for (const first of ELIGIBLE.filter((name) => name !== 'Joel')) await job.vet(first);
    await job.pay(await job.book({ ...HER_CHOICE, day: AFTER_THE_BAR }));

    const places = await placesOf(job.jobId);
    expect(places).toEqual([expect.objectContaining({ status: 'confirmed', day: AFTER_THE_BAR })]);
    expect(places[0]!.who).not.toBe('Joel');
  }, 300_000);

  it('puts the paid job up to claim where the only diary with room is a barred man’s', async () => {
    const job = await paidWithABarredHolder();
    await job.runQueue();

    expect(await claimsOf(job.jobId)).toEqual([{ status: 'open', urgent: false, booking: null }]);
    expect(await placesOf(job.jobId)).toEqual([
      expect.objectContaining({ who: 'Dev', status: 'held', day: AFTER_THE_BAR }),
    ]);
    const claimed = await job.claim('Dev');
    expect([claimed.status, await claimed.json()]).toEqual([409, { error: 'barred' }]);
  }, 300_000);

  it('sells the last place once: the second customer is refused while the first pays and once she has', async () => {
    const first = await herJob({ only: 'Dev' });
    const second = await anotherJob(first.app);
    const reference = await first.settle(await first.book());

    const whilePaying = await second.book();
    expect([whilePaying.status, await whilePaying.json()]).toEqual([409, { error: 'slot_unavailable' }]);
    await first.deliver(reference);
    wait(60);
    const oncePaid = await second.book();
    expect([oncePaid.status, await oncePaid.json()]).toEqual([409, { error: 'slot_unavailable' }]);
    expect(await claimsOf(second.jobId)).toEqual([]);
  }, 300_000);

  it('answers a payment for a place another customer has since taken as paid with no date', async () => {
    const first = await herJob({ only: 'Dev' });
    const second = await anotherJob(first.app);
    // She pays in time; the provider's webhook is late, and her window runs out before it lands.
    const hers = await first.settle(await first.book());
    wait(21);
    await first.pay(await second.book());

    expect(await first.deliver(hers)).toBe('paid_without_date');
    await first.runQueue();
    expect(await claimsOf(first.jobId)).toEqual([{ status: 'cancelled', urgent: false, booking: null }]);
    expect(await placesOf(first.jobId)).toEqual([]);
    expect(await openCards(first.jobId)).toContain('paid_without_date');
    expect(await stageOf(first.jobId)).toBe('accepted');
    // The other customer keeps the place.
    expect(await placesOf(second.jobId)).toEqual([
      expect.objectContaining({ who: 'Dev', status: 'confirmed' }),
    ]);
    const told = await t.admin<{ n: number }>(
      `select count(*)::int as n from queue.jobs where business_id = $1 and type = 'picks.tell_customer' and payload->>'jobId' = $2`,
      [business.businessId, first.jobId],
    );
    expect(told[0]!.n).toBe(0);
  }, 300_000);

  // The approved card plan's chat change: a paid customer with no day picks one from their quote page.
  it('books the day she picks after being paid with no date to a handyman who can do it', async () => {
    const first = await herJob({ only: 'Dev' });
    const second = await anotherJob(first.app);
    const hers = await first.settle(await first.book());
    wait(21);
    await first.pay(await second.book());
    await first.deliver(hers);
    await first.runQueue();

    const offered = QuotePageView.parse(
      await (await first.app.request(`${API}${first.quotePath('view')}`)).json(),
    );
    expect(offered.pickDay).toBe(true);
    expect(offered.dates.find((date) => date.day === DAY_BOOKED)?.slots ?? []).not.toContain('am');
    const FRIDAY = '2026-11-27';
    expect(offered.dates.find((date) => date.day === FRIDAY)?.slots).toContain('am');

    const picked = await first.publicPost(first.quotePath('pickDay'), { day: FRIDAY, slot: 'am' });
    expect(picked.status).toBe(200);
    await first.runQueue();
    expect(await placesOf(first.jobId)).toEqual([
      expect.objectContaining({ who: 'Dev', status: 'confirmed', day: FRIDAY, slot: 'am' }),
    ]);
    expect(await claimsOf(first.jobId)).toEqual([
      { status: 'claimed', urgent: false, booking: expect.any(String) },
    ]);
    expect(await stageOf(first.jobId)).toBe('scheduled');
    expect(await openCards(first.jobId)).not.toContain('paid_without_date');
    expect(first.toHer().filter((body) => body.includes('Dev'))).toEqual([
      confirmationWith('Dev', 'Friday 27 November 2026'),
    ]);
  }, 300_000);

  // The quote page's standing rule: she paid for the quote as it was approved, so a revision of it
  // still waiting for an approval is withdrawn. Booking her day at payment must not leave it waiting.
  it('withdraws a revision still waiting for approval when her payment books the day', async () => {
    const job = await herJob({
      beforeSheOpens: async (probe) => {
        wait(1);
        const jobId = probe.jobId;
        const current = (await scoped((scope) => loadQuoteForJob(scope, jobId)))!.current!;
        const lines = (await scoped((scope) => loadQuoteVersion(scope, current.id)))!.lines;
        const stood = await approveOrEditQuote(t.db, business, {
          versionId: current.id,
          byPartyId: business.parties.operator,
          edit: { lines: [{ lineKey: lines[0]!.lineKey, minutes: lines[0]!.minutes + 30 }] },
        });
        // Nothing writes a revision now. This one is as the record keeps those left from when
        // handymen priced: a later draft waiting beside the approved price.
        const asRecorded = (versionId: string, columns: SQL) =>
          scoped(async (scope) => {
            const view = (await loadQuoteVersion(scope, versionId))!;
            await scope.tx.execute(
              sql`update quote_versions set ${columns} where business_id = ${scope.businessId} and id = ${versionId}`,
            );
            await appendEvent(scope, {
              type: 'quote.clarified',
              actor: BY,
              subjectId: versionId,
              jobId,
              payload: { quoteId: view.quoteId, versionNo: view.versionNo },
              idempotencyKey: `picks-journey:recorded:${versionId}:${randomUUID()}`,
            });
          });
        await asRecorded(stood.versionId, sql`status = 'superseded'`);
        const left = await draftAgentQuote(
          t.db,
          business,
          {
            jobId,
            pricedForPartyId: business.parties.contractor,
            lines: [
              {
                lineKey: 'shelf',
                description: 'Put up another shelf',
                category: 'shelving',
                minutes: 30,
                materials: [],
                confidence: 0.9,
                assumptions: ['The customer has the shelf'],
              },
            ],
            openQuestions: [],
            explanation: 'We will put up your other shelf.',
            flexDays: {},
            awaitingAnswers: true,
            attemptKey: `picks-journey:revision:${jobId}`,
          },
          new Date(),
        );
        await asRecorded(
          left.versionId,
          sql`status = 'revision', supersedes_version_id = ${stood.versionId}`,
        );
        await asRecorded(stood.versionId, sql`status = 'approved'`);
      },
    });
    const versions = () =>
      t.admin<{ status: string }>(
        `select v.status from quote_versions v join quotes q on q.id = v.quote_id
          where q.job_id = $1 and v.status in ('approved', 'revision') order by v.version_no`,
        [job.jobId],
      );
    expect(await versions()).toEqual([{ status: 'approved' }, { status: 'revision' }]);

    await job.pay(await job.book());

    expect(await versions()).toEqual([{ status: 'approved' }]);
  }, 300_000);

  it('books a payment that lands after the checkout expired, while her day is free', async () => {
    const { jobId, book, settle, deliver, runQueue } = await herJob();
    const reference = await settle(await book());
    wait(21);
    await runQueue();
    expect(await claimsOf(jobId)).toEqual([{ status: 'cancelled', urgent: false, booking: null }]);
    expect(await placesOf(jobId)).toEqual([]);

    expect(await deliver(reference)).toBe('booked');
    await runQueue();
    expect(await claimsOf(jobId)).toEqual([
      { status: 'claimed', urgent: false, booking: expect.any(String) },
    ]);
    expect(await placesOf(jobId)).toEqual([
      expect.objectContaining({ status: 'confirmed', day: DAY_BOOKED }),
    ]);
  }, 300_000);

  type HerJob = Awaited<ReturnType<typeof herJob>>;
  const CLOSES: ReadonlyArray<[string, (job: HerJob, reference: string) => Promise<unknown>]> = [
    ['she cancels it', async (job) => job.publicPost(job.quotePath('cancel'))],
    ['her card is refused', (job, reference) => job.refuseCard(reference)],
    [
      'the provider reports it expired',
      async (job, reference) => {
        wait(21);
        return job.deliverExpired(reference);
      },
    ],
    [
      'its window runs out',
      async (job) => {
        wait(21);
        return job.runQueue();
      },
    ],
  ];

  it.each(CLOSES)(
    'frees her day when a checkout closes unpaid because %s',
    async (_how, close) => {
      const job = await herJob();
      const reference = await job.referenceOf(await job.book());
      await close(job, reference);

      expect(await claimsOf(job.jobId)).toEqual([{ status: 'cancelled', urgent: false, booking: null }]);
      expect(await placesOf(job.jobId)).toEqual([]);
      await job.referenceOf(await job.book());
    },
    300_000,
  );

  it('keeps one payment for the same day, and refuses another day while it is in progress', async () => {
    const { jobId, book, referenceOf } = await herJob({ only: 'Dev' });
    const first = await referenceOf(await book());
    expect(await referenceOf(await book())).toBe(first);

    const other = await book({ ...HER_CHOICE, day: '2026-11-26' });
    expect([other.status, await other.json()]).toEqual([409, { error: 'payment_in_progress' }]);
    expect(await claimsOf(jobId)).toEqual([{ status: 'awaiting_payment', urgent: false, booking: null }]);
    expect(await placesOf(jobId)).toEqual([expect.objectContaining({ who: 'Dev', day: DAY_BOOKED })]);
  }, 300_000);

  // The ruling on the diary: a day held for a paid job nobody has claimed is marked as waiting for a
  // claim, so the handyman holding it does not read it as their own work.
  it('marks a day in his diary as held while she pays, booked once paid, and waiting where nobody has it', async () => {
    const inDevsDiary = async (job: Awaited<ReturnType<typeof herJob>>) =>
      (await job.ownDiary('Dev')).bookings
        .filter((booking) => booking.jobId === job.jobId)
        .map(({ day, status }) => ({ day, status }));
    const job = await herJob({ only: 'Dev' });
    await barFor(job, 'Dev');
    const reference = await job.settle(await job.book({ ...HER_CHOICE, day: AFTER_THE_BAR }));
    expect(await inDevsDiary(job)).toEqual([{ day: AFTER_THE_BAR, status: 'held' }]);

    await job.deliver(reference);
    expect(await inDevsDiary(job)).toEqual([{ day: AFTER_THE_BAR, status: 'to_claim' }]);

    // A week on his bar has lifted, and he takes it from the Feed.
    wait(8 * 24 * 60);
    expect((await job.claim('Dev')).status).toBe(200);
    expect(await inDevsDiary(job)).toEqual([{ day: AFTER_THE_BAR, status: 'confirmed' }]);
  }, 300_000);

  /** A handyman changes one day of their own diary: what was written, and the work it named. */
  const changeDay = async (
    job: Pick<HerJob, 'changeOwnDiary'>,
    who: string,
    day: { day: string; isAvailable?: boolean; evening?: boolean; startTime?: string; endTime?: string },
    clashes?: 'keep' | 'move',
  ) => {
    const answer = await job.changeOwnDiary(who, { days: [day], ...(clashes ? { clashes } : {}) });
    return {
      saved: answer.saved,
      clashes: answer.clashes.map(({ day, slot, status }) => ({ day, slot, status })),
    };
  };

  // The captain's choice for the working-days page: a day held for a job nobody has claimed is not the
  // handyman's to shut. They are told whose it is not and ask Ben, as My diary has them do.
  it('writes nothing when a handyman would shut a day held for a job nobody has claimed', async () => {
    const job = await herJob({ only: 'Dev' });
    await barFor(job, 'Dev');
    const reference = await job.settle(await job.book({ ...HER_CHOICE, day: AFTER_THE_BAR }));
    const off = { day: AFTER_THE_BAR, isAvailable: false };
    const afternoonOnly = { day: AFTER_THE_BAR, isAvailable: true, startTime: '12:00', endTime: '17:00' };
    const refusedAs = (status: 'awaiting_payment' | 'to_claim') => ({
      saved: false,
      clashes: [{ day: AFTER_THE_BAR, slot: 'am', status }],
    });

    for (const choice of [undefined, 'keep', 'move'] as const)
      expect(await changeDay(job, 'Dev', off, choice)).toEqual(refusedAs('awaiting_payment'));

    await job.deliver(reference);
    for (const choice of [undefined, 'keep', 'move'] as const)
      expect(await changeDay(job, 'Dev', off, choice)).toEqual(refusedAs('to_claim'));
    // Closing the half that is held takes the day from the job too.
    expect(await changeDay(job, 'Dev', afternoonOnly, 'keep')).toEqual(refusedAs('to_claim'));

    await job.runQueue();
    expect(await placesOf(job.jobId)).toEqual([
      expect.objectContaining({ who: 'Dev', status: 'held', day: AFTER_THE_BAR }),
    ]);
    expect(await claimsOf(job.jobId)).toEqual([{ status: 'open', urgent: false, booking: null }]);
    expect((await job.ownDiary('Dev')).typedDays.filter((typed) => typed.day === AFTER_THE_BAR)).toEqual([]);
    // Approved plan for evening work: with the evening on, a day's own hours count only up to 6pm. Hours
    // from midday into the evening hold a morning only until then, so switching it on would close it.
    const late = { day: AFTER_THE_BAR, isAvailable: true, startTime: '12:00', endTime: '21:00' };
    wait(1);
    expect(await changeDay(job, 'Dev', late)).toEqual({ saved: true, clashes: [] });
    expect(await changeDay(job, 'Dev', { day: AFTER_THE_BAR, evening: true })).toEqual(refusedAs('to_claim'));
    // The other half is theirs to close.
    wait(1);
    const morningOnly = { day: AFTER_THE_BAR, isAvailable: true, startTime: '08:00', endTime: '12:00' };
    expect(await changeDay(job, 'Dev', morningOnly)).toEqual({ saved: true, clashes: [] });
  }, 300_000);

  it('leaves a handyman the usual choices on a day with their own booked job', async () => {
    const job = await herJob({ only: 'Dev' });
    await job.pay(await job.book());
    const off = { day: DAY_BOOKED, isAvailable: false };
    const named = [{ day: DAY_BOOKED, slot: 'am', status: 'confirmed' }];

    expect(await changeDay(job, 'Dev', off)).toEqual({ saved: false, clashes: named });
    expect(await changeDay(job, 'Dev', off, 'keep')).toEqual({ saved: true, clashes: named });
  }, 300_000);

  /** Paid, up to claim, and 31 minutes on with nobody claiming it: Ben has it on his unclaimed card. */
  async function paidAndUnclaimed(options: { others?: boolean } = {}) {
    const job = await paidWithABarredHolder(options);
    wait(31);
    await job.runQueue();
    const exceptionId = await unassignedCard(job.jobId);
    return { ...job, holder: 'Dev', exceptionId };
  }

  // Ruling 276: the customer hears the name once, from the confirmation of the day Ben's placing books.
  it('books her paid day for the handyman Ben places, and schedules the job', async () => {
    const { jobId, exceptionId, desk, handymanId, runQueue, toHer } = await paidAndUnclaimed({
      others: true,
    });
    const before = toHer().length;

    const placed = await desk(
      'reassignException',
      { exceptionId },
      { contractorPartyId: handymanId('Tariq') },
    );
    expect([placed.status, await placed.json()]).toEqual([200, { id: exceptionId, outcome: 'assigned' }]);
    expect(await placesOf(jobId)).toEqual([
      expect.objectContaining({ who: 'Tariq', status: 'confirmed', day: AFTER_THE_BAR, slot: 'am' }),
    ]);
    expect(await claimsOf(jobId)).toEqual([
      { status: 'claimed', urgent: false, booking: expect.any(String) },
    ]);
    expect(await stageOf(jobId)).toBe('scheduled');
    expect(await openCards(jobId)).not.toContain('unassigned');
    await runQueue();
    expect(toHer().slice(before)).toEqual([confirmationWith('Tariq', 'Wednesday 2 December 2026')]);
  }, 300_000);

  // Ruling 276: a placing that books nothing new has no confirmation to carry the name, so the notice does.
  it('names the handyman Ben places on a booked job another gave back', async () => {
    const job = await herJob();
    await job.pay(await job.book());
    expect((await job.drop('Joel')).status).toBe(200);
    // Nobody claims it, so Ben has it at 30 minutes.
    wait(31);
    await job.runQueue();
    const before = job.toHer().length;

    const placed = await job.desk(
      'reassignException',
      { exceptionId: await unassignedCard(job.jobId) },
      { contractorPartyId: job.handymanId('Tariq') },
    );
    expect(placed.status).toBe(200);
    await job.runQueue();
    expect(await placesOf(job.jobId)).toEqual([
      expect.objectContaining({ who: 'Tariq', status: 'confirmed', day: DAY_BOOKED }),
    ]);
    expect(job.toHer().slice(before)).toEqual([
      "Good news, Tariq's taking your job and will be in touch shortly.",
    ]);
  }, 300_000);

  it('refuses Ben a handyman whose day has gone, and keeps her day held', async () => {
    const { jobId, holder, exceptionId, desk, handymanId } = await paidAndUnclaimed({ others: true });
    await takeDay(handymanId('Tariq'), AFTER_THE_BAR);

    const refused = await desk(
      'reassignException',
      { exceptionId },
      { contractorPartyId: handymanId('Tariq') },
    );
    expect([refused.status, await refused.json()]).toEqual([400, { error: 'bad_request' }]);
    expect(await placesOf(jobId)).toEqual([expect.objectContaining({ who: holder, status: 'held' })]);
    expect(await claimsOf(jobId)).toEqual([{ status: 'open', urgent: false, booking: null }]);
    expect(await openCards(jobId)).toContain('unassigned');
  }, 300_000);

  // Ruling 276: the booking's confirmation is her one message when the payment books the day.
  it('books the paid day for a handyman Ben placed while she was paying', async () => {
    const { jobId, book, settle, deliver, desk, handymanId, runQueue, toHer } = await herJob();
    const reference = await settle(await book());
    await scoped((scope) => raiseUnassigned(scope, { jobId, reason: 'no_offers', by: BY, at: new Date() }));
    const [held] = await placesOf(jobId);
    const chosen = ELIGIBLE.find((name) => name !== held!.who)!;
    const placed = await desk(
      'reassignException',
      { exceptionId: await unassignedCard(jobId) },
      { contractorPartyId: handymanId(chosen) },
    );
    expect(placed.status).toBe(200);
    await runQueue();
    const before = toHer().length;

    expect(await deliver(reference)).toBe('booked');
    expect(await placesOf(jobId)).toEqual([
      expect.objectContaining({ who: chosen, status: 'confirmed', day: DAY_BOOKED }),
    ]);
    expect(await claimsOf(jobId)).toEqual([
      { status: 'claimed', urgent: false, booking: expect.any(String) },
    ]);
    expect(await stageOf(jobId)).toBe('scheduled');
    await runQueue();
    expect(toHer().slice(before)).toEqual([confirmationWith(chosen)]);
  }, 300_000);

  it('posts an unclaimed paid job again when Ben offers it round, its day still held', async () => {
    const { jobId, exceptionId, desk, runQueue, claim } = await paidAndUnclaimed({ others: true });

    const offered = await desk('reassignException', { exceptionId }, { reoffer: true });
    expect([offered.status, await offered.json()]).toEqual([200, { id: exceptionId, outcome: 'reoffered' }]);
    expect(await claimsOf(jobId)).toEqual([
      { status: 'cancelled', urgent: false, booking: null },
      { status: 'open', urgent: true, booking: null },
    ]);
    expect(await placesOf(jobId)).toEqual([expect.objectContaining({ status: 'held', day: AFTER_THE_BAR })]);
    await runQueue();
    // The handymen are told of the new post, not only of the first.
    const [alerted] = await t.admin<{ n: number }>(
      `select count(*)::int as n from picks_alerts a join job_claims c on c.business_id = a.business_id and c.id = a.subject_id
        where c.business_id = $1 and c.job_id = $2 and c.urgent`,
      [business.businessId, jobId],
    );
    expect(alerted!.n).toBeGreaterThan(0);
    expect((await claim('Tariq')).status).toBe(200);
  }, 300_000);

  it('leaves the job with Ben when he offers it round and no diary can take its day', async () => {
    const { jobId, exceptionId, desk, unvet } = await paidAndUnclaimed();
    await unvet('Dev');

    const offered = await desk('reassignException', { exceptionId }, { reoffer: true });
    expect([offered.status, await offered.json()]).toEqual([200, { id: exceptionId, outcome: 'escalated' }]);
    expect(await claimsOf(jobId)).toEqual([{ status: 'open', urgent: false, booking: null }]);
  }, 300_000);

  /** Ben shuts the holding handyman's whole day, and asks for the work on it to move. */
  async function shutHoldersDay(job: Awaited<ReturnType<typeof paidAndUnclaimed>>) {
    const shut = await job.desk(
      'setHandymanAvailability',
      { partyId: job.handymanId(job.holder) },
      { days: [{ day: AFTER_THE_BAR, isAvailable: false }], clashes: 'move' },
    );
    expect(shut.status).toBe(200);
    await job.runQueue();
  }

  it('moves a paid unclaimed day to another diary when its holder takes the day off', async () => {
    const job = await paidAndUnclaimed({ others: true });
    await shutHoldersDay(job);

    const places = await placesOf(job.jobId);
    expect(places).toEqual([expect.objectContaining({ status: 'held', day: AFTER_THE_BAR, slot: 'am' })]);
    expect(places[0]!.who).not.toBe(job.holder);
    expect(await claimsOf(job.jobId)).toEqual([{ status: 'open', urgent: false, booking: null }]);
    expect(await openCards(job.jobId)).not.toContain('paid_without_date');
  }, 300_000);

  it('gives Ben the paid job with no date when the only diary holding its day shuts it', async () => {
    const job = await paidAndUnclaimed();
    await shutHoldersDay(job);

    expect(await placesOf(job.jobId)).toEqual([]);
    expect(await claimsOf(job.jobId)).toEqual([{ status: 'cancelled', urgent: false, booking: null }]);
    expect(await openCards(job.jobId)).toContain('paid_without_date');
  }, 300_000);

  it('holds no day with a handyman barred from claiming it', async () => {
    const first = await herJob({ only: 'Dev' });
    await first.pay(await first.book());
    wait(PAST_HIS_HOUR);
    // Given back 39 hours before the visit, past his hour: Dev claims nothing for a week.
    expect((await first.drop('Dev')).status).toBe(200);
    const second = await anotherJob(first.app);

    const refused = await second.book({ ...HER_CHOICE, day: '2026-11-27' });
    expect([refused.status, await refused.json()]).toEqual([409, { error: 'slot_unavailable' }]);
    expect(await placesOf(second.jobId)).toEqual([]);
  }, 300_000);

  // The captain's choice of confirmed days only (a usual day opens while confirmed in the last 14
  // days) stops new sales; a day already paid for stays with the diary holding it.
  describe('when the holder’s week lapses after the day is held', () => {
    /** Confirms their usual days again, dated so that the confirmation lapses a minute from now. */
    const lapsesSoon = (partyId: string) =>
      scoped(async (scope) => {
        const confirmed = new Date(Date.now() - 14 * DAY + 60_000);
        for (const dayOfWeek of [1, 2, 3, 4, 5])
          await setStandingDay(
            scope,
            { partyId, dayOfWeek, startTime: '08:00', endTime: '17:00', isActive: true, by: BY },
            confirmed,
          );
      });
    async function onlyDev() {
      const job = await herJob({ only: 'Dev' });
      await lapsesSoon(job.handymanId('Dev'));
      return job;
    }
    it.each([
      ['inside her payment window', 5],
      ['after her payment window, before the checkout is closed', 21],
    ])(
      'keeps her paid day when she pays %s',
      async (_when, minutes) => {
        const job = await onlyDev();
        const reference = await job.settle(await job.book());
        wait(minutes);

        expect(await job.deliver(reference)).toBe('booked');
        expect(await placesOf(job.jobId)).toEqual([
          expect.objectContaining({ who: 'Dev', status: 'confirmed', day: DAY_BOOKED, slot: 'am' }),
        ]);
        expect(await openCards(job.jobId)).not.toContain('paid_without_date');
      },
      300_000,
    );

    it('posts the paid day again when Ben offers it round, and still guards its held half', async () => {
      const job = await herJob({ only: 'Dev' });
      await barFor(job, 'Dev');
      await lapsesSoon(job.handymanId('Dev'));
      await job.pay(await job.book({ ...HER_CHOICE, day: AFTER_THE_BAR }));
      wait(31);
      await job.runQueue();

      const afternoonOnly = { day: AFTER_THE_BAR, isAvailable: true, startTime: '12:00', endTime: '17:00' };
      expect(await changeDay(job, 'Dev', afternoonOnly, 'keep')).toEqual({
        saved: false,
        clashes: [{ day: AFTER_THE_BAR, slot: 'am', status: 'to_claim' }],
      });
      const offered = await job.desk(
        'reassignException',
        { exceptionId: await unassignedCard(job.jobId) },
        { reoffer: true },
      );
      expect([offered.status, await offered.json()]).toMatchObject([200, { outcome: 'reoffered' }]);
      expect(await placesOf(job.jobId)).toEqual([
        expect.objectContaining({ who: 'Dev', status: 'held', day: AFTER_THE_BAR, slot: 'am' }),
      ]);
    }, 300_000);

    it('books the paid day for its holder, placed by Ben while she was paying late', async () => {
      const job = await onlyDev();
      const reference = await job.settle(await job.book());
      await scoped((scope) =>
        raiseUnassigned(scope, { jobId: job.jobId, reason: 'no_offers', by: BY, at: new Date() }),
      );
      const placed = await job.desk(
        'reassignException',
        { exceptionId: await unassignedCard(job.jobId) },
        { contractorPartyId: job.handymanId('Dev') },
      );
      expect(placed.status).toBe(200);
      wait(21);

      expect(await job.deliver(reference)).toBe('booked');
      expect(await placesOf(job.jobId)).toEqual([
        expect.objectContaining({ who: 'Dev', status: 'confirmed', day: DAY_BOOKED }),
      ]);
    }, 300_000);

    it('names no work when a typed day is cleared from a day already booked', async () => {
      const job = await onlyDev();
      await job.pay(await job.book());
      const open = { day: DAY_BOOKED, isAvailable: true, startTime: '08:00', endTime: '17:00' };
      expect(await changeDay(job, 'Dev', open)).toEqual({ saved: true, clashes: [] });
      wait(5);

      const cleared = await job.changeOwnDiary('Dev', { clearDays: [DAY_BOOKED] });
      expect(cleared).toMatchObject({ saved: true, clashes: [] });
    }, 300_000);
  });

  // The accepted plan for a flexible price: she pays less, a day is held, and suitable handymen pick it.
  describe('a flexible booking, Let us pick', () => {
    type Job = Awaited<ReturnType<typeof herJob>>;
    /** Booked on Monday 23 November at 17:00: the last day it can be promised by, a fortnight on. */
    const DONE_BY = '2026-12-07';
    /** Let us pick books any weekday, with none crossed out: the weekend is never offered. */
    const NOT_DAYS = ['2026-11-28', '2026-11-29', '2026-12-05', '2026-12-06'];
    const FLEXIBLE = { tier: 'relax', paymentOption: 'deposit_then_balance' };
    /** What the drafted quote's three lines pay a handyman: her saving is never taken from it. */
    const PAY = 146_00;
    const TRAVEL_THAT_REFUSES_THE_SAVING = 10_00;
    const picksPage = async (job: Job) =>
      QuotePicksView.parse(await (await job.app.request(`${API}${job.quotePath('picks')}`)).json());
    const offeredTo = async (job: Job, name: string) => (await job.feedPost(name)).post!.picks!;
    const take = async (job: Job, name: string, day: string) => {
      const response = await job.app.request(
        `${API}${API_ROUTES.feedClaim.path.replace(':postId', (await job.feedPost(name)).post!.id)}`,
        {
          method: 'POST',
          headers: {
            authorization: `Bearer ${name}`,
            [BUSINESS_HEADER]: business.businessId,
            'content-type': 'application/json',
          },
          body: JSON.stringify({ day }),
        },
      );
      return response.status;
    };
    const paidFlexibly = async (options: { only?: string } = {}) => {
      const job = await herJob({ drafted: true, ...options });
      await job.pay(await job.book(FLEXIBLE));
      await job.runQueue();
      return job;
    };
    const takesOff = async (job: Job, name: string, days: string[]) => {
      const shut = await job.desk(
        'setHandymanAvailability',
        { partyId: job.handymanId(name) },
        { days: days.map((day) => ({ day, isAvailable: false })), clashes: 'move' },
      );
      expect(shut.status).toBe(200);
      await job.runQueue();
    };
    const everyDay = (from: string, to: string) => {
      const days: string[] = [];
      for (let at = Date.parse(from); at <= Date.parse(to); at += DAY)
        days.push(new Date(at).toISOString().slice(0, 10));
      return days;
    };

    /** Intent: HAO-1716, Ben places tree work after either payment; the Feed's claim, pick and earlier-time routes stay shut. */
    it('puts a paid flexible tree job on Ben’s queue at once, with nothing for the team to pick or offer', async () => {
      const job = await herJob({ drafted: true, beforeSheOpens: treeTeam });
      await job.pay(await job.book(FLEXIBLE));
      await job.runQueue();

      expect(await openCards(job.jobId)).toContain('unassigned');
      expect(await alertsFor(job.jobId)).toEqual([]);
      const toldFlexible = job.toHer().join('\n');
      expect(toldFlexible).toContain('Our qualified tree team will confirm who is coming and the day.');
      expect(toldFlexible).not.toMatch(/get your job done by|takes the job/);
      const seen = await offeredTo(job, 'Dev');
      expect(seen).toMatchObject({ state: 'claimable', action: 'none', flexible: null, gap: null });
      const day = seen.day ?? '2026-11-30';
      expect(await take(job, 'Dev', day)).toBe(409);
      await expect(
        scoped((scope) =>
          offerGap(
            scope,
            { jobId: job.jobId, contractorPartyId: job.handymanId('Dev'), day, slot: 'am' },
            new Date(),
          ),
        ),
      ).rejects.toMatchObject({ refusal: 'not_eligible' });

      // A diary closure moves the held day, and no clock then books it for the holder.
      const [held] = await placesOf(job.jobId);
      // Every diary shuts the held day, so the claim itself moves to another day; the queue then runs the move.
      const claimDay = () =>
        t.admin<{ day: string }>(
          "select to_char(day, 'YYYY-MM-DD') as day from job_claims where business_id = $1 and job_id = $2 and status = 'open'",
          [business.businessId, job.jobId],
        );
      const [dayBefore] = await claimDay();
      for (const name of ['Joel', 'Tariq', 'Callum', 'Dev']) {
        const shut = await job.desk(
          'setHandymanAvailability',
          { partyId: job.handymanId(name) },
          { days: [{ day: held!.day, isAvailable: false }], clashes: 'move' },
        );
        expect(shut.status).toBe(200);
      }
      await job.runQueue();
      expect((await claimDay())[0]!.day).not.toBe(dayBefore!.day);
      const clock = () =>
        t.admin<{ n: number }>(
          "select count(*)::int as n from queue.jobs where type = 'picks.flex_due' and business_id = $1",
          [business.businessId],
        );
      expect((await clock())[0]!.n).toBe(0);
      const [claim] = await claimsOf(job.jobId);
      const [open] = await t.admin<{ id: string }>(
        "select id from job_claims where business_id = $1 and job_id = $2 and status = 'open'",
        [business.businessId, job.jobId],
      );
      expect(claim).toMatchObject({ status: 'open' });
      await expect(
        scoped((scope) => bookUnpickedFlexible(scope, open!.id, new Date('2027-06-01T09:00:00Z'))),
      ).resolves.toBe('skipped');
      expect(await claimsOf(job.jobId)).toEqual([{ status: 'open', urgent: false, booking: null }]);
      expect(await stageOf(job.jobId)).not.toBe('scheduled');

      await scoped((scope) =>
        placeVisit(
          scope,
          {
            jobId: job.jobId,
            contractorPartyId: job.handymanId('Dev'),
            day: DAY_BOOKED,
            by: BY,
            tellCustomer: false,
          },
          new Date(),
        ),
      );
      expect(await placesOf(job.jobId)).toEqual([
        expect.objectContaining({ who: 'Dev', status: 'confirmed' }),
      ]);
    }, 300_000);

    // Intent: HAO-611 piece 7, the who-books screen counts a paid flexible booking under Let us pick.
    it('shows on the who-books screen as one Let us pick booking, paid', async () => {
      const job = await paidFlexibly();
      expect(await waysSeen(job)).toEqual({ let_us_pick: [1, 1] });
    }, 300_000);

    it('is offered cheaper than the day price, at the charge its booking takes, and holds a day at least four days out', async () => {
      const job = await herJob({ drafted: true });
      const before = await picksPage(job);
      const offer = before.instant!.flexible!;
      expect(offer.through).toBe(DONE_BY);
      // The soonest she can be told of in time is the day after tomorrow, but Priority covers 25 Nov
      // (inside 48 hours), so the days begin after it; weekdays only, none to cross out.
      expect(offer.days).toEqual(everyDay('2026-11-26', DONE_BY).filter((day) => !NOT_DAYS.includes(day)));
      expect(offer.totalPence).toBeLessThan(before.instant!.totalPence);

      await job.pay(await job.book(FLEXIBLE));
      await job.runQueue();
      expect(
        await t.admin(
          'select amount_pence::int as amount from checkouts where business_id = $1 and job_id = $2',
          [business.businessId, job.jobId],
        ),
      ).toEqual([{ amount: offer.depositPence }]);
      const [place, ...others] = await placesOf(job.jobId);
      expect(others).toEqual([]);
      expect(place!.status).toBe('held');
      expect(everyDay('2026-11-27', DONE_BY).filter((day) => !NOT_DAYS.includes(day))).toContain(place!.day);
      expect(await claimsOf(job.jobId)).toEqual([expect.objectContaining({ status: 'open' })]);
      // She is shown the last day, never the day held.
      expect((await picksPage(job)).booked).toMatchObject({ day: null, slot: null, doneBy: DONE_BY });
    }, 300_000);

    // Intent: off-path parity (HAO-2213): an ordinary /picks refresh, with no gift or options named, answers as it
    // always did once a checkout has recorded an option and been abandoned.
    it('answers a plain picks read after an abandoned checkout recorded an option', async () => {
      const job = await herJob({ drafted: true });
      expect((await job.book({ ...FLEXIBLE, options: ['alarm_check'] })).status).toBe(200);
      expect((await job.publicPost(job.quotePath('cancel'))).status).toBe(200);
      expect((await job.app.request(`${API}${job.quotePath('picks')}`)).status).toBe(200);
    }, 300_000);

    // Intent: off-path parity (HAO-2213): with the charge off, a gift the page has paused (the jobs kept come to less
    // than the offer asks) cannot refuse the picks read and take the job's Priority and Let us pick offers with it.
    it('keeps the job’s offers on a picks read that names a paused gift, with the charge off', async () => {
      const offerWith = (minQuotePence: number) =>
        scoped((scope) =>
          setOffers(
            scope,
            {
              offers: [
                {
                  key: 'christmas-2026',
                  name: 'Christmas offer',
                  pageWords: 'Book a job over £100 and get one small job on us.',
                  whatsappWords: 'Hi Handy, I’d like the Christmas offer',
                  start: new Date(Date.now() - DAY).toISOString(),
                  end: new Date(Date.now() + 30 * DAY).toISOString(),
                  snow: true,
                  gift: {
                    minQuotePence,
                    firstTimeOnly: false,
                    excludeQuotedCategories: false,
                    maxMinutes: 45,
                    handymanPayBps: 10_000,
                  },
                },
              ],
            },
            BY,
          ),
        );
      const job = await herJob({
        drafted: true,
        beforeSheOpens: async ({ jobId }) => {
          const profiles = await t.admin<{
            party_id: string;
            skills: string[];
            accreditations: string[];
            radius_miles: number;
            base_latitude: number | null;
            base_longitude: number | null;
          }>(
            `select party_id, skills, accreditations, radius_miles, base_latitude, base_longitude from contractor_profiles where business_id = $1`,
            [business.businessId],
          );
          await scoped(async (scope) => {
            for (const profile of profiles)
              await setContractorProfile(
                scope,
                {
                  partyId: profile.party_id,
                  skills: [...profile.skills, 'silicone_sealant'],
                  accreditations: profile.accreditations,
                  radiusMiles: profile.radius_miles,
                  base:
                    profile.base_latitude === null || profile.base_longitude === null
                      ? null
                      : { latitude: profile.base_latitude, longitude: profile.base_longitude },
                  by: BY,
                },
                new Date(Date.now() + 60_000),
              );
          });
          await offerWith(10_000);
          await scoped((scope) =>
            tagJobWithOffer(scope, {
              jobId,
              offerKey: 'christmas-2026',
              source: 'form',
              by: BY,
              at: new Date(),
              whileLive: false,
            }),
          );
        },
      });
      const gift = QuotePageView.parse(await (await job.app.request(`${API}${job.quotePath('view')}`)).json())
        .welcomeGift!.options[0]!.id;
      const bare = (await picksPage(job)).instant!;
      expect(bare.flexible).not.toBeNull();
      await offerWith(900_000);
      const read = await job.app.request(`${API}${job.quotePath('picks')}?gift=${gift}`);
      expect(read.status).toBe(200);
      expect(QuotePicksView.parse(await read.json()).instant).toEqual(bare);
      // With the charge on the paused gift is refused for Let us pick alone: Priority and Today stay on the page.
      try {
        await scoped(async (scope) => {
          await writeSetting(scope, { key: 'allocation.strategy', value: 'full_days', by: BY });
          await writeSetting(scope, { key: 'routing.lone_visit_charge', value: true, by: BY });
        });
        const refused = await job.app.request(`${API}${job.quotePath('picks')}?gift=${gift}`);
        expect(refused.status).toBe(200);
        const instant = QuotePicksView.parse(await refused.json()).instant!;
        expect(instant.flexible).toBeNull();
        expect(instant.priority).toEqual(bare.priority);
        expect(instant.today).toEqual(bare.today);
      } finally {
        await scoped(async (scope) => {
          await writeSetting(scope, { key: 'routing.lone_visit_charge', value: false, by: BY });
          await writeSetting(scope, { key: 'allocation.strategy', value: 'as_built', by: BY });
        });
      }
    }, 300_000);

    // Intent: HAO-1908 Part 4 cases 1 and 2 on the default one-hour general-fixing job (no part, the business's tariff,
    // nobody holds it): the charge on takes Let us pick from the page, /picks and the desk's gate and leaves Pick a Day
    // and Priority; the charge off offers it as on main.
    it('withdraws Let us pick on the default one-hour job and keeps Pick a Day and Priority', async () => {
      const job = await herJob({ drafted: true, oneHour: true });
      const setCharge = (on: boolean) =>
        scoped(async (scope) => {
          await writeSetting(scope, {
            key: 'allocation.strategy',
            value: on ? 'full_days' : 'as_built',
            by: BY,
          });
          await writeSetting(scope, { key: 'routing.lone_visit_charge', value: on, by: BY });
        });
      const read = async () => {
        const tiers = QuotePageView.parse(
          await (await job.app.request(`${API}${job.quotePath('view')}`)).json(),
        ).quote!.dateTiers.map((tier) => tier.tier);
        const instant = (await picksPage(job)).instant!;
        const desk = await scoped(async (scope) => {
          const version = (await loadQuoteForJob(scope, job.jobId))!.current!;
          return flexibleSaleAllowed(
            scope,
            version,
            version.lines.map((line) => line.lineKey),
          );
        });
        return { tiers, flexible: instant.flexible !== null, priority: instant.priority !== null, desk };
      };
      try {
        await setCharge(false);
        const main = await read();
        expect(main).toMatchObject({ flexible: true, priority: true, desk: true });
        expect(main.tiers).toEqual(expect.arrayContaining(['priority', 'pick_a_day', 'relax']));
        await setCharge(true);
        const on = await read();
        expect(on).toMatchObject({ flexible: false, priority: true, desk: false });
        expect(on.tiers).toEqual(main.tiers.filter((tier) => tier !== 'relax'));
      } finally {
        await setCharge(false);
      }
    }, 300_000);

    // Intent: the captain's call on HAO-2181: on the real unnamed drafted job, whose £146 of pay already reaches the £75
    // floor, the charge on costs no top-up and the page, /picks and the desk's gate offer Let us pick as with it off.
    it('offers Let us pick on the real job whose pay reaches the floor, with no top-up', async () => {
      const job = await herJob({ drafted: true });
      const setCharge = (on: boolean) =>
        scoped(async (scope) => {
          await writeSetting(scope, {
            key: 'allocation.strategy',
            value: on ? 'full_days' : 'as_built',
            by: BY,
          });
          await writeSetting(scope, { key: 'routing.lone_visit_charge', value: on, by: BY });
        });
      const offer = async () => {
        const tiers = QuotePageView.parse(
          await (await job.app.request(`${API}${job.quotePath('view')}`)).json(),
        ).quote!.dateTiers.map((tier) => tier.tier);
        const flexible = QuotePicksView.parse(
          await (await job.app.request(`${API}${job.quotePath('picks')}`)).json(),
        ).instant!.flexible;
        const { desk, topUpPence } = await scoped(async (scope) => {
          const version = (await loadQuoteForJob(scope, job.jobId))!.current!;
          const keys = version.lines.filter((line) => line.status !== 'declined').map((line) => line.lineKey);
          return {
            desk: await flexibleSaleAllowed(scope, version, keys),
            topUpPence: (await letUsPickCost(scope, version, keptLinesPriced(version, keys)))?.topUpPence,
          };
        });
        return { relax: tiers.includes('relax'), flexible: flexible !== null, desk, topUpPence };
      };
      try {
        await setCharge(false);
        const off = await offer();
        await setCharge(true);
        const on = await offer();
        expect(on).toEqual({ ...off, topUpPence: 0 });
        expect(off.topUpPence).toBeUndefined();
        expect(on.relax && on.flexible && on.desk).toBe(true);
      } finally {
        await setCharge(false);
      }
    }, 300_000);

    // Intent: the captain's call on HAO-2181: /picks judges the service options she has chosen, not only the lines
    // kept, so a chosen option's pay can withdraw an offer the bare lines would make.
    it('judges the chosen service options on the picks page', async () => {
      const job = await herJob({ drafted: true });
      const offered = async (query: string) =>
        QuotePicksView.parse(await (await job.app.request(`${API}${job.quotePath('picks')}${query}`)).json())
          .instant!.flexible !== null;
      const bare: boolean[] = [];
      const chosen: boolean[] = [];
      try {
        await scoped(async (scope) => {
          await writeSetting(scope, { key: 'allocation.strategy', value: 'full_days', by: BY });
          await writeSetting(scope, { key: 'routing.lone_visit_charge', value: true, by: BY });
        });
        for (let floor = 14_000; floor <= 20_000; floor += 250) {
          await scoped((scope) => setLoneVisitSetting(scope, 'routing.lone_visit_floor_pence', floor, BY));
          bare.push(await offered(''));
          chosen.push(await offered('?options=alarm_check'));
        }
        expect(bare).toContain(true);
        expect(chosen, 'the option moves where the offer is withdrawn').not.toEqual(bare);
        expect((await job.app.request(`${API}${job.quotePath('picks')}?options=nonsense`)).status).toBe(422);
      } finally {
        await scoped(async (scope) => {
          await writeSetting(scope, { key: 'routing.lone_visit_charge', value: false, by: BY });
          await writeSetting(scope, { key: 'allocation.strategy', value: 'as_built', by: BY });
          await setLoneVisitSetting(scope, 'routing.lone_visit_floor_pence', 7_500, BY);
        });
      }
    }, 300_000);

    // Intent: the offer shown for a chosen option is the price the customer is asked to pay for it (HAO-2213).
    it('shows the price of a chosen option on the picks page that the exact price gives', async () => {
      const job = await herJob({ drafted: true });
      const flexible = async (query: string) =>
        QuotePicksView.parse(await (await job.app.request(`${API}${job.quotePath('picks')}${query}`)).json())
          .instant!.flexible!;
      const bare = await flexible('');
      const chosen = await flexible('?options=alarm_check');
      const priced = QuoteChoicePrice.parse(
        await (
          await job.publicPost(job.quotePath('price'), { tier: 'relax', options: ['alarm_check'] })
        ).json(),
      );
      expect(chosen.totalPence).toBeGreaterThan(bare.totalPence);
      expect(chosen.totalPence).toBe(priced.totalPence);
    }, 300_000);

    // Intent: HAO-2227 — a Let us pick the picks read offers for a chosen option books at its own price: the read, the
    // exact price, the tier the page lists and the checkout's amount agree, under each payment option, at every floor.
    for (const paymentOption of ['deposit_then_balance', 'pay_in_full'] as const)
      it(`books the offered Let us pick at its own price with a chosen option, paying ${paymentOption}`, async () => {
        const job = await herJob({ drafted: true });
        const offered: number[] = [];
        let withdrawn = 0;
        try {
          await scoped(async (scope) => {
            await writeSetting(scope, { key: 'allocation.strategy', value: 'full_days', by: BY });
            await writeSetting(scope, { key: 'routing.lone_visit_charge', value: true, by: BY });
          });
          const flexibleAt = async (floor: number) => {
            await scoped((scope) => setLoneVisitSetting(scope, 'routing.lone_visit_floor_pence', floor, BY));
            return QuotePicksView.parse(
              await (await job.app.request(`${API}${job.quotePath('picks')}?options=alarm_check`)).json(),
            ).instant!.flexible;
          };
          for (let floor = 14_000; floor <= 20_000; floor += 500) {
            const read = await flexibleAt(floor);
            if (!read) {
              withdrawn += 1;
              continue;
            }
            offered.push(floor);
            const price = await job.publicPost(job.quotePath('price'), {
              tier: 'relax',
              options: ['alarm_check'],
            });
            expect(price.status, `exact price at ${floor}`).toBe(200);
            const priced = QuoteChoicePrice.parse(await price.json());
            expect(priced.totalPence).toBe(read.totalPence);
            expect(priced.dateTiers!.find((tier) => tier.tier === 'relax')?.totalPence).toBe(read.totalPence);
          }
          expect(withdrawn, 'the scan crosses the floor where the offer is withdrawn').toBeGreaterThan(0);
          expect(offered.length).toBeGreaterThan(0);
          // Booked at the dearest floor it is still offered at, where the top-up is largest.
          const read = (await flexibleAt(offered.at(-1)!))!;
          const started = await job.book({ ...FLEXIBLE, paymentOption, options: ['alarm_check'] });
          expect(started.status, await started.clone().text()).toBe(200);
          const { amountPence } = (await started.json()) as { amountPence: number };
          // The lines charged are the row's own price; paying in full takes its discount off the amount, not the lines.
          const [checkout] = await t.admin<{ gross: string; amount: string }>(
            `select (select coalesce(sum((l->>'grossPence')::int), 0) from jsonb_array_elements(lines) l)::text as gross, amount_pence::text as amount from checkouts where job_id = $1`,
            [job.jobId],
          );
          expect(Number(checkout!.gross)).toBe(read.totalPence);
          expect(amountPence).toBe(Number(checkout!.amount));
          if (paymentOption === 'deposit_then_balance') expect(amountPence).toBe(read.depositPence);
          else expect(amountPence).toBeLessThanOrEqual(read.totalPence);
        } finally {
          await scoped(async (scope) => {
            await writeSetting(scope, { key: 'routing.lone_visit_charge', value: false, by: BY });
            await writeSetting(scope, { key: 'allocation.strategy', value: 'as_built', by: BY });
            await setLoneVisitSetting(scope, 'routing.lone_visit_floor_pence', 7_500, BY);
          });
        }
      }, 300_000);

    // Intent: HAO-2227 engineering call — the visit the offer is held for is sized with the gift's and options' minutes, as
    // checkout sizes it: a gift too long for any handyman's day withdraws the offer the bare lines make.
    it('sizes the flexible visit with the chosen gift and options’ minutes', async () => {
      const job = await herJob({ drafted: true });
      const read = (chosen: Parameters<typeof instantPageFlexible>[5]) =>
        scoped(async (scope) => {
          const version = (await loadQuoteForJob(scope, job.jobId))!.current!;
          return instantPageFlexible(scope, job.jobId, version, null, new Date(), chosen);
        });
      expect(await read({})).not.toBeNull();
      const gift = { minutes: 20 * 60, listPricePence: 3_000, vatPence: 500, handymanPayBps: 10_000 };
      expect(await read({ gift })).toBeNull();
    }, 300_000);

    // Intent: the operator puts a paid visit on a chosen day for a named handyman, as already
    // accepted, also where the day was only held and nobody had picked it.
    it('is booked by the operator for a named handyman on a chosen day, closing its Feed claim', async () => {
      const job = await paidFlexibly();
      const [held] = await placesOf(job.jobId);
      const dev = job.handymanId('Dev');
      await scoped((scope) =>
        placeVisit(
          scope,
          { jobId: job.jobId, contractorPartyId: dev, day: '2026-12-02', by: BY, tellCustomer: false },
          new Date(),
        ),
      );
      expect(await placesOf(job.jobId)).toEqual([
        expect.objectContaining({ who: 'Dev', status: 'confirmed', day: '2026-12-02', slot: held!.slot }),
      ]);
      expect(await claimsOf(job.jobId)).toEqual([expect.objectContaining({ status: 'claimed' })]);
      expect(await stageOf(job.jobId)).toBe('scheduled');
    }, 300_000);

    it('is neither offered nor sold while no handyman has a place to hold', async () => {
      const job = await herJob({ drafted: true, only: 'Dev' });
      await takesOff(job, 'Dev', everyDay('2026-11-27', DONE_BY));

      const view = await picksPage(job);
      expect(view.instant!.days.length).toBeGreaterThan(0);
      expect(view.instant!.flexible).toBeNull();
      expect((await job.book(FLEXIBLE)).status).toBe(409);
      expect(await claimsOf(job.jobId)).toEqual([]);
      expect(await placesOf(job.jobId)).toEqual([]);
    }, 300_000);

    // The captain's answer at review: the handyman whose diary holds a flexible job may shut that
    // time, and Handy moves the held job elsewhere.
    it('lets the holder shut the time held for it, moving the hold, and gives Ben the job only when nowhere takes it', async () => {
      const KEPT = '2026-12-02';
      const job = await herJob({ drafted: true, only: 'Dev' });
      // Dev has only the one day open, so it is the day held.
      await takesOff(
        job,
        'Dev',
        everyDay('2026-11-25', DONE_BY).filter((day) => day !== KEPT),
      );
      await job.pay(await job.book(FLEXIBLE));
      await job.runQueue();
      const told = job.toHer().length;
      const held = async () => (await placesOf(job.jobId)).filter((place) => place.status === 'held');
      expect(await held()).toEqual([expect.objectContaining({ who: 'Dev', day: KEPT, slot: 'am' })]);
      expect((await job.ownDiary('Dev')).bookings).toEqual([
        expect.objectContaining({ day: KEPT, status: 'to_claim', movable: true }),
      ]);

      const afternoonOnly = { day: KEPT, isAvailable: true, startTime: '12:00', endTime: '17:00' };
      const asks = {
        saved: false,
        clashes: [expect.objectContaining({ day: KEPT, slot: 'am', status: 'to_claim', movable: true })],
      };
      expect(await job.changeOwnDiary('Dev', { days: [afternoonOnly] })).toMatchObject(asks);
      expect(await job.changeOwnDiary('Dev', { days: [afternoonOnly], clashes: 'keep' })).toMatchObject(asks);
      expect((await job.ownDiary('Dev')).typedDays.filter((typed) => typed.day === KEPT)).toEqual([]);

      expect(await job.changeOwnDiary('Dev', { days: [afternoonOnly], clashes: 'move' })).toMatchObject({
        saved: true,
      });
      await job.runQueue();
      expect(await held()).toEqual([expect.objectContaining({ who: 'Dev', day: KEPT, slot: 'pm' })]);
      expect(await claimsOf(job.jobId)).toEqual([expect.objectContaining({ status: 'open' })]);
      expect(await openCards(job.jobId)).not.toContain('paid_without_date');

      wait(1);
      const off = { day: KEPT, isAvailable: false };
      expect(await job.changeOwnDiary('Dev', { days: [off], clashes: 'move' })).toMatchObject({
        saved: true,
      });
      await job.runQueue();
      expect(await held()).toEqual([]);
      expect(await openCards(job.jobId)).toContain('paid_without_date');
      // She was told no day, so a move tells her nothing.
      expect(job.toHer()).toHaveLength(told);
    }, 300_000);

    // Review finding on this change: booked work shut along with the held job keeps its two usual
    // choices, and the held job moves under either.
    it('keeps the holder’s booked job and moves only the held one when they shut a day with both', async () => {
      const KEPT = '2026-12-02';
      const SPARE = '2026-12-03';
      const job = await herJob({ drafted: true, only: 'Dev' });
      await takesOff(
        job,
        'Dev',
        everyDay('2026-11-25', DONE_BY).filter((day) => day !== KEPT && day !== SPARE),
      );
      await job.pay(await job.book(FLEXIBLE));
      await job.runQueue();
      const other = await anotherJob(job.app);
      await job.pay(await other.book({ ...HER_CHOICE, day: KEPT, slot: 'pm' }));
      await job.runQueue();
      const booked = [expect.objectContaining({ who: 'Dev', status: 'confirmed', day: KEPT, slot: 'pm' })];
      expect(await placesOf(other.jobId)).toEqual(booked);

      const off = { day: KEPT, isAvailable: false };
      expect(await job.changeOwnDiary('Dev', { days: [off], clashes: 'keep' })).toMatchObject({
        saved: true,
      });
      await job.runQueue();
      expect((await placesOf(job.jobId)).filter((place) => place.status === 'held')).toEqual([
        expect.objectContaining({ who: 'Dev', day: SPARE }),
      ]);
      expect(await placesOf(other.jobId)).toEqual(booked);
      expect(
        await t.admin(
          `select payload->>'jobId' as job from queue.jobs where business_id = $1 and type = 'booking.day_move'`,
          [business.businessId],
        ),
      ).toEqual([{ job: job.jobId }]);
    }, 300_000);

    it('is neither offered nor sold when the minimum profit refuses its saving, while her day still is', async () => {
      // Other travel cost at which her price clears the minimum profit in full, and not 15% off labour.
      const job = await herJob({ drafted: true, travelPence: TRAVEL_THAT_REFUSES_THE_SAVING });
      expect(
        await t.admin(
          `select tier->>'discountPence' as off from quote_versions v,
             jsonb_array_elements(v.flex_options->'tiers') tier
            where v.business_id = $1 and v.status = 'approved' and tier->>'tier' = 'relax'`,
          [business.businessId],
        ),
      ).toEqual([{ off: '0' }]);

      const view = await picksPage(job);
      expect(view.instant!.days.length).toBeGreaterThan(0);
      expect(view.instant!.flexible).toBeNull();
      expect((await job.book(FLEXIBLE)).status).toBe(409);
      expect(await claimsOf(job.jobId)).toEqual([]);
      expect(await placesOf(job.jobId)).toEqual([]);
    }, 300_000);

    it('shows each suitable handyman the days that fit, alerts each once and leaves out the weekend', async () => {
      const job = await paidFlexibly();
      const picks = await offeredTo(job, 'Dev');
      expect(picks).toMatchObject({ action: 'pick', day: null, slot: null, handyPayPence: PAY });
      const days = picks.flexible!.days.map((day) => day.day);
      expect(days.length).toBeGreaterThan(0);
      expect(days.filter((day) => NOT_DAYS.includes(day) || day < '2026-11-25' || day > DONE_BY)).toEqual([]);
      expect((await offeredTo(job, 'Sam')).action).toBe('none');
      await job.runQueue();
      expect(await alertsFor(job.jobId)).toEqual(ELIGIBLE);
      expect(await take(job, 'Dev', NOT_DAYS[0]!)).toBe(422);
      expect(await claimsOf(job.jobId)).toEqual([expect.objectContaining({ status: 'open' })]);
    }, 300_000);

    it('opens a day a handyman had closed when that is the day he picks', async () => {
      const job = await paidFlexibly();
      const [held] = await placesOf(job.jobId);
      const day = (await offeredTo(job, 'Dev')).flexible!.days.find((d) => d.day !== held!.day)!.day;
      await takesOff(job, 'Dev', [day]);
      const onFeed = async () => (await offeredTo(job, 'Dev')).flexible!.days.find((d) => d.day === day);
      expect(await onFeed()).toMatchObject({ closed: true });
      wait(1);

      expect(await take(job, 'Dev', day)).toBe(200);

      expect(await placesOf(job.jobId)).toEqual([
        expect.objectContaining({ who: 'Dev', status: 'confirmed', day }),
      ]);
      const [diary] = await withBusiness(t.db, business, (scope) =>
        capacityOverDays(scope, { contractorPartyId: job.handymanId('Dev'), from: day, days: 1 }, new Date()),
      );
      expect(diary!.window).not.toBeNull();
    }, 300_000);

    /** Ben places the open job with a handyman himself. */
    const places = async (job: Job, name: string) =>
      withBusiness(t.db, business, async (scope) =>
        assignByOperator(
          scope,
          {
            jobId: job.jobId,
            contractorPartyId: job.handymanId(name),
            by: (await loadPrincipal(scope, business.parties.operator))!,
          },
          new Date(),
        ),
      );

    it('books another of his days when Ben places it with a handyman who cannot do the held one', async () => {
      const job = await paidFlexibly();
      const [held] = await placesOf(job.jobId);
      const other = ELIGIBLE.find((name) => name !== held!.who)!;
      await takesOff(job, other, [held!.day]);

      await places(job, other);

      const [place, ...rest] = await placesOf(job.jobId);
      expect(rest).toEqual([]);
      expect(place).toMatchObject({ who: other, status: 'confirmed' });
      expect(place!.day).not.toBe(held!.day);
      expect(NOT_DAYS).not.toContain(place!.day);
    }, 300_000);

    it('never books it inside 48 hours when Ben places it the day before the held day', async () => {
      const job = await paidFlexibly();
      const [held] = await placesOf(job.jobId);
      // Ten in the morning the day before: the held day starts within a day of it.
      wait((Date.parse(`${held!.day}T10:00:00Z`) - DAY - Date.now()) / 60_000);

      await places(job, held!.who);

      const [place] = await placesOf(job.jobId);
      expect(place).toMatchObject({ who: held!.who, status: 'confirmed' });
      expect(Date.parse(`${place!.day}T00:00:00Z`)).toBeGreaterThanOrEqual(
        Date.parse(`${held!.day}T00:00:00Z`) + DAY,
      );
    }, 300_000);

    it('pays a handyman that on the same quote booked for a day', async () => {
      const job = await herJob({ drafted: true });
      await job.pay(await job.book({ ...HER_CHOICE, day: '2026-11-27' }));
      await job.runQueue();
      const [booked] = await placesOf(job.jobId);
      expect((await offeredTo(job, booked!.who)).handyPayPence).toBe(PAY);
    }, 300_000);

    it('books the day one handyman picks, frees the held place and tells her the day once', async () => {
      const job = await paidFlexibly();
      const [held] = await placesOf(job.jobId);
      const picked = (await offeredTo(job, 'Dev')).flexible!.days.find((d) => d.day !== held!.day)!.day;
      const told = job.toHer().length;

      expect(await take(job, 'Dev', picked)).toBe(200);
      await job.runQueue();

      expect(await placesOf(job.jobId)).toEqual([
        expect.objectContaining({ who: 'Dev', status: 'confirmed', day: picked }),
      ]);
      const named = new Intl.DateTimeFormat('en-GB', {
        timeZone: 'UTC',
        weekday: 'long',
        day: 'numeric',
        month: 'long',
        year: 'numeric',
      })
        .format(Date.parse(picked))
        .replace(',', '');
      expect(job.toHer().slice(told)).toEqual([expect.stringContaining(`on ${named},`)]);
      expect((await picksPage(job)).booked).toMatchObject({ day: picked, doneBy: null });
      expect((await offeredTo(job, 'Dev')).handyPayPence).toBe(PAY);
      // The place that was held is another job's to take.
      await takeDay(job.handymanId(held!.who), held!.day);
    }, 300_000);

    it('leaves one booking when two handymen pick at once', async () => {
      const job = await paidFlexibly();
      const dev = (await offeredTo(job, 'Dev')).flexible!.days[0]!.day;
      const tariq = (await offeredTo(job, 'Tariq')).flexible!.days.at(-1)!.day;

      const answers = await Promise.all([take(job, 'Dev', dev), take(job, 'Tariq', tariq)]);

      expect(answers.sort()).toEqual([200, 409]);
      expect(await placesOf(job.jobId)).toEqual([expect.objectContaining({ status: 'confirmed' })]);
      expect((await claimsOf(job.jobId)).filter((claim) => claim.status === 'claimed')).toHaveLength(1);
    }, 300_000);

    // The accepted plan's part 5: within 48 hours a handyman may offer a free time to a flexible
    // customer, who has two hours to say yes, is asked only between 8am and 8pm and once a day, and
    // nothing moves without that yes.
    describe('a free time inside 48 hours', () => {
      /** Her booking is made on Monday 23 November at 17:00: these start within two days of it. */
      const SOON = ['2026-11-24', '2026-11-25'];
      /** A later day he picks, so there is an earlier one to offer her. */
      const LATER = '2026-12-02';
      const offer = async (job: Job, name: string, time: { day: string; slot: string }) => {
        const response = await job.app.request(
          `${API}${API_ROUTES.feedOfferGap.path.replace(':postId', (await job.feedPost(name)).post!.id)}`,
          {
            method: 'POST',
            headers: {
              authorization: `Bearer ${name}`,
              [BUSINESS_HEADER]: business.businessId,
              'content-type': 'application/json',
            },
            body: JSON.stringify({ day: time.day, slot: time.slot }),
          },
        );
        return [response.status, ((await response.json()) as { error?: string }).error ?? null];
      };
      const answer = async (job: Job, offerId: string, take: boolean) => {
        const response = await job.publicPost(job.quotePath('earlier'), { offerId, take });
        return [response.status, ((await response.json()) as { error?: string }).error ?? null];
      };
      const gapFor = async (job: Job, name: string) => (await offeredTo(job, name)).gap ?? null;
      const firstGap = async (job: Job, name: string) => (await gapFor(job, name))!.times[0]!;
      /** Dev has picked a later day for her, and she has been told it. */
      const pickedLater = async () => {
        const job = await paidFlexibly();
        expect(await take(job, 'Dev', LATER)).toBe(200);
        await job.runQueue();
        const [booked] = await placesOf(job.jobId);
        return { job, booked: booked! };
      };
      /** He offers the first free time and she is sent the ask. */
      const asks = async (job: Job) => {
        const time = await firstGap(job, 'Dev');
        const told = job.toHer().length;
        expect(await offer(job, 'Dev', time)).toEqual([200, null]);
        await job.runQueue();
        return { time, sent: job.toHer().slice(told), earlier: (await picksPage(job)).earlier! };
      };

      it('asks her about it and, on her yes, books the job there and frees the held day', async () => {
        const job = await paidFlexibly();
        const [held] = await placesOf(job.jobId);
        const offered = (await gapFor(job, 'Dev'))!.times;
        expect(offered.filter((time) => !SOON.includes(time.day))).toEqual([]);

        const { time, sent, earlier } = await asks(job);

        expect(sent).toEqual([expect.stringContaining('say yes here by 7pm today')]);
        expect(earlier).toMatchObject({
          handymanFirstName: 'Dev',
          day: time.day,
          slot: time.slot,
          answerBy: '2026-11-23T19:00:00.000Z',
        });
        // Until she says yes nothing has moved, and no other handyman may ask her meanwhile.
        expect(await placesOf(job.jobId)).toEqual([held]);
        expect(await gapFor(job, 'Tariq')).toBeNull();
        wait(60);

        expect(await answer(job, earlier.offerId, true)).toEqual([200, null]);
        await job.runQueue();

        expect(await placesOf(job.jobId)).toEqual([
          expect.objectContaining({ who: 'Dev', status: 'confirmed', day: time.day, slot: time.slot }),
        ]);
        expect((await picksPage(job)).earlier).toBeNull();
        expect(job.toHandyman('Dev').join('\n')).toContain('Your customer took the earlier time.');
        // The day that was held is another job's to take.
        await takeDay(job.handymanId(held!.who), held!.day);
      }, 300_000);

      it('moves a booked job earlier on her yes and gives the old day back', async () => {
        const { job } = await pickedLater();
        const { time, sent, earlier } = await asks(job);
        expect(sent).toEqual([expect.stringContaining('say yes here by 7pm today')]);

        expect(await answer(job, earlier.offerId, true)).toEqual([200, null]);
        await job.runQueue();

        expect(await placesOf(job.jobId)).toEqual([
          expect.objectContaining({ who: 'Dev', status: 'confirmed', day: time.day, slot: time.slot }),
        ]);
        expect((await picksPage(job)).booked).toMatchObject({ day: time.day });
        await takeDay(job.handymanId('Dev'), LATER);
      }, 300_000);

      it('leaves the booking as it was on a no, frees the free time and asks no more that day', async () => {
        const { job, booked } = await pickedLater();
        const { time, earlier } = await asks(job);

        expect(await answer(job, earlier.offerId, false)).toEqual([200, null]);
        await job.runQueue();

        expect(await placesOf(job.jobId)).toEqual([booked]);
        expect(job.toHandyman('Dev').join('\n')).toContain('Your customer has not taken the earlier time');
        expect(await gapFor(job, 'Dev')).toBeNull();
        expect(await offer(job, 'Dev', time)).toEqual([409, 'asked_today']);
        // Ten the next morning.
        wait(17 * 60);
        expect((await gapFor(job, 'Dev'))!.times.length).toBeGreaterThan(0);
        await takeDay(job.handymanId('Dev'), time.day);
      }, 300_000);

      it('leaves the booking as it was when she says nothing for two hours, and a late yes moves nothing', async () => {
        const { job, booked } = await pickedLater();
        const { time, earlier } = await asks(job);
        wait(121);

        expect(await answer(job, earlier.offerId, true)).toEqual([409, 'earlier_gone']);
        await job.runQueue();

        expect(await placesOf(job.jobId)).toEqual([booked]);
        expect((await picksPage(job)).earlier).toBeNull();
        expect(job.toHandyman('Dev').join('\n')).toContain('Your customer has not taken the earlier time');
        await takeDay(job.handymanId('Dev'), time.day);
      }, 300_000);

      it.each([
        ['at 7.59pm', '2026-11-23T19:59:00Z', true],
        ['at 8pm', '2026-11-23T20:00:00Z', false],
        ['at 7.59am', '2026-11-24T07:59:00Z', false],
        ['at 8am', '2026-11-24T08:00:00Z', true],
      ])(
        'asks her only between 8am and 8pm: %s',
        async (_when, at, open) => {
          const { job, booked } = await pickedLater();
          const time = await firstGap(job, 'Dev');
          vi.setSystemTime(new Date(at));
          // The morning's own free times, whatever the evening's were.
          const now = (await gapFor(job, 'Dev'))?.times[0];

          expect(Boolean(now)).toBe(open);
          expect(await offer(job, 'Dev', now ?? time)).toEqual(open ? [200, null] : [409, 'outside_hours']);
          expect(await placesOf(job.jobId)).toEqual([booked]);
        },
        300_000,
      );

      it('refuses a time that starts more than 48 hours away', async () => {
        const { job, booked } = await pickedLater();

        expect(await offer(job, 'Dev', { day: '2026-11-26', slot: 'am' })).toEqual([422, 'day_unavailable']);
        expect(await placesOf(job.jobId)).toEqual([booked]);
        expect((await picksPage(job)).earlier).toBeNull();
      }, 300_000);
    });

    it('keeps a day held when the holder takes that day off', async () => {
      const job = await paidFlexibly();
      const [held] = await placesOf(job.jobId);

      await takesOff(job, held!.who, [held!.day]);

      const [moved, ...others] = await placesOf(job.jobId);
      expect(others).toEqual([]);
      expect(moved!.status).toBe('held');
      expect([moved!.who, moved!.day]).not.toEqual([held!.who, held!.day]);
      expect(await openCards(job.jobId)).toEqual([]);
    }, 300_000);

    it('books the held day to its holder three days before, who has an hour to hand it back', async () => {
      const job = await paidFlexibly();
      const [held] = await placesOf(job.jobId);
      const due = Date.parse(`${held!.day}T09:00:00Z`) - 3 * DAY;
      vi.setSystemTime(due - 60_000);
      await job.runQueue();
      expect(await placesOf(job.jobId)).toEqual([expect.objectContaining({ status: 'held' })]);
      const told = job.toHer().length;

      vi.setSystemTime(due);
      await job.runQueue();

      expect(await placesOf(job.jobId)).toEqual([
        expect.objectContaining({ who: held!.who, status: 'confirmed', day: held!.day }),
      ]);
      expect(job.toHer().slice(told)).toHaveLength(1);
      expect((await offeredTo(job, held!.who)).action).toBe('hand_back');
      expect(await handBackOf(job.jobId)).toEqual([
        { status: 'claimed', until: new Date(due + 60 * 60_000), bars: null },
      ]);
      expect((await job.drop(held!.who)).status).toBe(200);
    }, 300_000);

    it('books nothing to a holder barred from claiming, tells Ben and leaves the job to be picked', async () => {
      const job = await herJob({ only: 'Dev', drafted: true });
      await barFor(job, 'Dev');
      const heldDay = '2026-12-02';
      await takesOff(
        job,
        'Dev',
        everyDay('2026-11-28', '2026-12-10').filter((day) => day !== heldDay),
      );
      await job.pay(await job.book(FLEXIBLE));
      await job.runQueue();
      expect(await placesOf(job.jobId)).toEqual([expect.objectContaining({ status: 'held', day: heldDay })]);

      vi.setSystemTime(new Date('2026-11-29T09:00:00Z'));
      await job.runQueue();

      expect(await placesOf(job.jobId)).toEqual([expect.objectContaining({ status: 'held', day: heldDay })]);
      expect(await claimsOf(job.jobId)).toEqual([expect.objectContaining({ status: 'open' })]);
      expect(await openCards(job.jobId)).toContain('unassigned');
    }, 300_000);

    it('puts a payment that finds no day left to hold in front of Ben', async () => {
      const job = await herJob({ only: 'Dev', drafted: true });
      const reference = await job.settle(await job.book(FLEXIBLE));
      await takesOff(job, 'Dev', everyDay('2026-11-24', DONE_BY));

      await job.deliver(reference);
      await job.runQueue();

      expect(await placesOf(job.jobId)).toEqual([]);
      expect(await claimsOf(job.jobId)).toEqual([
        expect.objectContaining({ status: 'cancelled', booking: null }),
      ]);
      expect(await openCards(job.jobId)).toContain('paid_without_date');
    }, 300_000);

    // The day she picks is hers: no flexible deadline may move it.
    it('keeps the day she picks after paying with no day left, though only a barred handyman can hold it', async () => {
      const PICKED = '2026-12-02';
      const job = await herJob({ only: 'Dev', drafted: true });
      await barFor(job, 'Dev');
      const reference = await job.settle(await job.book(FLEXIBLE));
      await takesOff(job, 'Dev', everyDay('2026-11-24', DONE_BY));
      await job.deliver(reference);
      await job.runQueue();
      expect(await openCards(job.jobId)).toContain('paid_without_date');
      wait(1);
      const back = { day: PICKED, isAvailable: true, startTime: '09:00', endTime: '17:00' };
      expect(await job.changeOwnDiary('Dev', { days: [back] })).toMatchObject({ saved: true });

      const picked = await job.publicPost(job.quotePath('pickDay'), { day: PICKED, slot: 'am' });
      expect(picked.status).toBe(200);
      await job.runQueue();

      expect((await picksPage(job)).booked).toMatchObject({ day: PICKED, slot: 'am', doneBy: null });
      expect(await openCards(job.jobId)).not.toContain('paid_without_date');
      vi.setSystemTime(new Date('2026-12-01T09:00:00Z'));
      const { week } = await scoped((scope) => founderView(scope, new Date()));
      expect(week.flexible.booked).toMatchObject({ count: 1, jobs: [{ jobId: job.jobId }] });
    }, 300_000);

    // HAO-1908 acceptance 2 (part lets-pick-top-up): a paid undated Let us pick sale, dated by the customer on
    // the paid-day route, is paid the floor through the queued recheck, on a dated claim beside the sold one.
    it('pays the lead the floor once the customer picks her paid day', async () => {
      const PICKED = '2026-12-02';
      const FLOOR = 14_900;
      await scoped(async (scope) => {
        await setAllocationSetting(scope, 'allocation.strategy', 'full_days', BY);
        await setLoneVisitSetting(scope, 'routing.lone_visit_charge', true, BY);
        await setLoneVisitSetting(scope, 'routing.lone_visit_floor_pence', FLOOR, BY);
      });
      const job = await herJob({ only: 'Dev', drafted: true });
      const reference = await job.settle(await job.book(FLEXIBLE));
      await takesOff(job, 'Dev', everyDay('2026-11-24', DONE_BY));
      await job.deliver(reference);
      await job.runQueue();
      expect(await openCards(job.jobId)).toContain('paid_without_date');
      wait(1);
      const back = { day: PICKED, isAvailable: true, startTime: '09:00', endTime: '17:00' };
      expect(await job.changeOwnDiary('Dev', { days: [back] })).toMatchObject({ saved: true });

      // A lead is already on the paid undated job, so the route books through him (`bookForLead`).
      const assignmentId = await scoped((scope) =>
        assignLead(
          scope,
          { jobId: job.jobId, contractorPartyId: job.handymanId('Dev'), by: BY },
          new Date(),
          { tellCustomer: false },
        ),
      );
      const picked = await job.publicPost(job.quotePath('pickDay'), { day: PICKED, slot: 'am' });
      expect(picked.status).toBe(200);
      await job.runQueue();

      const claims = await t.admin<{ id: string; status: string; flex_through: string | null }>(
        'select id, status, flex_through from job_claims where job_id = $1 order by created_at',
        [job.jobId],
      );
      const sold = claims.filter((claim) => claim.flex_through !== null);
      const booked = claims.filter((claim) => claim.status === 'claimed');
      expect(sold).toHaveLength(1);
      expect(booked).toHaveLength(1);
      expect(booked[0]!.id).not.toBe(sold[0]!.id);
      const row = (await scoped((scope) => liveAgreedPayOf(scope, job.jobId)))!;
      expect(row).toMatchObject({ assignmentId, floorPence: FLOOR, totalPence: FLOOR });
    }, 300_000);

    it('counts the booking and the day picked in the founder’s week', async () => {
      const job = await paidFlexibly();
      const day = (await offeredTo(job, 'Dev')).flexible!.days[0]!.day;
      expect(await take(job, 'Dev', day)).toBe(200);
      vi.setSystemTime(new Date('2026-12-01T09:00:00Z'));

      const { week } = await scoped((scope) => founderView(scope, new Date()));
      expect(week.flexible.booked).toMatchObject({ count: 1, jobs: [{ jobId: job.jobId }] });
      expect(week.flexible.picked).toMatchObject({ count: 1, jobs: [{ jobId: job.jobId }] });
    }, 300_000);
  });

  /**
   * The founder's ruling: Priority on Handy's price names no day. It is the faster price, done within
   * 48 hours, offered only while an eligible handyman has an open diary day in that time, and the day
   * the booking holds stays inside it.
   */
  // Intent: the paid two-hour window is real, so the handyman is shown the two hours she picked.
  it('shows the handyman the two hours she paid for, beside his job', async () => {
    const job = await herJob({ drafted: true, only: 'Dev' });
    await job.pay(
      await job.book({
        tier: 'pick_a_day',
        day: '2026-11-27',
        slot: 'am',
        paymentOption: 'deposit_then_balance',
        options: ['arrival_window'],
        arrivalWindow: '10:00',
      }),
    );
    await job.runQueue();
    expect((await job.feedPost('Dev')).post!.extras).toEqual([
      { option: 'arrival_window', label: 'Guaranteed 2-hour arrival window: 10am to 12pm' },
    ]);
  }, 300_000);

  describe('Priority as a faster Handy’s price', () => {
    type Job = Awaited<ReturnType<typeof herJob>>;
    /** Booked on Monday at 17:00: the two days that are within 48 hours. */
    const WITHIN = ['2026-11-24', '2026-11-25'];
    // Intent: HAO-1285, checkout asks for no early-start flag.
    const PRIORITY = {
      tier: 'priority',
      paymentOption: 'deposit_then_balance',
    };
    const picksPage = async (job: Job, query = '') =>
      QuotePicksView.parse(await (await job.app.request(`${API}${job.quotePath('picks')}${query}`)).json());
    /** The handyman takes these days off through the desk, and the worker moves what was on them. */
    async function takesOff(job: Job, name: string, days: string[]) {
      const shut = await job.desk(
        'setHandymanAvailability',
        { partyId: job.handymanId(name) },
        { days: days.map((day) => ({ day, isAvailable: false })), clashes: 'move' },
      );
      expect(shut.status).toBe(200);
      await job.runQueue();
    }
    const promisedBy = async (jobId: string) =>
      t.admin<{ status: string; through: string | null }>(
        `select status, to_char(priority_through, 'YYYY-MM-DD') as through from job_claims
          where business_id = $1 and job_id = $2 order by created_at, opened_at nulls first`,
        [business.businessId, jobId],
      );
    const refusalOf = async (answer: Response | Promise<Response>) => {
      const response = await answer;
      return [response.status, await response.json()];
    };

    it('is offered at the charge its booking takes, on the lines she keeps', async () => {
      const job = await herJob({ drafted: true });
      const page = QuotePageView.parse(
        await (await job.app.request(`${API}${job.quotePath('view')}`)).json(),
      );
      const premium = page.quote!.dateTiers.find((tier) => tier.tier === 'priority')!.premiumPence;
      const door = page.quote!.lines.find((line) => line.description === 'Ease the sticking back door')!;
      const whole = (await picksPage(job)).instant!;
      const kept = (await picksPage(job, `?declined=${door.key}`)).instant!;

      expect(whole.priority).toMatchObject({ premiumPence: premium, through: WITHIN[1] });
      expect(premium).toBeGreaterThan(0);
      expect(whole.priority!.totalPence).toBeGreaterThan(whole.totalPence);
      expect(kept.priority!.totalPence).toBeLessThan(whole.priority!.totalPence);

      await job.pay(await job.book({ ...PRIORITY, declined: [door.key] }));
      expect(
        await t.admin(
          `select amount_pence::int as amount from checkouts where business_id = $1 and job_id = $2`,
          [business.businessId, job.jobId],
        ),
      ).toEqual([{ amount: kept.priority!.depositPence }]);
      expect(await placesOf(job.jobId)).toEqual([
        expect.objectContaining({ status: 'confirmed', day: WITHIN[0] }),
      ]);
    }, 300_000);

    it('is neither offered nor sold while no handyman has an open day inside 48 hours', async () => {
      const job = await herJob({ drafted: true, only: 'Dev' });
      await takesOff(job, 'Dev', WITHIN);

      const view = await picksPage(job);
      // Handy's price itself still books a later day.
      expect(view.instant!.days.length).toBeGreaterThan(0);
      expect(view.instant!.priority).toBeNull();
      expect(await refusalOf(job.book(PRIORITY))).toEqual([409, { error: 'slot_unavailable' }]);
      expect(await claimsOf(job.jobId)).toEqual([]);
      expect(await placesOf(job.jobId)).toEqual([]);
    }, 300_000);

    // The day she picks is hers: no promise of a sooner one may move it.
    it('books a day she picks past the promise as an ordinary one, after a Priority payment found none', async () => {
      const LATER = '2026-11-27';
      const job = await herJob({ drafted: true, only: 'Dev' });
      const reference = await job.settle(await job.book(PRIORITY));
      await takesOff(job, 'Dev', WITHIN);
      await job.deliver(reference);
      await job.runQueue();
      expect(await openCards(job.jobId)).toContain('paid_without_date');

      const picked = await job.publicPost(job.quotePath('pickDay'), { day: LATER, slot: 'am' });
      expect(picked.status).toBe(200);

      expect((await picksPage(job)).booked).toMatchObject({ day: LATER, priority: false });
    }, 300_000);

    it('books the first open day inside 48 hours with no early-start flag and with no day sent', async () => {
      const job = await herJob({ drafted: true, only: 'Dev' });
      await takesOff(job, 'Dev', [WITHIN[0]!]);

      const dated = await job.book({ ...PRIORITY, day: WITHIN[1], slot: 'am' });
      expect(await refusalOf(dated)).toEqual([409, { error: 'tier_unavailable' }]);
      // Review of HAO-469: a Priority evening needs a named handyman, so Handy's price sells none.
      const night = await job.book({ ...PRIORITY, slot: 'evening' });
      expect(await refusalOf(night)).toEqual([409, { error: 'tier_unavailable' }]);
      expect(await claimsOf(job.jobId)).toEqual([]);
      expect(await placesOf(job.jobId)).toEqual([]);

      const before = job.toHer().length;
      await job.pay(await job.book(PRIORITY));
      // Intent: the captain's complaint that a customer was told "9am" without picking a time.
      expect(await placesOf(job.jobId)).toEqual([
        expect.objectContaining({ who: 'Dev', status: 'confirmed', day: WITHIN[1] }),
      ]);
      await job.runQueue();
      const told = job.toHer().slice(before);
      expect(told).toHaveLength(1);
      expect(told[0]).toMatch(/, arriving sometime during the day\. We'll message you when he sets off\.$/);
      expect(told[0]).not.toMatch(/\d(am|pm)/);
      expect(await promisedBy(job.jobId)).toEqual([{ status: 'claimed', through: WITHIN[1] }]);
      expect((await picksPage(job)).booked).toMatchObject({ day: WITHIN[1], priority: true });
    }, 300_000);

    // Intent: HAO-1285, one writer keeps the yes on the booking and on its claim, each with its event.
    const YES_AT = new Date('2026-11-24T18:30:00Z');
    const DOOR_WORDS = 'Yes, start today (the words the handyman showed at the door).';
    it('records the customer’s yes on its claim and its booking, once', async () => {
      const job = await herJob({ drafted: true, only: 'Dev' });
      await job.pay(await job.book(PRIORITY));
      const say = (how: 'door' | 'message' = 'door', at = YES_AT) =>
        scoped((scope) =>
          recordEarlyStartRequest(
            scope,
            {
              jobId: job.jobId,
              how,
              wording: how === 'door' ? DOOR_WORDS : 'Yes, start early (the message words).',
              by: BY,
            },
            at,
          ),
        );
      const first = await say();
      expect(first.claims).toBe(1);
      expect(first.bookings).toBe(1);
      // A different yes at a later time, on a row that holds one, changes neither words nor time.
      expect(await say('message', new Date('2026-11-25T09:00:00Z'))).toEqual({ bookings: 0, claims: 0 });
      expect(
        await t.admin(
          `select type from events where business_id = $1 and type like '%.early_start_requested' order by type`,
          [business.businessId],
        ),
      ).toEqual([{ type: 'booking.early_start_requested' }, { type: 'job_claim.early_start_requested' }]);
      const yes = {
        version: 3,
        wording: DOOR_WORDS,
        how: 'door',
        requestedAt: YES_AT.toISOString(),
      };
      for (const table of ['job_claims', 'bookings']) {
        expect(
          await t.admin(
            `select early_start_request as request from ${table} where business_id = $1 and job_id = $2`,
            [business.businessId, job.jobId],
          ),
        ).toEqual([{ request: yes }]);
      }
    }, 300_000);

    // Intent: HAO-611 piece 7, the who-books screen counts a paid Priority booking under Priority.
    it('shows on the who-books screen as one Priority booking, paid', async () => {
      const job = await herJob({ drafted: true, only: 'Dev' });
      await job.pay(await job.book(PRIORITY));
      expect(await waysSeen(job)).toEqual({ priority: [1, 1] });
    }, 300_000);

    it('holds another day inside the 48 hours where hers was taken before her payment landed', async () => {
      const job = await herJob({ drafted: true, only: 'Dev' });
      const reference = await job.settle(await job.book(PRIORITY));
      wait(21);
      await takeDay(job.handymanId('Dev'), WITHIN[0]!);

      expect(await job.deliver(reference)).toBe('booked');
      expect(await placesOf(job.jobId)).toEqual([
        expect.objectContaining({ who: 'Dev', status: 'confirmed', day: WITHIN[1] }),
      ]);
    }, 300_000);

    it('moves a Priority day only inside the 48 hours, else gives Ben the job as paid with no date', async () => {
      // Dev gave another job back too late, and she opens her page on the last day of his week's bar,
      // after the others have gone from customer picks: both days inside 48 hours are past it.
      const [tuesday, wednesday] = ['2026-12-01', '2026-12-02'];
      const job = await herJob({
        drafted: true,
        only: 'Dev',
        beforeSheOpens: async (probe) => {
          wait(1);
          for (const first of ELIGIBLE.filter((name) => name !== 'Dev'))
            await scoped((scope) =>
              vetHandyman(
                scope,
                { partyId: probe.handymanId(first), approved: false, insuredUntil: '2027-11-01', by: BY },
                new Date(),
              ),
            );
          await barFor(probe, 'Dev');
          vi.setSystemTime(new Date('2026-11-30T12:00:00Z'));
        },
      });
      await job.pay(await job.book(PRIORITY));
      expect(await placesOf(job.jobId)).toEqual([expect.objectContaining({ status: 'held', day: tuesday })]);

      await takesOff(job, 'Dev', [tuesday!]);
      expect(await placesOf(job.jobId)).toEqual([
        expect.objectContaining({ status: 'held', day: wednesday }),
      ]);
      expect(await promisedBy(job.jobId)).toEqual([{ status: 'open', through: wednesday }]);
      expect(await openCards(job.jobId)).not.toContain('paid_without_date');

      // Dev is free the day after: too late for what she paid for.
      await takesOff(job, 'Dev', [wednesday!]);
      expect(await placesOf(job.jobId)).toEqual([]);
      expect(await claimsOf(job.jobId)).toEqual([{ status: 'cancelled', urgent: false, booking: null }]);
      expect(await openCards(job.jobId)).toContain('paid_without_date');
    }, 300_000);

    it('says Priority on the Feed, in the alert and to Ben, through a hand-back, an offer round and a drop', async () => {
      const job = await herJob({ drafted: true });
      await job.pay(await job.book(PRIORITY));
      expect((await job.drop('Joel')).status).toBe(200);
      await job.runQueue();
      const devsPost = async () => {
        const [post] = await t.admin<{ id: string }>(
          'select id from feed_posts where business_id = $1 and job_id = $2',
          [business.businessId, job.jobId],
        );
        const answer = await job.app.request(`${API}${API_ROUTES.feed.path}?limit=20`, {
          headers: { authorization: 'Bearer Dev', [BUSINESS_HEADER]: business.businessId },
        });
        return FeedView.parse(await answer.json()).posts.find((p) => p.id === post!.id)!.picks;
      };
      const cardReason = async () =>
        (
          await t.admin<{ reason: string }>(
            `select reason from exceptions where business_id = $1 and job_id = $2 and kind = 'unassigned' and resolved_at is null`,
            [business.businessId, job.jobId],
          )
        )[0]?.reason;

      expect(await devsPost()).toMatchObject({ state: 'claimable', priority: true });
      expect(job.toHandyman('Dev').join('\n')).toContain('paid Priority job');

      wait(31);
      await job.runQueue();
      expect(await cardReason()).toBe('unclaimed_priority');

      const offered = await job.desk(
        'reassignException',
        { exceptionId: await unassignedCard(job.jobId) },
        { reoffer: true },
      );
      expect(offered.status).toBe(200);
      await job.runQueue();
      expect(await devsPost()).toMatchObject({ state: 'claimable', priority: true });

      expect((await job.claim('Dev')).status).toBe(200);
      expect((await job.drop('Dev')).status).toBe(200);
      expect((await promisedBy(job.jobId)).at(-1)).toEqual({ status: 'open', through: WITHIN[1] });
    }, 300_000);
  });

  /**
   * The captain: "implement a same day booking feature if we have the capacity". Today is sold on
   * Handy's price only as Priority, at its charge, in a part of today a handyman can still reach and
   * finish the work in, the room kept between jobs being his drive there.
   */
  describe('today, at Priority’s price', () => {
    type Job = Awaited<ReturnType<typeof herJob>>;
    /** Tuesday, the morning after she was sent her price. */
    const TODAY = '2026-11-24';
    const at = (time: string) => vi.setSystemTime(new Date(`${TODAY}T${time}:00Z`));
    const TODAY_PM = {
      tier: 'priority',
      day: TODAY,
      slot: 'pm',
      paymentOption: 'deposit_then_balance',
    };
    const picksPage = async (job: Job) =>
      QuotePicksView.parse(await (await job.app.request(`${API}${job.quotePath('picks')}`)).json());
    const refusalOf = async (answer: Response | Promise<Response>) => {
      const response = await answer;
      return [response.status, await response.json()];
    };

    it('is offered at Priority’s charge while a handyman can still get there, and paying books it', async () => {
      const job = await herJob({ drafted: true, only: 'Dev' });
      at('10:00');

      const { instant } = await picksPage(job);
      expect(instant!.today).toMatchObject({
        day: TODAY,
        totalPence: instant!.priority!.totalPence,
        depositPence: instant!.priority!.depositPence,
        premiumPence: instant!.priority!.premiumPence,
      });
      expect(instant!.today!.slots).toContain('pm');
      await job.pay(await job.book(TODAY_PM));
      expect(
        await t.admin(
          `select amount_pence::int as amount from checkouts where business_id = $1 and job_id = $2`,
          [business.businessId, job.jobId],
        ),
      ).toEqual([{ amount: instant!.today!.depositPence }]);
      expect(await placesOf(job.jobId)).toEqual([
        expect.objectContaining({ who: 'Dev', status: 'confirmed', day: TODAY, slot: 'pm' }),
      ]);
      expect((await picksPage(job)).booked).toMatchObject({ day: TODAY, slot: 'pm', priority: false });
    }, 300_000);

    it('is not sold at Handy’s price on a quote with no Priority', async () => {
      const job = await herJob({ only: 'Dev' });
      at('10:00');
      expect((await picksPage(job)).instant!.today ?? null).toBeNull();
      const plain = { day: TODAY, slot: 'pm', paymentOption: 'deposit_then_balance' };
      expect(await refusalOf(job.book(plain))).toEqual([409, { error: 'tier_unavailable' }]);
      expect(await claimsOf(job.jobId)).toEqual([]);
    }, 300_000);

    it('is sold as no other date tier, and no part of it nobody can still reach', async () => {
      const job = await herJob({ drafted: true, only: 'Dev' });
      at('10:00');
      const plain = { day: TODAY, slot: 'pm', paymentOption: 'deposit_then_balance' };
      expect(await refusalOf(job.book({ ...plain, tier: 'pick_a_day' }))).toEqual([
        409,
        { error: 'tier_unavailable' },
      ]);

      // 12:30: the morning has shut.
      at('12:30');
      expect((await picksPage(job)).instant!.today!.slots).toEqual(['pm']);
      expect(await refusalOf(job.book({ ...TODAY_PM, slot: 'am' }))).toEqual([
        409,
        { error: 'slot_unavailable' },
      ]);

      // 15:00: so has the afternoon.
      at('15:00');
      expect((await picksPage(job)).instant!.today).toBeNull();
      expect(await refusalOf(job.book(TODAY_PM))).toEqual([409, { error: 'slot_unavailable' }]);
      expect(await claimsOf(job.jobId)).toEqual([]);
      expect(await placesOf(job.jobId)).toEqual([]);
    }, 300_000);

    it('holds today with a handyman who can still get there, not a nearer one whose day ends too soon', async () => {
      const job = await herJob({ drafted: true });
      // Joel, the nearest, works 09:00 to 17:00 today, so his afternoon is 13:00 to 17:00. At 13:00
      // he could be there at 13:45, leaving him 195 minutes of it; the others' afternoon is 14:00
      // to 18:00, all of it still ahead of them.
      expect(
        await changeDay(job, 'Joel', { day: TODAY, isAvailable: true, startTime: '09:00', endTime: '17:00' }),
      ).toMatchObject({ saved: true });
      at('13:00');

      await job.pay(await job.book(TODAY_PM));
      const [claim] = await t.admin<{ minutes: number }>(
        'select minutes from job_claims where business_id = $1 and job_id = $2',
        [business.businessId, job.jobId],
      );
      expect(claim!.minutes).toBeGreaterThan(195);
      const [place] = await placesOf(job.jobId);
      expect(place).toMatchObject({ status: 'confirmed', day: TODAY, slot: 'pm' });
      expect(place!.who).not.toBe('Joel');
    }, 300_000);
  });

  /**
   * Whoever books her paid day books what she chose at checkout, as a booking with a named handyman
   * does: a line she crossed off is no work for him (PRD requirement 20), and Priority's express
   * request to start inside the cancellation period stays on the booking with when she made it (CCR
   * reg 36). The day held for her keeps them when booked as it stands; another handyman's new place is given them.
   */
  describe('with what she chose at checkout', () => {
    type Job = Awaited<ReturnType<typeof herJob>>;
    /** Priority, the back door crossed off, the express request ticked. Answers when she asked. */
    async function bookPriorityWithoutDoor(job: Job) {
      const page = QuotePageView.parse(
        await (await job.app.request(`${API}${job.quotePath('view')}`)).json(),
      );
      const door = page.quote!.lines.find((line) => line.description === 'Ease the sticking back door')!;
      const askedAt = new Date().toISOString();
      const started = await job.book({
        tier: 'priority',
        paymentOption: 'deposit_then_balance',
        declined: [door.key],
        startWithinCancellationPeriod: true,
      });
      expect(started.status).toBe(200);
      return { started, askedAt };
    }
    /** The job's one place in a diary, held or booked. */
    const placeOf = async (jobId: string) => {
      const places = await t.admin<{ id: string }>(
        `select id from bookings where business_id = $1 and job_id = $2 and status in ('held', 'confirmed') and not offer_hold`,
        [business.businessId, jobId],
      );
      expect(places).toHaveLength(1);
      return places[0]!.id;
    };
    /** Ben places the job with an eligible handyman other than the one holding its day. */
    async function placeWithAnother(job: Job, exceptionId: string) {
      const [held] = await placesOf(job.jobId);
      const chosen = ELIGIBLE.find((name) => name !== held!.who)!;
      const placed = await job.desk(
        'reassignException',
        { exceptionId },
        { contractorPartyId: job.handymanId(chosen) },
      );
      expect(placed.status).toBe(200);
    }

    it.each([
      {
        way: 'her payment books it to Dev on the day he holds',
        only: 'Dev',
        books: async (job: Job, started: Response) => {
          const held = await placeOf(job.jobId);
          await job.pay(started);
          // The day held for her is booked as it stands, not given up and held afresh.
          expect(await placeOf(job.jobId)).toBe(held);
        },
      },
      {
        way: 'Dev claims it after its holder hands it back and Ben offers it round',
        books: async (job: Job, started: Response) => {
          await job.pay(started);
          expect((await job.drop('Joel')).status).toBe(200);
          wait(31);
          await job.runQueue();
          const offered = await job.desk(
            'reassignException',
            { exceptionId: await unassignedCard(job.jobId) },
            { reoffer: true },
          );
          expect(offered.status).toBe(200);
          await job.runQueue();
          expect((await job.claim('Dev')).status).toBe(200);
        },
      },
      {
        way: 'Ben places it with another handyman once nobody has claimed what was handed back',
        books: async (job: Job, started: Response) => {
          await job.pay(started);
          expect((await job.drop('Joel')).status).toBe(200);
          wait(31);
          await job.runQueue();
          await placeWithAnother(job, await unassignedCard(job.jobId));
        },
      },
      {
        way: 'her payment lands after Ben placed it with another handyman',
        books: async (job: Job, started: Response) => {
          const reference = await job.settle(started);
          await scoped((scope) =>
            raiseUnassigned(scope, { jobId: job.jobId, reason: 'no_offers', by: BY, at: new Date() }),
          );
          await placeWithAnother(job, await unassignedCard(job.jobId));
          expect(await job.deliver(reference)).toBe('booked');
        },
      },
    ])(
      'books only the work she kept, with her request to start early, when $way',
      async ({ only, books }) => {
        const job = await herJob({ drafted: true, ...(only ? { only } : {}) });
        const { started, askedAt } = await bookPriorityWithoutDoor(job);

        await books(job, started);

        expect(await placesOf(job.jobId)).toEqual([expect.objectContaining({ status: 'confirmed' })]);
        expect(
          await t.admin('select title from tasks where business_id = $1 and job_id = $2 order by title', [
            business.businessId,
            job.jobId,
          ]),
        ).toEqual([{ title: 'Fix the dripping kitchen tap' }, { title: 'Put up three shelves' }]);
        expect(
          await t.admin(
            `select early_start_request as request from bookings
            where business_id = $1 and job_id = $2 and status = 'confirmed'`,
            [business.businessId, job.jobId],
          ),
        ).toEqual([
          {
            request: {
              version: EARLY_START_REQUEST.version,
              wording: EARLY_START_REQUEST.wording,
              requestedAt: askedAt,
              how: 'older_page',
            },
          },
        ]);
      },
      300_000,
    );
  });
});
