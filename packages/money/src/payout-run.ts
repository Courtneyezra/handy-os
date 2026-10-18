import { randomUUID } from 'node:crypto';
import { exceptionKey, systemActor, type Actor, type PayoutRunStatus } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness, type BusinessScope, type Database } from '@handy-os/db';
import { raiseException, resolveException } from '@handy-os/desk';
import { and, asc, desc, eq, inArray, or } from 'drizzle-orm';
import { BankAdapterNotBuiltError, type BankTransfer, type PayoutProvider } from './bank/provider';
import { latestCisVerification } from './cis-verification-store';
import { issueCisStatements, type IssuedStatements } from './cis-statements';
import { addDays, isoDate, ukDate } from './dates';
import { payoutRecipientFor } from './payout-recipients';
import { markPayoutFailed, markPayoutPaid, markPayoutSending } from './payouts';
import { readMoneySetting } from './settings';

const { ledgerPostings, payoutRuns, payouts } = schema;

/**
 * The weekly payout run (PRD requirement 25; TECHNICAL-DECISIONS 17). Every payout Ben has
 * approved goes to the bank through the one `sendPayout` seam; what the bank confirms is posted to
 * the ledger by `markPayoutPaid`; then the run reconciles: for each transfer the bank made, the
 * ledger must hold one payment of the same pence from the handyman's payable to the bank account.
 * A transfer the bank refused leaves the payout owed and puts it on Ben's queue. Finally the
 * deduction statements that fell due are issued.
 *
 * Nothing here decides who is paid or how much: that is Ben's approval, fixed on the payout. The
 * run moves no money in the books itself, and nothing it does is reversed without a person.
 *
 * It is written to be run again: a run interrupted mid-way resumes the same week, asks the bank
 * for an in-flight transfer under the same key, and the bank answers with the same transfer.
 *
 * Proved by: packages/money/src/payout-run.test.ts and the V1 journey
 * weekly-payout-run-reconciles-to-ledger.
 */
export const PAYOUT_RUN_ACTOR = systemActor('payout_run');

/** Friday, unless the business sets `payout.run_weekday`. */
export const DEFAULT_RUN_WEEKDAY = 5;
/** The run goes at seven in the morning UTC: six or seven in the UK. */
export const RUN_HOUR_UTC = 7;

export interface WeeklyRunInput {
  /** The UK date the run is named for; the run day itself. */
  weekEndingOn: string;
  now: Date;
  by?: Actor;
}

export interface SentPayout {
  payoutId: string;
  jobId: string;
  partyId: string;
  netPence: number;
  reference: string;
}

export interface SkippedPayout {
  payoutId: string;
  partyId: string;
  reason: 'cis_verification_missing' | 'payout_recipient_missing';
}

export interface WeeklyRunReport {
  runId: string;
  weekEndingOn: string;
  status: PayoutRunStatus;
  /** Paid by the bank and posted. */
  sent: SentPayout[];
  /** The bank refused these; each is on Ben's queue and still owed. */
  failed: Array<{ payoutId: string; jobId: string; partyId: string; failure: string }>;
  /** The bank's answer is not known; these stay in flight and the next run asks again. */
  unknown: Array<{ payoutId: string; jobId: string; partyId: string }>;
  /** Not asked for: the handyman cannot be paid yet. */
  skipped: SkippedPayout[];
  sentPence: number;
  postedPence: number;
  /** Transfers whose pence the ledger does not hold. Empty on a reconciled run. */
  unreconciled: Array<{ payoutId: string; sentPence: number; postedPence: number }>;
  statements: IssuedStatements;
  /** True when this week's run had already finished and nothing was done again. */
  alreadyRan: boolean;
}

interface Candidate {
  payoutId: string;
  jobId: string;
  partyId: string;
  netPence: number;
  recipient: string;
  attempt: number;
}

/**
 * Run the week. Three transactions and the bank in between: pick up and mark, ask the bank,
 * record each answer, reconcile, then issue statements. Not a single transaction on purpose: a
 * call to the bank is never made inside one.
 */
