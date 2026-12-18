// Intent (the approved perks answer, "reminders ... only to people whose offers consent is recorded,
// STOP honoured", and the review's finding that a change committed while delivery waits could still
// be overtaken by the old decision): a pause, a STOP or leaving Handy Home that is in flight when the
// send reaches delivery is seen by it, or the send finishes first. Real PostgreSQL, because the change
// and the send are two sessions; the single-connection test database cannot overlap them.
import { setApprovedTemplates } from '@handy-os/comms';
import { createFakeProviders, type FakeProviders } from '@handy-os/comms/testing';
import { MAINTENANCE_REMINDER_TEMPLATE, systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness, type BusinessScope, type Database } from '@handy-os/db';
import {
  realPostgres,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import {
  keepJobInPortal,
  leavePortal,
  liftOptOut,
  recordMarketingConsent,
  recordOptOut,
} from '@handy-os/identity';
import { decideReminder } from '@handy-os/quoting';
import { and, eq } from 'drizzle-orm';
import { afterEach, expect, it } from 'vitest';
import { dueReminders, sendDueReminders } from './maintenance-reminders';

const BY = systemActor('reminder-test');
const NOW = new Date('2026-10-06T12:00:00Z');
const SID = 'HX0123456789abcdef0123456789abcdef';

let t: TestDatabase | undefined;
afterEach(async () => t?.close());

async function setup(name: string) {
  t = await realPostgres(name);
  const business = (await seedTestBusinesses(t.db)).first;
  const [phone] = await t.admin<{ id: string }>(
    `select id from party_identifiers where business_id = $1 and party_id = $2 and kind = 'phone_e164'`,
    [business.businessId, business.parties.customer],
  );
  await withBusiness(t.db, business, async (scope) => {
    await scope.tx
      .update(schema.jobs)
      .set({ stage: 'done' })
      .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, business.jobId)));
    await appendEvent(scope, {
      type: 'job.stage_changed',
      actor: BY,
      subjectId: business.jobId,
      payload: { from: 'scoping', to: 'done' },
      idempotencyKey: `test:job.stage_changed:${business.jobId}:done`,
      jobId: business.jobId,
    });
    await keepJobInPortal(scope, { jobId: business.jobId, by: BY, now: NOW, issueLink: false });
    await setApprovedTemplates(scope, { [MAINTENANCE_REMINDER_TEMPLATE]: { id: SID, approved: true } }, BY);
    await decideReminder(scope, { key: 'autumn-draughts', decision: 'approve', by: BY, now: NOW });
    await liftOptOut(scope, { consentId: business.consentId, by: BY });
    await recordMarketingConsent(scope, {
      identifierId: phone!.id,
      partyId: business.parties.customer,
      by: BY,
    });
  });
  return { business, identifierId: phone!.id };
}

function latch() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

/** The database, with the first transaction held open after its work until `release`, uncommitted. */
function holdingFirstCommit(db: Database) {
  const reached = latch();
  const released = latch();
  let held = false;
  const holding = new Proxy(db, {
    get(target, key) {
      if (key === 'transaction')
        return (
          work: Parameters<Database['transaction']>[0],
          config?: Parameters<Database['transaction']>[1],
        ) =>
          target.transaction(async (tx) => {
            const result = await work(tx);
            if (!held) {
              held = true;
              reached.release();
              await released.promise;
            }
            return result;
          }, config);
      const value: unknown = Reflect.get(target, key);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  return { db: holding, reached: reached.promise, release: released.release };
}

const blockedSessions = async (admin: TestDatabase['admin']) =>
  (
    await admin<{ n: number }>(
      'select count(*)::int n from pg_stat_activity where datname=current_database() and cardinality(pg_blocking_pids(pid))>0',
    )
  )[0]!.n;

it.each([
  [
    'the founder pauses the reminder',
    (scope: BusinessScope) =>
      decideReminder(scope, { key: 'autumn-draughts', decision: 'pause', by: BY, now: NOW }),
  ],
  [
    'they say STOP',
    (scope: BusinessScope, ctx: { business: SeededBusiness; identifierId: string }) =>
      recordOptOut(scope, {
        identifierId: ctx.identifierId,
        partyId: ctx.business.parties.customer,
        scope: 'marketing',
        channel: 'whatsapp',
        by: BY,
      }),
  ],
  [
    'they leave Handy Home',
    (scope: BusinessScope, ctx: { business: SeededBusiness }) =>
      leavePortal(scope, { partyId: ctx.business.parties.customer, by: BY }),
  ],
])(
  'sends nothing when %s while the send is being delivered',
  async (name, change) => {
    const ctx = await setup(`reminder_${name.replace(/\W+/g, '_')}`);
    const { business } = ctx;
    const providers: FakeProviders = createFakeProviders();
    const list = await dueReminders(t!.db, business, NOW);
    const holding = holdingFirstCommit(t!.db);
    // The change is under way and not committed when the send is made.
    const changing = withBusiness(
      holding.db,
      business,
      async (scope) => void (await change(scope, ctx as never)),
    );
    await Promise.race([holding.reached, changing]);
    const sending = sendDueReminders(t!.db, business, NOW, list, { gate: { providers, now: () => NOW } });
    try {
      // The send waits for the change rather than reading around it.
      await expect
        .poll(() => blockedSessions(t!.admin), { timeout: 15_000, interval: 25 })
        .toBeGreaterThan(0);
    } finally {
      holding.release();
    }
    await changing;
    expect(await sending).toEqual({ sent: 0 });
    expect(providers.messaging.sent.filter((m) => m.body.includes('draughts'))).toHaveLength(0);
  },
  120_000,
);
