import { schema, type BusinessScope } from '@handy-os/db';
import { refundsOfJobs } from '@handy-os/desk';
import { addressLine, homesOf, landlordById } from '@handy-os/identity';
import { and, eq, gte, inArray, lt } from 'drizzle-orm';

const { events, homeIssues, homeVisits, invoices, jobs, ledgerPostings, parties, payments } = schema;

export interface HomeRecapFacts {
  propertyId: string;
  address: string;
  repairs: number;
  sorted: number;
  visits: number;
  spentPence: number;
}

/** Read only the landlord's current homes and the activity recorded in [from, until). */
export async function landlordRecapFacts(
  scope: BusinessScope,
  input: { landlordId: string; from: Date; until: Date },
): Promise<HomeRecapFacts[]> {
  if (input.from >= input.until) throw new RangeError('the recap period must have a beginning and an end');
  const landlord = await landlordById(scope, input.landlordId);
  if (!landlord) return [];
  const [person] = await scope.tx
    .select({ erasedAt: parties.erasedAt })
    .from(parties)
    .where(and(eq(parties.businessId, scope.businessId), eq(parties.id, landlord.partyId)));
  if (!person || person.erasedAt) return [];
  const homes = await homesOf(scope, landlord.partyId);
  if (!homes.length) return [];
  const facts = new Map(
    homes.map((home) => [
      home.propertyId,
      {
        propertyId: home.propertyId,
        address: addressLine(home.address, home.postcode),
        repairs: 0,
        sorted: 0,
        visits: 0,
        spentPence: 0,
      },
    ]),
  );
  const ids = [...facts.keys()];
  const within = and(gte(events.occurredAt, input.from), lt(events.occurredAt, input.until));
  const repaired = await scope.tx
    .selectDistinct({ jobId: jobs.id, propertyId: jobs.propertyId })
    .from(events)
    .innerJoin(jobs, and(eq(jobs.businessId, events.businessId), eq(jobs.id, events.jobId)))
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.type, 'job.completed'),
        within,
        eq(jobs.customerPartyId, landlord.partyId),
        inArray(jobs.propertyId, ids),
      ),
    );
  for (const row of repaired) facts.get(row.propertyId!)!.repairs += 1;
  const sorted = await scope.tx
    .selectDistinct({ issueId: homeIssues.id, propertyId: homeIssues.propertyId })
    .from(events)
    .innerJoin(
      homeIssues,
      and(eq(homeIssues.businessId, events.businessId), eq(homeIssues.id, events.subjectId)),
    )
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.type, 'home_issue.recorded'),
        within,
        eq(homeIssues.landlordId, landlord.id),
        eq(homeIssues.kind, 'sorted'),
        inArray(homeIssues.propertyId, ids),
      ),
    );
  const reopened = sorted.length
    ? await scope.tx
        .selectDistinct({ issueId: events.subjectId })
        .from(events)
        .where(
          and(
            eq(events.businessId, scope.businessId),
            eq(events.type, 'home_issue.repair_opened'),
            inArray(
              events.subjectId,
              sorted.map((row) => row.issueId),
            ),
            lt(events.occurredAt, input.until),
          ),
        )
    : [];
  const reopenedIds = new Set(reopened.map((row) => row.issueId));
  for (const row of sorted) if (!reopenedIds.has(row.issueId)) facts.get(row.propertyId)!.sorted += 1;
  const visits = await scope.tx
    .selectDistinct({ visitId: homeVisits.id, propertyId: homeVisits.propertyId })
    .from(events)
    .innerJoin(
      homeVisits,
      and(eq(homeVisits.businessId, events.businessId), eq(homeVisits.id, events.subjectId)),
    )
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.type, 'home_visit.finished'),
        within,
        eq(homeVisits.landlordId, landlord.id),
        inArray(homeVisits.propertyId, ids),
      ),
    );
  for (const row of visits) facts.get(row.propertyId)!.visits += 1;
  const paid = await scope.tx
    .select({ propertyId: jobs.propertyId, amountPence: ledgerPostings.amountPence })
    .from(payments)
    .innerJoin(
      invoices,
      and(eq(invoices.businessId, payments.businessId), eq(invoices.id, payments.invoiceId)),
    )
    .innerJoin(jobs, and(eq(jobs.businessId, payments.businessId), eq(jobs.id, payments.jobId)))
    .innerJoin(
      ledgerPostings,
      and(
        eq(ledgerPostings.businessId, payments.businessId),
        eq(ledgerPostings.entryId, payments.ledgerEntryId),
      ),
    )
    .where(
      and(
        eq(payments.businessId, scope.businessId),
        eq(invoices.customerPartyId, landlord.partyId),
        eq(jobs.customerPartyId, landlord.partyId),
        inArray(jobs.propertyId, ids),
        gte(payments.receivedAt, input.from),
        lt(payments.receivedAt, input.until),
        eq(ledgerPostings.account, 'provider_clearing'),
        eq(ledgerPostings.direction, 'debit'),
      ),
    );
  for (const row of paid) facts.get(row.propertyId!)!.spentPence += row.amountPence;
  const landlordJobs = await scope.tx
    .select({ id: jobs.id, propertyId: jobs.propertyId })
    .from(jobs)
    .where(
      and(
        eq(jobs.businessId, scope.businessId),
        eq(jobs.customerPartyId, landlord.partyId),
        inArray(jobs.propertyId, ids),
      ),
    );
  const homeOfJob = new Map(landlordJobs.map((job) => [job.id, job.propertyId!]));
  for (const refund of await refundsOfJobs(scope, [...homeOfJob.keys()]))
    if (refund.at >= input.from && refund.at < input.until)
      facts.get(homeOfJob.get(refund.jobId)!)!.spentPence -= refund.amountPence;
  return [...facts.values()];
}
