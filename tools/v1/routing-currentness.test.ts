import { approveOrEditQuote, deliverApprovedQuote } from '@handy-os/quoting';
import { eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { createQuotePageRoutes, PAYMENT_SIGNATURE_HEADER } from '@handy-os/api';
import { seedFixtureHandyman, seedQuoteFixture } from '@handy-os/api/testing';
import { workDeskQueue } from '@handy-os/worker';
import { FakeModelClient, routerReading } from '@handy-os/agents/testing';
import { COMMUNICATION_SYSTEM, CASE_ROUTER_SYSTEM } from '@handy-os/agents';
import {
  receiveMessage,
  setConversationControl,
  linkConversationJob,
  routeHeldTurn,
  closeHeldTurn,
  whichJobHolds,
  readHeldTurn,
  holdForWhichJob,
  attributeTurnToJob,
  leadOwnsQuote,
} from '@handy-os/comms';
import { createFakeProviders } from '@handy-os/comms/testing';
import { createFakePaymentProvider, createFakeDocumentStore } from '@handy-os/money';
import { partyActor, systemActor, QUOTE_PAGE_ROUTES, type Actor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import {
  MIGRATIONS_FOLDER,
  snapshotTestDatabase,
  seedTestBusinesses,
  type TestDatabase,
  type SeededBusinesses,
} from '@handy-os/db/testing';
import {
  createCaseFile,
  openCaseFilesOf,
  loadCaseFile,
  hasPendingQuoteInput,
  unresolvedAttributionPreflight,
  listOpenExceptions,
  resolveCommunicationRecovery,
  readCommunicationRecovery,
} from '@handy-os/desk';

// Checkout may append an economics audit, but cannot rewrite the quoted scope, price or pay.
function expectQuoteHistory(actual: Record<string, unknown>[], prior: Record<string, unknown>[]) {
  const immutable = (rows: Record<string, unknown>[]) =>
    [...rows]
      .sort((a, b) => String(a.id).localeCompare(String(b.id)))
      .map((row) => {
        const { checkoutEconomics, economicsRevision, ...pricing } = row.pricing as Record<string, unknown>;
        if (checkoutEconomics !== undefined) {
          expect(checkoutEconomics).toEqual(
            expect.objectContaining({
              passed: true,
              accountingAssumptionVersion: expect.any(String),
              contributionPence: expect.any(Number),
            }),
          );
          expect(economicsRevision).toBeGreaterThan(0);
        } else expect(economicsRevision).toBeUndefined();
        return { ...row, pricing };
      });
  expect(immutable(actual)).toEqual(immutable(prior));
}

// Restore the seeded fixture between cases while keeping production guards active.
let client: PGlite;
let seeded: SeededBusinesses;
let reset: () => Promise<void>;
it('does not load scope evidence for closed holds or other customers', async () => {
  const queries: unknown[][] = [];
  const t = await createTestDatabase((_query, params) => queries.push(params));
  try {
    const business = seeded.first;
    const handyman = await seedFixtureHandyman(t.db, business, 'Sam Sample');
    const A = await seedQuoteFixture(t.db, business, { handyman });
    const check = async () => {
      queries.length = 0;
      const pending = await withBusiness(t.db, business, (scope) =>
        hasPendingQuoteInput(scope, A.jobId, A.versionId),
      );
      return { pending, count: queries.length, params: queries.flat() };
    };
    const before = await check();
    expect(before.pending).toBe(false);
    const foreignIds: string[] = [];
    const closedIds: string[] = [];
    await withBusiness(t.db, business, async (scope) => {
      const by = systemActor('fixture');
      const conversationId = randomUUID();
      await scope.tx.insert(schema.conversations).values({
        id: conversationId,
        businessId: scope.businessId,
        partyId: business.parties.operator,
      });
      await appendEvent(scope, {
        type: 'conversation.opened',
        subjectId: conversationId,
        actor: by,
        payload: { partyId: business.parties.operator },
        idempotencyKey: conversationId,
      });
      for (const closed of [false, true]) {
        for (const ownCustomer of [false, true]) {
          if (ownCustomer && !closed) continue;
          for (let i = 0; i < 8; i++) {
            const id = randomUUID();
            (ownCustomer ? closedIds : foreignIds).push(id);
            const conversation = ownCustomer ? business.conversationId : conversationId;
            await scope.tx.insert(schema.turns).values({
              id,
              businessId: scope.businessId,
              conversationId: conversation,
              direction: 'inbound',
              channel: 'sms',
              status: 'received',
              body: 'Which visit is this?',
              retentionClass: 'conversation',
            });
            await appendEvent(scope, {
              type: 'turn.recorded',
              subjectId: id,
              actor: by,
              payload: {
                conversationId: conversation,
                direction: 'inbound',
                channel: 'sms',
                scopeReadersRequired: true,
              },
              idempotencyKey: id,
            });
            await appendEvent(scope, {
              type: 'turn.held_for_job',
              subjectId: id,
              actor: by,
              payload: { turnIds: [id], jobIds: [A.jobId] },
              idempotencyKey: `hold:${id}`,
            });
            if (closed)
              await appendEvent(scope, {
                type: 'turn.hold_done',
                subjectId: id,
                actor: by,
                payload: {},
                idempotencyKey: `done:${id}`,
              });
          }
        }
      }
    });
    const after = await check();
    expect(after.pending).toBe(false);
    expect(after.count).toBe(before.count);
    expect(after.params.filter((param) => foreignIds.includes(String(param)))).toHaveLength(0);
    expect(after.params.filter((param) => closedIds.includes(String(param)))).toHaveLength(8);
  } finally {
    await t.close();
  }
});
beforeAll(async () => {
  client = new PGlite();
  const db = drizzle(client, { schema });
  await migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });
  seeded = await seedTestBusinesses(db);
  reset = await snapshotTestDatabase({
    db,
    admin: async <T extends Record<string, unknown>>(query: string, params: unknown[] = []) =>
      (await client.query<T>(query, params)).rows,
    migrate: () => migrate(db, { migrationsFolder: MIGRATIONS_FOLDER }),
    close: () => client.close(),
  });
});
afterAll(() => client.close());

