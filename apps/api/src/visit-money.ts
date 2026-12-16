/**
 * A finished home visit's pay, as Ben approves and records it and as its handyman reads it. A job's
 * is ./job-money; a visit has no quote, customer invoice or receipts to wait for.
 */
import {
  partyActor,
  type DeskVisitPayView,
  type JobPayView,
  type ManualPayoutRequest,
} from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import { HOME_VISIT_PAY_PENCE } from '@handy-os/domain';
import { addressLine, can, PermissionDeniedError, type Principal } from '@handy-os/identity';
import {
  approveVisitPayout,
  getContractorTaxProfile,
  latestAcceptedAgreement,
  latestCisVerification,
  MoneyRuleError,
  NotFoundError,
  previewVisitPayout,
  requireDocumentFacts,
} from '@handy-os/money';
import { ukDay } from '@handy-os/scheduling';
import { and, asc, eq, isNull, notInArray, or } from 'drizzle-orm';
import { payView, recordTransfer } from './job-money';

const { homeVisits, parties, payouts, properties } = schema;

const finishedVisits = (scope: BusinessScope) =>
  scope.tx
    .select({
      visit: homeVisits,
      payout: payouts,
      address: properties.address,
      postcode: properties.postcode,
      handymanName: parties.displayName,
    })
    .from(homeVisits)
    .innerJoin(
      properties,
      and(eq(properties.businessId, homeVisits.businessId), eq(properties.id, homeVisits.propertyId)),
    )
    .innerJoin(
      parties,
      and(eq(parties.businessId, homeVisits.businessId), eq(parties.id, homeVisits.finishedBy)),
    )
    .leftJoin(
      payouts,
      and(eq(payouts.businessId, homeVisits.businessId), eq(payouts.homeVisitId, homeVisits.id)),
    );

type Finished = Awaited<ReturnType<typeof finishedVisits>>[number];

/** What stops a visit's payout being approved or, once approved, its transfer being recorded. */
async function blockersOf(scope: BusinessScope, { visit, payout }: Finished, now: Date): Promise<string[]> {
  const payee = visit.finishedBy!;
  const blockers: string[] = [];
  if (!payout) {
    if (!(await getContractorTaxProfile(scope, payee))) blockers.push('tax_profile_missing');
    if (!(await latestAcceptedAgreement(scope, payee))?.clauses.includes('statements'))
      blockers.push('agreement_missing');
  }
  if (!(await latestCisVerification(scope, payee))) blockers.push('cis_verification_missing');
  if (payout?.status === 'paid' || (!payout && blockers.length)) return blockers;
  try {
    // An approved payout keeps the facts fixed on it; one not yet approved is previewed on today's.
    if (payout) requireDocumentFacts(payout);
    else await previewVisitPayout(scope, { visitId: visit.id, signedOffAt: now, by: partyActor(payee) });
  } catch (error) {
    if (!(error instanceof MoneyRuleError)) throw error;
    blockers.push('payout_paperwork_missing');
  }
  return blockers;
}

export const visitPayView = (finished: {
  visit: Finished['visit'];
  payout: Finished['payout'];
}): JobPayView =>
  payView(
    {
      payout: finished.payout ?? undefined,
      approvedPayPence: finished.visit.payPence ?? HOME_VISIT_PAY_PENCE,
      materialsPence: 0,
    },
    true,
  );

async function deskView(scope: BusinessScope, finished: Finished, now: Date): Promise<DeskVisitPayView> {
  const { visit, payout } = finished;
  const blockers = payout?.status === 'paid' ? [] : await blockersOf(scope, finished, now);
  return {
    visitId: visit.id,
    landlordId: visit.landlordId,
    address: addressLine(finished.address, finished.postcode),
    visitedOn: ukDay(visit.finishedAt!),
    handymanName: finished.handymanName,
    money: {
      ...visitPayView(finished),
      payoutId: payout?.id ?? null,
      blockers,
      transferReference: payout?.providerReference ?? null,
    },
  };
}

