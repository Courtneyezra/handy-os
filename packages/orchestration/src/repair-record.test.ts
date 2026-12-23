/**
 * The shared repair contract's first piece, over the embedded Postgres with two businesses. The
 * intent is the task's own words: one repair record per business and job; a view by role in which a
 * tenant never sees a price and a handyman sees no price and no customer phone; authority read live
 * through `can` and identity, so a revoked manager loses access at once; and (HAO-1260) a finished-work
 * notice that stays blocked for a former manager while the sign-off stays owned. Everyone is invented,
 * on Ofcom's drama numbers.
 */
import { createFakeProviders, type FakeProviders } from '@handy-os/comms/testing';
import {
  HandymanRepairView,
  RepairView,
  TenantRepairView,
  repairView,
  systemActor,
  type RepairFacts,
} from '@handy-os/contracts';
import { appendEvent, schema, withBusiness, writeSetting } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import {
  addHome,
  addLandlord,
  addTenant,
  assignRole,
  landlordOwnJobOf,
  repairAuthority,
  revokeRole,
} from '@handy-os/identity';
import {
  APPROVED_TEMPLATE_SETTING,
  QUOTE_READY_SMS_BODY,
  QUOTE_READY_TEMPLATE,
  quoteLinkPath,
} from '@handy-os/contracts';
import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  blockFinishedNotice,
  handOffGeneration,
  handOffSignOff,
  openRepair,
  signOffHeld,
  SignOffHandOffRefusedError,
} from '@handy-os/desk';
import {
  customerInputSequence,
  deliveryReported,
  receiveMessage,
  registerSenderIdentity,
  retireSenderIdentity,
  sendMessage,
} from '@handy-os/comms';
import {
  approveOrEditQuote,
  createQuoteLink,
  findQuoteLink,
  sendQuoteLinkAgain,
  findQuoteLinkForJob,
  newQuoteLinkToken,
  queueLandlordReminders,
  quoteLinkSentTo,
  quoteSendIdentity,
  repairsAwaitingLandlord,
  reissueHeldLink,
  rotateJobQuoteLinks,
} from '@handy-os/quoting';
import { draftTestQuote } from '@handy-os/quoting/testing';
import { sendLandlordFinishedNotice } from './landlord-notice';
import { loadRepairView } from './repair-record';
import {
  isRepairJob,
  linkMayAct,
  linkNeedsReview,
  markRepairIntakeStarted,
  recordRepairAtIntake,
  repairRecordOf,
} from '@handy-os/desk';

const BY = systemActor('repair-record-test');
const writing = { by: BY, createdFrom: 'staff' as const };

let t: TestDatabase;
let a: SeededBusiness;
let b: SeededBusiness;
let providers: FakeProviders;
let serial = 100;
/** Every invented number is `+447700900` and three digits, so each is in Ofcom's drama range and none repeats. */
let phoneSerial = 700;
const drama = () => `+447700900${phoneSerial++}`;

beforeAll(async () => {
  t = await createTestDatabase();
  const seeded = await seedTestBusinesses(t.db);
  a = seeded.first;
  b = seeded.second;
  providers = createFakeProviders();
}, 300_000);
afterAll(() => t?.close());

interface Repair {
  jobId: string;
  managerId: string;
  managerPhone: string;
  tenantId: string;
  propertyId: string;
}

/** A manager's home with a tenant in it and a repair the tenant reported that the manager pays for. */
async function aRepair(business: SeededBusiness): Promise<Repair> {
  const n = serial++;
  const managerPhone = drama();
  return withBusiness(t.db, business, async (scope) => {
    const manager = await addLandlord(scope, {
      ...writing,
      name: 'Robin Example',
      phone: managerPhone,
      kind: 'manager',
    });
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
      stage: 'in_progress',
    });
    await appendEvent(scope, {
      type: 'job.created',
      actor: BY,
      subjectId: jobId,
      payload: { objectiveId, stage: 'in_progress' },
      idempotencyKey: `test:job.created:${jobId}`,
      jobId,
    });
    return {
      jobId,
      managerId: manager.partyId,
      managerPhone,
      tenantId: tenancy!.tenantPartyId,
      propertyId: home.propertyId,
    };
  });
}

const as = <T>(business: SeededBusiness, work: Parameters<typeof withBusiness<T>>[2]) =>
  withBusiness(t.db, business, work);

const ACTIONS = ['approve', 'change', 'cancel', 'see_evidence', 'sign_off'] as const;

describe('the authority to act on a repair', () => {
  it('belongs to a manager of the home and to the desk, and to nobody else', async () => {
    const repair = await aRepair(a);
    await as(a, async (scope) => {
      for (const action of ACTIONS)
        expect(await repairAuthority(scope, repair.managerId, repair.jobId, action)).toEqual({
          allowed: true,
        });
      // The tenant holds no repair right of their own, whoever the job names.
      expect(await repairAuthority(scope, repair.tenantId, repair.jobId, 'approve')).toEqual({
        allowed: false,
        reason: 'no_role',
      });
    });
  });

  // Intent: "A revoked manager loses access at once", read live and not from the job's owner record.
  it('ends the moment the manager’s role is revoked, though the job still names them as its customer', async () => {
    const repair = await aRepair(a);
    await as(a, async (scope) => {
      expect((await repairAuthority(scope, repair.managerId, repair.jobId, 'see_evidence')).allowed).toBe(
        true,
      );
      await revokeRole(scope, { partyId: repair.managerId, role: 'landlord', by: BY });
      for (const action of ACTIONS)
        expect(await repairAuthority(scope, repair.managerId, repair.jobId, action)).toEqual({
          allowed: false,
          reason: 'no_role',
        });
    });
    const [job] = await t.admin<{ customer: string }>(
      'select customer_party_id as customer from jobs where id = $1',
      [repair.jobId],
    );
    expect(job!.customer).toBe(repair.managerId);
  });

  it('ends when the home no longer names the manager, though they keep the role', async () => {
    const repair = await aRepair(a);
    await as(a, async (scope) => {
      const successor = await addLandlord(scope, {
        ...writing,
        name: 'Alex Example',
        phone: drama(),
        kind: 'manager',
      });
      await scope.tx
        .update(schema.properties)
        .set({ managingPartyId: successor.partyId })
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
        idempotencyKey: `test:property.landlord_recorded:${repair.propertyId}`,
      });
      expect(await repairAuthority(scope, repair.managerId, repair.jobId, 'sign_off')).toEqual({
        allowed: false,
        reason: 'not_their_home',
      });
      expect((await repairAuthority(scope, successor.partyId, repair.jobId, 'sign_off')).allowed).toBe(true);
    });
  });

  it('does not reach across businesses', async () => {
    const repair = await aRepair(a);
    await as(b, async (scope) => {
      expect(await repairAuthority(scope, repair.managerId, repair.jobId, 'approve')).toEqual({
        allowed: false,
        reason: 'no_such_job',
      });
      // Not even the other business's own staff reach a job that is not theirs.
      expect(await repairAuthority(scope, b.parties.owner, repair.jobId, 'see_evidence')).toEqual({
        allowed: false,
        reason: 'no_such_job',
      });
    });
  });
});

const FACTS: RepairFacts = {
  jobId: '11111111-1111-4111-8111-111111111111',
  title: 'Leaking kitchen sink',
  stage: 'booked',
  homeAddress: '4 Test Road, Beeston, NG9 2AB',
  visitDay: '2026-12-18',
  handymanFirstName: 'Sam',
  pricePence: 18_500,
  customerPhone: '+447700900123',
  tenantFirstName: 'Jo',
  evidenceCount: 3,
  signOffOwner: 'payer',
  finishedNotice: 'pending',
};

describe('what each role sees of a repair', () => {
  // Intent: "A tenant never sees a price".
  it('gives a tenant no price and no figure of money at all', () => {
    const view = repairView('tenant', FACTS, true);
    expect(Object.keys(view).sort()).toEqual(
      ['handymanFirstName', 'homeAddress', 'jobId', 'stage', 'title', 'viewer', 'visitDay'].sort(),
    );
    expect(JSON.stringify(view)).not.toMatch(/185|price|pence|\+447700900123/);
    expect(TenantRepairView.safeParse({ ...view, pricePence: 18_500 }).success).toBe(false);
  });

  // Intent: "a handyman sees no price and no customer phone, as built".
  it('gives a handyman neither the price nor the customer’s phone', () => {
    const view = repairView('handyman', FACTS, true);
    expect(JSON.stringify(view)).not.toMatch(/price|pence|phone|\+4477009/);
    expect(HandymanRepairView.safeParse({ ...view, customerPhone: FACTS.customerPhone }).success).toBe(false);
    expect(view).toMatchObject({ viewer: 'handyman', tenantFirstName: 'Jo', visitDay: '2026-12-18' });
  });

  it('gives a manager the price and Ben the phone too, each in a view of its own', () => {
    expect(repairView('manager', FACTS, true)).toMatchObject({
      viewer: 'manager',
      pricePence: 18_500,
      evidenceCount: 3,
    });
    expect(repairView('manager', FACTS, true)).not.toHaveProperty('customerPhone');
    expect(repairView('desk', FACTS, true)).toMatchObject({
      viewer: 'desk',
      customerPhone: '+447700900123',
      pricePence: 18_500,
    });
  });

  it('hides the evidence from a manager who may not see it', () => {
    expect(repairView('manager', FACTS, false)).toMatchObject({ evidenceCount: null });
  });

  it('refuses a view carrying a field its role has no place for', () => {
    expect(
      RepairView.safeParse({ ...repairView('tenant', FACTS, true), customerPhone: '+447700900123' }).success,
    ).toBe(false);
  });
});