async function createTestDatabase(
  logQuery?: (query: string, params: unknown[]) => void,
): Promise<TestDatabase> {
  await reset();
  const db = drizzle(client, { schema, logger: logQuery ? { logQuery } : undefined });
  return {
    db,
    admin: async <T extends Record<string, unknown>>(query: string, params: unknown[] = []) =>
      (await client.query<T>(query, params)).rows,
    migrate: () => migrate(db, { migrationsFolder: MIGRATIONS_FOLDER }),
    close: reset,
  };
}

it.each(['route', 'close'] as const)(
  'bounds arrival and burst holds, then applies explicit %s disposition',
  async (action) => {
    const t = await createTestDatabase();
    try {
      const business = seeded.first;
      const NOW = new Date('2026-10-06T10:00:00Z');
      const now = () => NOW;
      const handyman = await seedFixtureHandyman(t.db, business, 'Sam Sample', NOW);
      const A = await seedQuoteFixture(t.db, business, { handyman });
      const B = await seedQuoteFixture(t.db, business, { handyman });
      const C = await seedQuoteFixture(t.db, business, { handyman });
      const history = await t.admin('select * from quote_versions where quote_id=$1', [B.quoteId]);
      const outboundBefore = await t.admin('select id from turns where direction=$1', ['outbound']);
      const by = partyActor(business.parties.operator);
      await withBusiness(t.db, business, async (scope) => {
        for (const job of [A, B])
          await setConversationControl(scope, {
            conversationId: business.conversationId,
            control: 'handyman',
            jobId: job.jobId,
            by,
            at: new Date(),
          });
        await linkConversationJob(scope, { conversationId: business.conversationId, jobId: A.jobId, by });
      });
      const payments = createFakePaymentProvider({ now });
      const refunds = vi.spyOn(payments, 'refundPayment');
      const routes = createQuotePageRoutes({
        db: t.db,
        payments,
        documents: createFakeDocumentStore(),
        paymentWebhookSecretFor: () => 'synthetic-secret',
        publicBaseUrl: 'https://api.example.invalid',
        webBaseUrl: 'https://web.example.invalid',
        now,
      });
      const checkout = await routes(
        new Request(`https://api.example.invalid${QUOTE_PAGE_ROUTES.checkout.replace(':token', B.token)}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            day: '2026-10-07',
            slot: 'am',
            paymentOption: 'deposit_then_balance',
            startWithinCancellationPeriod: true,
          }),
        }),
      );
      expect(checkout.status).toBe(200);
      const reference = ((await checkout.json()) as { payUrl: string }).payUrl.split('/').at(-1)!;
      let signed: ReturnType<typeof payments.webhookFor> | undefined;
      const pay = () => {
        signed ??= payments.webhookFor(reference, 'synthetic-secret', NOW);
        return routes(
          new Request(`https://api.example.invalid/webhooks/payments/${business.businessId}`, {
            method: 'POST',
            body: signed.rawBody,
            headers: { [PAYMENT_SIGNATURE_HEADER]: signed.signature },
          }),
        );
      };
      const arrivals: string[] = [];
      for (const body of ['Not a problem', 'Cancel both jobs']) {
        const turn = await receiveMessage(
          t.db,
          business,
          {
            channel: 'whatsapp',
            from: business.customerPhone,
            to: business.businessPhone,
            body,
            providerMessageId: randomUUID(),
          },
          { now },
        );
        if (turn.outcome !== 'recorded') throw Error(turn.outcome);
        arrivals.push(turn.turnId);
      }
      const pending = () =>
        withBusiness(t.db, business, async (scope) => ({
          A: await hasPendingQuoteInput(scope, A.jobId, A.versionId),
          B: await hasPendingQuoteInput(scope, B.jobId, B.versionId),
          C: await hasPendingQuoteInput(scope, C.jobId, C.versionId),
        }));
      expect(await pending()).toEqual({ A: true, B: true, C: true });
      const recorded = await t.admin<{ payload: { candidateJobIds: string[] } }>(
        'select payload from events where subject_id=$1 and type=$2',
        [arrivals[0], 'turn.recorded'],
      );
      expect(new Set(recorded[0]!.payload.candidateJobIds)).toEqual(new Set([A.jobId, B.jobId, C.jobId]));
      expect(await t.admin('select job_id from turns where id=any($1)', [arrivals])).toEqual([
        { job_id: null },
        { job_id: null },
      ]);
      if (action === 'route') {
        payments.settlePayment(reference, NOW);
        expect(await (await pay()).json()).toEqual({ ok: true, outcome: 'unallocated' });
        expect(await (await pay()).json()).toEqual({ ok: true, outcome: 'already_settled' });
      }
      const client = new FakeModelClient({
        router: ({ system }) => {
          if (system === COMMUNICATION_SYSTEM)
            return routerReading({ communication: { kind: 'none', confidence: 1 } });
          throw Error('no restricted model');
        },
      });
      await workDeskQueue(t.db, business, {
        providers: createFakeProviders(),
        now,
        quietMs: 0,
        desk: { client },
      });
      const holds = await withBusiness(t.db, business, (scope) => whichJobHolds(scope));
      const first = holds.find((h) => arrivals.includes(h.turnId))!.turnId;
      expect(new Set(holds.filter((h) => h.turnId === first).map((h) => h.jobId))).toEqual(
        new Set([A.jobId, B.jobId, C.jobId]),
      );
      expect(
        (await withBusiness(t.db, business, (scope) => readHeldTurn(scope, first)))!.messages
          .map((m) => m.id)
          .sort(),
      ).toEqual([...arrivals].sort());
      expect(await pending()).toEqual({ A: true, B: true, C: true });
      expect(
        await withBusiness(t.db, business, (scope) =>
          routeHeldTurn(scope, { turnId: first, jobId: business.jobId, by }),
        ),
      ).toBe('not_listed');
      if (action === 'close') {
        expect(
          await withBusiness(t.db, business, (scope) => closeHeldTurn(scope, { turnId: first, by })),
        ).toBe('done');
        expect(
          await withBusiness(t.db, business, (scope) => closeHeldTurn(scope, { turnId: first, by })),
        ).toBe('absent');
        expect(await pending()).toEqual({ A: false, B: false, C: false });
      } else {
        expect(await (await pay()).json()).toEqual({ ok: true, outcome: 'already_settled' });
        expect(
          await withBusiness(t.db, business, (scope) =>
            routeHeldTurn(scope, { turnId: first, jobId: B.jobId, by }),
          ),
        ).toBe('routed');
        expect(await pending()).toEqual({ A: false, B: true, C: false });
        expect(
          await withBusiness(t.db, business, (scope) =>
            routeHeldTurn(scope, { turnId: first, jobId: B.jobId, by }),
          ),
        ).toBe('absent');
        expect(
          await withBusiness(t.db, business, (scope) => closeHeldTurn(scope, { turnId: first, by })),
        ).toBe('absent');
        const rows = await t.admin<{ job_id: string }>('select job_id from turns where id=any($1)', [
          arrivals,
        ]);
        expect(rows.map((r) => r.job_id)).toEqual([B.jobId, B.jobId]);
        const recovery = await withBusiness(t.db, business, async (scope) =>
          (await listOpenExceptions(scope)).find(
            (row) => row.kind === 'held' && row.context.recovery?.sourceId === `which-job:${first}`,
          ),
        );
        if (!recovery || recovery.kind !== 'held') throw Error('missing selected B disposition card');
        expect(recovery.jobId).toBe(B.jobId);
        expect(recovery.context.recovery?.caseFileId).toBeUndefined();
        const view = await withBusiness(t.db, business, (scope) =>
          readCommunicationRecovery(scope, recovery),
        );
        expect(view?.request).toContain('Cancel both jobs');
        expect(view?.request).toContain('Not a problem');
        const resolve = (actor: Actor, note = 'Reviewed unchanged work with customer.') =>
          withBusiness(t.db, business, (scope) =>
            resolveCommunicationRecovery(scope, { row: recovery, by: actor, note, at: NOW }),
          );
        await expect(resolve(by, '')).rejects.toThrow(/disposition/);
        const other = partyActor(business.parties.owner);
        await expect(resolve(other)).rejects.toThrow(/current owner/);
        await withBusiness(t.db, business, (scope) =>
          setConversationControl(scope, {
            conversationId: business.conversationId,
            control: 'human',
            by: other,
            at: new Date(),
          }),
        );
        await expect(resolve(by)).rejects.toThrow(/current owner/);
        expect(await resolve(other)).toBe(true);
        expect(await resolve(other)).toBe(false);
        expect(await pending()).toEqual({ A: false, B: false, C: false });
        expect(await (await pay()).json()).toEqual({ ok: true, outcome: 'already_settled' });
        expectQuoteHistory(
          await t.admin('select * from quote_versions where quote_id=$1', [B.quoteId]),
          history,
        );
      }
      expect(refunds).not.toHaveBeenCalled();
      expect(await t.admin('select id from turns where direction=$1', ['outbound'])).toEqual(outboundBefore);
      console.log(JSON.stringify({ action, arrivals, final: await pending() }));
    } finally {
      vi.restoreAllMocks();
      await t.close();
    }
  },
  30000,
);

