/**
 * The repair record of a job and what each role reads of it (contracts' `repair.ts`). The record
 * holds only who owes the sign-off and whether the finished-work notice was held back; everything
 * else is read live from where it is kept, so no second copy of a job exists.
 */
import { randomUUID } from 'node:crypto';
import {
  repairView,
  type Actor,
  type RepairFacts,
  type RepairView,
  type RepairViewer,
  type SignOffOwner,
} from '@handy-os/contracts';
import { appendEvent, schema, type BusinessScope } from '@handy-os/db';
import { raiseException } from '@handy-os/desk';
import { addressLine, can, loadPrincipal, phonesOfParties, repairAuthority } from '@handy-os/identity';
import { findQuoteLinkForJob, lastSentQuote, shownPrice } from '@handy-os/quoting';
import { and, desc, eq, inArray, isNull } from 'drizzle-orm';
import { liveLead } from './assignments';

const { bookings, documents, jobs, objectives, parties, properties, repairs } = schema;

export type RepairRecord = typeof repairs.$inferSelect;

/** The proof of work a landlord signs off on. */
const EVIDENCE_KINDS = ['before', 'after', 'extra_work_photo', 'extra_work_video'] as const;

/** The job's repair record, opened on first need. The same job always has the one record. */
export async function openRepair(scope: BusinessScope, jobId: string, by: Actor): Promise<RepairRecord> {
  const [held] = await scope.tx
    .select()
    .from(repairs)
    .where(and(eq(repairs.businessId, scope.businessId), eq(repairs.jobId, jobId)));
  if (held) return held;
  const [row] = await scope.tx
    .insert(repairs)
    .values({ id: randomUUID(), businessId: scope.businessId, jobId })
    .returning();
  await appendEvent(scope, {
    type: 'repair.opened',
    actor: by,
    subjectId: row!.id,
    payload: {},
    idempotencyKey: `repair.opened:${jobId}`,
    jobId,
  });
  return row!;
}

/**
 * Hold the finished-work notice back from a recipient who may not see the evidence, and give the
 * sign-off to the desk. The duty does not lapse with the access: Ben's queue owns it until a person
 * who may sign off does. Safe to repeat.
 */
export async function blockFinishedNotice(
  scope: BusinessScope,
  input: { jobId: string; recipientPartyId: string; by: Actor },
): Promise<RepairRecord> {
  const record = await openRepair(scope, input.jobId, input.by);
  if (record.finishedNotice === 'blocked' && record.signOffOwner === 'desk') return record;
  const from: SignOffOwner = record.signOffOwner;
  await scope.tx
    .update(repairs)
    .set({ finishedNotice: 'blocked', signOffOwner: 'desk', updatedAt: new Date() })
    .where(and(eq(repairs.businessId, scope.businessId), eq(repairs.id, record.id)));
  await appendEvent(scope, {
    type: 'repair.finished_notice_blocked',
    actor: input.by,
    subjectId: record.id,
    payload: { recipientPartyId: input.recipientPartyId, reason: 'no_evidence_rights' },
    idempotencyKey: `repair.finished_notice_blocked:${record.id}`,
    jobId: input.jobId,
  });
  if (from !== 'desk')
    await appendEvent(scope, {
      type: 'repair.sign_off_owner_changed',
      actor: input.by,
      subjectId: record.id,
      payload: { from, to: 'desk', reason: 'no_evidence_rights' },
      idempotencyKey: `repair.sign_off_owner_changed:${record.id}:desk`,
      jobId: input.jobId,
    });
  await raiseException(scope, {
    kind: 'held',
    reason: 'sign_off_without_payer',
    key: `repair.sign_off:${input.jobId}`,
    jobId: input.jobId,
    context: {},
    by: input.by,
  });
  return { ...record, finishedNotice: 'blocked', signOffOwner: 'desk' };
}

/** What the job, quote and visit say about a repair, read now. Null when the business has no such job. */
export async function repairFactsOf(scope: BusinessScope, jobId: string): Promise<RepairFacts | null> {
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
  const record = await openRepairForRead(scope, jobId);

  const [booked] = await scope.tx
    .select({ day: bookings.firstDay, handyman: parties.displayName })
    .from(bookings)
    .innerJoin(
      parties,
      and(eq(parties.businessId, bookings.businessId), eq(parties.id, bookings.contractorPartyId)),
    )
    .where(
      and(eq(bookings.businessId, scope.businessId), eq(bookings.jobId, jobId), isNull(bookings.releasedAt)),
    )
    .orderBy(desc(bookings.createdAt))
    .limit(1);

  const link = await findQuoteLinkForJob(scope, jobId);
  const sent = link ? await lastSentQuote(scope, link.quoteId) : null;
  const pricePence = sent ? (await shownPrice(scope, sent)).totalPence : null;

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
    visitDay: booked?.day ?? null,
    handymanFirstName: first(booked?.handyman ?? undefined),
    pricePence,
    customerPhone:
      (await phonesOfParties(scope, [job.job.customerPartyId])).get(job.job.customerPartyId) ?? null,
    tenantFirstName: job.job.tenantPartyId ? first(names.get(job.job.tenantPartyId)) : null,
    evidenceCount: evidence.length,
    signOffOwner: record?.signOffOwner ?? 'payer',
    finishedNotice: record?.finishedNotice ?? 'pending',
  };
}

async function openRepairForRead(scope: BusinessScope, jobId: string): Promise<RepairRecord | null> {
  const [row] = await scope.tx
    .select()
    .from(repairs)
    .where(and(eq(repairs.businessId, scope.businessId), eq(repairs.jobId, jobId)));
  return row ?? null;
}

/**
 * One role's view of a repair, for the person asking, or null when that person is not entitled to
 * it. Every check is read now: a manager's roles and link to the home (and, separately, their right
 * to the evidence), the tenant's place on the job, the handyman's live lead, the desk's roles.
 */
export async function loadRepairView(
  scope: BusinessScope,
  input: { jobId: string; viewer: RepairViewer; partyId: string },
): Promise<RepairView | null> {
  const facts = await repairFactsOf(scope, input.jobId);
  if (!facts) return null;
  switch (input.viewer) {
    case 'manager': {
      // Approval is the right to act on the repair at all; evidence is a separate right.
      const mayAct = await repairAuthority(scope, input.partyId, input.jobId, 'approve');
      if (!mayAct.allowed) return null;
      const mayDisclose = await repairAuthority(scope, input.partyId, input.jobId, 'see_evidence');
      return repairView('manager', facts, mayDisclose.allowed);
    }
    case 'tenant': {
      const [job] = await scope.tx
        .select({ tenantPartyId: jobs.tenantPartyId })
        .from(jobs)
        .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, input.jobId)));
      return job?.tenantPartyId === input.partyId ? repairView('tenant', facts) : null;
    }
    case 'handyman':
      return (await liveLead(scope, input.jobId)) === input.partyId ? repairView('handyman', facts) : null;
    case 'desk': {
      const principal = await loadPrincipal(scope, input.partyId);
      return principal && can(principal, 'desk.view_all') ? repairView('desk', facts) : null;
    }
  }
}
