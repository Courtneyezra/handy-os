/**
 * A landlord asks in chat for work at the home they let, and it becomes that home's repair: priced to
 * them, approved with the saved card on their plan, and the day left to their tenant, who is sent a
 * link with no price and picks it. The intent is part 3 of the approved landlord-chat plan. Wired as
 * the production worker wires the desk, over the embedded database with scripted models and fake
 * providers; everyone here is invented, on Ofcom's drama numbers.
 */
import { QUOTE_AGENT_SYSTEM, type QuoteAgentOutput } from '@handy-os/agents';
import { FakeModelClient, routerReading } from '@handy-os/agents/testing';
import { receiveMessage } from '@handy-os/comms';
import { createFakeProviders } from '@handy-os/comms/testing';
import { systemActor } from '@handy-os/contracts';
import { schema, withBusiness } from '@handy-os/db';
import { createTestDatabase, seedTestBusinesses } from '@handy-os/db/testing';
import { addHome, addLandlord, homesOf, landlordOwnJobOf } from '@handy-os/identity';
import { createFakePaymentProvider } from '@handy-os/money';
import { joinedPlan } from '@handy-os/money/testing';
import {
  approveWithSavedCard,
  pickTenantDay,
  sendTenantPickLink,
  tenantPickView,
  vetHandyman,
} from '@handy-os/orchestration';
import { addTestHandyman } from '@handy-os/orchestration/testing';
import { setQuotingSetting } from '@handy-os/quoting';
import { and, eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PRODUCTION_DESK_FLAGS, workDeskQueue, type DeskWorkerDeps } from './desk-worker';

/** Friday 4 December 2026, 10:00 in the UK. */
const NOW = new Date('2026-12-04T10:00:00Z');
const now = () => NOW;
const BY = systemActor('landlord-let-home-test');
const writing = { by: BY, createdFrom: 'staff' as const };
const LANDLORD = '+447700900651';
const TENANT = '+447700900951';
const WEB = 'https://app.handy.example.invalid';
const ASKING_AFTER = 'How much did the doors come to?';

let t: Awaited<ReturnType<typeof createTestDatabase>>;
let business: Awaited<ReturnType<typeof seedTestBusinesses>>['first'];
const providers = createFakeProviders('let-home-');
const payments = createFakePaymentProvider({ now });

beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
  await withBusiness(t.db, business, (scope) =>
    setQuotingSetting(scope, 'quoting.drafter', 'quote_agent', BY),
  );
}, 120_000);
afterAll(() => t.close());

const DRAFT: QuoteAgentOutput = {
  lines: [
    {
      line_key: null,
      description: 'Fit three customer-supplied internal doors',
      hours: 4.5,
      materials: [],
      confidence: 0.95,
      category: 'general_fixing',
      not_included: ['Supplying doors or ironmongery'],
      assumptions: ['Customer supplies all three doors'],
    },
  ],
  open_questions: [],
  scope_confident: true,
  no_catalogue_match: [],
  explanation: 'We will hang the three internal doors you have bought.',
};

/** What the lead's tools handed back, every round of every turn. */
const readBack: string[] = [];
const client = new FakeModelClient({
  router: () => routerReading(),
  specialist: (call) => {
    if (call.system.startsWith(QUOTE_AGENT_SYSTEM)) return DRAFT;
    if (call.user.startsWith('Choose the job category')) return { category: 'odd_jobs' };
    if (call.user.startsWith('Customer:'))
      return {
        lines: [
          {
            title: 'Fit three internal doors',
            category: 'general_fixing',
            qty: 3,
            detail: 'Customer supplies the doors.',
            assumptions: [],
            notIncluded: [],
          },
        ],
        missing: [],
      };
    return { error: 'not scripted' };
  },
  lead: ({ user, messages }) =>
    messages?.at(-1)?.role === 'tool_results'
      ? (readBack.push(JSON.stringify(messages.at(-1))),
        { final: { rationale: 'Scoped.', outcome: 'replied', declined: false } })
      : user.includes(ASKING_AFTER)
        ? {
            tools: [
              { name: 'read_quote', input: { quote_ref: null } },
              { name: 'send_message', input: { text: 'Here is where it stands.', template: null } },
            ],
          }
        : {
            tools: [
              {
                name: 'update_brief',
                input: {
                  category: 'odd_jobs',
                  fields: [
                    { key: 'job_type', value: 'fit internal doors', confidence: 0.95, evidence_message: 1 },
                    {
                      key: 'customer_supplies_materials',
                      value: true,
                      confidence: 0.95,
                      evidence_message: 1,
                    },
                    { key: 'door_type__1', value: 'internal', confidence: 0.95, evidence_message: 1 },
                    { key: 'existing_frames__1', value: true, confidence: 0.95, evidence_message: 1 },
                  ],
                },
              },
              { name: 'transition', input: { to_stage: 'ready' } },
              { name: 'send_message', input: { text: "Lovely. We'll get it priced up.", template: null } },
            ],
          },
});

