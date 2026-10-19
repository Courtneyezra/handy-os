import { isDeepStrictEqual } from 'node:util';
import { randomUUID } from 'node:crypto';
import { isUuid, type Actor, type MonthlyCisStatementDocument } from '@handy-os/contracts';
import { appendEvent, schema, type BusinessScope } from '@handy-os/db';
import { and, desc, eq, isNotNull, lt } from 'drizzle-orm';
import { addDays, taxMonthOf, withinSpan, type DateSpan } from './dates';
import { cisReturn, monthlyCisStatement, type CisReturn } from './documents';
import { renderDocument } from './render';
import { loadIssuer, loadSubcontractor, payoutRecords } from './statements';

const { cisStatements, payouts, parties } = schema;

/**
 * Issuing the monthly payment and deduction statement (PRD requirements 24 and 25). A contractor
 * gives each subcontractor it paid under deduction in a tax month (the 6th to the 5th) a statement
 * within 14 days of the month's end, so by the 19th (CIS 340 para 3.15). The weekly run issues
 * them for every tax month that has ended. Issued rows and words are preserved; changed payment
 * figures produce a superseding version, which the handyman reads as current in his app.
 *
 * Proved by: the V1 journey deduction-statement-issued and packages/money/src/payout-run.test.ts
 * "issues the deduction statement for a tax month that has ended, by the 19th".
 */

/** The 19th: fourteen days after the tax month ends. */
export const STATEMENT_DUE_DAYS = 14;
export const statementDueOn = (taxMonth: DateSpan): string => addDays(taxMonth.endsOn, STATEMENT_DUE_DAYS);

export type IssuedCisStatement = typeof cisStatements.$inferSelect & { current: boolean };

export interface IssuedStatements {
  issued: Array<{ statementId: string; partyId: string; taxMonth: DateSpan; dueOn: string }>;
  /** (party, tax month) pairs whose latest issued payment figures are unchanged. */
  alreadyIssued: number;
}

/**
 * Issue every statement that is due: for each handyman paid under the scheme in a tax month that
 * ended before the current tax month, issue an initial or corrected version when its payment
 * figures differ from the latest issued version. Nothing is issued for the month still running,
 * and a month with no scheme payment to him gets no initial statement. Previously issued months
 * are corrected even when reversals leave no payments; unchanged payments require no new document facts.
 */
