/**
 * Ben's home (`GET /v1/desk/home`), the late-start watch on his queue, and his one-tap nudge.
 *
 * An embedded Postgres with two businesses, the dashboard fixtures on the first and on the second,
 * a stub login and the real app. Every person here is invented.
 */
import {
  API_ROUTES,
  BUSINESS_HEADER,
  DeskHomeView,
  ExceptionsView,
  systemActor,
  type HomeProposal,
} from '@handy-os/contracts';
import { appendEvent, schema, withBusiness, type BusinessScope } from '@handy-os/db';
import { createTestDatabase, seedTestBusinesses } from '@handy-os/db/testing';
import { createStubAuthProvider, linkLogin } from '@handy-os/identity';
import { memoryObjectStore } from '@handy-os/money';
import { startOfferChain } from '@handy-os/orchestration';
import { addTestHandyman, addTestJob } from '@handy-os/orchestration/testing';
import { recordImportedBooking } from '@handy-os/scheduling';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from './app';
import { seedDashboardFixtures, type DashboardFixtures } from './fixtures';

/** Monday 26 October 2026, 10:00 in the UK (GMT). */
const NOW = new Date('2026-10-26T10:00:00Z');
const ORIGIN = 'https://api.handy-os.example.invalid';
const by = systemActor('desk-home-test');
const MINUTE = 60_000;
const ago = (minutes: number) => new Date(NOW.getTime() - minutes * MINUTE);

let t: Awaited<ReturnType<typeof createTestDatabase>>;
let seeded: Awaited<ReturnType<typeof seedTestBusinesses>>;
let fixtures: { first: DashboardFixtures; second: DashboardFixtures };
let clock = NOW;

const LOGINS = ['ben', 'handyman', 'customer'] as const;
type Login = (typeof LOGINS)[number];

const app = () =>
  createApp({
    photos: memoryObjectStore(),
    auth: {
      db: t.db,
      now: () => clock,
      clerkWebhookSigningSecret: null,
      provider: createStubAuthProvider(
        Object.fromEntries(
          LOGINS.map((login) => [
            login,
            { provider: 'clerk', subject: `user_${login}`, expiresAt: new Date('2026-12-31T00:00:00Z') },
          ]),
        ),
      ),
    },
  });

const request = (method: 'GET' | 'POST', path: string, as: Login, body?: unknown) =>
  app().request(`${ORIGIN}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${as}`,
      [BUSINESS_HEADER]: seeded.first.businessId,
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

const home = async (): Promise<DeskHomeView> => {
  const response = await request('GET', API_ROUTES.deskHome.path, 'ben');
  expect(response.status).toBe(200);
  return DeskHomeView.parse(await response.json());
};
const nudgePath = (jobId: string) => API_ROUTES.deskNudgeHandyman.path.replace(':jobId', jobId);

/** Move a turn's clock, with its event, as the inbox tests do. */
async function pinTurn(scope: BusinessScope, turnId: string, at: Date, direction: 'inbound' | 'outbound') {
  await scope.tx
    .update(schema.turns)
    .set({ occurredAt: at })
    .where(and(eq(schema.turns.businessId, scope.businessId), eq(schema.turns.id, turnId)));
  await appendEvent(scope, {
    type: 'turn.recorded',
    actor: by,
    subjectId: turnId,
    jobId: seeded.first.jobId,
    payload: {
      conversationId: seeded.first.conversationId,
      direction,
      channel: 'whatsapp',
      jobId: seeded.first.jobId,
    },
    idempotencyKey: `desk-home-pin:${turnId}`,
  });
}

beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  fixtures = {
    first: await seedDashboardFixtures(t.db, seeded.first, NOW),
    second: await seedDashboardFixtures(t.db, seeded.second, NOW),
  };
  await withBusiness(t.db, seeded.first, async (scope) => {
    for (const [login, partyId] of Object.entries({
      ben: seeded.first.parties.operator,
      handyman: seeded.first.parties.contractor,
      customer: seeded.first.parties.customer,
    }))
      await linkLogin(scope, { partyId, provider: 'clerk', subject: `user_${login}`, by });

    // The seeded tap: his since five hours ago; the desk answered four hours ago, and the
    // customer's last message, three hours ago, still waits on him.
    const [assignment] = await scope.tx
      .select()
      .from(schema.assignments)
      .where(
        and(
          eq(schema.assignments.businessId, scope.businessId),
          eq(schema.assignments.jobId, seeded.first.jobId),
          eq(schema.assignments.contractorPartyId, seeded.first.parties.contractor),
        ),
      );
    if (!assignment) throw new Error('the seed has no assignment');
    await scope.tx
      .update(schema.assignments)
      .set({ assignedAt: ago(300) })
      .where(
        and(eq(schema.assignments.businessId, scope.businessId), eq(schema.assignments.id, assignment.id)),
      );
    await appendEvent(scope, {
      type: 'assignment.made',
      actor: by,
      subjectId: assignment.id,
      jobId: seeded.first.jobId,
      payload: {
        jobId: seeded.first.jobId,
        contractorPartyId: seeded.first.parties.contractor,
        role: 'lead',
      },
      idempotencyKey: `desk-home-assignment:${assignment.id}`,
    });
    await pinTurn(scope, seeded.first.outboundTurnId, ago(240), 'outbound');
    await pinTurn(scope, seeded.first.inboundTurnId, ago(180), 'inbound');

    // The worktop, his and scheduled, is booked for Tuesday morning.
    const booked = await recordImportedBooking(
      scope,
      {
        jobId: fixtures.first.jobs.worktop,
        contractorPartyId: seeded.first.parties.contractor,
        days: ['2026-10-27'],
        slot: 'am',
        minutes: 120,
        by,
      },
      NOW,
    );
    if (!booked.bookingId) throw new Error(`the worktop was not booked: ${booked.reason}`);
  });
});
afterAll(() => t.close());

