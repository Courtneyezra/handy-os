/**
 * One month, played on a throwaway database through what a customer and a handyman actually use:
 * the quote page, the payment webhook, the Feed, the diary routes and the worker's queue. Providers
 * are fakes and prices come from the price card, so no model is called and nothing leaves the process.
 *
 * The app has no way for a customer to cancel a booked job, so no cancellation is played.
 */
import { randomUUID } from 'node:crypto';
import { createApp, PAYMENT_SIGNATURE_HEADER } from '@handy-os/api';
import { createFakeProviders } from '@handy-os/comms/testing';
import {
  API_ROUTES,
  BUSINESS_HEADER,
  FLEX_TIERS,
  QUOTE_PAGE_ROUTES,
  QuoteCheckoutStarted,
  QuotePageView,
  QuotePicksView,
  systemActor,
  type ApiRouteKey,
} from '@handy-os/contracts';
import { appendEvent, schema, withBusiness, writeSetting, type BusinessScope } from '@handy-os/db';
import type { SeededBusiness, TestDatabase } from '@handy-os/db/testing';
import { addIdentifier, assignRole, createStubAuthProvider, linkLogin } from '@handy-os/identity';
import { createFakeDocumentStore, createFakePaymentProvider } from '@handy-os/money';
import {
  estimateTravelTime,
  memoryObjectStore,
  nobodyEligible,
  quoteAgentTools,
  readQuoteAgentJob,
  setContractorProfile,
  vetHandyman,
} from '@handy-os/orchestration';
import {
  createQuoteLink,
  dateRoutePayPence,
  draftAgentQuote,
  guideRangeOf,
  judgeInstantPrice,
  loadQuoteVersion,
  type FlexDays,
} from '@handy-os/quoting';
import { jobNeeds, setStandingDay, ukDay, ukInstant, type LatLng } from '@handy-os/scheduling';
import { createWorker, queueHandlers } from '@handy-os/worker';
import { BENCH_DISTRICTS } from '../bench/postcodes';
import type { ScenarioClock } from './clock';
import { addDays, draws, weekdayOf, type Month, type PlayedJob } from './scenario';
import type { Outcome, Visit } from './score';
import type { Variant } from './variants';

const BENCH = systemActor('allocation-bench');
const API = 'https://api.example.invalid';
const WEB = 'https://app.example.invalid';
const SECRET = 'whsec_allocation_bench_only';
const HOUR = 3_600_000;
/** Days played past the month, with no new enquiries, so late bookings and their clocks run out. */
const TAIL_DAYS = 28;

const skillOf = (category: string) => category.replace(/_minor$/, '');

/** The same estimate the app falls back to with no road table: a straight line at its speed. */
export async function benchDrive(places: readonly LatLng[]) {
  const unique = [...new Map(places.map((p) => [`${p.latitude},${p.longitude}`, p])).values()];
  const legs = await estimateTravelTime().legs(unique);
  const at = new Map(unique.map((p, i) => [`${p.latitude},${p.longitude}`, i]));
  return (from: LatLng, to: LatLng) =>
    legs[at.get(`${from.latitude},${from.longitude}`)!]![at.get(`${to.latitude},${to.longitude}`)!]!.minutes;
}

interface Booked {
  job: PlayedJob;
  jobId: string;
  token: string;
}

