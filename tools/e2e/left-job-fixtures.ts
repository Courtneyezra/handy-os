/**
 * Jobs a handyman started and left, finished by the next handyman and ready for Ben's sign-off, and
 * one loopback door that reads what Ben's decisions left in the database. Everyone here is invented.
 * The jobs are seeded as preconditions through the services, as the API tests build them: a lead takes
 * the job, a system progress event stands for his "On my way" or "Arrived" tap, he gives it back, and
 * another lead holds it; the invoice, payments and the done stage are written directly. This is not
 * the hand-back journey itself, which the API journey T11 plays.
 */
import { randomUUID } from 'node:crypto';
import { seedFixtureHandyman, seedQuoteFixture } from '@handy-os/api/testing';
import { systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness, type BusinessScope } from '@handy-os/db';
import type { SeededBusiness, TestDatabase } from '@handy-os/db/testing';
import { loadPrincipal } from '@handy-os/identity';
import {
  approvePayout,
  checkJobMoney,
  issueInvoice,
  markPayoutPaid,
  refundCustomer,
  setMoneySetting,
} from '@handy-os/money';
import { addCompletionPhoto, addValidatedCompletion, pay, REPAIR_LINES } from '@handy-os/money/testing';
import { assignLead, releaseLead } from '@handy-os/orchestration';
import { approveForPicks } from '@handy-os/quoting';
import { and, eq } from 'drizzle-orm';

const BY = systemActor('e2e-left-job');

export interface LeftJobFixtures {
  /** Each job's id; the handyman who left it is named in the key. */
  jobs: Record<
    'onMyWay' | 'zero' | 'refusal' | 'permission' | 'paperwork' | 'held' | 'queue' | 'anomaly',
    string
  >;
  /** The handyman with no tax record, who left `paperwork`. */
  newcomer: string;
  /** The handyman who left every job but `paperwork`. */
  leaver: string;
}

