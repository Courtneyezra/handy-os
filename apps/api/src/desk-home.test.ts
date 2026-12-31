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
  HOME_DONE_LIMIT,
  isNoteItem,
  STRICT_HANDOFFS_ACTOR,
  systemActor,
  type HomeProposal,
} from '@handy-os/contracts';
import { closeCallCards } from '@handy-os/comms';
import { appendEvent, schema, withBusiness, type BusinessScope } from '@handy-os/db';
import { createTestDatabase, seedTestBusinesses } from '@handy-os/db/testing';
import {
  holdingExceptions,
  openEnquiryJob,
  projectEnquiry,
  raiseException,
  raiseAddressMissing,
  raiseUnassigned,
  recordAgentDecision,
  recordFact,
  resolveException,
} from '@handy-os/desk';
import { loadJourneys, playJourney, type BeatObservation, type JourneyDoor } from '@handy-os/evals';
import { openConversation } from '@handy-os/desk/testing';
import { createParty, createStubAuthProvider, linkLogin } from '@handy-os/identity';
import { memoryObjectStore } from '@handy-os/money';
import { recordImportedBooking } from '@handy-os/scheduling';
import { and, eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from './app';
import { seedDashboardFixtures, type DashboardFixtures } from './fixtures';

/** Monday 26 October 2026, 10:00 in the UK (GMT). */
const NOW = new Date('2026-10-26T10:00:00Z');
const ORIGIN = 'https://api.handy-os.example.invalid';
const by = systemActor('desk-home-test');
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const ago = (minutes: number) => new Date(NOW.getTime() - minutes * MINUTE);

let t: Awaited<ReturnType<typeof createTestDatabase>>;
let seeded: Awaited<ReturnType<typeof seedTestBusinesses>>;
let fixtures: { first: DashboardFixtures; second: DashboardFixtures };
let clock = NOW;

const LOGINS = ['ben', 'handyman', 'customer'] as const;
type Login = (typeof LOGINS)[number];

// Each request builds its app, so a login runs a day past the clock the test has set. A fixed
// date fails once a test sets the clock to the real time and the calendar passes that date.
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
            { provider: 'clerk', subject: `user_${login}`, expiresAt: new Date(clock.getTime() + DAY) },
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
    // The customer's name is on Latest by the approved plan (HAO-525); contact details never are.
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

/**
 * Intent: HAO-1118's Ask the desk bar (captain, 28 Dec 2026: answers only): it answers what is waiting
 * from the real queue, finds customers and says what the watch did, and refuses every request to act
 * without writing anything.
 */
type AskReply = { kind: 'answer' | 'refused'; text: string; rows: { label: string; partyId: string }[] };

describe('Ask the desk', () => {
  const ask = async (text: string, as: Login = 'ben') =>
    (await (await request('POST', API_ROUTES.deskAsk.path, as, { text })).json()) as AskReply;
  const eventCount = async () =>
    (
      await t.admin<{ n: number }>(`select count(*)::int as n from events where business_id = $1`, [
        seeded.first.businessId,
      ])
    )[0]!.n;
  const queued = async () =>
    (
      await t.admin<{ n: number }>(`select count(*)::int as n from queue.jobs where business_id = $1`, [
        seeded.first.businessId,
      ])
    )[0]!.n;
  const customerName = async () =>
    (
      await t.admin<{ name: string }>(
        `select display_name as name from parties where business_id = $1 and id = $2`,
        [seeded.first.businessId, seeded.first.parties.customer],
      )
    )[0]!.name;

  it('counts the stacks of desk cards open in the queue Today reads, notes left out', async () => {
    const queue = ExceptionsView.parse(
      await (await request('GET', API_ROUTES.deskExceptions.path, 'ben')).json(),
    );
    const stacks = new Set(
      queue.items
        .filter((item) => item.assignee === 'desk' && !isNoteItem(item))
        .map((item) => item.customerPartyId ?? item.job?.jobId ?? item.conversationId ?? item.id),
    ).size;
    const answer = await ask('What is waiting on me?');
    expect(stacks).toBeGreaterThan(0);
    expect(answer).toMatchObject({ kind: 'answer' });
    expect(answer.text).toMatch(new RegExp(`^${stacks} stacks? of desk cards (is|are) open`));
  });

  it('adds one stack for a customer’s two jobs, and none for a founder card or a note', async () => {
    const first = Number(/^(\d+)/.exec((await ask('what is waiting')).text)?.[1] ?? 0);
    await withBusiness(t.db, seeded.first, async (scope) => {
      const newCustomer = async (displayName: string) => {
        const partyId = await createParty(scope, { displayName, createdFrom: 'staff', by });
        return { partyId, jobId: (await openEnquiryJob(scope, { customerPartyId: partyId, by })).jobId };
      };
      const stacked = await newCustomer('Stack Sample');
      await raiseUnassigned(scope, { jobId: stacked.jobId, reason: 'offers_ran_out', by, at: NOW });
      const again = await openEnquiryJob(scope, { customerPartyId: stacked.partyId, by });
      await raiseAddressMissing(scope, { jobId: again.jobId, by, at: NOW });
      await raiseException(scope, {
        jobId: (await newCustomer('Founder Sample')).jobId,
        kind: 'held',
        reason: 'late_no_day',
        context: {},
        key: 'held:late_no_day:ask-count-founder',
        assignee: 'founder',
        by,
        at: NOW,
      });
      await raiseException(scope, {
        jobId: (await newCustomer('Note Sample')).jobId,
        kind: 'held',
        reason: 'late_start',
        context: {},
        key: 'held:late_start:ask-count-note',
        by,
        at: NOW,
      });
    });
    expect((await ask('what is waiting')).text).toMatch(
      new RegExp(`^${first + 1} stacks? of desk cards (is|are) open\\.$`),
    );
  });

  it('says when more customers match than it lists, and lists the first five by name', async () => {
    const names = ['Capped Sample A', 'Capped Sample B', 'Capped Sample C'];
    for (const suffix of ['D', 'E', 'F', 'G'] as const) names.push(`Capped Sample ${suffix}`);
    for (const displayName of [...names].reverse())
      await withBusiness(t.db, seeded.first, async (scope) => {
        const partyId = await createParty(scope, { displayName, createdFrom: 'staff', by });
        const conversationId = randomUUID();
        await scope.tx
          .insert(schema.conversations)
          .values({ id: conversationId, businessId: scope.businessId, partyId });
        await appendEvent(scope, {
          type: 'conversation.opened',
          actor: by,
          subjectId: conversationId,
          payload: { partyId },
          idempotencyKey: `ask-capped:${conversationId}`,
          occurredAt: NOW,
        });
      });
    const answer = await ask('find Capped Sample');
    expect(answer.rows.map((row) => row.label)).toEqual(names.slice(0, 5));
    expect(answer.text).toMatch(/^More than 5 customers match/);
    expect((await ask('find Capped Sample G')).text).toMatch(/^1 customer matches/);
  });

  it('finds a customer by name, and says so when none matches', async () => {
    const name = await customerName();
    expect(await ask(`find ${name}`)).toMatchObject({
      kind: 'answer',
      rows: [{ label: name, partyId: seeded.first.parties.customer }],
    });
    expect(await ask('find Zebediah Nobody')).toMatchObject({ kind: 'answer', rows: [] });
  });

  it('offers neither a staff record nor a handyman as a customer, though each has a chat', async () => {
    for (const partyId of [seeded.first.parties.operator, seeded.first.parties.contractor])
      await withBusiness(t.db, seeded.first, async (scope) => {
        const conversationId = randomUUID();
        await scope.tx
          .insert(schema.conversations)
          .values({ id: conversationId, businessId: scope.businessId, partyId });
        await appendEvent(scope, {
          type: 'conversation.opened',
          actor: by,
          subjectId: conversationId,
          payload: { partyId },
          idempotencyKey: `ask-staff-chat:${conversationId}`,
          occurredAt: NOW,
        });
      });
    for (const partyId of [seeded.first.parties.operator, seeded.first.parties.contractor]) {
      const [row] = await t.admin<{ name: string }>(
        `select display_name as name from parties where business_id = $1 and id = $2`,
        [seeded.first.businessId, partyId],
      );
      expect((await ask(`find ${row!.name}`)).rows, row!.name).toEqual([]);
    }
  });

  it('answers a question that holds an action word, and does not act on it', async () => {
    expect((await ask('what is waiting on a refund?')).kind).toBe('answer');
    expect((await ask(`who can take over ${await customerName()}?`)).kind).toBe('answer');
  });

  it('points a request to the chat or to its card, with or without a question mark', async () => {
    const name = await customerName();
    for (const line of [`Could you hand ${name} back?`, `hand ${name} back.`, `take over ${name}?`])
      expect((await ask(line)).text, line).toMatch(/customer’s chat or record/);
    for (const line of [
      'give her a discount',
      'Would you refund her?',
      'refund her!',
      `take a payment for ${name}`,
    ])
      expect((await ask(line)).text, line).toMatch(/its own card/);
  });

  it('refuses every line that asks it to act, writes nothing and queues nothing', async () => {
    const before = [await eventCount(), await queued()];
    const name = await customerName();
    for (const line of [
      `take over ${name}`,
      `hand ${name} back`,
      `note on ${name}: asked for a refund last year`,
      `refund ${name}`,
      'send her a message',
      'give her a discount',
      'book Tuesday',
      `take over ${name} and refund her`,
    ]) {
      const answer = await ask(line);
      expect(answer.kind, line).toBe('refused');
      expect(answer.rows, line).toEqual([]);
    }
    expect((await ask('Tidy up')).kind).toBe('answer');
    expect([await eventCount(), await queued()]).toEqual(before);
  });

  it('is Ben’s alone', async () => {
    expect(
      (await request('POST', API_ROUTES.deskAsk.path, 'handyman', { text: 'what is waiting' })).status,
    ).toBe(403);
    expect((await request('POST', API_ROUTES.deskAsk.path, 'ben', { text: '  ' })).status).toBe(400);
  });
});

/**
 * The report that "Team" was empty and "Activity" held nothing (2 Dec 2026): both come from this
 * one read. These two add rows, so they run after the counts above.
 */
describe('Team and Activity hold what there is', () => {
  it('loads when a job on the queue is titled by all its quote lines', async () => {
    const business = seeded.first;
    const lines = [
      'Replace the leaking kitchen mixer tap and its isolation valves',
      'Put up four floating shelves on the plasterboard wall in the study',
      'Re-hang the sticking bathroom door and fit a new latch',
      'Reseal round the bath and the shower tray with white silicone',
    ].map((title, index) => ({
      lineId: `line-${index}`,
      title,
      detail: '',
      category: 'plumbing_minor' as const,
      assumptions: [],
      notIncluded: [],
    }));
    const { file, turn } = openConversation(
      { personId: business.parties.customer, text: 'Several jobs at 24 Fiction Lane, Nottingham, NG1 1AA.' },
      { newId: () => randomUUID() },
    );
    for (const [key, value] of [
      ['job_type', 'Several repairs'],
      ['location', 'NG1 1AA'],
      [
        'service_address',
        JSON.stringify({ line1: '24 Fiction Lane', town: 'Nottingham', postcode: 'NG1 1AA' }),
      ],
    ] as const)
      recordFact(file, { key, value, source: { kind: 'thread', turnId: turn.id }, by: 'scoping' });
    const jobId = await withBusiness(t.db, business, async (scope) => {
      const opened = await openEnquiryJob(scope, { customerPartyId: business.parties.customer, by });
      await projectEnquiry(scope, { jobId: opened.jobId, file, by, lines });
      await raiseUnassigned(scope, { jobId: opened.jobId, reason: 'offers_ran_out', by, at: NOW });
      return opened.jobId;
    });
    const view = await home();
    const listed = view.proposals.find((proposal) => 'jobId' in proposal && proposal.jobId === jobId);
    expect(listed).toMatchObject({ title: lines.map((line) => line.title).join('; ') });
  });

  it('lists a follow-up the desk sent, however many other messages were recorded after it', async () => {
    const message = (key: string, sender: string, at: Date) =>
      withBusiness(t.db, seeded.first, (scope) =>
        appendEvent(scope, {
          type: 'turn.recorded',
          actor: by,
          subjectId: seeded.first.outboundTurnId,
          jobId: seeded.first.jobId,
          payload: {
            conversationId: seeded.first.conversationId,
            direction: 'outbound',
            channel: 'whatsapp',
            sender,
          },
          idempotencyKey: `desk-home-message:${key}`,
          occurredAt: at,
        }),
      );
    const chase = await message('chase', 'system.quote_followup', ago(30));
    for (let reply = 0; reply <= HOME_DONE_LIMIT * 4; reply += 1)
      await message(`reply-${reply}`, 'agent.desk', ago(20));
    expect((await home()).done).toContainEqual(expect.objectContaining({ id: chase.id, kind: 'chased' }));
  });

  // The approved call-card rules (5 Dec 2026): each card the system closes is listed in Activity.
  it('lists a call card the system closed, under its job', async () => {
    // Raised before the message the customer then sent, and left open.
    await withBusiness(t.db, seeded.first, (scope) =>
      raiseException(scope, {
        kind: 'held',
        reason: 'call_back_now',
        key: 'desk-home:call-back',
        jobId: seeded.first.jobId,
        conversationId: seeded.first.conversationId,
        context: {},
        by,
        at: ago(200),
      }),
    );
    expect(await closeCallCards(t.db, seeded.first, { now: NOW })).toBe(1);
    expect((await home()).done).toContainEqual(
      expect.objectContaining({ kind: 'call_card_closed', jobId: seeded.first.jobId }),
    );
  });
});

/**
 * Change 1 of the approved plan for Ben's view (HAO-269): the Activity panel's notes, its Latest
 * list and the times its rows sort by. These add rows too, so they run last, in order.
 */
describe('what Activity reads', () => {
  const customer = () => seeded.first.parties.customer;
  let jobId: string;

  /** A job of hers being talked over, with nothing yet to quote. */
  beforeAll(async () => {
    clock = NOW;
    jobId = await withBusiness(t.db, seeded.first, async (scope) => {
      const opened = await openEnquiryJob(scope, { customerPartyId: customer(), by });
      await scope.tx
        .update(schema.jobs)
        .set({ stage: 'scoping' })
        .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, opened.jobId)));
      await appendEvent(scope, {
        type: 'job.stage_changed',
        actor: by,
        subjectId: opened.jobId,
        jobId: opened.jobId,
        payload: { from: 'enquiry', to: 'scoping' },
        idempotencyKey: `desk-home-scoping:${opened.jobId}`,
        occurredAt: ago(60),
      });
      return opened.jobId;
    });
  });

  /** A message on that job in her conversation, recorded as the channels record one. */
  const said = (direction: 'inbound' | 'outbound', at: Date, channel: 'whatsapp' | 'call' = 'whatsapp') =>
    withBusiness(t.db, seeded.first, async (scope) => {
      const id = randomUUID();
      await scope.tx.insert(schema.turns).values({
        id,
        businessId: scope.businessId,
        conversationId: seeded.first.conversationId,
        direction,
        approver: direction === 'outbound' ? by : null,
        channel,
        jobId,
        occurredAt: at,
        body: direction === 'inbound' ? 'The hall wants painting too.' : 'Which wall is it?',
        status: direction === 'inbound' ? 'received' : 'sent',
        retentionClass: 'conversation',
      });
      await appendEvent(scope, {
        type: 'turn.recorded',
        actor: by,
        subjectId: id,
        jobId,
        payload: { conversationId: seeded.first.conversationId, direction, channel, jobId },
        idempotencyKey: `desk-home-said:${id}`,
        occurredAt: at,
      });
      return id;
    });
  const flowJob = async (id: string) =>
    (await home()).flow.flatMap((segment) => segment.jobs).find((job) => job.jobId === id);

  it('says a chatting job waits on the customer once the desk has written, and on the desk once she answers', async () => {
    await said('outbound', ago(40));
    expect(await flowJob(jobId)).toMatchObject({
      turn: 'customer',
      waitingSince: ago(40).toISOString(),
      lastAt: ago(40).toISOString(),
      paid: false,
    });
    await said('inbound', ago(10));
    await said('inbound', ago(5));
    // She has waited since the first message the desk has not answered.
    expect(await flowJob(jobId)).toMatchObject({
      turn: 'desk',
      waitingSince: ago(10).toISOString(),
      lastAt: ago(5).toISOString(),
    });
  });

  it('says which job has money taken on it', async () => {
    expect((await flowJob(seeded.first.jobId))?.paid).toBe(true);
    expect((await flowJob(fixtures.first.jobs.fence))?.paid).toBe(false);
  });

  /** A message the handyman sends about the job, in his own thread. */
  const heSaid = (at: Date) =>
    withBusiness(t.db, seeded.first, async (scope) => {
      const conversationId = randomUUID();
      const partyId = seeded.first.parties.contractor;
      await scope.tx
        .insert(schema.conversations)
        .values({ id: conversationId, businessId: scope.businessId, partyId, jobId });
      await appendEvent(scope, {
        type: 'conversation.opened',
        actor: by,
        subjectId: conversationId,
        jobId,
        payload: { partyId },
        idempotencyKey: `desk-home-thread:${conversationId}`,
        occurredAt: at,
      });
      const id = randomUUID();
      await scope.tx.insert(schema.turns).values({
        id,
        businessId: scope.businessId,
        conversationId,
        direction: 'inbound',
        channel: 'whatsapp',
        jobId,
        occurredAt: at,
        body: 'I can do Thursday.',
        status: 'received',
        retentionClass: 'conversation',
      });
      await appendEvent(scope, {
        type: 'turn.recorded',
        actor: by,
        subjectId: id,
        jobId,
        payload: { conversationId, direction: 'inbound', channel: 'whatsapp', jobId },
        idempotencyKey: `desk-home-said:${id}`,
        occurredAt: at,
      });
    });

  it('lists messages in a row as one line, calls apart, and a handyman setting off by name', async () => {
    await said('outbound', ago(4));
    await heSaid(ago(3));
    await said('inbound', ago(2), 'call');
    await withBusiness(t.db, seeded.first, (scope) =>
      appendEvent(scope, {
        type: 'job.progress_reported',
        actor: `party:${seeded.first.parties.contractor}`,
        subjectId: jobId,
        jobId,
        payload: { step: 'on_my_way' },
        idempotencyKey: `desk-home-set-off:${jobId}`,
        occurredAt: ago(1),
      }),
    );
    const view = await home();
    const mine = view.done.filter((item) => item.jobId === jobId);
    expect(mine.map((item) => [item.kind, item.at])).toEqual([
      ['set_off', ago(1).toISOString()],
      ['customer_called', ago(2).toISOString()],
      ['customer_wrote', ago(5).toISOString()],
    ]);
    expect(mine[0]!.handymanName).toBe(
      view.team.find((man) => man.partyId === seeded.first.parties.contractor)!.name,
    );
    // Every item names the job's customer, so the desk can show one row per customer.
    for (const item of mine) expect(item.customerPartyId).toBe(seeded.first.parties.customer);
    expect(mine[0]!.customerName).toBe(
      (
        await withBusiness(t.db, seeded.first, (scope) =>
          scope.tx.select().from(schema.parties).where(eq(schema.parties.id, seeded.first.parties.customer)),
        )
      )[0]!.displayName,
    );
    expect(view.doneSince).toBeNull();
    // His own thread on the job is no customer's message, and she has waited only since her call.
    expect(await flowJob(jobId)).toMatchObject({ turn: 'desk', waitingSince: ago(2).toISOString() });
  });

  it('lists a new enquiry', async () => {
    // An enquiry is recorded at the moment it opens, so this reads the week it opened in.
    clock = new Date();
    const opened = await withBusiness(t.db, seeded.first, (scope) =>
      openEnquiryJob(scope, { customerPartyId: customer(), by }),
    );
    clock = new Date();
    expect((await home()).done).toContainEqual(
      expect.objectContaining({ kind: 'enquiry', jobId: opened.jobId }),
    );
    clock = NOW;
  });

  // The owner's approved plan: what the desk now handles itself is listed in Ben's Activity.
  it('lists a stop the desk honoured, and a card it closed because it handles the matter', async () => {
    const stop = await said('inbound', ago(2));
    await withBusiness(t.db, seeded.first, async (scope) => {
      await recordAgentDecision(scope, {
        turnId: stop,
        jobId,
        agent: 'router',
        action: 'communication.classified',
        autonomy: 'auto',
        arguments: { kind: 'all_contact', blocked: true, previousControl: 'agent' },
        rationale: 'a sure stop, honoured',
        idempotencyKey: `desk-home-stop:${stop}`,
        at: ago(2),
      });
      const card = await raiseException(scope, {
        kind: 'held',
        reason: 'lead_flag',
        key: `desk-home:handoff:${jobId}`,
        jobId,
        context: {},
        by,
        at: ago(1),
      });
      await resolveException(scope, {
        key: card.key,
        resolution: 'cleared',
        keepHold: true,
        by: STRICT_HANDOFFS_ACTOR,
        at: ago(1),
      });
    });
    const kinds = (await home()).done.filter((item) => item.jobId === jobId).map((item) => item.kind);
    expect(kinds).toEqual(expect.arrayContaining(['stop_honoured', 'handoff_card_closed']));
  });

  it('keeps a note off Ben’s list and his brief, holds no invoice for it and closes it unwritten', async () => {
    const raise = (reason: string) =>
      withBusiness(t.db, seeded.first, (scope) =>
        raiseException(scope, {
          kind: 'held',
          reason,
          key: `desk-home:${reason}`,
          jobId,
          context: {},
          by,
          at: ago(1),
        }),
      );
    const holding = () => withBusiness(t.db, seeded.first, (scope) => holdingExceptions(scope, jobId));
    const resolve = (id: string) =>
      request(
        'POST',
        API_ROUTES.resolveException.path.replace(':exceptionId', encodeURIComponent(id)),
        'ben',
        { resolution: 'cleared' },
      );
    const before = (await home()).numbers.needsYou;
    const note = await raise('regulated_work');
    expect(await holding()).toBe(0);
    const view = await home();
    expect(view.numbers.needsYou).toBe(before);
    expect(await flowJob(jobId)).toMatchObject({ stuck: false });
    const brief = await request('GET', API_ROUTES.deskBrief.path, 'ben');
    const briefed = ((await brief.json()) as { items: { id: string }[] }).items.map((item) => item.id);
    expect(briefed).not.toContain(note.key);
    expect((await resolve(note.key)).status).toBe(200);

    // A card that asks something of him still holds the invoice and still wants his words.
    const card = await raise('quote_wait');
    expect(await holding()).toBe(1);
    expect((await resolve(card.key)).status).toBe(400);
  });

  it('cuts a long latest list at its limit and says how far back it goes', async () => {
    const call = await said('inbound', ago(3), 'call');
    const at = (index: number) => new Date(NOW.getTime() - (HOME_DONE_LIMIT + 1 - index) * 100);
    await withBusiness(t.db, seeded.first, async (scope) => {
      // One more call than the list holds, each after a message back, so no two run together.
      for (let index = 0; index <= HOME_DONE_LIMIT; index += 1)
        for (const direction of ['outbound', 'inbound'] as const)
          await appendEvent(scope, {
            type: 'turn.recorded',
            actor: by,
            subjectId: call,
            jobId,
            payload: { conversationId: seeded.first.conversationId, direction, channel: 'call', jobId },
            idempotencyKey: `desk-home-many:${direction}:${index}`,
            occurredAt: at(index),
          });
    });
    const view = await home();
    expect(view.done).toHaveLength(HOME_DONE_LIMIT);
    expect(view.done[0]!.at).toBe(at(HOME_DONE_LIMIT).toISOString());
    expect(view.doneSince).toBe(at(1).toISOString());
  });
});

