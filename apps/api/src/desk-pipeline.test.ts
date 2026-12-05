/**
 * The Pipeline tab's cards (`deskHome.pipeline`), as the approved plan for the tab sets them: each
 * live job shows once and in the right place, a job moves when its state changes, a held job shows
 * its reason, a note about a job holds nothing, and a call with no job yet still shows.
 *
 * The embedded test Postgres, the dashboard fixtures, and the fake providers for the one quote that is
 * really delivered. Everyone is invented, on Ofcom's drama numbers.
 */
import { randomUUID } from 'node:crypto';
import { receiveMessage } from '@handy-os/comms';
import { createFakeProviders } from '@handy-os/comms/testing';
import { DeskHomeView, systemActor, type BridgeStatus, type PipelineCard } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness, type BusinessScope } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { raiseComplaintWithHandyman, raiseException, raiseLeadFlag, raiseUnassigned } from '@handy-os/desk';
import { approveForPicks, deliverQuoteNow, loadQuoteForJob } from '@handy-os/quoting';
import { priceTestJob } from '@handy-os/quoting/testing';
import { recordImportedBooking } from '@handy-os/scheduling';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedDashboardFixtures, type DashboardFixtures } from './fixtures';
import { deskHome } from './views/home';

const BY = systemActor('desk-pipeline-test');
/** Monday 26 October 2026, 10:00 in the UK (GMT). */
const NOW = new Date('2026-10-26T10:00:00Z');
const ago = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000);

let t: TestDatabase;
let business: SeededBusiness;
let fixtures: DashboardFixtures;
let serial = 500;

const read = (): Promise<DeskHomeView> =>
  withBusiness(t.db, business, async (scope) => DeskHomeView.parse(await deskHome(scope, NOW)));
const cardsOf = async (jobId: string): Promise<PipelineCard[]> =>
  (await read()).pipeline.filter((card) => card.jobId === jobId);
const write = <T>(run: (scope: BusinessScope) => Promise<T>) => withBusiness(t.db, business, run);

/** An invented customer who has written once, before there is any job. */
async function customer(at: Date) {
  const phone = `+447700900${serial++}`;
  const arrived = await receiveMessage(
    t.db,
    business,
    {
      channel: 'whatsapp',
      from: `whatsapp:${phone}`,
      to: `whatsapp:${business.businessPhone}`,
      body: 'Can you help with a shelf?',
      profileName: 'Alex Example',
      providerMessageId: `SM${randomUUID().replaceAll('-', '')}`,
    },
    { now: () => at },
  );
  if (arrived.outcome !== 'recorded') throw new Error(`the message was ${arrived.outcome}`);
  return arrived;
}
type Customer = Awaited<ReturnType<typeof customer>>;

async function openJob(who: Customer, title: string, createdAt: Date): Promise<string> {
  const jobId: string = randomUUID();
  await write(async (scope) => {
    const objectiveId = randomUUID();
    await scope.tx.insert(schema.objectives).values({
      id: objectiveId,
      businessId: scope.businessId,
      title,
      requestedByPartyId: who.partyId,
    });
    await appendEvent(scope, {
      type: 'objective.created',
      actor: BY,
      subjectId: objectiveId,
      payload: {},
      idempotencyKey: `pipeline:objective:${objectiveId}`,
    });
    await scope.tx.insert(schema.jobs).values({
      id: jobId,
      businessId: scope.businessId,
      objectiveId,
      propertyId: business.propertyId,
      customerPartyId: who.partyId,
      stage: 'enquiry',
      createdAt,
    });
    await appendEvent(scope, {
      type: 'job.created',
      actor: BY,
      subjectId: jobId,
      payload: { objectiveId, stage: 'enquiry' },
      idempotencyKey: `pipeline:job:${jobId}`,
      jobId,
    });
  });
  return jobId;
}

