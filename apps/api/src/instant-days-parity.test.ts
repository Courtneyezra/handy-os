/**
 * Handy's price (customer picks) is booked only on a day the page offered, and every day the page
 * offered can be booked: the page's dates and the instant checkout's accepted days are one set, both
 * read through the one resolver. On 25 Nov 2026 a customer was shown a week of days the diary did not
 * have, chose how to pay, and could book none of them (no checkout was ever opened).
 *
 * The desk says when the page's job can start from `instantPageStart` (30 Nov 2026): so the day the
 * desk names is the first the page offers, or none when the page has none. The quote message that takes
 * her the link reads the same first day, so it names that day, or says there are no dates online, as the
 * page does, and never says the job is done within a span of days. Where the page has no day to pick
 * but sells Priority, or today at its price, the message says that is what it books. On an either-or quote the days, and
 * the parts of them, follow the way she picks.
 * Invented people, Ofcom drama-range numbers and fixture data only.
 */
import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { quoteMessageComposer } from '@handy-os/agents';
import { FakeModelClient } from '@handy-os/agents/testing';
import {
  QuoteChoicePrice,
  QuotePageView,
  QuotePicksView,
  QUOTE_PAGE_ROUTES,
  systemActor,
} from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { createStubAuthProvider } from '@handy-os/identity';
import { createFakeProviders } from '@handy-os/comms/testing';
import { createFakeDocumentStore, createFakePaymentProvider } from '@handy-os/money';
import { instantPageStart, instantPageWhen, vetHandyman } from '@handy-os/orchestration';
import { addTestHandyman } from '@handy-os/orchestration/testing';
import { approveForPicks, deliverApprovedQuote, judgeInstantPrice, loadQuoteForJob } from '@handy-os/quoting';
import { addDays, setTypedDay, ukDay } from '@handy-os/scheduling';
import { createApp } from './app';
import { seedQuoteFixture } from './quote-fixtures';

/** A Wednesday: the diary below works weekdays, so the weekends in the next three weeks are gaps. */
const NOW = new Date('2026-10-07T10:00:00Z');
const ORIGIN = 'https://api.example.invalid';
const BY = systemActor('instant-days-test');
const BEESTON = { latitude: 52.9254, longitude: -1.2155 };
/** Past the page's last day (or three weeks, with none), so days it does not offer are tried too. */
const TRIED_BEYOND = 7;

let t: TestDatabase;
let seeded: SeededBusinesses;
let checkouts: () => Promise<number>;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  checkouts = async () =>
    (
      await t.admin<{ count: number }>(
        'select count(*)::int as count from checkouts where business_id = $1',
        [seeded.first.businessId],
      )
    )[0]!.count;
  // The job is in Beeston.
  await withBusiness(t.db, seeded.first, async (scope) => {
    await scope.tx
      .update(schema.properties)
      .set({ latitude: BEESTON.latitude, longitude: BEESTON.longitude, locationSource: 'postcode' })
      .where(
        and(
          eq(schema.properties.businessId, scope.businessId),
          eq(schema.properties.id, seeded.first.propertyId),
        ),
      );
    await appendEvent(scope, {
      type: 'property.address_recorded',
      actor: BY,
      subjectId: seeded.first.propertyId,
      payload: {},
      idempotencyKey: `instant-days:property:${seeded.first.propertyId}`,
    });
  });
}, 120_000);
afterAll(() => t.close());

const payments = createFakePaymentProvider({ now: () => NOW });
const providers = createFakeProviders();
const api = () =>
  createApp({
    auth: {
      db: t.db,
      provider: createStubAuthProvider({}),
      clerkWebhookSigningSecret: null,
      now: () => NOW,
    },
    quotePage: {
      payments,
      documents: createFakeDocumentStore(),
      notices: { providers, now: () => NOW },
      paymentWebhookSecretFor: () => 'instant_days_test_secret',
      publicBaseUrl: ORIGIN,
      webBaseUrl: 'https://app.example.invalid',
    },
  });

/** An approved, insured handyman in Beeston with these skills, working these weekdays. */
async function handyman(name: string, skills: string[], days: number[]): Promise<string> {
  const partyId = await addTestHandyman(t.db, seeded.first, {
    skills,
    base: BEESTON,
    radiusMiles: 10,
    days,
    now: NOW,
    displayName: name,
  });
  await withBusiness(t.db, seeded.first, (scope) =>
    vetHandyman(scope, { partyId, approved: true, insuredUntil: '2027-11-01', by: BY }, NOW),
  );
  return partyId;
}

/** Each quote's job, by its link's token. */
const tokens = new Map<string, string>();