describe('the views read from the one record', () => {
  it('shows each role only its own repair, and a revoked manager nothing', async () => {
    const repair = await aRepair(a);
    const other = await aRepair(a);
    const handyman = randomUUID();
    await as(a, async (scope) => {
      await scope.tx.insert(schema.parties).values({
        id: handyman,
        businessId: scope.businessId,
        kind: 'person',
        displayName: 'Sam Handyman',
        createdFrom: 'staff',
      });
      await appendEvent(scope, {
        type: 'party.created',
        actor: BY,
        subjectId: handyman,
        payload: { kind: 'person', createdFrom: 'staff' },
        idempotencyKey: `test:party.created:${handyman}`,
      });
      await assignRole(scope, { partyId: handyman, role: 'contractor', by: BY });
      const assignmentId = randomUUID();
      await scope.tx.insert(schema.assignments).values({
        id: assignmentId,
        businessId: scope.businessId,
        jobId: repair.jobId,
        contractorPartyId: handyman,
        offerId: null,
        role: 'lead',
        assignedAt: new Date(),
      });
      await appendEvent(scope, {
        type: 'assignment.made',
        actor: BY,
        subjectId: assignmentId,
        payload: { jobId: repair.jobId, contractorPartyId: handyman, role: 'lead' },
        idempotencyKey: `assignment.made:${assignmentId}`,
        jobId: repair.jobId,
        partyId: handyman,
      });

      const tenant = await loadRepairView(scope, {
        jobId: repair.jobId,
        viewer: 'tenant',
        partyId: repair.tenantId,
      });
      expect(tenant).toMatchObject({ viewer: 'tenant', title: 'Leaking kitchen sink' });
      expect(JSON.stringify(tenant)).not.toMatch(/price|pence/);
      const crew = await loadRepairView(scope, {
        jobId: repair.jobId,
        viewer: 'handyman',
        partyId: handyman,
      });
      expect(crew).toMatchObject({ viewer: 'handyman', tenantFirstName: 'Sam' });
      expect(JSON.stringify(crew)).not.toMatch(/price|pence|phone|\+4477009/);
      // Another job's tenant and a handyman not on the job read nothing.
      expect(
        await loadRepairView(scope, { jobId: repair.jobId, viewer: 'tenant', partyId: other.tenantId }),
      ).toBeNull();
      expect(
        await loadRepairView(scope, { jobId: other.jobId, viewer: 'handyman', partyId: handyman }),
      ).toBeNull();

      expect(
        await loadRepairView(scope, { jobId: repair.jobId, viewer: 'manager', partyId: repair.managerId }),
      ).toMatchObject({
        viewer: 'manager',
        evidenceCount: 0,
      });
      await revokeRole(scope, { partyId: repair.managerId, role: 'landlord', by: BY });
      expect(
        await loadRepairView(scope, { jobId: repair.jobId, viewer: 'manager', partyId: repair.managerId }),
      ).toBeNull();
      // Nobody but staff reads the desk's view.
      expect(
        await loadRepairView(scope, { jobId: repair.jobId, viewer: 'desk', partyId: handyman }),
      ).toBeNull();
    });
  });

  it('keeps the two businesses apart', async () => {
    const repair = await aRepair(a);
    await as(a, (scope) => openRepair(scope, repair.jobId, BY));
    await as(b, async (scope) => {
      expect(
        await loadRepairView(scope, { jobId: repair.jobId, viewer: 'desk', partyId: repair.managerId }),
      ).toBeNull();
    });
    const rows = await as(b, (scope) => scope.tx.select().from(schema.repairs));
    expect(rows.filter((row) => row.jobId === repair.jobId)).toEqual([]);
    await expect(as(b, (scope) => openRepair(scope, repair.jobId, BY))).rejects.toThrow();
  });
});

describe('the one repair record', () => {
  it('is one row for a business and job however often it is opened, with one event', async () => {
    const repair = await aRepair(a);
    const first = await as(a, (scope) => openRepair(scope, repair.jobId, BY));
    const again = await as(a, (scope) => openRepair(scope, repair.jobId, BY));
    expect(again.id).toBe(first.id);
    const [rows, events] = await Promise.all([
      t.admin<{ n: number }>(
        'select count(*)::int as n from repairs where business_id = $1 and job_id = $2',
        [a.businessId, repair.jobId],
      ),
      t.admin<{ n: number }>(
        "select count(*)::int as n from events where business_id = $1 and type = 'repair.opened' and subject_id = $2",
        [a.businessId, first.id],
      ),
    ]);
    expect([rows[0]!.n, events[0]!.n]).toEqual([1, 1]);
    expect(first).toMatchObject({ signOffOwner: 'payer', finishedNotice: 'pending' });
  });
});

