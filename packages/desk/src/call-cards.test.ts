/**
 * Ben's call cards close themselves once the call has happened: a connected call closes the cards
 * that asked for it, and a missed booked callback leaves one card. Two businesses, so a missing
 * filter would close the other's cards.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { systemActor, type CallStatus } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness, type BusinessContext, type BusinessScope } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { eq } from 'drizzle-orm';
import {
  callbackOfRun,
  clearCallCardsOnConnect,
  clearCallCardsOnPersonReply,
  closeMissedCallbackBooking,
} from './call-cards';
import { listOpenExceptions, raiseCallToReconcile, raiseException, resolveException } from './exceptions';

const BY = systemActor('test');
const BRIDGE = systemActor('call_bridge');
const at = new Date('2026-11-23T10:00:00Z');
let t: TestDatabase;
let seeded: SeededBusinesses;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
});
afterAll(() => t.close());

const within = <T>(business: BusinessContext, work: (scope: BusinessScope) => Promise<T>) =>
  withBusiness(t.db, business, work);

/** A call on the business's record, as the bridge leaves it. */
async function call(scope: BusinessScope, conversationId: string, status: CallStatus, recorded = false) {
  const id = randomUUID();
  let recordingDocumentId: string | null = null;
  if (recorded) {
    const [document] = await scope.tx
      .select({ id: schema.documents.id })
      .from(schema.documents)
      .where(eq(schema.documents.businessId, scope.businessId))
      .limit(1);
    recordingDocumentId = document!.id;
  }
  await scope.tx.insert(schema.calls).values({
    id,
    businessId: scope.businessId,
    providerCallId: `CA${id.replaceAll('-', '')}`,
    direction: 'outbound',
    status,
    conversationId,
    recordingDocumentId,
    occurredAt: at,
  });
  await appendEvent(scope, {
    type: 'call.recorded',
    actor: BY,
    subjectId: id,
    payload: { direction: 'outbound', status },
    idempotencyKey: `call.recorded:${id}`,
    occurredAt: at,
    channel: 'call',
  });
  return id;
}

/** One of every call card on the business's seeded conversation, and a complaint that is not one. */
async function cards(business: SeededBusinesses['first']) {
  return within(business, async (scope) => {
    const conversationId = business.conversationId;
    const tag = randomUUID();
    const held = (reason: string, context: Record<string, unknown> = {}) =>
      raiseException(scope, {
        kind: 'held',
        reason,
        key: `${reason}:${tag}`,
        context,
        conversationId,
        jobId: null,
        by: BY,
        at,
      });
    await held('call_back_now');
    await held('callback_booked', {
      callback: { startsAt: '2026-11-24T10:00:00.000Z', endsAt: '2026-11-24T10:30:00.000Z' },
    });
    await held('call_fit_uncertain');
    const failed = await call(scope, conversationId, 'failed');
    const untranscribed = await call(scope, conversationId, 'completed', true);
    await raiseCallToReconcile(scope, { conversationId, jobId: null, callId: failed, by: BY, at });
    await raiseCallToReconcile(scope, { conversationId, jobId: null, callId: untranscribed, by: BY, at });
    return { tag, failed, untranscribed };
  });
}
const openKeys = async (business: SeededBusinesses['first'], made: { tag: string }) =>
  (await within(business, listOpenExceptions))
    .filter((row) => row.key.endsWith(made.tag) || row.kind === 'call_to_reconcile')
    .map((row) => row.key)
    .sort();
const closeAll = (business: SeededBusinesses['first']) =>
  within(business, async (scope) => {
    for (const row of await listOpenExceptions(scope))
      await resolveException(scope, { key: row.key, resolution: 'cleared', by: BY, at });
  });

