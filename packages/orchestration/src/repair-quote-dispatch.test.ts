/**
 * A desk message carrying a repair's quote link, over a real PostgreSQL with two sessions: the
 * captain's choice that the exact link and its recipient are checked at the existing gate when the
 * message is handed to the provider, not when it was prepared. The embedded database has one
 * connection, so only this file can show a revocation on another session waiting for the send.
 * Everyone is invented, on Ofcom's drama numbers.
 */
import { customerInputSequence, receiveMessage, sendMessage } from '@handy-os/comms';
import { createFakeProviders, type FakeProviders } from '@handy-os/comms/testing';
import { quoteLinkPath, systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import {
  realPostgres,
  seedTestBusinesses,
  type RealPostgres,
  type SeededBusiness,
} from '@handy-os/db/testing';
import { addHome, addLandlord, addTenant, revokeRole } from '@handy-os/identity';
import { createQuoteLink } from '@handy-os/quoting';
import { draftTestQuote } from '@handy-os/quoting/testing';
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const BY = systemActor('repair-revocation-test');
const writing = { by: BY, createdFrom: 'staff' as const };

let pg: RealPostgres;
let a: SeededBusiness;
let providers: FakeProviders;
/** Runs while the provider holds a message, so a test can act on another session at that moment. */
let onWire: ((message: unknown) => Promise<void>) | null = null;
let serial = 400;
let phoneSerial = 400;
const drama = () => `+447700900${phoneSerial++}`;

beforeAll(async () => {
  pg = await realPostgres('repair_revocation');
  a = (await seedTestBusinesses(pg.db)).first;
  providers = createFakeProviders('', (message) => onWire?.(message));
}, 300_000);
afterAll(async () => {
  if (pg) await pg.close();
});

interface Repair {
  jobId: string;
  managerId: string;
  managerPhone: string;
  tenantId: string;
  propertyId: string;
}

const as = <T>(work: Parameters<typeof withBusiness<T>>[2]) => withBusiness(pg.db, a, work);
const told = (phone: string) => providers.messaging.sent.filter((m) => m.to.endsWith(phone.slice(-9)));

/** A manager's home with a tenant in it and a repair the tenant reported that the manager pays for. */
async function aRepair(): Promise<Repair> {
  const n = serial++;
  const managerPhone = drama();
  return as(async (scope) => {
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


/** How many sessions are waiting on a lock while running the revocation's update of a role row. */
async function roleUpdateWaiters(): Promise<number> {
  const [row] = await pg.admin<{ n: number }>(
    "select count(*)::int as n from pg_stat_activity where wait_event_type = 'Lock' and datname = current_database() and query ilike '%role_assignments%'",
  );
  return row!.n;
}

async function aReplyWithTheLink(repair: Repair) {
  const quoteId = await as(async (scope) => {
    const drafted = await draftTestQuote(scope, repair.jobId, [
      { title: 'Fix the sink', category: 'door_fitting', pricePence: 18_500 },
    ]);
    return drafted.quoteId;
  });
  const link = await as((scope) => createQuoteLink(scope, { quoteId, by: BY }));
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
  const send = async () =>
    sendMessage(
      pg.db,
      a,
      {
        preparedThrough: await as((scope) => customerInputSequence(scope, repair.managerId)),
        sender: 'desk.human_reply',
        approver: `party:${a.parties.operator}` as const,
        toPartyId: repair.managerId,
        jobId: repair.jobId,
        body: `Your quote: https://app.example.invalid${quoteLinkPath(link.token)}`,
        idempotencyKey: `test:${randomUUID()}`,
      },
      { providers, now: () => new Date('2026-12-18T10:00:00Z') },
    );
  return { send };
}

describe('a desk message carrying a repair’s quote link, on two sessions', () => {
  // Intent: the captain's choice to check the recipient and link at each send. The provider is called
  // inside the transaction that checked the link, so a revocation starting then waits for the send.
  it('makes a revocation that starts while the message is with the provider wait for it', async () => {
    const repair = await aRepair();
    const { send } = await aReplyWithTheLink(repair);
    let revoking: Promise<unknown> | null = null;
    let revoked = false;
    let waiting = 0;
    onWire = async () => {
      revoking = as((scope) =>
        revokeRole(scope, { partyId: repair.managerId, role: 'landlord', by: BY }),
      ).then(() => {
        revoked = true;
      });
      for (let i = 0; i < 100 && (await roleUpdateWaiters()) === 0; i += 1)
        await new Promise((resolve) => setTimeout(resolve, 50));
      waiting = await roleUpdateWaiters();
    };
    try {
      expect(await send()).toMatchObject({ outcome: 'sent' });
    } finally {
      onWire = null;
    }
    await revoking;
    expect(waiting).toBeGreaterThan(0);
    expect(revoked).toBe(true);
    expect(told(repair.managerPhone)).toHaveLength(1);
  });

  it('sends nothing once the revocation has committed', async () => {
    const repair = await aRepair();
    const { send } = await aReplyWithTheLink(repair);
    await as((scope) => revokeRole(scope, { partyId: repair.managerId, role: 'landlord', by: BY }));
    expect(await send()).toMatchObject({ outcome: 'failed' });
    expect(told(repair.managerPhone)).toEqual([]);
  });
});
