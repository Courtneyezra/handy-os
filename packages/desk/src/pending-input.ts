import { and, eq, gt, min, or } from 'drizzle-orm';
import { schema, type BusinessScope } from '@handy-os/db';
import { coveredByReply, upgradeCaseFile, type CaseFile } from './case-file';

export async function hasPendingQuoteInput(
  scope: BusinessScope,
  jobId: string,
  versionId: string,
): Promise<boolean> {
  const { jobs, parties, conversations, turns, events, caseFiles } = schema;
  const [job] = await scope.tx
    .select({ customerPartyId: jobs.customerPartyId })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)))
    .for('no key update');
  if (!job) return true;
  await scope.tx
    .select({ id: parties.id })
    .from(parties)
    .where(and(eq(parties.businessId, scope.businessId), eq(parties.id, job.customerPartyId)))
    .for('update');
  const [boundary] = await scope.tx
    .select({ seq: min(events.seq) })
    .from(events)
    .where(and(eq(events.businessId, scope.businessId), eq(events.subjectId, versionId)));
  if (!boundary?.seq) return true;
  const inbound = await scope.tx
    .select({ id: turns.id, conversationId: turns.conversationId })
    .from(turns)
    .innerJoin(
      conversations,
      and(eq(conversations.businessId, turns.businessId), eq(conversations.id, turns.conversationId)),
    )
    .innerJoin(
      events,
      and(
        eq(events.businessId, turns.businessId),
        eq(events.subjectId, turns.id),
        eq(events.type, 'turn.recorded'),
      ),
    )
    .where(
      and(
        eq(turns.businessId, scope.businessId),
        eq(turns.direction, 'inbound'),
        eq(conversations.partyId, job.customerPartyId),
        or(eq(conversations.jobId, jobId), eq(turns.jobId, jobId)),
        gt(events.seq, boundary.seq),
      ),
    );
  const records = await scope.tx
    .select({ conversationId: caseFiles.conversationId, record: caseFiles.record })
    .from(caseFiles)
    .where(and(eq(caseFiles.businessId, scope.businessId), eq(caseFiles.jobId, jobId)));
  if (
    records.some((record) => {
      const file = upgradeCaseFile(record.record as unknown as CaseFile);
      return file.held.some((item) => item.reason.startsWith('scope_changed:'));
    })
  )
    return true;
  return inbound.some(
    (input) =>
      !records.some((record) => {
        if (record.conversationId !== input.conversationId) return false;
        const file = upgradeCaseFile(record.record as unknown as CaseFile);
        const turn = file.turns.find((turn) => turn.id === input.id);
        return !!turn && (!!turn.handledBy || coveredByReply(file, turn));
      }),
  );
}