describe('Ben’s home', () => {
  it('is Ben’s alone: a handyman and a customer are refused', async () => {
    expect((await request('GET', API_ROUTES.deskHome.path, 'handyman')).status).toBe(403);
    expect((await request('GET', API_ROUTES.deskHome.path, 'customer')).status).toBe(403);
  });

  it('proposes offering a job whose offers ran out again, and giving it to someone not yet offered it', async () => {
    const view = await home();
    const offers = view.proposals.filter(
      (proposal): proposal is Extract<HomeProposal, { kind: 'offer_again' }> =>
        proposal.kind === 'offer_again',
    );
    expect(offers.map((proposal) => [proposal.jobId, proposal.reason]).sort()).toEqual(
      [
        [fixtures.first.jobs.fence, 'offers_ran_out'],
        [fixtures.first.jobs.window, 'nobody_to_offer'],
      ].sort(),
    );
    const offered = await withBusiness(t.db, seeded.first, (scope) =>
      scope.tx
        .select({ jobId: schema.offers.jobId, partyId: schema.offers.contractorPartyId })
        .from(schema.offers)
        .where(eq(schema.offers.businessId, scope.businessId)),
    );
    for (const proposal of offers) {
      if (!proposal.giveTo) continue;
      expect(
        offered.some((row) => row.jobId === proposal.jobId && row.partyId === proposal.giveTo!.partyId),
      ).toBe(false);
    }
    // The window was offered to nobody, so somebody with room is named for it.
    expect(offers.find((proposal) => proposal.jobId === fixtures.first.jobs.window)?.giveTo).not.toBeNull();
    // An offer-again proposal is not also a judgement.
    expect(view.judgement.map((item) => item.jobId)).not.toContain(fixtures.first.jobs.fence);
  });

  it('proposes a nudge when a customer has waited on the handyman past the limit, and flags the row amber', async () => {
    const view = await home();
    const nudge = view.proposals.find((proposal) => proposal.kind === 'nudge');
    expect(nudge).toMatchObject({
      kind: 'nudge',
      jobId: seeded.first.jobId,
      handyman: { partyId: seeded.first.parties.contractor },
      waitingSince: ago(180).toISOString(),
    });
    const his = view.team.find((card) => card.partyId === seeded.first.parties.contractor)!;
    expect(his.customers.find((row) => row.jobId === seeded.first.jobId)?.flag).toEqual({
      tone: 'amber',
      watch: 'customer_waiting',
    });
  });

  it('draws each handyman’s week from his bookings and counts the customer price booked this week', async () => {
    const view = await home();
    expect(view.week).toEqual(['2026-10-26', '2026-10-27', '2026-10-28', '2026-10-29', '2026-10-30']);
    const his = view.team.find((card) => card.partyId === seeded.first.parties.contractor)!;
    expect(his.week[1]).toMatchObject({ day: '2026-10-27', am: true, pm: false });
    expect(his.week.filter((day) => day.am || day.pm)).toHaveLength(1);
    expect(his.customers.map((row) => row.jobId)).toContain(fixtures.first.jobs.worktop);
    expect(his.customers.find((row) => row.jobId === fixtures.first.jobs.worktop)?.bookedDay).toBe(
      '2026-10-27',
    );
    expect(view.numbers.bookedThisWeekPence).toBe(view.team.reduce((sum, card) => sum + card.bookedPence, 0));
  });

  it('puts the jobs nobody holds on their own card, flagged red when they are on the queue', async () => {
    const view = await home();
    const fence = view.unheld.find((row) => row.jobId === fixtures.first.jobs.fence);
    expect(fence?.flag).toMatchObject({ tone: 'red', kind: 'unassigned' });
    for (const card of view.team)
      expect(card.customers.map((row) => row.jobId)).not.toContain(fixtures.first.jobs.fence);
  });

  it('orders the team red, then amber, then the fullest week', async () => {
    const view = await home();
    const rank = (card: DeskHomeView['team'][number]) => [
      -card.customers.filter((row) => row.flag?.tone === 'red').length,
      -card.customers.filter((row) => row.flag?.tone === 'amber').length,
      -(card.bookedPercent ?? -1),
    ];
    const ranks = view.team.map(rank);
    for (let index = 1; index < ranks.length; index++) {
      const [a, b] = [ranks[index - 1]!, ranks[index]!];
      const order = a.findIndex((value, at) => value !== b[at]);
      if (order >= 0) expect(a[order]!).toBeLessThan(b[order]!);
    }
  });

  it('counts what needs Ben as the proposals and his judgement items', async () => {
    const view = await home();
    const desk = view.judgement.filter((item) => item.assignee === 'desk').length;
    expect(view.numbers.needsYou).toBe(view.proposals.length + desk);
  });

  it('puts each live job on one stage of the flow bar, New to Booked', async () => {
    const view = await home();
    expect(view.flow.map((segment) => segment.stage)).toEqual(['new', 'chatting', 'quote', 'sent', 'booked']);
    const all = view.flow.flatMap((segment) => segment.jobs.map((job) => job.jobId));
    expect(new Set(all).size).toBe(all.length);
    for (const segment of view.flow) {
      expect(segment.count).toBe(segment.jobs.length);
      expect(segment.stuck).toBe(segment.jobs.filter((job) => job.stuck).length);
    }
    const booked = view.flow.find((segment) => segment.stage === 'booked')!;
    expect(booked.jobs.find((job) => job.jobId === fixtures.first.jobs.worktop)).toMatchObject({
      turn: 'handyman',
      stuck: false,
    });
    expect(booked.jobs[0]?.holder).not.toBeNull();
  });

  it('marks a job stuck, and its segment, when it needs Ben, and makes it his turn', async () => {
    const view = await home();
    const fence = view.flow.flatMap((segment) =>
      segment.jobs.filter((job) => job.jobId === fixtures.first.jobs.fence).map((job) => ({ segment, job })),
    )[0];
    expect(fence?.job).toMatchObject({ stuck: true, turn: 'you', holder: null });
    expect(fence?.segment.stuck).toBeGreaterThanOrEqual(1);
    // The customer kept waiting on the handyman is stuck too.
    const waiting = view.flow
      .flatMap((segment) => segment.jobs)
      .find((job) => job.jobId === seeded.first.jobId);
    expect(waiting).toMatchObject({ stuck: true, turn: 'you' });
    // Nothing stuck on a segment that holds no job on Ben's list.
    const needs = new Set([
      ...view.proposals.map((proposal) => proposal.jobId),
      ...view.judgement.flatMap((item) => (item.assignee === 'desk' && item.jobId ? [item.jobId] : [])),
    ]);
    for (const job of view.flow.flatMap((segment) => segment.jobs))
      expect(job.stuck).toBe(needs.has(job.jobId));
  });

  it('reads only its own business and carries no contact details', async () => {
    const view = await home();
    const raw = JSON.stringify(view);
    for (const jobId of Object.values(fixtures.second.jobs)) expect(raw).not.toContain(jobId);
    const [customer] = await withBusiness(t.db, seeded.first, (scope) =>
      scope.tx
        .select({ name: schema.parties.displayName })
        .from(schema.parties)
        .where(
          and(
            eq(schema.parties.businessId, scope.businessId),
            eq(schema.parties.id, seeded.first.parties.customer),
          ),
        ),
    );
    expect(raw).not.toContain(customer!.name);
    expect(raw).not.toMatch(/\+44|@|\b[A-Z]{1,2}\d[A-Z\d]?\s+\d[A-Z]{2}\b/);
  });

  it('lists what the system did on its own, newest first, and nothing a person did', async () => {
    const view = await home();
    const times = view.done.map((item) => item.at);
    expect([...times].sort().reverse()).toEqual(times);
    const actors = await withBusiness(t.db, seeded.first, (scope) =>
      scope.tx
        .select({ id: schema.events.id, actor: schema.events.actor })
        .from(schema.events)
        .where(eq(schema.events.businessId, scope.businessId)),
    );
    const actorOf = new Map(actors.map((row) => [row.id, row.actor]));
    for (const item of view.done) expect(actorOf.get(item.id)).toMatch(/^(agent|system):/);
  });
});