describe("a landlord's work at the home they let", () => {
  it('goes from their message to a day their tenant picks', async () => {
    const landlord = await withBusiness(t.db, business, async (scope) => {
      const added = await addLandlord(scope, {
        ...writing,
        name: 'Robin Example',
        phone: LANDLORD,
        kind: 'landlord',
      });
      await addHome(scope, {
        ...writing,
        landlordId: added.landlordId,
        address: '14 Test Road, Beeston, NG9 2AB',
        tenants: [{ name: 'Sam Example', phone: TENANT }],
      });
      return added;
    });
    const [found] = await withBusiness(t.db, business, (scope) => homesOf(scope, landlord.partyId));
    const home = found!;
    await joinedPlan(t.db, business, {
      landlordId: landlord.landlordId,
      propertyIds: [home.propertyId],
      at: NOW,
      provider: payments,
    });
    const sam = await addTestHandyman(t.db, business, {
      skills: ['general_fixing'],
      days: [1, 2, 3, 4, 5],
      now: NOW,
      displayName: 'Sam Lowe',
    });
    await withBusiness(t.db, business, (scope) =>
      vetHandyman(scope, { partyId: sam, approved: true, insuredUntil: '2027-11-01', by: BY }, NOW),
    );

    const arrived = await receiveMessage(
      t.db,
      business,
      {
        channel: 'whatsapp',
        from: `whatsapp:${LANDLORD}`,
        to: `whatsapp:${business.businessPhone}`,
        body: 'Can you fit three internal doors at 14 Test Road? The frames are there and I have the doors.',
        providerMessageId: `SM${randomUUID().replaceAll('-', '')}`,
      },
      { now },
    );
    if (arrived.outcome !== 'recorded') throw new Error(`the message was ${arrived.outcome}`);
    const deps: DeskWorkerDeps = {
      providers,
      now: () => new Date(NOW.getTime() + 8_000),
      desk: { client },
      ...PRODUCTION_DESK_FLAGS,
      publicBaseUrl: WEB,
    };
    await workDeskQueue(t.db, business, deps);

    const [priced] = await withBusiness(t.db, business, (scope) =>
      scope.tx
        .select({
          jobId: schema.jobs.id,
          propertyId: schema.jobs.propertyId,
          tenant: schema.jobs.tenantPartyId,
          versionId: schema.quoteVersions.id,
          status: schema.quoteVersions.status,
        })
        .from(schema.jobs)
        .innerJoin(
          schema.quotes,
          and(eq(schema.quotes.businessId, schema.jobs.businessId), eq(schema.quotes.jobId, schema.jobs.id)),
        )
        .innerJoin(
          schema.quoteVersions,
          and(
            eq(schema.quoteVersions.businessId, schema.quotes.businessId),
            eq(schema.quoteVersions.quoteId, schema.quotes.id),
          ),
        )
        .where(eq(schema.jobs.customerPartyId, arrived.partyId)),
    );
    // Priced at their home, to them, with no postcode asked for and no tenant on it yet.
    expect(priced).toMatchObject({ propertyId: home.propertyId, tenant: null, status: 'approved' });
    const own = await withBusiness(t.db, business, (scope) => landlordOwnJobOf(scope, priced!.jobId));
    expect(own).not.toBeNull();

    const approved = await approveWithSavedCard(
      { db: t.db, context: business, provider: payments },
      { jobId: priced!.jobId, versionId: priced!.versionId, tenantPicks: true },
      NOW,
    );
    expect(approved).toBe('booked');
    await sendTenantPickLink(
      t.db,
      business,
      { jobId: priced!.jobId },
      { providers, now, publicSiteOrigin: WEB },
    );
    const told = providers.messaging.sent
      .filter((message) => message.to.endsWith(TENANT))
      .map((message) => message.body)
      .join('\n');
    const token = /\/pick-a-day\/([A-Za-z0-9_-]+)/.exec(told)?.[1];
    expect(told).not.toMatch(/£/);

    const view = await withBusiness(t.db, business, (scope) => tenantPickView(scope, token!, NOW));
    const other = view!.dates.find((date) => date.day !== view!.booked!.day)!;
    const picked = await withBusiness(t.db, business, (scope) =>
      pickTenantDay(scope, { token: token!, day: other.day, slot: other.slots[0]! }, NOW),
    );
    expect(picked).toBe('picked');
    const after = await withBusiness(t.db, business, (scope) => tenantPickView(scope, token!, NOW));
    expect(after).toMatchObject({ state: 'booked', booked: { day: other.day } });

    // The tenant is on the job for the visit, and the landlord asking about their own booked work is
    // still read their own price.
    const asked = await receiveMessage(
      t.db,
      business,
      {
        channel: 'whatsapp',
        from: `whatsapp:${LANDLORD}`,
        to: `whatsapp:${business.businessPhone}`,
        body: ASKING_AFTER,
        providerMessageId: `SM${randomUUID().replaceAll('-', '')}`,
      },
      { now },
    );
    if (asked.outcome !== 'recorded') throw new Error(`the message was ${asked.outcome}`);
    await workDeskQueue(t.db, business, deps);
    expect(readBack.join('\n')).toContain('paymentSentence');
  }, 120_000);
});
