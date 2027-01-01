/**
 * Intent: HAO-1940 milestone 4, part loop-view. Oversee's Loop read (`GET /v1/desk/oversee/loop`) names
 * the growth loop's eight stages in order, says who runs each from the skill register and the settings
 * that switch a stage, counts this week from the event record with the jobs and open cards behind each
 * count, names the last job through each stage, says how many of the 16 card kinds still reach a
 * person, shows the founder's untouched share only to whoever may read the founder's week, and shows
 * no price. Two seeded businesses prove nothing crosses; every person is invented.
 */
import { API_ROUTES, BUSINESS_HEADER, OverseeLoop, systemActor } from '@handy-os/contracts';
import { raiseException } from '@handy-os/desk';
import { appendEvent, withBusiness, writeSetting } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { createStubAuthProvider, linkLogin } from '@handy-os/identity';
import { memoryObjectStore } from '@handy-os/money';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from './app';

const NOW = new Date('2026-12-30T10:00:00Z');
const ORIGIN = 'https://api.handy-os.example.invalid';
const by = systemActor('loop-test');
const LOGINS = ['ben', 'owner', 'handyman', 'ben2'] as const;

let t: TestDatabase;
let seeded: SeededBusinesses;
/** What each business's Loop read before this file added events: the seed has completed jobs and payments of its own. */
let before: { first: OverseeLoop; second: OverseeLoop };

const request = (as: (typeof LOGINS)[number], business: string) =>
  createApp({
    photos: memoryObjectStore(),
    auth: {
      db: t.db,
      now: () => NOW,
      clerkWebhookSigningSecret: null,
      provider: createStubAuthProvider(
        Object.fromEntries(
          LOGINS.map((login) => [
            login,
            { provider: 'clerk', subject: `user_${login}`, expiresAt: new Date('2027-01-31T00:00:00Z') },
          ]),
        ),
      ),
    },
  }).request(`${ORIGIN}${API_ROUTES.deskOverseeLoop.path}`, {
    headers: { authorization: `Bearer ${as}`, [BUSINESS_HEADER]: business },
  });

const read = async (as: (typeof LOGINS)[number], business = seeded.first.businessId) => {
  const response = await request(as, business);
  expect(response.status).toBe(200);
  return OverseeLoop.parse(await response.json());
};
const stageOf = (loop: OverseeLoop, id: string) => loop.stages.find((s) => s.id === id)!;
const daysAgo = (days: number) => new Date(NOW.getTime() - days * 86_400_000);

beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  const link = (scopeOf: typeof seeded.first, partyId: string, subject: string) =>
    withBusiness(t.db, scopeOf, (scope) => linkLogin(scope, { partyId, provider: 'clerk', subject, by }));
  await link(seeded.first, seeded.first.parties.operator, 'user_ben');
  await link(seeded.first, seeded.first.parties.owner, 'user_owner');
  await link(seeded.first, seeded.first.parties.contractor, 'user_handyman');
  await link(seeded.second, seeded.second.parties.operator, 'user_ben2');

  before = {
    first: await read('ben'),
    second: await read('ben2', seeded.second.businessId),
  };
  await withBusiness(t.db, seeded.first, async (scope) => {
    // Two completed jobs on the record: one this week, one ten days ago.
    const completed = (jobId: string, at: Date) =>
      appendEvent(scope, {
        type: 'job.completed',
        actor: by,
        subjectId: randomUUID(),
        payload: { jobId, signOff: 'happy' },
        idempotencyKey: `loop-test:completed:${jobId}:${at.toISOString()}`,
        occurredAt: at,
        jobId,
      });
    await completed(seeded.first.jobId, daysAgo(10));
    await completed(seeded.first.jobId, daysAgo(2));
    await appendEvent(scope, {
      type: 'outreach.messaged',
      actor: systemActor('outreach'),
      subjectId: seeded.first.parties.customer,
      payload: { step: 1 },
      idempotencyKey: 'loop-test:outreach:1',
      occurredAt: daysAgo(1),
    });
    await raiseException(scope, {
      jobId: seeded.first.jobId,
      kind: 'unassigned',
      reason: 'offers_ran_out',
      context: {},
      key: `unassigned:${seeded.first.jobId}`,
      by,
      at: NOW,
    });
  });
  // The second business switches the whole growth end on, and its quotes go out on their own.
  await withBusiness(t.db, seeded.second, async (scope) => {
    for (const [key, value] of [
      ['outreach.enabled', true],
      ['growth.drafting', true],
      ['aftercare.review_url', 'https://reviews.example.invalid/handy'],
      ['quoting.auto_send.enabled', true],
    ] as const)
      await writeSetting(scope, { key, value, by });
  });
}, 120_000);
afterAll(() => t.close());

