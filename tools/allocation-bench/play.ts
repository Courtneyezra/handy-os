/**
 * One month, played on a throwaway database through what a customer and a handyman actually use:
 * the quote page, the payment webhook, the Feed, the diary routes and the worker's queue. Providers
 * are fakes and prices come from the price card, so no model is called and nothing leaves the process.
 *
 * The app has no way for a customer to cancel a booked job, so no cancellation is played.
 */
import { createHash, randomUUID } from 'node:crypto';
import { createApp, PAYMENT_SIGNATURE_HEADER } from '@handy-os/api';
import { receiveMessage } from '@handy-os/comms';
import { createFakeProviders } from '@handy-os/comms/testing';
import { customerSaidYes } from '@handy-os/orchestration/testing';
import {
  API_ROUTES,
  BUSINESS_HEADER,
  FLEX_TIERS,
  QUOTE_PAGE_ROUTES,
  QuoteCheckoutStarted,
  QuotePageView,
  QuotePicksView,
  RUNNING_LATE_MINUTES,
  systemActor,
  type ApiRouteKey,
  type SuggestedDayView,
} from '@handy-os/contracts';
import { appendEvent, schema, withBusiness, writeSetting, type BusinessScope } from '@handy-os/db';
import type { SeededBusiness, TestDatabase } from '@handy-os/db/testing';
import { addIdentifier, assignRole, createStubAuthProvider, linkLogin } from '@handy-os/identity';
import { createFakeDocumentStore, createFakePaymentProvider } from '@handy-os/money';
import {
  configuredVroom,
  confirmJobFile,
  driveMinutes,
  prepareJobFile,
  recordFoundPrice,
  memoryObjectStore,
  assignLead,
  nobodyEligible,
  quoteAgentTools,
  readQuoteAgentJob,
  setContractorProfile,
  vetHandyman,
} from '@handy-os/orchestration';
import { createQuoteLink, draftAgentQuote, judgeInstantPrice, type FlexDays } from '@handy-os/quoting';
import {
  extraVisitsOfJob,
  jobNeeds,
  lateDay,
  setStandingDay,
  SLOT_HOLD_MINUTES,
  ukDay,
  ukInstant,
  type LatLng,
} from '@handy-os/scheduling';
import { createWorker, queueHandlers } from '@handy-os/worker';
import { BENCH_DISTRICTS } from '../bench/postcodes';
import { clockWords, type ScenarioClock } from './clock';
import { moneyReadout } from './readout';
import { addDays, draws, weekdayOf, type Month, type PlayedJob } from './scenario';
import {
  captureDay,
  legsDrive,
  placeKey,
  planFor,
  SLOT_HOURS,
  walkBelieved,
  type CapturedDay,
  type DayBelief,
  type WalkVisit,
} from './day-walk';
import { roadBackedRead, tableCell, watchedVroom, type RoutingCall } from './road-quote';
import type { Drives, TableWatch } from './road-table';
import {
  LATE_REPORT_MINUTES,
  noChanges,
  type Cause,
  type Itinerary,
  type Outcome,
  type Visit,
} from './score';
import type { Variant } from './variants';

const BENCH = systemActor('allocation-bench');
const API = 'https://api.example.invalid';
const WEB = 'https://app.example.invalid';
const SECRET = 'whsec_allocation_bench_only';
const HOUR = 3_600_000;
/** Days played past the month, with no new enquiries, so late bookings and their clocks run out. */
const TAIL_DAYS = 28;

const skillOf = (category: string) => category.replace(/_minor$/, '');

interface Booked {
  job: PlayedJob;
  jobId: string;
  token: string;
  /** The diary's minutes for the job, as booked. */
  minutes: number;
}

/** A customer's number, as `enquire` gives it. */
const phoneOf = (job: PlayedJob) => `+447700900${String(job.index % 1000).padStart(3, '0')}`;
/** A half day holds this many minutes of work: 09:00 to 13:00, and 14:00 to 18:00. */
const HALF_DAY_MINUTES = 240;

