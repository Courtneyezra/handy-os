/**
 * Who has been heard from since a missed call. The intent is piece 2 of the captain's approved plan
 * for landlords without a login: a join message is caught before the desk, so nothing Ben or the desk
 * does counts it as the caller writing in, and the call is still followed up. A real inbound message
 * over an embedded Postgres; the number is on Ofcom's drama range.
 */
import { schema, withBusiness } from '@handy-os/db';
import { createTestDatabase, seedTestBusinesses } from '@handy-os/db/testing';
import { and, eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { heardFromSince } from './call-bridge';
import { receiveMessage } from './inbound';

let t: Awaited<ReturnType<typeof createTestDatabase>>;
let seeded: Awaited<ReturnType<typeof seedTestBusinesses>>;

beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
});
afterAll(() => t.close());

it('does not count a join message as the caller writing in', async () => {
  const missed = new Date('2026-12-07T10:00:00Z');
  const heardAfter = async (body: string, minutes: number) => {
    const arrived = await receiveMessage(
      t.db,
      seeded.first,
      {
        channel: 'whatsapp',
        from: 'whatsapp:+447700900872',
        to: `whatsapp:${seeded.first.businessPhone}`,
        body,
        providerMessageId: `SM${randomUUID().replaceAll('-', '')}`,
      },
      { now: () => new Date(missed.getTime() + minutes * 60_000) },
    );
    const { turnId } = arrived as { turnId: string };
    return withBusiness(t.db, seeded.first, async (scope) => {
      const [turn] = await scope.tx
        .select({ conversationId: schema.turns.conversationId })
        .from(schema.turns)
        .where(and(eq(schema.turns.businessId, scope.businessId), eq(schema.turns.id, turnId)));
      return heardFromSince(scope, {
        conversationId: turn!.conversationId,
        customerPartyId: null,
        occurredAt: missed,
      });
    });
  };

  expect(await heardAfter('Join Handy 4821', 1)).toBe(false);
  expect(await heardAfter('Sorry, I missed you. Can you ring back?', 2)).toBe(true);
});
