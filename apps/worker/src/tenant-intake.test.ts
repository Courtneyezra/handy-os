/**
 * A tenant writes in: the desk knows them as a tenant, the job is at their own home, the lead agent is
 * shown the home with what has been repaired there and told they never pay, and once they have moved
 * out they are an ordinary customer again. The intent is change 1 of the approved landlord plan
 * (homes). Wired as the production worker wires the desk, over the embedded database with scripted
 * models and fake providers; everyone here is invented, on Ofcom's drama numbers.
 */
import { FakeModelClient, routerReading } from '@handy-os/agents/testing';
import { COMMUNICATION_SYSTEM } from '@handy-os/agents';
import { receiveMessage } from '@handy-os/comms';
import { createFakeProviders, type FakeProviders } from '@handy-os/comms/testing';
import { systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { openCaseFileOf } from '@handy-os/desk';
import { addHome, addLandlord, endTenancy, partyForTypedPhone } from '@handy-os/identity';
import { addTestJob } from '@handy-os/orchestration/testing';
import { and, eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { workDeskQueue, type DeskWorkerDeps } from './desk-worker';

const by = systemActor('tenant-intake-test');
const writing = { by, createdFrom: 'staff' as const };

let t: TestDatabase;
let business: SeededBusiness;
let providers: FakeProviders;
beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
  providers = createFakeProviders();
});
afterAll(() => t.close());

let clock = new Date('2026-10-20T10:00:00Z').getTime();
const now = () => new Date(clock);
const QUIET_MS = 8_000;

/** A lead agent that asks one question each turn, whatever it reads. */
const lead = () =>
  new FakeModelClient({
    router: (call) =>
      call.system === COMMUNICATION_SYSTEM
        ? { communication: { kind: 'none', confidence: 1 } }
        : routerReading(),
    lead: ({ messages }) =>
      messages?.at(-1)?.role === 'tool_results'
        ? { final: { rationale: 'Asked one question.', outcome: 'replied', declined: false } }
        : { tools: [{ name: 'send_message', input: { text: 'Is it the kitchen tap?', template: null } }] },
  });

const worker = (client: FakeModelClient): DeskWorkerDeps => ({
  providers,
  now,
  desk: { client },
  leadAgent: true,
});

async function writesIn(phone: string, body: string, client = lead()) {
  const arrived = await receiveMessage(
    t.db,
    business,
    {
      channel: 'whatsapp',
      from: `whatsapp:${phone}`,
      to: `whatsapp:${business.businessPhone}`,
      body,
      providerMessageId: `SM${randomUUID().replaceAll('-', '')}`,
    },
    { now },
  );
  if (arrived.outcome !== 'recorded') throw new Error(`the message was ${arrived.outcome}`);
  clock += QUIET_MS;
  await workDeskQueue(t.db, business, worker(client));
  const stored = await withBusiness(t.db, business, (scope) => openCaseFileOf(scope, arrived.partyId));
  const [job] = await withBusiness(t.db, business, (scope) =>
    scope.tx
      .select({ propertyId: schema.jobs.propertyId })
      .from(schema.jobs)
      .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, stored!.jobId!))),
  );
  const shown = client.calls
    .filter((call) => call.role === 'lead')
    .map((call) => call.user)
    .join('\n');
  return { file: stored!.file, partyId: arrived.partyId, propertyId: job!.propertyId, shown };
}

/** A landlord's home with one tenant, and a repair the landlord once had done there. */
async function aTenantAt(address: string, phone: string) {
  const landlordPhone = phone.replace('9009', '9006');
  const home = await withBusiness(t.db, business, async (scope) => {
    const landlord = await addLandlord(scope, {
      ...writing,
      name: 'Robin Example',
      phone: landlordPhone,
      kind: 'landlord',
    });
    const { propertyId } = await addHome(scope, {
      ...writing,
      landlordId: landlord.landlordId,
      address,
      tenants: [{ name: 'Sam Example', phone }],
    });
    return { propertyId, landlordPartyId: landlord.partyId };
  });
  const earlier = await addTestJob(t.db, business, {
    customerPartyId: home.landlordPartyId,
    postcode: 'NG9 2AB',
    skills: ['plumbing'],
  });
  await withBusiness(t.db, business, async (scope) => {
    await scope.tx
      .update(schema.jobs)
      .set({ propertyId: home.propertyId })
      .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, earlier)));
    await appendEvent(scope, {
      type: 'job.enquiry_projected',
      actor: by,
      subjectId: earlier,
      payload: { scopeVersion: 1 },
      idempotencyKey: `test:moved:${earlier}`,
      jobId: earlier,
    });
  });
  const { partyId } = await withBusiness(t.db, business, (scope) =>
    partyForTypedPhone(scope, { ...writing, name: 'Sam Example', phone }),
  );
  return { ...home, partyId };
}

describe('a tenant at the desk', () => {
  it('is matched to their own home and its past repairs, and the agent is told they never pay', async () => {
    const phone = '+447700900901';
    const home = await aTenantAt('14 Test Road, Beeston, NG9 2AB', phone);

    const turn = await writesIn(phone, 'The kitchen tap is leaking again');

    expect(turn.partyId).toBe(home.partyId);
    expect(turn.file.parties[0]!.role).toBe('tenant');
    expect(turn.file.homes).toMatchObject([
      { address: '14 Test Road, Beeston, NG9 2AB', repairs: [{ title: 'Test job', open: true }] },
    ]);
    expect(turn.file.job.location).toBe('NG9 2AB');
    expect(turn.propertyId).toBe(home.propertyId);
    expect(turn.shown).toContain('their home: 14 Test Road, Beeston, NG9 2AB');
    expect(turn.shown).toContain('Never give them a price');
  });

  it('who has moved out is an ordinary customer again, in the conversation already open', async () => {
    const phone = '+447700900902';
    const home = await aTenantAt('16 Test Road, Beeston, NG9 2AB', phone);
    await writesIn(phone, 'The back gate will not close');
    await withBusiness(t.db, business, async (scope) => {
      const [tenancy] = await scope.tx
        .select({ id: schema.tenancies.id })
        .from(schema.tenancies)
        .where(
          and(
            eq(schema.tenancies.businessId, scope.businessId),
            eq(schema.tenancies.tenantPartyId, home.partyId),
          ),
        );
      await endTenancy(scope, { tenancyId: tenancy!.id, by });
    });
    clock += 60_000;

    const turn = await writesIn(phone, 'Any news on the gate?');

    expect(turn.file.parties[0]!.role).toBe('new_person');
    expect(turn.file.homes).toBeUndefined();
    expect(turn.shown).not.toContain('their home:');
  });
});
