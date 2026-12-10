/**
 * The name on a job's quote and invoice, when it is not the customer's own: an owner who pays, or a
 * company. The customer stays the person we talk to, and every message greets them.
 */
import { randomUUID } from 'node:crypto';
import {
  knownName,
  UNNAMED_PARTY,
  type Actor,
  type PartyKind,
  type PartySource,
  type PayerNameRefusal,
} from '@handy-os/contracts';
import { appendEvent, schema, type BusinessScope } from '@handy-os/db';
import { and, eq, isNotNull, isNull, ne } from 'drizzle-orm';
import { createParty } from './parties';

const { invoices, jobs, parties } = schema;

export interface PayerName {
  name: string;
  kind: PartyKind;
}

export type PayerNameResult =
  { ok: true; changed: boolean } | { ok: false; reason: PayerNameRefusal | 'not_found' };

/**
 * The payer named on a job, or null when the quote and invoice are in the customer's own name. A
 * tenant's repair has none: the landlord it was handed to is the customer, and pays.
 */
export async function payerNameOfJob(scope: BusinessScope, jobId: string): Promise<PayerName | null> {
  const [row] = await scope.tx
    .select({ name: parties.displayName, kind: parties.kind })
    .from(jobs)
    .innerJoin(parties, and(eq(parties.businessId, jobs.businessId), eq(parties.id, jobs.payerPartyId)))
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId), isNull(jobs.tenantPartyId)));
  const name = knownName(row?.name);
  return row && name ? { name, kind: row.kind } : null;
}

/** Why the job's name cannot change now, or null while it can. */
export async function payerNameLockOf(
  scope: BusinessScope,
  jobId: string,
): Promise<'tenant_repair' | 'invoiced' | null> {
  const [job] = await scope.tx
    .select({ tenantPartyId: jobs.tenantPartyId })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)));
  if (job?.tenantPartyId) return 'tenant_repair';
  const [presented] = await scope.tx
    .select({ id: invoices.id })
    .from(invoices)
    .where(
      and(
        eq(invoices.businessId, scope.businessId),
        eq(invoices.jobId, jobId),
        ne(invoices.status, 'void'),
        isNotNull(invoices.balancePresentedAt),
      ),
    )
    .limit(1);
  return presented ? 'invoiced' : null;
}

/**
 * Put a name on the job's quote and invoice, change it, or take it off (`name: null`). Refused once
 * the invoice has been presented, because its PDF is a financial record that keeps its name.
 */
export async function setPayerName(
  scope: BusinessScope,
  input: { jobId: string; name: string | null; kind?: PartyKind; createdFrom: PartySource; by: Actor },
): Promise<PayerNameResult> {
  // The job's lock is the one presenting an invoice takes, so neither passes the other.
  const [job] = await scope.tx
    .select({ payerPartyId: jobs.payerPartyId })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, input.jobId)))
    .for('update');
  if (!job) return { ok: false, reason: 'not_found' };
  const locked = await payerNameLockOf(scope, input.jobId);
  if (locked) return { ok: false, reason: locked };

  const name = input.name === null ? null : knownName(input.name);
  if (input.name !== null && (!name || name.length > 120)) return { ok: false, reason: 'not_a_name' };
  const kind = input.kind ?? 'person';

  const named = (payerPartyId: string) =>
    appendEvent(scope, {
      type: 'job.payer_named',
      actor: input.by,
      subjectId: input.jobId,
      payload: { payerPartyId, cleared: name === null },
      idempotencyKey: `job.payer_named:${input.jobId}:${randomUUID()}`,
      jobId: input.jobId,
      partyId: payerPartyId,
    });

  if (!job.payerPartyId) {
    if (name === null) return { ok: true, changed: false };
    const payerPartyId = await createParty(scope, {
      kind,
      displayName: name,
      createdFrom: input.createdFrom,
      by: input.by,
    });
    await scope.tx
      .update(jobs)
      .set({ payerPartyId })
      .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, input.jobId)));
    await named(payerPartyId);
    return { ok: true, changed: true };
  }

  const mine = and(eq(parties.businessId, scope.businessId), eq(parties.id, job.payerPartyId));
  const [payer] = await scope.tx
    .select({ name: parties.displayName, kind: parties.kind, erasedAt: parties.erasedAt })
    .from(parties)
    .where(mine)
    .for('update');
  // An erased name stays erased.
  if (!payer || payer.erasedAt) return { ok: false, reason: 'not_found' };
  const next = { displayName: name ?? UNNAMED_PARTY, kind: name === null ? payer.kind : kind };
  if (payer.name === next.displayName && payer.kind === next.kind) return { ok: true, changed: false };
  await scope.tx.update(parties).set(next).where(mine);
  await appendEvent(scope, {
    type: 'party.name_confirmed',
    actor: input.by,
    subjectId: job.payerPartyId,
    payload: {},
    idempotencyKey: `party.name_confirmed:payer:${job.payerPartyId}:${randomUUID()}`,
    partyId: job.payerPartyId,
  });
  await named(job.payerPartyId);
  return { ok: true, changed: true };
}