export async function issueCisStatements(
  scope: BusinessScope,
  input: { asOf: string; at: Date; by: Actor },
): Promise<IssuedStatements> {
  const current = taxMonthOf(input.asOf);
  const paid = await scope.tx
    .select({ partyId: payouts.contractorPartyId, paidOn: payouts.paidOn })
    .from(payouts)
    .where(
      and(
        eq(payouts.businessId, scope.businessId),
        eq(payouts.cisInScope, true),
        isNotNull(payouts.paidOn),
        lt(payouts.paidOn, current.startsOn),
      ),
    );
  const months = new Map<string, { partyId: string; taxMonth: DateSpan }>();
  for (const row of paid) {
    const taxMonth = taxMonthOf(row.paidOn!);
    months.set(`${row.partyId}:${taxMonth.startsOn}`, { partyId: row.partyId, taxMonth });
  }
  const issued = await scope.tx
    .select({ partyId: cisStatements.partyId, startsOn: cisStatements.taxMonthStartsOn })
    .from(cisStatements)
    .where(
      and(
        eq(cisStatements.businessId, scope.businessId),
        lt(cisStatements.taxMonthStartsOn, current.startsOn),
      ),
    );
  for (const row of issued) {
    const taxMonth = taxMonthOf(row.startsOn);
    months.set(`${row.partyId}:${taxMonth.startsOn}`, { partyId: row.partyId, taxMonth });
  }
  const result: IssuedStatements = { issued: [], alreadyIssued: 0 };
  if (!months.size) return result;
  const issuer = await loadIssuer(scope);
  for (const { partyId, taxMonth } of [...months.values()].sort((a, b) =>
    a.partyId === b.partyId
      ? a.taxMonth.startsOn.localeCompare(b.taxMonth.startsOn)
      : a.partyId.localeCompare(b.partyId),
  )) {
    await scope.tx
      .select({ id: parties.id })
      .from(parties)
      .where(and(eq(parties.businessId, scope.businessId), eq(parties.id, partyId)))
      .for('update');
    const [held] = await scope.tx
      .select()
      .from(cisStatements)
      .where(
        and(
          eq(cisStatements.businessId, scope.businessId),
          eq(cisStatements.partyId, partyId),
          eq(cisStatements.taxMonthStartsOn, taxMonth.startsOn),
        ),
      )
      .orderBy(desc(cisStatements.version))
      .limit(1);
    const records = await payoutRecords(scope, partyId);
    // Compare payment state before requiring the facts needed to issue a new document.
    const payments = records
      .filter((p) => p.cisInScope && p.paidOn !== null && withinSpan(taxMonth, p.paidOn))
      .map((p) => ({
        payoutId: p.payoutId,
        jobId: p.jobId,
        statementNumber: p.statementNumber,
        paidOn: p.paidOn!,
        grossPence: p.labourPence + p.materialsPence,
        materialsPence: p.materialsPence,
        deductedPence: p.cisDeductionPence,
      }));
    if (
      held &&
      isDeepStrictEqual(
        [...held.document.payments].sort((a, b) => a.payoutId.localeCompare(b.payoutId)),
        payments.sort((a, b) => a.payoutId.localeCompare(b.payoutId)),
      )
    ) {
      result.alreadyIssued += 1;
      continue;
    }
    const document = monthlyCisStatement(
      issuer,
      await loadSubcontractor(scope, partyId),
      records,
      taxMonth.startsOn,
    );
    const version = (held?.version ?? 0) + 1;
    const dueOn = statementDueOn(taxMonth);
    const statementId = randomUUID();
    const kept: MonthlyCisStatementDocument = document;
    await scope.tx.insert(cisStatements).values({
      id: statementId,
      businessId: scope.businessId,
      partyId,
      version,
      taxMonthStartsOn: taxMonth.startsOn,
      taxMonthEndsOn: taxMonth.endsOn,
      dueOn,
      issuedAt: input.at,
      grossPence: document.grossPence,
      materialsPence: document.materialsPence,
      deductedPence: document.deductedPence,
      payablePence: document.payablePence,
      payments: document.payments.length,
      document: kept,
      text: renderDocument(document),
    });
    await appendEvent(scope, {
      type: 'cis.statement_issued',
      actor: input.by,
      subjectId: statementId,
      payload: {
        partyId,
        version,
        taxMonthStartsOn: taxMonth.startsOn,
        dueOn,
        grossPence: document.grossPence,
        deductedPence: document.deductedPence,
        payments: document.payments.length,
      },
      idempotencyKey: `cis.statement_issued:${partyId}:${taxMonth.startsOn}:${version}`,
      occurredAt: input.at,
      partyId,
    });
    result.issued.push({ statementId, partyId, taxMonth, dueOn });
  }
  return result;
}

/** The statements issued to one handyman, newest month first. */
export async function cisStatementsFor(scope: BusinessScope, partyId: string): Promise<IssuedCisStatement[]> {
  if (!isUuid(partyId)) return [];
  const rows = await scope.tx
    .select()
    .from(cisStatements)
    .where(and(eq(cisStatements.businessId, scope.businessId), eq(cisStatements.partyId, partyId)))
    .orderBy(desc(cisStatements.taxMonthStartsOn), desc(cisStatements.version));
  const seen = new Set<string>();
  return rows.map((row) => {
    const current = !seen.has(row.taxMonthStartsOn);
    seen.add(row.taxMonthStartsOn);
    return { ...row, current };
  });
}

/**
 * The monthly return's figures for the tax month a date falls in, over every handyman paid under
 * the scheme in it: what HMRC's CIS300 asks for, as an export. Nothing is filed from here.
 */
export async function cisReturnFor(scope: BusinessScope, dateInMonth: string): Promise<CisReturn> {
  const taxMonth = taxMonthOf(dateInMonth);
  const rows = await scope.tx
    .select()
    .from(payouts)
    .where(
      and(eq(payouts.businessId, scope.businessId), eq(payouts.cisInScope, true), isNotNull(payouts.paidOn)),
    )
    .orderBy(payouts.statementNumber);
  const issuer = await loadIssuer(scope);
  return cisReturn(
    issuer,
    rows.map((row) => ({
      partyId: row.contractorPartyId,
      paidOn: row.paidOn!,
      cisStatus: row.cisStatus,
      labourPence: row.labourPence,
      materialsPence: row.materialsPence,
      cisDeductionPence: row.cisDeductionPence,
      subcontractor: row.subcontractor,
    })),
    taxMonth,
  );
}
