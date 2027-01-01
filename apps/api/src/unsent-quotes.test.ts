/**
 * Quotes left in draft. Under the approved plan for quotes to send themselves (December 2026) the
 * unsent-quote sweep takes each standing draft to AI approval and closes the cards that rule no longer
 * raises; Ben has a card, which he sends or closes, only for a quote the system has no next step for
 * (the founder's rule of 23 November 2026). The drafts here wait on questions, and carry the card the
 * retired offer chain left on them. Invented people only; the providers are fakes; an embedded
 * Postgres; no model.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createFakeProviders, type FakeProviders } from '@handy-os/comms/testing';
import {
  RETIRED_CARDS_ACTOR,
  DeskHomeView,
  exceptionKey,
  partyActor,
  QUOTE_LINK_PRESSED_SLOTS,
  QUOTE_UNSENT_AFTER_HOURS,
  systemActor,
  type JobCategory,
} from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import {
  createCaseFile,
  holdItem,
  listOpenExceptions,
  missingFor,
  noteBookableDates,
  openException,
  raiseException,
  saveCaseFile,
  readClockActions,
} from '@handy-os/desk';
import { openConversation } from '@handy-os/desk/testing';
import { addIdentifier, addHome, addLandlord, liftOptOut, recordOptOut } from '@handy-os/identity';
import { allocationWeek, jobsNobodyCouldTake, vetHandyman, watchUnsentQuotes } from '@handy-os/orchestration';
import { addTestHandyman } from '@handy-os/orchestration/testing';
import {
  draftAgentQuote,
  instantPriceOf,
  loadQuoteVersion,
  PICKS_APPROVER,
  approveForPicks,
  DEFAULT_QUOTE_SEND_WAIT,
  retryApprovedQuoteLink,
  reviewOf,
  setQuotingSetting,
  type QuoteSendWait,
} from '@handy-os/quoting';
import { holdAsBefore } from '@handy-os/quoting/testing';
import { setStandingDay } from '@handy-os/scheduling';
import { and, eq } from 'drizzle-orm';
import { resolveDeskException } from './actions/exceptions';
import { seedFixtureCustomer } from './quote-fixtures';
import { exceptionsQueue } from './views/desk';
import { founderView } from './views/founder';
import { deskHome } from './views/home';

const BY = systemActor('test');
const DRAFTED = new Date('2026-09-17T09:20:00Z');
const NOW = new Date('2026-10-07T10:00:00Z');
const HOUR = 60 * 60_000;
let t: TestDatabase;
let business: SeededBusiness;
let providers: FakeProviders;
let shelver: string;

beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
  providers = createFakeProviders();
  // Ben has vetted a shelver, so the shelves these drafts price have someone to book.
  shelver = await addTestHandyman(t.db, business, { skills: ['shelving'], now: DRAFTED });
  await at((scope) =>
    vetHandyman(scope, { partyId: shelver, approved: true, insuredUntil: '2027-10-01', by: BY }, DRAFTED),
  );
}, 120_000);
afterAll(() => t.close());

const at = <T>(work: Parameters<typeof withBusiness<T>>[2]) => withBusiness(t.db, business, work);
const ben = () => ({
  businessId: business.businessId,
  partyId: business.parties.operator,
  roles: ['operator' as const],
});
const delivery = (through = providers) => ({
  providers: through,
  now: () => NOW,
  publicSiteOrigin: 'https://quotes.example.invalid',
});
const decide = (key: string, resolution: 'sent' | 'declined', through?: FakeProviders) =>
  resolveDeskException(t.db, ben(), key, resolution, NOW, undefined, null, delivery(through));
const sentTo = (phone: string) => providers.messaging.sent.filter((message) => message.to === phone);
/** A messaging provider that takes nothing for this number, by either of its channels. */
const providerDownFor = (phone: string) => {
  const down = createFakeProviders();
  down.messaging.failNext('whatsapp', phone, null);
  down.messaging.failNext('sms', phone, null);
  return down;
};

const givePhone = (partyId: string, phone: string) =>
  at((scope) =>
    addIdentifier(scope, {
      partyId,
      address: { kind: 'phone_e164', value: phone },
      source: 'whatsapp',
      provenOn: 'whatsapp',
      at: DRAFTED,
      by: BY,
    }),
  );

const SHELVES: { description: string; category: JobCategory; minutes?: number } = {
  description: 'Put up three shelves',
  category: 'shelving',
};
/** More than a day on site, which is checked before it goes (ruling 159). */
const TWO_DAYS_OF_SHELVES = { ...SHELVES, minutes: 960 };

