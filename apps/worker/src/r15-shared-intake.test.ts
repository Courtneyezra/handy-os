import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { receiveMessage } from '@handy-os/comms';
import { DESK_INBOUND_TOPIC, partyActor } from '@handy-os/contracts';
import { schema, withBusiness } from '@handy-os/db';
import { createTestDatabase, seedTestBusinesses } from '@handy-os/db/testing';
import { addHome, addLandlord } from '@handy-os/identity';
import { and, eq } from 'drizzle-orm';
import { expect, it } from 'vitest';

// Revision 15 U02 requires one durable intake when the same no-visit report is redelivered.
it.runIf(Boolean(process.env.R15_MANIFEST))(
  'records and deduplicates the frozen no-visit report through the Comms owner',
  async () => {
    const path = process.env.R15_MANIFEST;
    if (!path) throw new Error('R15_MANIFEST is required');
    const bytes = readFileSync(path);
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(
      'a52157a90c0512bfddc0e83c409b784eeca0862f37b4725f7fbe70560c311200',
    );
    const manifest = JSON.parse(bytes.toString()) as {
      cases: {
        id: string;
        starts_at: string;
        steps: { id: string; at_s: number; input: Record<string, unknown> }[];
      }[];
    };
    const fixture = manifest.cases.find((entry) => entry.id === 'U02-no-visit');
    if (!fixture) throw new Error('Frozen U02 case is missing');
    const firstStep = fixture.steps.find((step) => step.id === 's01');
    const duplicateStep = fixture.steps.find((step) => step.id === 's03');
    if (
      !firstStep ||
      !duplicateStep ||
      typeof firstStep.input.event !== 'string' ||
      typeof firstStep.input.body !== 'string'
    )
      throw new Error('Frozen U02 intake is incomplete');
    expect(duplicateStep.input.event).toBe(firstStep.input.event);
    expect(duplicateStep.input.body).toBe(firstStep.input.body);
    const t = await createTestDatabase();
    try {
      const { first } = await seedTestBusinesses(t.db);
      const phone = '+447700900812';
      await withBusiness(t.db, first, async (scope) => {
        const writing = { by: partyActor(first.parties.operator), createdFrom: 'staff' as const };
        const landlord = await addLandlord(scope, {
          ...writing,
          name: 'Owner Fixture',
          phone: '+447700900811',
          kind: 'landlord',
        });
        await addHome(scope, {
          ...writing,
          landlordId: landlord.landlordId,
          address: '812 Fixture Lane, Nottingham, NG1 3DF',
          tenants: [{ name: 'Mira Fixture', phone }],
        });
      });
      const start = Date.parse(fixture.starts_at);
      const input = {
        channel: 'whatsapp' as const,
        from: phone,
        to: first.businessPhone,
        body: firstStep.input.body,
        providerMessageId: firstStep.input.event,
      };
      const report = await receiveMessage(t.db, first, input, {
        now: () => new Date(start + firstStep.at_s * 1000),
      });
      expect(report.outcome).toBe('recorded');
      if (report.outcome !== 'recorded') throw new Error('The owner did not record the report');
      const duplicate = await receiveMessage(t.db, first, input, {
        now: () => new Date(start + duplicateStep.at_s * 1000),
      });
      expect(duplicate.outcome).toBe('duplicate');
      const observed = await withBusiness(t.db, first, async (scope) => {
        const turns = await scope.tx
          .select({ id: schema.turns.id })
          .from(schema.turns)
          .where(
            and(
              eq(schema.turns.businessId, first.businessId),
              eq(schema.turns.deliveryId, input.providerMessageId),
            ),
          );
        const events = await scope.tx
          .select({ id: schema.events.id })
          .from(schema.events)
          .where(
            and(
              eq(schema.events.businessId, first.businessId),
              eq(schema.events.subjectId, report.turnId),
              eq(schema.events.type, 'turn.recorded'),
            ),
          );
        const outbox = await scope.tx
          .select({ status: schema.eventOutbox.status, attempts: schema.eventOutbox.attempts })
          .from(schema.eventOutbox)
          .where(
            and(
              eq(schema.eventOutbox.businessId, first.businessId),
              eq(schema.eventOutbox.eventId, events[0]!.id),
              eq(schema.eventOutbox.topic, DESK_INBOUND_TOPIC),
            ),
          );
        return { turns, events, outbox };
      });
      expect(observed.turns).toHaveLength(1);
      expect(observed.events).toHaveLength(1);
      expect(observed.outbox).toEqual([{ status: 'pending', attempts: 0 }]);
      console.log(
        'U02 shared intake: one recorded turn, one event and one pending outbox; duplicate refused',
      );
    } finally {
      await t.close();
    }
  },
  120_000,
);