describe('the delayed finished-work notice to a former manager', () => {
  async function finished(repair: Repair) {
    await as(a, async (scope) => {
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
  const told = (phone: string) => providers.messaging.sent.filter((m) => m.to.endsWith(phone.slice(-9)));

  it('still reaches a manager who may see the evidence, so the block is the revocation and nothing else', async () => {
    const repair = await aRepair(a);
    await finished(repair);
    expect(
      await sendLandlordFinishedNotice(t.db, a, repair.jobId, {
        providers,
        now: () => new Date('2026-12-18T10:00:00Z'),
        publicSiteOrigin: 'https://app.example.invalid',
      }),
    ).toBe('sent');
    expect(told(repair.managerPhone).map((m) => m.body)).toEqual([
      expect.stringMatching(
        /^Hi Robin, the repair your tenant reported is finished\..*https:\/\/app\.example\.invalid\/q\//,
      ),
    ]);
  });

  // Intent: HAO-1260. The notice and any fallback stay blocked for a former manager without current
  // evidence rights, while the required sign-off stays owned.
  it('sends nothing by any channel, and the desk owns the sign-off instead', async () => {
    const repair = await aRepair(a);
    await finished(repair);
    await as(a, (scope) => revokeRole(scope, { partyId: repair.managerId, role: 'landlord', by: BY }));

    // Several tries, as the queue would make them: each is held back, none throws into a retry loop.
    for (let tries = 0; tries < 3; tries += 1)
      expect(
        await sendLandlordFinishedNotice(t.db, a, repair.jobId, {
          providers,
          now: () => new Date('2026-12-18T10:00:00Z'),
          publicSiteOrigin: 'https://app.example.invalid',
        }),
      ).toBe('not_due');

    expect(told(repair.managerPhone)).toEqual([]);
    const record = await as(a, (scope) => openRepair(scope, repair.jobId, BY));
    expect(record).toMatchObject({ finishedNotice: 'blocked', signOffOwner: 'desk' });
    const [signed] = await t.admin<{ at: Date | null }>(
      'select customer_signed_at as at from job_completions where job_id = $1',
      [repair.jobId],
    );
    expect(signed!.at).toBeNull();
    const cards = await t.admin<{ kind: string; reason: string; resolved: Date | null }>(
      'select kind, reason, resolved_at as resolved from exceptions where business_id = $1 and job_id = $2',
      [a.businessId, repair.jobId],
    );
    expect(cards).toEqual([{ kind: 'held', reason: 'sign_off_without_payer', resolved: null }]);
    const recorded = await t.admin<{ type: string }>(
      "select type from events where business_id = $1 and subject_id = $2 and type like 'repair.%' order by id",
      [a.businessId, record.id],
    );
    expect(recorded.map((e) => e.type).sort()).toEqual([
      'repair.finished_notice_blocked',
      'repair.opened',
      'repair.sign_off_owner_changed',
    ]);
  });

  it('is blocked just the same when the home was handed to another manager', async () => {
    const repair = await aRepair(a);
    await finished(repair);
    await as(a, async (scope) => {
      await scope.tx
        .update(schema.properties)
        .set({ managingPartyId: null, ownerPartyId: null })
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
        idempotencyKey: `test:property.landlord_recorded:${repair.propertyId}:released`,
      });
    });
    expect(
      await sendLandlordFinishedNotice(t.db, a, repair.jobId, {
        providers,
        now: () => new Date(),
        publicSiteOrigin: 'https://app.example.invalid',
      }),
    ).toBe('not_due');
    expect(told(repair.managerPhone)).toEqual([]);
    expect(
      await as(a, (scope) =>
        blockFinishedNotice(scope, { jobId: repair.jobId, recipientPartyId: repair.managerId, by: BY }),
      ),
    ).toMatchObject({
      signOffOwner: 'desk',
    });
  });

  const options = () => ({
    providers,
    now: () => new Date('2026-12-18T10:00:00Z'),
    publicSiteOrigin: 'https://app.example.invalid',
  });

  // Intent: HAO-1260, "any fallback stays blocked". The role is revoked after the message was
  // prepared and before it left, which only the gate's own transaction can see.
  it('stops at the gate when the manager loses the role between preparing and sending', async () => {
    const repair = await aRepair(a);
    await finished(repair);
    let revoked = false;
    expect(
      await sendLandlordFinishedNotice(t.db, a, repair.jobId, {
        ...options(),
        assertCurrent: async (scope) => {
          if (revoked) return;
          revoked = true;
          await revokeRole(scope, { partyId: repair.managerId, role: 'landlord', by: BY });
        },
      }),
    ).toBe('not_due');
    expect(revoked).toBe(true);
    expect(told(repair.managerPhone)).toEqual([]);
    expect(await as(a, (scope) => openRepair(scope, repair.jobId, BY))).toMatchObject({
      finishedNotice: 'blocked',
      signOffOwner: 'desk',
    });
  });

  // Intent: HAO-1260, the fallback to SMS that a failed WhatsApp report triggers later.
  it('makes no SMS fallback after the manager lost the role', async () => {
    const repair = await aRepair(a);
    await finished(repair);
    // Having written to us, the manager is reached by WhatsApp, so an SMS can only be its fallback.
    await receiveMessage(
      t.db,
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
    expect(await sendLandlordFinishedNotice(t.db, a, repair.jobId, options())).toBe('sent');
    const [turn] = await t.admin<{ id: string }>(
      'select delivery_id as id from turns where business_id = $1 and job_id = $2 and delivery_id is not null',
      [a.businessId, repair.jobId],
    );
    const before = providers.messaging.sent.length;
    await as(a, (scope) => revokeRole(scope, { partyId: repair.managerId, role: 'landlord', by: BY }));
    await deliveryReported(t.db, a, { deliveryId: turn!.id, status: 'failed', code: 63024 }, options());
    expect(providers.messaging.sent.length).toBe(before);
    expect(await as(a, (scope) => openRepair(scope, repair.jobId, BY))).toMatchObject({
      finishedNotice: 'blocked',
      signOffOwner: 'desk',
    });
  });

  // Intent: HAO-1260, "any fallback stays blocked", and the sign-off stays owned, though no channel is
  // left to fall back to. Catches: reaching the ownership check only once a fallback has been planned,
  // which leaves the sign-off with the revoked manager when SMS and email are both unavailable.
  it('leaves the sign-off to the desk when the notice fails and no other channel can carry it', async () => {
    const repair = await aRepair(a);
    await finished(repair);
    await receiveMessage(
      t.db,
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
    expect(await sendLandlordFinishedNotice(t.db, a, repair.jobId, options())).toBe('sent');
    const [turn] = await t.admin<{ id: string }>(
      'select delivery_id as id from turns where business_id = $1 and job_id = $2 and delivery_id is not null',
      [a.businessId, repair.jobId],
    );
    const [sms] = await t.admin<{ address: string }>(
      "select address from sender_identities where business_id = $1 and channel = 'sms' and retired_at is null",
      [a.businessId],
    );
    await as(a, (scope) => retireSenderIdentity(scope, { channel: 'sms', by: BY }));
    try {
      await as(a, (scope) => revokeRole(scope, { partyId: repair.managerId, role: 'landlord', by: BY }));
      const before = providers.messaging.sent.length;
      await deliveryReported(t.db, a, { deliveryId: turn!.id, status: 'failed', code: 63024 }, options());
      expect(providers.messaging.sent.length).toBe(before);
      expect(await as(a, (scope) => openRepair(scope, repair.jobId, BY))).toMatchObject({
        finishedNotice: 'blocked',
        signOffOwner: 'desk',
      });
    } finally {
      if (sms)
        await as(a, (scope) =>
          registerSenderIdentity(scope, { channel: 'sms', address: sms.address, label: 'SMS', by: BY }),
        );
    }
  });

  // Intent: HAO-1260 on every channel: a text that fails for good, with no fallback to make, still
  // leaves the sign-off with the desk once its recipient lost the right. Catches: checking ownership
  // only on a failed WhatsApp.
  it('leaves the sign-off to the desk when the notice goes by text and fails for good', async () => {
    const repair = await aRepair(a);
    await finished(repair);
    expect(await sendLandlordFinishedNotice(t.db, a, repair.jobId, options())).toBe('sent');
    const [turn] = await t.admin<{ id: string; channel: string }>(
      'select delivery_id as id, channel from turns where business_id = $1 and job_id = $2 and delivery_id is not null',
      [a.businessId, repair.jobId],
    );
    expect(turn!.channel).toBe('sms');
    await as(a, (scope) => revokeRole(scope, { partyId: repair.managerId, role: 'landlord', by: BY }));
    await deliveryReported(t.db, a, { deliveryId: turn!.id, status: 'failed', code: 30003 }, options());
    expect(await as(a, (scope) => openRepair(scope, repair.jobId, BY))).toMatchObject({
      finishedNotice: 'blocked',
      signOffOwner: 'desk',
    });
  });

  // Intent: HAO-1260 for a fallback that was planned while the manager still held the role and then
  // ended known-failed before any text went: the right is read again when it settles. Catches: checking
  // ownership only when a fallback is planned, which leaves the sign-off with a manager revoked in between.
  it('leaves the sign-off to the desk when the role ends while a planned text fallback fails before sending', async () => {
    const repair = await aRepair(a);
    await finished(repair);
    await receiveMessage(
      t.db,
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
    expect(await sendLandlordFinishedNotice(t.db, a, repair.jobId, options())).toBe('sent');
    const [turn] = await t.admin<{ id: string }>(
      'select delivery_id as id from turns where business_id = $1 and job_id = $2 and delivery_id is not null',
      [a.businessId, repair.jobId],
    );
    const lookup = providers.messaging.lineType;
    providers.messaging.lineType = async () => {
      await as(a, (scope) => revokeRole(scope, { partyId: repair.managerId, role: 'landlord', by: BY }));
      return 'landline';
    };
    const before = providers.messaging.sent.length;
    try {
      await deliveryReported(t.db, a, { deliveryId: turn!.id, status: 'failed', code: 63024 }, options());
    } finally {
      providers.messaging.lineType = lookup;
    }
    expect(providers.messaging.sent.length).toBe(before);
    expect(await as(a, (scope) => openRepair(scope, repair.jobId, BY))).toMatchObject({
      finishedNotice: 'blocked',
      signOffOwner: 'desk',
    });
  });
});

describe('a finished-work notice prepared before a hand-off', () => {
  // Intent: the plan keeps the sign-off owned through a hand-off: an attempt prepared for an earlier transfer sends nothing,
  // and the current transfer's own notice still goes.
  it('sends nothing when the sign-off was handed on between preparing and sending, and the new transfer’s notice goes', async () => {
    const repair = await aRepair(a);
    await as(a, async (scope) => {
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
    const before = providers.messaging.sent.length;
    let handed = false;
    const options = {
      providers,
      now: () => new Date('2026-12-18T10:00:00Z'),
      publicSiteOrigin: 'https://app.example.invalid',
    };
    expect(
      await sendLandlordFinishedNotice(t.db, a, repair.jobId, {
        ...options,
        assertCurrent: async (scope) => {
          if (handed) return;
          handed = true;
          await blockFinishedNotice(scope, {
            jobId: repair.jobId,
            recipientPartyId: repair.managerId,
            by: BY,
          });
          await handOffSignOff(scope, { jobId: repair.jobId, toPartyId: repair.managerId, by: BY });
        },
      }),
    ).toBe('not_due');
    expect(providers.messaging.sent.length).toBe(before);
    expect(await as(a, (scope) => openRepair(scope, repair.jobId, BY))).toMatchObject({
      signOffOwner: 'payer',
      finishedNotice: 'pending',
    });
    expect(await sendLandlordFinishedNotice(t.db, a, repair.jobId, options)).toBe('sent');
    expect(providers.messaging.sent.length).toBe(before + 1);
  });
});

describe('the sign-off while the desk owns it', () => {
  it('is handed on only to someone who may sign off now, and the card then closes', async () => {
    const repair = await aRepair(a);
    const successor = await as(a, async (scope) => {
      await revokeRole(scope, { partyId: repair.managerId, role: 'landlord', by: BY });
      await blockFinishedNotice(scope, { jobId: repair.jobId, recipientPartyId: repair.managerId, by: BY });
      expect(await signOffHeld(scope, repair.jobId)).toBe(false);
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
        idempotencyKey: `test:property.landlord_recorded:${repair.propertyId}:handoff`,
      });
      return next;
    });
    await expect(
      as(a, (scope) => handOffSignOff(scope, { jobId: repair.jobId, toPartyId: repair.managerId, by: BY })),
    ).rejects.toBeInstanceOf(SignOffHandOffRefusedError);
    await as(a, (scope) =>
      handOffSignOff(scope, { jobId: repair.jobId, toPartyId: successor.partyId, by: BY }),
    );
    await as(a, async (scope) => {
      expect(await signOffHeld(scope, repair.jobId)).toBe(true);
      expect(await openRepair(scope, repair.jobId, BY)).toMatchObject({
        signOffOwner: 'payer',
        signOffPartyId: successor.partyId,
        finishedNotice: 'pending',
      });
    });
    const cards = await t.admin<{ resolved: Date | null }>(
      'select resolved_at as resolved from exceptions where business_id = $1 and job_id = $2',
      [a.businessId, repair.jobId],
    );
    expect(cards).toHaveLength(1);
    expect(cards[0]!.resolved).not.toBeNull();
  });
});

describe('a link after the desk takes the sign-off back from a successor', () => {
  // Intent: the plan keeps the payer unchanged through a hand-off: the new link is the successor's.
  // With the desk owning the sign-off again it acts as nobody, and the payer is never sent it.
  it('opens nothing and signs nothing, though the payer holds the home again, and goes to no one but the successor', async () => {
    const repair = await aRepair(a);
    const setHolder = (scope: Parameters<Parameters<typeof as>[1]>[0], partyId: string, tag: string) =>
      scope.tx
        .update(schema.properties)
        .set({ managingPartyId: partyId })
        .where(
          and(
            eq(schema.properties.businessId, scope.businessId),
            eq(schema.properties.id, repair.propertyId),
          ),
        )
        .then(() =>
          appendEvent(scope, {
            type: 'property.landlord_recorded',
            actor: BY,
            subjectId: repair.propertyId,
            payload: {},
            idempotencyKey: `test:property.landlord_recorded:${repair.propertyId}:${tag}`,
          }),
        );
    const successor = await as(a, async (scope) => {
      const drafted = await draftTestQuote(scope, repair.jobId, [
        { title: 'Fix the sink', category: 'door_fitting', pricePence: 18_500 },
      ]);
      await createQuoteLink(scope, { quoteId: drafted.quoteId, by: BY });
      await revokeRole(scope, { partyId: repair.managerId, role: 'landlord', by: BY });
      await blockFinishedNotice(scope, { jobId: repair.jobId, recipientPartyId: repair.managerId, by: BY });
      const next = await addLandlord(scope, {
        ...writing,
        name: 'Alex Example',
        phone: drama(),
        kind: 'manager',
      });
      await setHolder(scope, next.partyId, 'successor');
      await handOffSignOff(scope, { jobId: repair.jobId, toPartyId: next.partyId, by: BY });
      return next;
    });
    await as(a, async (scope) => {
      expect(await findQuoteLinkForJob(scope, repair.jobId, successor.partyId)).not.toBeNull();
      expect(await findQuoteLinkForJob(scope, repair.jobId)).toBeNull();
      await revokeRole(scope, { partyId: successor.partyId, role: 'landlord', by: BY });
      await blockFinishedNotice(scope, {
        jobId: repair.jobId,
        recipientPartyId: successor.partyId,
        generation: 1,
        by: BY,
      });
      // The payer's access and the home come back.
      await assignRole(scope, { partyId: repair.managerId, role: 'landlord', by: BY });
      await setHolder(scope, repair.managerId, 'restored');
      expect((await repairAuthority(scope, repair.managerId, repair.jobId, 'see_evidence')).allowed).toBe(
        true,
      );
      for (const action of ['see_evidence', 'sign_off', 'approve'] as const)
        expect(await linkMayAct(scope, repair.jobId, action)).toBe(false);
      expect(await findQuoteLinkForJob(scope, repair.jobId)).toBeNull();
    });
  });
});

describe('who the desk may hand a sign-off to', () => {
  // Intent: rule L13: the desk never signs for the customer's side.
  it('refuses a desk operator, who passes authority for every repair, and a second request after one succeeded', async () => {
    const repair = await aRepair(a);
    await as(a, (scope) =>
      blockFinishedNotice(scope, { jobId: repair.jobId, recipientPartyId: repair.managerId, by: BY }),
    );
    const operator = await as(a, async (scope) => {
      const person = await addLandlord(scope, {
        ...writing,
        name: 'Dee Desk',
        phone: drama(),
        kind: 'manager',
      });
      await assignRole(scope, { partyId: person.partyId, role: 'operator', by: BY });
      return person.partyId;
    });
    await expect(
      as(a, (scope) => handOffSignOff(scope, { jobId: repair.jobId, toPartyId: operator, by: BY })),
    ).rejects.toBeInstanceOf(SignOffHandOffRefusedError);
    // The manager still holds the home, so they may be handed it; a second request finds it no longer the desk's.
    await as(a, (scope) =>
      handOffSignOff(scope, { jobId: repair.jobId, toPartyId: repair.managerId, by: BY }),
    );
    await expect(
      as(a, (scope) => handOffSignOff(scope, { jobId: repair.jobId, toPartyId: repair.managerId, by: BY })),
    ).rejects.toBeInstanceOf(SignOffHandOffRefusedError);
  });

  // Intent: the plan keeps the sign-off owned through a hand-off: back to the same person is a new transfer with its own keys.
  it('counts each hand-off as a transfer of its own, even back to the same person', async () => {
    const repair = await aRepair(a);
    const generations: number[] = [];
    for (let round = 0; round < 2; round += 1) {
      await as(a, (scope) =>
        blockFinishedNotice(scope, { jobId: repair.jobId, recipientPartyId: repair.managerId, by: BY }),
      );
      await as(a, (scope) =>
        handOffSignOff(scope, { jobId: repair.jobId, toPartyId: repair.managerId, by: BY }),
      );
      generations.push(
        await as(a, async (scope) =>
          handOffGeneration(scope, (await openRepair(scope, repair.jobId, BY)).id),
        ),
      );
    }
    expect(generations).toEqual([1, 2]);
  });
});

describe('a link made before links were checked', () => {
  // Intent: the captain's choice to hold unclear older links until they are checked or reissued.
  it('is held when its repair cannot be told from an ordinary quote, and reissued on the desk’s word', async () => {
    const repair = await aRepair(a);
    let legacyToken = '';
    const { quoteId, versionId } = await as(a, async (scope) => {
      await scope.tx
        .update(schema.jobs)
        .set({ tenantPartyId: null })
        .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, repair.jobId)));
      await appendEvent(scope, {
        type: 'job.enquiry_projected',
        actor: BY,
        subjectId: repair.jobId,
        payload: { scopeVersion: 1 },
        idempotencyKey: `test:job.enquiry_projected:${repair.jobId}:legacy`,
        jobId: repair.jobId,
      });
      const drafted = await draftTestQuote(scope, repair.jobId, [
        { title: 'Fix the sink', category: 'door_fitting', pricePence: 18_500 },
      ]);
      // A link as one made before the check existed: no classification event.
      const linkId = randomUUID();
      legacyToken = newQuoteLinkToken(scope.businessId);
      await scope.tx.insert(schema.quoteLinks).values({
        id: linkId,
        businessId: scope.businessId,
        quoteId: drafted.quoteId,
        token: legacyToken,
        createdBy: BY,
      });
      await appendEvent(scope, {
        type: 'quote.link_created',
        actor: BY,
        subjectId: linkId,
        payload: { quoteId: drafted.quoteId },
        idempotencyKey: `quote.link_created:${drafted.quoteId}`,
        jobId: repair.jobId,
      });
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
        idempotencyKey: `test:property.landlord_recorded:${repair.propertyId}:legacy`,
      });
      return { quoteId: drafted.quoteId, versionId: drafted.versionId };
    });
    expect(await as(a, (scope) => linkNeedsReview(scope, repair.jobId))).toBe(true);
    expect(await as(a, (scope) => linkMayAct(scope, repair.jobId, 'sign_off'))).toBe(false);
    // A routine call (a date change, a reply being prepared) neither checks the link nor renews it.
    const routine = await as(a, (scope) => createQuoteLink(scope, { quoteId, by: BY }));
    expect(routine.token).toBe(legacyToken);
    expect(await as(a, (scope) => linkNeedsReview(scope, repair.jobId))).toBe(true);
    // A quote sent again is no check either: the hold stays.
    expect((await as(a, (scope) => createQuoteLink(scope, { quoteId, by: BY }))).token).toBe(routine.token);
    expect(await as(a, (scope) => linkNeedsReview(scope, repair.jobId))).toBe(true);
    // Intent: the captain's choice to keep a recorded hold until the desk verifies and replaces the
    // link. The payer holding the home again does not release the unchecked token.
    await as(a, async (scope) => {
      const [job] = await scope.tx
        .select({ customer: schema.jobs.customerPartyId })
        .from(schema.jobs)
        .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, repair.jobId)));
      await scope.tx
        .update(schema.properties)
        .set({ managingPartyId: job!.customer })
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
        idempotencyKey: `test:property.landlord_recorded:${repair.propertyId}:payer-back`,
      });
    });
    expect(await as(a, (scope) => linkNeedsReview(scope, repair.jobId))).toBe(true);
    // Checking it on the desk's word replaces the token, so a copy sent earlier opens nothing.
    const reissued = await as(a, (scope) =>
      reissueHeldLink(scope, { jobId: repair.jobId, repair: true, by: BY }),
    );
    expect(reissued).not.toBeNull();
    const sent = { token: reissued! };
    expect(sent.token).not.toBe(routine.token);
    // Intent: the captain's choice to count only the delivery of the replacement. Its send keys are
    // named after it, so a success recorded for the retired token answers for nothing.
    expect(await as(a, (scope) => quoteSendIdentity(scope, quoteId, versionId))).toBe(`${versionId}:r1`);
    expect(await as(a, (scope) => linkNeedsReview(scope, repair.jobId))).toBe(false);
    expect(await as(a, (scope) => findQuoteLink(scope, routine.token))).toBeNull();
    expect((await as(a, (scope) => findQuoteLink(scope, sent.token)))?.jobId).toBe(repair.jobId);
  });
});

