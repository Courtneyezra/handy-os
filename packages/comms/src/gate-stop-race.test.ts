/**
 * A STOP committing while a broadcast waits to be delivered (review of the consent capture, rule O7:
 * consent is read again just before delivery). Two sessions on a real PostgreSQL; the STOP takes its
 * lock on the person first, so a delivery that read consent before taking the same lock would send on
 * a consent the STOP is withdrawing. Everyone is invented, on Ofcom's drama numbers.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { partyActor, systemActor } from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import {
  realPostgres,
  seedTestBusinesses,
  type RealPostgres,
  type SeededBusiness,
} from '@handy-os/db/testing';
import { hasMarketingConsent, recordMarketingConsent, recordOptOut } from '@handy-os/identity';
import { sendMessage } from './gate';
import { receiveMessage } from './inbound';
import { customerInputSequence } from './inbound-currentness';
import { createFakeProviders } from './providers/fakes';

const NOW = new Date('2026-10-06T12:00:00Z');

let pg: RealPostgres;
let business: SeededBusiness;
beforeAll(async () => {
  pg = await realPostgres('gate_stop_race');
  business = (await seedTestBusinesses(pg.db)).first;
}, 120_000);
afterAll(async () => {
  if (pg) await pg.close();
});

let people = 0;
/** A person of the business who has opted in to marketing, on a phone of their own. */
async function consenting() {
  const phone = `+4477009008${String(11 + people++).padStart(2, '0')}`;
  const arrived = await receiveMessage(
    pg.db,
    business,
    {
      channel: 'whatsapp',
      from: `whatsapp:${phone}`,
      to: `whatsapp:${business.businessPhone}`,
      body: 'Hi, can you fix my tap?',
      providerMessageId: `SM${randomUUID().replaceAll('-', '')}`,
    },
    { now: () => NOW },
  );
  if (arrived.outcome !== 'recorded') throw new Error(arrived.outcome);
  const [identifier] = await pg.admin<{ id: string }>(
    `select id from party_identifiers where business_id = $1 and value = $2`,
    [business.businessId, phone],
  );
  const who = { phone, partyId: arrived.partyId, identifierId: identifier!.id };
  await withBusiness(pg.db, business, (scope) =>
    recordMarketingConsent(scope, { ...who, channel: 'form', by: partyActor(who.partyId) }),
  );
  return who;
}

/**
 * A broadcast to `target` whose delivery guard opens while `stopper` has a STOP written and not yet
 * committed. The STOP is committed once the delivery is seen waiting on a lock, or after `lockWaitMs`;
 * both sessions are over when this returns, whatever happened to either.
 */
async function broadcastDuringStop(
  target: Awaited<ReturnType<typeof consenting>>,
  stopper: Awaited<ReturnType<typeof consenting>>,
  lockWaitMs: number,
) {
  const providers = createFakeProviders();
  let stopWritten = () => {};
  let stopCommit = () => {};
  const written = new Promise<void>((resolve) => (stopWritten = resolve));
  const commit = new Promise<void>((resolve) => (stopCommit = resolve));
  let stopping: Promise<void> = Promise.resolve();
  let poll: Promise<boolean> = Promise.resolve(false);
  let guards = 0;
  let cancelled = false;

  // True when the delivery is seen queued on a lock; false when the wait ran out or was cancelled.
  const lockSeen = async (): Promise<boolean> => {
    const deadline = Date.now() + lockWaitMs;
    try {
      while (!cancelled && Date.now() < deadline) {
        const [waiting] = await pg.admin<{ n: number }>(
          `select count(*)::int as n from pg_stat_activity where wait_event_type = 'Lock'`,
        );
        if (waiting!.n > 0) return true;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      return false;
    } finally {
      stopCommit();
    }
  };

  const sending = sendMessage(
    pg.db,
    business,
    {
      sender: 'system.broadcast',
      preparedThrough: await withBusiness(pg.db, business, (scope) =>
        customerInputSequence(scope, target.partyId),
      ),
      approver: systemActor('broadcast'),
      toPartyId: target.partyId,
      body: 'Our spring offers are out.',
      idempotencyKey: `test:${randomUUID()}`,
    },
    {
      providers,
      now: () => NOW,
      // The first call is the plan's; the second opens the delivery guard, before it takes any lock.
      assertCurrent: async () => {
        guards += 1;
        if (guards !== 2) return;
        stopping = withBusiness(pg.db, business, async (scope) => {
          await recordOptOut(scope, {
            identifierId: stopper.identifierId,
            partyId: stopper.partyId,
            scope: 'marketing',
            channel: 'whatsapp',
            by: partyActor(stopper.partyId),
          });
          stopWritten();
          await commit;
        });
        await Promise.race([written, stopping]);
        poll = lockSeen();
      },
    },
  );
  const sent = await Promise.allSettled([sending]);
  // However the delivery ended, the poll stops and its result is read, and the STOP is committed.
  cancelled = true;
  const reachedLock = await poll;
  stopCommit();
  await stopping;
  const [result] = sent;
  if (result!.status === 'rejected') throw result!.reason;
  return { outcome: result!.value.outcome, guards, reachedLock, providers };
}

const idleInTransaction = async () =>
  (
    await pg.admin<{ n: number }>(
      `select count(*)::int as n from pg_stat_activity where datname = current_database() and state like 'idle in transaction%'`,
    )
  )[0]!.n;

it('sends nothing when a STOP commits under the contact lock before the broadcast reads consent', async () => {
  const person = await consenting();
  const run = await broadcastDuringStop(person, person, 10_000);

  expect(run.guards).toBe(2);
  expect(run.reachedLock).toBe(true);
  expect(run.outcome).not.toBe('sent');
  expect(run.providers.messaging.sent.filter((m) => m.to === person.phone)).toEqual([]);
  expect(await withBusiness(pg.db, business, (scope) => hasMarketingConsent(scope, person.partyId))).toBe(
    false,
  );
  expect(await idleInTransaction()).toBe(0);
}, 120_000);

// The observer fails, rather than hangs, where the delivery never waits on the STOP's lock: here the
// STOP is another person's, so nothing queues, and both sessions are still released.
it('reports no lock wait and releases both sessions when the STOP is not the recipient’s', async () => {
  const recipient = await consenting();
  const other = await consenting();
  const run = await broadcastDuringStop(recipient, other, 300);

  expect(run.reachedLock).toBe(false);
  expect(run.outcome).toBe('sent');
  expect(await idleInTransaction()).toBe(0);
}, 120_000);