async function finishedVisit(scope: BusinessScope, visitId: string): Promise<Finished> {
  const [finished] = await finishedVisits(scope).where(
    and(
      eq(homeVisits.businessId, scope.businessId),
      eq(homeVisits.id, visitId),
      eq(homeVisits.status, 'done'),
    ),
  );
  if (!finished) throw new NotFoundError('finished home visit', visitId);
  return finished;
}

export async function deskVisitMoney(
  scope: BusinessScope,
  visitId: string,
  now: Date,
): Promise<DeskVisitPayView> {
  return deskView(scope, await finishedVisit(scope, visitId), now);
}

/** The finished visits still to be paid, oldest first: everyone's, or one handyman's. */
export async function owedVisitPay(
  scope: BusinessScope,
  now: Date,
  partyId?: string,
): Promise<DeskVisitPayView[]> {
  const rows = await finishedVisits(scope)
    .where(
      and(
        eq(homeVisits.businessId, scope.businessId),
        eq(homeVisits.status, 'done'),
        partyId ? eq(homeVisits.finishedBy, partyId) : undefined,
        or(isNull(payouts.id), notInArray(payouts.status, ['paid', 'reversed'])),
      ),
    )
    .orderBy(asc(homeVisits.finishedAt), asc(homeVisits.id));
  const views: DeskVisitPayView[] = [];
  for (const row of rows) views.push(await deskView(scope, row, now));
  return views;
}

/** What each of one handyman's visits is called on a list of his statements, by visit. */
export async function visitTitles(scope: BusinessScope, partyId: string): Promise<Map<string, string>> {
  const rows = await finishedVisits(scope).where(
    and(eq(homeVisits.businessId, scope.businessId), eq(homeVisits.finishedBy, partyId)),
  );
  return new Map(rows.map((row) => [row.visit.id, `Home visit, ${addressLine(row.address, row.postcode)}`]));
}

export async function signOffVisitFromDesk(
  scope: BusinessScope,
  principal: Principal,
  visitId: string,
  now: Date,
): Promise<DeskVisitPayView> {
  if (!can(principal, 'approvals.decide'))
    throw new PermissionDeniedError(principal.partyId, 'approvals.decide');
  await finishedVisit(scope, visitId);
  await approveVisitPayout(scope, { visitId, signedOffAt: now, by: partyActor(principal.partyId) });
  return deskVisitMoney(scope, visitId, now);
}

export async function recordManualVisitFromDesk(
  scope: BusinessScope,
  principal: Principal,
  visitId: string,
  input: ManualPayoutRequest,
  now: Date,
): Promise<DeskVisitPayView> {
  if (!can(principal, 'approvals.decide'))
    throw new PermissionDeniedError(principal.partyId, 'approvals.decide');
  const finished = await finishedVisit(scope, visitId);
  const blockers = await blockersOf(scope, finished, now);
  if (!finished.payout || (finished.payout.status !== 'paid' && blockers.length))
    throw new MoneyRuleError(`payout approval is required and payment must be ready: ${blockers.join(', ')}`);
  await recordTransfer(scope, principal, finished.payout, input, now);
  return deskVisitMoney(scope, visitId, now);
}

/** What a visit earns the handyman it is booked for, and where that money has got to. */
export async function handymanVisitPay(
  scope: BusinessScope,
  partyId: string,
  visitId: string,
): Promise<JobPayView> {
  const [visit] = await scope.tx
    .select()
    .from(homeVisits)
    .where(and(eq(homeVisits.businessId, scope.businessId), eq(homeVisits.id, visitId)));
  if (!visit) throw new NotFoundError('home visit', visitId);
  const [payout] = await scope.tx
    .select()
    .from(payouts)
    .where(
      and(
        eq(payouts.businessId, scope.businessId),
        eq(payouts.homeVisitId, visitId),
        eq(payouts.contractorPartyId, partyId),
      ),
    );
  const view = visitPayView({ visit, payout: payout ?? null });
  // Nothing is owed for a visit that has not been finished.
  return visit.status === 'done' ? view : { ...view, owedPence: 0, status: 'not_approved' };
}