/**
 * Journey ask-the-desk-bar (rulebook T7), played through the real routes: the one test that the bar
 * answers and refuses without writing, and that no line typed there takes over a chat.
 */
describe('the signed Ask the desk journey', () => {
  it('plays ask-the-desk-bar', async () => {
    const loaded = loadJourneys();
    expect(loaded.problems).toEqual([]);
    const journey = loaded.journeys.find((candidate) => candidate.id === 'ask-the-desk-bar')!;
    const eventCount = async () =>
      (
        await t.admin<{ n: number }>(`select count(*)::int as n from events where business_id = $1`, [
          seeded.first.businessId,
        ])
      )[0]!.n;
    const [customer] = await t.admin<{ name: string }>(
      `select display_name as name from parties where business_id = $1 and id = $2`,
      [seeded.first.businessId, seeded.first.parties.customer],
    );
    const name = customer!.name;
    const heldByBen = async () => {
      const [row] = await t.admin<{ actor: string }>(
        `select actor from events where business_id = $1 and type = 'human.took_thread' and subject_id = $2 order by seq desc limit 1`,
        [seeded.first.businessId, seeded.first.conversationId],
      );
      const [conversation] = await t.admin<{ control: string }>(
        `select control from conversations where business_id = $1 and id = $2`,
        [seeded.first.businessId, seeded.first.conversationId],
      );
      return conversation!.control === 'human' && row?.actor === `party:${seeded.first.parties.operator}`;
    };
    const door: JourneyDoor = {
      prepare: async () => undefined,
      play: async (beat) => {
        const seen = {
          received: [] as string[],
          channel: null,
          template: null,
          forBen: false,
        } as BeatObservation;
        if (beat.do === 'ben_asks') {
          const before = await eventCount();
          const queue = ExceptionsView.parse(
            await (await request('GET', API_ROUTES.deskExceptions.path, 'ben')).json(),
          );
          const pile = new Set(
            queue.items
              .filter((item) => item.assignee === 'desk' && !isNoteItem(item))
              .map((item) => item.customerPartyId ?? item.job?.jobId ?? item.conversationId ?? item.id),
          ).size;
          const [mark] = await t.admin<{ seq: string }>(
            `select coalesce(max(seq), 0) as seq from events where business_id = $1`,
            [seeded.first.businessId],
          );
          const response = await request('POST', API_ROUTES.deskAsk.path, 'ben', {
            text: beat.text.replaceAll('{customer}', name),
          });
          expect(response.status).toBe(200);
          const last = (await response.json()) as AskReply;
          seen.received = [last.text];
          seen.askAnswered = last.kind;
          seen.askWrites = (await eventCount()) - before;
          seen.askCountsPile = last.text.startsWith(`${pile} stack`);
          seen.noWatchEvents =
            (
              await t.admin<{ n: number }>(
                `select count(*)::int as n from events where business_id = $1 and seq > $2
                   and (type = 'casefile.recorded' or (type = 'agent.decided' and payload->>'skill' = 'watch') or type = 'exception.resolved')`,
                [seeded.first.businessId, mark!.seq],
              )
            )[0]!.n === 0;
        }
        seen.threadHeldByBen = await heldByBen();
        return seen;
      },
    };
    const report = await playJourney(door, journey);
    expect(report.failures).toEqual([]);
  });
});