/** Offered in place of `SHELVES`: the customer keeps one of the two. */
const FLOATING_SHELVES = {
  lineKey: 'line_2',
  insteadOf: 'line_1',
  description: 'Put up three floating shelves',
  category: 'shelving' as const,
  minutes: 150,
  materials: [],
  confidence: 0.9,
  assumptions: [],
};

const draftFor = (
  jobId: string,
  attemptKey: string,
  when: Date,
  work = SHELVES,
  options: (typeof FLOATING_SHELVES)[] = [],
) =>
  draftAgentQuote(
    t.db,
    business,
    {
      jobId,
      pricedForPartyId: null,
      lines: [
        {
          lineKey: 'line_1',
          minutes: 90,
          ...work,
          materials: [],
          confidence: 0.9,
          assumptions: [],
        },
        ...options,
      ],
      openQuestions: [{ question: 'Are the walls brick or plasterboard?', impact: 'medium', field: null }],
      explanation: 'Put up three shelves',
      flexDays: {},
      attemptKey,
      // So the writer leaves it standing for the sweep.
      awaitingAnswers: true,
    },
    when,
  );

/** A job whose draft was drafted at `when` and never went: it waited on a card for a handyman. */
async function stuckDraft(
  name: string,
  phone: string | null,
  when = DRAFTED,
  work = SHELVES,
  options: (typeof FLOATING_SHELVES)[] = [],
) {
  const customer = await seedFixtureCustomer(t.db, business, name);
  if (phone) await givePhone(customer, phone);
  const jobId = randomUUID();
  const card = (reason: 'nobody_to_offer' | 'offers_ran_out') =>
    at((scope) =>
      raiseException(scope, {
        key: exceptionKey.unassigned(jobId),
        kind: 'unassigned',
        reason,
        jobId,
        context: {},
        by: BY,
        at: when,
      }),
    );
  await at(async (scope) => {
    const objectiveId = randomUUID();
    await scope.tx.insert(schema.objectives).values({
      id: objectiveId,
      businessId: scope.businessId,
      title: 'Put up three shelves',
      requestedByPartyId: customer,
    });
    await appendEvent(scope, {
      type: 'objective.created',
      actor: BY,
      subjectId: objectiveId,
      payload: {},
      idempotencyKey: `unsent:objective:${objectiveId}`,
    });
    await scope.tx.insert(schema.jobs).values({
      id: jobId,
      businessId: scope.businessId,
      objectiveId,
      propertyId: business.propertyId,
      customerPartyId: customer,
      stage: 'quoted',
    });
    await appendEvent(scope, {
      type: 'job.created',
      actor: BY,
      subjectId: jobId,
      payload: { objectiveId, stage: 'quoted' },
      idempotencyKey: `unsent:job:${jobId}`,
      jobId,
    });
  });
  await card('nobody_to_offer');
  const { versionId, quoteId } = await draftFor(jobId, `unsent:${jobId}`, when, work, options);
  await card('offers_ran_out');
  return { jobId, quoteId, versionId, customer };
}

const watch = (now = NOW) => watchUnsentQuotes(t.db, business, { now });

let weekChanges = 0;
/** The one shelver's working week, on or off: off, a shelving job has no day to book. */
const shelverWorks = (isActive: boolean) => {
  // Each change is its own event, keyed by when it was made.
  const when = new Date(NOW.getTime() - HOUR + ++weekChanges * 1000);
  return at(async (scope) => {
    for (const dayOfWeek of [1, 2, 3, 4, 5, 6, 0])
      await setStandingDay(
        scope,
        {
          partyId: shelver,
          dayOfWeek,
          startTime: '09:00',
          endTime: '18:00',
          isActive: isActive && dayOfWeek >= 1 && dayOfWeek <= 5,
          by: BY,
        },
        when,
      );
  });
};

/** The unsent-quote cards Ben's queue shows for a job. */
const cardsFor = async (jobId: string) =>
  (await at((scope) => exceptionsQueue(scope, NOW))).items.flatMap((item) =>
    item.kind === 'held' && item.reason === 'quote_not_sent' && item.job?.jobId === jobId ? [item] : [],
  );

const queued = async (type: string, versionId: string) =>
  t.admin<{ dedupe_key: string }>(
    `select dedupe_key from queue.jobs where business_id = $1 and type = $2 and payload->>'versionId' = $3`,
    [business.businessId, type, versionId],
  );

const openCardsOf = (jobId: string) =>
  t.admin<{ reason: string }>(
    'select reason from exceptions where business_id = $1 and job_id = $2 and resolved_at is null',
    [business.businessId, jobId],
  );

const NOTHING = { retired: 0, sent: 0, raised: 0, cleared: 0 };

const versionRow = async (versionId: string) => {
  const [row] = await t.admin<{
    status: string;
    approved_by: string | null;
    declined_by: string | null;
    total_pence: number;
  }>(
    `select status, approved_by, declined_by, total_pence from quote_versions
      where business_id = $1 and id = $2`,
    [business.businessId, versionId],
  );
  return row!;
};

