/**
 * A call's end reported while the call bridge is still writing its answer to the same call. A caller
 * who hangs up at once ends the call while the bridge's inbound transaction has written the call's
 * row and not committed it; the provider's status report then found no row and inserted its own, and
 * failed on the call's unique key, so the webhook answered 500 and the call's end was never recorded
 * (production error sweep, err-b03e371c and err-c5772d61). Two sessions on a real PostgreSQL;
 * everyone is invented, on Ofcom's drama numbers.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { Database } from '@handy-os/db';
import {
  realPostgres,
  seedTestBusinesses,
  type RealPostgres,
  type SeededBusiness,
} from '@handy-os/db/testing';
import { beginInboundCall } from './call-bridge';
import { recordCallStatus } from './inbound';
import { createFakeProviders } from './providers/fakes';
import { setTestSetting } from './test-settings';

/** Tuesday 13 October 2026, 11:00 UK time: inside call hours, so the bridge rings the office. */
const OPEN = new Date('2026-10-13T10:00:00Z');

let pg: RealPostgres;
let business: SeededBusiness;
beforeAll(async () => {
  pg = await realPostgres('call_status_race');
  business = (await seedTestBusinesses(pg.db)).first;
  await setTestSetting(pg.db, business, 'call.ben_e164', '+441632960811', OPEN);
}, 120_000);
afterAll(async () => {
  if (pg) await pg.close();
});

/** `db`, with every transaction kept open after its work until `release` resolves, then committed. */
function heldBeforeCommit(db: Database, written: () => void, release: Promise<void>): Database {
  return new Proxy(db, {
    get(target, key, receiver) {
      if (key !== 'transaction') return Reflect.get(target, key, receiver);
      const transaction: Database['transaction'] = (work, config) =>
        target.transaction(async (tx) => {
          const result = await work(tx);
          written();
          await release;
          return result;
        }, config);
      return transaction;
    },
  });
}

it('records the end of a call on the bridge’s row when the bridge commits that row while the end is being recorded', async () => {
  const callSid = `CA${randomUUID().replaceAll('-', '')}`;
  let written = () => {};
  let release = () => {};
  const bridgeWritten = new Promise<void>((resolve) => {
    written = resolve;
  });
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  const answering = beginInboundCall(
    heldBeforeCommit(pg.db, written, released),
    business,
    { callSid, from: business.customerPhone, to: business.businessPhone },
    { publicBaseUrl: 'https://api.handy.example.invalid', now: () => OPEN, providers: createFakeProviders() },
  );
  await bridgeWritten;

  const ending = recordCallStatus(
    pg.db,
    business,
    {
      providerCallId: callSid,
      direction: 'inbound',
      from: business.customerPhone,
      to: business.businessPhone,
      status: 'completed',
      durationSeconds: 1,
    },
    { now: () => OPEN },
  );
  // The report reaches a lock the bridge's open transaction holds before the bridge commits.
  try {
    await expect
      .poll(
        async () =>
          (
            await pg.admin<{ n: number }>(
              'select count(*)::int as n from pg_locks where not granted and pid in (select pid from pg_stat_activity where datname = current_database())',
            )
          )[0]!.n,
      )
      .toBeGreaterThan(0);
  } finally {
    release();
  }
  await answering;

  const reported = await ending;
  const rows = await pg.admin<{
    id: string;
    status: string;
    duration_seconds: number | null;
    ended: boolean;
  }>(
    `select id, status, duration_seconds, ended_at is not null as ended
       from calls where business_id = $1 and provider_call_id = $2`,
    [business.businessId, callSid],
  );
  expect(rows).toEqual([{ id: expect.any(String), status: 'completed', duration_seconds: 1, ended: true }]);
  expect(reported).toEqual({ outcome: 'updated', callId: rows[0]!.id, status: 'completed' });
  const [bridge] = await pg.admin<{ call_id: string }>(
    'select call_id from bridge_calls where business_id = $1 and parent_call_sid = $2',
    [business.businessId, callSid],
  );
  expect(bridge?.call_id).toBe(rows[0]!.id);
  // As when the report comes after the bridge has committed: the call is no turn of its own.
  expect(
    await pg.admin('select id from turns where business_id = $1 and delivery_id = $2', [
      business.businessId,
      callSid,
    ]),
  ).toEqual([]);
});
