/**
 * The desk's town read (`GET /v1/desk/town`, Handy Street phase 1): the whole town, then only what
 * changed after a cursor; for the desk and nobody else; one business and no other; and nothing about
 * a place or a person past a district, a street's name and a van number.
 */
import { customerInputSequence, sendMessage } from '@handy-os/comms';
import { createFakeProviders } from '@handy-os/comms/testing';
import { quoteLinksWereSent } from '@handy-os/quoting';
import { deskTown } from './views/town';
import { priceTestJob } from '@handy-os/quoting/testing';
import { seedQuoteFixture } from './quote-fixtures';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { API_ROUTES, BUSINESS_HEADER, systemActor, type DeskTownView } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness, type BusinessScope } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { resolveException, transitionJobStage } from '@handy-os/desk';
import { emptyTown, foldTown, pictureAt } from '@handy-os/domain';
import { createStubAuthProvider, linkLogin, type AuthIdentity } from '@handy-os/identity';
import { and, eq } from 'drizzle-orm';
import { createApp } from './app';
import type { Auth } from './auth';
import { seedDashboardFixtures, type DashboardFixtures } from './fixtures';

const NOW = new Date('2026-10-06T10:00:00Z');
const ORIGIN = 'https://api.handy-os.example.invalid';
const BY = systemActor('test');
let t: TestDatabase;
let seeded: SeededBusinesses;
let fixtures: DashboardFixtures;
let auth: Auth;

const identity = (subject: string): AuthIdentity => ({
  provider: 'clerk',
  subject,
  expiresAt: new Date(NOW.getTime() + 3_600_000),
});

beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  fixtures = await seedDashboardFixtures(t.db, seeded.first, NOW);
  await withBusiness(t.db, seeded.first, async (scope) => {
    await linkLogin(scope, {
      partyId: seeded.first.parties.operator,
      provider: 'clerk',
      subject: 'user_ben',
      by: BY,
    });
    await linkLogin(scope, {
      partyId: seeded.first.parties.contractor,
      provider: 'clerk',
      subject: 'user_handy',
      by: BY,
    });
    // Ben gave the seeded handyman's base as a postcode. The town may show its district and no more.
    await scope.tx
      .update(schema.contractorProfiles)
      .set({ basePostcode: 'NG7 2QQ' })
      .where(
        and(
          eq(schema.contractorProfiles.businessId, scope.businessId),
          eq(schema.contractorProfiles.id, seeded.first.contractorProfileId),
        ),
      );
    await appendEvent(scope, {
      type: 'contractor.profile_set',
      actor: BY,
      subjectId: seeded.first.contractorProfileId,
      payload: { partyId: seeded.first.parties.contractor },
      idempotencyKey: 'town-test:base',
    });
  });
  await withBusiness(t.db, seeded.second, (scope) =>
    linkLogin(scope, {
      partyId: seeded.second.parties.operator,
      provider: 'clerk',
      subject: 'user_other_ben',
      by: BY,
    }),
  );
  auth = {
    db: t.db,
    provider: createStubAuthProvider({
      operator: identity('user_ben'),
      handyman: identity('user_handy'),
      other: identity('user_other_ben'),
    }),
    clerkWebhookSigningSecret: null,
    now: () => NOW,
  };
}, 180_000);
afterAll(() => t.close());

const ask = (as: string | null, query = '', business = seeded.first) =>
  createApp({ auth }).request(`${ORIGIN}${API_ROUTES.deskTown.path}${query}`, {
    headers: { ...(as ? { authorization: `Bearer ${as}` } : {}), [BUSINESS_HEADER]: business.businessId },
  });

async function town(query = '', as = 'operator', business = seeded.first): Promise<DeskTownView> {
  const response = await ask(as, query, business);
  expect(response.status).toBe(200);
  return API_ROUTES.deskTown.response.parse(await response.json());
}

