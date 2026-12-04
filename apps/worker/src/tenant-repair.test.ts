/**
 * A tenant reports a repair and their landlord is asked to pay for it. The intent is change 2 of the
 * approved landlord plan (tenant repairs): the price reaches only that home's landlord and waits for
 * the days the tenant is in; the tenant never sees it; a landlord who has not answered is reminded
 * after two hours and the next morning and then goes on Ben's list to ring; a landlord hears of their
 * tenant's emergency at once. Wired as the production worker wires the desk and the queue, over the
 * embedded database with scripted models and fake providers; everyone here is invented, on Ofcom's
 * drama numbers.
 */
import { FakeModelClient, routerReading } from '@handy-os/agents/testing';
import { COMMUNICATION_SYSTEM } from '@handy-os/agents';
import { receiveMessage } from '@handy-os/comms';
import { createFakeProviders, type FakeProviders } from '@handy-os/comms/testing';
import { systemActor } from '@handy-os/contracts';
import { schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { openCaseFileOf } from '@handy-os/desk';
import { addHome, addLandlord, partyForTypedPhone } from '@handy-os/identity';
import { createFakePaymentProvider } from '@handy-os/money';
import { vetHandyman } from '@handy-os/orchestration';
import { addTestHandyman } from '@handy-os/orchestration/testing';
import { setQuotingSetting, unansweredLandlordSince } from '@handy-os/quoting';
import { createFakeModel, createFakeRunner } from '@handy-os/quoting/testing';
import { and, eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { workDeskQueue, type DeskWorkerDeps } from './desk-worker';
import { deadQueueHandlers, queueHandlers } from './handlers';
import { createWorker } from './queue';
import { draftScopedQuote } from './quote-draft';

const by = systemActor('tenant-repair-test');
const writing = { by, createdFrom: 'staff' as const };
const ORIGIN = 'https://quotes.example.invalid';
const HOUR = 60 * 60_000;
const QUIET_MS = 8_000;

/** Monday 7 December 2026, 10:00 in the UK. */
const START = Date.parse('2026-12-07T10:00:00Z');
const now = () => new Date();
const goTo = (ms: number) => vi.setSystemTime(ms);
const pass = (ms: number) => goTo(Date.now() + ms);

let t: TestDatabase;
let business: SeededBusiness;
let providers: FakeProviders;
beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  goTo(START);
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
  providers = createFakeProviders();
  // A price goes by itself once there is somebody who could be booked for the work.
  const joiner = await addTestHandyman(t.db, business, { skills: ['door_fitting'], now: now() });
  await withBusiness(t.db, business, (scope) =>
    vetHandyman(scope, { partyId: joiner, approved: true, insuredUntil: '2028-01-01', by }, now()),
  );
});
afterAll(async () => {
  await t.close();
  vi.useRealTimers();
});

/** A lead agent that notes the days it is given, if any, and says one line. */
const lead = (days?: string) =>
  new FakeModelClient({
    router: (call) =>
      call.system === COMMUNICATION_SYSTEM
        ? { communication: { kind: 'none', confidence: 1 } }
        : routerReading(),
    lead: ({ messages }) =>
      messages?.at(-1)?.role === 'tool_results'
        ? { final: { rationale: 'Noted.', outcome: 'replied', declined: false } }
        : {
            tools: [
              ...(days
                ? [
                    {
                      name: 'update_brief',
                      input: {
                        category: null,
                        fields: [],
                        typed_notes: [
                          { fact: 'tenant_days', value: days, confidence: 0.95, evidence_message: 1 },
                        ],
                      },
                    },
                  ]
                : []),
              { name: 'send_message', input: { text: 'Thanks. Does it still lock?', template: null } },
            ],
          },
  });