describe('a standing draft', () => {
  it('is sent by the sweep, with nobody asked, and its old cards closed', async () => {
    const job = await stuckDraft('Priya Sample', '+447700900841');
    const young = await stuckDraft('Noor Sample', '+447700900842', new Date(NOW.getTime() - 5 * 60_000));
    await watch();

    expect(await versionRow(job.versionId)).toMatchObject({
      status: 'approved',
      approved_by: PICKS_APPROVER,
    });
    expect(await queued('quote.send_link', job.versionId)).toHaveLength(1);
    expect(await openCardsOf(job.jobId)).toEqual([]);
    // Sold as an unsure scope is, since nobody had judged it.
    expect(await at((scope) => instantPriceOf(scope, job.jobId))).toMatchObject({
      instant: true,
      checkFirst: true,
    });
    // One only just drafted may still be going out on the desk's own turn.
    expect((await versionRow(young.versionId)).status).toBe('draft');
    await watch();
    expect(await queued('quote.send_link', job.versionId)).toHaveLength(1);
  });

  // Intent: HAO-1117, "every action of each rule is on the decision record": the watch runs outside the
  // queue, so the decision reader names what it wrote from its own events, with its skill and reason.
  it('is read from the decision record as the watch’s own action, on its job, with its skill and reason', async () => {
    const job = await stuckDraft('Dee Sample', '+447700900843');
    const other = await stuckDraft('Eli Sample', '+447700900844', new Date(NOW.getTime() - 5 * 60_000));
    await watch();
    const actions = await at((scope) =>
      readClockActions(scope, { from: new Date(0), to: new Date('2100-01-01T00:00:00Z') }),
    );
    const ofJob = actions.filter((action) => action.jobId === job.jobId);
    expect(ofJob.length).toBeGreaterThan(0);
    expect(new Set(ofJob.map((action) => [action.skill, action.reason].join(':')))).toEqual(
      new Set(['quoted:unsent_quote_watch']),
    );
    expect(ofJob.map((action) => action.type)).toEqual(
      expect.arrayContaining(['quote.instant_price_judged', 'quote.version_approved']),
    );
    // The draft the watch left alone has none.
    expect(actions.filter((action) => action.jobId === other.jobId)).toEqual([]);
  });

  it('does not count an approval the watch did not make as the watch’s, however late', async () => {
    const job = await stuckDraft('Gus Sample', '+447700900845');
    // Days after the draft, by the same approver but with no source: history from before the marker,
    // or a price sent by another caller, which stays unattributed.
    const approved = await at((scope) =>
      approveForPicks(scope, job.versionId, new Date(DRAFTED.getTime() + 72 * HOUR)),
    );
    expect(approved).toBe(true);
    const actions = await at((scope) =>
      readClockActions(scope, { from: new Date(0), to: new Date('2100-01-01T00:00:00Z') }),
    );
    expect(actions.filter((action) => action.jobId === job.jobId)).toEqual([]);
  });

  it('is sent when it was held for its check from before, closing that card as the system', async () => {
    const job = await stuckDraft('Nia Example', '+447700900822', DRAFTED, TWO_DAYS_OF_SHELVES);
    await holdAsBefore(t.db, business, job.versionId, DRAFTED);
    const key = exceptionKey.quoteReview(job.jobId);
    expect(await at((scope) => openException(scope, key))).toMatchObject({ reason: 'quote_review' });
    await watch();

    const version = (await at((scope) => loadQuoteVersion(scope, job.versionId)))!;
    expect(version).toMatchObject({ status: 'approved', approvedBy: PICKS_APPROVER });
    expect(reviewOf(version.pricing)?.releasedBy).toBeUndefined();
    const [closed] = await t.admin<{ resolved_by: string }>(
      'select resolved_by from exceptions where business_id = $1 and public_key = $2',
      [business.businessId, key],
    );
    expect(closed).toEqual({ resolved_by: RETIRED_CARDS_ACTOR });
  });

  // The founder's answer under the approved plan for quotes to send themselves (December 2026): a
  // tenant never gets a price, so one still on a tenant's own job stays the operator's.
  it('stays held, with its card, when a tenant would be the one sent the price', async () => {
    const tenant = { name: 'Tess Sample', phone: '+447700900853' };
    const job = await stuckDraft(tenant.name, tenant.phone);
    await at(async (scope) => {
      const writing = { by: BY, createdFrom: 'staff' as const };
      const { landlordId } = await addLandlord(scope, {
        ...writing,
        name: 'Lou Sample',
        phone: '+447700900854',
        kind: 'landlord',
      });
      // At the postcode the job is at, so the home is the one its customer rents.
      const [home] = await scope.tx
        .select({ postcode: schema.properties.postcode })
        .from(schema.properties)
        .where(
          and(
            eq(schema.properties.businessId, scope.businessId),
            eq(schema.properties.id, business.propertyId),
          ),
        );
      const address = `4 Test Road, Beeston, ${home!.postcode}`;
      await addHome(scope, { ...writing, landlordId, address, tenants: [tenant] });
    });
    await holdAsBefore(t.db, business, job.versionId, DRAFTED);

    await watch();

    expect((await versionRow(job.versionId)).status).toBe('draft');
    expect(await queued('quote.send_link', job.versionId)).toEqual([]);
    expect(await at((scope) => openException(scope, exceptionKey.quoteReview(job.jobId)))).toMatchObject({
      reason: 'quote_review',
    });
  });

  // The rule a new price already obeys: no customer is sent a page nobody can be booked from. Trade,
  // accreditation and area are each proved by `eligibleForJob`'s tests (picks-vetting.test.ts).
  it('raises no card while no handyman fits, asks for the customer to be told once, and sends once one does', async () => {
    const phone = '+447700900821';
    const job = await stuckDraft('Ola Fixture', phone, DRAFTED, {
      description: 'Tile the bathroom splashback',
      category: 'tiling',
    });
    await at((scope) =>
      raiseException(scope, {
        key: exceptionKey.quoteNotSent(job.versionId),
        kind: 'held',
        reason: 'quote_not_sent',
        jobId: job.jobId,
        context: { unsentQuote: { versionId: job.versionId, draftedAt: DRAFTED.toISOString() } },
        by: BY,
        at: DRAFTED,
      }),
    );
    await watch();
    await watch();
    expect(await openCardsOf(job.jobId)).toEqual([{ reason: 'offers_ran_out' }]);
    expect((await versionRow(job.versionId)).status).toBe('draft');
    expect(await queued('quote.tell_availability', job.versionId)).toHaveLength(1);

    const tiler = await addTestHandyman(t.db, business, { skills: ['tiling'], now: DRAFTED });
    await at((scope) =>
      vetHandyman(scope, { partyId: tiler, approved: true, insuredUntil: '2027-10-01', by: BY }, DRAFTED),
    );
    await watch();
    expect((await versionRow(job.versionId)).status).toBe('approved');
    expect(await queued('quote.send_link', job.versionId)).toHaveLength(1);
    expect(await openCardsOf(job.jobId)).toEqual([]);
  });
});