/**
 * A quote nobody holds, sold at Handy's price; `skill` names the trade its one task needs. `tiers`
 * drafts it as the quote agent does, with the date tiers from config (Priority among them) and no
 * route day suggested, since nobody holds the job. `twoWays` makes the door of that draft either-or,
 * with a tap long enough that the counted lines come to a half day exactly (240 minutes) and the
 * other way of the door takes 15 minutes more.
 */
async function instantQuote(title: string, skill?: string, tiers = false, twoWays = false): Promise<string> {
  const fixture = await seedQuoteFixture(t.db, seeded.first, {
    handyman: '',
    lead: false,
    title,
    ...(twoWays ? { tapMinutes: 105 } : {}),
    ...(tiers
      ? { choice: { explanation: 'Three small jobs in one visit.', now: NOW, doorOption: twoWays } }
      : {}),
  });
  await withBusiness(t.db, seeded.first, async (scope) => {
    if (skill) {
      const taskId = randomUUID();
      await scope.tx.insert(schema.tasks).values({
        id: taskId,
        businessId: scope.businessId,
        jobId: fixture.jobId,
        title,
        requiredSkills: [skill],
        requiredAccreditations: [],
        capability: 'human',
        estimatedMinutes: 90,
      });
      await appendEvent(scope, {
        type: 'task.created',
        actor: BY,
        subjectId: taskId,
        payload: { jobId: fixture.jobId },
        idempotencyKey: `instant-days:task:${taskId}`,
        jobId: fixture.jobId,
      });
    }
    await judgeInstantPrice(scope, {
      quoteId: fixture.quoteId,
      jobId: fixture.jobId,
      scopeVersion: 1,
      modelConfident: true,
      note: null,
      lineConfidences: tiers ? [0.95, 0.95, 0.95] : [0.95, 0.95],
      openQuestionImpacts: [],
      by: BY,
      attemptKey: `instant-days:${fixture.jobId}`,
      now: NOW,
    });
  });
  tokens.set(fixture.token, fixture.jobId);
  return fixture.token;
}

/** The page's days, then every day the instant checkout accepts, tried one by one as she would. */
async function offeredAndAccepted(token: string) {
  const app = api();
  const path = (route: string) => ORIGIN + route.replace(':token', token);
  const page = QuotePageView.parse(await (await app.fetch(new Request(path(QUOTE_PAGE_ROUTES.view)))).json());
  expect(page.state).toBe('open');
  const offered = page.dates.map((date) => date.day);
  const accepted: string[] = [];
  const refusals = new Set<string>();
  const until = addDays(offered.at(-1) ?? addDays(ukDay(NOW), 14), TRIED_BEYOND);
  for (let day = addDays(ukDay(NOW), 1); day <= until; day = addDays(day, 1)) {
    const slot = page.dates.find((date) => date.day === day)?.slots[0] ?? 'am';
    const response = await app.fetch(
      new Request(path(QUOTE_PAGE_ROUTES.bookInstant), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          day,
          slot,
          paymentOption: 'deposit_then_balance',
          startWithinCancellationPeriod: true,
        }),
      }),
    );
    if (response.status === 200) {
      accepted.push(day);
      // She changes her mind: the payment is withdrawn, so the next day can be tried afresh.
      const cancelled = await app.fetch(new Request(path(QUOTE_PAGE_ROUTES.cancel), { method: 'POST' }));
      expect(cancelled.status).toBe(200);
    } else refusals.add(`${response.status} ${((await response.json()) as { error: string }).error}`);
  }
  return { offered, accepted, refusals: [...refusals] };
}

describe('Handy’s price on the quote page', () => {
  it('offers exactly the days its checkout accepts: weekdays, not the weekends the diary has off', async () => {
    await handyman('Ravi Weekday', ['plumbing', 'shelving'], [1, 2, 3, 4, 5]);
    const { offered, accepted, refusals } = await offeredAndAccepted(await instantQuote('Weekday job'));
    expect(offered.length).toBeGreaterThan(0);
    expect(accepted).toEqual(offered);
    // A day the page does not offer is refused as unavailable, never booked.
    expect(refusals).toEqual(['409 slot_unavailable']);
    const weekend = (day: string) => [0, 6].includes(new Date(`${day}T12:00:00Z`).getUTCDay());
    expect(offered.filter(weekend)).toEqual([]);
  });

  it('offers no day when no eligible handyman’s diary has one, and books none', async () => {
    // Sam is the only gas fitter, and keeps no working days.
    await handyman('Sam Noday', ['gas_fitting'], []);
    const before = await checkouts();
    const { offered, accepted, refusals } = await offeredAndAccepted(
      await instantQuote('Gas job', 'gas_fitting'),
    );
    expect(offered).toEqual([]);
    expect(accepted).toEqual([]);
    expect(refusals).toEqual(['409 slot_unavailable']);
    expect(await checkouts()).toBe(before);
  });
});