it('reports legacy and empty-candidate sources as UNKNOWN without writes or invented attribution', async () => {
  const t = await createTestDatabase();
  try {
    const business = seeded.first;
    const by = partyActor(business.parties.operator);
    const ids: string[] = [randomUUID(), randomUUID()];
    await withBusiness(t.db, business, async (scope) => {
      for (const [index, id] of ids.entries()) {
        await scope.tx.insert(schema.turns).values({
          id,
          businessId: scope.businessId,
          conversationId: business.conversationId,
          direction: 'inbound',
          channel: index ? 'sms' : 'email',
          subject: index ? null : 'Cancel both jobs',
          status: 'received',
          body: 'Not a problem',
          retentionClass: 'conversation',
        });
        await appendEvent(scope, {
          type: 'turn.recorded',
          actor: by,
          subjectId: id,
          payload: {
            conversationId: business.conversationId,
            direction: 'inbound',
            channel: index ? 'sms' : 'email',
            ...(index ? { candidateJobIds: [] } : {}),
          },
          idempotencyKey: `synthetic-legacy:${id}`,
        });
      }
    });
    const before = await t.admin('select count(*) from events');
    const report = await withBusiness(t.db, business, (scope) => unresolvedAttributionPreflight(scope));
    expect(report.filter((row) => ids.includes(row.turnId)).map((row) => row.status)).toEqual([
      'UNKNOWN',
      'UNKNOWN',
    ]);
    expect(await t.admin('select count(*) from events')).toEqual(before);
    await withBusiness(t.db, business, (scope) =>
      holdForWhichJob(scope, { turnIds: ids, jobIds: [business.jobId], by }),
    );
    expect(
      (await withBusiness(t.db, business, (scope) => unresolvedAttributionPreflight(scope))).filter((row) =>
        ids.includes(row.turnId),
      ),
    ).toEqual([]);
    await withBusiness(t.db, business, async (scope) => {
      for (const turnId of ids) await attributeTurnToJob(scope, { turnId, jobId: business.jobId, by });
    });
    expect(
      (await withBusiness(t.db, business, (scope) => whichJobHolds(scope)))
        .filter((row) => ids.includes(row.turnId))
        .map((row) => row.jobId),
    ).toEqual([business.jobId]);
    expect(
      (await withBusiness(t.db, business, (scope) => readHeldTurn(scope, ids[0]!)))?.attributedJobId,
    ).toBe(business.jobId);
    expect(await withBusiness(t.db, business, (scope) => closeHeldTurn(scope, { turnId: ids[0]!, by }))).toBe(
      'absent',
    );
    expect(
      await withBusiness(t.db, business, (scope) =>
        closeHeldTurn(scope, { turnId: ids[0]!, by, note: 'Reviewed historical work with customer.' }),
      ),
    ).toBe('done');
    expect(
      await withBusiness(t.db, business, (scope) =>
        closeHeldTurn(scope, { turnId: ids[0]!, by, note: 'Retry.' }),
      ),
    ).toBe('absent');
    console.log(JSON.stringify({ legacyPreflight: report }));
  } finally {
    await t.close();
  }
}, 30000);

