/**
 * The seasonal maintenance reminder clock. Intent: the approved perks answer, "seasonal maintenance
 * reminders through the one gate, only to people whose offers consent is recorded, STOP honoured,
 * drafted for the founder's yes as other offers are". The embedded test Postgres, the real gate and
 * the fake providers: nothing leaves the building.
 */
import { createFakeProviders, type FakeProviders } from '@handy-os/comms/testing';
import { MAINTENANCE_REMINDER_TEMPLATE, systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness, writeSetting, type BusinessScope } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  snapshotTestDatabase,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { setApprovedTemplates } from '@handy-os/comms';
import {
  keepJobInPortal,
  leavePortal,
  liftOptOut,
  recordMarketingConsent,
  recordOptOut,
  withdrawMarketingConsent,
} from '@handy-os/identity';
import { decideReminder, readReminders } from '@handy-os/quoting';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { dueReminders, sendDueReminders, sendMaintenanceReminders } from './maintenance-reminders';

const BY = systemActor('reminder-test');
/** Tuesday 6 October 2026, 13:00 in the UK: October's reminder is due and it is waking hours. */
const NOW = new Date('2026-10-06T12:00:00Z');
const SID = 'HX0123456789abcdef0123456789abcdef';

let t: TestDatabase;
let business: SeededBusiness;
let reset: () => Promise<void>;
let providers: FakeProviders;

beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
  reset = await snapshotTestDatabase(t);
}, 120_000);
afterAll(() => t.close());

/** The account holder, with Handy Home open, consent to offers recorded, the template and the reminder approved. */
beforeEach(async () => {
  await reset();
  providers = createFakeProviders();
  // Read outside the scope: the scope holds the one test connection.
  const identifierId = await customerPhoneIdentifier();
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
      identifierId,
      partyId: business.parties.customer,
      by: BY,
    });
  });
});

const customerPhoneIdentifier = async () =>
  (
    await t.admin<{ id: string }>(
      `select id from party_identifiers where business_id = $1 and party_id = $2 and kind = 'phone_e164'`,
      [business.businessId, business.parties.customer],
    )
  )[0]!.id;
const run = (at = NOW) =>
  sendMaintenanceReminders(t.db, business, at, { gate: { providers, now: () => at } });
const heard = () => providers.messaging.sent.filter((message) => message.body.includes('draughts'));

