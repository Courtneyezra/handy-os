/**
 * Intent (the captain's: conversations still under a handyman's control from the retired offer chain,
 * such as Wayne, Elizabeth and Payal, return to the desk so they are answered again): a customer
 * whose thread is held only by a handyman who accepted a retired one-at-a-time offer, on a job she
 * has not accepted, is the desk's again; a handyman who holds a job any other way, or after she
 * accepted, keeps it, and Ben's own takeover is left alone. Every person here is invented.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { liveJobsOf, receiveMessage, setConversationControl } from '@handy-os/comms';
import { systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { openEnquiryJob } from '@handy-os/desk';
import { priceTestJob } from '@handy-os/quoting/testing';
import { eq } from 'drizzle-orm';
import { returnRetiredOfferThreads } from './retired-offer-threads';

const TEST = systemActor('test');
const NOW = new Date('2026-12-06T10:00:00Z');
let t: TestDatabase;
let business: SeededBusiness;
let serial = 100;

beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
});
afterAll(() => t.close());

/** A customer with one job whose lead is the seeded handyman, from an old offer or not, and the thread under `control`. */
async function held(options: {
  fromOffer: boolean;
  stage?: 'quoted' | 'accepted';
  control?: 'handyman' | 'human';
}) {
  const phone = `+447700900${serial++}`;
  const arrived = await receiveMessage(
    t.db,
    business,
    {
      channel: 'whatsapp',
      from: `whatsapp:${phone}`,
      to: `whatsapp:${business.businessPhone}`,
      body: 'Hello',
      providerMessageId: randomUUID(),
    },
    { now: () => NOW },
  );
  if (arrived.outcome !== 'recorded') throw new Error(arrived.outcome);
  const contractorPartyId = business.parties.contractor;
  const jobId = await withBusiness(t.db, business, async (scope) => {
    const { jobId } = await openEnquiryJob(scope, { customerPartyId: arrived.partyId, by: TEST });
    if (options.stage) {
      await scope.tx.update(schema.jobs).set({ stage: options.stage }).where(eq(schema.jobs.id, jobId));
      await appendEvent(scope, {
        type: 'job.stage_changed',
        actor: TEST,
        subjectId: jobId,
        payload: { from: 'enquiry', to: options.stage },
        idempotencyKey: `test:stage:${jobId}`,
        jobId,
      });
    }
    let offerId: string | null = null;
    if (options.fromOffer) {
      offerId = randomUUID();
      await priceTestJob(scope, jobId);
      await scope.tx.insert(schema.offers).values({
        id: offerId,
        businessId: scope.businessId,
        jobId,
        contractorPartyId,
        rank: 1,
        offeredAt: new Date(NOW.getTime() - 3_600_000),
        expiresAt: new Date(NOW.getTime() - 1_800_000),
        response: 'accepted',
        respondedAt: new Date(NOW.getTime() - 3_000_000),
      });
      await appendEvent(scope, {
        type: 'offer.made',
        actor: TEST,
        subjectId: offerId,
        payload: { jobId, contractorPartyId, rank: 1 },
        idempotencyKey: `test:offer:${offerId}`,
        jobId,
      });
    }
    const assignmentId = randomUUID();
    await scope.tx.insert(schema.assignments).values({
      id: assignmentId,
      businessId: scope.businessId,
      jobId,
      contractorPartyId,
      role: 'lead',
      offerId,
      assignedAt: new Date(NOW.getTime() - 3_000_000),
    });
    await appendEvent(scope, {
      type: 'assignment.made',
      actor: TEST,
      subjectId: assignmentId,
      payload: { jobId, contractorPartyId, role: 'lead' },
      idempotencyKey: `test:assignment:${assignmentId}`,
      jobId,
    });
    await setConversationControl(scope, {
      conversationId: arrived.conversationId,
      control: options.control ?? 'handyman',
      by: TEST,
      at: new Date(NOW.getTime() - 2_900_000),
      jobId,
    });
    return jobId;
  });
  return { ...arrived, jobId };
}

const controlOf = async (conversationId: string) =>
  (
    await t.admin<{ control: string }>('select control from conversations where id = $1', [conversationId])
  )[0]!.control;
const live = (partyId: string) => withBusiness(t.db, business, (scope) => liveJobsOf(scope, partyId));

describe('a thread held by a handyman from a retired offer', () => {
  it('goes back to the desk, and the desk reads the customer as having no handyman job', async () => {
    const customer = await held({ fromOffer: true, stage: 'quoted' });
    expect(await live(customer.partyId)).toEqual([]);
    expect(await returnRetiredOfferThreads(t.db, business, { now: NOW })).toContain(customer.partyId);
    expect(await controlOf(customer.conversationId)).toBe('desk');
    const [lead] = await t.admin<{ released_at: string | null }>(
      'select released_at from assignments where job_id = $1',
      [customer.jobId],
    );
    expect(lead!.released_at).toBeNull();
  });

  it('stays with a handyman who took the job from the Feed', async () => {
    const customer = await held({ fromOffer: false, stage: 'quoted' });
    expect(await live(customer.partyId)).toHaveLength(1);
    expect(await returnRetiredOfferThreads(t.db, business, { now: NOW })).not.toContain(customer.partyId);
    expect(await controlOf(customer.conversationId)).toBe('handyman');
  });

  it('stays with him once the customer has accepted the job', async () => {
    const customer = await held({ fromOffer: true, stage: 'accepted' });
    expect(await live(customer.partyId)).toHaveLength(1);
    expect(await returnRetiredOfferThreads(t.db, business, { now: NOW })).not.toContain(customer.partyId);
    expect(await controlOf(customer.conversationId)).toBe('handyman');
  });

  it('leaves a thread Ben took himself', async () => {
    const customer = await held({ fromOffer: true, stage: 'quoted', control: 'human' });
    expect(await returnRetiredOfferThreads(t.db, business, { now: NOW })).not.toContain(customer.partyId);
    expect(await controlOf(customer.conversationId)).toBe('human');
  });
});