const desk = (client: FakeModelClient): DeskWorkerDeps => ({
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
  pass(QUIET_MS);
  await workDeskQueue(t.db, business, desk(client));
  return arrived;
}

async function queuePass() {
  await createWorker({
    db: t.db,
    clock: now,
    handlers: queueHandlers({
      db: t.db,
      providers,
      comms: { providers, now },
      payments: createFakePaymentProvider(),
      webBaseUrl: ORIGIN,
    }),
    deadHandlers: deadQueueHandlers({ db: t.db }),
  }).runDue();
}

/** The clock walks to each queued job's own time, as a running worker's would, and stops at `until`. */
async function runUntil(until: Date) {
  for (;;) {
    const [due] = await t.admin<{ run_at: Date | string | null }>(
      "select min(run_at) as run_at from queue.jobs where business_id=$1 and status='pending' and run_at>$2 and run_at<=$3",
      [business.businessId, now(), until],
    );
    if (!due?.run_at) break;
    goTo(new Date(due.run_at).getTime());
    await queuePass();
  }
  goTo(Math.max(Date.now(), until.getTime()));
  await queuePass();
}

const jobOf = async (jobId: string) => {
  const [job] = await withBusiness(t.db, business, (scope) =>
    scope.tx
      .select()
      .from(schema.jobs)
      .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId))),
  );
  return job!;
};

const sentTo = (phone: string) =>
  providers.messaging.sent.filter((message) => message.to.endsWith(phone)).map((message) => message.body);

let serial = 800;
/** A landlord's home with one tenant, who has written in about the back door. */
async function aReportedRepair() {
  const n = serial++;
  const landlordPhone = `+447700900${n}`;
  const tenantPhone = `+447700900${n + 100}`;
  const address = `${n} Test Road, Beeston, NG9 2AB`;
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
      tenants: [{ name: 'Maya Example', phone: tenantPhone }],
    });
    return { propertyId, landlordPartyId: landlord.partyId };
  });
  const { partyId: tenantPartyId } = await withBusiness(t.db, business, (scope) =>
    partyForTypedPhone(scope, { ...writing, name: 'Maya Example', phone: tenantPhone }),
  );
  await writesIn(tenantPhone, "The back door won't close. It catches at the top.");
  const stored = await withBusiness(t.db, business, (scope) => openCaseFileOf(scope, tenantPartyId));
  return { ...home, address, landlordPhone, tenantPhone, tenantPartyId, jobId: stored!.jobId! };
}

const price = (jobId: string, { pence = 9_000, minutes = 60 } = {}) =>
  draftScopedQuote(
    t.db,
    business,
    { jobId, lines: [{ lineId: 'line_1', title: 'Rehang the back door', category: 'door_fitting' }] },
    {
      llm: createFakeModel({ priceFor: () => pence }),
      runner: createFakeRunner(async (call) => {
        await call('submit_build', { lines: [{ lineIndex: 0, time: { minutes, confidence: 'high' } }] });
      }),
      retryDelayMs: 0,
    },
  );

const FIGURE_OR_LINK = /£|https?:\/\//;