it.each(
  [
    { words: 'Actually, the quote needs no changes.', material: false },
    { words: 'Actually, the measurements are not wrong.', material: false },
    { words: 'Actually, the quote needs changes.', material: true },
  ].flatMap((entry) => [false, true].map((legacy) => ({ ...entry, legacy }))),
)('material hold polarity: legacy=$legacy $words', async ({ words, material, legacy }) => {
  const t = await createTestDatabase();
  try {
    const business = seeded.first;
    const now = () => new Date('2026-10-06T10:00:00Z');
    const handyman = await seedFixtureHandyman(t.db, business, 'Sam Sample', now());
    const A = await seedQuoteFixture(t.db, business, { handyman });
    const B = await seedQuoteFixture(t.db, business, { handyman });
    const by = partyActor(business.parties.operator);
    await withBusiness(t.db, business, async (scope) => {
      for (const job of [A, B])
        await setConversationControl(scope, {
          conversationId: business.conversationId,
          control: 'handyman',
          jobId: job.jobId,
          by,
          at: new Date(),
        });
      await linkConversationJob(scope, { conversationId: business.conversationId, jobId: A.jobId, by });
    });
    const turn = await receiveMessage(
      t.db,
      business,
      {
        channel: 'whatsapp',
        from: business.customerPhone,
        to: business.businessPhone,
        body: words,
        providerMessageId: randomUUID(),
      },
      { now },
    );
    if (turn.outcome !== 'recorded') throw new Error(turn.outcome);
    if (legacy)
      await withBusiness(t.db, business, (scope) =>
        appendEvent(scope, {
          type: 'turn.held_for_job',
          actor: by,
          subjectId: turn.turnId,
          payload: { jobIds: [A.jobId, B.jobId], turnIds: [turn.turnId] },
          idempotencyKey: `turn.held_for_job:${turn.turnId}`,
        }),
      );
    const models = vi.fn(() => {
      throw new Error('routing holds must not call models');
    });
    const providers = createFakeProviders();
    await workDeskQueue(t.db, business, {
      providers,
      now,
      quietMs: 0,
      desk: {
        client: new FakeModelClient({
          router: ({ system }) =>
            system === COMMUNICATION_SYSTEM
              ? routerReading({ communication: { kind: 'none', confidence: 1 } })
              : models(),
        }),
      },
    });
    const held = await withBusiness(t.db, business, (scope) => readHeldTurn(scope, turn.turnId));
    expect(held?.materialReviewRequired).toBe(material);
    expect(held?.messages[0]?.body).toBe(words);
    expect(
      await withBusiness(t.db, business, (scope) =>
        routeHeldTurn(scope, { turnId: turn.turnId, jobId: B.jobId, by }),
      ),
    ).toBe('routed');
    expect(
      await withBusiness(t.db, business, (scope) => hasPendingQuoteInput(scope, A.jobId, A.versionId)),
    ).toBe(false);
    expect(
      await withBusiness(t.db, business, (scope) => hasPendingQuoteInput(scope, B.jobId, B.versionId)),
    ).toBe(true);
    const rows = await withBusiness(t.db, business, (scope) => listOpenExceptions(scope));
    expect(
      rows.filter(
        (row) => row.kind === 'held' && row.context.recovery?.sourceId === `which-job:${turn.turnId}`,
      ),
    ).toHaveLength(material ? 1 : 0);
    expect(models).not.toHaveBeenCalled();
    expect(providers.messaging.sent).toHaveLength(0);
  } finally {
    await t.close();
  }
});

