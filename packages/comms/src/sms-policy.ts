import { inboundHoldingBody } from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import { and, desc, eq } from 'drizzle-orm';
import { senderIdentityFor } from './sender-identities';

export const APPROVED_SMS_TEMPLATES = { inbound_holding: inboundHoldingBody } as const;

export async function approvedSms(scope: BusinessScope, body: string): Promise<boolean> {
  const sender = await senderIdentityFor(scope, 'whatsapp');
  return !!sender && Object.values(APPROVED_SMS_TEMPLATES).some((render) => render(sender.address) === body);
}

export async function notOnWhatsApp(
  scope: BusinessScope,
  identifierId: string,
  rejectedTurnId?: string,
): Promise<boolean> {
  const rows = await scope.tx
    .select({
      payload: schema.events.payload,
      type: schema.events.type,
      subjectId: schema.events.subjectId,
      seq: schema.events.seq,
    })
    .from(schema.events)
    .innerJoin(
      schema.turns,
      and(
        eq(schema.turns.businessId, schema.events.businessId),
        eq(schema.turns.id, schema.events.subjectId),
      ),
    )
    .where(
      and(eq(schema.events.businessId, scope.businessId), eq(schema.turns.partyIdentifierId, identifierId)),
    )
    .orderBy(desc(schema.events.seq));
  const positive = rows.find((row) => {
    const payload = row.payload as Record<string, unknown>;
    return (
      (row.type === 'turn.recorded' && payload.direction === 'inbound' && payload.channel === 'whatsapp') ||
      (row.type === 'turn.delivered' && payload.channel === 'whatsapp')
    );
  });
  const rejected = rejectedTurnId
    ? [rejectedTurnId]
    : rows
        .filter(
          (row) =>
            row.type === 'turn.send_failed' &&
            (row.payload as Record<string, unknown>).whatsappFailure === 'not_on_whatsapp',
        )
        .map((row) => row.subjectId);
  return rejected.some((id) => {
    const sent = rows.find((row) => row.subjectId === id && row.type === 'turn.recorded');
    return !!sent && (!positive || sent.seq > positive.seq);
  });
}