export async function seedLeftJobFixtures(
  database: TestDatabase,
  business: SeededBusiness,
  now: () => Date,
): Promise<LeftJobFixtures> {
  const at = now();
  const run = <T>(work: (scope: BusinessScope) => Promise<T>) => withBusiness(database.db, business, work);
  await run((scope) => setMoneySetting(scope, 'cis.employer_reference', '000/XX00000', BY));
  const joel = business.parties.contractor;
  const callum = business.parties.vatContractor;
  const newcomer = await seedFixtureHandyman(database.db, business, 'Newcomer Example', at);

  const tap = (jobId: string, partyId: string, step: 'on_my_way' | 'arrived') =>
    run(async (scope) => {
      const [assignment] = await scope.tx
        .select({ id: schema.assignments.id })
        .from(schema.assignments)
        .where(and(eq(schema.assignments.jobId, jobId), eq(schema.assignments.contractorPartyId, partyId)));
      await appendEvent(scope, {
        type: 'job.progress_reported',
        actor: BY,
        subjectId: jobId,
        payload: { step },
        idempotencyKey: `progress:${jobId}:${step}:${assignment!.id}`,
        jobId,
      });
    });

  const left = async (
    title: string,
    who: string,
    step: 'on_my_way' | 'arrived',
    options: { balancePaid: boolean },
  ) => {
    const fixture = await seedQuoteFixture(database.db, business, { handyman: who, title, lead: false });
    const { jobId } = fixture;
    await run((scope) => approveForPicks(scope, fixture.versionId, at));
    await run((scope) =>
      assignLead(scope, { jobId, contractorPartyId: who, by: BY }, at, { tellCustomer: false }),
    );
    await tap(jobId, who, step);
    await run((scope) => releaseLead(scope, jobId, BY, new Date(at.getTime() + 1000), 'reassigned'));
    await run((scope) =>
      assignLead(scope, { jobId, contractorPartyId: callum, by: BY }, new Date(at.getTime() + 2000), {
        tellCustomer: false,
      }),
    );
    await run(async (scope) => {
      const invoice = await issueInvoice(scope, {
        jobId,
        lines: REPAIR_LINES,
        paymentOption: 'deposit_then_balance',
        by: BY,
      });
      await pay(scope, invoice.invoiceId, invoice.dueOnAcceptancePence, at);
      if (options.balancePaid) await pay(scope, invoice.invoiceId, invoice.balancePence, at);
      await addCompletionPhoto(scope, jobId);
      await addValidatedCompletion(scope, jobId);
      await scope.tx.update(schema.jobs).set({ stage: 'done' }).where(eq(schema.jobs.id, jobId));
      await appendEvent(scope, {
        type: 'job.stage_changed',
        actor: BY,
        subjectId: jobId,
        payload: { from: 'quoted', to: 'done' },
        idempotencyKey: `e2e-left-job:done:${randomUUID()}`,
        jobId,
      });
    });
    return jobId;
  };

  /**
   * A job whose two handymen, the one who left (a £40 part from Ben) and the one who finished
   * (£88), were both paid before the customer had £10 back: the refund raises a card whose
   * payout Ben may reverse, and each of the two payouts is its own.
   */
  const paidThenRefunded = async (jobId: string) => {
    await run(async (scope) => {
      const principal = (await loadPrincipal(scope, business.parties.operator))!;
      const leaver = await approvePayout(scope, {
        jobId,
        contractorPartyId: joel,
        labourPence: 4_000,
        materialsPence: 0,
        signedOffAt: at,
        by: BY,
        leftJob: { approvedBy: principal },
      });
      const finisher = await approvePayout(scope, {
        jobId,
        contractorPartyId: callum,
        labourPence: 8_800,
        materialsPence: 0,
        signedOffAt: at,
        by: BY,
      });
      for (const payout of [leaver, finisher])
        await markPayoutPaid(scope, {
          payoutId: payout.payoutId,
          provider: 'manual_bank_transfer',
          providerReference: `e2e-${payout.payoutId.slice(0, 8)}`,
          paidAt: at,
          by: BY,
        });
      await refundCustomer(scope, {
        jobId,
        amountPence: 1_000,
        by: BY,
        at,
        idempotencyKey: `e2e-left-job:refund:${jobId}`,
      });
      await checkJobMoney(scope, { jobId, by: BY, at });
    });
    return jobId;
  };

  return {
    newcomer,
    leaver: joel,
    jobs: {
      onMyWay: await left('Fit the synthetic shelf', joel, 'on_my_way', { balancePaid: true }),
      zero: await left('Hang the synthetic mirror', joel, 'arrived', { balancePaid: true }),
      refusal: await left('Mend the synthetic gate latch', joel, 'arrived', { balancePaid: true }),
      permission: await left('Rehang the synthetic curtain rail', joel, 'arrived', { balancePaid: true }),
      paperwork: await left('Seal the synthetic bath', newcomer, 'arrived', { balancePaid: true }),
      held: await left('Fix the synthetic door closer', joel, 'arrived', { balancePaid: false }),
      queue: await left('Plane the synthetic door', joel, 'arrived', { balancePaid: true }),
      anomaly: await paidThenRefunded(
        await left('Replace the synthetic skirting', joel, 'arrived', { balancePaid: true }),
      ),
    },
  };
}

/** The door at `/__e2e/left-job/state/:jobId`: the payables and the £0 decisions a job has. */
export function leftJobDoors(deps: { database: TestDatabase; business: SeededBusiness }) {
  const { database, business } = deps;
  return async (request: Request, url: URL): Promise<Response | null> => {
    const match = /^\/__e2e\/left-job\/state\/([0-9a-f-]{36})$/.exec(url.pathname);
    if (!match || request.method !== 'GET') return null;
    const jobId = match[1]!;
    const query = <T extends Record<string, unknown>>(sql: string) =>
      database.admin<T>(sql, [business.businessId, jobId]);
    const payouts = await query<{ party: string; labour: number }>(
      `select contractor_party_id as party, labour_pence::int as labour from payouts
        where business_id = $1 and job_id = $2 order by labour_pence`,
    );
    const waived = await query<{ n: number }>(
      `select count(*)::int as n from events
        where business_id = $1 and job_id = $2 and type = 'assignment.part_waived'`,
    );
    return Response.json({ payouts, waived: waived[0]!.n });
  };
}
