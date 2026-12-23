/**
 * HAO-1260 over a real PostgreSQL with two sessions: a manager's role revoked while the
 * finished-work notice is on its way. The embedded database has one connection, so only this file can
 * show that a revocation committing between the gate's reads is seen, and that one arriving at the
 * last read waits for the send's transaction. Everyone is invented, on Ofcom's drama numbers.
 */
import {
  deliveryReported,
  receiveMessage,
  registerSenderIdentity,
  retireSenderIdentity,
  senderIdentityFor,
} from '@handy-os/comms';
import { createFakeProviders, type FakeProviders } from '@handy-os/comms/testing';
import {
  APPROVED_TEMPLATE_SETTING,
  LANDLORD_FINISHED_TEMPLATE,
  quoteLinkPath,
  systemActor,
} from '@handy-os/contracts';
import { appendEvent, schema, withBusiness, writeSetting, type BusinessScope } from '@handy-os/db';
import {
  realPostgres,
  seedTestBusinesses,
  type RealPostgres,
  type SeededBusiness,
} from '@handy-os/db/testing';
import {
  blockFinishedNotice,
  handOffSignOff,
  openRepair,
  repairRecordOf,
  SignOffHandOffRefusedError,
} from '@handy-os/desk';
import {
  addHome,
  addIdentifier,
  addLandlord,
  addTenant,
  assignRole,
  createParty,
  revokeRole,
} from '@handy-os/identity';
import { createQuoteLink } from '@handy-os/quoting';
import { draftTestQuote } from '@handy-os/quoting/testing';
import { randomUUID } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { memoryObjectStore } from '@handy-os/money';
import { confirmCustomerCompletion } from './customer-completion';
import { sendLandlordFinishedNotice } from './landlord-notice';

const BY = systemActor('repair-revocation-test');
const writing = { by: BY, createdFrom: 'staff' as const };

let pg: RealPostgres;
let a: SeededBusiness;
let providers: FakeProviders;
let serial = 300;
let phoneSerial = 300;
const drama = () => `+447700900${phoneSerial++}`;

beforeAll(async () => {
  pg = await realPostgres('repair_revocation');
  a = (await seedTestBusinesses(pg.db)).first;
  providers = createFakeProviders();
}, 300_000);
afterAll(async () => {
  if (pg) await pg.close();
});

interface Repair {
  jobId: string;
  managerId: string;
  managerPhone: string;
  managerEmail: string;
  tenantId: string;
  propertyId: string;
}

const as = <T>(work: Parameters<typeof withBusiness<T>>[2]) => withBusiness(pg.db, a, work);
const options = () => ({
  providers,
  now: () => new Date('2026-12-18T10:00:00Z'),
  publicSiteOrigin: 'https://app.example.invalid',
});
const told = (phone: string) => providers.messaging.sent.filter((m) => m.to.endsWith(phone.slice(-9)));

/** A manager the business knows only by an email address, added through the same event-backed steps as a landlord. */
async function anEmailOnlyLandlord(scope: BusinessScope, email: string) {
  const partyId = await createParty(scope, { ...writing, displayName: 'Robin Example' });
  await addIdentifier(scope, { partyId, address: { kind: 'email', value: email }, source: 'test', by: BY });
  const landlordId = randomUUID();
  await scope.tx.insert(schema.landlords).values({
    id: landlordId,
    businessId: scope.businessId,
    partyId,
    kind: 'manager',
    addedBy: BY,
  });
  await appendEvent(scope, {
    type: 'landlord.added',
    actor: BY,
    subjectId: landlordId,
    payload: { partyId, kind: 'manager' },
    idempotencyKey: `landlord.added:${landlordId}`,
    partyId,
  });
  await assignRole(scope, { partyId, role: 'landlord', by: BY });
  return { landlordId, partyId };
}

/** A manager's home with a tenant in it and a repair the tenant reported that the manager pays for. */
async function aRepair(signOffReady = false, contact: 'phone' | 'email' = 'phone'): Promise<Repair> {
  const n = serial++;
  const managerPhone = contact === 'phone' ? drama() : '';
  const managerEmail = `manager${n}@example.invalid`;
  return as(async (scope) => {
    const manager =
      contact === 'phone'
        ? await addLandlord(scope, {
            ...writing,
            name: 'Robin Example',
            phone: managerPhone,
            kind: 'manager',
          })
        : await anEmailOnlyLandlord(scope, managerEmail);
    const home = await addHome(scope, {
      ...writing,
      landlordId: manager.landlordId,
      address: `${n} Test Road, Beeston, NG9 2AB`,
      tenants: [],
    });
    const tenant = await addTenant(scope, {
      ...writing,
      landlordId: manager.landlordId,
      propertyId: home.propertyId,
      name: 'Sam Lowe',
      phone: drama(),
    });
    const [tenancy] = await scope.tx
      .select({ tenantPartyId: schema.tenancies.tenantPartyId })
      .from(schema.tenancies)
      .where(eq(schema.tenancies.id, tenant.tenancyId));
    const objectiveId = randomUUID();
    await scope.tx.insert(schema.objectives).values({
      id: objectiveId,
      businessId: scope.businessId,
      title: 'Leaking kitchen sink',
      requestedByPartyId: manager.partyId,
      propertyId: home.propertyId,
    });
    await appendEvent(scope, {
      type: 'objective.created',
      actor: BY,
      subjectId: objectiveId,
      payload: {},
      idempotencyKey: `test:objective.created:${objectiveId}`,
    });
    const jobId = randomUUID();
    await scope.tx.insert(schema.jobs).values({
      id: jobId,
      businessId: scope.businessId,
      objectiveId,
      propertyId: home.propertyId,
      customerPartyId: manager.partyId,
      tenantPartyId: tenancy!.tenantPartyId,
      stage: signOffReady ? 'verifying' : 'in_progress',
      ...(signOffReady ? { progressStep: 'complete' as const } : {}),
    });
    await appendEvent(scope, {
      type: 'job.created',
      actor: BY,
      subjectId: jobId,
      payload: { objectiveId, stage: signOffReady ? 'verifying' : 'in_progress' },
      idempotencyKey: `test:job.created:${jobId}`,
      jobId,
    });
    return {
      jobId,
      managerId: manager.partyId,
      managerPhone,
      managerEmail,
      tenantId: tenancy!.tenantPartyId,
      propertyId: home.propertyId,
    };
  });
}