// Intent: HAO-876 plan card "recruit": count the jobs nobody could take, by sub-category and area.
describe('the jobs nobody could take', () => {
  it('counts a price left unsent for want of a handyman once, under its category and postcode district', async () => {
    const pia = await stuckDraft('Pia Fixture', '+447700900873', DRAFTED, {
      description: 'Mount a television',
      category: 'tv_mounting',
    });
    const [home] = await at((scope) =>
      scope.tx
        .select({ postcode: schema.properties.postcode })
        .from(schema.properties)
        .where(eq(schema.properties.id, business.propertyId)),
    );
    const district = home!.postcode!.trim().split(/\s+/)[0]!.toUpperCase();
    const rows = await at((scope) => jobsNobodyCouldTake(scope, NOW));
    expect(rows).toContainEqual({ subCategory: 'tv_mounting', area: district, jobs: 1, jobIds: [pia.jobId] });
    // The watch records the gap once; the week's count reads that record and links the job.
    await watch();
    const weekOf = () =>
      at((scope) =>
        allocationWeek(
          scope,
          { start: new Date(NOW.getTime() - 7 * 24 * HOUR), end: new Date(NOW.getTime() + HOUR) },
          NOW,
        ),
      );
    const counted = (week: Awaited<ReturnType<typeof weekOf>>) =>
      week.measures.find((m) => m.key === 'nobody_could_take');
    // Earlier drafts in this file are stuck too, so the count is read for this job: once, however often
    // the watch runs.
    const first = counted(await weekOf())!;
    expect(first.jobIds.filter((id) => id === pia.jobId)).toEqual([pia.jobId]);
    expect(first.value).toBe(first.jobIds.length);
    const tvRow = (await weekOf()).recruiting?.find(
      (row) => row.subCategory === 'tv_mounting' && row.area === district,
    );
    expect(tvRow?.jobIds).toContain(pia.jobId);
    // A handyman who covers it joins and the price goes out: the week still shows the gap.
    const mounter = await addTestHandyman(t.db, business, { skills: ['tv_mounting'], now: DRAFTED });
    await at((scope) =>
      vetHandyman(scope, { partyId: mounter, approved: true, insuredUntil: '2027-10-01', by: BY }, DRAFTED),
    );
    await watch();
    expect((await versionRow(pia.versionId)).status).toBe('approved');
    expect(counted(await weekOf())).toMatchObject({ value: first.value, jobIds: first.jobIds });
    // The shelver covers shelving, so those drafts are not on the list.
    expect(rows.some((row) => row.subCategory === 'shelving')).toBe(false);
  });
});

