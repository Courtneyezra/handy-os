/**
 * What each role reads of a job's repair (contracts' `repair.ts`), cut from the live job, quote,
 * visit and evidence so no second copy of a job exists. Who owes the sign-off is the record
 * (`@handy-os/desk`'s `repairRecordOf`); a record is not authority, so every view is authorised here,
 * now, before any fact is read.
 */
import {
  repairView,
  systemActor,
  type RepairFacts,
  type RepairView,
  type RepairViewer,
} from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import { isRepairJob, openRepair, repairRecordOf } from '@handy-os/desk';
import {
  addressLine,
  can,
  liveTenanciesOf,
  loadPrincipal,
  phonesOfParties,
  repairAuthority,
} from '@handy-os/identity';
import { loadPaidCheckout } from '@handy-os/money';
import { findQuoteLinkForJob, lastSentQuote, loadQuoteForJob, shownPrice } from '@handy-os/quoting';
import { loadJobBooking } from '@handy-os/scheduling';
import { and, eq, inArray } from 'drizzle-orm';
import { liveLead } from './assignments';
import { paidJobMoney } from './job-progress';

const { documents, jobs, objectives, parties, properties } = schema;

/** The proof of work a landlord signs off on. */
const EVIDENCE_KINDS = ['before', 'after', 'extra_work_photo', 'extra_work_video'] as const;

/**
 * What the job, quote and visit say about a repair, read now. Unauthorised: every caller cuts a view
 * for a person it has already authorised. Null when the business has no such job.
 */
async function repairFactsOf(scope: BusinessScope, jobId: string): Promise<RepairFacts | null> {
  const [job] = await scope.tx
    .select({
      job: jobs,
      title: objectives.title,
      address: properties.address,
      postcode: properties.postcode,
    })
    .from(jobs)
    .innerJoin(
      objectives,
      and(eq(objectives.businessId, jobs.businessId), eq(objectives.id, jobs.objectiveId)),
    )
    .leftJoin(properties, and(eq(properties.businessId, jobs.businessId), eq(properties.id, jobs.propertyId)))
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)));
  if (!job) return null;
  // A repair has its record from the first time anyone reads it, so a sign-off owner is never assumed.
  const record = (await isRepairJob(scope, jobId))
    ? await openRepair(scope, jobId, systemActor('repair_record'))
    : await repairRecordOf(scope, jobId);

  // Only the booking the customer holds: a held or offered day is a proposal, not the visit.
  const held = await loadJobBooking(scope, jobId);
  const booking = held?.status === 'confirmed' ? held : null;
  const [handyman] = booking
    ? await scope.tx
        .select({ name: parties.displayName })
        .from(parties)
        .where(and(eq(parties.businessId, scope.businessId), eq(parties.id, booking.contractorPartyId)))
    : [];

  const link = await findQuoteLinkForJob(scope, jobId);
  // What was agreed is what the customer's page states: the paid job's money (the invoice, or the
  // approved version once extra work was accepted); before payment, the price they were sent.
  const paid = await loadPaidCheckout(scope, jobId);
  let pricePence: number | null = null;
  if (paid?.invoiceId) {
    const quote = await loadQuoteForJob(scope, jobId);
    const standing = quote?.current?.status === 'approved' ? quote.current : null;
    pricePence = (await paidJobMoney(scope, { jobId, invoiceId: paid.invoiceId, standing })).totalPence;
  } else if (!paid && link) {
    const sent = await lastSentQuote(scope, link.quoteId);
    pricePence = sent ? (await shownPrice(scope, sent)).totalPence : null;
  }

  const people = [job.job.customerPartyId, job.job.tenantPartyId].filter((id): id is string => !!id);
  const names = new Map(
    (
      await scope.tx
        .select({ id: parties.id, name: parties.displayName })
        .from(parties)
        .where(and(eq(parties.businessId, scope.businessId), inArray(parties.id, people)))
    ).map((row) => [row.id, row.name ?? '']),
  );
  const evidence = await scope.tx
    .select({ id: documents.id })
    .from(documents)
    .where(
      and(
        eq(documents.businessId, scope.businessId),
        eq(documents.jobId, jobId),
        inArray(documents.kind, EVIDENCE_KINDS),
      ),
    );
  const first = (name: string | undefined) => name?.trim().split(/\s+/)[0] || null;
  return {
    jobId,
    title: job.title,
    stage: job.job.stage,
    homeAddress: job.address ? addressLine(job.address, job.postcode) : '',
    visitDay: booking?.firstDay ?? null,
    handymanFirstName: first(handyman?.name ?? undefined),
    pricePence,
    customerPhone:
      (await phonesOfParties(scope, [job.job.customerPartyId])).get(job.job.customerPartyId) ?? null,
    tenantFirstName: job.job.tenantPartyId ? first(names.get(job.job.tenantPartyId)) : null,
    evidenceCount: evidence.length,
    signOffOwner: record?.signOffOwner ?? 'payer',
    finishedNotice: record?.finishedNotice ?? 'pending',
  };
}

/**
 * One role's view of a repair, for the person asking, or null when that person is not entitled to
 * it. Entitlement is read now and before any fact: a manager through `repairAuthority` (and their
 * evidence right separately), a tenant by a current tenancy at the repair's home, a handyman by a
 * contractor role and the job's live lead, the desk by its roles.
 */
export async function loadRepairView(
  scope: BusinessScope,
  input: { jobId: string; viewer: RepairViewer; partyId: string },
): Promise<RepairView | null> {
  const allowed = await entitled(scope, input);
  if (!allowed) return null;
  const facts = await repairFactsOf(scope, input.jobId);
  if (!facts) return null;
  return repairView(input.viewer, facts, allowed.mayDisclose);
}

async function entitled(
  scope: BusinessScope,
  input: { jobId: string; viewer: RepairViewer; partyId: string },
): Promise<{ mayDisclose: boolean } | null> {
  switch (input.viewer) {
    case 'manager': {
      // Approval is the right to act on the repair at all; evidence is a separate right.
      if (!(await repairAuthority(scope, input.partyId, input.jobId, 'approve')).allowed) return null;
      const evidence = await repairAuthority(scope, input.partyId, input.jobId, 'see_evidence');
      return { mayDisclose: evidence.allowed };
    }
    case 'tenant': {
      const [job] = await scope.tx
        .select({ tenantPartyId: jobs.tenantPartyId, propertyId: jobs.propertyId })
        .from(jobs)
        .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, input.jobId)));
      if (job?.tenantPartyId !== input.partyId) return null;
      const living = await liveTenanciesOf(scope, input.partyId);
      return living.some((tenancy) => tenancy.propertyId === job.propertyId) ? { mayDisclose: false } : null;
    }
    case 'handyman': {
      const principal = await loadPrincipal(scope, input.partyId);
      if (!principal || !can(principal, 'jobs.view_assigned')) return null;
      return (await liveLead(scope, input.jobId)) === input.partyId ? { mayDisclose: false } : null;
    }
    case 'desk': {
      const principal = await loadPrincipal(scope, input.partyId);
      return principal && can(principal, 'desk.view_all') && (await jobInBusiness(scope, input.jobId))
        ? { mayDisclose: true }
        : null;
    }
  }
}

async function jobInBusiness(scope: BusinessScope, jobId: string): Promise<boolean> {
  const [job] = await scope.tx
    .select({ id: jobs.id })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)));
  return !!job;
}