export async function runWeeklyPayouts(
  db: Database,
  business: { businessId: string },
  input: WeeklyRunInput,
  deps: { provider: PayoutProvider },
): Promise<WeeklyRunReport> {
  const weekEndingOn = isoDate(input.weekEndingOn);
  const by = input.by ?? PAYOUT_RUN_ACTOR;
  const provider = deps.provider;

  const picked = await withBusiness(db, business, async (scope) => {
    const [existing] = await scope.tx
      .select()
      .from(payoutRuns)
      .where(and(eq(payoutRuns.businessId, scope.businessId), eq(payoutRuns.weekEndingOn, weekEndingOn)))
      .for('update');
    if (existing && existing.status !== 'running')
      return {
        run: existing,
        candidates: [] as Candidate[],
        skipped: [] as SkippedPayout[],
        alreadyRan: true,
      };
    const run =
      existing ?? (await startRun(scope, { provider: provider.name, weekEndingOn, now: input.now, by }));
    const due = await scope.tx
      .select()
      .from(payouts)
      .where(
        and(
          eq(payouts.businessId, scope.businessId),
          or(inArray(payouts.status, ['due', 'failed']), eq(payouts.status, 'sending')),
        ),
      )
      .orderBy(asc(payouts.statementNumber))
      .for('update');
    const candidates: Candidate[] = [];
    const skipped: SkippedPayout[] = [];
    for (const payout of due) {
      if (!(await latestCisVerification(scope, payout.contractorPartyId))) {
        skipped.push({
          payoutId: payout.id,
          partyId: payout.contractorPartyId,
          reason: 'cis_verification_missing',
        });
        continue;
      }
      const recipient = await payoutRecipientFor(scope, payout.contractorPartyId, provider.name);
      if (!recipient) {
        skipped.push({
          payoutId: payout.id,
          partyId: payout.contractorPartyId,
          reason: 'payout_recipient_missing',
        });
        continue;
      }
      const { attempt } = await markPayoutSending(scope, {
        payoutId: payout.id,
        runId: run.id,
        at: input.now,
        by,
      });
      candidates.push({
        payoutId: payout.id,
        jobId: payout.jobId,
        partyId: payout.contractorPartyId,
        netPence: payout.netPence,
        recipient: recipient.recipientReference,
        attempt,
      });
    }
    if (!existing)
      await appendEvent(scope, {
        type: 'payout.run_started',
        actor: by,
        subjectId: run.id,
        payload: { provider: provider.name, weekEndingOn, payouts: candidates.length },
        idempotencyKey: `payout.run_started:${run.id}`,
        occurredAt: input.now,
      });
    return { run, candidates, skipped, alreadyRan: false };
  });

  if (picked.alreadyRan) {
    const report = await finishedReport(db, business, picked.run, weekEndingOn);
    report.statements = await withBusiness(db, business, (scope) =>
      issueCisStatements(scope, { asOf: ukDate(input.now), at: input.now, by }),
    );
    return report;
  }
  const run = picked.run;

  // The bank, outside any transaction. A definite refusal is a failure; an answer that never came
  // leaves the payout in flight, to be asked for again under the same key.
  const answers: Array<{
    candidate: Candidate;
    transfer: BankTransfer | null;
    definiteFailure: string | null;
  }> = [];
  for (const candidate of picked.candidates) {
    try {
      const transfer = await provider.sendPayout({
        idempotencyKey: `payout:${candidate.payoutId}:${candidate.attempt}`,
        amountPence: candidate.netPence,
        currency: 'GBP',
        payoutId: candidate.payoutId,
        recipient: candidate.recipient,
      });
      answers.push({ candidate, transfer, definiteFailure: null });
    } catch (error) {
      answers.push({
        candidate,
        transfer: null,
        definiteFailure: error instanceof BankAdapterNotBuiltError ? 'adapter_not_built' : null,
      });
    }
  }

  const report: WeeklyRunReport = {
    runId: run.id,
    weekEndingOn,
    status: 'running',
    sent: [],
    failed: [],
    unknown: [],
    skipped: picked.skipped,
    sentPence: 0,
    postedPence: 0,
    unreconciled: [],
    statements: { issued: [], alreadyIssued: 0 },
    alreadyRan: false,
  };

  await withBusiness(db, business, async (scope) => {
    for (const { candidate, transfer, definiteFailure } of answers) {
      const failure =
        definiteFailure ?? (transfer?.status === 'failed' ? (transfer.failure ?? 'refused') : null);
      if (transfer?.status === 'succeeded') {
        await markPayoutPaid(scope, {
          payoutId: candidate.payoutId,
          paidAt: transfer.succeededAt ?? input.now,
          provider: provider.name,
          providerReference: transfer.reference,
          settledFrom: 'bank',
          by,
        });
        report.sent.push({ ...candidate, reference: transfer.reference });
        report.sentPence += transfer.amountPence;
        // A refusal from an earlier week is answered: the bank has paid him now.
        await resolveException(scope, {
          key: exceptionKey.payoutFailed(candidate.payoutId),
          resolution: 'cleared',
          by,
          at: input.now,
        });
        const posted = await postedToBank(scope, candidate.payoutId);
        report.postedPence += posted;
        if (posted !== transfer.amountPence || transfer.amountPence !== candidate.netPence) {
          report.unreconciled.push({
            payoutId: candidate.payoutId,
            sentPence: transfer.amountPence,
            postedPence: posted,
          });
          await raiseException(scope, {
            jobId: candidate.jobId,
            kind: 'payout_failed',
            reason: 'unreconciled',
            context: {
              payoutId: candidate.payoutId,
              runId: run.id,
              attempts: candidate.attempt,
              failure: 'unreconciled',
              sentPence: transfer.amountPence,
              postedPence: posted,
            },
            key: exceptionKey.payoutFailed(candidate.payoutId),
            by,
            at: input.now,
          });
        }
      } else if (failure) {
        await markPayoutFailed(scope, {
          payoutId: candidate.payoutId,
          runId: run.id,
          failure,
          at: input.now,
          by,
        });
        report.failed.push({
          payoutId: candidate.payoutId,
          jobId: candidate.jobId,
          partyId: candidate.partyId,
          failure,
        });
        await raiseException(scope, {
          jobId: candidate.jobId,
          kind: 'payout_failed',
          reason: failure,
          context: { payoutId: candidate.payoutId, runId: run.id, attempts: candidate.attempt, failure },
          key: exceptionKey.payoutFailed(candidate.payoutId),
          by,
          at: input.now,
        });
      } else {
        report.unknown.push({
          payoutId: candidate.payoutId,
          jobId: candidate.jobId,
          partyId: candidate.partyId,
        });
        await raiseException(scope, {
          jobId: candidate.jobId,
          kind: 'payout_failed',
          reason: 'outcome_unknown',
          context: {
            payoutId: candidate.payoutId,
            runId: run.id,
            attempts: candidate.attempt,
            failure: 'outcome_unknown',
          },
          key: exceptionKey.payoutFailed(candidate.payoutId),
          by,
          at: input.now,
        });
      }
    }
    report.status = report.unreconciled.length || report.unknown.length ? 'unreconciled' : 'reconciled';
    await scope.tx
      .update(payoutRuns)
      .set({
        status: report.status,
        finishedAt: input.now,
        payoutsSent: report.sent.length,
        payoutsFailed: report.failed.length,
        sentPence: report.sentPence,
        postedPence: report.postedPence,
      })
      .where(and(eq(payoutRuns.businessId, scope.businessId), eq(payoutRuns.id, run.id)));
    await appendEvent(scope, {
      type: 'payout.run_completed',
      actor: by,
      subjectId: run.id,
      payload: {
        status: report.status,
        payoutsSent: report.sent.length,
        payoutsFailed: report.failed.length,
        sentPence: report.sentPence,
        postedPence: report.postedPence,
      },
      idempotencyKey: `payout.run_completed:${run.id}`,
      occurredAt: input.now,
    });
  });

  report.statements = await withBusiness(db, business, (scope) =>
    issueCisStatements(scope, { asOf: ukDate(input.now), at: input.now, by }),
  );
  return report;
}

