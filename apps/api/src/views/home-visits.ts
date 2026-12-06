/** A home's visits as Ben and the landlord see them, and the visits in a handyman's work. */
import type { DeskHomeVisits, HandymanVisitCard, OpenVisit } from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import { HOME_VISIT_PAY_PENCE } from '@handy-os/domain';
import { addressLine } from '@handy-os/identity';
import { homeVisitDays, homeVisitPaidFor, ukDay, type HomeVisitRow } from '@handy-os/scheduling';
import { and, asc, desc, eq, gte, inArray, ne, or } from 'drizzle-orm';
import { visitPayView } from '../visit-money';

const { homeVisitChecks, homeVisits, parties, payouts, properties, tenancies } = schema;

/** How far back a finished visit stays in the handyman's work. */
const FINISHED_SHOWN_DAYS = 28;

const ofHome = (scope: BusinessScope, landlordId: string, propertyId: string) =>
  and(
    eq(homeVisits.businessId, scope.businessId),
    eq(homeVisits.landlordId, landlordId),
    eq(homeVisits.propertyId, propertyId),
  );

async function openRow(
  scope: BusinessScope,
  landlordId: string,
  propertyId: string,
): Promise<HomeVisitRow | null> {
  const [row] = await scope.tx
    .select()
    .from(homeVisits)
    .where(and(ofHome(scope, landlordId, propertyId), ne(homeVisits.status, 'done')));
  return row ?? null;
}

const finishedOf = (scope: BusinessScope, landlordId: string, propertyId: string) =>
  scope.tx
    .select()
    .from(homeVisits)
    .where(and(ofHome(scope, landlordId, propertyId), eq(homeVisits.status, 'done')))
    .orderBy(desc(homeVisits.finishedAt));

async function openVisit(
  scope: BusinessScope,
  row: HomeVisitRow,
  first: boolean,
  now: Date,
): Promise<OpenVisit> {
  return {
    visitId: row.id,
    status: row.status,
    first,
    dueOn: row.dueOn,
    day: row.day,
    slot: row.slot,
    started: row.startedAt !== null,
    options: (await homeVisitDays(scope, row, now)).map(({ day, slot }) => ({ day, slot })),
  };
}

export async function landlordOpenVisit(
  scope: BusinessScope,
  landlordId: string,
  propertyId: string,
  now: Date,
): Promise<OpenVisit | null> {
  const row = await openRow(scope, landlordId, propertyId);
  if (!row) return null;
  // Without a paid plan there is no day for the landlord to pick; a booked visit is still theirs to see.
  if (row.status === 'planned' && !(await homeVisitPaidFor(scope, row))) return null;
  const done = await finishedOf(scope, landlordId, propertyId);
  return openVisit(scope, row, done.length === 0, now);
}

export async function deskHomeVisits(
  scope: BusinessScope,
  landlordId: string,
  propertyId: string,
  now: Date,
): Promise<DeskHomeVisits> {
  const row = await openRow(scope, landlordId, propertyId);
  const done = await finishedOf(scope, landlordId, propertyId);
  let open: DeskHomeVisits['open'] = null;
  if (row) {
    const [handyman] = row.contractorPartyId
      ? await scope.tx
          .select({ name: parties.displayName })
          .from(parties)
          .where(and(eq(parties.businessId, scope.businessId), eq(parties.id, row.contractorPartyId)))
      : [];
    const living = await scope.tx
      .select({ id: tenancies.id, endedAt: tenancies.endedAt, redactedAt: tenancies.redactedAt })
      .from(tenancies)
      .where(and(eq(tenancies.businessId, scope.businessId), eq(tenancies.propertyId, propertyId)));
    const told = new Set(row.notices.map((notice) => notice.tenancyId));
    open = {
      ...(await openVisit(scope, row, done.length === 0, now)),
      handyman: handyman?.name ?? null,
      tenantsTold:
        row.status === 'booked' &&
        living.every((tenancy) => tenancy.endedAt || tenancy.redactedAt || told.has(tenancy.id)),
      missed: row.status === 'booked' && !row.startedAt && row.day! < ukDay(now),
    };
  }
  const findings = done.length
    ? await scope.tx
        .select()
        .from(homeVisitChecks)
        .where(
          and(
            eq(homeVisitChecks.businessId, scope.businessId),
            inArray(
              homeVisitChecks.visitId,
              done.map((visit) => visit.id),
            ),
            eq(homeVisitChecks.state, 'needs_work'),
          ),
        )
        .orderBy(asc(homeVisitChecks.position))
    : [];
  return {
    open,
    done: done.map((visit) => ({
      visitId: visit.id,
      finishedAt: visit.finishedAt!.toISOString(),
      reportSentAt: visit.reportSentAt?.toISOString() ?? null,
      findings: findings
        .filter((check) => check.visitId === visit.id)
        .map((check) => ({ name: check.name, note: check.note, jobId: check.repairJobId })),
    })),
  };
}

/** The visits booked for this handyman, soonest first, then those he finished lately. */
export async function handymanVisitCards(
  scope: BusinessScope,
  partyId: string,
  now: Date,
): Promise<HandymanVisitCard[]> {
  const since = new Date(now.getTime() - FINISHED_SHOWN_DAYS * 86_400_000);
  const rows = await scope.tx
    .select({
      visit: homeVisits,
      payout: payouts,
      address: properties.address,
      postcode: properties.postcode,
    })
    .from(homeVisits)
    .innerJoin(
      properties,
      and(eq(properties.businessId, homeVisits.businessId), eq(properties.id, homeVisits.propertyId)),
    )
    .leftJoin(
      payouts,
      and(
        eq(payouts.businessId, homeVisits.businessId),
        eq(payouts.homeVisitId, homeVisits.id),
        eq(payouts.contractorPartyId, partyId),
      ),
    )
    .where(
      and(
        eq(homeVisits.businessId, scope.businessId),
        eq(homeVisits.contractorPartyId, partyId),
        or(eq(homeVisits.status, 'booked'), gte(homeVisits.finishedAt, since)),
      ),
    )
    .orderBy(asc(homeVisits.day), asc(homeVisits.slot), asc(homeVisits.id));
  return rows
    .map(({ visit, payout, address, postcode }) => {
      const finished = visit.status === 'done';
      const money = visitPayView({ visit, payout });
      return {
        visitId: visit.id,
        address: addressLine(address, postcode),
        day: visit.day!,
        slot: visit.slot!,
        finished,
        payPence: visit.payPence ?? HOME_VISIT_PAY_PENCE,
        owedPence: finished ? money.owedPence : 0,
        paidPence: money.paidPence,
      };
    })
    .sort((a, b) => Number(a.finished) - Number(b.finished));
}