describe('the late-start watch', () => {
  const queue = async () => {
    const response = await request('GET', API_ROUTES.deskExceptions.path, 'ben');
    expect(response.status).toBe(200);
    return ExceptionsView.parse(await response.json());
  };
  const lateOn = (view: ExceptionsView) =>
    view.items.filter((item) => item.kind === 'held' && item.reason === 'late_start');

  it('is not there before the booked start', async () => {
    clock = new Date('2026-10-27T07:00:00Z');
    expect(lateOn(await queue())).toEqual([]);
  });

  it('raises once the booked start has passed and he has not set off, marks the row amber, and does not count as needing Ben', async () => {
    clock = new Date('2026-10-27T11:00:00Z');
    const late = lateOn(await queue());
    expect(late).toHaveLength(1);
    expect(late[0]).toMatchObject({ job: { jobId: fixtures.first.jobs.worktop }, assignee: 'desk' });
    const view = await home();
    const his = view.team.find((card) => card.partyId === seeded.first.parties.contractor)!;
    expect(his.customers.find((row) => row.jobId === fixtures.first.jobs.worktop)?.flag).toEqual({
      tone: 'amber',
      watch: 'late_start',
    });
    expect(view.judgement.map((item) => item.exceptionId)).not.toContain(late[0]!.id);
    const brief = await request('GET', API_ROUTES.deskBrief.path, 'ben');
    const items = ((await brief.json()) as { items: { id: string }[] }).items;
    expect(items.map((item) => item.id)).not.toContain(late[0]!.id);
  });

  it('clears itself when he taps that he is on his way', async () => {
    await withBusiness(t.db, seeded.first, async (scope) => {
      await scope.tx
        .update(schema.jobs)
        .set({ progressStep: 'on_my_way' })
        .where(
          and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, fixtures.first.jobs.worktop)),
        );
      await appendEvent(scope, {
        type: 'job.progress_reported',
        actor: by,
        subjectId: fixtures.first.jobs.worktop,
        jobId: fixtures.first.jobs.worktop,
        payload: { step: 'on_my_way' },
        idempotencyKey: `desk-home-on-my-way:${fixtures.first.jobs.worktop}`,
      });
    });
    expect(lateOn(await queue())).toEqual([]);
    clock = NOW;
  });
});

