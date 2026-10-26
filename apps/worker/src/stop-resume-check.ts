import { and, eq } from 'drizzle-orm';
import { conversationOf, sendMessage, sendResultOf, type GateDeps, type SendResult } from '@handy-os/comms';
import { withBusiness, schema, type BusinessScope, type Database } from '@handy-os/db';
import { decidedOnce, recordAgentDecision, stopResumeKeys, type FixedLine } from '@handy-os/desk';
import { STOP_RESUME_QUESTION, systemActor } from '@handy-os/contracts';
import { LostQueueClaimError } from './claim';
import type { QueueWork } from './queue';

/**
 * The stop's one question (ruling 271), once per stop, to the address the customer wrote again on:
 * as written, with no model asked, through the stop's own sender, which the gate lets carry only
 * this and the stop's line. It goes after the stop's line, and not at all once the stop is lifted
 * or the customer stopped again before it went.
 */
export async function askStopResume(
  db: Database,
  work: QueueWork<'communication.stop_resume_check'>,
  now: Date,
  deps: { gate: GateDeps },
) {
  if (!work.claim) throw new LostQueueClaimError();
  const claim = work.claim;
  const context = { businessId: work.businessId };
  const { consentId, turnId } = work.payload;
  const keys = stopResumeKeys(consentId);
  const input = await withBusiness(db, context, async (scope) => {
    await claim.assertCurrent(scope);
    if (await decidedOnce(scope, keys.asked)) return null;
    const [source] = await scope.tx
      .select({
        turn: schema.turns,
        partyId: schema.partyIdentifiers.partyId,
        liftedAt: schema.consents.liftedAt,
        stopTurnId: schema.consents.recordedFromTurnId,
      })
      .from(schema.turns)
      .innerJoin(
        schema.partyIdentifiers,
        and(
          eq(schema.partyIdentifiers.businessId, schema.turns.businessId),
          eq(schema.partyIdentifiers.id, schema.turns.partyIdentifierId),
        ),
      )
      .innerJoin(
        schema.consents,
        and(
          eq(schema.consents.businessId, schema.turns.businessId),
          eq(schema.consents.id, consentId),
          eq(schema.consents.kind, 'opt_out'),
          eq(schema.consents.scope, 'all'),
        ),
      )
      .where(and(eq(schema.turns.businessId, scope.businessId), eq(schema.turns.id, turnId)));
    if (!source) throw new Error("the stop's question source is missing");
    return {
      ...source,
      jobId: source.turn.jobId ?? (await conversationOf(scope, source.partyId))?.jobId ?? null,
      prior: await sendResultOf(scope, keys.asked),
      answered: await decidedOnce(scope, keys.answered),
      // A stop said in a message has its one line confirmed by its own job, queued first.
      lineDue: !!source.stopTurnId && !(await decidedOnce(scope, `communication_preference:${consentId}`)),
    };
  });
  if (!input) return;
  const finish = (outcome: string, reason: string, receiptId?: string) =>
    withBusiness(db, context, async (scope) => {
      await claim.assertCurrent(scope);
      if (await decidedOnce(scope, keys.asked)) return;
      await recordAgentDecision(scope, {
        turnId,
        agent: 'router',
        action: 'communication.stop_resume_check',
        arguments: { consentId, outcome, reason, ...(receiptId ? { receiptTurnId: receiptId } : {}) },
        rationale: `Stop question: ${outcome}; ${reason}`,
        autonomy: 'auto',
        idempotencyKey: keys.asked,
        at: now,
      });
    });
  const receipt = (result: SendResult) =>
    finish(
      result.outcome,
      result.outcome === 'refused' ? result.reason : result.outcome,
      'turnId' in result ? result.turnId : undefined,
    );
  if (input.prior) return receipt(input.prior);
  if (input.liftedAt) return finish('blocked', 'stop_lifted');
  if (input.answered) return finish('blocked', 'stopped_again');
  // Retried until the stop's own line has gone: the question never comes before it.
  if (input.lineDue) throw new Error("the stop's own line has not gone yet");
  const channel = input.turn.channel;
  if (channel !== 'whatsapp' && channel !== 'sms' && channel !== 'email')
    return finish('blocked', 'unsupported_source');
  const line: FixedLine = { kind: 'communication_preference', text: STOP_RESUME_QUESTION, kbId: null };
  return receipt(
    await sendMessage(
      db,
      context,
      {
        sender: 'system.opt_out_confirmation',
        preparedThrough: turnId,
        approver: systemActor('opt_out_confirmation'),
        toPartyId: input.partyId,
        channel,
        body: STOP_RESUME_QUESTION,
        lines: [line],
        idempotencyKey: keys.asked,
        runId: keys.asked,
        ...(input.jobId ? { jobId: input.jobId } : {}),
      },
      { ...deps.gate, now: () => now, assertCurrent: (scope: BusinessScope) => claim.assertCurrent(scope) },
    ),
  );
}
