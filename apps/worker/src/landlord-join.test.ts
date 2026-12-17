/**
 * A landlord's join message on the worker's side. The intent is piece 2 of the captain's approved plan
 * for landlords without a login: a matching message is caught before the desk, proves the number and
 * replies with the link. The desk never reads it, so it leaves the sender with nothing waiting on the
 * desk. A real inbound message over an embedded Postgres, run by the worker's own queue handlers, with
 * fake providers; everyone here is invented, on Ofcom's drama numbers.
 */
import { customerInputSequence, hasNewerInbound, receiveMessage } from '@handy-os/comms';
import { createFakeProviders } from '@handy-os/comms/testing';
import { systemActor } from '@handy-os/contracts';
import { schema, withBusiness } from '@handy-os/db';
import { createTestDatabase, seedTestBusinesses } from '@handy-os/db/testing';
import { pendingQuoteInputs, unresolvedAttributionPreflight } from '@handy-os/desk';
import {
  addLandlord,
  landlordConfirmationState,
  landlordOfLink,
  startLandlordConfirmation,
} from '@handy-os/identity';
import { createFakePaymentProvider } from '@handy-os/money';
import { and, eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { queueHandlers } from './handlers';
import { createWorker } from './queue';

const WEB = 'https://app.handy-os.example.invalid';
const now = () => new Date('2026-12-07T10:00:00Z');

let t: Awaited<ReturnType<typeof createTestDatabase>>;
let seeded: Awaited<ReturnType<typeof seedTestBusinesses>>;
const providers = createFakeProviders();

beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
});
afterAll(() => t.close());

const whatsapp = async (from: string, body: string) => {
  const arrived = await receiveMessage(
    t.db,
    seeded.first,
    {
      channel: 'whatsapp',
      from: `whatsapp:${from}`,
      to: `whatsapp:${seeded.first.businessPhone}`,
      body,
      providerMessageId: `SM${randomUUID().replaceAll('-', '')}`,
    },
    { now },
  );
  return (arrived as { turnId: string }).turnId;
};

const work = () =>
  createWorker({
    db: t.db,
    clock: now,
    handlers: queueHandlers({
      db: t.db,
      providers,
      comms: { providers, now },
      payments: createFakePaymentProvider(),
      webBaseUrl: WEB,
    }),
  }).runDue();

const sentTo = (phone: string) =>
  providers.messaging.sent.filter((message) => message.to.endsWith(phone)).map((message) => message.body);

it('queues the join message for the worker, which confirms the number and replies with the link', async () => {
  const phone = '+447700900871';
  const { landlordId, token, code } = await withBusiness(t.db, seeded.first, async (scope) => {
    const by = systemActor('test');
    const landlord = await addLandlord(scope, {
      by,
      createdFrom: 'staff',
      name: 'Jo Example',
      phone,
      kind: 'landlord',
    });
    const started = await startLandlordConfirmation(scope, {
      landlordId: landlord.landlordId,
      by,
      now: now(),
    });
    return { landlordId: landlord.landlordId, ...started };
  });

  await whatsapp(phone, `Join Handy ${code}`);
  await work();

  expect(
    await withBusiness(t.db, seeded.first, (scope) => landlordConfirmationState(scope, token, now())),
  ).toBe('confirmed');
  expect(sentTo(phone)).toHaveLength(1);
  const link = new RegExp(`${WEB}/landlord/([\\w.-]+)`).exec(sentTo(phone)[0]!)![1]!;
  const opened = await withBusiness(t.db, seeded.first, (scope) => landlordOfLink(scope, link, now()));
  expect(opened?.id).toBe(landlordId);
});

it('leaves a customer with a pending quote nothing waiting on the desk', async () => {
  const [quote] = await withBusiness(t.db, seeded.first, (scope) =>
    scope.tx
      .select({
        jobId: schema.quotes.jobId,
        versionId: schema.quoteVersions.id,
        partyId: schema.jobs.customerPartyId,
      })
      .from(schema.quoteVersions)
      .innerJoin(
        schema.quotes,
        and(
          eq(schema.quotes.businessId, schema.quoteVersions.businessId),
          eq(schema.quotes.id, schema.quoteVersions.quoteId),
        ),
      )
      .innerJoin(
        schema.jobs,
        and(eq(schema.jobs.businessId, schema.quotes.businessId), eq(schema.jobs.id, schema.quotes.jobId)),
      )
      .where(eq(schema.quoteVersions.businessId, scope.businessId)),
  );
  const { jobId, versionId, partyId } = quote!;
  const waiting = (since: number, conversationId: string) =>
    withBusiness(t.db, seeded.first, async (scope) => ({
      quoteHidden: (await pendingQuoteInputs(scope, [{ jobId, versionId }])).has(versionId),
      newer: await hasNewerInbound(scope, conversationId, since),
      sequence: await customerInputSequence(scope, partyId!),
      unattributed: (await unresolvedAttributionPreflight(scope)).map((input) => input.turnId),
    }));
  const conversationOf = (turnId: string) =>
    withBusiness(t.db, seeded.first, async (scope) => {
      const [turn] = await scope.tx
        .select({ conversationId: schema.turns.conversationId })
        .from(schema.turns)
        .where(and(eq(schema.turns.businessId, scope.businessId), eq(schema.turns.id, turnId)));
      return turn!.conversationId;
    });
  const sequence = await withBusiness(t.db, seeded.first, (scope) => customerInputSequence(scope, partyId!));
  const unattributed = await withBusiness(t.db, seeded.first, async (scope) =>
    (await unresolvedAttributionPreflight(scope)).map((input) => input.turnId),
  );

  const join = await whatsapp(seeded.first.customerPhone, 'Join Handy 0000');
  await work();
  const conversationId = await conversationOf(join);

  expect(await waiting(sequence, conversationId)).toEqual({
    quoteHidden: false,
    newer: false,
    sequence,
    unattributed,
  });
  // The same readers do see an ordinary message from them.
  const asked = await whatsapp(seeded.first.customerPhone, 'Can you also look at the gutter?');
  const after = await waiting(sequence, conversationId);
  expect(after).toMatchObject({ quoteHidden: true, newer: true });
  expect(after.sequence).toBeGreaterThan(sequence);
  expect(after.unattributed).toContain(asked);
});