/** One message or call on a job's conversation with its customer. */
async function say(
  who: Customer,
  jobId: string,
  turn: {
    direction: 'inbound' | 'outbound';
    channel: 'whatsapp' | 'sms' | 'call';
    at: Date;
    approver?: string;
  },
) {
  await write(async (scope) => {
    const [first] = await scope.tx
      .select({ identifier: schema.turns.partyIdentifierId })
      .from(schema.turns)
      .where(and(eq(schema.turns.businessId, scope.businessId), eq(schema.turns.id, who.turnId)));
    const id = randomUUID();
    await scope.tx.insert(schema.turns).values({
      id,
      businessId: scope.businessId,
      conversationId: who.conversationId,
      direction: turn.direction,
      channel: turn.channel,
      partyIdentifierId: first!.identifier,
      status: turn.direction === 'outbound' ? 'sent' : 'received',
      body: 'An invented message.',
      approver: turn.approver ?? (turn.direction === 'outbound' ? 'agent:lead' : null),
      retentionClass: 'conversation',
      jobId,
      occurredAt: turn.at,
    });
    await appendEvent(scope, {
      type: 'turn.recorded',
      actor: BY,
      subjectId: id,
      jobId,
      payload: {
        conversationId: who.conversationId,
        direction: turn.direction,
        channel: turn.channel,
        jobId,
      },
      idempotencyKey: `pipeline:turn:${id}`,
      occurredAt: turn.at,
    });
  });
}

async function rings(
  who: Customer,
  call: { status: BridgeStatus; at: Date; jobId?: string },
): Promise<string> {
  const id: string = randomUUID();
  const over = !['ringing_assignee', 'ringing_business', 'connecting', 'connected'].includes(call.status);
  await write(async (scope) => {
    await scope.tx.insert(schema.bridgeCalls).values({
      id,
      businessId: scope.businessId,
      customerPartyId: who.partyId,
      conversationId: who.conversationId,
      jobId: call.jobId ?? null,
      direction: 'inbound',
      status: call.status,
      runId: `pipeline:${id}`,
      whisper: '',
      occurredAt: call.at,
      updatedAt: call.at,
      endedAt: over ? call.at : null,
    });
    await appendEvent(scope, {
      type: 'bridge.opened',
      actor: BY,
      subjectId: id,
      payload: { direction: 'inbound', status: call.status },
      idempotencyKey: `bridge.opened:${id}`,
      occurredAt: call.at,
      channel: 'call',
      partyId: who.partyId,
      ...(call.jobId ? { jobId: call.jobId } : {}),
    });
  });
  return id;
}

async function moveStage(jobId: string, from: 'enquiry' | 'accepted', to: 'accepted' | 'scheduled') {
  await write(async (scope) => {
    await scope.tx
      .update(schema.jobs)
      .set({ stage: to })
      .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
    await appendEvent(scope, {
      type: 'job.stage_changed',
      actor: BY,
      subjectId: jobId,
      jobId,
      payload: { from, to },
      idempotencyKey: `pipeline:stage:${jobId}:${to}`,
    });
  });
}

beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
  fixtures = await seedDashboardFixtures(t.db, business, NOW);
}, 120_000);
afterAll(() => t?.close());