describe('which jobs are repairs', () => {
  const unset = (jobId: string, set: Record<string, unknown>) =>
    as(a, async (scope) => {
      await scope.tx
        .update(schema.jobs)
        .set(set)
        .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
      await appendEvent(scope, {
        type: 'job.enquiry_projected',
        actor: BY,
        subjectId: jobId,
        payload: { scopeVersion: 1 },
        idempotencyKey: `test:job.enquiry_projected:${jobId}:${randomUUID()}`,
        jobId,
      });
    });

  // Intent: the captain's choice to carry a verified address through the repair record, so that who
  // holds a home today never classifies work.
  it('counts a tenant’s repair and a verified let-home job, and not one placed only by who holds the home', async () => {
    const repair = await aRepair(a);
    expect(await as(a, (scope) => isRepairJob(scope, repair.jobId))).toBe(true);
    const guessed = await aRepair(a);
    await unset(guessed.jobId, { tenantPartyId: null });
    expect(await as(a, (scope) => isRepairJob(scope, guessed.jobId))).toBe(false);
    await as(a, (scope) => recordRepairAtIntake(scope, guessed.jobId, BY));
    expect(await as(a, (scope) => isRepairJob(scope, guessed.jobId))).toBe(true);
    // The same customer's job at a home that is not theirs, with no tenant: an ordinary quote.
    const other = await aRepair(a);
    await unset(other.jobId, { tenantPartyId: null, propertyId: a.propertyId });
    expect(await as(a, (scope) => isRepairJob(scope, other.jobId))).toBe(false);
  });

  // Chosen at review: a repair is recorded where the work is placed at a let home, not guessed later.
  it('records a let-home repair at intake and leaves an ordinary job at another’s home unrecorded', async () => {
    const mine = await aRepair(a);
    await unset(mine.jobId, { tenantPartyId: null });
    expect(await as(a, (scope) => repairRecordOf(scope, mine.jobId))).toBeNull();
    await as(a, (scope) => recordRepairAtIntake(scope, mine.jobId, BY));
    expect(await as(a, (scope) => repairRecordOf(scope, mine.jobId))).not.toBeNull();
    const other = await aRepair(a);
    await unset(other.jobId, { tenantPartyId: null, propertyId: a.propertyId });
    await as(a, (scope) => recordRepairAtIntake(scope, other.jobId, BY));
    expect(await as(a, (scope) => repairRecordOf(scope, other.jobId))).toBeNull();
  });

  // Chosen at review: only an unclear first link, on a job from before intake recorded repairs, waits for the desk.
  it.each([
    ['from before intake recorded repairs', new Date('2026-06-01T00:00:00Z'), true, true],
    ['made since intake recorded repairs', new Date('2099-01-01T00:00:00Z'), true, false],
  ])(
    'a landlord’s job with no tenant at another’s home, %s, has its first link held: %s',
    async (_name, createdAt, _started, held) => {
      await as(a, (scope) => markRepairIntakeStarted(scope, BY));
      const job = await aRepair(a);
      await unset(job.jobId, { tenantPartyId: null, propertyId: a.propertyId, createdAt });
      const link = await as(a, async (scope) => {
        const drafted = await draftTestQuote(scope, job.jobId, [
          { title: 'Fix the sink', category: 'door_fitting', pricePence: 18_500 },
        ]);
        return createQuoteLink(scope, { quoteId: drafted.quoteId, by: BY });
      });
      expect(link.payerToken === null).toBe(held);
      expect(await as(a, (scope) => linkNeedsReview(scope, job.jobId))).toBe(held);
    },
  );

  // Intent: the captain's choice to keep mere address suggestions out of the landlord's page: once
  // repairs are recorded at intake, a landlord's job made since is theirs only with its record.
  it.each([
    ['made since intake recorded repairs, with no record', new Date('2099-01-01T00:00:00Z'), false, false],
    ['made since intake recorded repairs, with its record', new Date('2099-01-01T00:00:00Z'), true, true],
    ['from before intake recorded repairs, with no record', new Date('2026-06-01T00:00:00Z'), false, true],
  ])('a landlord’s job %s is on their page: %s', async (_name, createdAt, record, onPage) => {
    await as(a, (scope) => markRepairIntakeStarted(scope, BY));
    const job = await aRepair(a);
    await unset(job.jobId, { tenantPartyId: null, createdAt });
    if (record) await as(a, (scope) => recordRepairAtIntake(scope, job.jobId, BY));
    expect((await as(a, (scope) => landlordOwnJobOf(scope, job.jobId))) !== null).toBe(onPage);
  });

  it('keeps counting a repair after its home has been handed to another manager', async () => {
    const repair = await aRepair(a);
    await unset(repair.jobId, { tenantPartyId: null });
    await as(a, (scope) => recordRepairAtIntake(scope, repair.jobId, BY));
    expect(await as(a, (scope) => isRepairJob(scope, repair.jobId))).toBe(true);
    await as(a, async (scope) => {
      await scope.tx
        .update(schema.properties)
        .set({ managingPartyId: null, ownerPartyId: null })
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
        idempotencyKey: `test:property.landlord_recorded:${repair.propertyId}:counted`,
      });
    });
    expect(await as(a, (scope) => isRepairJob(scope, repair.jobId))).toBe(true);
  });

  // Intent: the captain's choice to hold an older landlord job's first link when its home lost its
  // last holder (no tenant, no repair row), unlike an enquiry at a home nobody ever held. The first
  // link is issued through `createQuoteLink`. Catches: dropping the "once had a landlord" branch of
  // `linkNeedsReview` (the link would go to the payer).
  it('holds the first link of an older job whose home has lost its last holder', async () => {
    const repair = await aRepair(a);
    await unset(repair.jobId, { tenantPartyId: null, createdAt: new Date('2020-01-01T00:00:00Z') });
    const issued = await as(a, async (scope) => {
      const drafted = await draftTestQuote(scope, repair.jobId, [
        { title: 'Fix the sink', category: 'door_fitting', pricePence: 18_500 },
      ]);
      await scope.tx
        .update(schema.properties)
        .set({ managingPartyId: null, ownerPartyId: null })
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
        idempotencyKey: `test:property.landlord_recorded:${repair.propertyId}:released`,
      });
      return createQuoteLink(scope, { quoteId: drafted.quoteId, by: BY });
    });
    expect(issued.created).toBe(true);
    expect(issued.payerToken).toBeNull();
    expect(await as(a, (scope) => linkNeedsReview(scope, repair.jobId))).toBe(true);
  });

  // Intent: only the job's current address counts, so a repair row left after the job moved off the
  // home leaves its first link ordinary. Catches: counting a repair row without `isRepairJob`, which
  // holds a link for a home the job has left.
  it('leaves the first link ordinary when the job has since left the home its repair was opened for', async () => {
    const repair = await aRepair(a);
    await unset(repair.jobId, { tenantPartyId: null, createdAt: new Date('2020-01-01T00:00:00Z') });
    await as(a, (scope) => recordRepairAtIntake(scope, repair.jobId, BY));
    // Placed at another address that no landlord was ever recorded for.
    const otherId = randomUUID();
    await as(a, async (scope) => {
      await scope.tx.insert(schema.properties).values({
        id: otherId,
        businessId: scope.businessId,
        address: {},
        postcode: 'NG9 2ZZ',
        dedupeKey: `test:${otherId}`,
      });
      await appendEvent(scope, {
        type: 'property.created',
        actor: BY,
        subjectId: otherId,
        payload: {},
        idempotencyKey: `test:property:${otherId}`,
      });
    });
    await unset(repair.jobId, { propertyId: otherId });
    const issued = await as(a, async (scope) => {
      const drafted = await draftTestQuote(scope, repair.jobId, [
        { title: 'Fix the sink', category: 'door_fitting', pricePence: 18_500 },
      ]);
      return createQuoteLink(scope, { quoteId: drafted.quoteId, by: BY });
    });
    expect(issued.created).toBe(true);
    expect(await as(a, (scope) => linkNeedsReview(scope, repair.jobId))).toBe(false);
  });

  it('refuses a repair record written with no event', async () => {
    const repair = await aRepair(a);
    await expect(
      as(a, (scope) =>
        scope.tx.insert(schema.repairs).values({
          id: randomUUID(),
          businessId: scope.businessId,
          jobId: repair.jobId,
        }),
      ),
    ).rejects.toThrow();
  });
});