it('keeps a selected quoted quantity correction fenced until owner disposition', async () => {
  const words = 'Actually four shelves, not three.';
  const t = await createTestDatabase();
  try {
    const business = seeded.first;
    const now = () => new Date('2026-10-06T10:00:00Z');
    const handyman = await seedFixtureHandyman(t.db, business, 'Sam Sample', now());
    const A = await seedQuoteFixture(t.db, business, { handyman });
    const B = await seedQuoteFixture(t.db, business, { handyman });
    const history = await t.admin('select * from quote_versions where quote_id=$1', [B.quoteId]);
    const unrelated = await t.admin('select * from jobs where id=$1', [A.jobId]);
    const by = partyActor(business.parties.operator);
    await withBusiness(t.db, business, async (scope) => {
      for (const job of [A, B])
        await setConversationControl(scope, {
          conversationId: business.conversationId,
          control: 'handyman',
          jobId: job.jobId,
          by,
          at: new Date(),
        });
      await linkConversationJob(scope, { conversationId: business.conversationId, jobId: A.jobId, by });
    });
    const turn = await receiveMessage(
      t.db,
      business,
      {
        channel: 'whatsapp',
        from: business.customerPhone,
        to: business.businessPhone,
        body: words,
        providerMessageId: randomUUID(),
      },
      { now },
    );
    if (turn.outcome !== 'recorded') throw new Error(turn.outcome);
    const models = vi.fn(() => {
      throw new Error('routing holds must not call models');
    });
    const providers = createFakeProviders();
    await workDeskQueue(t.db, business, {
      providers,
      now,
      quietMs: 0,
      desk: {
        client: new FakeModelClient({
          router: ({ system }) =>
            system === COMMUNICATION_SYSTEM
              ? routerReading({ communication: { kind: 'none', confidence: 1 } })
              : models(),
        }),
      },
    });
    const held = await withBusiness(t.db, business, (scope) => readHeldTurn(scope, turn.turnId));
    expect(held?.materialReviewRequired).toBe(false);
    expect(held?.messages[0]?.body).toBe(words);
    expect(
      await withBusiness(t.db, business, (scope) =>
        routeHeldTurn(scope, { turnId: turn.turnId, jobId: B.jobId, by }),
      ),
    ).toBe('routed');
    expect(
      await withBusiness(t.db, business, (scope) => hasPendingQuoteInput(scope, A.jobId, A.versionId)),
    ).toBe(false);
    expect(
      await withBusiness(t.db, business, (scope) => hasPendingQuoteInput(scope, B.jobId, B.versionId)),
    ).toBe(true);
    const rows = await withBusiness(t.db, business, (scope) => listOpenExceptions(scope));
    expect(
      rows.filter(
        (row) => row.kind === 'held' && row.context.recovery?.sourceId === `which-job:${turn.turnId}`,
      ),
    ).toHaveLength(1);
    const selected = await withBusiness(t.db, business, (scope) => readHeldTurn(scope, turn.turnId));
    expect(selected?.attributedJobId).toBe(B.jobId);
    expect(selected?.materialReviewRequired).toBe(true);
    expect(selected?.messages.map((message) => ({ id: message.id, body: message.body }))).toEqual([
      { id: turn.turnId, body: words },
    ]);
    const recovery = rows.find(
      (row) => row.kind === 'held' && row.context.recovery?.sourceId === `which-job:${turn.turnId}`,
    );
    if (!recovery || recovery.kind !== 'held') throw new Error('missing quantity review');
    expect(recovery.jobId).toBe(B.jobId);

    expect(
      (await withBusiness(t.db, business, (scope) => readCommunicationRecovery(scope, recovery)))?.request,
    ).toBe(words);
    await expect(
      withBusiness(t.db, business, (scope) =>
        resolveCommunicationRecovery(scope, {
          row: recovery,
          by: partyActor(business.parties.owner),
          note: 'Reviewed unchanged work.',
          at: now(),
        }),
      ),
    ).rejects.toThrow(/current owner/);
    expect(
      await withBusiness(t.db, business, (scope) => hasPendingQuoteInput(scope, B.jobId, B.versionId)),
    ).toBe(true);
    expect(
      await withBusiness(t.db, business, (scope) =>
        resolveCommunicationRecovery(scope, {
          row: recovery,
          by,
          note: 'Reviewed unchanged work with customer.',
          at: now(),
        }),
      ),
    ).toBe(true);
    expect(
      await withBusiness(t.db, business, (scope) => hasPendingQuoteInput(scope, B.jobId, B.versionId)),
    ).toBe(false);
    expectQuoteHistory(await t.admin('select * from quote_versions where quote_id=$1', [B.quoteId]), history);
    expect(await t.admin('select * from jobs where id=$1', [A.jobId])).toEqual(unrelated);
    expect(models).not.toHaveBeenCalled();
    expect(providers.messaging.sent).toHaveLength(0);
  } finally {
    await t.close();
  }
}, 30000);