describe('clearCallCardsOnConnect', () => {
  it('closes the call cards a connected office call answers, and no other card or business', async () => {
    const mine = await cards(seeded.first);
    const theirs = await cards(seeded.second);
    const before = await openKeys(seeded.second, theirs);
    const closed = await within(seeded.first, (scope) =>
      clearCallCardsOnConnect(scope, {
        conversationId: seeded.first.conversationId,
        jobId: null,
        connectedWith: 'office',
        by: BRIDGE,
        at,
      }),
    );
    expect(closed.sort()).toEqual(
      [
        `call_back_now:${mine.tag}`,
        `call_fit_uncertain:${mine.tag}`,
        `callback_booked:${mine.tag}`,
        `call_to_reconcile:${mine.failed}`,
      ].sort(),
    );
    // The recording nobody could transcribe is not this call's to close.
    expect(await openKeys(seeded.first, mine)).toEqual([`call_to_reconcile:${mine.untranscribed}`]);
    expect(await openKeys(seeded.second, theirs)).toEqual(before);
    const rows = await t.admin<{ resolution: string; resolved_by: string; events: number }>(
      `select e.resolution, e.resolved_by,
              (select count(*)::int from events v
                where v.business_id = e.business_id and v.subject_id = e.id and v.type = 'exception.resolved') as events
         from exceptions e where e.business_id = $1 and e.public_key = any($2::text[])`,
      [seeded.first.businessId, closed],
    );
    expect(rows).toHaveLength(4);
    for (const row of rows)
      expect(row).toEqual({ resolution: 'cleared', resolved_by: 'system:call_bridge', events: 1 });
    // A second connect finds nothing left to close.
    expect(
      await within(seeded.first, (scope) =>
        clearCallCardsOnConnect(scope, {
          conversationId: seeded.first.conversationId,
          jobId: null,
          connectedWith: 'office',
          by: BRIDGE,
          at,
        }),
      ),
    ).toEqual([]);
    await closeAll(seeded.first);
    await closeAll(seeded.second);
  });

  it('leaves a callback booked with Ben when the customer spoke to their handyman', async () => {
    const mine = await cards(seeded.first);
    const closed = await within(seeded.first, (scope) =>
      clearCallCardsOnConnect(scope, {
        conversationId: seeded.first.conversationId,
        jobId: null,
        connectedWith: 'handyman',
        by: BRIDGE,
        at,
      }),
    );
    expect(closed.sort()).toEqual([`call_back_now:${mine.tag}`, `call_to_reconcile:${mine.failed}`].sort());
    expect(await openKeys(seeded.first, mine)).toContain(`callback_booked:${mine.tag}`);
    await closeAll(seeded.first);
  });

  it('matches a card with no conversation by its job, and never a card on another conversation', async () => {
    const tag = randomUUID();
    await within(seeded.first, async (scope) => {
      await raiseException(scope, {
        kind: 'held',
        reason: 'call_back_now',
        key: `job_only:${tag}`,
        jobId: seeded.first.jobId,
        context: {},
        by: BY,
        at,
      });
      await raiseException(scope, {
        kind: 'held',
        reason: 'call_back_now',
        key: `elsewhere:${tag}`,
        jobId: seeded.first.jobId,
        conversationId: seeded.first.conversationId,
        context: {},
        by: BY,
        at,
      });
    });
    const closed = await within(seeded.first, (scope) =>
      clearCallCardsOnConnect(scope, {
        conversationId: null,
        jobId: seeded.first.jobId,
        connectedWith: 'office',
        by: BRIDGE,
        at,
      }),
    );
    expect(closed).toEqual([`job_only:${tag}`]);
    expect(
      await within(seeded.first, (scope) =>
        clearCallCardsOnConnect(scope, {
          conversationId: null,
          jobId: null,
          connectedWith: 'office',
          by: BRIDGE,
          at,
        }),
      ),
    ).toEqual([]);
    await closeAll(seeded.first);
  });
});

