import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { and, eq, sql } from 'drizzle-orm';
import { CASE_ROUTER_SYSTEM } from '@handy-os/agents';
import { FakeModelClient, routerReading, scopingReading, composerWrites } from '@handy-os/agents/testing';
import { seedFixtureHandyman, seedQuoteFixture } from '@handy-os/api/testing';
import {
  receiveMessage,
  setConversationControl,
  closeHeldTurn,
  recordCallStatus,
  attributeTurnToJob,
  routeHeldTurn,
} from '@handy-os/comms';
import { createFakeProviders } from '@handy-os/comms/testing';
import { partyActor } from '@handy-os/contracts';
import { schema, withBusiness } from '@handy-os/db';
import { seedTestBusinesses, type TestDatabase } from '@handy-os/db/testing';
import {
  hasPendingQuoteInput,
  listOpenExceptions,
  resolveCommunicationRecovery,
  loadCaseFile,
} from '@handy-os/desk';
import { assertQuoteScopeCurrent, loadQuoteVersion } from '@handy-os/quoting';
import { deskFor, handleInboundTurn, workDeskQueue } from '@handy-os/worker';
import { realPostgres } from './postgres';

const NOW = new Date('2026-10-09T10:00:00Z');
let t: TestDatabase;
beforeEach(async () => {
  t = await realPostgres();
}, 120000);
afterEach(async () => {
  await t?.close();
});
const latch = () => {
  let release!: () => void;
  const promise = new Promise<void>((done) => {
    release = done;
  });
  return { promise, release };
};

it.each(['desk', 'handyman'] as const)(
  'deferred clarification under %s control remains human-resolvable without lock inversion',
  async (control) => {
    const business = (await seedTestBusinesses(t.db)).first;
    const handyman = await seedFixtureHandyman(t.db, business, 'Sam Sample', NOW);
    const A = await seedQuoteFixture(t.db, business, { handyman });
    const B = await seedQuoteFixture(t.db, business, { handyman });
    const history = await t.admin('select * from quote_versions where quote_id=$1', [B.quoteId]);
    const by = partyActor(business.parties.operator);
    await withBusiness(t.db, business, async (scope) => {
      for (const job of [A, B])
        await setConversationControl(scope, {
          conversationId: business.conversationId,
          control: 'handyman',
          by,
          jobId: job.jobId,
        });
      if (control === 'desk')
        await setConversationControl(scope, {
          conversationId: business.conversationId,
          control: 'desk',
          by,
        });
    });
    const receive = async (body: string) => {
      const result = await receiveMessage(
        t.db,
        business,
        {
          channel: 'whatsapp',
          from: business.customerPhone,
          to: business.businessPhone,
          body,
          providerMessageId: randomUUID(),
        },
        { now: () => NOW },
      );
      if (result.outcome !== 'recorded') throw Error(result.outcome);
      return result;
    };
    let selected: string | null = null;
    const client = new FakeModelClient({
      router: (call) =>
        call.system === CASE_ROUTER_SYSTEM
          ? {
              intent: selected ? 'quote_followup' : 'unclear',
              case_id: selected,
              urgency: 'none',
              confidence: 0.95,
              entities: { job: null, location: null, when: null },
            }
          : routerReading(),
      specialist: () => scopingReading(),
      composer: () => composerWrites('The desk will review this.'),
    });
    const deps = {
      providers: createFakeProviders(),
      now: () => NOW,
      quietMs: 0,
      caseRouter: true,
      desk: { client },
    };
    const original = await receive('Actually, the quote needs changes.');
    await workDeskQueue(t.db, business, deps);
    selected = `case:${B.jobId}`;
    const clarification = await receive('The second quoted job.');
    const version = (await withBusiness(t.db, business, (scope) => loadQuoteVersion(scope, B.versionId)))!;
    const held = latch(),
      resume = latch(),
      start = latch();
    const guard = withBusiness(t.db, business, async (scope) => {
      await start.promise;
      await scope.tx.execute(sql`set local statement_timeout='10s'`);
      await scope.tx
        .select({ id: schema.jobs.id })
        .from(schema.jobs)
        .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, B.jobId)))
        .for('no key update');
      held.release();
      await resume.promise;
      await assertQuoteScopeCurrent(scope, version);
    });
    const guarded = guard.catch((error: unknown) => error);
    let checks = 0;
    const intake = handleInboundTurn(t.db, business, clarification.turnId, {
      now: () => NOW,
      quietMs: 0,
      caseRouter: { client },
      claim: {
        assertCurrent: async () => {
          if (++checks === 4) {
            start.release();
            await held.promise;
          }
        },
      },
      desk: deskFor(t.db, business, deps),
    });
    await held.promise;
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
    expect(await guarded).toMatchObject({ name: 'StaleQuoteScopeError' });
    await intake;
    // Model attribution does not dispose of a potentially material multi-job hold.
    expect(await t.admin('select job_id from turns where id=$1', [original.turnId])).toEqual([
      { job_id: null },
    ]);
    expect(
      await withBusiness(t.db, business, (scope) =>
        routeHeldTurn(scope, { turnId: original.turnId, jobId: B.jobId, by }),
      ),
    ).toBe('routed');
    expect(await t.admin('select job_id from turns where id=$1', [original.turnId])).toEqual([
      { job_id: B.jobId },
    ]);
    expect(
      await t.admin("select actor from events where subject_id=$1 and type='turn.job_attributed'", [
        original.turnId,
      ]),
    ).toEqual([{ actor: by }, { actor: by }]);
    const recovery = await withBusiness(t.db, business, async (scope) =>
      (await listOpenExceptions(scope)).find(
        (row) => row.kind === 'held' && row.context.recovery?.sourceId === `which-job:${original.turnId}`,
      ),
    );
    if (!recovery || recovery.kind !== 'held') throw Error('missing material recovery');
    expect(recovery).toMatchObject({ jobId: B.jobId, assignee: 'desk' });
    expect(
      await withBusiness(t.db, business, (scope) => hasPendingQuoteInput(scope, B.jobId, B.versionId)),
    ).toBe(true);
    await expect(
      withBusiness(t.db, business, (scope) =>
        resolveCommunicationRecovery(scope, {
          row: recovery,
          by: partyActor(business.parties.customer),
          note: 'Reviewed.',
          at: NOW,
        }),
      ),
    ).rejects.toThrow('current owner');
    await withBusiness(t.db, business, (scope) =>
      setConversationControl(scope, {
        conversationId: business.conversationId,
        control: 'human',
        by: partyActor(business.parties.owner),
      }),
    );
    await expect(
      withBusiness(t.db, business, (scope) =>
        resolveCommunicationRecovery(scope, {
          row: recovery,
          by,
          note: 'Reviewed.',
          at: NOW,
        }),
      ),
    ).rejects.toThrow('current owner');
    await withBusiness(t.db, business, (scope) =>
      setConversationControl(scope, {
        conversationId: business.conversationId,
        control,
        by: partyActor(business.parties.owner),
        ...(control === 'handyman' ? { jobId: B.jobId } : {}),
      }),
    );
    expect(
      await withBusiness(t.db, business, (scope) =>
        closeHeldTurn(scope, {
          turnId: original.turnId,
          by,
          note: 'Reviewed unchanged work with customer.',
        }),
      ),
    ).toBe('done');
    expect(
      await withBusiness(t.db, business, (scope) => hasPendingQuoteInput(scope, B.jobId, B.versionId)),
    ).toBe(false);
    expect(
      await withBusiness(t.db, business, async (scope) =>
        (await listOpenExceptions(scope)).some((row) => row.key === recovery.key),
      ),
    ).toBe(false);
    expect(
      await t.admin("select actor from events where subject_id=$1 and type='turn.hold_done'", [
        original.turnId,
      ]),
    ).toEqual([{ actor: by }]);
    const [record] = await t.admin<{ id: string }>('select id from case_files where job_id=$1', [B.jobId]);
    const file = await withBusiness(t.db, business, (scope) => loadCaseFile(scope, record!.id));
    expect(file?.partyId).toBe(business.parties.customer);
    expect(await t.admin('select business_id, scope_version from jobs where id=$1', [B.jobId])).toEqual([
      { business_id: business.businessId, scope_version: version.scopeVersion },
    ]);
    expect(await t.admin('select * from quote_versions where quote_id=$1', [B.quoteId])).toEqual(history);
    expect(A.jobId).not.toBe(B.jobId);
  },
);