it.each([
  'assign',
  'dismiss',
  'human',
  'attributed',
  'desk-router',
  'promote',
  'promote-a',
  'photo-dismiss',
  'desk-clear',
  'owner-read',
  'owner-clear',
] as const)('holds model-read multi-job scope until Ben decides: %s', async (action) => {
  const t = await createTestDatabase();
  try {
    const business = seeded.first;
    const NOW = new Date('2026-10-06T10:00:00Z');
    const now = () => NOW;
    const by = partyActor(business.parties.operator);
    const handyman = await seedFixtureHandyman(t.db, business, 'Sam Sample', NOW);
    const A = await seedQuoteFixture(t.db, business, { handyman });
    const B = await seedQuoteFixture(t.db, business, { handyman });
    // A change to Handy's own price is put back to the customer and re-priced. One to a price Ben
    // typed waits for him, which is what this reading of the owner's turn holds.
    if (action === 'owner-read')
      for (const job of [A, B])
        ({ versionId: job.versionId } = await approveOrEditQuote(t.db, business, {
          versionId: job.versionId,
          byPartyId: business.parties.operator,
          edit: { lines: [{ lineKey: 'line_1', minutes: 75 }] },
        }));
    const selected = action === 'promote-a' ? A : B;
    const history = await t.admin('select * from quote_versions where quote_id=any($1)', [
      [A.quoteId, B.quoteId],
    ]);
    await withBusiness(t.db, business, async (scope) => {
      for (const job of [A, B])
        await setConversationControl(scope, {
          conversationId: business.conversationId,
          control: 'handyman',
          jobId: job.jobId,
          by,
          at: new Date(),
        });
      await linkConversationJob(scope, { conversationId: business.conversationId, jobId: A.jobId, by });
      if (action === 'human')
        await setConversationControl(scope, {
          conversationId: business.conversationId,
          control: 'human',
          by,
          at: NOW,
        });
    });
    if (
      action === 'desk-router' ||
      action === 'promote' ||
      action === 'promote-a' ||
      action === 'desk-clear'
    ) {
      await withBusiness(t.db, business, async (scope) => {
        const base = (await loadCaseFile(scope, business.caseFileId))!;
        const file = structuredClone(base.file);
        file.id = randomUUID();
        file.stage = 'quoted';
        file.job.quoteRef = A.quoteId;
        for (const source of file.turns) source.handledBy = 'synthetic-history';
        await createCaseFile(scope, {
          file,
          conversationId: business.conversationId,
          jobId: A.jobId,
          partyId: business.parties.customer,
          by,
        });
      });
      expect(
        await deliverApprovedQuote(t.db, business, {
          jobId: A.jobId,
          quoteId: A.quoteId,
          versionId: A.versionId,
          providers: createFakeProviders(),
          publicSiteOrigin: 'https://quotes.example.invalid',
          now: NOW,
        }),
      ).toBe(true);
      expect(await withBusiness(t.db, business, (scope) => leadOwnsQuote(scope, A.jobId))).toBe(true);
    }
    const paymentsDuringRead = createFakePaymentProvider({ now });
    const paymentRoutes = createQuotePageRoutes({
      db: t.db,
      payments: paymentsDuringRead,
      documents: createFakeDocumentStore(),
      paymentWebhookSecretFor: () => 'synthetic-secret',
      publicBaseUrl: 'https://api.example.invalid',
      webBaseUrl: 'https://web.example.invalid',
      now,
    });
    let settleDuringRead: (() => Promise<Response>) | null = null;
    if (
      action === 'desk-router' ||
      action === 'promote' ||
      action === 'promote-a' ||
      action === 'desk-clear'
    ) {
      const checkout = await paymentRoutes(
        new Request(`https://api.example.invalid${QUOTE_PAGE_ROUTES.checkout.replace(':token', B.token)}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            day: '2026-10-07',
            slot: 'pm',
            paymentOption: 'deposit_then_balance',
            startWithinCancellationPeriod: true,
          }),
        }),
      );
      expect(checkout.status).toBe(200);
      const ref = ((await checkout.json()) as { payUrl: string }).payUrl.split('/').at(-1)!;
      paymentsDuringRead.settlePayment(ref, NOW);
      const signed = paymentsDuringRead.webhookFor(ref, 'synthetic-secret', NOW);
      settleDuringRead = () =>
        paymentRoutes(
          new Request(`https://api.example.invalid/webhooks/payments/${business.businessId}`, {
            method: 'POST',
            body: signed.rawBody,
            headers: { [PAYMENT_SIGNATURE_HEADER]: signed.signature },
          }),
        );
    }
    const turn = await receiveMessage(
      t.db,
      business,
      {
        channel: 'whatsapp',
        from: business.customerPhone,
        to: business.businessPhone,
        body: 'Actually, two blinds. One is into tiles.',
        ...(action === 'owner-read' ||
        action === 'owner-clear' ||
        action === 'photo-dismiss' ||
        action === 'promote' ||
        action === 'promote-a' ||
        action === 'desk-router'
          ? { media: [{ contentType: 'image/jpeg', ref: 'https://images.example.invalid/blind.jpg' }] }
          : {}),
        providerMessageId: randomUUID(),
      },
      { now },
    );
    if (turn.outcome !== 'recorded') throw Error(turn.outcome);
    const sourceDocuments = () =>
      t.admin<{ id: string; job_id: string | null }>(
        'select id, job_id from documents where id in (select jsonb_array_elements_text(media)::uuid from turns where id=$1)',
        [turn.turnId],
      );
    const photoRows = await sourceDocuments();

    if (action === 'attributed')
      await withBusiness(t.db, business, (scope) =>
        attributeTurnToJob(scope, { turnId: turn.turnId, jobId: A.jobId, by, selected: true }),
      );
    if (action === 'promote' || action === 'promote-a') {
      await withBusiness(t.db, business, async (scope) => {
        await holdForWhichJob(scope, {
          turnIds: [turn.turnId],
          jobIds: [A.jobId, B.jobId],
          by: systemActor('desk-intake'),
        });
        await scope.tx.update(schema.turns).set({ jobId: A.jobId }).where(eq(schema.turns.id, turn.turnId));
        await appendEvent(scope, {
          type: 'turn.job_attributed',
          actor: systemActor('desk-intake'),
          subjectId: turn.turnId,
          payload: { jobId: A.jobId },
          idempotencyKey: `legacy-attribution:${turn.turnId}`,
        });
        const docs = photoRows;
        for (const doc of docs) {
          await scope.tx
            .update(schema.documents)
            .set({ jobId: A.jobId })
            .where(eq(schema.documents.id, doc.id));
          await appendEvent(scope, {
            type: 'document.job_attributed',
            actor: systemActor('desk-intake'),
            subjectId: doc.id,
            payload: { jobId: A.jobId },
            idempotencyKey: `legacy-document:${doc.id}`,
          });
        }
      });
    }
    const providers = createFakeProviders();
    if (action === 'owner-read' || action === 'owner-clear') {
      const pending = () =>
        withBusiness(t.db, business, async (scope) => ({
          A: await hasPendingQuoteInput(scope, A.jobId, A.versionId),
          B: await hasPendingQuoteInput(scope, B.jobId, B.versionId),
        }));
      const reading = vi.fn(async () => {
        expect(await pending()).toEqual({ A: false, B: true });
        return routerReading({
          intent: 'after_quote',
          proposedStage: 'quoted',
          scopeAmendment:
            action === 'owner-read' ? { words: 'Actually, two blinds. One is into tiles.' } : null,
        });
      });
      const client = new FakeModelClient({
        router: ({ system }) => {
          if (system === COMMUNICATION_SYSTEM)
            return routerReading({ communication: { kind: 'none', confidence: 1 }, scopeAmendment: false });
          if (system === CASE_ROUTER_SYSTEM)
            return {
              intent: 'quote_followup',
              case_id: null,
              urgency: 'none',
              confidence: 1,
              entities: { job: null, location: null, when: null },
            };
          return reading();
        },
        lead: () => ({ final: { rationale: 'No further reply needed', outcome: 'silent', declined: false } }),
      });
      const deps = { providers, now, quietMs: 0, desk: { client }, caseRouter: true, leadAgent: true };
      await workDeskQueue(t.db, business, deps);
      expect(reading).not.toHaveBeenCalled();
      expect((await sourceDocuments()).map((row) => row.job_id)).toEqual([null]);
      await withBusiness(t.db, business, async (scope) => {
        const base = (await loadCaseFile(scope, business.caseFileId))!;
        const file = structuredClone(base.file);
        file.id = randomUUID();
        file.stage = 'quoted';
        file.job.quoteRef = B.quoteId;
        for (const source of file.turns) source.handledBy = 'synthetic-history';
        await createCaseFile(scope, {
          file,
          conversationId: business.conversationId,
          jobId: B.jobId,
          partyId: business.parties.customer,
          by,
        });
      });
      expect(await pending()).toEqual({ A: true, B: true });
      expect(
        await withBusiness(t.db, business, (scope) =>
          routeHeldTurn(scope, { turnId: turn.turnId, jobId: B.jobId, by }),
        ),
      ).toBe('routed');
      expect(await pending()).toEqual({ A: false, B: true });
      expect((await sourceDocuments()).map((row) => row.job_id)).toEqual([B.jobId]);
      const pass = await workDeskQueue(t.db, business, { ...deps, now: () => new Date() });
      expect(pass.turns.filter((entry) => entry.outcome.outcome === 'failed')).toEqual([]);
      expect(reading).toHaveBeenCalledTimes(1);
      expect(await pending()).toEqual({ A: false, B: action === 'owner-read' });
      if (action === 'owner-read') {
        const files = await withBusiness(t.db, business, (scope) =>
          openCaseFilesOf(scope, business.parties.customer, true),
        );
        expect(
          files
            .find((file) => file.jobId === B.jobId)
            ?.file.held.some((item) => item.reason.startsWith(`scope_changed:${turn.turnId}:`)),
        ).toBe(true);
      }
      return;
    }
    const leadCalls = vi.fn(() => {
      if (action === 'desk-clear')
        return { final: { rationale: 'No further reply needed', outcome: 'silent', declined: false } };
      throw Error('held scope must not run the lead');
    });
    const deskReads = vi.fn(async () => {
      expect(
        await withBusiness(t.db, business, async (scope) => ({
          A: await hasPendingQuoteInput(scope, A.jobId, A.versionId),
          B: await hasPendingQuoteInput(scope, B.jobId, B.versionId),
        })),
      ).toEqual({ A: true, B: true });
      if (settleDuringRead)
        expect(await (await settleDuringRead()).json()).toEqual({ ok: true, outcome: 'unallocated' });
      return routerReading({
        intent: 'after_quote',
        proposedStage: 'quoted',
        scopeAmendment:
          action === 'desk-clear' ? null : { words: 'Actually, two blinds. One is into tiles.' },
      });
    });
    const client = new FakeModelClient({
      router: ({ system }) => {
        if (system === COMMUNICATION_SYSTEM)
          return routerReading({
            communication: { kind: 'none', confidence: 1 },
            scopeAmendment: action !== 'desk-router' && action !== 'promote' && action !== 'desk-clear',
          });
        if (
          (action === 'desk-router' ||
            action === 'promote' ||
            action === 'promote-a' ||
            action === 'desk-clear') &&
          system === CASE_ROUTER_SYSTEM
        )
          return {
            intent: 'quote_followup',
            case_id: `case:${A.jobId}`,
            urgency: 'none',
            confidence: 1,
            entities: { job: null, location: null, when: null },
          };
        if (
          action === 'desk-router' ||
          action === 'promote' ||
          action === 'promote-a' ||
          action === 'desk-clear'
        )
          return deskReads();
        throw Error('scope review must precede routing or reply');
      },
      lead: leadCalls,
    });
    const run = await workDeskQueue(t.db, business, {
      providers,
      now,
      quietMs: 0,
      desk: { client },
      ...(action === 'desk-router' ||
      action === 'promote' ||
      action === 'promote-a' ||
      action === 'desk-clear'
        ? { caseRouter: true, leadAgent: true }
        : {}),
    });
    if (action === 'desk-clear') {
      expect(leadCalls).toHaveBeenCalled();
      expect(
        await withBusiness(t.db, business, async (scope) => ({
          A: await hasPendingQuoteInput(scope, A.jobId, A.versionId),
          B: await hasPendingQuoteInput(scope, B.jobId, B.versionId),
        })),
      ).toEqual({ A: false, B: false });
      expect(await withBusiness(t.db, business, (scope) => readHeldTurn(scope, turn.turnId))).toBeNull();
      return;
    }
    expect(leadCalls).not.toHaveBeenCalled();
    if (action === 'desk-router' || action === 'promote' || action === 'promote-a') {
      expect(deskReads).toHaveBeenCalledTimes(1);
      expect(run.turns.find((entry) => entry.turnId === turn.turnId)?.outcome).toMatchObject({
        outcome: 'held_for_job',
        jobIds: expect.arrayContaining([A.jobId, B.jobId]),
      });
    }
    expect(run.turns.filter((turn) => turn.outcome.outcome === 'failed')).toEqual([]);
    const pending = () =>
      withBusiness(t.db, business, async (scope) => ({
        A: await hasPendingQuoteInput(scope, A.jobId, A.versionId),
        B: await hasPendingQuoteInput(scope, B.jobId, B.versionId),
      }));
    expect(await pending()).toEqual({ A: true, B: true });
    const held = await withBusiness(t.db, business, (scope) => readHeldTurn(scope, turn.turnId));
    expect(held?.materialReviewRequired).toBe(true);
    expect(new Set(held?.jobIds)).toEqual(new Set([A.jobId, B.jobId]));
    expect(held?.messages[0]?.body).toBe('Actually, two blinds. One is into tiles.');
    if (
      action === 'desk-router' ||
      action === 'promote' ||
      action === 'promote-a' ||
      action === 'photo-dismiss'
    )
      expect((await sourceDocuments()).map(({ job_id }) => ({ job_id }))).toEqual([
        expect.objectContaining({ job_id: null }),
      ]);
    const holds = await withBusiness(t.db, business, (scope) => whichJobHolds(scope));
    expect(new Set(holds.filter((hold) => hold.turnId === turn.turnId).map((hold) => hold.jobId))).toEqual(
      new Set([A.jobId, B.jobId]),
    );
    const routes = createQuotePageRoutes({
      db: t.db,
      payments: createFakePaymentProvider({ now }),
      documents: createFakeDocumentStore(),
      paymentWebhookSecretFor: () => 'synthetic-secret',
      publicBaseUrl: 'https://api.example.invalid',
      webBaseUrl: 'https://web.example.invalid',
      now,
    });
    const checkout = (token: string) =>
      routes(
        new Request(`https://api.example.invalid${QUOTE_PAGE_ROUTES.checkout.replace(':token', token)}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            day: '2026-10-07',
            slot: 'am',
            paymentOption: 'deposit_then_balance',
            startWithinCancellationPeriod: true,
          }),
        }),
      );
    expect((await checkout(A.token)).status).toBe(409);
    expect((await checkout(B.token)).status).toBe(409);
    if (action === 'dismiss' || action === 'photo-dismiss') {
      expect(
        await withBusiness(t.db, business, (scope) => closeHeldTurn(scope, { turnId: turn.turnId, by })),
      ).toBe('done');
      expect(await pending()).toEqual({ A: false, B: false });
      expect(await withBusiness(t.db, business, (scope) => readHeldTurn(scope, turn.turnId))).toBeNull();
    } else {
      expect(
        await withBusiness(t.db, business, (scope) =>
          routeHeldTurn(scope, { turnId: turn.turnId, jobId: selected.jobId, by }),
        ),
      ).toBe('routed');
      expect(await pending()).toEqual(action === 'promote-a' ? { A: true, B: false } : { A: false, B: true });
      expect((await checkout(selected.token)).status).toBe(409);
      const rows = await withBusiness(t.db, business, (scope) => listOpenExceptions(scope));
      const recovery = rows.find(
        (row) => row.kind === 'held' && row.context.recovery?.sourceId === `which-job:${turn.turnId}`,
      );
      expect(recovery?.jobId).toBe(selected.jobId);
      expect(
        (await withBusiness(t.db, business, (scope) => readHeldTurn(scope, turn.turnId)))?.attributedJobId,
      ).toBe(selected.jobId);
    }
    if (action === 'photo-dismiss')
      expect((await sourceDocuments()).map(({ job_id }) => ({ job_id }))).toEqual([
        expect.objectContaining({ job_id: null }),
      ]);
    if (action === 'promote' || action === 'promote-a' || action === 'desk-router')
      expect((await sourceDocuments()).map(({ job_id }) => ({ job_id }))).toEqual([
        expect.objectContaining({ job_id: selected.jobId }),
      ]);
    expect((await checkout(action === 'promote-a' ? B.token : A.token)).status).toBe(200);
    expect(providers.messaging.sent).toHaveLength(0);
    expectQuoteHistory(
      await t.admin('select * from quote_versions where quote_id=any($1)', [[A.quoteId, B.quoteId]]),
      history,
    );
  } finally {
    await t.close();
  }
});

it('shows both turns on the recovery card after a hold is expanded and assigned', async () => {
  const t = await createTestDatabase();
  try {
    const business = seeded.first;
    const by = partyActor(business.parties.operator);
    const NOW = new Date('2026-10-06T10:00:00Z');
    const handyman = await seedFixtureHandyman(t.db, business, 'Sam Sample', NOW);
    const A = await seedQuoteFixture(t.db, business, { handyman });
    const B = await seedQuoteFixture(t.db, business, { handyman });
    await withBusiness(t.db, business, async (scope) => {
      for (const job of [A, B])
        await setConversationControl(scope, {
          conversationId: business.conversationId,
          control: 'handyman',
          jobId: job.jobId,
          by,
          at: NOW,
        });
    });
    const arrive = async (body: string, offset: number) => {
      const turn = await receiveMessage(
        t.db,
        business,
        {
          channel: 'whatsapp',
          from: business.customerPhone,
          to: business.businessPhone,
          body,
          providerMessageId: randomUUID(),
        },
        { now: () => new Date(NOW.getTime() + offset) },
      );
      if (turn.outcome !== 'recorded') throw Error(turn.outcome);
      return turn;
    };
    const first = await arrive('Not a problem.', 0);
    await withBusiness(t.db, business, async (scope) => {
      expect(
        await holdForWhichJob(scope, {
          turnIds: [first.turnId],
          jobIds: [A.jobId, B.jobId],
          by,
        }),
      ).toBe(true);
      expect((await readHeldTurn(scope, first.turnId))?.materialReviewRequired).toBe(false);
    });
    const clarification = await arrive('Cancel both jobs.', 1000);
    await withBusiness(t.db, business, async (scope) => {
      expect(
        await holdForWhichJob(scope, {
          turnIds: [first.turnId, clarification.turnId],
          jobIds: [A.jobId, B.jobId],
          by,
        }),
      ).toBe(true);
      const expanded = await readHeldTurn(scope, first.turnId);
      expect(expanded?.materialReviewRequired).toBe(true);
      expect(expanded?.messages.map((message) => message.id)).toEqual([first.turnId, clarification.turnId]);
      expect(await routeHeldTurn(scope, { turnId: first.turnId, jobId: B.jobId, by })).toBe('routed');
      const recovery = (await listOpenExceptions(scope)).find(
        (row) => row.kind === 'held' && row.context.recovery?.sourceId === `which-job:${first.turnId}`,
      );
      if (!recovery || recovery.kind !== 'held') throw Error('Missing assigned recovery card');
      expect(recovery.jobId).toBe(B.jobId);
      const card = await readCommunicationRecovery(scope, recovery);
      expect(card?.request).toBe('Not a problem.\nCancel both jobs.');
    });
  } finally {
    await t.close();
  }
}, 30000);
