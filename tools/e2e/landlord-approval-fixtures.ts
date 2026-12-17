/**
 * Two of a landlord's tenants' repairs and one job of the landlord's own, priced at Handy's instant
 * price and sent to the landlord, for the price-link journey on an iPhone: invented people on Ofcom's
 * drama numbers, written through the same services the desk uses. No model is called.
 *
 * `saved` is at a home that is on the landlord's plan with a card, so its page offers Approve with
 * the saved card. `payOnly` is at a home the plan does not cover, so its page offers the pay sheet.
 * Both belong to the repair's tenant, who gave a day; the landlord's price link is the one sent.
 * `ownJob` is the landlord's own, at a third home on the plan with no tenant: its page asks the
 * landlord for the day.
 */
import { randomUUID } from 'node:crypto';
import { systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness, type Database } from '@handy-os/db';
import type { SeededBusiness } from '@handy-os/db/testing';
import { addHome, addLandlord } from '@handy-os/identity';
import { joinedPlan } from '@handy-os/money/testing';
import type { FakePaymentProvider } from '@handy-os/money';
import { postJobToFeed, vetHandyman } from '@handy-os/orchestration';
import { addTestHandyman } from '@handy-os/orchestration/testing';
import { judgeInstantPrice, recordTenantDays } from '@handy-os/quoting';
import { seedQuoteFixture } from '@handy-os/api/testing';
import { and, eq } from 'drizzle-orm';

const BY = systemActor('e2e-landlord-approval');
/**
 * Leeds: beyond the radius of every other fixture's handymen (the picks cast sits in Beeston), so the
 * nearest-handyman rule never gives these repairs' handyman another journey's job, nor another's his.
 */
const LEEDS = { latitude: 53.8008, longitude: -1.5491 };
const VETTED_ON = new Date('2026-10-01T09:00:00Z');
/**
 * Each repair has its own morning: their handyman is the only one in reach, so the first journey's
 * booking would leave the second no day to book.
 */
const TENANT_DAY = { saved: '2026-10-12', payOnly: '2026-10-13' } as const;

export type LandlordApprovalName = 'saved' | 'payOnly' | 'ownJob';
export interface LandlordApprovalFixtures {
  /** The landlord, for a login that opens their signed-in page. */
  partyId: string;
  tokens: Record<LandlordApprovalName, string>;
  jobs: Record<LandlordApprovalName, string>;
  homes: Record<LandlordApprovalName, string>;
}