async function startRun(
  scope: BusinessScope,
  input: { provider: PayoutProvider['name']; weekEndingOn: string; now: Date; by: Actor },
) {
  const id = randomUUID();
  const [run] = await scope.tx
    .insert(payoutRuns)
    .values({
      id,
      businessId: scope.businessId,
      provider: input.provider,
      weekEndingOn: input.weekEndingOn,
      startedAt: input.now,
      startedBy: input.by,
    })
    .returning();
  return run!;
}

/** What the ledger holds as paid from the bank for this payout: the credit to `bank` on its paid entry. */
async function postedToBank(scope: BusinessScope, payoutId: string): Promise<number> {
  const [payout] = await scope.tx
    .select({
      paidEntryId: payouts.paidEntryId,
      netPence: payouts.netPence,
      partyId: payouts.contractorPartyId,
    })
    .from(payouts)
    .where(and(eq(payouts.businessId, scope.businessId), eq(payouts.id, payoutId)));
  if (!payout?.paidEntryId) return 0;
  const postings = await scope.tx
    .select()
    .from(ledgerPostings)
    .where(
      and(eq(ledgerPostings.businessId, scope.businessId), eq(ledgerPostings.entryId, payout.paidEntryId)),
    );
  const toBank = postings
    .filter((p) => p.account === 'bank' && p.direction === 'credit')
    .reduce((sum, p) => sum + p.amountPence, 0);
  const fromPayable = postings
    .filter(
      (p) => p.account === 'contractor_payable' && p.direction === 'debit' && p.partyId === payout.partyId,
    )
    .reduce((sum, p) => sum + p.amountPence, 0);
  return toBank === fromPayable ? toBank : 0;
}

