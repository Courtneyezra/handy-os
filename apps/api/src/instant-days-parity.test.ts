/**
 * Handy's price (customer picks) is booked only on a day the page offered, and every day the page
 * offered can be booked: the page's dates and the instant checkout's accepted days are one set, both
 * read through the one resolver. On 25 Nov 2026 a customer was shown a week of days the diary did not
 * have, chose how to pay, and could book none of them (no checkout was ever opened). Invented people,
 * Ofcom drama-range numbers and fixture data only.
 */
import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { QuotePageView, QUOTE_PAGE_ROUTES, systemActor } from '@handy-os/contracts';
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
import { vetHandyman } from '@handy-os/orchestration';
import { addTestHandyman } from '@handy-os/orchestration/testing';
import { judgeInstantPrice } from '@handy-os/quoting';
import { addDays, ukDay } from '@handy-os/scheduling';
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
async function handyman(name: string, skills: string[], days: number[]): Promise<void> {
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
}

/** A quote nobody holds, sold at Handy's price; `skill` names the trade its one task needs. */
async function instantQuote(title: string, skill?: string): Promise<string> {
  const fixture = await seedQuoteFixture(t.db, seeded.first, { handyman: '', lead: false, title });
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
      lineConfidences: [0.95, 0.95],
      openQuestionImpacts: [],
      by: BY,
      attemptKey: `instant-days:${fixture.jobId}`,
      now: NOW,
    });
  });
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
        body: JSON.stringify({ day, slot, paymentOption: 'deposit_then_balance' }),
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
