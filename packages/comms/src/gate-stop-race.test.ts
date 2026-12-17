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
/** Longest the test waits for the delivery to queue on the lock the STOP holds. */
const LOCK_WAIT_MS = 10_000;

let pg: RealPostgres;
let business: SeededBusiness;
beforeAll(async () => {
  pg = await realPostgres('gate_stop_race');
  business = (await seedTestBusinesses(pg.db)).first;
}, 120_000);
afterAll(async () => {
  if (pg) await pg.close();
});

it('sends nothing when a STOP commits under the contact lock before the broadcast reads consent', async () => {
  const phone = '+447700900811';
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
  const who = { partyId: arrived.partyId, identifierId: identifier!.id };
  await withBusiness(pg.db, business, (scope) =>
    recordMarketingConsent(scope, { ...who, channel: 'form', by: partyActor(who.partyId) }),
  );

  const providers = createFakeProviders();
  let stopWritten = () => {};
  let stopCommit = () => {};
  const written = new Promise<void>((resolve) => (stopWritten = resolve));
  const commit = new Promise<void>((resolve) => (stopCommit = resolve));
  let stopping: Promise<unknown> = Promise.resolve();
  let guards = 0;
  let reachedLock = false;

  const sending = sendMessage(
    pg.db,
    business,
    {
      sender: 'system.broadcast',
      preparedThrough: await withBusiness(pg.db, business, (scope) =>
        customerInputSequence(scope, who.partyId),
      ),
      approver: systemActor('broadcast'),
      toPartyId: who.partyId,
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
            ...who,
            scope: 'marketing',
            channel: 'whatsapp',
            by: partyActor(who.partyId),
          });
          stopWritten();
          await commit;
        });
        await Promise.race([written, stopping]);
        // Let the delivery reach the person's lock, held by the STOP, then commit the STOP. Bounded, so
        // a delivery that never waits fails the test and still releases the STOP's session.
        void (async () => {
          try {
            const deadline = Date.now() + LOCK_WAIT_MS;
            for (;;) {
              const [waiting] = await pg.admin<{ n: number }>(
                `select count(*)::int as n from pg_stat_activity where wait_event_type = 'Lock'`,
              );
              if (waiting!.n > 0) {
                reachedLock = true;
                break;
              }
              if (Date.now() > deadline) break;
              await new Promise((resolve) => setTimeout(resolve, 20));
            }
          } finally {
            stopCommit();
          }
        })().catch(() => {});
      },
    },
  );
  // Both sessions end however the delivery goes: the STOP's is committed even if the delivery threw.
  const settled = await Promise.allSettled([sending]);
  stopCommit();
  await Promise.allSettled([stopping]);
  const result = settled[0];
  if (result.status === 'rejected') throw result.reason;

  expect(reachedLock).toBe(true);
  expect(guards).toBe(2);
  expect(result.value.outcome).not.toBe('sent');
  expect(providers.messaging.sent.filter((m) => m.to === phone)).toEqual([]);
  expect(await withBusiness(pg.db, business, (scope) => hasMarketingConsent(scope, who.partyId))).toBe(false);
}, 120_000);
