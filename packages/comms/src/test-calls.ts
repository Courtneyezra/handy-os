/**
 * Test support: a call the office made a moment ago, as a fact on record, without playing one. A
 * customer whose job a handyman holds rings that handyman; their call back within
 * `call.ringback_minutes` of the office ringing them rings the office instead. A test that needs the
 * office to take such a customer's call states that it rang them first.
 */
import { randomUUID } from 'node:crypto';
import { refuseProductionHost, systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness, type BusinessContext, type Database } from '@handy-os/db';
import { findPartyByAddress } from '@handy-os/identity';

const TEST = systemActor('test');

/**
 * The office dialled this number by hand from the softphone at `at`, their phone rang, and nobody
 * picked up. Nothing is sent and no card is raised: only the bridge is on record. Returns its id.
 */
export async function officeRangUnanswered(
  db: Database,
  context: BusinessContext,
  phone: string,
  at: Date,
): Promise<string> {
  refuseProductionHost('a test call fixture');
  return withBusiness(db, context, async (scope) => {
    const customer = await findPartyByAddress(scope, { kind: 'phone_e164', value: phone });
    if (!customer) throw new Error(`nobody on record holds ${phone}`);
    const id = randomUUID();
    await scope.tx.insert(schema.bridgeCalls).values({
      id,
      businessId: scope.businessId,
      customerPartyId: customer.partyId,
      direction: 'outbound',
      status: 'customer_missed',
      runId: `ben:dialled:${id}`,
      whisper: '',
      // The office hung up before they answered: the miss that sends no text.
      error: 'assignee_hung_up',
      occurredAt: at,
      updatedAt: at,
      endedAt: at,
    });
    await appendEvent(scope, {
      type: 'bridge.opened',
      actor: TEST,
      subjectId: id,
      payload: { direction: 'outbound', status: 'customer_missed' },
      idempotencyKey: `bridge.opened:${id}`,
      occurredAt: at,
      channel: 'call',
      partyId: customer.partyId,
    });
    return id;
  });
}