describe('a card the rules no longer raise', () => {
  // The approved plan for quotes to send themselves (December 2026): each part closes the open cards
  // its rule would not raise, lists them in Activity as closed by the system, and the founder's week
  // takes what they told.
  it('is closed by the sweep, listed in Activity, and what it told moves to the founder’s week', async () => {
    const job = await stuckDraft('Ines Sample', '+447700900849');
    await watch();
    await shelverWorks(false);
    await at(async (scope) => {
      const raise = (reason: 'check_first' | 'no_bookable_dates' | 'quote_economics', key: string) =>
        raiseException(scope, {
          key,
          kind: 'held',
          reason,
          jobId: job.jobId,
          context:
            reason === 'quote_economics'
              ? {
                  failures: ['contribution_floor'],
                  economics: { versionId: job.versionId, grandfathered: true },
                }
              : {},
          by: BY,
          at: NOW,
        });
      await raise('check_first', `check_first:${job.jobId}`);
      await raise('no_bookable_dates', exceptionKey.noBookableDates(job.versionId));
      await raise('quote_economics', `quote_economics:${job.versionId}`);
    });

    expect(await watch()).toMatchObject({ retired: 3 });

    expect(await openCardsOf(job.jobId)).toEqual([]);
    const activity = await at(async (scope) => DeskHomeView.parse(await deskHome(scope, NOW)));
    expect(
      activity.done.filter((row) => row.kind === 'card_retired' && row.jobId === job.jobId).length,
    ).toBeGreaterThanOrEqual(3);
    const founder = await at((scope) => founderView(scope, NOW));
    expect(founder.honouredBelowFloor.map((row) => row.job.jobId)).toEqual([job.jobId]);
    expect(
      founder.waitingForHandyman.filter((row) => row.job.jobId === job.jobId).map((row) => row.why),
    ).toEqual(['no_days']);
    await shelverWorks(true);
  });
});

/** A desk turn held for Ben, saved so the file raises its card. */
async function heldForBen(reason: string) {
  const { file } = openConversation(
    { personId: business.parties.customer, text: 'Can someone put up some shelves?' },
    { newId: () => randomUUID() },
  );
  return at(async (scope) => {
    const stored = await createCaseFile(scope, {
      file,
      conversationId: business.conversationId,
      partyId: business.parties.customer,
      jobId: null,
      by: BY,
    });
    const held = holdItem(file, {
      approver: { kind: 'human', id: 'ben' },
      asked: 'Can someone put up some shelves?',
      reason,
      missing: missingFor('lead_turn_failed'),
    });
    if (!held.ok) throw new Error(held.reason);
    await saveCaseFile(scope, stored, { by: BY, now: NOW });
    const card = (await listOpenExceptions(scope)).find(
      (row) => row.kind === 'held' && row.context.recovery?.itemId === held.value.id,
    );
    return card!.key;
  });
}

describe('a card for the hold on a draft that waited for answers', () => {
  // The approved plan for quotes to send themselves (December 2026): the draft goes to AI approval, so
  // the sweep releases that hold; any other held turn stays Ben's.
  it('is closed by the sweep, which leaves every other held turn on Ben’s queue', async () => {
    const waited = await heldForBen('the draft waits on questions the gate does not reopen');
    const other = await heldForBen('the ready draft is uncovered; come back to the customer');

    expect(await watch()).toMatchObject({ retired: 1 });

    expect(await at((scope) => openException(scope, waited))).toBeNull();
    expect(await at((scope) => openException(scope, other))).not.toBeNull();
  });
});

