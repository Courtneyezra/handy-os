/**
 * While the system retries a failed customer turn, the customer is not left with nothing and Ben is
 * not carded (the founder's decision of 18 Nov 2026, revisiting ruling 170's "card on top").
 *
 * `desk.holding_line`: a turn the model failed (run again by itself at 2, 10 and 30 minutes), or one
 * whose handling ran out of attempts, gets the signed holding line once ("Thanks, we've got your
 * message and we're looking at it now."), through the one gate, and the failure is written to the
 * process's failure report. That report is a line on the process's error log (`reportFailure`): it
 * reaches a person only where something watches the log, so a desk that cannot answer at all is told
 * to the business as a card instead (@handy-os/desk `raiseDeskModelUnavailable`). No new words: the
 * line is the desk's signed escalation acknowledgement.
 *
 * `desk.inbound_recovery_due`: two hours after an exhausted turn (ruling 248's two hours), Ben's
 * recovery card is raised only if the customer has still had no reply but the holding line.
 */
import { reportFailure, systemActor, type Channel, type QueueJobPayload } from '@handy-os/contracts';
import { sendMessage, type Providers } from '@handy-os/comms';
import { schema, withBusiness, type BusinessContext, type BusinessScope, type Database } from '@handy-os/db';
import { DEFAULT_FIXED_LINES, raiseInboundRecovery } from '@handy-os/desk';
import { and, eq, gt, inArray } from 'drizzle-orm';

const { partyIdentifiers, turns } = schema;

const HOLDING = systemActor('case_router');
const RECOVERY = systemActor('desk-recovery');
/** The holding line: the desk's signed escalation acknowledgement, said once a failed turn. */
export const HOLDING_LINE = DEFAULT_FIXED_LINES.escalation_ack;

async function inboundTurn(scope: BusinessScope, turnId: string) {
  const [turn] = await scope.tx
    .select({
      id: turns.id,
      conversationId: turns.conversationId,
      channel: turns.channel,
      occurredAt: turns.occurredAt,
      partyId: partyIdentifiers.partyId,
    })
    .from(turns)
    .leftJoin(
      partyIdentifiers,
      and(
        eq(partyIdentifiers.businessId, turns.businessId),
        eq(partyIdentifiers.id, turns.partyIdentifierId),
      ),
    )
    .where(and(eq(turns.businessId, scope.businessId), eq(turns.id, turnId), eq(turns.direction, 'inbound')));
  return turn ?? null;
}

/** Whether the customer has had a reply since the turn, the holding line aside. */
async function answeredSince(
  scope: BusinessScope,
  turn: { conversationId: string; occurredAt: Date },
): Promise<boolean> {
  const later = await scope.tx
    .select({ body: turns.body, approver: turns.approver })
    .from(turns)
    .where(
      and(
        eq(turns.businessId, scope.businessId),
        eq(turns.conversationId, turn.conversationId),
        eq(turns.direction, 'outbound'),
        inArray(turns.status, ['sent', 'delivered']),
        gt(turns.occurredAt, turn.occurredAt),
      ),
    );
  return later.some((row) => !(row.approver === HOLDING && row.body === HOLDING_LINE));
}

/** The channel the holding line goes on: SMS for an SMS, WhatsApp otherwise; the gate does the rest. */
const holdingChannel = (channel: Channel): 'sms' | 'whatsapp' => (channel === 'sms' ? 'sms' : 'whatsapp');

export async function sendHoldingLine(
  db: Database,
  context: BusinessContext,
  payload: QueueJobPayload<'desk.holding_line'>,
  deps: { providers: Providers; now: () => Date },
): Promise<'sent' | 'skipped'> {
  // The failure is reported whether or not the line can go: it is ours to fix.
  reportFailure(
    { about: 'customer turn failed and is being retried', failure: payload.failure, turnId: payload.turnId },
    new Error(payload.failure),
  );
  const turn = await withBusiness(db, context, (scope) => inboundTurn(scope, payload.turnId));
  if (!turn?.partyId) return 'skipped';
  if (await withBusiness(db, context, (scope) => answeredSince(scope, turn))) return 'skipped';
  const result = await sendMessage(
    db,
    context,
    {
      sender: 'system.case_router',
      preparedThrough: turn.id,
      approver: HOLDING,
      toPartyId: turn.partyId,
      channel: holdingChannel(turn.channel),
      body: HOLDING_LINE,
      idempotencyKey: `desk_holding_line:${turn.id}`,
    },
    { providers: deps.providers, now: deps.now },
  );
  return result.outcome === 'sent' ? 'sent' : 'skipped';
}

export async function inboundRecoveryDue(
  db: Database,
  context: BusinessContext,
  payload: QueueJobPayload<'desk.inbound_recovery_due'>,
  now: Date,
): Promise<'raised' | 'skipped'> {
  return withBusiness(db, context, async (scope) => {
    const turn = await inboundTurn(scope, payload.turnId);
    if (!turn || (await answeredSince(scope, turn))) return 'skipped';
    await raiseInboundRecovery(scope, {
      turnId: payload.turnId,
      attempts: payload.attempts,
      failureCode: payload.failureCode,
      by: RECOVERY,
      at: now,
    });
    return 'raised';
  });
}