async function finishedReport(
  db: Database,
  business: { businessId: string },
  run: typeof payoutRuns.$inferSelect,
  weekEndingOn: string,
): Promise<WeeklyRunReport> {
  const sent = await withBusiness(db, business, (scope) =>
    scope.tx
      .select()
      .from(payouts)
      .where(
        and(eq(payouts.businessId, scope.businessId), eq(payouts.runId, run.id), eq(payouts.status, 'paid')),
      ),
  );
  return {
    runId: run.id,
    weekEndingOn,
    status: run.status,
    sent: sent.map((p) => ({
      payoutId: p.id,
      jobId: p.jobId,
      partyId: p.contractorPartyId,
      netPence: p.netPence,
      reference: p.providerReference ?? '',
    })),
    failed: [],
    unknown: [],
    skipped: [],
    sentPence: run.sentPence,
    postedPence: run.postedPence,
    unreconciled: [],
    statements: { issued: [], alreadyIssued: 0 },
    alreadyRan: true,
  };
}

// ---------------------------------------------------------------- the schedule

const weekdayOf = (date: string): number => new Date(`${isoDate(date)}T00:00:00Z`).getUTCDay();

/** The first run day strictly after `today`: next week's run, once today's has gone. */
export function nextRunOn(today: string, weekday: number = DEFAULT_RUN_WEEKDAY): string {
  if (!Number.isInteger(weekday) || weekday < 0 || weekday > 6) throw new RangeError('a weekday is 0 to 6');
  let date = addDays(isoDate(today), 1);
  while (weekdayOf(date) !== weekday) date = addDays(date, 1);
  return date;
}

/** When a run named for a day goes: seven in the morning UTC on that day. */
export const runAt = (weekEndingOn: string): Date =>
  new Date(`${isoDate(weekEndingOn)}T0${RUN_HOUR_UTC}:00:00Z`);

/** The business's run day, from its settings; Friday unless set. */
export async function runWeekday(scope: BusinessScope): Promise<number> {
  return (await readMoneySetting(scope, 'payout.run_weekday')) ?? DEFAULT_RUN_WEEKDAY;
}

export type PayoutRunRecord = typeof payoutRuns.$inferSelect;

/** The runs, newest first. */
export async function listPayoutRuns(scope: BusinessScope, limit = 20): Promise<PayoutRunRecord[]> {
  return scope.tx
    .select()
    .from(payoutRuns)
    .where(eq(payoutRuns.businessId, scope.businessId))
    .orderBy(desc(payoutRuns.weekEndingOn))
    .limit(limit);
}

/** Payouts approved and not yet paid: what the next run will ask the bank for, or try again. */
export async function waitingPayouts(scope: BusinessScope): Promise<number> {
  const rows = await scope.tx
    .select({ id: payouts.id })
    .from(payouts)
    .where(
      and(eq(payouts.businessId, scope.businessId), inArray(payouts.status, ['due', 'failed', 'sending'])),
    );
  return rows.length;
}
