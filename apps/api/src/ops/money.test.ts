/**
 * Reversing a paid payout from the ops console (WP9; PRD section 6 requirements 25 and 26;
 * non-negotiable 8): Ben reverses it with a reason, the ledger holds the mirror of its entries, the
 * anomaly that asked for it closes as reversed, and a second reversal posts nothing. A handyman
 * cannot reverse one, an unpaid payout cannot be reversed, and another business's is not there.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { API_ROUTES, BUSINESS_HEADER, systemActor } from '@handy-os/contracts';
import { withBusiness, type BusinessScope } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { listOpenExceptions, resolveException, retargetAnomaly } from '@handy-os/desk';
import { createStubAuthProvider, linkLogin, type AuthIdentity } from '@handy-os/identity';
import { approvePayout, markPayoutPaid, refundCustomer, trialBalance } from '@handy-os/money';
import { assignLead, releaseLead } from '@handy-os/orchestration';
import { BLINDS_LINES, signedOffJob, TEST } from '@handy-os/money/testing';
import { createApp } from '../app';
import type { Auth } from '../auth';

const NOW = new Date('2026-10-14T10:00:00Z');
const ORIGIN = 'https://api.handy-os.example.invalid';
const by = systemActor('test');
let t: TestDatabase;
let seeded: SeededBusinesses;
let auth: Auth;

const identity = (subject: string): AuthIdentity => ({
  provider: 'clerk',
  subject,
  expiresAt: new Date(NOW.getTime() + 3_600_000),
});

beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  await withBusiness(t.db, seeded.first, async (scope) => {
    await linkLogin(scope, {
      partyId: seeded.first.parties.operator,
      provider: 'clerk',
      subject: 'user_ben',
      by,
    });
    await linkLogin(scope, {
      partyId: seeded.first.parties.contractor,
      provider: 'clerk',
      subject: 'user_handy',
      by,
    });
  });
  auth = {
    db: t.db,
    provider: createStubAuthProvider({ operator: identity('user_ben'), handyman: identity('user_handy') }),
    clerkWebhookSigningSecret: null,
    now: () => NOW,
  };
}, 180_000);
afterAll(() => t.close());

const first = <T>(work: (scope: BusinessScope) => Promise<T>) => withBusiness(t.db, seeded.first, work);

const reverse = (payoutId: string, body: unknown, as = 'operator', business = seeded.first.businessId) =>
  createApp({ auth }).request(
    `${ORIGIN}${API_ROUTES.deskReversePayout.path.replace(':payoutId', payoutId)}`,
    {
      method: 'POST',
      headers: {
        authorization: `Bearer ${as}`,
        [BUSINESS_HEADER]: business,
        'content-type': 'application/json',
      },
      body: JSON.stringify(body),
    },
  );

async function payout(paid: boolean) {
  return first(async (scope) => {
    const { jobId } = await signedOffJob(scope, seeded.first, { lines: BLINDS_LINES });
    const approved = await approvePayout(scope, {
      jobId,
      contractorPartyId: seeded.first.parties.contractor,
      labourPence: 5000,
      materialsPence: 0,
      signedOffAt: new Date('2026-10-12T16:00:00Z'),
      by: TEST,
    });
    if (paid)
      await markPayoutPaid(scope, {
        payoutId: approved.payoutId,
        paidAt: new Date('2026-10-12T17:00:00Z'),
        provider: 'manual_bank_transfer',
        providerReference: `Handy payout ${approved.payoutId.slice(0, 8)}`,
        by: TEST,
      });
    return { jobId, payoutId: approved.payoutId, netPence: approved.netPence };
  });
}

const books = (jobId: string) =>
  first(async (scope) =>
    Object.fromEntries(
      (await trialBalance(scope, { jobId }))
        .filter((r) => r.balancePence !== 0)
        .map((r) => [r.account, r.balancePence]),
    ),
  );

describe('POST /v1/desk/payouts/:payoutId/reverse', () => {
  it('reverses a paid payout with its reason, through the ledger, and closes the anomaly that asked', async () => {
    const { jobId, payoutId, netPence } = await payout(true);
    await first((scope) =>
      refundCustomer(scope, { jobId, amountPence: 1000, by: TEST, at: NOW, idempotencyKey: `ops:${jobId}` }),
    );
    const anomaly = (await first(listOpenExceptions)).find((e) => e.jobId === jobId);
    expect(anomaly).toMatchObject({ kind: 'anomaly', reason: 'refund_after_payout' });

    const answered = await reverse(payoutId, { reason: 'job_refunded' });
    expect(answered.status).toBe(200);
    expect(await answered.json()).toEqual({ payoutId, reversed: true, netPence });
    expect((await first(listOpenExceptions)).filter((e) => e.jobId === jobId)).toEqual([]);
    expect(await books(jobId)).not.toHaveProperty('subcontract_labour');
    expect(
      await t.admin(
        `select e.payload from events e join exceptions x on x.business_id = e.business_id and x.id = e.subject_id
          where x.public_key = $1 and e.type = 'exception.resolved'`,
        [anomaly!.key],
      ),
    ).toEqual([{ payload: { resolution: 'reversed' } }]);

    const kept = await books(jobId);
    const again = await reverse(payoutId, { reason: 'job_refunded' });
    expect(await again.json()).toEqual({ payoutId, reversed: false, netPence });
    expect(await books(jobId)).toEqual(kept);
  });

  /** A job whose first handyman was paid and then replaced, the second paid as well, and a refund after both. */
  const twoPaid = async () => {
    const { jobId, payoutId } = await payout(true);
    // The job changed hands after the first handyman was paid, and the second was paid as well.
    await first(async (scope) => {
      await releaseLead(scope, jobId, TEST, NOW, 'reassigned');
      await assignLead(
        scope,
        { jobId, contractorPartyId: seeded.first.parties.vatContractor, by: TEST },
        NOW,
        { tellCustomer: false },
      );
    });
    const second = await first(async (scope) => {
      const approved = await approvePayout(scope, {
        jobId,
        contractorPartyId: seeded.first.parties.vatContractor,
        labourPence: 4000,
        materialsPence: 0,
        signedOffAt: new Date('2026-10-12T16:30:00Z'),
        by: TEST,
      });
      await markPayoutPaid(scope, {
        payoutId: approved.payoutId,
        paidAt: new Date('2026-10-12T17:30:00Z'),
        provider: 'manual_bank_transfer',
        providerReference: `Handy payout ${approved.payoutId.slice(0, 8)}`,
        by: TEST,
      });
      return approved.payoutId;
    });
    await first((scope) =>
      refundCustomer(scope, { jobId, amountPence: 1000, by: TEST, at: NOW, idempotencyKey: `ops2:${jobId}` }),
    );
    return { jobId, payoutId, second };
  };

  it('keeps an anomaly open while another paid payout of the job still breaks its rule, and closes it with the last', async () => {
    const { jobId, payoutId, second } = await twoPaid();
    const open = async () =>
      (await first(listOpenExceptions)).filter((e) => e.jobId === jobId && e.kind === 'anomaly');
    expect((await open()).map((e) => e.reason).sort()).toEqual([
      'payout_exceeds_receipts',
      'refund_after_payout',
    ]);

    expect((await reverse(payoutId, { reason: 'job_refunded' })).status).toBe(200);
    // The second payout is still paid, so a refund after payout still stands; the paid total is back within receipts.
    expect(await open()).toEqual([
      expect.objectContaining({
        reason: 'refund_after_payout',
        context: expect.objectContaining({ payoutId: second }),
      }),
    ]);
    // Ben clears what stands; retrying the reversal already made posts nothing and raises nothing again.
    const [standing] = await open();
    await first((scope) =>
      resolveException(scope, { key: standing!.key, resolution: 'cleared', by, at: NOW }),
    );
    expect((await reverse(payoutId, { reason: 'job_refunded' })).status).toBe(200);
    expect(await open()).toEqual([]);
    expect((await reverse(second, { reason: 'job_refunded' })).status).toBe(200);
    expect(await open()).toEqual([]);
  });

  it('does not bring back an alert Ben already cleared when another payout of the job is reversed', async () => {
    const { jobId, payoutId, second } = await twoPaid();
    const open = async () =>
      (await first(listOpenExceptions)).filter((e) => e.jobId === jobId && e.kind === 'anomaly');
    const refund = (await open()).find((e) => e.reason === 'refund_after_payout');
    await first((scope) => resolveException(scope, { key: refund!.key, resolution: 'cleared', by, at: NOW }));
    // A retarget that read the alert as open before Ben cleared it still creates nothing.
    await first((scope) =>
      retargetAnomaly(scope, {
        jobId,
        check: 'refund_after_payout',
        expectedPence: 0,
        actualPence: 1_000,
        payoutId: second,
        cardId: refund!.id,
        by,
        at: NOW,
      }),
    );
    expect(await open()).toEqual([expect.objectContaining({ reason: 'payout_exceeds_receipts' })]);
    expect((await reverse(payoutId, { reason: 'job_refunded' })).status).toBe(200);
    // The second payout is still paid and the refund stands, but Ben cleared that alert and nothing new happened to it.
    expect(await open()).toEqual([]);
    expect((await reverse(second, { reason: 'job_refunded' })).status).toBe(200);
    expect(await open()).toEqual([]);
  });

  it('asks for a reason off the list, a person at the desk, a paid payout and this business', async () => {
    const paid = await payout(true);
    const due = await payout(false);
    expect((await reverse(paid.payoutId, {})).status).toBe(400);
    expect((await reverse(paid.payoutId, { reason: 'changed my mind' })).status).toBe(400);
    expect((await reverse(paid.payoutId, { reason: 'paid_in_error' }, 'handyman')).status).toBe(403);
    const unpaid = await reverse(due.payoutId, { reason: 'paid_in_error' });
    expect([unpaid.status, await unpaid.json()]).toEqual([422, { error: 'not_paid' }]);
    expect((await reverse('not-a-payout', { reason: 'paid_in_error' })).status).toBe(404);
    // The operator's login is not linked to the second business: its payouts are not his to touch.
    expect(
      (await reverse(paid.payoutId, { reason: 'paid_in_error' }, 'operator', seeded.second.businessId))
        .status,
    ).not.toBe(200);
  });
});
