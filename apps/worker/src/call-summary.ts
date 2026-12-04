/** Writes a stored call's short summary beside its transcript: one small model request for each call. */
import { summariseCallTranscript, type ModelClient } from '@handy-os/agents';
import { appendEvent, schema, withBusiness, type BusinessContext, type Database } from '@handy-os/db';
import { and, eq } from 'drizzle-orm';

const { conversations, parties, turns } = schema;

export async function summariseCall(
  db: Database,
  context: BusinessContext,
  turnId: string,
  deps: { client: ModelClient; now: Date },
): Promise<'written' | 'skipped' | 'gave_up'> {
  const wanted = await withBusiness(db, context, async (scope) => {
    const [row] = await scope.tx
      .select({
        channel: turns.channel,
        body: turns.body,
        summary: turns.callSummary,
        redactedAt: turns.redactedAt,
        erasedAt: parties.erasedAt,
      })
      .from(turns)
      .innerJoin(
        conversations,
        and(eq(conversations.businessId, turns.businessId), eq(conversations.id, turns.conversationId)),
      )
      .innerJoin(
        parties,
        and(eq(parties.businessId, conversations.businessId), eq(parties.id, conversations.partyId)),
      )
      .where(and(eq(turns.businessId, scope.businessId), eq(turns.id, turnId)));
    return row?.channel === 'call' && row.body.trim() && !row.summary && !row.redactedAt && !row.erasedAt
      ? row.body
      : null;
  });
  if (!wanted) return 'skipped';
  const { summary, record, failure } = await summariseCallTranscript(deps.client, wanted);
  if (failure === 'provider') throw new Error('the call summary request got no answer');
  if (!summary) return 'gave_up';
  return withBusiness(db, context, async (scope) => {
    // The words may have gone to erasure or retention while the model read them: then so does this.
    const [row] = await scope.tx
      .select()
      .from(turns)
      .where(and(eq(turns.businessId, scope.businessId), eq(turns.id, turnId)))
      .for('update');
    if (!row || row.redactedAt || row.callSummary || row.body !== wanted) return 'skipped';
    await scope.tx
      .update(turns)
      .set({ callSummary: summary })
      .where(and(eq(turns.businessId, scope.businessId), eq(turns.id, turnId)));
    await appendEvent(scope, {
      type: 'turn.call_summarised',
      actor: 'agent:call_summary',
      subjectId: turnId,
      payload: { model: record.model, costPence: record.costPence },
      idempotencyKey: `turn.call_summarised:${turnId}`,
      occurredAt: deps.now,
      channel: 'call',
      ...(row.jobId ? { jobId: row.jobId } : {}),
    });
    return 'written';
  });
}
