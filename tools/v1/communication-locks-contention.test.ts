import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { and, eq, sql } from 'drizzle-orm';
import { CASE_ROUTER_SYSTEM } from '@handy-os/agents';
import { FakeModelClient, routerReading, composerWrites } from '@handy-os/agents/testing';
import { seedFixtureHandyman, seedQuoteFixture } from '@handy-os/api/testing';
import {
  receiveMessage,
  linkConversationJob,
  recordClassifiedOptOut,
  conversationControl,
  setConversationControl,
  routeHeldTurn,
  closeHeldTurn,
} from '@handy-os/comms';
import { createFakeProviders } from '@handy-os/comms/testing';
import { PREFERENCE_CONFIRMATIONS, partyActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import { seedTestBusinesses, type TestDatabase } from '@handy-os/db/testing';
import {
  createCaseFile,
  listOpenExceptions,
  raiseCommunicationRecovery,
  resolveCommunicationRecovery,
} from '@handy-os/desk';
import { openConversation } from '@handy-os/desk/testing';
import { loadCurrentQuoteVersions } from '@handy-os/quoting';
import { workDeskQueue, queueHandlers, createHandymanNotifier, type QueueWork } from '@handy-os/worker';
import { createFakePaymentProvider } from '@handy-os/money';
import { realPostgres } from './postgres';

let t: TestDatabase;
const NOW = new Date('2026-10-09T10:00:00Z');
beforeEach(async () => {
  t = await realPostgres();
});
afterEach(async () => {
  await t?.close();
});
const latch = () => {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
};
it.each(['classification', 'confirm-unattributed-call'] as const)(
  '%s orders reverse-opened jobs before the customer against a real quote read',
  async (mode) => {
    const seeded = await seedTestBusinesses(t.db);
    const business = seeded.first;
    const by = partyActor(business.parties.operator);
    const handyman = await seedFixtureHandyman(t.db, business, 'Sam Sample', NOW);
    const jobs = [
      await seedQuoteFixture(t.db, business, { handyman }),
      await seedQuoteFixture(t.db, business, { handyman }),
    ].sort((a, b) => a.jobId.localeCompare(b.jobId));
    const otherBefore = await t.admin('select * from quote_versions where business_id=$1', [
      seeded.second.businessId,
    ]);
    const otherConsents = await t.admin('select * from consents where business_id=$1', [
      seeded.second.businessId,
    ]);
    const history = await t.admin('select * from quote_versions where business_id=$1 order by id', [
      business.businessId,
    ]);
    expect(history.some((version) => version.status === 'approved')).toBe(true);
    const source = await receiveMessage(
      t.db,
      business,
      {
        channel: 'whatsapp',
        from: business.customerPhone,
        to: business.businessPhone,
        body: 'Text only please.',
        providerMessageId: randomUUID(),
      },
      { now: () => NOW },
    );
    if (source.outcome !== 'recorded') throw Error(source.outcome);
    expect(await t.admin('select job_id from turns where id=$1', [source.turnId])).toEqual([
      { job_id: null },
    ]);
    await withBusiness(t.db, business, async (scope) => {
      for (const [i, job] of jobs.entries()) {
        const { file } = openConversation(
          {
            personId: source.partyId,
            address: business.customerPhone,
            text: 'Text only please.',
            at: new Date(NOW.getTime() + i * 1000).toISOString(),
          },
          { newId: () => randomUUID(), now: () => new Date(NOW.getTime() + i * 1000) },
        );
        file.turns[0]!.id = source.turnId;
        file.stage = 'quoted';
        file.job.quoteRef = job.quoteId;
        await createCaseFile(scope, {
          file,
          conversationId: source.conversationId,
          partyId: source.partyId,
          jobId: job.jobId,
          by,
        });
      }
    });
    if (mode === 'confirm-unattributed-call')
      await withBusiness(t.db, business, async (scope) => {
        const previous = await conversationControl(scope, source.conversationId);
        await setConversationControl(scope, {
          conversationId: source.conversationId,
          control: 'human',
          by,
          at: NOW,
        });
        const current = await conversationControl(scope, source.conversationId);
        await raiseCommunicationRecovery(scope, {
          jobId: null,
          conversationId: source.conversationId,
          turnId: source.turnId,
          sourceId: `confirm_opt_out:${source.turnId}`,
          failureKind: 'unresolved_hold',
          by,
          at: NOW,
          communicationReview: {
            requiresConfirmation: true,
            proposedKind: 'call_only',
            confidence: 0.4,
            threshold: 0.9,
            sourceTurnIds: [source.turnId],
            previousControl: previous.control,
            previousRevision: previous.revision,
            reviewRevision: current.revision,
          },
        });
      });
    const held = latch(),
      resume = latch();
    const reader = withBusiness(t.db, business, async (scope) => {
      await scope.tx.execute(sql`set local application_name='communication-quote-reader'`);
      await scope.tx
        .select({ id: schema.jobs.id })
        .from(schema.jobs)
        .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobs[0]!.jobId)))
        .for('no key update');
      held.release();
      await resume.promise;
      return loadCurrentQuoteVersions(
        scope,
        jobs.map((job) => job.jobId),
      );
    });
    await held.promise;
    const operation =
      mode === 'classification'
        ? workDeskQueue(t.db, business, {
            providers: createFakeProviders(),
            quietMs: 0,
            now: () => NOW,
            desk: {
              client: new FakeModelClient({
                router: ({ system }) =>
                  system === CASE_ROUTER_SYSTEM
                    ? {
                        intent: 'unclear',
                        case_id: null,
                        urgency: 'none',
                        confidence: 1,
                        entities: { job: null, location: null, when: null },
                      }
                    : routerReading({ communication: { kind: 'call_only', confidence: 1 } }),
              }),
            },
          })
        : withBusiness(t.db, business, async (scope) => {
            const row = (await listOpenExceptions(scope)).find(
              (row) => row.kind === 'held' && row.context.recovery?.turnId === source.turnId,
            );
            if (!row || row.kind !== 'held') throw Error('Missing CALL review');
            expect(row.jobId).toBeNull();
            return resolveCommunicationRecovery(scope, {
              row,
              by,
              note: 'Confirmed source preference.',
              at: NOW,
              decision: 'confirm_opt_out',
            });
          });
    const settledOperation = operation.then(
      (value) => ({ value }),
      (error) => ({ error }),
    );
    try {
      await expect
        .poll(
          async () =>
            (
              await t.admin<{ n: number }>(
                'select count(*)::int n from pg_stat_activity where datname=current_database() and cardinality(pg_blocking_pids(pid))>0',
              )
            )[0]!.n,
          { timeout: 5000, interval: 25 },
        )
        .toBeGreaterThan(0);
    } finally {
      resume.release();
    }
    const results = await Promise.allSettled([reader, settledOperation]);
    expect(results.every((result) => result.status === 'fulfilled')).toBe(true);
    const outcome = await settledOperation;
    expect(outcome).not.toHaveProperty('error');
    if ('value' in outcome && mode === 'classification')
      expect(
        (outcome.value as { turns: Array<{ outcome: { outcome: string } }> }).turns.some(
          (turn) => turn.outcome.outcome === 'failed',
        ),
      ).toBe(false);
    if ('value' in outcome && mode === 'confirm-unattributed-call') expect(outcome.value).toBe(true);
    expect(
      await t.admin('select scope,recorded_from_turn_id from consents where recorded_from_turn_id=$1', [
        source.turnId,
      ]),
    ).toEqual([{ scope: 'call', recorded_from_turn_id: source.turnId }]);
    expect(
      await t.admin('select * from quote_versions where business_id=$1 order by id', [business.businessId]),
    ).toEqual(history);
    expect(
      await t.admin('select * from quote_versions where business_id=$1', [seeded.second.businessId]),
    ).toEqual(otherBefore);
    expect(await t.admin('select * from consents where business_id=$1', [seeded.second.businessId])).toEqual(
      otherConsents,
    );
    if (mode === 'confirm-unattributed-call') {
      const files = await t.admin<{
        record: {
          parties: Array<{ prefersText: boolean }>;
          facts: Array<{ key: string; source: { turnId: string } }>;
        };
      }>('select record from case_files where business_id=$1 and job_id=any($2)', [
        business.businessId,
        jobs.map((job) => job.jobId),
      ]);
      expect(files).toHaveLength(2);
      for (const file of files) {
        expect(file.record.parties[0]!.prefersText).toBe(true);
        expect(file.record.facts.find((fact) => fact.key === 'prefers_text')?.source.turnId).toBe(
          source.turnId,
        );
      }

      expect(
        await t.admin(
          "select count(*)::int n from events where subject_id in (select id from exceptions where conversation_id=$1) and type='exception.resolved'",
          [source.conversationId],
        ),
      ).toEqual([{ n: 1 }]);
      expect(
        await t.admin(
          "select count(*)::int n from queue.jobs where type='communication.confirm_preference' and payload->>'turnId'=$1",
          [source.turnId],
        ),
      ).toEqual([{ n: 1 }]);
    }
  },
);