/** The page as it opens on her link. */
async function pageOf(token: string) {
  const route = ORIGIN + QUOTE_PAGE_ROUTES.view.replace(':token', token);
  return QuotePageView.parse(await (await api().fetch(new Request(route))).json());
}

/** When the desk says the page's job can start, read from the version the link stands on. */
async function deskStart(token: string) {
  const jobId = tokens.get(token)!;
  return withBusiness(t.db, seeded.first, async (scope) => {
    const version = (await loadQuoteForJob(scope, jobId))!.current!;
    return instantPageStart(scope, jobId, version, NOW);
  });
}

/**
 * When the job can be done, as the quote message's writer is handed it while her link goes: the
 * version approved as customer picks approves it, then sent through the one delivery path.
 */
async function messageWhen(token: string): Promise<unknown> {
  const jobId = tokens.get(token)!;
  const { quoteId, versionId } = await withBusiness(t.db, seeded.first, async (scope) => {
    const quote = (await loadQuoteForJob(scope, jobId))!;
    expect(await approveForPicks(scope, quote.current!.id, NOW)).toBe(true);
    return { quoteId: quote.quoteId, versionId: quote.current!.id };
  });
  let when: unknown;
  const client = new FakeModelClient({
    composer: (call) => {
      when = JSON.parse(call.user).when;
      return { message: '' };
    },
  });
  await deliverApprovedQuote(t.db, seeded.first, {
    providers,
    publicSiteOrigin: 'https://app.example.invalid',
    now: NOW,
    jobId,
    quoteId,
    versionId,
    compose: quoteMessageComposer(client),
    pageStart: instantPageWhen,
  });
  return when;
}

/** Handy's price as her link books it: its days, Priority and today. */
async function picksOf(token: string) {
  const route = ORIGIN + QUOTE_PAGE_ROUTES.picks.replace(':token', token);
  return QuotePicksView.parse(await (await api().fetch(new Request(route))).json());
}

/** A handyman with no standing week, free on these days only. */
async function handymanOn(name: string, skills: string[], days: string[]): Promise<void> {
  const partyId = await handyman(name, skills, []);
  for (const day of days)
    await withBusiness(t.db, seeded.first, (scope) =>
      setTypedDay(
        scope,
        { partyId, day, isAvailable: true, startTime: '09:00', endTime: '18:00', by: BY },
        NOW,
      ),
    );
}

/** The days the page's calendar offers: Flex's and Pick a Day's where it has date tiers, else its dates. */
const calendarOf = (page: QuotePageView): string[] => {
  const tiers = page.quote?.dateTiers ?? [];
  const days = tiers.length
    ? tiers.filter((tier) => tier.tier === 'flex' || tier.tier === 'pick_a_day').flatMap((tier) => tier.days)
    : page.dates;
  return days.map((date) => date.day).sort();
};

