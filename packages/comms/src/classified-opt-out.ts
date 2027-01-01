import { and, eq } from 'drizzle-orm';
import { schema, enqueueJob, type BusinessScope } from '@handy-os/db';
import { partyActor } from '@handy-os/contracts';
import { recordOptOut, recordCallConsent, recordReminderRefusal } from '@handy-os/identity';
import { conversationControl } from './conversations';

export async function recordClassifiedOptOut(
  scope: BusinessScope,
  input: {
    partyId: string;
    turnIds: readonly string[];
    kind: 'call_only' | 'all_contact' | 'calls_allowed' | 'marketing_only';
    at?: Date;
  },
): Promise<boolean> {
  let current = false;
  for (const turnId of input.turnIds) {
    const [source] = await scope.tx
      .select({
        identifierId: schema.turns.partyIdentifierId,
        channel: schema.turns.channel,
        partyId: schema.partyIdentifiers.partyId,
        conversationId: schema.turns.conversationId,
        jobId: schema.turns.jobId,
      })
      .from(schema.turns)
      .innerJoin(
        schema.partyIdentifiers,
        and(
          eq(schema.partyIdentifiers.businessId, schema.turns.businessId),
          eq(schema.partyIdentifiers.id, schema.turns.partyIdentifierId),
        ),
      )
      .where(
        and(
          eq(schema.turns.businessId, scope.businessId),
          eq(schema.turns.id, turnId),
          eq(schema.turns.direction, 'inbound'),
          eq(schema.partyIdentifiers.partyId, input.partyId),
        ),
      );
    if (!source?.identifierId) throw new Error('Opt-out source identifier is missing');
    const recorded = await (input.kind === 'calls_allowed' ? recordCallConsent : recordOptOut)(scope, {
      identifierId: source.identifierId,
      partyId: source.partyId,
      channel: source.channel,
      turnId,
      scope: input.kind === 'all_contact' ? 'all' : input.kind === 'marketing_only' ? 'marketing' : 'call',
      by: partyActor(source.partyId),
    });
    if (recorded.obsolete) continue;
    // A marketing withdrawal already held stays what it was; only a refusal made here is marked as one.
    if (input.kind === 'marketing_only' && recorded.recorded)
      await recordReminderRefusal(scope, {
        consentId: recorded.consentId,
        partyId: source.partyId,
        turnId,
        channel: source.channel,
        by: partyActor(source.partyId),
      });
    current = true;
    // A preference is confirmed when it is newly recorded; a stop once, whoever recorded it first
    // (the inbound STOP keyword records it before this reading does): the captain's Q15 line.
    // A refusal of reminders is not confirmed by a fixed line: the desk answers the customer's words.
    if (input.kind === 'all_contact' || (recorded.recorded && input.kind !== 'marketing_only')) {
      const contact = await conversationControl(scope, source.conversationId);
      const [job] = source.jobId
        ? await scope.tx
            .select({ scopeVersion: schema.jobs.scopeVersion })
            .from(schema.jobs)
            .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, source.jobId)))
        : [];
      await enqueueJob(
        scope,
        {
          type: 'communication.confirm_preference',
          payload: {
            consentId: recorded.consentId,
            turnId,
            contactRevision: contact.revision,
            jobId: source.jobId,
            scopeVersion: job?.scopeVersion ?? null,
          },
          dedupeKey: `communication_preference:${recorded.consentId}`,
        },
        input.at,
      );
    }
  }
  return current;
}