describe('a message carrying a quote link', () => {
  // Intent: the captain's choice to check the exact link and its recipient at the existing gate, for
  // any sender and each fallback.
  it('goes only with the link the job has now, and a replaced link stops at the gate', async () => {
    const repair = await aRepair(a);
    const quoteId = await as(a, async (scope) => {
      const drafted = await draftTestQuote(scope, repair.jobId, [
        { title: 'Fix the sink', category: 'door_fitting', pricePence: 18_500 },
      ]);
      return drafted.quoteId;
    });
    const first = await as(a, (scope) => createQuoteLink(scope, { quoteId, by: BY }));
    await receiveMessage(
      t.db,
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
    const reply = async (token: string) =>
      sendMessage(
        t.db,
        a,
        {
          preparedThrough: await as(a, (scope) => customerInputSequence(scope, repair.managerId)),
          sender: 'desk.human_reply',
          approver: `party:${a.parties.operator}` as const,
          toPartyId: repair.managerId,
          jobId: repair.jobId,
          body: `Your quote: https://app.example.invalid/quote/${token}`,
          idempotencyKey: `test:${randomUUID()}`,
        },
        { providers, now: () => new Date('2026-12-18T10:00:00Z') },
      );
    const before = providers.messaging.sent.length;
    expect(await reply(first.token)).toMatchObject({ outcome: 'sent' });
    // The desk hands the sign-off on and the link is replaced: a copy prepared with the old one stops.
    await as(a, (scope) => rotateJobQuoteLinks(scope, { jobId: repair.jobId, generation: 'g1', by: BY }));
    const sentBefore = providers.messaging.sent.length;
    expect(await reply(first.token)).toMatchObject({ outcome: 'failed' });
    expect(providers.messaging.sent.length).toBe(sentBefore);
    expect(sentBefore).toBeGreaterThan(before);
  });
});

describe('what a retained link may carry and what a record covers', () => {
  const queued = (jobId: string) =>
    t.admin<{ n: number }>(
      `select count(*)::int as n from queue.jobs where type = 'landlord.finished_notice' and payload->>'jobId' = $1`,
      [jobId],
    );

  // Intent: the captain's choice to check the exact link and recipient at the existing gate for any
  // plan, including a reply that names no job of its own.
  it('stops a replaced link in a reply that names no job', async () => {
    const repair = await aRepair(a);
    const quoteId = await as(a, async (scope) => {
      const drafted = await draftTestQuote(scope, repair.jobId, [
        { title: 'Fix the sink', category: 'door_fitting', pricePence: 18_500 },
      ]);
      return drafted.quoteId;
    });
    const first = await as(a, (scope) => createQuoteLink(scope, { quoteId, by: BY }));
    await receiveMessage(
      t.db,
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
    const reply = async (token: string) =>
      sendMessage(
        t.db,
        a,
        {
          preparedThrough: await as(a, (scope) => customerInputSequence(scope, repair.managerId)),
          sender: 'desk.human_reply',
          approver: `party:${a.parties.operator}` as const,
          toPartyId: repair.managerId,
          body: `Your quote: https://app.example.invalid${quoteLinkPath(token)}`,
          idempotencyKey: `test:${randomUUID()}`,
        },
        { providers, now: () => new Date('2026-12-18T10:00:00Z') },
      );
    await as(a, (scope) => rotateJobQuoteLinks(scope, { jobId: repair.jobId, generation: 'g1', by: BY }));
    const sent = providers.messaging.sent.length;
    expect(await reply(first.token)).toMatchObject({ outcome: 'failed' });
    expect(providers.messaging.sent.length).toBe(sent);
  });

  // Intent: the captain's choice to check the exact link and recipient at the gate for a message
  // whose link sits only in a template's button, which the words never show.
  it('stops a replaced link carried only in a quote template button', async () => {
    const repair = await aRepair(a);
    await as(a, (scope) =>
      writeSetting(scope, {
        key: APPROVED_TEMPLATE_SETTING,
        value: { [QUOTE_READY_TEMPLATE]: { approved: true, id: `HX${'3'.repeat(32)}` } },
        by: BY,
      }),
    );
    const quoteId = await as(a, async (scope) => {
      const drafted = await draftTestQuote(scope, repair.jobId, [
        { title: 'Fix the sink', category: 'door_fitting', pricePence: 18_500 },
      ]);
      return drafted.quoteId;
    });
    const first = await as(a, (scope) => createQuoteLink(scope, { quoteId, by: BY }));
    await receiveMessage(
      t.db,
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
    const send = async (token: string) =>
      sendMessage(
        t.db,
        a,
        {
          preparedThrough: await as(a, (scope) => customerInputSequence(scope, repair.managerId)),
          sender: 'system.quote',
          approver: systemActor('quote'),
          toPartyId: repair.managerId,
          jobId: repair.jobId,
          body: 'Your quote is ready.',
          template: {
            id: QUOTE_READY_TEMPLATE,
            variables: { '1': 'Sam', '2': 'the sink', '3': token },
          },
          idempotencyKey: `test:${randomUUID()}`,
        },
        { providers, now: () => new Date('2026-12-18T10:00:00Z') },
      );
    expect(await send(first.token)).toMatchObject({ outcome: 'sent' });
    await as(a, (scope) => rotateJobQuoteLinks(scope, { jobId: repair.jobId, generation: 'g1', by: BY }));
    const sent = providers.messaging.sent.length;
    expect(await send(first.token)).toMatchObject({ outcome: 'failed' });
    expect(providers.messaging.sent.length).toBe(sent);
  });

  // Intent: the captain's choice to check the exact link at the gate, including a text sent in place of
  // a template whose button held a link the words never show. A send records the slots its button was
  // filled from, so a later failure callback reads how the turn was sent, not the template setting as
  // it stands. Catches: leaving the slots out of the send's record.
  it('records the quote button a template was sent with, and none for plain words', async () => {
    const repair = await aRepair(a);
    await as(a, (scope) =>
      writeSetting(scope, {
        key: APPROVED_TEMPLATE_SETTING,
        value: { [QUOTE_READY_TEMPLATE]: { approved: true, id: `HX${'4'.repeat(32)}` } },
        by: BY,
      }),
    );
    const drafted = await as(a, (scope) =>
      draftTestQuote(scope, repair.jobId, [
        { title: 'Fix the sink', category: 'door_fitting', pricePence: 18_500 },
      ]),
    );
    const link = await as(a, (scope) => createQuoteLink(scope, { quoteId: drafted.quoteId, by: BY }));
    await receiveMessage(
      t.db,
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
    const send = async (words: string, template?: { id: string; variables: Record<string, string> }) =>
      sendMessage(
        t.db,
        a,
        {
          preparedThrough: await as(a, (scope) => customerInputSequence(scope, repair.managerId)),
          sender: 'desk.human_reply',
          approver: `party:${a.parties.operator}` as const,
          toPartyId: repair.managerId,
          body: words,
          ...(template ? { template } : {}),
          idempotencyKey: `test:${randomUUID()}`,
        },
        { providers, now: () => new Date('2026-12-18T10:00:00Z') },
      );
    const recordedSlots = async (turnId: string) =>
      (
        await t.admin<{ slots: string[] | null }>(
          "select payload -> 'quoteButtonSlots' as slots from events where business_id = $1 and subject_id = $2 and type = 'turn.recorded'",
          [a.businessId, turnId],
        )
      )[0]?.slots;
    const button = await send('Your quote is ready.', {
      id: QUOTE_READY_TEMPLATE,
      variables: { '1': 'Sam', '2': 'the sink', '3': link.token },
    });
    const plain = await send('Thanks, we will be in touch.');
    expect(button).toMatchObject({ outcome: 'sent' });
    expect(plain).toMatchObject({ outcome: 'sent' });
    expect(await recordedSlots((button as { turnId: string }).turnId)).toEqual(['3']);
    expect(await recordedSlots((plain as { turnId: string }).turnId)).toBeNull();
  });

  // Intent: the captain's choice to check the exact link at send and fallback: a quote template whose
  // only link is in its button, once the provider reports it failed, is followed by no text to the
  // manager, though the manager has texted us. Two layers stop it: the template's words are no approved
  // text, and the fallback's own check of the button slots; removing the second alone leaves this passing.
  it('sends no text when a quote template that carried its link only in a button later fails', async () => {
    const repair = await aRepair(a);
    await as(a, (scope) =>
      writeSetting(scope, {
        key: APPROVED_TEMPLATE_SETTING,
        value: { [QUOTE_READY_TEMPLATE]: { approved: true, id: `HX${'5'.repeat(32)}` } },
        by: BY,
      }),
    );
    const drafted = await as(a, (scope) =>
      draftTestQuote(scope, repair.jobId, [
        { title: 'Fix the sink', category: 'door_fitting', pricePence: 18_500 },
      ]),
    );
    const link = await as(a, (scope) => createQuoteLink(scope, { quoteId: drafted.quoteId, by: BY }));
    await approveOrEditQuote(t.db, a, { versionId: drafted.versionId, byPartyId: a.parties.operator });
    await receiveMessage(
      t.db,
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
    await receiveMessage(
      t.db,
      a,
      {
        channel: 'sms',
        from: repair.managerPhone,
        to: a.businessPhone,
        body: 'Hello, I manage the flat.',
        providerMessageId: `SM${randomUUID()}`,
      },
      { now: () => new Date('2026-12-18T09:30:00Z') },
    );
    const sent = await sendMessage(
      t.db,
      a,
      {
        preparedThrough: await as(a, (scope) => customerInputSequence(scope, repair.managerId)),
        sender: 'system.quote',
        approver: systemActor('quote'),
        toPartyId: repair.managerId,
        jobId: repair.jobId,
        quoteVersionId: drafted.versionId,
        body: QUOTE_READY_SMS_BODY.replace('{{1}}', 'Sam')
          .replace('{{2}}', 'the sink')
          .replace('{{3}}', 'your link'),
        template: {
          id: QUOTE_READY_TEMPLATE,
          variables: { '1': 'Sam', '2': 'the sink', '3': link.token },
        },
        idempotencyKey: `test:${randomUUID()}`,
      },
      { providers, now: () => new Date('2026-12-18T10:00:00Z') },
    );
    expect(sent).toMatchObject({ outcome: 'sent' });
    // The exact send the receipt below is bound to: the approved template to the manager, its link only in the button.
    const accepted = providers.messaging.sent.at(-1)!;
    if (accepted.channel !== 'whatsapp') throw new Error('the quote template went by ' + accepted.channel);
    expect(accepted.to).toBe(repair.managerPhone);
    expect(accepted.template?.id).toBe(`HX${'5'.repeat(32)}`);
    expect(accepted.template?.variables?.['3']).toBe(link.token);
    expect(accepted.body).not.toContain(link.token);
    const [turn] = await t.admin<{ id: string }>(
      'select delivery_id as id from turns where business_id = $1 and job_id = $2 and template_id = $3 and delivery_id is not null',
      [a.businessId, repair.jobId, `HX${'5'.repeat(32)}`],
    );
    const before = providers.messaging.sent.length;
    const mails = providers.email.sent.length;
    const reported = await deliveryReported(
      t.db,
      a,
      { deliveryId: turn!.id, status: 'failed', code: 63024 },
      { providers, now: () => new Date('2026-12-18T10:00:00Z') },
    );
    // The receipt was heard and the failure recorded, not ignored: an unknown receipt would also send nothing.
    expect(reported).toMatchObject({ outcome: 'failed', whatsappFailure: 'not_on_whatsapp' });
    const [turnNow] = await t.admin<{ status: string }>(
      'select status from turns where business_id = $1 and job_id = $2 and delivery_id = $3',
      [a.businessId, repair.jobId, turn!.id],
    );
    expect(turnNow!.status).toBe('failed');
    expect(providers.messaging.sent.length).toBe(before);
    expect(providers.email.sent.length).toBe(mails);
  });

  // Intent: a replaced token is a new credential whatever replaced it, so its sends are counted afresh.
  it('names a version’s sends after the link as it stands after any rotation', async () => {
    const repair = await aRepair(a);
    const drafted = await as(a, (scope) =>
      draftTestQuote(scope, repair.jobId, [
        { title: 'Fix the sink', category: 'door_fitting', pricePence: 18_500 },
      ]),
    );
    await as(a, (scope) => createQuoteLink(scope, { quoteId: drafted.quoteId, by: BY }));
    expect(await as(a, (scope) => quoteSendIdentity(scope, drafted.quoteId, drafted.versionId))).toBe(
      drafted.versionId,
    );
    await as(a, (scope) => rotateJobQuoteLinks(scope, { jobId: repair.jobId, generation: 'g1', by: BY }));
    expect(await as(a, (scope) => quoteSendIdentity(scope, drafted.quoteId, drafted.versionId))).toBe(
      `${drafted.versionId}:r1`,
    );
  });

  // Intent: the desk starts no finished-work notice before there is finished work.
  it('queues no finished-work notice on a hand-off before the work is finished', async () => {
    const repair = await aRepair(a);
    await as(a, async (scope) => {
      await blockFinishedNotice(scope, { jobId: repair.jobId, recipientPartyId: repair.managerId, by: BY });
      await handOffSignOff(scope, { jobId: repair.jobId, toPartyId: repair.managerId, by: BY });
    });
    expect((await queued(repair.jobId))[0]!.n).toBe(0);
  });

  it('queues it once the work is finished', async () => {
    const repair = await aRepair(a);
    await as(a, async (scope) => {
      await scope.tx
        .update(schema.jobs)
        .set({ stage: 'done' })
        .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, repair.jobId)));
      await appendEvent(scope, {
        type: 'job.stage_changed',
        actor: BY,
        subjectId: repair.jobId,
        payload: { from: 'in_progress', to: 'done' },
        idempotencyKey: `test:stage:${repair.jobId}`,
        jobId: repair.jobId,
      });
      await blockFinishedNotice(scope, { jobId: repair.jobId, recipientPartyId: repair.managerId, by: BY });
      await handOffSignOff(scope, { jobId: repair.jobId, toPartyId: repair.managerId, by: BY });
    });
    expect((await queued(repair.jobId))[0]!.n).toBe(1);
  });

  // Intent: signed L6 and the captain's choice to verify the address: a record covers the home it was
  // opened for, so work moved to another address is not that repair.
  it('stops covering a job once it is placed at another home', async () => {
    const repair = await aRepair(a);
    await as(a, async (scope) => {
      await scope.tx
        .update(schema.jobs)
        .set({ tenantPartyId: null })
        .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, repair.jobId)));
      await appendEvent(scope, {
        type: 'job.enquiry_projected',
        actor: BY,
        subjectId: repair.jobId,
        payload: { scopeVersion: 1 },
        idempotencyKey: `test:untenanted:${repair.jobId}`,
        jobId: repair.jobId,
      });
      await openRepair(scope, repair.jobId, BY);
      expect(await isRepairJob(scope, repair.jobId)).toBe(true);
      const other = await addHome(scope, {
        ...writing,
        landlordId: (
          await scope.tx
            .select({ id: schema.landlords.id })
            .from(schema.landlords)
            .where(
              and(
                eq(schema.landlords.businessId, scope.businessId),
                eq(schema.landlords.partyId, repair.managerId),
              ),
            )
        )[0]!.id,
        address: `${serial++} Other Road, Beeston, NG9 2AC`,
        tenants: [],
      });
      await scope.tx
        .update(schema.jobs)
        .set({ propertyId: other.propertyId })
        .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, repair.jobId)));
      await appendEvent(scope, {
        type: 'job.enquiry_projected',
        actor: BY,
        subjectId: repair.jobId,
        payload: { scopeVersion: 1 },
        idempotencyKey: `test:moved:${repair.jobId}`,
        jobId: repair.jobId,
      });
      expect(await isRepairJob(scope, repair.jobId)).toBe(false);
    });
  });

  // Intent: the captain's choice to finish the address corrections on the existing record: a job
  // corrected to a second let home is a repair again once verified there, on the same record.
  it('covers a job again once it is verified at a second home, on the same record', async () => {
    const repair = await aRepair(a);
    await as(a, async (scope) => {
      await scope.tx
        .update(schema.jobs)
        .set({ tenantPartyId: null })
        .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, repair.jobId)));
      await appendEvent(scope, {
        type: 'job.enquiry_projected',
        actor: BY,
        subjectId: repair.jobId,
        payload: { scopeVersion: 1 },
        idempotencyKey: `test:second-home-untenanted:${repair.jobId}`,
        jobId: repair.jobId,
      });
      const first = await openRepair(scope, repair.jobId, BY);
      const [landlord] = await scope.tx
        .select({ id: schema.landlords.id })
        .from(schema.landlords)
        .where(
          and(
            eq(schema.landlords.businessId, scope.businessId),
            eq(schema.landlords.partyId, repair.managerId),
          ),
        );
      const other = await addHome(scope, {
        ...writing,
        landlordId: landlord!.id,
        address: `${serial++} Second Road, Beeston, NG9 2AC`,
        tenants: [],
      });
      await scope.tx
        .update(schema.jobs)
        .set({ propertyId: other.propertyId })
        .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, repair.jobId)));
      await appendEvent(scope, {
        type: 'job.enquiry_projected',
        actor: BY,
        subjectId: repair.jobId,
        payload: { scopeVersion: 1 },
        idempotencyKey: `test:second-home-moved:${repair.jobId}`,
        jobId: repair.jobId,
      });
      expect(await isRepairJob(scope, repair.jobId)).toBe(false);
      // The landlord's own page follows the verified home too: a job moved to another home is not
      // theirs there until verified, whatever record the first home left.
      expect(await landlordOwnJobOf(scope, repair.jobId)).toBeNull();
      await recordRepairAtIntake(scope, repair.jobId, BY);
      expect(await isRepairJob(scope, repair.jobId)).toBe(true);
      expect(await landlordOwnJobOf(scope, repair.jobId)).not.toBeNull();
      expect((await repairRecordOf(scope, repair.jobId))?.id).toBe(first.id);
      // Verified again at the same home, nothing more is recorded.
      await recordRepairAtIntake(scope, repair.jobId, BY);
      expect(await isRepairJob(scope, repair.jobId)).toBe(true);
    });
  });

  // Intent: the captain's choice to read replacement delivery on the existing send records: the chase of
  // a landlord's price runs from the price's latest send to them, and a replacement sent to another
  // holder of the sign-off neither starts it again nor ends it.
  it('chases a landlord from the latest send to them, not from one made to the new holder', async () => {
    const repair = await aRepair(a);
    const successorPhone = drama();
    const { quoteId, versionId, successorId } = await as(a, async (scope) => {
      await scope.tx
        .update(schema.jobs)
        .set({ stage: 'quoted', tenantDays: [{ day: '2026-12-20', slot: null }] })
        .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, repair.jobId)));
      await appendEvent(scope, {
        type: 'job.enquiry_projected',
        actor: BY,
        subjectId: repair.jobId,
        payload: { scopeVersion: 1 },
        idempotencyKey: `test:chase-staged:${repair.jobId}`,
        jobId: repair.jobId,
      });
      await openRepair(scope, repair.jobId, BY);
      const drafted = await draftTestQuote(scope, repair.jobId, [
        { title: 'Fix the sink', category: 'door_fitting', pricePence: 18_500 },
      ]);
      await createQuoteLink(scope, { quoteId: drafted.quoteId, by: BY });
      const next = await addLandlord(scope, {
        ...writing,
        name: 'Alex Example',
        phone: successorPhone,
        kind: 'manager',
      });
      return { quoteId: drafted.quoteId, versionId: drafted.versionId, successorId: next.partyId };
    });
    await approveOrEditQuote(t.db, a, { versionId, byPartyId: a.parties.operator });
    const wrote = (from: string, at: string) =>
      receiveMessage(
        t.db,
        a,
        {
          channel: 'whatsapp',
          from,
          to: a.businessPhone,
          body: 'Hello.',
          providerMessageId: `SM${randomUUID()}`,
        },
        { now: () => new Date(at) },
      );
    await wrote(repair.managerPhone, '2026-12-10T09:00:00Z');
    const input = {
      providers,
      quoteId,
      versionId,
      jobId: repair.jobId,
      publicSiteOrigin: 'https://app.example.invalid',
    };
    expect(
      (await sendQuoteLinkAgain(t.db, a, { ...input, now: new Date('2026-12-10T10:00:00Z') })).outcome,
    ).toBe('sent');
    const chased = (now: string) =>
      as(a, async (scope) =>
        (
          await repairsAwaitingLandlord(scope, repair.managerId, new Date(now), {
            // The two "Hello." messages are being answered now: a reply is not a hold on the price.
            answering: (
              await scope.tx
                .select({ id: schema.turns.id })
                .from(schema.turns)
                .where(
                  and(eq(schema.turns.businessId, scope.businessId), eq(schema.turns.direction, 'inbound')),
                )
            ).map((turn) => turn.id),
          })
        ).find((row) => row.jobId === repair.jobId),
      );
    // Sent the price on the link as it stands, the landlord is being chased.
    expect((await chased('2026-12-11T10:00:00Z'))?.chased).toBe(true);
    await as(a, async (scope) => {
      await scope.tx
        .update(schema.properties)
        .set({ managingPartyId: successorId })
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
        idempotencyKey: `test:property.landlord_recorded:${repair.propertyId}:chase`,
      });
      await revokeRole(scope, { partyId: repair.managerId, role: 'landlord', by: BY });
      await blockFinishedNotice(scope, { jobId: repair.jobId, recipientPartyId: repair.managerId, by: BY });
      await handOffSignOff(scope, { jobId: repair.jobId, toPartyId: successorId, by: BY, keepHold: true });
      await rotateJobQuoteLinks(scope, { jobId: repair.jobId, generation: 'chase', by: BY });
    });
    await wrote(successorPhone, '2026-12-12T09:00:00Z');
    expect(
      (
        await sendQuoteLinkAgain(t.db, a, {
          ...input,
          toPartyId: successorId,
          now: new Date('2026-12-12T10:00:00Z'),
        })
      ).outcome,
    ).toBe('sent');
    // The current credential went to the new holder, not to the landlord who was sent the retired one.
    await as(a, async (scope) => {
      expect(await quoteLinkSentTo(scope, versionId, successorId)).toBe(true);
      expect(await quoteLinkSentTo(scope, versionId, repair.managerId)).toBe(false);
    });
    // The retired link's send is no live chase, whenever the landlord is looked at.
    expect((await chased('2026-12-11T10:00:00Z'))?.chased).toBe(false);
    expect((await chased('2026-12-13T12:00:00Z'))?.chased).toBe(false);
  });

  // Intent: the captain's choice to bind reminder timing to the send it runs from: a replacement
  // sent to the landlord gets steps of its own, and the earlier send's steps stay as they were.
  it('queues a landlord’s two reminder steps for each send to them', async () => {
    const repair = await aRepair(a);
    const versionId = randomUUID();
    const first = randomUUID();
    const second = randomUUID();
    await as(a, async (scope) => {
      for (const [turn, at] of [
        [first, '2026-12-10T09:00:00Z'],
        [second, '2026-12-12T09:00:00Z'],
      ] as const)
        await queueLandlordReminders(
          scope,
          { jobId: repair.jobId, versionId, sentAt: new Date(at), anchorTurnId: turn },
          new Date(at),
        );
    });
    const [row] = await t.admin<{ n: number }>(
      `select count(*)::int as n from queue.jobs where type = 'landlord.price_reminder' and payload->>'versionId' = $1`,
      [versionId],
    );
    expect(row!.n).toBe(4);
  });

  // Intent: the captain's choice that the desk resends a verified replacement before booking, to the
  // person who now signs the repair off, and to nobody else.
  it('sends a repair’s replacement link before booking to the new holder, not the payer', async () => {
    const repair = await aRepair(a);
    const successorPhone = drama();
    const { quoteId, versionId, successorId } = await as(a, async (scope) => {
      await scope.tx
        .update(schema.jobs)
        .set({ tenantPartyId: null })
        .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, repair.jobId)));
      await appendEvent(scope, {
        type: 'job.enquiry_projected',
        actor: BY,
        subjectId: repair.jobId,
        payload: { scopeVersion: 1 },
        idempotencyKey: `test:untenanted-resend:${repair.jobId}`,
        jobId: repair.jobId,
      });
      await openRepair(scope, repair.jobId, BY);
      const drafted = await draftTestQuote(scope, repair.jobId, [
        { title: 'Fix the sink', category: 'door_fitting', pricePence: 18_500 },
      ]);
      await createQuoteLink(scope, { quoteId: drafted.quoteId, by: BY });
      await revokeRole(scope, { partyId: repair.managerId, role: 'landlord', by: BY });
      await blockFinishedNotice(scope, { jobId: repair.jobId, recipientPartyId: repair.managerId, by: BY });
      const next = await addLandlord(scope, {
        ...writing,
        name: 'Alex Example',
        phone: successorPhone,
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
        idempotencyKey: `test:property.landlord_recorded:${repair.propertyId}:resend`,
      });
      return { quoteId: drafted.quoteId, versionId: drafted.versionId, successorId: next.partyId };
    });
    await approveOrEditQuote(t.db, a, { versionId, byPartyId: a.parties.operator });
    await as(a, async (scope) => {
      await handOffSignOff(scope, {
        jobId: repair.jobId,
        toPartyId: successorId,
        by: BY,
        keepHold: true,
      });
      await rotateJobQuoteLinks(scope, { jobId: repair.jobId, generation: 'resend', by: BY });
    });
    await receiveMessage(
      t.db,
      a,
      {
        channel: 'whatsapp',
        from: successorPhone,
        to: a.businessPhone,
        body: 'Hello, I manage the flat now.',
        providerMessageId: `SM${randomUUID()}`,
      },
      { now: () => new Date('2026-12-18T09:00:00Z') },
    );
    const input = {
      providers,
      quoteId,
      versionId,
      jobId: repair.jobId,
      publicSiteOrigin: 'https://app.example.invalid',
      now: new Date('2026-12-18T10:00:00Z'),
    };
    const before = providers.messaging.sent.length;
    // Not the payer, who no longer signs it off, and not anyone the desk did not hand it to.
    expect((await sendQuoteLinkAgain(t.db, a, { ...input, toPartyId: repair.managerId })).outcome).toBe(
      'not_sendable',
    );
    expect(providers.messaging.sent.length).toBe(before);
    expect((await sendQuoteLinkAgain(t.db, a, { ...input, toPartyId: successorId })).outcome).toBe('sent');
    const [link] = await as(a, (scope) =>
      scope.tx
        .select({ token: schema.quoteLinks.token })
        .from(schema.quoteLinks)
        .where(
          and(eq(schema.quoteLinks.businessId, scope.businessId), eq(schema.quoteLinks.quoteId, quoteId)),
        ),
    );
    const token = link!.token;
    const wires = providers.messaging.sent.slice(before);
    expect(wires.length).toBeGreaterThan(0);
    for (const wire of wires) {
      expect(wire.to.endsWith(successorPhone.slice(-9))).toBe(true);
      expect(JSON.stringify(wire)).toContain(token);
    }
  });
});