describe('the seasonal reminder clock', () => {
  it('sends the approved reminder in its approved words to an account holder with consent, once a year', async () => {
    expect(await run()).toEqual({ sent: 1 });
    expect(heard()).toHaveLength(1);
    expect(heard()[0]!.body).toContain('Reply STOP');
    expect(await run(new Date(NOW.getTime() + 3_600_000))).toEqual({ sent: 0 });
    expect(heard()).toHaveLength(1);
  });

  it('sends nothing to a person with no consent recorded, or whose consent was withdrawn', async () => {
    await withBusiness(t.db, business, (scope) =>
      withdrawMarketingConsent(scope, { partyId: business.parties.customer, by: BY }),
    );
    expect(await run()).toEqual({ sent: 0 });
    expect(heard()).toHaveLength(0);
  });

  it('sends nothing to someone who has said STOP, even with consent recorded before it', async () => {
    const identifierId = await customerPhoneIdentifier();
    await withBusiness(t.db, business, (scope) =>
      recordOptOut(scope, {
        identifierId,
        partyId: business.parties.customer,
        scope: 'marketing',
        channel: 'whatsapp',
        by: BY,
      }),
    );
    expect(await run()).toEqual({ sent: 0 });
    expect(heard()).toHaveLength(0);
  });

  it('sends nothing for a reminder that is a draft or paused, or in another month', async () => {
    await withBusiness(t.db, business, (scope) =>
      decideReminder(scope, { key: 'autumn-draughts', decision: 'pause', by: BY, now: NOW }),
    );
    expect(await run()).toEqual({ sent: 0 });
    await withBusiness(t.db, business, async (scope) => {
      await decideReminder(scope, { key: 'autumn-draughts', decision: 'approve', by: BY, now: NOW });
    });
    expect(await run(new Date('2026-11-03T12:00:00Z'))).toEqual({ sent: 0 });
    expect(heard()).toHaveLength(0);
  });

  it('keeps a pause that carries an earlier clock than the approval it stops', async () => {
    // Two staff requests read the clock before taking their turn: the pause is applied last, stamped first.
    await withBusiness(t.db, business, async (scope) => {
      await decideReminder(scope, {
        key: 'autumn-draughts',
        decision: 'pause',
        by: BY,
        now: new Date(NOW.getTime() - 5_000),
      });
    });
    expect(await run()).toEqual({ sent: 0 });
    expect(heard()).toHaveLength(0);
  });

  it('sends nothing at night, after the account is closed, or while the template is not configured', async () => {
    expect(await run(new Date('2026-10-06T02:00:00Z'))).toEqual({ sent: 0 });
    await withBusiness(t.db, business, async (scope) => {
      await setApprovedTemplates(scope, {}, BY);
    });
    expect(await run()).toEqual({ sent: 0 });
    await withBusiness(t.db, business, async (scope) => {
      await setApprovedTemplates(scope, { [MAINTENANCE_REMINDER_TEMPLATE]: { id: SID, approved: true } }, BY);
      await leavePortal(scope, { partyId: business.parties.customer, by: BY });
    });
    expect(await run()).toEqual({ sent: 0 });
    expect(heard()).toHaveLength(0);
  });

  // Intent: the review's finding that a reminder is rechecked per person at send time, not read from a
  // list made earlier: a pause, a STOP or a closed account after the list stands before the send.
  describe('a list made before the send', () => {
    const listed = () => dueReminders(t.db, business, NOW);
    const send = (list: Awaited<ReturnType<typeof listed>>) =>
      sendDueReminders(t.db, business, NOW, list, { gate: { providers, now: () => NOW } });

    it('lists the one holder, and sends to them while nothing has changed', async () => {
      const list = await listed();
      expect(list).toEqual([{ reminderKey: 'autumn-draughts', partyId: business.parties.customer }]);
      expect(await send(list)).toEqual({ sent: 1 });
    });

    it('sends nothing once the reminder is paused after the list was made', async () => {
      const list = await listed();
      await withBusiness(t.db, business, (scope) =>
        decideReminder(scope, { key: 'autumn-draughts', decision: 'pause', by: BY, now: NOW }),
      );
      expect(await send(list)).toEqual({ sent: 0 });
      expect(heard()).toHaveLength(0);
    });

    it('sends nothing once their consent is withdrawn after the list was made', async () => {
      const list = await listed();
      await withBusiness(t.db, business, (scope) =>
        withdrawMarketingConsent(scope, { partyId: business.parties.customer, by: BY }),
      );
      expect(await send(list)).toEqual({ sent: 0 });
      expect(heard()).toHaveLength(0);
    });

    it('sends nothing once they have left Handy Home after the list was made', async () => {
      const list = await listed();
      await withBusiness(t.db, business, (scope) =>
        leavePortal(scope, { partyId: business.parties.customer, by: BY }),
      );
      expect(await send(list)).toEqual({ sent: 0 });
      expect(heard()).toHaveLength(0);
    });
  });

  // Intent: the same findings, one step later: the change lands after the send is prepared, so only the
  // gate's own last check before delivery can stop it. `assertCurrent` runs in that check's transaction.
  describe.each([
    [
      'the reminder is paused',
      (scope: BusinessScope) =>
        decideReminder(scope, { key: 'autumn-draughts', decision: 'pause', by: BY, now: NOW }),
    ],
    [
      'they say STOP',
      async (scope: BusinessScope) =>
        recordOptOut(scope, {
          identifierId: (
            await scope.tx
              .select({ id: schema.partyIdentifiers.id })
              .from(schema.partyIdentifiers)
              .where(
                and(
                  eq(schema.partyIdentifiers.businessId, scope.businessId),
                  eq(schema.partyIdentifiers.partyId, business.parties.customer),
                  eq(schema.partyIdentifiers.kind, 'phone_e164'),
                ),
              )
          )[0]!.id,
          partyId: business.parties.customer,
          scope: 'marketing',
          channel: 'whatsapp',
          by: BY,
        }),
    ],
    [
      'they leave Handy Home',
      (scope: BusinessScope) => leavePortal(scope, { partyId: business.parties.customer, by: BY }),
    ],
  ])('when %s after the send was prepared', (_name, change) => {
    it('sends nothing', async () => {
      const list = await dueReminders(t.db, business, NOW);
      const result = await sendDueReminders(t.db, business, NOW, list, {
        gate: { providers, now: () => NOW, assertCurrent: async (scope) => void (await change(scope)) },
      });
      expect(result).toEqual({ sent: 0 });
      expect(heard()).toHaveLength(0);
      // A reminder withdrawn on purpose is a refusal, not an undelivered message for Ben to chase.
      expect(await t.admin("select id from exceptions where public_key like 'message_unsent:%'")).toEqual([]);
    });
  });

  // Intent: the review's finding that only the founder's approved words may go, and that a withdrawn
  // send keeps a later approval eligible without repeating one a provider took.
  describe('words and retries after the send was prepared', () => {
    const change = (scope: BusinessScope, words: string) =>
      readReminders(scope).then(({ reminders }) =>
        writeSetting(scope, {
          key: 'marketing.reminders',
          value: { reminders: reminders.map((r) => ({ ...r, words })) },
          by: BY,
          reason: 'test: the words changed',
        }),
      );

    // The gate asks twice: once as it decides, once inside delivery. The change lands on the second.
    const atDelivery = (change: (scope: BusinessScope) => Promise<unknown>) => {
      let asked = 0;
      return async (scope: BusinessScope) => {
        if ((asked += 1) > 1) await change(scope);
      };
    };

    it('sends nothing when the approved words change after the send was prepared', async () => {
      const list = await dueReminders(t.db, business, NOW);
      const result = await sendDueReminders(t.db, business, NOW, list, {
        gate: {
          providers,
          now: () => NOW,
          assertCurrent: atDelivery((scope) => change(scope, 'Some other words entirely.')),
        },
      });
      expect(result).toEqual({ sent: 0 });
      expect(heard()).toHaveLength(0);
    });

    it('sends the reminder once it is approved again after a pause withdrew it, and never twice', async () => {
      const list = await dueReminders(t.db, business, NOW);
      const withdrawn = await sendDueReminders(t.db, business, NOW, list, {
        gate: {
          providers,
          now: () => NOW,
          assertCurrent: atDelivery((scope) =>
            decideReminder(scope, { key: 'autumn-draughts', decision: 'pause', by: BY, now: NOW }),
          ),
        },
      });
      expect(withdrawn).toEqual({ sent: 0 });
      // Withdrawn on purpose: a refusal, not an undelivered message for Ben to chase.
      expect(await t.admin("select id from exceptions where public_key like 'message_unsent:%'")).toEqual([]);
      // Withdrawn on purpose: a refusal, not an undelivered message for Ben to chase.
      expect(await t.admin("select id from exceptions where public_key like 'message_unsent:%'")).toEqual([]);
      await withBusiness(t.db, business, (scope) =>
        decideReminder(scope, { key: 'autumn-draughts', decision: 'approve', by: BY, now: NOW }),
      );
      expect(await run()).toEqual({ sent: 1 });
      expect(await run()).toEqual({ sent: 0 });
      expect(heard()).toHaveLength(1);
    });
  });

  it('keeps the four drafts unapproved until the founder says yes', async () => {
    await reset();
    const held = await withBusiness(t.db, business, (scope) => readReminders(scope));
    expect(held.reminders.map((reminder) => reminder.approvedBy ?? null)).toEqual([null, null, null, null]);
    expect(await run()).toEqual({ sent: 0 });
    expect(providers.messaging.sent).toHaveLength(0);
  });
});