async function finished(repair: Repair) {
  await as(async (scope) => {
    // The link the notice would carry exists, so only the authority check keeps it from going.
    const drafted = await draftTestQuote(scope, repair.jobId, [
      { title: 'Fix the sink', category: 'door_fitting', pricePence: 18_500 },
    ]);
    await createQuoteLink(scope, { quoteId: drafted.quoteId, by: BY });
    const completionId = randomUUID();
    await scope.tx.insert(schema.jobCompletions).values({
      id: completionId,
      businessId: scope.businessId,
      jobId: repair.jobId,
      verdict: 'happy',
      nothingToReport: true,
      completedBy: BY,
      completedAt: new Date(),
    });
    await appendEvent(scope, {
      type: 'job.completed',
      actor: BY,
      subjectId: completionId,
      payload: { jobId: repair.jobId, signOff: 'happy' },
      idempotencyKey: `test:job.completed:${completionId}`,
      jobId: repair.jobId,
    });
  });
}

/** How many sessions are waiting on a lock while running the revocation's update of a role row. */
async function roleUpdateWaiters(): Promise<number> {
  const [row] = await pg.admin<{ n: number }>(
    "select count(*)::int as n from pg_stat_activity where wait_event_type = 'Lock' and datname = current_database() and query ilike '%role_assignments%'",
  );
  return row!.n;
}

/** How many sessions wait on a lock held, directly or through a queue of waiters, by the given backend. */
async function waitersBehind(holderPid: number): Promise<number> {
  const [row] = await pg.admin<{ n: number }>(
    `with recursive chain(pid) as (
       select pid from pg_stat_activity where $1 = any(pg_blocking_pids(pid))
       union
       select a.pid from pg_stat_activity a join chain c on c.pid = any(pg_blocking_pids(a.pid))
     )
     select count(*)::int as n from chain`,
    [holderPid],
  );
  return row!.n;
}

/** Holds the repair's record in a transaction of the fixture's pool until `release` is called. */
function holdRepairRecord(jobId: string) {
  let release!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  let pid = 0;
  let ready!: () => void;
  const readyPromise = new Promise<void>((resolve) => (ready = resolve));
  let done: Promise<void> = Promise.resolve();
  const start = () => {
    done = as(async (scope) => {
      await repairRecordOf(scope, jobId, 'update');
      const result = await scope.tx.execute(sql`select pg_backend_pid() as pid`);
      pid = (result as unknown as { rows: Array<{ pid: number }> }).rows[0]!.pid;
      ready();
      await released;
    });
  };
  return {
    /** Takes the lock now; before this call nothing is held. */
    start,
    done: () => done,
    release,
    held: () => Promise.race([readyPromise, done]).then(() => pid),
  };
}

async function untilWaiters(holderPid: number, count: number) {
  for (let i = 0; i < 100 && (await waitersBehind(holderPid)) < count; i += 1)
    await new Promise((resolve) => setTimeout(resolve, 50));
  expect(await waitersBehind(holderPid)).toBe(count);
}