export async function playMonth(input: {
  t: TestDatabase;
  business: SeededBusiness;
  month: Month;
  variant: Variant;
  clock: ScenarioClock;
}): Promise<Outcome> {
  const { t, business, month, variant, clock } = input;
  const { scenario, seed } = month;
  const scoped = <T>(work: (scope: BusinessScope) => Promise<T>) => withBusiness(t.db, business, work);
  const providers = createFakeProviders();
  const payments = createFakePaymentProvider({ now: () => new Date() });
  const documents = createFakeDocumentStore();

  const outcome: Outcome = {
    enquiries: 0,
    booked: 0,
    nobodyCouldTake: [],
    heldForBen: [],
    noDayInWindow: 0,
    paidWithoutHandyman: 0,
    daysToFirstDate: [],
    movedAfterSickness: 0,
    movedByCustomer: 0,
    handedBackLate: 0,
    problems: [],
    visits: [],
    homes: {},
  };
  const booked = new Map<string, Booked>();
  const handymen = new Map<string, string>();
  const nameOf = new Map<string, string>();

  // ------------------------------------------------------------ the clock and the scheduled events

  interface Event {
    at: number;
    order: number;
    run: () => Promise<void>;
  }
  const events: Event[] = [];
  let order = 0;
  const schedule = (at: Date, run: () => Promise<void>) => {
    events.push({ at: at.getTime(), order: order++, run });
  };
  const started = ukInstant(scenario.start, '06:00');
  clock.set(started);
  let now = started.getTime();
  const moveTo = (at: number) => {
    now = Math.max(now, at);
    clock.set(new Date(now));
  };

  const worker = createWorker({
    db: t.db,
    handlers: queueHandlers({
      db: t.db,
      providers,
      payments,
      comms: { providers, now: () => new Date() },
      webBaseUrl: WEB,
    }),
    clock: () => new Date(),
    onDead: (job) => outcome.problems.push(`queued ${job.type} failed for good: ${job.error}`),
    onError: (error) => outcome.problems.push(`queue: ${String(error)}`),
  });

  /** Runs the worker at each moment queued work falls due, up to `until`, then stands there. */
  async function runClocks(until: number): Promise<void> {
    for (;;) {
      const [next] = await t.admin<{ at: string | Date | null }>(
        `select min(greatest(run_at, coalesce(locked_until, run_at))) as at from queue.jobs where status = 'pending'`,
      );
      const due = next?.at ? new Date(next.at).getTime() : Infinity;
      if (due > until) break;
      moveTo(due);
      await worker.runDue();
    }
    moveTo(until);
  }

  // ------------------------------------------------------------ the world

  const scheduleVouch = async () => {
    // A standing week lapses unless vouched for, as the weekly nudge asks of a real handyman.
    for (const handyman of scenario.handymen)
      await scoped(async (scope) => {
        for (const dayOfWeek of handyman.weekdays)
          await setStandingDay(
            scope,
            {
              partyId: handymen.get(handyman.name)!,
              dayOfWeek,
              startTime: '09:00',
              endTime: '18:00',
              isActive: true,
              by: BENCH,
            },
            new Date(),
          );
      });
  };

  // The seed's own handyman is not part of the invented team.
  await scoped(async (scope) => {
    await writeSetting(scope, { key: 'app.public_origin', value: WEB, by: BENCH });
    await vetHandyman(
      scope,
      { partyId: business.parties.contractor, approved: false, insuredUntil: null, by: BENCH },
      new Date(),
    );
    for (const [key, value] of Object.entries(variant.settings))
      await writeSetting(scope, { key: key as 'app.public_origin', value: value as string, by: BENCH });
  });

  for (const [index, handyman] of scenario.handymen.entries()) {
    const partyId = randomUUID();
    handymen.set(handyman.name, partyId);
    nameOf.set(partyId, handyman.name);
    const home = BENCH_DISTRICTS[handyman.district]!;
    outcome.homes[handyman.name] = home;
    await scoped(async (scope) => {
      await scope.tx.insert(schema.parties).values({
        id: partyId,
        businessId: scope.businessId,
        kind: 'person',
        displayName: handyman.name,
        createdFrom: 'staff',
      });
      await appendEvent(scope, {
        type: 'party.created',
        actor: BENCH,
        subjectId: partyId,
        payload: { kind: 'person', createdFrom: 'staff' },
        idempotencyKey: `bench:party:${partyId}`,
        partyId,
      });
      await assignRole(scope, { partyId, role: 'contractor', by: BENCH });
      await setContractorProfile(
        scope,
        {
          partyId,
          skills: [...new Set(handyman.does.map(skillOf))],
          base: home,
          radiusMiles: handyman.radiusMiles,
          rating: handyman.rating,
          by: BENCH,
        },
        new Date(),
      );
      await vetHandyman(
        scope,
        { partyId, approved: true, insuredUntil: addDays(scenario.start, 365), by: BENCH },
        new Date(),
      );
      await linkLogin(scope, { partyId, provider: 'clerk', subject: `bench_${index}`, by: BENCH });
    });
  }
  await scheduleVouch();

  const expiresAt = new Date(started.getTime() + 400 * 24 * HOUR);
  const app = createApp({
    auth: {
      db: t.db,
      provider: createStubAuthProvider(
        Object.fromEntries(
          scenario.handymen.map((handyman, index) => [
            handyman.name,
            { provider: 'clerk' as const, subject: `bench_${index}`, expiresAt },
          ]),
        ),
      ),
      clerkWebhookSigningSecret: null,
      now: () => new Date(),
    },
    photos: memoryObjectStore(),
    notices: { providers, now: () => new Date() },
    quotePage: {
      payments,
      documents,
      paymentWebhookSecretFor: () => SECRET,
      publicBaseUrl: `${API}/`,
      webBaseUrl: WEB,
    },
  } as Parameters<typeof createApp>[0]);

  /** A handyman's request, as their app makes it. */
  const asHandyman = (name: string, key: ApiRouteKey, params: Record<string, string>, body?: unknown) => {
    let path: string = API_ROUTES[key].path;
    for (const [param, value] of Object.entries(params)) path = path.replace(`:${param}`, value);
    return app.request(`${API}${path}`, {
      method: (API_ROUTES[key] as { method?: string }).method ?? 'GET',
      headers: {
        authorization: `Bearer ${name}`,
        [BUSINESS_HEADER]: business.businessId,
        'content-type': 'application/json',
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  };
  const page = (token: string, route: keyof typeof QUOTE_PAGE_ROUTES, body?: unknown) =>
    app.request(`${API}${QUOTE_PAGE_ROUTES[route].replace(':token', token)}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const refused = async (what: string, response: Response) => {
    outcome.problems.push(`${what}: ${response.status} ${(await response.text()).slice(0, 200)}`);
  };

  const bookingOf = async (jobId: string) =>
    (
      await t.admin<{ contractor_party_id: string; first_day: string; slot: Visit['slot'] }>(
        `select contractor_party_id, to_char(first_day, 'YYYY-MM-DD') as first_day, slot from bookings
         where job_id = $1 and status = 'confirmed' and change_of_booking_id is null`,
        [jobId],
      )
    )[0] ?? null;

  const leadOf = async (jobId: string) => {
    const [lead] = await t.admin<{ contractor_party_id: string }>(
      `select contractor_party_id from assignments where job_id = $1 and role = 'lead' and released_at is null`,
      [jobId],
    );
    return lead && nameOf.get(lead.contractor_party_id);
  };

  // ------------------------------------------------------------ the customer

  async function enquire(job: PlayedJob): Promise<void> {
    outcome.enquiries += 1;
    const jobId = randomUUID();
    await scoped(async (scope) => {
      const { tx, businessId } = scope;
      const record = (type: 'property.created' | 'objective.created', subjectId: string) =>
        appendEvent(scope, {
          type,
          actor: BENCH,
          subjectId,
          payload: {},
          idempotencyKey: `bench:${type}:${subjectId}`,
        });
      const customer = randomUUID();
      await tx.insert(schema.parties).values({
        id: customer,
        businessId,
        kind: 'person',
        displayName: `Invented Customer ${job.index + 1}`,
        createdFrom: 'seed',
      });
      await appendEvent(scope, {
        type: 'party.created',
        actor: BENCH,
        subjectId: customer,
        payload: { kind: 'person', createdFrom: 'seed' },
        idempotencyKey: `bench:party:${customer}`,
        partyId: customer,
      });
      // Ofcom's drama range.
      await addIdentifier(scope, {
        partyId: customer,
        address: { kind: 'phone_e164', value: `+447700900${String(job.index % 1000).padStart(3, '0')}` },
        source: 'test',
        by: BENCH,
      });
      const propertyId = randomUUID();
      await tx.insert(schema.properties).values({
        id: propertyId,
        businessId,
        address: { line1: `${job.index + 1} Invented Street`, town: 'Nottingham' },
        postcode: job.postcode,
        dedupeKey: `bench-${propertyId}`,
        latitude: job.latitude,
        longitude: job.longitude,
        locationSource: 'postcode',
      });
      await record('property.created', propertyId);
      const objectiveId = randomUUID();
      await tx.insert(schema.objectives).values({
        id: objectiveId,
        businessId,
        title: `Invented job ${job.index + 1}`,
        requestedByPartyId: customer,
        propertyId,
      });
      await record('objective.created', objectiveId);
      await tx.insert(schema.jobs).values({
        id: jobId,
        businessId,
        objectiveId,
        propertyId,
        customerPartyId: customer,
        stage: 'quoted',
      });
      await appendEvent(scope, {
        type: 'job.created',
        actor: BENCH,
        subjectId: jobId,
        payload: { objectiveId, stage: 'quoted' },
        idempotencyKey: `bench:job.created:${jobId}`,
        jobId,
      });
    });

    const label = `${job.lines.map((l) => l.category).join('+')} ${job.district}`;
    const first = await draftQuote(job, jobId);
    const drafted = job.redrafted ? await draftQuote(job, jobId, first.versionId) : first;
    // A price under the contribution floor waits on Ben's card, and the customer is sent nothing.
    const [held] = await t.admin(
      `select 1 from exceptions where job_id = $1 and reason = 'quote_economics' and resolved_at is null`,
      [jobId],
    );
    if (held) return void outcome.heldForBen.push(label);
    await scoped((scope) =>
      judgeInstantPrice(scope, {
        quoteId: drafted.quoteId,
        jobId,
        scopeVersion: 1,
        modelConfident: true,
        note: null,
        lineConfidences: job.lines.map(() => 0.95),
        openQuestionImpacts: [],
        by: BENCH,
        attemptKey: `bench:${jobId}`,
        now: new Date(),
      }),
    );
    const { token } = await scoped((scope) =>
      createQuoteLink(scope, { quoteId: drafted.quoteId, by: BENCH }),
    );
    if (await scoped((scope) => nobodyEligible(scope, jobId, new Date())))
      return void outcome.nobodyCouldTake.push(label);
    // The link goes, and the customer reads it some hours later.
    const later = draws(scenario.name, seed, 'reads', job.index)();
    schedule(new Date(Date.now() + (1 + later * 24) * HOUR), () => book(job, jobId, token));
  }

  /**
   * A draft stored as the quote agent's lane stores one (`draftWithQuoteAgent` in apps/worker): priced
   * for the handyman `readQuoteAgentJob` matches, with each tier's days from his diary through the
   * agent's `suggest_slots`, and no model. A first draft matches nobody, as the lane's does: until it
   * has a quote a job names no trade. A redraft matches on the draft's lines. A first draft that will
   * be redrafted waits for her answers, so it is neither approved nor sent.
   */
  async function draftQuote(job: PlayedJob, jobId: string, redraftOf?: string) {
    const at = new Date();
    const read = await readQuoteAgentJob(t.db, business, { jobId, sourceVersionId: redraftOf }, at);
    const tools = quoteAgentTools(
      t.db,
      business,
      { jobId, ...read, sourceVersionId: redraftOf },
      { now: at },
    );
    const minutes = job.lines.reduce((sum, line) => sum + line.minutes, 0);
    const flexDays: FlexDays = {};
    for (const tier of FLEX_TIERS.filter((t) => t !== 'priority'))
      flexDays[tier] = (await tools.suggest_slots(read.handyman ?? '', read.postcode, tier, minutes)).days;
    return draftAgentQuote(
      t.db,
      business,
      {
        jobId,
        pricedForPartyId: read.handyman,
        lines: job.lines.map((line, i) => ({
          lineKey: `line_${i + 1}`,
          description: `Invented ${line.category.replaceAll('_', ' ')} work`,
          category: line.category,
          minutes: line.minutes,
          materials: [],
          confidence: 0.95,
          assumptions: [],
        })),
        openQuestions: [],
        explanation: 'An invented quote for the allocation bench.',
        pricingContext: { travelDistanceMiles: read.travelDistanceMiles },
        flexDays,
        attemptKey: redraftOf ? `bench:${jobId}:redraft` : `bench:${jobId}`,
        ...(redraftOf ? { sourceVersionId: redraftOf } : job.redrafted ? { awaitingAnswers: true } : {}),
      },
      at,
    );
  }

  async function book(job: PlayedJob, jobId: string, token: string): Promise<void> {
    const opened = await page(token, 'view');
    const priced = await page(token, 'picks');
    if (!opened.ok || !priced.ok) return refused('quote page', opened.ok ? priced : opened);
    const view = QuotePageView.parse(await opened.json());
    const picks = QuotePicksView.parse(await priced.json());
    const today = ukDay(new Date());
    const through = addDays(today, job.windowDays);
    const tier = view.quote?.dateTiers.find((option) => option.tier === 'pick_a_day');
    const offered = (tier ? tier.days : (picks.instant?.days ?? [])) as Array<{
      day: string;
      slots: string[];
      band?: { pence: number };
    }>;
    const [first] = (picks.instant?.days ?? []).map((d) => d.day).sort();
    if (first) outcome.daysToFirstDate.push((Date.parse(first) - Date.parse(today)) / (24 * HOUR));
    const days = offered
      .filter((d) => d.day > today && d.day <= through)
      .sort((a, b) =>
        job.takesSoonest
          ? a.day.localeCompare(b.day)
          : (a.band?.pence ?? 0) - (b.band?.pence ?? 0) || a.day.localeCompare(b.day),
      );
    const flexible = job.books === 'let_us_pick' && picks.instant?.flexible;
    const chosen = days[0];
    if (!flexible && !chosen) return void (outcome.noDayInWindow += 1);
    const started = await page(token, 'bookInstant', {
      paymentOption: 'deposit_then_balance',
      ...(flexible
        ? { tier: 'relax' }
        : { ...(tier ? { tier: 'pick_a_day' } : {}), day: chosen!.day, slot: chosen!.slots[0] }),
    });
    if (!started.ok) return refused('booking', started);
    const reference = QuoteCheckoutStarted.parse(await started.json())
      .payUrl.split('/')
      .at(-1)!;
    payments.settlePayment(reference, new Date());
    const webhook = payments.webhookFor(reference, SECRET, new Date());
    const paid = await app.request(`${API}/webhooks/payments/${business.businessId}`, {
      method: 'POST',
      body: webhook.rawBody,
      headers: { 'content-type': 'application/json', [PAYMENT_SIGNATURE_HEADER]: webhook.signature },
    });
    if (!paid.ok) return refused('payment', paid);
    booked.set(jobId, { job, jobId, token });
    await runClocks(now);
    await afterBooking(jobId);
    watchFeed(jobId);
  }

  // ------------------------------------------------------------ what goes wrong, and the Feed

  /** The things this job's customer or handyman will do about the day now booked for it. */
  async function afterBooking(jobId: string): Promise<void> {
    const { job, token } = booked.get(jobId)!;
    const booking = await bookingOf(jobId);
    if (!booking) return;
    const dayStarts = ukInstant(booking.first_day, '09:00').getTime();
    const still = async () => {
      const current = await bookingOf(jobId);
      return current?.first_day === booking.first_day ? current : null;
    };
    const next = draws(scenario.name, seed, 'after', job.index);
    if (job.handsBackLate) {
      // Inside 48 hours of the start, and past the hour a booking may be handed back free.
      const at = Math.max(dayStarts - (12 + next() * 30) * HOUR, now + 2 * HOUR);
      if (at < dayStarts)
        schedule(new Date(at), async () => {
          const current = await still();
          if (!current) return;
          const name = nameOf.get(current.contractor_party_id)!;
          const [post] = await t.admin<{ id: string }>('select id from feed_posts where job_id = $1', [
            jobId,
          ]);
          if (!post) return;
          const dropped = await asHandyman(name, 'feedDrop', { postId: post.id }, {});
          if (!dropped.ok) return refused('hand-back', dropped);
          job.handsBackLate = false;
          outcome.handedBackLate += 1;
          await runClocks(now);
          watchFeed(jobId);
        });
    }
    if (job.moves && dayStarts - now > 4 * 24 * HOUR) {
      schedule(new Date(dayStarts - 3 * 24 * HOUR), async () => {
        if (!(await still())) return;
        job.moves = false;
        if (await moveDay(token)) {
          outcome.movedByCustomer += 1;
          await afterBooking(jobId);
        }
      });
    }
    if (job.runsLate)
      schedule(
        new Date(ukInstant(booking.first_day, booking.slot === 'pm' ? '14:00' : '09:00')),
        async () => {
          const lead = (await still()) && (await leadOf(jobId));
          if (!lead) return;
          const told = await asHandyman(lead, 'jobRunningLate', { jobId }, { minutes: 30 });
          if (!told.ok) return refused('running late', told);
          job.runsLate = false;
          await runClocks(now);
        },
      );
  }

  /** The customer moves to the first other day their page offers. False when it offers none. */
  async function moveDay(token: string): Promise<boolean> {
    const opened = await page(token, 'view');
    if (!opened.ok) return refused('quote page', opened).then(() => false);
    const view = QuotePageView.parse(await opened.json());
    const [choice] = 'dates' in view ? (view.dates ?? []) : [];
    if (!choice) return false;
    const held = await page(token, 'holdDateChange', { day: choice.day, slot: choice.slots[0] });
    if (!held.ok) return refused('date change', held).then(() => false);
    const hold = (await held.json()) as { changeId: string; feePence: number };
    const confirmed = await page(token, 'confirmDateChange', {
      changeId: hold.changeId,
      acceptedFeePence: hold.feePence,
    });
    if (!confirmed.ok) return refused('date change', confirmed).then(() => false);
    await runClocks(now);
    return true;
  }

  /** While a paid job waits to be claimed, each handyman may tap it some hours later. */
  function watchFeed(jobId: string): void {
    const { job } = booked.get(jobId)!;
    scenario.handymen.forEach((handyman) => {
      const next = draws(scenario.name, seed, 'tap', job.index, handyman.name);
      if (next() >= scenario.events.feedTap) return;
      schedule(new Date(now + (1 + next() * 30) * HOUR), () => tap(handyman.name, jobId));
    });
  }

  async function tap(name: string, jobId: string): Promise<void> {
    const [claim] = await t.admin<{ flex_through: unknown }>(
      `select flex_through from job_claims where job_id = $1 and status = 'open'`,
      [jobId],
    );
    const [post] = await t.admin<{ id: string }>(
      `select id from feed_posts where job_id = $1 and status = 'live'`,
      [jobId],
    );
    if (!claim || !post) return;
    let day: string | undefined;
    if (claim.flex_through) {
      const mine = await asHandyman(name, 'feedMine', {});
      const feed = await asHandyman(name, 'feed', {});
      if (!feed.ok) return refused('feed', mine.ok ? feed : mine);
      const { posts } = (await feed.json()) as {
        posts: Array<{ id: string; picks?: { flexible?: { days?: Array<{ day: string }> } | null } | null }>;
      };
      day = posts.find((p) => p.id === post.id)?.picks?.flexible?.days?.[0]?.day;
      if (!day) return;
    }
    const claimed = await asHandyman(name, 'feedClaim', { postId: post.id }, day ? { day } : {});
    if (!claimed.ok) {
      // Another got there first, or his diary cannot take it: the app's ordinary answers.
      const answer = await claimed.clone().text();
      if (claimed.status === 409 || answer.includes('day_unavailable')) return;
      return refused('claim', claimed);
    }
    await runClocks(now);
    await afterBooking(jobId);
  }

  /** Taken ill: the day is shut the evening before, and each customer on it picks another. */
  async function fallIll(name: string, on: string): Promise<void> {
    const partyId = handymen.get(name)!;
    const theirs = await t.admin<{ job_id: string }>(
      `select job_id from bookings where contractor_party_id = $1 and status = 'confirmed' and $2::date between first_day and last_day`,
      [partyId, on],
    );
    const shut = await asHandyman(
      name,
      'setHandymanAvailability',
      { partyId },
      {
        days: [{ day: on, isAvailable: false }],
        clashes: 'move',
      },
    );
    if (!shut.ok) return refused('shutting a day', shut);
    await runClocks(now);
    for (const { job_id: jobId } of theirs) {
      const entry = booked.get(jobId);
      if (!entry) continue;
      schedule(new Date(now + HOUR), async () => {
        if (await moveDay(entry.token)) {
          outcome.movedAfterSickness += 1;
          await afterBooking(jobId);
        }
      });
    }
  }

  // ------------------------------------------------------------ the month

  for (const job of month.jobs) {
    // Spread over the working day, in the order drawn.
    const minute = Math.floor(draws(scenario.name, seed, 'arrives', job.index)() * 8 * 60);
    const at = ukInstant(job.arrives, '09:00').getTime() + minute * 60_000;
    schedule(new Date(at), () => enquire(job));
  }
  const days = scenario.weeks * 7 + TAIL_DAYS;
  for (let d = 0; d < days; d += 1) {
    const on = addDays(scenario.start, d);
    if (weekdayOf(on) === 1) schedule(ukInstant(on, '06:30'), scheduleVouch);
  }
  for (const [name, ill] of month.sick)
    for (const on of ill) schedule(ukInstant(addDays(on, -1), '18:00'), () => fallIll(name, on));

  const end = ukInstant(addDays(scenario.start, days), '06:00').getTime();
  for (;;) {
    events.sort((a, b) => a.at - b.at || a.order - b.order);
    const event = events.shift();
    if (!event || event.at > end) break;
    await runClocks(event.at);
    await event.run();
  }
  await runClocks(end);

  // ------------------------------------------------------------ what ended in the diary

  for (const { job, jobId } of booked.values()) {
    const [claim] = await t.admin<{ status: string }>(
      `select status from job_claims where job_id = $1 and status in ('open', 'claimed') limit 1`,
      [jobId],
    );
    const [booking] = await t.admin<{ contractor_party_id: string; days: unknown; slot: Visit['slot'] }>(
      `select contractor_party_id, days, slot from bookings where job_id = $1 and status = 'confirmed' and change_of_booking_id is null`,
      [jobId],
    );
    const [lead] = await t.admin(
      `select 1 from assignments where job_id = $1 and role = 'lead' and released_at is null`,
      [jobId],
    );
    outcome.booked += 1;
    if (!booking || !lead || claim?.status === 'open') {
      outcome.paidWithoutHandyman += 1;
      continue;
    }
    const { guide, needs, version } = await scoped(async (scope) => {
      const guide = await guideRangeOf(scope, jobId);
      return {
        guide,
        needs: await jobNeeds(scope, jobId),
        version: guide && (await loadQuoteVersion(scope, guide.versionId)),
      };
    });
    // His pay already holds the route band the booking charged, net of its VAT (`payOf`).
    const premiumPence = version ? dateRoutePayPence(version.pricing) : 0;
    const dates = (booking.days as Array<string | Date>).map((d) =>
      typeof d === 'string' ? d.slice(0, 10) : d.toISOString().slice(0, 10),
    );
    for (const on of dates)
      outcome.visits.push({
        handyman: nameOf.get(booking.contractor_party_id)!,
        day: on,
        slot: booking.slot,
        place: { latitude: job.latitude, longitude: job.longitude },
        minutes: needs.minutes / dates.length,
        overrun: job.overrun,
        payPence: Math.round(guide!.handyPayPence / dates.length),
        premiumPence: Math.round(premiumPence / dates.length),
        jobIndex: job.index,
      });
  }
  return outcome;
}