export async function seedLandlordApprovalFixtures(
  db: Database,
  business: SeededBusiness,
  now: () => Date,
  provider: FakePaymentProvider,
): Promise<LandlordApprovalFixtures> {
  const handyman = await addTestHandyman(db, business, {
    skills: ['plumbing', 'shelving'],
    base: LEEDS,
    radiusMiles: 10,
    rating: 4.8,
    days: [0, 1, 2, 3, 4, 5, 6],
    now: now(),
    displayName: 'Ali Example',
  });
  await withBusiness(db, business, (scope) =>
    vetHandyman(scope, { partyId: handyman, approved: true, insuredUntil: '2027-11-01', by: BY }, VETTED_ON),
  );

  const writing = { by: BY, createdFrom: 'staff' as const, at: now() };
  const landlord = await withBusiness(db, business, (scope) =>
    addLandlord(scope, { ...writing, name: 'Robin Landlord', phone: '07700 900820', kind: 'landlord' }),
  );
  const homes = {
    saved: await withBusiness(db, business, (scope) =>
      addHome(scope, {
        ...writing,
        landlordId: landlord.landlordId,
        address: '21 Plan Road, Leeds, LS1 4AP',
        tenants: [{ name: 'Maya Tenant', phone: '07700 900821' }],
      }),
    ),
    payOnly: await withBusiness(db, business, (scope) =>
      addHome(scope, {
        ...writing,
        landlordId: landlord.landlordId,
        address: '23 Other Road, Leeds, LS1 4AP',
        tenants: [{ name: 'Tom Tenant', phone: '07700 900822' }],
      }),
    ),
    ownJob: await withBusiness(db, business, (scope) =>
      addHome(scope, {
        ...writing,
        landlordId: landlord.landlordId,
        address: '25 Own Road, Leeds, LS1 4AP',
        tenants: [],
      }),
    ),
  };
  await joinedPlan(db, business, {
    landlordId: landlord.landlordId,
    propertyIds: [homes.saved.propertyId, homes.ownJob.propertyId],
    at: now(),
    provider,
  });

  const jobs = {} as Record<LandlordApprovalName, string>;
  const tokens = {} as Record<LandlordApprovalName, string>;
  for (const name of ['saved', 'payOnly'] as const) {
    const propertyId = homes[name].propertyId;
    const tenantPartyId = await withBusiness(db, business, async (scope) => {
      const [tenancy] = await scope.tx
        .select({ party: schema.tenancies.tenantPartyId })
        .from(schema.tenancies)
        .where(
          and(eq(schema.tenancies.businessId, scope.businessId), eq(schema.tenancies.propertyId, propertyId)),
        );
      return tenancy!.party;
    });
    const fixture = await seedQuoteFixture(db, business, {
      handyman: '',
      lead: false,
      title: `Landlord approval ${name}`,
      customer: tenantPartyId,
    });
    jobs[name] = fixture.jobId;
    tokens[name] = fixture.token;
    await withBusiness(db, business, async (scope) => {
      await scope.tx
        .update(schema.properties)
        .set({ ...LEEDS, locationSource: 'postcode', postcode: 'LS1 4AP' })
        .where(and(eq(schema.properties.businessId, scope.businessId), eq(schema.properties.id, propertyId)));
      await appendEvent(scope, {
        type: 'property.address_recorded',
        actor: BY,
        subjectId: propertyId,
        payload: {},
        idempotencyKey: `e2e-landlord-approval:property:${propertyId}`,
      });
      // The repair is handed to the landlord with the tenant kept as the person to talk to, as
      // handRepairToLandlord does before a price goes; here the price is already approved.
      await scope.tx
        .update(schema.jobs)
        .set({ propertyId, customerPartyId: landlord.partyId, tenantPartyId })
        .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, fixture.jobId)));
      await appendEvent(scope, {
        type: 'job.handed_to_landlord',
        actor: BY,
        subjectId: fixture.jobId,
        payload: { landlordPartyId: landlord.partyId, tenantPartyId, propertyId },
        idempotencyKey: `e2e-landlord-approval:handed:${fixture.jobId}:${randomUUID()}`,
        jobId: fixture.jobId,
      });
      await recordTenantDays(scope, {
        jobId: fixture.jobId,
        days: [{ day: TENANT_DAY[name], slot: 'am' }],
        by: BY,
        at: now(),
      });
      await judgeInstantPrice(scope, {
        quoteId: fixture.quoteId,
        jobId: fixture.jobId,
        scopeVersion: 1,
        modelConfident: true,
        note: null,
        lineConfidences: [0.95, 0.95],
        openQuestionImpacts: [],
        by: BY,
        attemptKey: `e2e-landlord-approval:${fixture.jobId}`,
        now: now(),
      });
      await postJobToFeed(scope, fixture.jobId, now());
    });
  }

  // The landlord's own job: they asked for it, no tenant reported it, so no tenant gives a day.
  const own = await seedQuoteFixture(db, business, {
    handyman: '',
    lead: false,
    title: 'Landlord approval ownJob',
    customer: landlord.partyId,
  });
  jobs.ownJob = own.jobId;
  tokens.ownJob = own.token;
  await withBusiness(db, business, async (scope) => {
    const propertyId = homes.ownJob.propertyId;
    await scope.tx
      .update(schema.properties)
      .set({ ...LEEDS, locationSource: 'postcode', postcode: 'LS1 4AP' })
      .where(and(eq(schema.properties.businessId, scope.businessId), eq(schema.properties.id, propertyId)));
    await appendEvent(scope, {
      type: 'property.address_recorded',
      actor: BY,
      subjectId: propertyId,
      payload: {},
      idempotencyKey: `e2e-landlord-approval:property:${propertyId}`,
    });
    await scope.tx
      .update(schema.jobs)
      .set({ propertyId })
      .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, own.jobId)));
    await appendEvent(scope, {
      type: 'job.enquiry_projected',
      actor: BY,
      subjectId: own.jobId,
      payload: { scopeVersion: 1 },
      idempotencyKey: `e2e-landlord-approval:moved:${own.jobId}`,
      jobId: own.jobId,
    });
    await judgeInstantPrice(scope, {
      quoteId: own.quoteId,
      jobId: own.jobId,
      scopeVersion: 1,
      modelConfident: true,
      note: null,
      lineConfidences: [0.95, 0.95],
      openQuestionImpacts: [],
      by: BY,
      attemptKey: `e2e-landlord-approval:${own.jobId}`,
      now: now(),
    });
    await postJobToFeed(scope, own.jobId, now());
  });
  return {
    partyId: landlord.partyId,
    tokens,
    jobs,
    homes: {
      saved: homes.saved.propertyId,
      payOnly: homes.payOnly.propertyId,
      ownJob: homes.ownJob.propertyId,
    },
  };
}