describe('the nudge', () => {
  const queued = (jobId: string) =>
    t.admin<{ payload: { kind: string; contractorPartyId: string } }>(
      `select payload from queue.jobs where type = 'handyman.notify' and dedupe_key like $1`,
      [`handyman.nudge:${jobId}:%`],
    );

  it('queues the customer-message notice to the handyman who holds the job, once an hour', async () => {
    const first = await request('POST', nudgePath(seeded.first.jobId), 'ben', {});
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ queued: true });
    const again = await request('POST', nudgePath(seeded.first.jobId), 'ben', {});
    expect(await again.json()).toEqual({ queued: false });
    const rows = await queued(seeded.first.jobId);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.payload).toMatchObject({
      kind: 'customer_message',
      contractorPartyId: seeded.first.parties.contractor,
    });
  });

  it('refuses a job nobody holds, a job in another business, and anyone but Ben', async () => {
    expect((await request('POST', nudgePath(fixtures.first.jobs.fence), 'ben', {})).status).toBe(404);
    expect((await request('POST', nudgePath(fixtures.second.jobs.worktop), 'ben', {})).status).toBe(404);
    expect((await request('POST', nudgePath('not-a-job'), 'ben', {})).status).toBe(404);
    expect((await request('POST', nudgePath(seeded.first.jobId), 'handyman', {})).status).toBe(403);
  });
});

