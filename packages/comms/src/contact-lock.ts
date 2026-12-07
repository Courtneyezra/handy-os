import { jobContactPartyId, schema, type BusinessScope } from '@handy-os/db';
import { and, desc, eq } from 'drizzle-orm';

const { jobs, parties } = schema;

export async function lockContact(
  scope: BusinessScope,
  partyId: string,
  jobId?: string | null,
): Promise<void> {
  if (jobId)
    await scope.tx
      .select({ id: jobs.id })
      .from(jobs)
      .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)))
      .for('no key update');

  const [party] = await scope.tx
    .select({ id: parties.id })
    .from(parties)
    .where(and(eq(parties.businessId, scope.businessId), eq(parties.id, partyId)))
    .for('update');
  if (!party) throw new Error(`no party ${partyId} in this business`);
}

export async function customerContactHeld(scope: BusinessScope, jobId: string): Promise<boolean> {
  const [job] = await scope.tx
    .select({ customerPartyId: jobContactPartyId })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)))
    .for('no key update');
  if (!job) return true;
  await lockContact(scope, job.customerPartyId);
  const [conversation] = await scope.tx
    .select({
      control: schema.conversations.control,
      humanHoldsThread: schema.conversations.humanHoldsThread,
    })
    .from(schema.conversations)
    .where(
      and(
        eq(schema.conversations.businessId, scope.businessId),
        eq(schema.conversations.partyId, job.customerPartyId),
      ),
    )
    .orderBy(desc(schema.conversations.createdAt), desc(schema.conversations.id))
    .limit(1)
    .for('update');
  return conversation?.control === 'human' || conversation?.humanHoldsThread === true;
}
