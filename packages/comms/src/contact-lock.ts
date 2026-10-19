import { schema, type BusinessScope } from '@handy-os/db';
import { and, eq } from 'drizzle-orm';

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