describe('a job held for a handyman who has opened no working days', () => {
  const reassign = (exceptionId: string, body: unknown) =>
    request(
      'POST',
      API_ROUTES.reassignException.path.replace(':exceptionId', encodeURIComponent(exceptionId)),
      'ben',
      body,
    );
  const card = async (jobId: string) => {
    const response = await request('GET', API_ROUTES.deskExceptions.path, 'ben');
    expect(response.status).toBe(200);
    const view = ExceptionsView.parse(await response.json());
    return view.items.find((item) => item.kind === 'unassigned' && item.job?.jobId === jobId);
  };
  /** A job only one invented handyman can do, who has saved no working days, held for him. */
  async function heldJob() {
    const skill = `held_days_${Math.random().toString(36).slice(2)}`;
    const partyId = await addTestHandyman(t.db, seeded.first, {
      skills: [skill],
      days: [],
      now: NOW,
      displayName: 'Test Handyman No Days',
    });
    const jobId = await addTestJob(t.db, seeded.first, {
      skills: [skill],
      priced: true,
      customerPartyId: seeded.first.parties.customer,
    });
    const step = await withBusiness(t.db, seeded.first, (scope) =>
      startOfferChain(scope, { jobId, by }, NOW),
    );
    expect(step.outcome).toBe('held');
    return { jobId, partyId };
  }

  it('is on the queue as waiting for his days, never as nobody to offer, and is watched rather than needing Ben', async () => {
    const before = await home();
    const { jobId } = await heldJob();

    const item = await card(jobId);
    expect(item).toMatchObject({ kind: 'unassigned', reason: 'awaiting_handyman_days' });
    expect(item?.kind === 'unassigned' ? item.offers : []).toMatchObject([
      { contractorName: 'Test Handyman No Days', rank: 1, response: null, awaitingDays: true },
    ]);

    const view = await home();
    // Amber on the board, and not one of the things that need him.
    expect(view.unheld.find((row) => row.jobId === jobId)?.flag).toEqual({
      tone: 'amber',
      watch: 'awaiting_handyman_days',
    });
    expect(view.proposals.map((proposal) => proposal.jobId)).not.toContain(jobId);
    expect(view.judgement.map((entry) => entry.jobId)).not.toContain(jobId);
    expect(view.numbers.needsYou).toBe(before.numbers.needsYou);
    // It is the handyman's move, not Ben's.
    const onFlow = view.flow.flatMap((segment) => segment.jobs).find((row) => row.jobId === jobId);
    expect(onFlow).toMatchObject({ turn: 'handyman' });
  });

  it('can still be offered round by Ben: with nobody else it becomes the nobody-to-offer card', async () => {
    const { jobId } = await heldJob();
    const item = (await card(jobId))!;
    const response = await reassign(item.id, { reoffer: true });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ outcome: 'escalated' });
    expect(await card(jobId)).toMatchObject({ reason: 'nobody_to_offer' });
    const view = await home();
    expect(view.proposals.map((proposal) => proposal.jobId)).toContain(jobId);
  });

  it('can still be given to another handyman by Ben, which ends the hold', async () => {
    const { jobId } = await heldJob();
    const item = (await card(jobId))!;
    const response = await reassign(item.id, { contractorPartyId: seeded.first.parties.contractor });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ outcome: 'assigned' });
    expect(await card(jobId)).toBeUndefined();
    expect(await t.admin(`select response, awaiting_days from offers where job_id = $1`, [jobId])).toEqual([
      { response: 'lapsed', awaiting_days: true },
    ]);
  });
});