describe('Oversee Loop, read through the API', () => {
  it('names the eight stages in order, each run by what the register and the switches say', async () => {
    const first = await read('ben');
    expect(first.stages.map((s) => s.id)).toEqual([
      'outreach',
      'enquiry',
      'quote',
      'booking',
      'job',
      'payment',
      'review',
      'repeat',
    ]);
    expect(first.stages.map((s) => s.runner)).toEqual([
      { kind: 'off', skill: 'outreach_prep' },
      { kind: 'skill', skill: 'scoping' },
      { kind: 'seat', seat: 'calls' },
      { kind: 'rules' },
      { kind: 'skill', skill: 'job_day' },
      { kind: 'skill', skill: 'money' },
      { kind: 'off', skill: 'aftercare' },
      { kind: 'off', skill: 'growth' },
    ]);
    const second = await read('ben2', seeded.second.businessId);
    expect(second.business).toBe(seeded.second.businessId);
    expect(second.stages.map((s) => s.runner)).toEqual([
      { kind: 'skill', skill: 'outreach_prep' },
      { kind: 'skill', skill: 'scoping' },
      { kind: 'skill', skill: 'quoted' },
      { kind: 'rules' },
      { kind: 'skill', skill: 'job_day' },
      { kind: 'skill', skill: 'money' },
      { kind: 'skill', skill: 'aftercare' },
      { kind: 'skill', skill: 'growth' },
    ]);
  });

  it('counts this week from the event record and opens the jobs behind each count', async () => {
    const loop = await read('ben');
    // Of the two completions added, only the one from two days ago is this week's.
    const job = stageOf(loop, 'job');
    expect(job.weekCount).toBe(stageOf(before.first, 'job').weekCount + 1);
    expect(job.weekJobs.map((j) => j.jobId)).toContain(seeded.first.jobId);
    expect(job.weekJobs.every((j) => j.title.length > 0)).toBe(true);
    expect(job.lastJob!.jobId).toBe(seeded.first.jobId);
    expect(job.lastJob!.at >= daysAgo(2).toISOString()).toBe(true);
    // Outreach messages a prospect, not a job: the count stands and no job is behind it.
    const outreach = stageOf(loop, 'outreach');
    expect(outreach.weekCount).toBe(stageOf(before.first, 'outreach').weekCount + 1);
    expect(outreach.weekJobs).toEqual([]);
    expect(outreach.lastJob).toBeNull();
    // The other business has none of it.
    const other = await read('ben2', seeded.second.businessId);
    expect(stageOf(other, 'job').weekCount).toBe(stageOf(before.second, 'job').weekCount);
    expect(stageOf(other, 'outreach').weekCount).toBe(0);
  });

  it('shows the open cards of the kinds a stage’s skill owns, with the job each sits on', async () => {
    const loop = await read('ben');
    const booking = stageOf(loop, 'booking');
    expect(booking.openCards).toBe(1);
    expect(booking.cardJobs.map((j) => j.jobId)).toEqual([seeded.first.jobId]);
    expect(stageOf(loop, 'enquiry').openCards).toBe(0);
    expect(stageOf(await read('ben2', seeded.second.businessId), 'booking').openCards).toBe(0);
  });

  it('says how many of the 16 card kinds still reach a person', async () => {
    const { reachPerson } = await read('ben');
    // Four kinds a seat keeps for good, two the unbuilt booking skill would take, and the four money
    // kinds the money skill does not resolve yet; it matches unallocated payments itself (HAO-1848).
    expect(reachPerson.of).toBe(16);
    expect(reachPerson.count).toBe(10);
    expect(reachPerson.kinds).toEqual(
      expect.arrayContaining(['complaint', 'unassigned', 'paid_without_date', 'payment_failed']),
    );
    expect(reachPerson.kinds).not.toContain('escalation');
    expect(reachPerson.kinds).not.toContain('unallocated_payment');
  });

  it('gives the untouched share only to whoever may read the founder’s week', async () => {
    expect((await read('ben')).untouched).toBeNull();
    const owner = (await read('owner')).untouched!;
    expect(owner).toMatchObject({ from: '2026-12-21', to: '2026-12-27' });
    expect(owner.denominator).toBeGreaterThanOrEqual(owner.numerator);
  });

  it('is the desk’s alone and shows no price', async () => {
    expect((await request('handyman', seeded.first.businessId)).status).toBe(403);
    const keys = (value: unknown): string[] =>
      value && typeof value === 'object' ? Object.entries(value).flatMap(([k, v]) => [k, ...keys(v)]) : [];
    expect(keys(await read('owner')).filter((k) => /pence|price|amount|£/i.test(k))).toEqual([]);
  });
});
