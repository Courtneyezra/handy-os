/**
 * Intent: HAO-1265's fit list, item 5: a rule's action is read by job, and a payload names a job only
 * 27 of 92 kinds of work carry directly, so the rest resolve it from the row they name.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { systemActor } from '@handy-os/contracts';
import { attributeTurnToJob, keepInboundForRetry, receiveMessage } from '@handy-os/comms';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { ruleJobId } from './rule-jobs';

let t: TestDatabase;
let seeded: SeededBusinesses;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
}, 120_000);
afterAll(() => t.close());

const inFirst = <T>(work: Parameters<typeof withBusiness<T>>[2]) => withBusiness(t.db, seeded.first, work);

/** A row of the first business with a job, as its id and its job's id. */
const rowWithJob = async (table: string, jobColumn = 'job_id') => {
  const [row] = await t.admin<{ id: string; job: string }>(
    `select id, ${jobColumn} as job from ${table} where business_id = $1 and ${jobColumn} is not null limit 1`,
    [seeded.first.businessId],
  );
  expect(row, table).toBeTruthy();
  return row!;
};

describe('the job a piece of queued work is about', () => {
  it.each([
    ['invoice.remind', 'invoices', 'invoiceId'],
    ['checkout.expire', 'checkouts', 'checkoutId'],
    ['booking.reminder', 'bookings', 'bookingId'],
    ['picks.unclaimed', 'job_claims', 'claimId'],
    ['picks.gap_ask', 'gap_offers', 'offerId'],
    ['picks.offer_lapse', 'job_offers', 'offerId'],
    ['extra.price', 'extra_work', 'extraWorkId'],
    ['customer.handyman_assigned', 'assignments', 'assignmentId'],
    ['case.scoped', 'case_files', 'caseFileId'],
    ['greeting.follow_up', 'turns', 'turnId'],
    ['call.remind', 'exceptions', 'exceptionId'],
    ['call.alert', 'bridge_calls', 'bridgeId'],
    ['call.recording.store', 'documents', 'documentId'],
    ['night_visit.told', 'night_visits', 'visitId'],
  ])('%s resolves from the %s row it names', async (type, table, key) => {
    const row = await rowWithJob(table);
    expect(await inFirst((scope) => ruleJobId(scope, type, { [key]: row.id }))).toBe(row.job);
  });

  it('resolves a retried inbound message through the turn it produced', async () => {
    const providerMessageId = randomUUID();
    const message = {
      channel: 'whatsapp' as const,
      from: '+447700900611',
      to: seeded.first.businessPhone,
      body: 'Could you price a shelf?',
      providerMessageId,
    };
    // The first try failed and the message was kept; its retry then recorded the turn.
    await keepInboundForRetry(t.db, seeded.first, message, new Error('model unavailable'));
    const arrived = await receiveMessage(t.db, seeded.first, message, { now: () => new Date() });
    if (arrived.outcome !== 'recorded') throw new Error(arrived.outcome);
    await withBusiness(t.db, seeded.first, (scope) =>
      attributeTurnToJob(scope, {
        turnId: arrived.turnId,
        jobId: seeded.first.jobId,
        by: systemActor('test'),
      }),
    );
    const [receipt] = await t.admin<{ id: string }>(
      `select id from inbound_receipts where business_id = $1 and provider_message_id = $2`,
      [seeded.first.businessId, providerMessageId],
    );
    expect(receipt, 'receiving a message keeps a receipt').toBeTruthy();
    expect(
      await inFirst((scope) => ruleJobId(scope, 'inbound.message.retry', { receiptId: receipt!.id })),
    ).toBe(seeded.first.jobId);
  });

  it('resolves a quote version through its quote', async () => {
    const [row] = await t.admin<{ id: string; job: string }>(
      `select v.id, q.job_id as job from quote_versions v join quotes q on q.business_id = v.business_id and q.id = v.quote_id where v.business_id = $1 limit 1`,
      [seeded.first.businessId],
    );
    expect(await inFirst((scope) => ruleJobId(scope, 'quote.redraft', { versionId: row!.id }))).toBe(
      row!.job,
    );
  });

  it('takes a job the payload names itself without a lookup', async () => {
    const jobId = seeded.first.jobId;
    expect(await inFirst((scope) => ruleJobId(scope, 'invoice.present', { jobId }))).toBe(jobId);
  });

  it('answers null for work with no job behind it', async () => {
    expect(
      await inFirst((scope) => ruleJobId(scope, 'payout.weekly_run', { weekEndingOn: '2026-12-13' })),
    ).toBeNull();
  });

  it('never resolves a row of the other business', async () => {
    const [other] = await t.admin<{ id: string }>(`select id from invoices where business_id = $1 limit 1`, [
      seeded.second.businessId,
    ]);
    expect(await inFirst((scope) => ruleJobId(scope, 'invoice.remind', { invoiceId: other!.id }))).toBeNull();
  });
});