describe("a tenant's repair price", () => {
  it('waits for the days the tenant is in, then reaches only the landlord, who is reminded twice and then listed to ring', async () => {
    const repair = await aReportedRepair();
    await price(repair.jobId);

    expect(await jobOf(repair.jobId)).toMatchObject({
      customerPartyId: repair.landlordPartyId,
      tenantPartyId: repair.tenantPartyId,
    });
    await runUntil(new Date(Date.now() + 60_000));
    expect(sentTo(repair.landlordPhone)).toEqual([]);

    await writesIn(repair.tenantPhone, 'I am in on Thursday morning', lead('2026-12-10 am'));
    expect((await jobOf(repair.jobId)).tenantDays).toEqual([{ day: '2026-12-10', slot: 'am' }]);
    await runUntil(new Date(Date.now() + 60_000));
    const sentAt = Date.now();

    const [priced, ...more] = sentTo(repair.landlordPhone);
    expect(more).toEqual([]);
    expect(priced).toMatch(/https:\/\/quotes\.example\.invalid\/q\//);
    expect(sentTo(repair.tenantPhone).filter((body) => FIGURE_OR_LINK.test(body))).toEqual([]);

    const listed = () =>
      withBusiness(t.db, business, (scope) => unansweredLandlordSince(scope, repair.landlordPartyId, now()));
    await runUntil(new Date(sentAt + 3 * HOUR));
    expect(sentTo(repair.landlordPhone)).toHaveLength(2);
    expect(sentTo(repair.landlordPhone)[1]).toContain('waiting for your approval');
    expect(await listed()).toBeNull();
    await runUntil(new Date(sentAt + 26 * HOUR));
    expect(sentTo(repair.landlordPhone)).toHaveLength(3);
    expect(await listed()).not.toBeNull();
    expect(sentTo(repair.tenantPhone).filter((body) => FIGURE_OR_LINK.test(body))).toEqual([]);
  }, 120_000);

  it('names the home and the days to a landlord who has been in touch, and is not chased once they write back', async () => {
    goTo(Date.parse('2026-12-14T10:00:00Z'));
    const repair = await aReportedRepair();
    await writesIn(repair.landlordPhone, 'Hello, I have just added my flat');
    const before = sentTo(repair.landlordPhone).length;
    await price(repair.jobId);
    await writesIn(repair.tenantPhone, 'I am in on Thursday morning', lead('2026-12-17 am'));
    await runUntil(new Date(Date.now() + 60_000));
    const [priced, ...more] = sentTo(repair.landlordPhone).slice(before);
    expect(more).toEqual([]);
    expect(priced).toContain(`Your tenant at ${repair.address.split(',')[0]}`);
    expect(priced).toContain('Thursday 17 December 2026, morning');
    expect(priced).toContain('Arranging access and a photo report are included.');

    pass(10 * 60_000);
    await writesIn(repair.landlordPhone, 'Thanks, I will look tonight');
    const answered = sentTo(repair.landlordPhone).length;
    await runUntil(new Date(Date.now() + 30 * HOUR));

    expect(sentTo(repair.landlordPhone).slice(answered)).toEqual([]);
  }, 120_000);

  it('goes to nobody while it is big enough for Ben to check first', async () => {
    goTo(Date.parse('2027-01-11T10:00:00Z'));
    const repair = await aReportedRepair();
    await writesIn(repair.tenantPhone, 'I am in on Thursday morning', lead('2027-01-14 am'));
    // A £100 line, under the price of this work.
    await withBusiness(t.db, business, (scope) =>
      setQuotingSetting(scope, 'quoting.review_line_pence', 10_000, by),
    );
    await price(repair.jobId, { pence: 40_000, minutes: 960 });
    await runUntil(new Date(Date.now() + 60_000));

    expect(sentTo(repair.landlordPhone)).toEqual([]);
    expect(sentTo(repair.tenantPhone).filter((body) => FIGURE_OR_LINK.test(body))).toEqual([]);
  }, 120_000);
});

describe("a tenant's emergency", () => {
  it('gets the tenant the safety steps and tells that landlord at once, once a day', async () => {
    goTo(Date.parse('2027-02-08T10:00:00Z'));
    const repair = await aReportedRepair();

    await writesIn(repair.tenantPhone, 'Water is pouring through my kitchen ceiling');
    await runUntil(new Date(Date.now() + 60_000));

    expect(sentTo(repair.tenantPhone).join('\n')).toMatch(/stopcock/i);
    const told = sentTo(repair.landlordPhone);
    expect(told).toHaveLength(1);
    expect(told[0]).toContain('emergency');
    expect(told[0]).toContain('Test Road');

    pass(10 * 60_000);
    await writesIn(repair.tenantPhone, 'There is water pouring through the ceiling still');
    await runUntil(new Date(Date.now() + 60_000));
    expect(sentTo(repair.landlordPhone)).toHaveLength(1);
  }, 120_000);
});