describe('what the desk and the quote message say of the page’s first day', () => {
  it('is the page’s first day, which the message names even when it is tomorrow', async () => {
    await handyman('Ola Weekday', ['tiling'], [1, 2, 3, 4, 5]);
    const token = await instantQuote('Tiling job', 'tiling');
    const page = await pageOf(token);
    expect(calendarOf(page)[0]).toBe('2026-10-08');
    expect(await deskStart(token)).toEqual({ day: '2026-10-08' });
    expect(await messageWhen(token)).toBe('earliest start Thu 8 Oct');
  });

  it('is the page’s first day when that is past a week', async () => {
    // Kofi keeps no standing week and works one day, twelve days out: the page's only day.
    const partyId = await handyman('Kofi Later', ['roofing'], []);
    await withBusiness(t.db, seeded.first, (scope) =>
      setTypedDay(
        scope,
        { partyId, day: '2026-10-19', isAvailable: true, startTime: '09:00', endTime: '17:00', by: BY },
        NOW,
      ),
    );
    const token = await instantQuote('Roofing job', 'roofing');
    expect(calendarOf(await pageOf(token))).toEqual(['2026-10-19']);
    expect(await deskStart(token)).toEqual({ day: '2026-10-19' });
    expect(await messageWhen(token)).toBe('earliest start Mon 19 Oct');
  });

  it('is none where the page offers no day', async () => {
    await handyman('Ade Noday', ['plastering'], []);
    const token = await instantQuote('Plastering job', 'plastering');
    expect(calendarOf(await pageOf(token))).toEqual([]);
    expect(await deskStart(token)).toBeNull();
    expect(await messageWhen(token)).toBe('no dates online yet');
  });

  it('skips the days Priority keeps, which the page’s calendar does not offer', async () => {
    // Priority's reach is tomorrow and the day after (Thursday 8 and Friday 9 October): Pick a Day's
    // days, the calendar's, begin on the Monday after them. Bea also does the draft's own trades: its
    // price is written before the glazing task lands, so its lines are what the job needs then.
    await handyman('Bea Weekday', ['glazing', 'plumbing', 'shelving', 'door_fitting'], [1, 2, 3, 4, 5]);
    const token = await instantQuote('Glazing job', 'glazing', true);
    const page = await pageOf(token);
    expect(page.dates[0]?.day).toBe('2026-10-08');
    expect(calendarOf(page)[0]).toBe('2026-10-12');
    expect(await deskStart(token)).toEqual({ day: '2026-10-12' });
  });

  // Exception 12e9e3d0, 9 Dec 2026: a page sold Priority on its only two days while the quote message
  // said there were no dates online.
  it('is Priority where the page’s only days are Priority’s, which the message says it books', async () => {
    // Lin works Thursday 8 and Friday 9 October only: Priority's reach, so Pick a Day offers neither.
    await handymanOn(
      'Lin Twoday',
      ['guttering', 'plumbing', 'shelving', 'door_fitting'],
      ['2026-10-08', '2026-10-09'],
    );
    const token = await instantQuote('Guttering job', 'guttering', true);
    expect(calendarOf(await pageOf(token))).toEqual([]);
    expect((await picksOf(token)).instant?.priority?.through).toBe('2026-10-09');
    expect(await deskStart(token)).toBeNull();
    expect(await messageWhen(token)).toBe('no day to pick yet, Priority only');
  });

  it('is today where the page books only today, at the Priority price, which the message says', async () => {
    // Joy works today, Wednesday 7 October, only: nothing in Priority's reach or past it.
    await handymanOn('Joy Today', ['fencing', 'plumbing', 'shelving', 'door_fitting'], ['2026-10-07']);
    const token = await instantQuote('Fencing job', 'fencing', true);
    const picks = await picksOf(token);
    expect(calendarOf(await pageOf(token))).toEqual([]);
    expect(picks.instant?.priority).toBeNull();
    expect(picks.instant?.today?.day).toBe('2026-10-07');
    expect(await deskStart(token)).toBeNull();
    expect(await messageWhen(token)).toBe('no day to pick yet, today only at the Priority price');
  });
});

describe('Handy’s price on an either-or quote', () => {
  const post = (url: string, body: unknown) =>
    api().fetch(
      new Request(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
    );

  it.each([
    // The tap's part is ours, so its materials trip is 30 more minutes, stopping at a half day's end.
    { way: 'longer', passedOver: 'line_3', parts: ['full_day'], minutes: 285 },
    { way: 'shorter', passedOver: 'line_4', parts: ['am', 'pm'], minutes: 240 },
  ])(
    'offers for the $way way only days and parts of day its checkout books',
    async ({ way, passedOver, parts, minutes }) => {
      await handyman(`Nia ${way}`, ['plumbing', 'shelving', 'door_fitting'], [1, 2, 3, 4, 5]);
      const token = await instantQuote(`Two-way door, ${way}`, undefined, true, true);
      const path = (route: string) => ORIGIN + route.replace(':token', token);
      const declined = [passedOver];
      // The page reads the days again for the way she picks.
      const response = await post(path(QUOTE_PAGE_ROUTES.price), { tier: 'pick_a_day', declined });
      const priced = QuoteChoicePrice.parse(await response.json());
      const days = priced.dateTiers!.find((tier) => tier.tier === 'pick_a_day')!.days.map((d) => d.day);
      expect(days.length).toBeGreaterThan(0);

      for (const day of days) {
        const offered = priced.dates!.find((date) => date.day === day)!.slots;
        expect(offered).toEqual(parts);
        for (const slot of offered) {
          const booked = await post(path(QUOTE_PAGE_ROUTES.bookInstant), {
            day,
            slot,
            tier: 'pick_a_day',
            declined,
            paymentOption: 'deposit_then_balance',
            startWithinCancellationPeriod: true,
          });
          expect([day, slot, booked.status]).toEqual([day, slot, 200]);
          const claims = await t.admin<{ slot: string; minutes: number }>(
            `select slot, minutes from job_claims
              where business_id = $1 and job_id = $2 and status = 'awaiting_payment'`,
            [seeded.first.businessId, tokens.get(token)!],
          );
          expect(claims).toEqual([{ slot, minutes }]);
          // She changes her mind: the payment is withdrawn, so the next can be tried afresh.
          expect(
            (await api().fetch(new Request(path(QUOTE_PAGE_ROUTES.cancel), { method: 'POST' }))).status,
          ).toBe(200);
        }
      }
    },
    120_000,
  );
});