describe('a missed booked callback', () => {
  it('closes the booking once, and only a booking', async () => {
    const tag = randomUUID();
    const [booked, other] = await within(seeded.first, async (scope) => [
      await raiseException(scope, {
        kind: 'held',
        reason: 'callback_booked',
        key: `callback:${tag}`,
        conversationId: seeded.first.conversationId,
        jobId: null,
        context: { callback: { startsAt: '2026-11-24T11:00:00.000Z', endsAt: '2026-11-24T11:30:00.000Z' } },
        by: BY,
        at,
      }),
      await raiseException(scope, {
        kind: 'held',
        reason: 'call_back_now',
        key: `call_back_now:${tag}`,
        conversationId: seeded.first.conversationId,
        jobId: null,
        context: {},
        by: BY,
        at,
      }),
    ]);
    const close = (exceptionId: string, business = seeded.first) =>
      within(business, (scope) => closeMissedCallbackBooking(scope, { exceptionId, by: BRIDGE, at }));
    expect(await close(other!.id)).toBe(false);
    expect(await close(booked!.id, seeded.second)).toBe(false);
    expect(await close(booked!.id)).toBe(true);
    expect(await close(booked!.id)).toBe(false);
    expect(
      (await within(seeded.first, listOpenExceptions))
        .filter((row) => row.key.endsWith(tag))
        .map((row) => row.reason),
    ).toEqual(['call_back_now']);
    await closeAll(seeded.first);
  });

  it('reads the booking a call-first run rang for', () => {
    const id = randomUUID();
    expect(callbackOfRun(`callback:${id}`)).toBe(id);
    expect(callbackOfRun(`callback:${id}:retry`)).toBe(id);
    expect(callbackOfRun(`ben:callback:${id}:retry`)).toBe(id);
    // The follow-up after the customer did not answer, and Ben's retry of it (rule C17).
    expect(callbackOfRun(`ben:callback:${id}:follow-up`)).toBe(id);
    expect(callbackOfRun(`callback:${id}:follow-up:retry`)).toBe(id);
    expect(callbackOfRun(`callback:${id}:retry:follow-up`)).toBeNull();
    expect(callbackOfRun(`ben:${randomUUID()}`)).toBeNull();
    expect(callbackOfRun(`${randomUUID()}:retry`)).toBeNull();
    expect(callbackOfRun('callback:not-an-id')).toBeNull();
  });
});

describe('a call the router sent to Ben first (the founder, 23 Nov 2026)', () => {
  const PERSON = `party:${randomUUID()}` as const;
  /** The call's card as the worker raises it, a chat's escalation hold, and a complaint. */
  const raised = (business: SeededBusinesses['first']) =>
    within(business, async (scope) => {
      const tag = randomUUID();
      const held = (reason: string) =>
        raiseException(scope, {
          kind: 'held',
          reason,
          key: `held:${reason}:${tag}`,
          context: {},
          conversationId: business.conversationId,
          jobId: null,
          by: BY,
          at,
        });
      await held('router_escalation');
      await held('call_fit_uncertain');
      return { tag };
    });
  const open = async (business: SeededBusinesses['first'], made: { tag: string }) =>
    (await within(business, listOpenExceptions))
      .filter((row) => row.key.endsWith(made.tag))
      .map((row) => row.reason)
      .sort();

  it('closes when the office is next connected with the customer, never on a call with their handyman', async () => {
    await closeAll(seeded.first);
    const mine = await raised(seeded.first);
    const connect = (connectedWith: 'office' | 'handyman') =>
      within(seeded.first, (scope) =>
        clearCallCardsOnConnect(scope, {
          conversationId: seeded.first.conversationId,
          jobId: null,
          connectedWith,
          by: BRIDGE,
          at,
        }),
      );
    expect(await connect('handyman')).toEqual([]);
    expect(await open(seeded.first, mine)).toEqual(['call_fit_uncertain', 'router_escalation']);
    expect((await connect('office')).sort()).toEqual(
      [`held:call_fit_uncertain:${mine.tag}`, `held:router_escalation:${mine.tag}`].sort(),
    );
    expect(await open(seeded.first, mine)).toEqual([]);
  });

  it('closes when someone at the desk writes to the customer, and leaves every other card and business', async () => {
    await closeAll(seeded.first);
    await closeAll(seeded.second);
    const mine = await raised(seeded.first);
    const theirs = await raised(seeded.second);
    const closed = await within(seeded.first, (scope) =>
      clearCallCardsOnPersonReply(scope, { conversationId: seeded.first.conversationId, by: PERSON, at }),
    );
    expect(closed).toEqual([`held:router_escalation:${mine.tag}`]);
    expect(await open(seeded.first, mine)).toEqual(['call_fit_uncertain']);
    expect(await open(seeded.second, theirs)).toEqual(['call_fit_uncertain', 'router_escalation']);
    // Nothing left to close is a no-op.
    expect(
      await within(seeded.first, (scope) =>
        clearCallCardsOnPersonReply(scope, { conversationId: seeded.first.conversationId, by: PERSON, at }),
      ),
    ).toEqual([]);
  });
});