describe('a sent quote with no day to book', () => {
  // The approved plan for quotes to send themselves (December 2026): "When no handyman fits, or no day
  // is free, the desk tells the customer and re-checks as handymen join."
  it('is re-read by the sweep: the customer is told, and told once more when a day opens', async () => {
    const job = await stuckDraft('Noor Sample', '+447700900852');
    await watch();
    await shelverWorks(false);
    // As the customer's page records it.
    await at((scope) =>
      noteBookableDates(scope, {
        jobId: job.jobId,
        versionId: job.versionId,
        hasDates: false,
        by: BY,
        at: NOW,
      }),
    );
    const told = async () =>
      (await queued('quote.tell_availability', job.versionId)).map((row) => row.dedupe_key.split(':')[1]);
    const waiting = async () =>
      (await at((scope) => founderView(scope, NOW))).waitingForHandyman
        .filter((row) => row.job.jobId === job.jobId)
        .map((row) => row.why);

    await watch();
    await watch();
    expect(await told()).toEqual(['no_day']);
    expect(await waiting()).toEqual(['no_days']);

    await shelverWorks(true);
    await watch();
    await watch();
    expect((await told()).sort()).toEqual(['day_open', 'no_day']);
    expect(await waiting()).toEqual([]);
    // The date the sweep re-read and reopened is its own action on the decision record, from its event.
    const actions = await at((scope) =>
      readClockActions(scope, { from: new Date(0), to: new Date('2100-01-01T00:00:00Z') }),
    );
    expect(
      actions
        .filter((action) => action.jobId === job.jobId && action.type === 'quote.dates_found')
        .map((action) => [action.skill, action.reason]),
    ).toEqual([['quoted', 'unsent_quote_watch']]);
  });
});