it('concurrent direct and held-turn dispositions acquire job locks before recovery locks', async () => {
  const { first: business } = await seedTestBusinesses(t.db);
  const by = partyActor(business.parties.operator);
  const handyman = await seedFixtureHandyman(t.db, business, 'Sam Sample', NOW);
  const job = await seedQuoteFixture(t.db, business, { handyman });
  const source = await receiveMessage(
    t.db,
    business,
    {
      channel: 'whatsapp',
      from: business.customerPhone,
      to: business.businessPhone,
      body: 'Actually, two blinds into tiles.',
      providerMessageId: randomUUID(),
    },
    { now: () => NOW },
  );
  if (source.outcome !== 'recorded') throw Error(source.outcome);
  const row = await withBusiness(t.db, business, async (scope) => {
    await appendEvent(scope, {
      type: 'turn.held_for_job',
      actor: by,
      subjectId: source.turnId,
      payload: { jobIds: [job.jobId], turnIds: [source.turnId], materialReviewRequired: true },
      idempotencyKey: `turn.held_for_job:${source.turnId}`,
    });
    expect(await routeHeldTurn(scope, { turnId: source.turnId, jobId: job.jobId, by })).toBe('routed');
    const recovery = (await listOpenExceptions(scope)).find(
      (candidate) => candidate.kind === 'held' && candidate.context.recovery?.turnId === source.turnId,
    );
    if (!recovery || recovery.kind !== 'held') throw Error('Missing attributed recovery');
    return recovery;
  });
  const held = latch(),
    resume = latch();
  const closer = withBusiness(t.db, business, async (scope) => {
    await scope.tx
      .select({ id: schema.jobs.id })
      .from(schema.jobs)
      .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, job.jobId)))
      .for('no key update');
    held.release();
    await resume.promise;
    return closeHeldTurn(scope, { turnId: source.turnId, by, note: 'Reviewed scope.' });
  });
  await held.promise;
  const direct = withBusiness(t.db, business, async (scope) => {
    await scope.tx.execute(sql`set local application_name='direct-hold-disposition'`);
    return resolveCommunicationRecovery(scope, { row, by, note: 'Reviewed scope.', at: NOW });
  });
  const results = Promise.allSettled([closer, direct]);
  try {
    await expect
      .poll(
        async () =>
          (
            await t.admin<{ n: number }>(
              "select count(*)::int n from pg_stat_activity where application_name='direct-hold-disposition' and cardinality(pg_blocking_pids(pid))>0",
            )
          )[0]!.n,
        { timeout: 5000, interval: 25 },
      )
      .toBe(1);
  } finally {
    resume.release();
  }
  expect(await results).toEqual([
    { status: 'fulfilled', value: 'done' },
    { status: 'fulfilled', value: false },
  ]);
  expect(
    await t.admin("select count(*)::int n from events where subject_id=$1 and type='turn.hold_done'", [
      source.turnId,
    ]),
  ).toEqual([{ n: 1 }]);
});