describe('a revocation racing the finished-work notice, on two sessions', () => {
  it('sends nothing when the revocation commits on another session before the send’s first read', async () => {
    const repair = await aRepair();
    await finished(repair);
    let calls = 0;
    expect(
      await sendLandlordFinishedNotice(pg.db, a, repair.jobId, {
        ...options(),
        assertCurrent: async () => {
          calls += 1;
          if (calls === 1)
            await as((scope) => revokeRole(scope, { partyId: repair.managerId, role: 'landlord', by: BY }));
        },
      }),
    ).toBe('not_due');
    expect(told(repair.managerPhone)).toEqual([]);
    expect(await as((scope) => openRepair(scope, repair.jobId, BY))).toMatchObject({
      finishedNotice: 'blocked',
      signOffOwner: 'desk',
    });
  });

  const heardOn = async (repair: Repair, at: string) =>
    receiveMessage(
      pg.db,
      a,
      {
        channel: 'whatsapp',
        from: repair.managerPhone,
        to: a.businessPhone,
        body: 'Hello, I manage the flat.',
        providerMessageId: `SM${randomUUID()}`,
      },
      { now: () => new Date(at) },
    );
  // The page a notice opens: the site's origin from `options()` and the quote link's own path.
  const urlOf = (token: string) => `${options().publicSiteOrigin}${quoteLinkPath(token)}`;
  const TEMPLATE_ID = `HX${'5'.repeat(32)}`;

  // Intent: "A revoked manager loses access at once" on every way the first notice can go. For each, a manager whose access
  // stands is sent exactly one message in all, to them and on the expected channel; one whose role is revoked on another
  // session before the send's first read is sent nothing on any channel.
  describe.each([
    {
      name: 'WhatsApp inside the window',
      contact: 'phone' as const,
      prepare: (repair: Repair) => heardOn(repair, '2026-12-18T09:00:00Z'),
      expected: (
        repair: Repair,
        sent: FakeProviders['messaging']['sent'],
        mail: FakeProviders['email']['sent'],
        link: string,
      ) =>
        mail.length === 0 &&
        sent.length === 1 &&
        sent[0]!.channel === 'whatsapp' &&
        sent[0]!.to === repair.managerPhone &&
        !sent[0]!.template &&
        sent[0]!.body.includes(urlOf(link)),
    },
    {
      name: 'its approved template once the window has shut',
      contact: 'phone' as const,
      prepare: async (repair: Repair) => {
        await as((scope) =>
          writeSetting(scope, {
            key: APPROVED_TEMPLATE_SETTING,
            value: { [LANDLORD_FINISHED_TEMPLATE]: { approved: true, id: TEMPLATE_ID } },
            by: BY,
          }),
        );
        await heardOn(repair, '2026-12-15T09:00:00Z');
      },
      expected: (
        repair: Repair,
        sent: FakeProviders['messaging']['sent'],
        mail: FakeProviders['email']['sent'],
        link: string,
      ) =>
        mail.length === 0 &&
        sent.length === 1 &&
        sent[0]!.channel === 'whatsapp' &&
        sent[0]!.to === repair.managerPhone &&
        sent[0]!.template?.id === TEMPLATE_ID &&
        sent[0]!.template?.variables?.['2'] === link,
    },
    {
      name: 'a text to a number never proven on WhatsApp',
      contact: 'phone' as const,
      prepare: async () => {},
      expected: (
        repair: Repair,
        sent: FakeProviders['messaging']['sent'],
        mail: FakeProviders['email']['sent'],
        link: string,
      ) =>
        mail.length === 0 &&
        sent.length === 1 &&
        sent[0]!.channel === 'sms' &&
        sent[0]!.to === repair.managerPhone &&
        sent[0]!.body.includes(urlOf(link)),
    },
    {
      name: 'an email to a manager with no number',
      contact: 'email' as const,
      prepare: async () => {},
      expected: (
        repair: Repair,
        sent: FakeProviders['messaging']['sent'],
        mail: FakeProviders['email']['sent'],
        link: string,
      ) =>
        sent.length === 0 &&
        mail.length === 1 &&
        mail[0]!.to === repair.managerEmail &&
        mail[0]!.text.includes(urlOf(link)),
    },
  ])('the first notice as $name', ({ contact, prepare, expected }) => {
    // The template's approval is the business's setting, so it is taken back for the cases that follow.
    afterEach(async () => {
      await as((scope) => writeSetting(scope, { key: APPROVED_TEMPLATE_SETTING, value: {}, by: BY }));
    });
    const sendOnce = async (repair: Repair, assertCurrent?: () => Promise<void>) => {
      const messages = providers.messaging.sent.length;
      const mails = providers.email.sent.length;
      const outcome = await sendLandlordFinishedNotice(pg.db, a, repair.jobId, {
        ...options(),
        ...(assertCurrent ? { assertCurrent } : {}),
      });
      return {
        outcome,
        sent: providers.messaging.sent.slice(messages),
        mail: providers.email.sent.slice(mails),
      };
    };

    it('goes once to the manager while their access stands', async () => {
      const repair = await aRepair(false, contact);
      await finished(repair);
      await prepare(repair);
      const result = await sendOnce(repair);
      expect(result.outcome).toBe('sent');
      expect(expected(repair, result.sent, result.mail, await tokenOf(repair.jobId))).toBe(true);
    });

    it('goes nowhere once their access ended on another session before the send’s first read', async () => {
      const repair = await aRepair(false, contact);
      await finished(repair);
      await prepare(repair);
      let calls = 0;
      const result = await sendOnce(repair, async () => {
        calls += 1;
        if (calls === 1)
          await as((scope) => revokeRole(scope, { partyId: repair.managerId, role: 'landlord', by: BY }));
      });
      expect(result.outcome).toBe('not_due');
      expect(result.sent).toEqual([]);
      expect(result.mail).toEqual([]);
    });
  });

  it('makes a revocation that starts at the last read wait for the send, so the send is not stale', async () => {
    const repair = await aRepair();
    await finished(repair);
    let calls = 0;
    let revoking: Promise<unknown> | null = null;
    let revoked = false;
    const outcome = await sendLandlordFinishedNotice(pg.db, a, repair.jobId, {
      ...options(),
      assertCurrent: async () => {
        calls += 1;
        if (calls !== 3) return;
        revoking = as((scope) =>
          revokeRole(scope, { partyId: repair.managerId, role: 'landlord', by: BY }),
        ).then(() => {
          revoked = true;
        });
        // The revocation is queued behind the lock the send's check took, not committed ahead of it.
        for (let i = 0; i < 100 && (await roleUpdateWaiters()) === 0; i += 1)
          await new Promise((resolve) => setTimeout(resolve, 50));
        expect(await roleUpdateWaiters()).toBeGreaterThan(0);
        expect(revoked).toBe(false);
      },
    });
    await revoking;
    expect(outcome).toBe('sent');
    expect(told(repair.managerPhone)).toHaveLength(1);
    expect(revoked).toBe(true);
  });

  // Intent: the plan keeps the sign-off owned through a hand-off: a hand-off that has committed on another session since the
  // notice was prepared leaves that attempt sending nothing, and the transfer's own notice goes once.
  it('sends nothing for a transfer that another session has since handed on, and the new transfer’s notice goes', async () => {
    const repair = await aRepair();
    await finished(repair);
    let calls = 0;
    expect(
      await sendLandlordFinishedNotice(pg.db, a, repair.jobId, {
        ...options(),
        assertCurrent: async () => {
          calls += 1;
          if (calls !== 1) return;
          await as(async (scope) => {
            await blockFinishedNotice(scope, {
              jobId: repair.jobId,
              recipientPartyId: repair.managerId,
              by: BY,
            });
            await handOffSignOff(scope, { jobId: repair.jobId, toPartyId: repair.managerId, by: BY });
          });
        },
      }),
    ).toBe('not_due');
    expect(told(repair.managerPhone)).toEqual([]);
    expect(await sendLandlordFinishedNotice(pg.db, a, repair.jobId, options())).toBe('sent');
    expect(told(repair.managerPhone)).toHaveLength(1);
  });

  it('makes no SMS fallback when the revocation committed before the failed WhatsApp report', async () => {
    const repair = await aRepair();
    await finished(repair);
    await receiveMessage(
      pg.db,
      a,
      {
        channel: 'whatsapp',
        from: repair.managerPhone,
        to: a.businessPhone,
        body: 'Hello, I manage the flat.',
        providerMessageId: `SM${randomUUID()}`,
      },
      { now: () => new Date('2026-12-18T09:00:00Z') },
    );
    expect(await sendLandlordFinishedNotice(pg.db, a, repair.jobId, options())).toBe('sent');
    const [turn] = await pg.admin<{ id: string }>(
      'select delivery_id as id from turns where business_id = $1 and job_id = $2 and delivery_id is not null',
      [a.businessId, repair.jobId],
    );
    const before = providers.messaging.sent.length;
    await as((scope) => revokeRole(scope, { partyId: repair.managerId, role: 'landlord', by: BY }));
    await deliveryReported(pg.db, a, { deliveryId: turn!.id, status: 'failed', code: 63024 }, options());
    expect(providers.messaging.sent.length).toBe(before);
    expect(await as((scope) => openRepair(scope, repair.jobId, BY))).toMatchObject({
      finishedNotice: 'blocked',
      signOffOwner: 'desk',
    });
  });

  /** A finished repair whose WhatsApp notice went out, returning the delivery a failed report would name. */
  async function noticeSentOnWhatsApp(repair: Repair): Promise<string> {
    await finished(repair);
    await receiveMessage(
      pg.db,
      a,
      {
        channel: 'whatsapp',
        from: repair.managerPhone,
        to: a.businessPhone,
        body: 'Hello, I manage the flat.',
        providerMessageId: `SM${randomUUID()}`,
      },
      { now: () => new Date('2026-12-18T09:00:00Z') },
    );
    expect(await sendLandlordFinishedNotice(pg.db, a, repair.jobId, options())).toBe('sent');
    const [turn] = await pg.admin<{ id: string }>(
      'select delivery_id as id from turns where business_id = $1 and job_id = $2 and delivery_id is not null',
      [a.businessId, repair.jobId],
    );
    return turn!.id;
  }

  const smsTo = (phone: string) =>
    providers.messaging.sent.filter((m) => m.channel === 'sms' && m.to.endsWith(phone.slice(-9)));

  it('sends the SMS fallback to the manager once when the provider reports the same failure twice at the same time', async () => {
    const repair = await aRepair();
    const deliveryId = await noticeSentOnWhatsApp(repair);
    const emailsBefore = providers.email.sent.length;
    const before = providers.messaging.sent.length;
    await Promise.all([
      deliveryReported(pg.db, a, { deliveryId, status: 'failed', code: 63024 }, options()),
      deliveryReported(pg.db, a, { deliveryId, status: 'failed', code: 63024 }, options()),
    ]);
    expect(smsTo(repair.managerPhone)).toHaveLength(1);
    expect(providers.messaging.sent.length - before).toBe(1);
    // Code 63024 reads as not on WhatsApp, the failure an email stand-in answers; a finished notice has none.
    expect(providers.email.sent.length).toBe(emailsBefore);
  });

  // Intent: HAO-1260 sends the manager one finished-work notice: a direct second ask for the same finished repair, as a
  // queue retry makes, finds the notice already sent and adds no message on any channel. The order is controlled, so the
  // first ask's delivery is asserted before the retry.
  it('sends the manager one WhatsApp notice and none for a direct second ask', async () => {
    const repair = await aRepair();
    await finished(repair);
    await receiveMessage(
      pg.db,
      a,
      {
        channel: 'whatsapp',
        from: repair.managerPhone,
        to: a.businessPhone,
        body: 'Hello, I manage the flat.',
        providerMessageId: `SM${randomUUID()}`,
      },
      { now: () => new Date('2026-12-18T09:00:00Z') },
    );
    const whatsAppTo = () =>
      providers.messaging.sent.filter(
        (m) => m.channel === 'whatsapp' && m.to.endsWith(repair.managerPhone.slice(-9)),
      );
    const emailsBefore = providers.email.sent.length;
    expect(await sendLandlordFinishedNotice(pg.db, a, repair.jobId, options())).toBe('sent');
    expect(whatsAppTo()).toHaveLength(1);
    const afterFirst = providers.messaging.sent.length;
    await sendLandlordFinishedNotice(pg.db, a, repair.jobId, options());
    expect(whatsAppTo()).toHaveLength(1);
    expect(providers.messaging.sent.length).toBe(afterFirst);
    expect(providers.email.sent.length).toBe(emailsBefore);
  });

  // Intent: a finished-work notice has no email stand-in. The manager has an email address and the business a mailbox, and
  // the business has no text number, so the only way a failed receipt could still reach them is an email the sender
  // policy (`SMS_ANSWERERS`) must not allow. Evidence: widening that set to this sender makes the email assertion fail.
  it('sends no email for a failed receipt when the manager has one and no text number can carry it', async () => {
    const repair = await aRepair();
    const deliveryId = await noticeSentOnWhatsApp(repair);
    await as((scope) =>
      addIdentifier(scope, {
        partyId: repair.managerId,
        address: { kind: 'email', value: `manager${serial}@example.invalid` },
        source: 'test',
        by: BY,
      }),
    );
    const sms = (await as((scope) => senderIdentityFor(scope, 'sms')))!;
    await as((scope) => retireSenderIdentity(scope, { channel: 'sms', by: BY }));
    try {
      const emailsBefore = providers.email.sent.length;
      const before = providers.messaging.sent.length;
      // allSettled, so the fixture is restored only once neither receipt is still running.
      const receipts = await Promise.allSettled([
        deliveryReported(pg.db, a, { deliveryId, status: 'failed', code: 63024 }, options()),
        deliveryReported(pg.db, a, { deliveryId, status: 'failed', code: 63024 }, options()),
      ]);
      expect(receipts.map((r) => r.status)).toEqual(['fulfilled', 'fulfilled']);
      expect(providers.email.sent.length).toBe(emailsBefore);
      expect(providers.messaging.sent.length).toBe(before);
    } finally {
      await as((scope) =>
        registerSenderIdentity(scope, {
          channel: 'sms',
          address: sms.address,
          label: sms.label,
          by: BY,
        }),
      );
    }
  });

  // Intent: each order of an eligible fallback and a revocation is controlled, not raced: a fallback that went before the
  // revocation stays the only one, and one the revocation preceded never goes and leaves the sign-off with the desk.
  it('keeps the one SMS that went before a revocation and sends none for later duplicate receipts', async () => {
    const repair = await aRepair();
    const deliveryId = await noticeSentOnWhatsApp(repair);
    await deliveryReported(pg.db, a, { deliveryId, status: 'failed', code: 63024 }, options());
    expect(smsTo(repair.managerPhone)).toHaveLength(1);
    const afterFallback = providers.messaging.sent.length;
    await as((scope) => revokeRole(scope, { partyId: repair.managerId, role: 'landlord', by: BY }));
    await deliveryReported(pg.db, a, { deliveryId, status: 'failed', code: 63024 }, options());
    expect(providers.messaging.sent.length).toBe(afterFallback);
  });

  it('sends no SMS for duplicate failed receipts that all arrive after a revocation, and the desk owns the sign-off', async () => {
    const repair = await aRepair();
    const deliveryId = await noticeSentOnWhatsApp(repair);
    const emailsBefore = providers.email.sent.length;
    const before = providers.messaging.sent.length;
    await as((scope) => revokeRole(scope, { partyId: repair.managerId, role: 'landlord', by: BY }));
    await Promise.all([
      deliveryReported(pg.db, a, { deliveryId, status: 'failed', code: 63024 }, options()),
      deliveryReported(pg.db, a, { deliveryId, status: 'failed', code: 63024 }, options()),
    ]);
    expect(smsTo(repair.managerPhone)).toEqual([]);
    expect(providers.messaging.sent.length).toBe(before);
    expect(providers.email.sent.length).toBe(emailsBefore);
    expect(await as((scope) => openRepair(scope, repair.jobId, BY))).toMatchObject({
      finishedNotice: 'blocked',
      signOffOwner: 'desk',
    });
  });

  // Intent: the sign-off hand-off to the home's new holder and the failed receipt of the old holder's notice take the repair
  // record in one order, so whichever wins neither deadlocks nor sends the old holder a fallback, and the sign-off ends with the
  // new holder.
  it('ends with the new holder owning the sign-off and no text to the old one when a hand-off and a failed receipt overlap', async () => {
    const repair = await aRepair();
    const deliveryId = await noticeSentOnWhatsApp(repair);
    const successor = await as(async (scope) => {
      await revokeRole(scope, { partyId: repair.managerId, role: 'landlord', by: BY });
      const next = await addLandlord(scope, {
        ...writing,
        name: 'Alex Example',
        phone: drama(),
        kind: 'manager',
      });
      await scope.tx
        .update(schema.properties)
        .set({ managingPartyId: next.partyId })
        .where(
          and(
            eq(schema.properties.businessId, scope.businessId),
            eq(schema.properties.id, repair.propertyId),
          ),
        );
      await appendEvent(scope, {
        type: 'property.landlord_recorded',
        actor: BY,
        subjectId: repair.propertyId,
        payload: {},
        idempotencyKey: `test:property.landlord_recorded:${repair.propertyId}:race`,
      });
      return next;
    });
    const toManager = () =>
      providers.messaging.sent.filter((m) => m.to.endsWith(repair.managerPhone.slice(-9))).length;
    const before = toManager();
    const [handOff, receipt] = await Promise.allSettled([
      as((scope) => handOffSignOff(scope, { jobId: repair.jobId, toPartyId: successor.partyId, by: BY })),
      deliveryReported(pg.db, a, { deliveryId, status: 'failed', code: 63024 }, options()),
    ]);
    expect(receipt.status).toBe('fulfilled');
    if (handOff.status === 'rejected') {
      // The hand-off checked before the receipt gave the sign-off to the desk, so it is refused and made again.
      expect(handOff.reason).toBeInstanceOf(SignOffHandOffRefusedError);
      await as((scope) =>
        handOffSignOff(scope, { jobId: repair.jobId, toPartyId: successor.partyId, by: BY }),
      );
    }
    expect(toManager()).toBe(before);
    expect(await as((scope) => openRepair(scope, repair.jobId, BY))).toMatchObject({
      signOffOwner: 'payer',
      signOffPartyId: successor.partyId,
    });
  });

  // Intent: a customer sign-off and an eligible fallback's settlement that overlap both complete, the sign-off is recorded and
  // the manager is sent one text. Whether their database operations contend is not observed here.
  it('records the customer sign-off and sends one text when a failed receipt arrives at the same time', async () => {
    const repair = await aRepair(true);
    const deliveryId = await noticeSentOnWhatsApp(repair);
    const [linkRow] = await pg.admin<{ token: string }>(
      'select l.token from quote_links l join quotes q on q.business_id = l.business_id and q.id = l.quote_id where l.business_id = $1 and q.job_id = $2',
      [a.businessId, repair.jobId],
    );
    const token = linkRow!.token;
    const before = providers.messaging.sent.length;
    const [signOff, receipt] = await Promise.allSettled([
      confirmCustomerCompletion(
        pg.db,
        a,
        { jobId: repair.jobId, byPartyId: repair.managerId, verdict: 'happy', linkToken: token },
        memoryObjectStore(),
      ),
      deliveryReported(pg.db, a, { deliveryId, status: 'failed', code: 63024 }, options()),
    ]);
    expect(receipt).toMatchObject({ status: 'fulfilled', value: { outcome: 'fell_back' } });
    expect(signOff.status).toBe('fulfilled');
    const [completion] = await pg.admin<{ signed: Date | null; verdict: string }>(
      'select customer_signed_at as signed, verdict from job_completions where business_id = $1 and job_id = $2',
      [a.businessId, repair.jobId],
    );
    expect(completion!.signed).not.toBeNull();
    expect(smsTo(repair.managerPhone)).toHaveLength(1);
    expect(providers.messaging.sent.length - before).toBe(1);
  });

  // Intent: a failed receipt that waits on the repair's record while the manager's access ends settles after the revocation, so
  // it plans no text and leaves the sign-off with the desk. A transaction of the fixture's own pool holds the record and the
  // receipt is observed blocked by that session, so the order is the one tested, not a race.
  it('plans no SMS for a failed receipt held on the repair record while the manager is revoked', async () => {
    const repair = await aRepair();
    const deliveryId = await noticeSentOnWhatsApp(repair);
    const before = providers.messaging.sent.length;
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    let holderPid!: number;
    let holding!: () => void;
    const holdingReady = new Promise<void>((resolve) => (holding = resolve));
    const holder = as(async (scope) => {
      await repairRecordOf(scope, repair.jobId, 'update');
      const result = await scope.tx.execute(sql`select pg_backend_pid() as pid`);
      holderPid = (result as unknown as { rows: Array<{ pid: number }> }).rows[0]!.pid;
      holding();
      await released;
    });
    let receipt: Promise<unknown> | undefined;
    let settled!: PromiseSettledResult<unknown>[];
    try {
      await Promise.race([holdingReady, holder]);
      receipt = deliveryReported(pg.db, a, { deliveryId, status: 'failed', code: 63024 }, options());
      const blocked = async () =>
        (
          await pg.admin<{ n: number }>(
            'select count(*)::int as n from pg_stat_activity where $1 = any(pg_blocking_pids(pid))',
            [holderPid],
          )
        )[0]!.n;
      for (let i = 0; i < 100 && (await blocked()) === 0; i += 1)
        await new Promise((resolve) => setTimeout(resolve, 50));
      expect(await blocked()).toBeGreaterThan(0);
      await as((scope) => revokeRole(scope, { partyId: repair.managerId, role: 'landlord', by: BY }));
    } finally {
      release();
      settled = await Promise.allSettled([holder, receipt]);
    }
    expect(settled[0]).toMatchObject({ status: 'fulfilled' });
    expect(settled[1]).toMatchObject({ status: 'fulfilled', value: { outcome: 'failed' } });
    expect(providers.messaging.sent.length).toBe(before);
    expect(await as((scope) => openRepair(scope, repair.jobId, BY))).toMatchObject({
      finishedNotice: 'blocked',
      signOffOwner: 'desk',
    });
  });

  // Intent: a customer sign-off attempted by the manager after their access ended inside a planned fallback's line lookup is
  // refused as not found, and the fallback that then fails before sending leaves the sign-off with the desk. The lookup runs
  // after planning has committed and before settlement opens, so the calls are ordered, not held against each other.
  it('refuses a customer sign-off made while a planned fallback is failing, and hands the sign-off to the desk', async () => {
    const repair = await aRepair(true);
    const deliveryId = await noticeSentOnWhatsApp(repair);
    const [linkRow] = await pg.admin<{ token: string }>(
      'select l.token from quote_links l join quotes q on q.business_id = l.business_id and q.id = l.quote_id where l.business_id = $1 and q.job_id = $2',
      [a.businessId, repair.jobId],
    );
    const token = linkRow!.token;
    const lookup = providers.messaging.lineType;
    let signOffAttempt: PromiseSettledResult<unknown> | undefined;
    providers.messaging.lineType = async () => {
      await as((scope) => revokeRole(scope, { partyId: repair.managerId, role: 'landlord', by: BY }));
      [signOffAttempt] = await Promise.allSettled([
        confirmCustomerCompletion(
          pg.db,
          a,
          { jobId: repair.jobId, byPartyId: repair.managerId, verdict: 'happy', linkToken: token },
          memoryObjectStore(),
        ),
      ]);
      return 'landline';
    };
    const before = providers.messaging.sent.length;
    let outcome: unknown;
    try {
      outcome = await deliveryReported(pg.db, a, { deliveryId, status: 'failed', code: 63024 }, options());
    } finally {
      providers.messaging.lineType = lookup;
    }
    expect(outcome).toMatchObject({ outcome: 'failed' });
    expect(signOffAttempt).toMatchObject({
      status: 'rejected',
      reason: expect.objectContaining({ code: 'not_found' }),
    });
    expect(providers.messaging.sent.length).toBe(before);
    const [completion] = await pg.admin<{ signed: Date | null }>(
      'select customer_signed_at as signed from job_completions where business_id = $1 and job_id = $2',
      [a.businessId, repair.jobId],
    );
    expect(completion!.signed).toBeNull();
    expect(await as((scope) => openRepair(scope, repair.jobId, BY))).toMatchObject({
      finishedNotice: 'blocked',
      signOffOwner: 'desk',
    });
  });

  // Intent: HAO-1260, "a former manager without evidence rights is sent nothing": a fallback to a mobile line that would
  // otherwise go is not sent when the manager's access ends inside its line lookup, after planning. The same lookup
  // without a revocation is the control: it sends the one text, so the empty send below is the revocation's doing.
  it('sends no SMS to a mobile line when the manager’s access ends inside the line lookup, where it sends one without that', async () => {
    const lookup = providers.messaging.lineType;
    const failedReport = async (revoking: boolean) => {
      const repair = await aRepair();
      const deliveryId = await noticeSentOnWhatsApp(repair);
      const sentBeforeReport = providers.messaging.sent.length;
      const emailsBeforeReport = providers.email.sent.length;
      providers.messaging.lineType = async () => {
        if (revoking)
          await as((scope) => revokeRole(scope, { partyId: repair.managerId, role: 'landlord', by: BY }));
        return 'mobile';
      };
      try {
        await deliveryReported(pg.db, a, { deliveryId, status: 'failed', code: 63024 }, options());
      } finally {
        providers.messaging.lineType = lookup;
      }
      return { ...repair, sentBeforeReport, emailsBeforeReport };
    };
    const control = await failedReport(false);
    expect(smsTo(control.managerPhone)).toHaveLength(1);

    const revoked = await failedReport(true);
    expect(smsTo(revoked.managerPhone)).toEqual([]);
    expect(providers.messaging.sent.length).toBe(revoked.sentBeforeReport);
    expect(providers.email.sent.length).toBe(revoked.emailsBeforeReport);
    expect(await as((scope) => openRepair(scope, revoked.jobId, BY))).toMatchObject({
      finishedNotice: 'blocked',
      signOffOwner: 'desk',
    });
  });

  // Intent: the same words for the immediate fallback: the first WhatsApp attempt is refused by the provider, so the text
  // goes at once inside the same send. When the manager's access ends inside that text's line lookup it is not sent. The
  // run with no revocation is the control: it sends the one text, to the manager.
  it('sends no text at once after a refused WhatsApp attempt when the manager’s access ends inside the line lookup', async () => {
    const lookup = providers.messaging.lineType;
    const refusedThenText = async (revoking: boolean) => {
      const repair = await aRepair();
      await finished(repair);
      await heardOn(repair, '2026-12-18T09:00:00Z');
      providers.messaging.failNext('whatsapp', repair.managerPhone, 63024);
      // What the provider was asked, in order: the refusal of this manager's WhatsApp must come before the text's lookup.
      const asked: string[] = [];
      const sendWhatsApp = providers.messaging.sendWhatsApp;
      providers.messaging.sendWhatsApp = async (message) => {
        try {
          return await sendWhatsApp.call(providers.messaging, message);
        } catch (error) {
          if (message.to === repair.managerPhone) asked.push('whatsapp refused');
          throw error;
        }
      };
      const messages = providers.messaging.sent.length;
      const mails = providers.email.sent.length;
      providers.messaging.lineType = async (phone) => {
        if (phone === repair.managerPhone) asked.push('line lookup');
        if (revoking)
          await as((scope) => revokeRole(scope, { partyId: repair.managerId, role: 'landlord', by: BY }));
        return 'mobile';
      };
      try {
        await sendLandlordFinishedNotice(pg.db, a, repair.jobId, options());
      } finally {
        providers.messaging.lineType = lookup;
        providers.messaging.sendWhatsApp = sendWhatsApp;
      }
      return {
        repair,
        asked,
        sent: providers.messaging.sent.slice(messages),
        mail: providers.email.sent.slice(mails),
      };
    };

    const control = await refusedThenText(false);
    expect(control.asked).toEqual(['whatsapp refused', 'line lookup']);
    expect(control.sent).toHaveLength(1);
    expect(control.sent[0]).toMatchObject({ channel: 'sms' });
    expect(control.sent[0]!.to).toBe(control.repair.managerPhone);
    expect(control.mail).toEqual([]);

    const revoked = await refusedThenText(true);
    expect(revoked.asked).toEqual(['whatsapp refused', 'line lookup']);
    expect(revoked.sent).toEqual([]);
    expect(revoked.mail).toEqual([]);
    expect(await as((scope) => openRepair(scope, revoked.repair.jobId, BY))).toMatchObject({
      signOffOwner: 'desk',
    });
  });

  const tokenOf = async (jobId: string) =>
    (
      await pg.admin<{ token: string }>(
        'select l.token from quote_links l join quotes q on q.business_id = l.business_id and q.id = l.quote_id where l.business_id = $1 and q.job_id = $2',
        [a.businessId, jobId],
      )
    )[0]!.token;
  const signOffRows = async (jobId: string) =>
    (
      await pg.admin<{ signed: Date | null }>(
        'select customer_signed_at as signed from job_completions where business_id = $1 and job_id = $2',
        [a.businessId, jobId],
      )
    )[0]!;

  // Intent: before a fallback is planned, a failed receipt (in noteReport) and the customer's sign-off both wait on a held
  // repair record. Both are observed in the holder's blocking chain; after release both finish and one text goes.
  it('queues a customer sign-off and a failed receipt behind a held repair record before planning, then finishes both with one text', async () => {
    const repair = await aRepair(true);
    const deliveryId = await noticeSentOnWhatsApp(repair);
    const token = await tokenOf(repair.jobId);
    const before = providers.messaging.sent.length;
    const hold = holdRepairRecord(repair.jobId);
    let signOff: Promise<unknown> | undefined;
    let receipt: Promise<unknown> | undefined;
    let settled!: PromiseSettledResult<unknown>[];
    try {
      hold.start();
      const pid = await hold.held();
      signOff = confirmCustomerCompletion(
        pg.db,
        a,
        { jobId: repair.jobId, byPartyId: repair.managerId, verdict: 'happy', linkToken: token },
        memoryObjectStore(),
      );
      receipt = deliveryReported(pg.db, a, { deliveryId, status: 'failed', code: 63024 }, options());
      await untilWaiters(pid, 2);
    } finally {
      hold.release();
      settled = await Promise.allSettled([hold.done(), signOff, receipt]);
    }
    expect(settled[0]).toMatchObject({ status: 'fulfilled' });
    expect(settled[1]).toMatchObject({ status: 'fulfilled' });
    expect(settled[2]).toMatchObject({ status: 'fulfilled', value: { outcome: 'fell_back' } });
    expect((await signOffRows(repair.jobId)).signed).not.toBeNull();
    expect(smsTo(repair.managerPhone)).toHaveLength(1);
    expect(providers.messaging.sent.length - before).toBe(1);
  });

  // Intent: after a fallback is planned and its line lookup fails it, the settlement transaction and a customer sign-off both
  // wait on a held repair record. The holder is taken inside the lookup, so only the settlement phase is measured. The manager
  // still holds access, so the failed fallback sends nothing and the sign-off is stored.
  it('queues a customer sign-off and the settlement of a known-failed fallback behind a held repair record', async () => {
    const repair = await aRepair(true);
    const deliveryId = await noticeSentOnWhatsApp(repair);
    const token = await tokenOf(repair.jobId);
    const before = providers.messaging.sent.length;
    const hold = holdRepairRecord(repair.jobId);
    let signOff: Promise<unknown> | undefined;
    let pid = 0;
    const lookup = providers.messaging.lineType;
    let cleaning = false;
    providers.messaging.lineType = async () => {
      if (cleaning) return 'landline';
      hold.start();
      pid = await hold.held();
      signOff = confirmCustomerCompletion(
        pg.db,
        a,
        { jobId: repair.jobId, byPartyId: repair.managerId, verdict: 'happy', linkToken: token },
        memoryObjectStore(),
      );
      return 'landline';
    };
    let receipt: Promise<unknown> | undefined;
    let settled!: PromiseSettledResult<unknown>[];
    try {
      receipt = deliveryReported(pg.db, a, { deliveryId, status: 'failed', code: 63024 }, options());
      for (let i = 0; i < 100 && pid === 0; i += 1) await new Promise((resolve) => setTimeout(resolve, 50));
      expect(pid).not.toBe(0);
      await untilWaiters(pid, 2);
    } finally {
      // The lookup may still be starting the holder and the sign-off, so the receipt is joined first and the rest after it.
      cleaning = true;
      hold.release();
      const receiptSettled = await Promise.allSettled([receipt]);
      providers.messaging.lineType = lookup;
      settled = [...(await Promise.allSettled([hold.done(), signOff])), ...receiptSettled];
    }
    expect(settled[0]).toMatchObject({ status: 'fulfilled' });
    expect(settled[1]).toMatchObject({ status: 'fulfilled' });
    expect(settled[2]).toMatchObject({ status: 'fulfilled', value: { outcome: 'failed' } });
    expect((await signOffRows(repair.jobId)).signed).not.toBeNull();
    expect(providers.messaging.sent.length).toBe(before);
  });
});