describe('a quote the sweep cannot move', () => {
  it('reaches Ben’s queue once it has stood two days, and nothing is sent', async () => {
    const old = await stuckDraft('Priya Sample', null);
    const young = await stuckDraft(
      'Noor Sample',
      null,
      new Date(NOW.getTime() - (QUOTE_UNSENT_AFTER_HOURS - 1) * HOUR),
    );
    await watch();
    expect(await watch()).toEqual(NOTHING);

    const cards = await cardsFor(old.jobId);
    expect(cards).toHaveLength(1);
    const stored = await versionRow(old.versionId);
    expect(cards[0]!.unsentQuote).toMatchObject({
      draftedAt: DRAFTED.toISOString(),
      state: 'no_address',
      totalPence: stored.total_pence,
      lines: [{ description: 'Put up three shelves' }],
      openQuestions: ['Are the walls brick or plasterboard?'],
    });
    expect(await cardsFor(young.jobId)).toEqual([]);
    expect(stored.status).toBe('draft');
    expect(await queued('quote.send_link', old.versionId)).toEqual([]);
  });

  // Review of the either-or change: sending the quote sends the option too, so his card lists it.
  it('lists an either-or option after the lines, named as one with its own price', async () => {
    const job = await stuckDraft('Omar Sample', null, DRAFTED, SHELVES, [FLOATING_SHELVES]);
    await watch();
    const [card] = await cardsFor(job.jobId);
    const priced = await t.admin<{ line_key: string; line_pence: number }>(
      `select line_key, labour_pence + materials_pence + adjustment_pence as line_pence from quote_lines
        where business_id = $1 and quote_version_id = $2 order by line_key`,
      [business.businessId, job.versionId],
    );
    expect(priced.map((line) => line.line_key)).toEqual(['line_1', 'line_2']);
    expect(card!.unsentQuote!.lines).toEqual([
      { description: 'Put up three shelves', pence: priced[0]!.line_pence },
      { description: 'Or: Put up three floating shelves', pence: priced[1]!.line_pence },
    ]);
    expect(card!.unsentQuote!.totalPence).toBe((await versionRow(job.versionId)).total_pence);
  });

  it('goes to the customer once when Ben sends it, as a price they can book', async () => {
    const job = await stuckDraft('Tom Example', null);
    await watch();
    const [card] = await cardsFor(job.jobId);
    await givePhone(job.customer, '+447700900813');
    expect(await decide(card!.id, 'sent')).toEqual({ id: card!.id, outcome: 'resolved' });
    // The queued send shares the message's key at the gate.
    await retryApprovedQuoteLink(t.db, business, { ...delivery(), now: NOW, ...job });

    expect(sentTo('+447700900813')).toHaveLength(1);
    expect(sentTo('+447700900813')[0]!.body).toContain('https://quotes.example.invalid/q/');
    expect((await versionRow(job.versionId)).status).toBe('approved');
    expect((await at((scope) => instantPriceOf(scope, job.jobId))).instant).toBe(true);
    expect(await cardsFor(job.jobId)).toEqual([]);
    expect(await at((scope) => openException(scope, exceptionKey.unassigned(job.jobId)))).toBeNull();
    expect(await watch()).toEqual(NOTHING);
  });

  // Desk rulebook Q15: Handy's own price waits a few minutes before it goes; Ben's Send is his own
  // press, and goes when he makes it.
  it('goes at once when Ben sends it, past the few minutes Handy’s own price waits', async () => {
    const phone = '+447700900833';
    const job = await stuckDraft('Ruth Example', null);
    await watch();
    const [card] = await cardsFor(job.jobId);
    await givePhone(job.customer, phone);
    const sendWait = (wait: QuoteSendWait) =>
      at((scope) => setQuotingSetting(scope, 'quoting.send_wait', wait, BY));
    await sendWait(DEFAULT_QUOTE_SEND_WAIT);
    try {
      expect(await decide(card!.id, 'sent')).toEqual({ id: card!.id, outcome: 'resolved' });
    } finally {
      await sendWait({ minMinutes: 0, maxMinutes: 0 });
    }
    expect(sentTo(phone)).toHaveLength(1);
    expect(sentTo(phone)[0]!.body).toContain('https://quotes.example.invalid/q/');
  });

  // Ruling 159: Ben checks the price first, then the link goes out. His Send is that check.
  it('goes when Ben sends a big job that was never checked, passed in his name', async () => {
    const phone = '+447700900823';
    const job = await stuckDraft('Femi Sample', null, DRAFTED, TWO_DAYS_OF_SHELVES);
    await watch();
    const [card] = await cardsFor(job.jobId);
    await givePhone(job.customer, phone);
    expect(await decide(card!.id, 'sent')).toEqual({ id: card!.id, outcome: 'resolved' });

    expect(sentTo(phone)).toHaveLength(1);
    const version = (await at((scope) => loadQuoteVersion(scope, job.versionId)))!;
    expect(version).toMatchObject({ status: 'approved', approvedBy: PICKS_APPROVER });
    expect(reviewOf(version.pricing)).toMatchObject({
      reasons: expect.arrayContaining(['two_days']),
      releasedBy: partyActor(business.parties.operator),
    });
    expect(await at((scope) => openException(scope, exceptionKey.quoteReview(job.jobId)))).toBeNull();
    expect(await cardsFor(job.jobId)).toEqual([]);
  });

  it('is closed on Ben’s word with nothing sent, and does not come back', async () => {
    const job = await stuckDraft('Aisha Fixture', null);
    await watch();
    const [card] = await cardsFor(job.jobId);
    expect(await decide(card!.id, 'declined')).toEqual({ id: card!.id, outcome: 'resolved' });
    await givePhone(job.customer, '+447700900814');
    await watch(new Date(NOW.getTime() + 72 * HOUR));

    expect(await versionRow(job.versionId)).toMatchObject({
      status: 'declined',
      declined_by: `party:${business.parties.operator}`,
    });
    expect(sentTo('+447700900814')).toEqual([]);
    expect(await cardsFor(job.jobId)).toEqual([]);
    expect(await at((scope) => openException(scope, exceptionKey.unassigned(job.jobId)))).toBeNull();
    const [stands] = await at((scope) =>
      scope.tx
        .select({ stage: schema.jobs.stage, closedAt: schema.jobs.closedAt })
        .from(schema.jobs)
        .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, job.jobId))),
    );
    expect(stands).toEqual({ stage: 'quoted', closedAt: null });
  });

  it('cannot be sent once the work has changed, and can still be closed', async () => {
    const job = await stuckDraft('Sam Example', null);
    await watch();
    await at(async (scope) => {
      await scope.tx
        .update(schema.jobs)
        .set({ scopeVersion: 2 })
        .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, job.jobId)));
      await appendEvent(scope, {
        type: 'job.enquiry_projected',
        actor: BY,
        subjectId: job.jobId,
        payload: { scopeVersion: 2 },
        idempotencyKey: `unsent:scope:${job.jobId}`,
        jobId: job.jobId,
      });
    });
    const [card] = await cardsFor(job.jobId);
    expect(card!.unsentQuote?.state).toBe('work_changed');
    await expect(decide(card!.id, 'sent')).rejects.toMatchObject({ status: 400 });
    expect((await versionRow(job.versionId)).status).toBe('draft');
    expect(sentTo('+447700900815')).toEqual([]);

    await decide(card!.id, 'declined');
    expect((await versionRow(job.versionId)).status).toBe('declined');
  });

  it('waits for a phone number or email address before it can be sent', async () => {
    const job = await stuckDraft('Lee Sample', null);
    await watch();
    const [card] = await cardsFor(job.jobId);
    expect(card!.unsentQuote?.state).toBe('no_address');
    await expect(decide(card!.id, 'sent')).rejects.toMatchObject({ status: 400 });
    expect((await versionRow(job.versionId)).status).toBe('draft');

    await givePhone(job.customer, '+447700900816');
    await decide(card!.id, 'sent');
    expect(sentTo('+447700900816')).toHaveLength(1);
  });

  it('stays on Ben’s queue until its link has reached the customer', async () => {
    const phone = '+447700900819';
    const job = await stuckDraft('Jo Example', null);
    await watch();
    const [card] = await cardsFor(job.jobId);
    await givePhone(job.customer, phone);
    await expect(decide(card!.id, 'sent', providerDownFor(phone))).rejects.toMatchObject({
      status: 502,
      code: 'send_failed',
    });
    expect((await cardsFor(job.jobId))[0]?.unsentQuote?.state).toBe('not_gone');
    expect(sentTo(phone)).toEqual([]);

    expect(await decide(card!.id, 'sent')).toEqual({ id: card!.id, outcome: 'resolved' });
    expect(sentTo(phone)).toHaveLength(1);
    expect(await cardsFor(job.jobId)).toEqual([]);
  });

  // Intent: a later Send makes a fresh try once whatever refused the first one is gone.
  it('goes on a later press once what refused it has gone', async () => {
    const phone = '+447700900825';
    const job = await stuckDraft('Ada Example', null);
    // With a phone before the sweep, it would approve and queue the link itself and raise no card.
    await watch();
    const [card] = await cardsFor(job.jobId);
    const identifierId = await givePhone(job.customer, phone);
    const stop = await at((scope) =>
      recordOptOut(scope, { identifierId, partyId: job.customer, scope: 'all', by: BY }),
    );
    // Refused while the customer's stop stands, and still Ben's to send.
    for (let press = 0; press < 2; press++) {
      await expect(decide(card!.id, 'sent')).rejects.toMatchObject({ status: 502, code: 'send_failed' });
      expect((await cardsFor(job.jobId))[0]?.unsentQuote?.state).toBe('not_gone');
    }
    expect(sentTo(phone)).toEqual([]);

    await at((scope) => liftOptOut(scope, { consentId: stop.consentId, by: BY }));
    expect(await decide(card!.id, 'sent')).toEqual({ id: card!.id, outcome: 'resolved' });
    expect(sentTo(phone)).toHaveLength(1);
    expect(sentTo(phone)[0]!.body).toContain('https://quotes.example.invalid/q/');
    expect(await cardsFor(job.jobId)).toEqual([]);
  });

  it('can only be closed once every try to send it has failed', async () => {
    const phone = '+447700900820';
    const job = await stuckDraft('Max Sample', null);
    await watch();
    const [card] = await cardsFor(job.jobId);
    await givePhone(job.customer, phone);
    const down = providerDownFor(phone);
    // One press for each keyed try, then the press that finds none left.
    for (let press = 0; press <= QUOTE_LINK_PRESSED_SLOTS; press++)
      await expect(decide(card!.id, 'sent', down)).rejects.toMatchObject({ status: 502 });
    expect((await cardsFor(job.jobId))[0]?.unsentQuote?.state).toBe('undeliverable');
    await expect(decide(card!.id, 'sent')).rejects.toMatchObject({ status: 400 });
    expect(sentTo(phone)).toEqual([]);

    await decide(card!.id, 'declined');
    expect(await cardsFor(job.jobId)).toEqual([]);
  });

  it('leaves Ben’s queue when a newer draft replaces it', async () => {
    const job = await stuckDraft('Kim Example', null);
    await watch();
    const [card] = await cardsFor(job.jobId);
    // The newer draft is too young for the sweep, so the old card is all that can clear.
    await draftFor(job.jobId, `unsent:again:${job.jobId}`, NOW);
    expect(await watch()).toEqual({ ...NOTHING, cleared: 1 });
    expect(await at((scope) => openException(scope, card!.id))).toBeNull();
    expect(await cardsFor(job.jobId)).toEqual([]);
  });

  // The captain, 3 Dec 2026: only Handy's AI or Ben prices. A draft left from when a handyman was
  // asked to approve it is Ben's.
  it('is approved in Ben’s name when a handyman holds the job', async () => {
    const job = await stuckDraft('Ana Sample', null);
    await at(async (scope) => {
      const id = randomUUID();
      await scope.tx.insert(schema.assignments).values({
        id,
        businessId: scope.businessId,
        jobId: job.jobId,
        contractorPartyId: business.parties.contractor,
        role: 'lead',
      });
      await appendEvent(scope, {
        type: 'assignment.made',
        actor: BY,
        subjectId: id,
        payload: { jobId: job.jobId, contractorPartyId: business.parties.contractor, role: 'lead' },
        jobId: job.jobId,
        idempotencyKey: `unsent:assignment:${id}`,
      });
    });
    await watch();
    const [card] = await cardsFor(job.jobId);
    await givePhone(job.customer, '+447700900818');
    await decide(card!.id, 'sent');

    // The approval writes a successor that pays whoever holds the job.
    const [standing] = await t.admin<{ id: string }>(
      'select id from quote_versions where business_id = $1 and quote_id = $2 order by version_no desc limit 1',
      [business.businessId, job.quoteId],
    );
    expect(await versionRow(standing!.id)).toMatchObject({
      status: 'approved',
      approved_by: `party:${business.parties.operator}`,
    });
    expect(sentTo('+447700900818')).toHaveLength(1);
  });
});