async function countSelects<T>(read: (scope: BusinessScope) => Promise<T>) {
  let queries = 0;
  const value = await withBusiness(t.db, seeded.first, (scope) =>
    read({
      ...scope,
      tx: new Proxy(scope.tx, {
        get(target, property, receiver) {
          const value = Reflect.get(target, property, receiver);
          if (property !== 'select') return value;
          return new Proxy(value, {
            apply(fn, _receiver, args) {
              queries++;
              return Reflect.apply(fn, target, args);
            },
          });
        },
      }),
    }),
  );
  return { queries, value };
}

describe('GET /v1/desk/town', () => {
  it('is the desk’s to read and nobody else’s', async () => {
    expect((await ask(null)).status).toBe(401);
    expect((await ask('handyman')).status).toBe(403);
    expect((await ask('operator')).status).toBe(200);
  });

  it('answers the whole town: each job on the board as it stands, with its district and street only', async () => {
    const view = await town();
    expect(view.full).toBe(true);
    expect(view.gone).toEqual([]);
    expect(view.day).toBe('2026-10-06');
    expect(view.dayStart).toBe('2026-10-05T23:00:00.000Z');
    const byId = new Map(view.jobs.map((job) => [job.jobId, job]));

    // The fence went round and nobody took it; the window had nobody to offer it to: both need Ben.
    for (const jobId of [fixtures.jobs.fence, fixtures.jobs.window]) {
      const job = byId.get(jobId)!;
      expect(job.exceptions.map((item) => item.kind)).toEqual(['unassigned']);
      expect(job.exceptions[0]!.id).toBe(`unassigned:${jobId}`);
    }
    expect(byId.get(fixtures.jobs.fence)).toMatchObject({ district: 'NG5', street: 'Example Road' });
    // The doors are in front of a handyman now, and the offer says when it runs out.
    expect(byId.get(fixtures.jobs.doors)).toMatchObject({
      stage: 'scoping',
      district: 'NG2',
      handymanId: null,
    });
    expect(byId.get(fixtures.jobs.doors)!.offerExpiresAt).not.toBeNull();
    // The grout is the seeded handyman's.
    expect(byId.get(fixtures.jobs.grout)).toMatchObject({
      stage: 'quoted',
      handymanId: seeded.first.parties.contractor,
      district: 'NG3',
    });
    // Every event is today's, about a job on the board, in the order it was recorded.
    expect(view.events.length).toBeGreaterThan(0);
    for (const event of view.events) expect(byId.has(event.jobId)).toBe(true);
    expect(view.events.some((event) => event.type === 'exception.raised')).toBe(true);
    expect(view.today.enquiries).toBeGreaterThanOrEqual(7);
  });

  it('shows a handyman as a van number and the district he is based in, never his postcode or name', async () => {
    const view = await town();
    const seededVan = view.handymen.find((h) => h.handymanId === seeded.first.parties.contractor)!;
    expect(seededVan.baseDistrict).toBe('NG7');
    expect(view.handymen.map((h) => h.van)).toEqual(
      [...view.handymen.map((h) => h.van)].sort((a, b) => a - b),
    );
    expect(new Set(view.handymen.map((h) => h.van)).size).toBe(view.handymen.length);
    expect(
      view.handymen.some((h) => h.handymanId === fixtures.otherHandyman && h.baseDistrict === null),
    ).toBe(true);
    // The same handymen keep the same numbers on every read.
    expect((await town()).handymen).toEqual(view.handymen);
  });

  it('carries no name, door, full postcode or contact detail of anyone', async () => {
    const text = JSON.stringify(await town());
    const names = await withBusiness(t.db, seeded.first, (scope) =>
      scope.tx
        .select({ name: schema.parties.displayName })
        .from(schema.parties)
        .where(eq(schema.parties.businessId, scope.businessId)),
    );
    expect(names.length).toBeGreaterThan(3);
    for (const { name } of names) expect(text).not.toContain(name);
    // No house number before a street, no inward half of a postcode, no phone number, no title of the work.
    expect(text).not.toMatch(/\d+\s+(Example Road|Test Street)/);
    expect(text).not.toMatch(/[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}\b/);
    expect(text).not.toMatch(/\+44\d{6,}/);
    expect(text).not.toContain('worktop');
    expect(text).not.toContain(seeded.first.contractorPhone);
  });

  it('feeds the reducer: the jobs that need a person have earned a house', async () => {
    const view = await town();
    const state = foldTown(emptyTown<(typeof view.events)[number]>(), view);
    const houses = pictureAt(state, {
      now: NOW.getTime(),
      today: view.day,
      dayStart: Date.parse(view.dayStart),
    });
    const fence = houses.find((house) => house.jobId === fixtures.jobs.fence)!;
    expect(fence).toMatchObject({ rank: 0, district: 'NG5' });
    expect(fence.needs?.kind).toBe('unassigned');
  });

  it('answers a cursor with only what the record has added since', async () => {
    const whole = await town();
    const quiet = await town(`?since=${whole.cursor}`);
    expect(quiet).toMatchObject({ full: false, cursor: whole.cursor, jobs: [], events: [], gone: [] });

    // Ben closes the window's card; the grout's customer cancels.
    await withBusiness(t.db, seeded.first, async (scope) => {
      await resolveException(scope, {
        key: `unassigned:${fixtures.jobs.window}`,
        resolution: 'cleared',
        by: BY,
      });
      await transitionJobStage(scope, {
        jobId: fixtures.jobs.grout,
        to: 'cancelled',
        by: BY,
        evidence: `job:${fixtures.jobs.grout}`,
      });
    });

    const delta = await town(`?since=${whole.cursor}`);
    expect(delta.full).toBe(false);
    expect(Number(delta.cursor)).toBeGreaterThan(Number(whole.cursor));
    // The window is read again whole and its exception has gone; the grout is off the board.
    expect(delta.jobs.map((job) => job.jobId)).toEqual([fixtures.jobs.window]);
    expect(delta.jobs[0]!.exceptions).toEqual([]);
    expect(delta.gone).toEqual([fixtures.jobs.grout]);
    expect(delta.events.map((event) => event.type)).toEqual(['exception.resolved']);
    expect(delta.events[0]!.jobId).toBe(fixtures.jobs.window);

    // Asked again from the new cursor there is nothing more, and the whole town agrees with the fold.
    expect((await town(`?since=${delta.cursor}`)).jobs).toEqual([]);
    const folded = foldTown(foldTown(emptyTown(), whole), delta);
    const again = await town();
    expect([...folded.jobs.keys()].sort()).toEqual(again.jobs.map((job) => job.jobId).sort());
    expect(folded.jobs.get(fixtures.jobs.window)).toEqual(
      again.jobs.find((job) => job.jobId === fixtures.jobs.window),
    );
  });

  it('answers a cursor it cannot read as the whole town', async () => {
    expect((await town('?since=not-a-cursor')).full).toBe(true);
    expect((await town('?since=')).full).toBe(true);
  });

  it('shows one business nothing of another', async () => {
    const first = await town();
    const second = await town('', 'other', seeded.second);
    const firstJobs = new Set(first.jobs.map((job) => job.jobId));
    for (const job of second.jobs) expect(firstJobs.has(job.jobId)).toBe(false);
    for (const event of second.events) expect(firstJobs.has(event.jobId)).toBe(false);
    const firstVans = new Set(first.handymen.map((h) => h.handymanId));
    for (const h of second.handymen) expect(firstVans.has(h.handymanId)).toBe(false);
    // A cursor from one business reads nothing of the other's record.
    expect(
      (await town(`?since=0`, 'other', seeded.second)).jobs.every((job) => !firstJobs.has(job.jobId)),
    ).toBe(true);
  });
  it('retains earlier live jobs and their touch evidence beyond the event limit', async () => {
    await withBusiness(t.db, seeded.first, async (scope) => {
      await appendEvent(scope, {
        type: 'job.progress_reported',
        actor: BY,
        subjectId: fixtures.jobs.shelves,
        payload: { step: 'complete' },
        occurredAt: new Date(NOW.getTime() - 60 * 60_000),
        idempotencyKey: 'town:earlier-completion',
      });

      await appendEvent(scope, {
        type: 'job.stage_changed',
        actor: BY,
        subjectId: fixtures.jobs.shelves,
        payload: { from: 'quoted', to: 'quoted' },
        occurredAt: new Date(NOW.getTime() - 60_000),
        idempotencyKey: 'town:earlier-touch',
      });
    });
    const before = await town();
    await withBusiness(t.db, seeded.first, async (scope) => {
      for (let i = 0; i < 2001; i++)
        await appendEvent(scope, {
          type: 'job.stage_changed',
          actor: BY,
          subjectId: fixtures.jobs.fence,
          payload: { from: 'scoping', to: 'scoping' },
          occurredAt: NOW,
          idempotencyKey: `town:clipped:${i}`,
        });
    });
    for (const view of [await town(), await town(`?since=${before.cursor}`)]) {
      expect(view.full).toBe(true);
      expect(view.events.length).toBeLessThanOrEqual(2000);
      expect(view.events.some((event) => event.jobId === fixtures.jobs.shelves)).toBe(false);
      expect(view.jobs.find((job) => job.jobId === fixtures.jobs.shelves)?.lastTownEventAt).toBe(
        before.jobs.find((job) => job.jobId === fixtures.jobs.shelves)?.lastTownEventAt,
      );
      const shelf = view.jobs.find((job) => job.jobId === fixtures.jobs.shelves)!;
      expect(shelf.finishedAt).toBe(new Date(NOW.getTime() - 60 * 60_000).toISOString());
      const paid = {
        ...shelf,
        stage: 'done' as const,
        paidAt: new Date(NOW.getTime() - 24 * 60 * 60_000).toISOString(),
      };
      const finished = pictureAt(foldTown(emptyTown(), { ...view, jobs: [paid], events: [] }), {
        now: NOW.getTime(),
        today: view.day,
        dayStart: Date.parse(view.dayStart),
      });
      expect(finished[0]?.rank).toBeNull();
      const houses = pictureAt(foldTown(emptyTown(), view), {
        now: NOW.getTime(),
        today: view.day,
        dayStart: Date.parse(view.dayStart),
      });
      expect(houses.find((house) => house.jobId === fixtures.jobs.shelves)?.rank).not.toBeNull();
      expect(houses.some((house) => house.jobId === fixtures.jobs.shelves)).toBe(true);
    }
  }, 120_000);
  it('keeps an overdue unstarted visit on a full read after midnight without today’s events', async () => {
    const bookingId = randomUUID();
    const startsAt = new Date('2026-10-05T09:00:00Z');
    await withBusiness(t.db, seeded.first, async (scope) => {
      await scope.tx.insert(schema.bookings).values({
        id: bookingId,
        businessId: scope.businessId,
        jobId: fixtures.jobs.worktop,
        contractorPartyId: seeded.first.parties.contractor,
        status: 'confirmed',
        slot: 'am',
        days: ['2026-10-05'],
        firstDay: '2026-10-05',
        lastDay: '2026-10-05',
        minutes: 120,
        heldBy: BY,
        heldAt: startsAt,
        holdExpiresAt: new Date(startsAt.getTime() + 20 * 60_000),
        startsAt,
        confirmedAt: startsAt,
      });
      await appendEvent(scope, {
        type: 'booking.confirmed',
        actor: BY,
        subjectId: bookingId,
        jobId: fixtures.jobs.worktop,
        payload: {
          contractorPartyId: seeded.first.parties.contractor,
          day: '2026-10-05',
          slot: 'am',
          days: 1,
        },
        occurredAt: startsAt,
        idempotencyKey: 'town:missed-visit',
      });
    });
    // A later day than anything on record. The fixtures and the other tests write some events at
    // the real clock, so a pinned date stops being "a later day" once the calendar passes it.
    const now = new Date(Date.now() + 2 * 24 * 60 * 60_000);
    const read = async () => {
      const response = await createApp({
        auth: {
          ...auth,
          now: () => now,
          provider: createStubAuthProvider({
            operator: { ...identity('user_ben'), expiresAt: new Date(now.getTime() + 3_600_000) },
          }),
        },
      }).request(`${ORIGIN}${API_ROUTES.deskTown.path}`, {
        headers: { authorization: 'Bearer operator', [BUSINESS_HEADER]: seeded.first.businessId },
      });
      expect(response.status).toBe(200);
      return API_ROUTES.deskTown.response.parse(await response.json());
    };
    const view = await read();
    expect(view.events).toEqual([]);
    expect(view.jobs.some((job) => job.jobId === fixtures.jobs.worktop)).toBe(true);
    const clock = { now: now.getTime(), today: view.day, dayStart: Date.parse(view.dayStart) };
    expect(
      pictureAt(foldTown(emptyTown(), view), clock).find((house) => house.jobId === fixtures.jobs.worktop),
    ).toMatchObject({ rank: 1, risk: { kind: 'late', since: startsAt.getTime() } });
    await withBusiness(t.db, seeded.first, async (scope) => {
      await scope.tx
        .update(schema.jobs)
        .set({ progressStep: 'on_my_way' })
        .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, fixtures.jobs.worktop)));
      await appendEvent(scope, {
        type: 'job.progress_reported',
        actor: BY,
        subjectId: fixtures.jobs.worktop,
        payload: { step: 'on_my_way' },
        occurredAt: startsAt,
        idempotencyKey: 'town:missed-visit-departed',
      });
    });
    expect((await read()).jobs.some((job) => job.jobId === fixtures.jobs.worktop)).toBe(false);
  });
  it('uses successful version-specific gate sends for quote status and today’s count', async () => {
    const quote = await seedQuoteFixture(t.db, seeded.first, { handyman: seeded.first.parties.contractor });
    const baseline = await town();
    const quiet = () =>
      countSelects((scope) => deskTown(scope, new Date(Date.now() + 2 * 24 * 60 * 60_000), '0'));
    const beforeHistory = await quiet();

    expect(baseline.jobs.find((job) => job.jobId === quote.jobId)?.quote).toBe('drafted');
    const send = async (suffix: string, fail: boolean, stale = false) => {
      const providers = createFakeProviders(`town-${suffix}`);
      if (fail)
        providers.email.sendEmail = async () => {
          throw new Error('synthetic send failed');
        };
      const preparedThrough = await withBusiness(t.db, seeded.first, (scope) =>
        customerInputSequence(scope, seeded.first.parties.customer),
      );
      return sendMessage(
        t.db,
        seeded.first,
        {
          sender: 'system.quote',
          approver: systemActor('quote'),
          toPartyId: seeded.first.parties.customer,
          body: `Your quote is ready: https://quotes.example.invalid/q/${quote.token}`,
          channel: 'email',
          subject: 'Your quote',
          jobId: quote.jobId,
          quoteVersionId: quote.versionId,
          preparedThrough: stale ? preparedThrough - 1 : preparedThrough,
          idempotencyKey: `quote.link:${quote.versionId}${suffix}`,
        },
        { providers, now: () => NOW },
      );
    };
    expect((await send(':template', false, true)).outcome).toBe('refused');
    expect((await send('', true)).outcome).not.toBe('sent');
    const failed = await town();
    expect(failed.jobs.find((job) => job.jobId === quote.jobId)?.quote).toBe('drafted');
    expect(failed.today.quotesSent).toBe(baseline.today.quotesSent);
    const successful = await send(':email', false);
    expect(successful.outcome).toBe('sent');
    if (successful.outcome !== 'sent') throw new Error('expected successful quote send');
    const sent = await town();
    expect(sent.jobs.find((job) => job.jobId === quote.jobId)?.quote).toBe('sent');
    expect(sent.today.quotesSent).toBe(baseline.today.quotesSent + 1);
    const delta = await town(`?since=${failed.cursor}`);
    expect(delta.jobs.find((job) => job.jobId === quote.jobId)?.quote).toBe('sent');
    await withBusiness(t.db, seeded.first, async (scope) => {
      await scope.tx
        .update(schema.jobs)
        .set({ scopeVersion: 2 })
        .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, quote.jobId)));
      await appendEvent(scope, {
        type: 'job.stage_changed',
        actor: BY,
        subjectId: quote.jobId,
        payload: { from: 'quoted', to: 'quoted' },
        idempotencyKey: `town:revision:${quote.jobId}`,
      });
      await priceTestJob(scope, quote.jobId);
    });
    const revised = await town();
    expect(revised.jobs.find((job) => job.jobId === quote.jobId)?.quote).toBe('drafted');
    expect(revised.today.quotesSent).toBe(sent.today.quotesSent);
    const afterHistory = await quiet();
    expect(afterHistory.value).toMatchObject({ full: false, jobs: [], events: [], today: { quotesSent: 0 } });
    expect(afterHistory.queries).toBe(beforeHistory.queries);
    expect(afterHistory.queries).toBeLessThan(20);
    const batch = await countSelects((scope) =>
      quoteLinksWereSent(scope, [quote.versionId, ...Array.from({ length: 1000 }, () => randomUUID())]),
    );
    expect(batch.value).toEqual(new Set([quote.versionId]));
    expect(batch.queries).toBe(1);

    const firstSent = sent.events.find(
      (event) => event.type === 'turn.sent' && event.subjectId === successful.turnId,
    )!;
    const nextDay = new Date(Date.parse(firstSent.at) + 24 * 60 * 60_000);
    await withBusiness(t.db, seeded.first, async (scope) => {
      await appendEvent(scope, {
        type: 'turn.delivered',
        actor: BY,
        subjectId: successful.turnId,
        payload: { channel: 'email' },
        occurredAt: nextDay,
        idempotencyKey: `town:late-delivery:${successful.turnId}`,
      });
    });
    const response = await createApp({
      auth: {
        ...auth,
        now: () => nextDay,
        provider: createStubAuthProvider({
          operator: {
            ...identity('user_ben'),
            expiresAt: new Date(nextDay.getTime() + 3_600_000),
          },
        }),
      },
    }).request(`${ORIGIN}${API_ROUTES.deskTown.path}`, {
      headers: { authorization: 'Bearer operator', [BUSINESS_HEADER]: seeded.first.businessId },
    });
    expect(response.status).toBe(200);
    const later = API_ROUTES.deskTown.response.parse(await response.json());
    expect(later.events.some((event) => event.id === firstSent.id)).toBe(false);
    expect(
      later.events.some((event) => event.type === 'turn.delivered' && event.subjectId === successful.turnId),
    ).toBe(true);
    expect(later.jobs.find((job) => job.jobId === quote.jobId)?.lastTownEventAt).toBe(nextDay.toISOString());
    const callback = later.events.find(
      (event) => event.type === 'turn.delivered' && event.subjectId === successful.turnId,
    )!;
    expect(callback.jobId).toBe(quote.jobId);
    const cursorRead = await withBusiness(t.db, seeded.first, (scope) =>
      deskTown(scope, nextDay, revised.cursor),
    );
    expect(cursorRead.full).toBe(false);
    expect(cursorRead.jobs.some((job) => job.jobId === quote.jobId)).toBe(true);
    expect(cursorRead.events.find((event) => event.id === callback.id)?.jobId).toBe(quote.jobId);
    expect(later.today.quotesSent).toBe(0);
  });
});