describe('the pipeline', () => {
  it('shows each live job once, in one place, and a held one with its reason', async () => {
    const { pipeline } = await read();
    const { jobs } = fixtures;
    const places = Object.fromEntries(
      Object.entries(jobs).map(([name, jobId]) => [
        name,
        pipeline.filter((card) => card.jobId === jobId).map((card) => card.place),
      ]),
    );
    expect(places).toEqual({
      doors: ['pricing'],
      grout: ['pricing'],
      worktop: ['booked'],
      fence: ['on_hold'],
      window: ['on_hold'],
      shelves: ['pricing'],
      gutter: ['pricing'],
    });
    expect(pipeline.find((card) => card.jobId === jobs.fence)).toMatchObject({
      title: 'Repair the garden fence',
      district: 'NG5',
      hold: { kind: 'unassigned', reason: 'offers_ran_out' },
      since: '2026-10-26T08:30:00.000Z',
    });
    expect(pipeline.find((card) => card.jobId === jobs.window)?.hold).toEqual({
      kind: 'unassigned',
      reason: 'nobody_to_offer',
    });
    expect(pipeline.find((card) => card.jobId === jobs.grout)?.hold).toBeNull();
    expect(new Set(pipeline.map((card) => card.key)).size).toBe(pipeline.length);
  });

  it('moves a job from its first message to booked as its state changes', async () => {
    const who = await customer(ago(50));
    const jobId = await openJob(who, 'Put up a shelf', ago(50));
    const at = async () =>
      (await cardsOf(jobId)).map(({ place, standing, since }) => ({ place, standing, since }));

    await say(who, jobId, { direction: 'inbound', channel: 'whatsapp', at: ago(50) });
    expect(await at()).toEqual([
      { place: 'messages', standing: 'first_message', since: ago(50).toISOString() },
    ]);

    await say(who, jobId, { direction: 'outbound', channel: 'whatsapp', at: ago(40) });
    expect(await at()).toEqual([
      { place: 'chatting', standing: 'customer_turn', since: ago(40).toISOString() },
    ]);

    await say(who, jobId, { direction: 'inbound', channel: 'whatsapp', at: ago(30) });
    expect(await at()).toEqual([
      { place: 'chatting', standing: 'desk_replying', since: ago(30).toISOString() },
    ]);

    const quote = await write(async (scope) => {
      await priceTestJob(scope, jobId);
      const priced = (await loadQuoteForJob(scope, jobId))!;
      return { jobId, versionId: priced.current!.id, quoteId: priced.quoteId };
    });
    expect(await at()).toMatchObject([{ place: 'pricing', standing: 'quote_drafted' }]);

    await write(async (scope) => {
      if (!(await approveForPicks(scope, quote.versionId, ago(20)))) throw new Error('not approved');
    });
    const delivered = await deliverQuoteNow(t.db, business, {
      ...quote,
      providers: createFakeProviders(),
      publicSiteOrigin: 'https://quotes.example.invalid',
      now: ago(20),
    });
    expect(delivered.outcome).toBe('sent');
    expect(await at()).toMatchObject([{ place: 'sent', standing: 'quote_sent' }]);

    await moveStage(jobId, 'enquiry', 'accepted');
    expect(await at()).toMatchObject([{ place: 'paid', standing: 'needs_handyman' }]);

    const handyman = business.parties.contractor;
    await write(async (scope) => {
      const id = randomUUID();
      await scope.tx.insert(schema.assignments).values({
        id,
        businessId: scope.businessId,
        jobId,
        contractorPartyId: handyman,
        role: 'lead',
        assignedAt: ago(10),
      });
      await appendEvent(scope, {
        type: 'assignment.made',
        actor: BY,
        subjectId: id,
        jobId,
        payload: { jobId, contractorPartyId: handyman, role: 'lead' },
        idempotencyKey: `pipeline:assignment:${id}`,
      });
    });
    expect(await at()).toMatchObject([{ place: 'paid', standing: 'needs_day' }]);

    await moveStage(jobId, 'accepted', 'scheduled');
    await write(async (scope) => {
      const booked = await recordImportedBooking(
        scope,
        { jobId, contractorPartyId: handyman, days: ['2026-10-28'], slot: 'pm', minutes: 60, by: BY },
        NOW,
      );
      if (!booked.bookingId) throw new Error(`not booked: ${booked.reason}`);
    });
    expect(await cardsOf(jobId)).toMatchObject([
      {
        place: 'booked',
        standing: 'booked',
        bookedDay: '2026-10-28',
        slot: 'pm',
        holder: expect.any(String),
      },
    ]);
  });

  it('holds a job on a card that stops it, whatever its stage, and not on a note about it', async () => {
    const who = await customer(ago(60));
    const jobId = await openJob(who, 'Fix a gate latch', ago(60));
    await say(who, jobId, { direction: 'inbound', channel: 'whatsapp', at: ago(60) });
    await say(who, jobId, { direction: 'outbound', channel: 'whatsapp', at: ago(55) });
    await write(async (scope) => {
      const about = { conversationId: who.conversationId, jobId, by: BY };
      await raiseLeadFlag(scope, { ...about, turnId: who.turnId, at: ago(45) });
      await raiseComplaintWithHandyman(scope, { ...about, turnId: who.turnId, at: ago(44) });
    });
    expect(await cardsOf(jobId)).toMatchObject([{ place: 'chatting', hold: null }]);

    await write((scope) => raiseUnassigned(scope, { jobId, reason: 'nobody_to_offer', by: BY, at: ago(15) }));
    const [held] = await cardsOf(jobId);
    expect(held).toMatchObject({
      place: 'on_hold',
      hold: { kind: 'unassigned', reason: 'nobody_to_offer' },
      since: ago(15).toISOString(),
    });
    expect(held?.exceptionId).toEqual(expect.any(String));
  });

  // The tab names a failed completion check as its card does, so it is told which face the card shows.
  it('says which completion check card holds a job', async () => {
    const who = await customer(ago(70));
    const jobId = await openJob(who, 'Fix a sticking door', ago(70));
    await write((scope) =>
      raiseException(scope, {
        kind: 'held',
        reason: 'completion_validation_failed',
        key: `completion_validation:${jobId}`,
        context: {},
        jobId,
        by: BY,
        at: ago(5),
      }),
    );
    expect((await cardsOf(jobId))[0]?.hold).toEqual({
      kind: 'held',
      reason: 'completion_validation_failed',
      check: 'unchecked',
    });
  });

  it('shows a call with no job yet while it rings or has just ended, and never a handyman’s', async () => {
    const ringing = await customer(ago(5));
    const missed = await customer(ago(40));
    const longGone = await customer(ago(200));
    const live = await rings(ringing, { status: 'ringing_assignee', at: ago(1) });
    const justMissed = await rings(missed, { status: 'missed', at: ago(30) });
    const old = await rings(longGone, { status: 'missed', at: ago(150) });
    const his = await rings(
      { ...ringing, partyId: business.parties.contractor },
      { status: 'ringing_assignee', at: ago(1) },
    );
    const { pipeline } = await read();
    const of = (bridge: string) => pipeline.filter((card) => card.key === `call:${bridge}`);
    expect(of(live)).toMatchObject([
      { place: 'calls', standing: 'ringing', jobId: null, callerPartyId: ringing.partyId },
    ]);
    expect(of(justMissed)).toMatchObject([{ place: 'calls', standing: 'missed_call' }]);
    expect(of(old)).toEqual([]);
    expect(of(his)).toEqual([]);
    expect(JSON.stringify(pipeline)).not.toMatch(/\+44|Alex Example/);
  });

  it('keeps a job that came in by a missed call under Calls in until somebody answers it', async () => {
    const who = await customer(ago(90));
    const jobId = await openJob(who, 'Rehang a cupboard door', ago(25));
    await say(who, jobId, { direction: 'inbound', channel: 'call', at: ago(25) });
    await rings(who, { status: 'missed', at: ago(25), jobId });
    // The call bridge's own "sorry we missed you" text answers nothing.
    await say(who, jobId, {
      direction: 'outbound',
      channel: 'sms',
      at: ago(24),
      approver: 'system:call_bridge',
    });
    expect(await cardsOf(jobId)).toMatchObject([{ place: 'calls', standing: 'missed_call' }]);

    await say(who, jobId, { direction: 'outbound', channel: 'sms', at: ago(10) });
    expect(await cardsOf(jobId)).toMatchObject([{ place: 'chatting', standing: 'customer_turn' }]);
  });
});