it('unattributed preference confirmation locks the conversation job before its customer', async () => {
  const { first: business } = await seedTestBusinesses(t.db);
  const by = partyActor(business.parties.operator);
  const handyman = await seedFixtureHandyman(t.db, business, 'Sam Sample', NOW);
  const job = await seedQuoteFixture(t.db, business, { handyman });
  const source = await receiveMessage(
    t.db,
    business,
    {
      channel: 'whatsapp',
      from: business.customerPhone,
      to: business.businessPhone,
      body: 'Text only please.',
      providerMessageId: randomUUID(),
    },
    { now: () => NOW },
  );
  if (source.outcome !== 'recorded') throw Error(source.outcome);
  await withBusiness(t.db, business, async (scope) => {
    await linkConversationJob(scope, { conversationId: source.conversationId, jobId: job.jobId, by });
    await recordClassifiedOptOut(scope, {
      partyId: source.partyId,
      turnIds: [source.turnId],
      kind: 'call_only',
      at: NOW,
    });
  });
  expect(await t.admin('select job_id from turns where id=$1', [source.turnId])).toEqual([{ job_id: null }]);
  const [queued] = await t.admin<{
    id: string;
    payload: QueueWork<'communication.confirm_preference'>['payload'];
  }>(
    "select id,payload from queue.jobs where type='communication.confirm_preference' and payload->>'turnId'=$1",
    [source.turnId],
  );
  if (!queued) throw Error('Missing confirmation');
  expect(queued.payload.jobId).toBeNull();
  const providers = createFakeProviders();
  const handler = queueHandlers({
    db: t.db,
    providers,
    comms: { providers, now: () => NOW },
    payments: createFakePaymentProvider(),
    notifier: createHandymanNotifier(t.db, providers),
    communicationClient: new FakeModelClient({
      composer: () => composerWrites(PREFERENCE_CONFIRMATIONS.call_only),
    }),
  })['communication.confirm_preference'];
  const held = latch(),
    resume = latch();
  const reader = withBusiness(t.db, business, async (scope) => {
    await scope.tx
      .select({ id: schema.jobs.id })
      .from(schema.jobs)
      .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, job.jobId)))
      .for('no key update');
    held.release();
    await resume.promise;
    return loadCurrentQuoteVersions(scope, [job.jobId]);
  });
  await held.promise;
  const confirmation = handler(
    {
      id: queued.id,
      businessId: business.businessId,
      type: 'communication.confirm_preference',
      payload: queued.payload,
      attempt: 1,
      claim: {
        assertCurrent: async (scope) => {
          await scope.tx.execute(sql`set local application_name='preference-confirmation-contention'`);
        },
      },
    },
    NOW,
  );
  const results = Promise.allSettled([reader, confirmation]);
  try {
    await expect
      .poll(
        async () =>
          (
            await t.admin<{ n: number }>(
              "select count(*)::int n from pg_stat_activity where application_name='preference-confirmation-contention' and cardinality(pg_blocking_pids(pid))>0",
            )
          )[0]!.n,
        { timeout: 5000, interval: 25 },
      )
      .toBe(1);
  } finally {
    resume.release();
  }
  expect((await results).map((result) => result.status)).toEqual(['fulfilled', 'fulfilled']);
  expect(providers.messaging.sent.map((send) => send.body)).toContain(PREFERENCE_CONFIRMATIONS.call_only);
  expect(
    await t.admin("select job_id from turns where conversation_id=$1 and direction='outbound' and body=$2", [
      source.conversationId,
      PREFERENCE_CONFIRMATIONS.call_only,
    ]),
  ).toEqual([{ job_id: job.jobId }]);
});