export async function playMonth(input: {
  t: TestDatabase;
  business: SeededBusiness;
  month: Month;
  variant: Variant;
  clock: ScenarioClock;
  /** What the diary believes a drive takes and what it really takes (`./road-table.ts`). */
  drives: Drives;
  /** The app's road-table requests so far, counted as the month plays (`withRoadTable`). */
  table: TableWatch;
}): Promise<Outcome> {
  const { t, business, month, variant, clock, drives, table } = input;
  const { scenario, seed } = month;
  const scoped = <T>(work: (scope: BusinessScope) => Promise<T>) => withBusiness(t.db, business, work);
  /** Every message a customer or handyman was sent, with the moment, so who was told can be read back. */
  const sent: Array<{ at: number; to: string; body: string }> = [];
  const providers = createFakeProviders('', (message) => {
    sent.push({ at: Date.now(), to: message.to, body: message.body });
  });
  const payments = createFakePaymentProvider({ now: () => new Date() });
  const documents = createFakeDocumentStore();
  const photos = memoryObjectStore();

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
    unplacedJobs: [],
    changes: noChanges(),
    visits: [],
    homes: {},
    readouts: {},
    itineraries: {},
    vroomReads: 0,
    unverifiedRoadTraces: [],
  };
  const { changes } = outcome;
  /** Jobs Ben cancelled, which are neither placed nor unplaced at the end. */
  const cancelled = new Set<string>();
  const sickTodayNotices: Array<{ jobId: string; at: number }> = [];
  const booked = new Map<string, Booked>();
  const handymen = new Map<string, string>();
  const nameOf = new Map<string, string>();

  // ------------------------------------------------------------ the clock and the scheduled events

  interface Event {
    at: number;
    order: number;
    run: () => Promise<void>;
    cause: Cause;
  }
  const events: Event[] = [];
  let order = 0;
  /** `cause`: who made what the event changes in a diary: a customer, an illness, or Handy's own rules. */
  const schedule = (at: Date, run: () => Promise<void>, cause: Cause = 'system') => {
    events.push({ at: at.getTime(), order: order++, run, cause });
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
    handlers: {
      ...queueHandlers({
        db: t.db,
        providers,
        payments,
        comms: { providers, now: () => new Date() },
        webBaseUrl: WEB,
      }),
      // The bench supplies the drawn reading to the real price writer, never a model.
      'extra.price': async (work) => {
        const [row] = await t.admin<{ status: string }>('select status from extra_work where id = $1', [
          work.payload.extraWorkId,
        ]);
        if (!row || row.status === 'pricing')
          throw new Error('the bench did not supply the found-work reading');
      },
    },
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

  const ben = randomUUID();
  await scoped(async (scope) => {
    await scope.tx.insert(schema.parties).values({
      id: ben,
      businessId: scope.businessId,
      kind: 'person',
      displayName: 'Ben',
      createdFrom: 'staff',
    });
    await appendEvent(scope, {
      type: 'party.created',
      actor: BENCH,
      subjectId: ben,
      payload: { kind: 'person', createdFrom: 'staff' },
      idempotencyKey: `bench:party:${ben}`,
      partyId: ben,
    });
    await assignRole(scope, { partyId: ben, role: 'owner', by: BENCH });
    await linkLogin(scope, { partyId: ben, provider: 'clerk', subject: 'bench_ben', by: BENCH });
  });

  const expiresAt = new Date(started.getTime() + 400 * 24 * HOUR);
  const app = createApp({
    auth: {
      db: t.db,
      provider: createStubAuthProvider(
        Object.fromEntries([
          ...scenario.handymen.map((handyman, index) => [
            handyman.name,
            { provider: 'clerk' as const, subject: `bench_${index}`, expiresAt },
          ]),
          ['Ben', { provider: 'clerk' as const, subject: 'bench_ben', expiresAt }],
        ]),
      ),
      clerkWebhookSigningSecret: null,
      now: () => new Date(),
    },
    photos,
    notices: { providers, now: () => new Date() },
    payments,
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
    if (job.ask !== 'normal') changes.sameDayAsked += 1;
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
    // The link goes, and the customer reads it some hours later: one who asks for today or Priority at once.
    const later = draws(scenario.name, seed, 'reads', job.index)();
    const reads = job.ask === 'normal' ? (1 + later * 24) * HOUR : (1 + later * 9) * 60_000;
    schedule(new Date(Date.now() + reads), () => book(job, jobId, token), 'customer');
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
    // The routing sidecar as the lane is given it: none unless `HANDY_VROOM_URL` names one.
    const tools = quoteAgentTools(
      t.db,
      business,
      { jobId, ...read, sourceVersionId: redraftOf },
      { now: at, vroom: watchedVroom(configuredVroom(), table) },
    );
    const minutes = job.lines.reduce((sum, line) => sum + line.minutes, 0);
    const flexDays: FlexDays = {};
    for (const tier of FLEX_TIERS.filter((t) => t !== 'priority')) {
      const calls: RoutingCall[] = [];
      table.calls = calls;
      const days = await tools
        .suggest_slots(read.handyman ?? '', read.postcode, tier, minutes)
        .then((answer) => answer.days)
        .finally(() => {
          table.calls = null;
        });
      flexDays[tier] = days;
      if (!days.some((day) => day.source === 'vroom')) continue;
      outcome.vroomReads += 1;
      if (read.latitude === null || read.longitude === null) continue;
      const backed = roadBackedRead(calls, tableCell({ latitude: read.latitude, longitude: read.longitude }));
      if (backed) outcome.unverifiedRoadTraces.push({ job: job.index, tier, calls: backed });
    }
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
    if (first && job.ask === 'normal')
      outcome.daysToFirstDate.push((Date.parse(first) - Date.parse(today)) / (24 * HOUR));
    if (job.ask !== 'normal') {
      // Today's part, or Priority's soonest day, at Priority's price, with the early-start request it needs.
      const sooner = job.ask === 'today' ? picks.instant?.today : picks.instant?.priority;
      if (!sooner) return;
      const started = await page(token, 'bookInstant', {
        paymentOption: 'deposit_then_balance',
        tier: 'priority',
        ...('slots' in sooner ? { day: sooner.day, slot: sooner.slots[0] } : {}),
        startWithinCancellationPeriod: true,
      });
      if (!started.ok) return refused('same-day booking', started);
      return pay(job, jobId, token, started);
    }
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
    // A checkout left unpaid on another day: the last day offered, which is not the one she pays for.
    if (job.abandonsEarlier && !flexible && days.length > 1) {
      const other = days[days.length - 1]!;
      const left = await page(token, 'bookInstant', {
        paymentOption: 'deposit_then_balance',
        ...(tier ? { tier: 'pick_a_day' } : {}),
        day: other.day,
        slot: other.slots[0],
      });
      if (!left.ok) return refused('abandoned booking', left);
      // She leaves the payment in progress, as the page's cancel says, and chooses again.
      const dropped = await page(token, 'cancel', {});
      if (!dropped.ok) return refused('cancel payment', dropped);
    }
    const started = await page(token, 'bookInstant', {
      paymentOption: 'deposit_then_balance',
      ...(flexible
        ? { tier: 'relax' }
        : { ...(tier ? { tier: 'pick_a_day' } : {}), day: chosen!.day, slot: chosen!.slots[0] }),
    });
    if (!started.ok) return refused('booking', started);
    // The desk takes the lead while the checkout is open and before she pays.
    if (job.deskLeadFirst) {
      const holder = handymen.get(scenario.handymen[0]!.name)!;
      await scoped((scope) =>
        assignLead(scope, { jobId, contractorPartyId: holder, by: BENCH }, new Date(now)),
      );
    }
    return pay(job, jobId, token, started);
  }

  /** The customer pays what the checkout asked, as the payment provider's webhook says. */
  async function pay(job: PlayedJob, jobId: string, token: string, started: Response): Promise<void> {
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
    const [checkout] = await t.admin<{
      terms: { price?: { routeBandPence?: number; discountPence?: number } };
    }>('select terms from checkouts where provider_reference = $1 and status = $2', [reference, 'paid']);
    changes.routeBandsPence += checkout?.terms.price?.routeBandPence ?? 0;
    changes.flexibleSavingsPence += checkout?.terms.price?.discountPence ?? 0;
    const entry = { job, jobId, token, minutes: 0 };
    booked.set(jobId, entry);
    if (job.ask !== 'normal') changes.sameDaySold += 1;
    await runClocks(now);
    if (job.receipt) await receiptOn(jobId, job.receipt.pence);
    entry.minutes = (await scoped((scope) => jobNeeds(scope, jobId))).minutes;
    await afterBooking(jobId);
    watchFeed(jobId);
  }

  /** The handyman who holds the job uploads a receipt for a material on its first quote line, for Ben to repay. */
  async function receiptOn(jobId: string, pence: number): Promise<void> {
    const holder = await leadOf(jobId);
    if (!holder) return void outcome.problems.push(`a receipt was due on job ${jobId} with no lead`);
    const bytes = Buffer.from(`invented receipt for ${jobId}`);
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const contentType = 'image/jpeg';
    const upload = await asHandyman(
      holder,
      'jobFileUpload',
      { jobId },
      {
        kind: 'receipt',
        contentType,
        byteLength: bytes.byteLength,
        sha256,
      },
    );
    if (!upload.ok) return refused('receipt upload', upload);
    const prepared = (await upload.json()) as { documentId: string; uploadUrl?: string };
    if (prepared.uploadUrl) {
      const put = await app.request(prepared.uploadUrl, {
        method: 'PUT',
        headers: { 'content-type': contentType },
        body: bytes,
      });
      if (!put.ok) return refused('receipt bytes', put);
    }
    const stored = await asHandyman(holder, 'jobFileStored', { jobId, documentId: prepared.documentId }, {});
    if (!stored.ok) return refused('receipt stored', stored);
    const filed = await asHandyman(
      holder,
      'jobReceipt',
      { jobId },
      {
        name: 'invented materials',
        quantity: 1,
        receiptUnitPence: pence,
        documentId: prepared.documentId,
        lineKey: 'line_1',
      },
    );
    if (!filed.ok) return refused('receipt', filed);
  }

  // ------------------------------------------------------------ what goes wrong, and the Feed

  /** The things this job's customer or handyman will do about the day now booked for it. */
  async function afterBooking(jobId: string): Promise<void> {
    const { job } = booked.get(jobId)!;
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
          const [claim] = await t.admin(
            `select 1 from job_claims where job_id = $1 and status = 'claimed' and contractor_party_id = $2`,
            [jobId, current.contractor_party_id],
          );
          if (!claim) return;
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
      schedule(
        new Date(dayStarts - 3 * 24 * HOUR),
        async () => {
          if (!(await still())) return;
          job.moves = false;
          if (await moveDay(jobId, { lapses: job.lapsesReschedule })) {
            outcome.movedByCustomer += 1;
            await afterBooking(jobId);
          }
        },
        'customer',
      );
    }
    if (job.benMoves && dayStarts - now > 4 * 24 * HOUR) {
      schedule(
        new Date(dayStarts - 3 * 24 * HOUR),
        async () => {
          if (!(await still())) return;
          job.benMoves = false;
          const movedFrom = await leadOf(jobId);
          const moved = await asHandyman(
            'Ben',
            'deskMoveJob',
            { jobId },
            { to: job.benMoveTo, reason: 'desk' },
          );
          if (!moved.ok) return refused('Ben move', moved);
          changes.benMoves += 1;
          await runClocks(now);
          if (job.benMoveTo === 'handyman') watchFeed(jobId, movedFrom ?? undefined);
          else if (await moveDay(jobId)) await afterBooking(jobId);
        },
        'customer',
      );
    }
    if (job.benCancels) {
      // Before the work starts: the booked part opens at 09:00, or 14:00 for the afternoon.
      const starts = ukInstant(booking.first_day, booking.slot === 'pm' ? '14:00' : '09:00').getTime();
      const at = Math.max(starts - (2 + next() * 46) * HOUR, now + 30 * 60_000);
      if (at < starts)
        schedule(new Date(at), async () => {
          if (!(await still())) return;
          job.benCancels = false;
          const cancelledNow = await asHandyman('Ben', 'deskCancelJob', { jobId }, {});
          if (!cancelledNow.ok) {
            // A cancel refused because the work has started is the app's ordinary answer.
            if (cancelledNow.status === 409) return;
            return refused('cancel', cancelledNow);
          }
          const answer = (await cancelledNow.json()) as { refund?: string };
          cancelled.add(jobId);
          changes.cancelledByBen += 1;
          if (answer.refund === 'on_your_list') changes.cancelRefundsOnList += 1;
          await runClocks(now);
        });
    }
    // Planned afresh each morning; a visit placed for today after that is planned when it is placed.
    if (booking.first_day === ukDay(new Date()))
      await planDay(nameOf.get(booking.contractor_party_id)!, booking.first_day);
  }

  /** The customer moves to the first other day their page offers. False when it offers none. */
  async function moveDay(jobId: string, how: { lapses?: boolean } = {}): Promise<boolean> {
    const { token } = booked.get(jobId)!;
    const before = await bookingOf(jobId);
    const opened = await page(token, 'view');
    if (!opened.ok) return refused('quote page', opened).then(() => false);
    const view = QuotePageView.parse(await opened.json());
    const [choice] = 'dates' in view ? (view.dates ?? []) : [];
    if (!choice) return false;
    const held = await page(token, 'holdDateChange', { day: choice.day, slot: choice.slots[0] });
    if (!held.ok) return refused('date change', held).then(() => false);
    const hold = (await held.json()) as { changeId: string; feePence: number };
    if (how.lapses) {
      // She never confirms: the new day's hold runs out and the booking she has must stand as it was.
      changes.lapsedReschedules += 1;
      schedule(new Date(now + (SLOT_HOLD_MINUTES + 10) * 60_000), async () => {
        const after = await bookingOf(jobId);
        const [live] = await t.admin(
          `select 1 from bookings where job_id = $1 and status = 'held' and hold_expires_at > $2`,
          [jobId, new Date(now)],
        );
        if (
          before &&
          after?.contractor_party_id === before.contractor_party_id &&
          after.first_day === before.first_day &&
          after.slot === before.slot &&
          !live
        )
          changes.originalKept += 1;
        else outcome.problems.push(`a lapsed reschedule left job ${jobId} changed or still held`);
      });
      return false;
    }
    const confirmed = await page(token, 'confirmDateChange', {
      changeId: hold.changeId,
      acceptedFeePence: hold.feePence,
    });
    if (!confirmed.ok) return refused('date change', confirmed).then(() => false);
    if (hold.feePence === 0) changes.feeFreeMoves += 1;
    else changes.paidMoves += 1;
    await runClocks(now);
    return true;
  }

  /** While a paid job waits to be claimed, each handyman may tap it some hours later. */
  /** Every handyman taps the Feed's post but one the desk moved the job away from, who is not offered it back. */
  function watchFeed(jobId: string, movedFrom?: string): void {
    const { job } = booked.get(jobId)!;
    scenario.handymen.forEach((handyman) => {
      if (handyman.name === movedFrom) return;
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

  /** Illness shuts the day; jobs without same-day cover need the customer to pick another. */
  async function fallIll(name: string, on: string, today = false): Promise<void> {
    const partyId = handymen.get(name)!;
    const theirs = await t.admin<{ job_id: string }>(
      `select job_id from bookings where contractor_party_id = $1 and status = 'confirmed' and $2::date between first_day and last_day`,
      [partyId, on],
    );
    if (today) {
      sickTodayNotices.push(...theirs.map(({ job_id: jobId }) => ({ jobId, at: now })));
      for (const { job_id: jobId } of theirs) {
        const entry = booked.get(jobId);
        if (!entry?.job.sickRecentMessage) continue;
        const received = await receiveMessage(
          t.db,
          business,
          {
            channel: 'whatsapp',
            from: phoneOf(entry.job),
            to: business.businessPhone,
            body: 'Hello, is the visit still going ahead?',
            providerMessageId: `bench:sick:${jobId}`,
          },
          { now: () => new Date() },
        );
        if (received.outcome !== 'recorded') throw new Error(`sick-day message: ${received.outcome}`);
      }
    }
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
      // Another qualified handyman took the same day, so she has no new day to pick.
      const after = await bookingOf(jobId);
      if (after && after.first_day === on && after.contractor_party_id !== partyId) {
        changes.qualifiedCoverUsed += 1;
        if (today) changes.sickTodayCovered += 1;
        continue;
      }
      schedule(
        new Date(now + HOUR),
        async () => {
          if (await moveDay(jobId)) {
            outcome.movedAfterSickness += 1;
            if (today) changes.sickTodayMoved += 1;
            await afterBooking(jobId);
          }
        },
        'illness',
      );
    }
  }

  // ------------------------------------------------------------ the day itself

  /** What the handyman's Day showed each morning: the jobs on his list, by handyman and day. */
  const dayShown = new Map<string, Set<string>>();
  /** Each handyman's day as the handyman's Day last returned it, stop for stop. */
  const dayPlans = new Map<string, CapturedDay>();

  /**
   * What the app itself believes each drive of a day takes: its own drive reader over the handyman's home and
   * the visits' places, under the month's strategy and road table. Only with a road table: without
   * one the bench keeps the estimate it has always walked (`Drives`).
   */
  async function appLegs(home: LatLng, visits: readonly { jobIndex: number; place: LatLng }[]) {
    const places = [
      ...new Map(
        [
          { place: home, postcode: null },
          ...visits.map((visit) => ({ place: visit.place, postcode: month.jobs[visit.jobIndex]!.postcode })),
        ].map((entry) => [placeKey(entry.place), entry]),
      ).values(),
    ];
    const read = await scoped((scope) =>
      driveMinutes(
        scope,
        places.map((entry, i) => ({ id: String(i), postcode: entry.postcode, ...entry.place })),
        { persist: false },
      ),
    );
    return places.flatMap((from, i) =>
      places.flatMap((to, j): Itinerary['legs'] => {
        if (i === j) return [];
        const minutes = read.minutes(String(i), String(j));
        if (minutes === null)
          throw new Error(`the app knows no drive from ${placeKey(from.place)} to ${placeKey(to.place)}`);
        return [[placeKey(from.place), placeKey(to.place), minutes]];
      }),
    );
  }

  /** How a day is believed to run: the estimate in booking order, or the app's own Day and drives. */
  async function beliefOf(name: string, day: string, visits: readonly WalkVisit[]): Promise<DayBelief> {
    const home = outcome.homes[name]!;
    if (drives.planned) return { planned: await drives.planned([home, ...visits.map((v) => v.place)]) };
    return {
      planned: legsDrive(await appLegs(home, visits)),
      stops: planFor(dayPlans.get(`${name}\n${day}`), visits),
    };
  }
  const planned = new Set<string>();
  const earlyOffered = new Set<string>();

  /**
   * Walks a handyman's day as it will really run (the drawn overruns, the merchant stops) against
   * what his diary says, and schedules what he does about it: taps running late when he is behind, and
   * offers free time to a waiting customer when he finishes early, each as the app lets him.
   */
  async function planDay(name: string, day: string): Promise<void> {
    const partyId = handymen.get(name)!;
    const rows = await t.admin<{ job_id: string; slot: Visit['slot']; days: unknown[] }>(
      `select job_id, slot, days from bookings
       where contractor_party_id = $1 and status = 'confirmed' and change_of_booking_id is null and $2::date = any(days)`,
      [partyId, day],
    );
    const visits = rows.flatMap((row): WalkVisit[] => {
      const entry = booked.get(row.job_id);
      if (!entry) return [];
      return [
        {
          jobIndex: entry.job.index,
          slot: row.slot,
          place: { latitude: entry.job.latitude, longitude: entry.job.longitude },
          minutes: entry.minutes / row.days.length,
          overrun: entry.job.overrun,
          counterDelay: entry.job.counterDelay,
        },
      ];
    });
    // What his Day shows at this moment, to be read against the promise at the end.
    const shown = await asHandyman(name, 'handymanDay', {});
    if (shown.ok) {
      const view = (await shown.json()) as SuggestedDayView;
      dayShown.set(
        `${name}\n${view.day}`,
        new Set(view.stops.flatMap((stop) => (stop.jobId ? [stop.jobId] : []))),
      );
      dayPlans.set(
        `${name}\n${view.day}`,
        captureDay(view, (jobId) => booked.get(jobId)?.job.index),
      );
    }
    if (!visits.length) return;
    const home = outcome.homes[name]!;
    const real = await drives.real([home, ...visits.map((visit) => visit.place)]);
    const belief = await beliefOf(name, day, visits);
    const { walked } = walkBelieved(home, visits, belief, real);
    const jobOf = new Map([...booked.values()].map((entry) => [entry.job.index, entry]));
    walked.forEach((w, i) => {
      const entry = jobOf.get(w.visit.jobIndex)!;
      const key = `${w.visit.jobIndex}:${day}`;
      if (planned.has(key)) return;
      planned.add(key);
      if (w.earlyBy >= scenario.events.earlyFinishMinutes) changes.earlyFinishes += 1;
      if (w.lateBy >= LATE_REPORT_MINUTES && entry.job.runsLate) {
        // He taps once he knows: as the visit before it should have ended, or half an hour out for the first.
        const knows = i === 0 ? w.scheduledArrival - 30 : walked[i - 1]!.scheduledEnd;
        const minutes = RUNNING_LATE_MINUTES.find((m) => m >= w.lateBy) ?? 240;
        schedule(new Date(Math.max(ukInstant(day, clockWords(knows)).getTime(), now)), async () => {
          const lead = await leadOf(entry.jobId);
          const current = await bookingOf(entry.jobId);
          if (!lead || current?.first_day !== day) return;
          const visits = await scoped((scope) =>
            lateDay(
              scope,
              { contractorPartyId: handymen.get(lead)!, jobId: entry.jobId, lateMinutes: minutes },
              new Date(),
            ),
          );
          if (!visits.length) return;
          const before = sent.length;
          const told = await asHandyman(lead, 'jobRunningLate', { jobId: entry.jobId }, { minutes });
          if (!told.ok) return refused('running late', told);
          entry.job.runsLate = false;
          changes.tappedJobs.push(entry.job.index);
          changes.tappedMinutes.push(minutes);
          await runClocks(now);
          changes.arrivalUpdatesSent += sent
            .slice(before)
            .filter((m) => m.to.endsWith(phoneOf(entry.job).slice(-12))).length;
        });
      }
      if (entry.job.foundWork) {
        schedule(new Date(Math.max(ukInstant(day, clockWords(w.arrival)).getTime(), now)), () =>
          playFoundWork(name, day, entry),
        );
      }
      const asks = draws(scenario.name, seed, 'earlyAsk', name, day)() < scenario.events.handymanAsksShare;
      if (w.earlyBy >= scenario.events.earlyFinishMinutes && asks && !earlyOffered.has(`${name}\n${day}`)) {
        earlyOffered.add(`${name}\n${day}`);
        schedule(new Date(Math.max(ukInstant(day, clockWords(w.end)).getTime(), now)), () =>
          offerFreeTime(name),
        );
      }
    });
  }

  /** Plays a drawn find through the handyman, price writer and customer's existing routes. */
  async function playFoundWork(name: string, day: string, entry: Booked): Promise<void> {
    const found = entry.job.foundWork;
    if (!found) return;
    const booking = await bookingOf(entry.jobId);
    if (!booking || booking.first_day !== day || nameOf.get(booking.contractor_party_id) !== name) return;
    if ((await leadOf(entry.jobId)) !== name) return;
    entry.job.foundWork = null;
    // The bench is about the day's packing, not the ask at the door: her yes is on record before he arrives.
    await customerSaidYes(t.db, business, entry.jobId, new Date());
    for (const step of ['on_my_way', 'arrived']) {
      const progress = await asHandyman(name, 'jobProgress', { jobId: entry.jobId }, { step });
      if (!progress.ok) return refused('job progress', progress);
    }
    const bytes = Buffer.from('A handyman records a loose shelf that needs fixing.');
    const file = await prepareJobFile(
      t.db,
      business,
      {
        jobId: entry.jobId,
        byPartyId: handymen.get(name)!,
        kind: 'extra_work_video',
        taskId: null,
        contentType: 'video/mp4',
        byteLength: bytes.length,
        sha256: createHash('sha256').update(bytes).digest('hex'),
      },
      photos,
    );
    if ('durability' in file) throw new Error('the found-work video was already filed');
    if (!(await photos.receive(file.url.slice('/object-uploads/'.length), bytes, 'video/mp4')))
      throw new Error('the found-work video was not received');
    await confirmJobFile(
      t.db,
      business,
      { jobId: entry.jobId, byPartyId: handymen.get(name)!, documentId: file.documentId },
      photos,
    );
    const reported = await asHandyman(
      name,
      'jobExtraWork',
      { jobId: entry.jobId },
      { videoId: file.documentId, description: 'A loose shelf needs fixing.' },
    );
    if (!reported.ok) return refused('found work', reported);
    const { extraWorkId } = (await reported.json()) as { extraWorkId: string };
    const standing = await recordFoundPrice(
      t.db,
      business,
      {
        extraWorkId,
        round: 0,
        lines: [
          {
            lineKey: 'shelf',
            description: 'Fix the loose shelf',
            category: 'general_fixing',
            minutes: found.minutes,
            materials: [],
            confidence: 0.9,
            assumptions: [],
          },
        ],
      },
      new Date(),
    );
    if (standing === 'held') {
      changes.extraHeldForBen += 1;
      await runClocks(now);
      return;
    }
    if (standing !== 'checking') throw new Error(`unexpected found-work price status: ${standing}`);
    const offered = await asHandyman(name, 'jobExtraWorkSend', { jobId: entry.jobId }, { extraWorkId });
    if (!offered.ok) return refused('send found work', offered);
    const offerStatus = ((await offered.json()) as { status: string }).status;
    if (offerStatus === 'held') {
      changes.extraHeldForBen += 1;
      await runClocks(now);
      return;
    }
    if (offerStatus !== 'proposed') throw new Error(`unexpected found-work offer status: ${offerStatus}`);
    const before = await t.admin<{ job_id: string; starts_at: string | null; slot: Visit['slot'] }>(
      `select job_id, starts_at, slot from bookings where contractor_party_id = $1 and status = 'confirmed' and $2::date = any(days) and job_id <> $3`,
      [booking.contractor_party_id, day, entry.jobId],
    );
    const shown = await page(entry.token, 'view');
    if (!shown.ok) return refused('read found work', shown);
    const proposal = QuotePageView.parse(await shown.json()).extraWork;
    if (!proposal || proposal.extraWorkId !== extraWorkId)
      throw new Error('the offered find is not on the page');
    if (found.answer === 'yes' && proposal.noDay) {
      changes.extraNoDay += 1;
      await runClocks(now);
      return;
    }
    const answer = await page(entry.token, found.answer === 'yes' ? 'acceptExtraWork' : 'declineExtraWork', {
      extraWorkId,
      ...(found.answer === 'yes' && proposal.later ? { later: proposal.later } : {}),
    });
    if (!answer.ok) return refused('answer found work', answer);
    if (found.answer === 'yes') {
      const [extra] = await t.admin<{ visit_days: Array<string | Date> | null }>(
        'select visit_days from extra_work where id = $1',
        [extraWorkId],
      );
      if (extra?.visit_days) {
        changes.extraReturnVisits += 1;
        const first = extra.visit_days[0]!;
        const later = typeof first === 'string' ? first.slice(0, 10) : first.toISOString().slice(0, 10);
        changes.extraWaitDays.push((Date.parse(later) - Date.parse(day)) / (24 * HOUR));
      } else {
        changes.extraSameDay += 1;
        const rows = [{ job_id: entry.jobId, slot: booking.slot }, ...before];
        const visits: WalkVisit[] = rows.flatMap((row) => {
          const other = booked.get(row.job_id);
          return other
            ? [
                {
                  jobIndex: other.job.index,
                  slot: row.slot,
                  place: { latitude: other.job.latitude, longitude: other.job.longitude },
                  minutes: other.minutes,
                  overrun: other.job.overrun,
                  counterDelay: other.job.counterDelay,
                },
              ]
            : [];
        });
        const home = outcome.homes[name]!;
        const real = await drives.real([home, ...visits.map((visit) => visit.place)]);
        const belief = await beliefOf(name, day, visits);
        const beforeWalk = walkBelieved(home, visits, belief, real).walked;
        const afterWalk = walkBelieved(
          home,
          visits.map((visit) =>
            visit.jobIndex === entry.job.index ? { ...visit, minutes: visit.minutes + found.minutes } : visit,
          ),
          belief,
          real,
        ).walked;
        const position = beforeWalk.findIndex((visit) => visit.visit.jobIndex === entry.job.index);
        changes.extraWindowsBroken += beforeWalk.slice(position + 1).filter((old, i) => {
          const after = afterWalk[position + i + 1]!;
          return (
            old.arrival <= SLOT_HOURS[old.visit.slot][1] && after.arrival > SLOT_HOURS[after.visit.slot][1]
          );
        }).length;
        entry.minutes += found.minutes;
      }
      const after = await t.admin<{ job_id: string; starts_at: string | null }>(
        `select job_id, starts_at from bookings where contractor_party_id = $1 and status = 'confirmed' and $2::date = any(days) and job_id <> $3`,
        [booking.contractor_party_id, day, entry.jobId],
      );
      changes.extraRetimed += before.filter((old) => {
        const other = booked.get(old.job_id);
        if (!other) return false;
        const later =
          SLOT_HOURS[old.slot][0] > SLOT_HOURS[booking.slot][0] ||
          (SLOT_HOURS[old.slot][0] === SLOT_HOURS[booking.slot][0] && other.job.index > entry.job.index);
        return (
          later &&
          after.some((next) => next.job_id === old.job_id && String(next.starts_at) !== String(old.starts_at))
        );
      }).length;
    }
    await runClocks(now);
  }

  /** He has finished early and offers a free time that starts soon to a flexible job's customer. */
  async function offerFreeTime(name: string): Promise<void> {
    const feed = await asHandyman(name, 'feed', {});
    if (!feed.ok) return refused('feed', feed);
    const { posts } = (await feed.json()) as {
      posts: Array<{
        id: string;
        picks?: {
          jobId: string;
          gap?: { times: Array<{ day: string; slot: string }>; asked: unknown } | null;
        } | null;
      }>;
    };
    const post = posts.find((p) => p.picks?.gap?.times.length && !p.picks.gap.asked);
    const time = post?.picks?.gap?.times[0];
    if (!post || !time) return;
    const offered = await asHandyman(
      name,
      'feedOfferGap',
      { postId: post.id },
      { day: time.day, slot: time.slot },
    );
    if (!offered.ok) {
      // Asked once a day and only in asking hours: the app's ordinary answers.
      if (offered.status === 409 || offered.status === 422) return;
      return refused('gap offer', offered);
    }
    changes.gapsOffered += 1;
    const jobId = post.picks!.jobId;
    const entry = booked.get(jobId);
    const [offer] = await t.admin<{ id: string }>(
      `select id from gap_offers where job_id = $1 and status = 'pending'`,
      [jobId],
    );
    if (!entry || !offer || entry.job.earlyReply === 'silence') return;
    const take = entry.job.earlyReply === 'yes';
    const replies = draws(scenario.name, seed, 'gapReply', entry.job.index)();
    schedule(
      new Date(now + (5 + replies * 55) * 60_000),
      async () => {
        const before = await bookingOf(jobId);
        const answered = await page(entry.token, 'earlier', { offerId: offer.id, take });
        if (!answered.ok) {
          // The offer ran out, or the time was taken: the app's ordinary answer.
          if (answered.status === 409) return;
          return refused('gap answer', answered);
        }
        await runClocks(now);
        const after = await bookingOf(jobId);
        if (take && after && (after.first_day !== before?.first_day || after.slot !== before?.slot)) {
          changes.gapsFilled += 1;
          changes.gapFilledJobs.push(entry.job.index);
          await afterBooking(jobId);
        }
      },
      'customer',
    );
  }

  // ------------------------------------------------------------ what each event left in the diary

  const lastKnown = new Map<string, string>();
  const firstPlaced = new Map<number, { day: string; slot: string }>();
  const doubleHeld = new Set<string>();
  const place = (row: { contractor_party_id: string; first_day: string; slot: string }) =>
    `${row.contractor_party_id}|${row.first_day}|${row.slot}`;

  /** Reads the diary after an event: what changed and who made it, and whether it holds two of anything. */
  async function observe(cause: Cause): Promise<void> {
    const rows = await t.admin<{
      job_id: string;
      contractor_party_id: string;
      first_day: string;
      slot: string;
    }>(
      `select job_id, contractor_party_id, to_char(first_day, 'YYYY-MM-DD') as first_day, slot from bookings
       where status = 'confirmed' and change_of_booking_id is null`,
    );
    for (const row of rows) {
      const before = lastKnown.get(row.job_id);
      const now_ = place(row);
      lastKnown.set(row.job_id, now_);
      const entry = booked.get(row.job_id);
      if (entry && !before) firstPlaced.set(entry.job.index, { day: row.first_day, slot: row.slot });
      if (!before || before === now_ || !entry) continue;
      const [, oldDay, oldSlot] = before.split('|');
      changes.changes.push({
        jobIndex: entry.job.index,
        at: now,
        cause,
        dayChanged: oldDay !== row.first_day || oldSlot !== row.slot,
        to: { day: row.first_day, slot: row.slot },
        told: false,
      });
    }
    // A customer holding two places at once, or a half day sold past its hours.
    const held = await t.admin<{ job_id: string; n: number }>(
      `select job_id, count(*)::int as n from bookings
       where status = 'held' and hold_expires_at > $1 group by job_id having count(*) > 1`,
      [new Date(now)],
    );
    for (const row of held) doubleHeld.add(`job:${row.job_id}`);
    // A full day takes both halves whole, so it holds each half's hours whatever its minutes.
    const live = await t.admin<{ contractor_party_id: string; day: string; half: string }>(
      `select b.contractor_party_id, to_char(d, 'YYYY-MM-DD') as day, h.half
       from bookings b, unnest(b.days) d,
            lateral (select unnest(case when b.slot = 'full_day' then array['am','pm'] else array[b.slot] end) as half) h
       where (b.status = 'confirmed' or (b.status = 'held' and b.hold_expires_at > $1))
         and b.change_of_booking_id is null
       group by b.contractor_party_id, d, h.half
       having count(distinct b.job_id) > 1
          and sum(case when b.slot = 'full_day' then $2 else b.minutes end) > $2`,
      [new Date(now), HALF_DAY_MINUTES],
    );
    for (const row of live) doubleHeld.add(`half:${row.contractor_party_id}:${row.day}:${row.half}`);
    changes.doubleHolds = doubleHeld.size;
  }

  // ------------------------------------------------------------ the month

  for (const job of month.jobs) {
    // Spread over the working day, in the order drawn.
    const minute = Math.floor(draws(scenario.name, seed, 'arrives', job.index)() * 8 * 60);
    // One who asks for today or Priority writes at the time she asked.
    const at =
      job.ask === 'normal'
        ? ukInstant(job.arrives, '09:00').getTime() + minute * 60_000
        : ukInstant(job.arrives, clockWords(job.askedAtMinute)).getTime();
    schedule(new Date(at), () => enquire(job), 'customer');
  }
  const days = scenario.weeks * 7 + TAIL_DAYS;
  for (let d = 0; d < days; d += 1) {
    const on = addDays(scenario.start, d);
    if (weekdayOf(on) === 1) schedule(ukInstant(on, '06:30'), scheduleVouch);
    for (const handyman of scenario.handymen)
      if (handyman.weekdays.includes(weekdayOf(on)) && d < scenario.weeks * 7 + 14)
        schedule(ukInstant(on, '07:00'), () => planDay(handyman.name, on));
  }
  for (const [name, ill] of month.sick)
    for (const on of ill)
      if (!month.sickToday.get(name)?.has(on))
        schedule(ukInstant(addDays(on, -1), '18:00'), () => fallIll(name, on));
  for (const [name, ill] of month.sickToday)
    for (const on of ill) schedule(ukInstant(on, '06:45'), () => fallIll(name, on, true), 'illness');

  const end = ukInstant(addDays(scenario.start, days), '06:00').getTime();
  for (;;) {
    events.sort((a, b) => a.at - b.at || a.order - b.order);
    const event = events.shift();
    if (!event || event.at > end) break;
    await runClocks(event.at);
    await event.run();
    await observe(event.cause);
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
    // Cancelled by Ben, and everything paid refunded: nothing is owed a handyman.
    if (cancelled.has(jobId)) continue;
    if (!booking || !lead || claim?.status === 'open') {
      outcome.paidWithoutHandyman += 1;
      outcome.unplacedJobs.push(job.index);
      continue;
    }
    const { money, needs, extras } = await scoped(async (scope) => ({
      money: await moneyReadout(scope, jobId),
      needs: await jobNeeds(scope, jobId),
      extras: await extraVisitsOfJob(scope, jobId),
    }));
    outcome.readouts[job.index] = money;
    // The live agreed pay holds the route band the booking charged, net of its VAT, and the gift.
    const agreed = money.agreed;
    if (!agreed) {
      outcome.problems.push(`job ${job.index} is booked with no live agreed pay`);
      continue;
    }
    const dates = (booking.days as Array<string | Date>).map((d) =>
      typeof d === 'string' ? d.slice(0, 10) : d.toISOString().slice(0, 10),
    );
    const returnMinutes = extras.reduce((total, extra) => total + extra.minutes, 0);
    const mainMinutes = Math.max(0, needs.minutes - returnMinutes);
    for (const on of dates)
      outcome.visits.push({
        handyman: nameOf.get(booking.contractor_party_id)!,
        day: on,
        slot: booking.slot,
        place: { latitude: job.latitude, longitude: job.longitude },
        minutes: mainMinutes / dates.length,
        overrun: job.overrun,
        counterDelay: job.counterDelay,
        payPence: Math.round((agreed.totalPence * mainMinutes) / needs.minutes / dates.length),
        premiumPence: Math.round(agreed.routeBandPence / dates.length),
        jobIndex: job.index,
      });
    for (const extra of extras) {
      if (extra.slot === 'evening')
        throw new Error('the allocation bench cannot walk an evening extra visit');
      for (const on of extra.days)
        outcome.visits.push({
          handyman: nameOf.get(booking.contractor_party_id)!,
          day: on,
          slot: extra.slot,
          place: { latitude: job.latitude, longitude: job.longitude },
          minutes: extra.minutes / extra.days.length,
          overrun: 1,
          counterDelay: 0,
          payPence: Math.round((agreed.totalPence * extra.minutes) / needs.minutes / extra.days.length),
          premiumPence: 0,
          jobIndex: job.index,
        });
    }
  }
  changes.sickTodayTold = sickTodayNotices.filter(({ jobId, at }) => {
    const entry = booked.get(jobId);
    return (
      entry &&
      sent.some(
        (message) =>
          message.at >= at &&
          message.at <= at + 12 * HOUR &&
          message.to.endsWith(phoneOf(entry.job).slice(-12)) &&
          (message.body.includes('#change-date') || message.body.startsWith('Your handyman is now ')),
      )
    );
  }).length;
  await checkRecord();
  // With a road table, each day is scored as the app planned it: the handyman's Day as it last returned it,
  // and its drives from the app's own reader over the places it ended with.
  if (!drives.planned) {
    const days = new Map<string, Visit[]>();
    for (const visit of outcome.visits) {
      const key = `${visit.handyman}\n${visit.day}`;
      days.set(key, [...(days.get(key) ?? []), visit]);
    }
    for (const [key, visits] of days)
      outcome.itineraries[key] = {
        stops: planFor(dayPlans.get(key), visits),
        legs: await appLegs(outcome.homes[visits[0]!.handyman]!, visits),
      };
  }
  return outcome;

  // ------------------------------------------------------------ what was told and promised

  /**
   * Reads back what the customers were told and what the handymen's screens show: which changes of
   * day were followed by a word to the customer, what money was taken twice, and whether the day and
   * part each customer was promised is the one his Day, Work and Feed show.
   */
  async function checkRecord(): Promise<void> {
    const byJob = new Map([...booked.values()].map((entry) => [entry.job.index, entry]));
    for (const change of changes.changes)
      change.told = sent.some(
        (message) =>
          message.at >= change.at - 60_000 &&
          message.at <= change.at + 12 * HOUR &&
          message.to.endsWith(phoneOf(byJob.get(change.jobIndex)!.job).slice(-12)),
      );
    const [dupes] = await t.admin<{ n: number }>(
      `select count(*)::int as n from (select job_id, kind from payments group by job_id, kind having count(*) > 1) d`,
    );
    changes.duplicateCharges = dupes?.n ?? 0;

    // The promise starts as the day and part she was first given, and follows each change she made
    // herself or was told of; Work, Feed and the morning's Day must then agree with it.
    const standing = new Map(
      (
        await t.admin<{ job_id: string; contractor_party_id: string; first_day: string; slot: string }>(
          `select job_id, contractor_party_id, to_char(first_day, 'YYYY-MM-DD') as first_day, slot from bookings
           where status = 'confirmed' and change_of_booking_id is null`,
        )
      ).map((row) => [row.job_id, row]),
    );
    const works = new Map<string, Awaited<ReturnType<typeof readWork>>>();
    for (const [jobId, entry] of booked) {
      const row = standing.get(jobId);
      if (!row || cancelled.has(jobId)) continue;
      const name = nameOf.get(row.contractor_party_id)!;
      const work = works.get(name) ?? (await readWork(name));
      works.set(name, work);
      const card = work.booked.find((c) => c.jobId === jobId);
      const mine = work.mine.find((item) => item.picks.jobId === jobId)?.picks.yourClaim;
      const shown = dayShown.get(`${name}\n${row.first_day}`);
      const promised = promiseOf(entry.job.index, row);
      const workDisagrees = !card || card.bookingDay !== promised.day || card.bookingSlot !== promised.slot;
      const feedDisagrees = Boolean(mine) && (mine!.day !== promised.day || mine!.slot !== promised.slot);
      const dayDisagrees = shown !== undefined && !shown.has(jobId);
      if (workDisagrees || feedDisagrees || dayDisagrees) changes.promiseMismatches += 1;
    }
  }

  /** The day and part the customer holds as promised: the first placed, then each change she knows of. */
  function promiseOf(jobIndex: number, row: { first_day: string; slot: string }) {
    const first = firstPlaced.get(jobIndex);
    let promised = first ?? { day: row.first_day, slot: row.slot };
    for (const change of changes.changes.filter((c) => c.jobIndex === jobIndex))
      if (change.cause !== 'system' || change.told) promised = change.to;
    return promised;
  }

  async function readWork(name: string) {
    const work = await asHandyman(name, 'handymanWork', {});
    const mine = await asHandyman(name, 'feedMine', {});
    const parsed = work.ok
      ? ((await work.json()) as {
          booked: Array<{ jobId: string; bookingDay?: string; bookingSlot?: string }>;
        })
      : { booked: [] };
    const claims = mine.ok
      ? ((await mine.json()) as {
          items: Array<{ picks: { jobId: string; yourClaim: { day: string; slot: string } | null } }>;
        })
      : { items: [] };
    return { booked: parsed.booked, mine: claims.items };
  }
}