it('call handoff waits for the quote guard before taking customer locks', async () => {
  const business = (await seedTestBusinesses(t.db)).first;
  const version = (await withBusiness(t.db, business, (scope) =>
    loadQuoteVersion(scope, business.quoteVersionId),
  ))!;
  const incoming = await recordCallStatus(
    t.db,
    business,
    {
      direction: 'inbound',
      from: business.customerPhone,
      to: business.businessPhone,
      providerCallId: randomUUID(),
      status: 'no_answer',
    },
    { now: () => NOW },
  );
  if (incoming.outcome !== 'recorded' || !incoming.turnId) throw Error(incoming.outcome);
  const turnId = incoming.turnId;
  await withBusiness(t.db, business, (scope) =>
    attributeTurnToJob(scope, { turnId, jobId: business.jobId, by: partyActor(business.parties.operator) }),
  );
  const held = latch(),
    resume = latch(),
    start = latch();
  const guard = withBusiness(t.db, business, async (scope) => {
    await start.promise;
    await scope.tx.execute(sql`set local statement_timeout='10s'`);
    await scope.tx
      .select({ id: schema.jobs.id })
      .from(schema.jobs)
      .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, business.jobId)))
      .for('no key update');
    held.release();
    await resume.promise;
    await assertQuoteScopeCurrent(scope, version);
  });
  const guarded = guard.catch((error: unknown) => error);
  let checks = 0;
  const intake = handleInboundTurn(t.db, business, turnId, {
    claim: {
      assertCurrent: async () => {
        if (++checks === 4) {
          start.release();
          await held.promise;
        }
      },
    },
    now: () => NOW,
    quietMs: 0,
    desk: {
      handleTurn: async () => {
        throw Error('call must not invoke desk');
      },
      clockPass: async () => {
        throw Error('no clock');
      },
    },
  });
  await held.promise;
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
  expect(await guarded).toMatchObject({ name: 'StaleQuoteScopeError' });
  expect(await intake).toMatchObject({ outcome: 'skipped', reason: 'call' });
});
