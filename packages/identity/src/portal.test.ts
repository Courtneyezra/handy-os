/**
 * A homeowner keeping a paid job in Handy Home. Intent: the approved homeowner-portal plan: one tap on
 * the booked page records the account with its event, gives the customer role (never assigned before),
 * and issues a 30-day private link with no password; a landlord, a tenant's repair and an unpaid job
 * are never kept this way; leaving ends the link and the role; and the account belongs to its
 * business alone. Invented people on Ofcom's drama numbers, an embedded Postgres.
 */
import { partyActor, systemActor, type JobStage } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness, type BusinessScope } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addLandlord, LANDLORD_LINK_DAYS } from './homes';
import { partyForTypedPhone } from './parties';
import {
  keepJobInPortal,
  issuePortalLink,
  issuePortalLinkUnlessRecent,
  leavePortal,
  portalAccountOfParty,
  portalAccountWithPhone,
  portalLinkPrincipal,
  portalOfLink,
  portalStandingOfJob,
  PortalRefusedError,
  restorePortalLink,
} from './portal';
import {
  clearDoorNotesWrittenBy,
  customerDoorNotes,
  jobDoorNotes,
  setAccessNotes,
  setCustomerDoorNotes,
  setJobDoorNotes,
} from './notes';
import { loadPrincipal } from './roles';

const by = systemActor('test');
const NOW = new Date('2026-10-20T10:00:00Z');
const DAY = 86_400_000;

let t: TestDatabase;
let seeded: SeededBusinesses;
let first: SeededBusiness;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  first = seeded.first;
});
afterAll(() => t.close());

/** A customer with one job at their home, at the stage given. */
async function aJob(
  scope: BusinessScope,
  n: string,
  stage: JobStage = 'accepted',
  options: { tenantPartyId?: string } = {},
) {
  const { partyId } = await partyForTypedPhone(scope, {
    phone: `+447700900${n}`,
    name: `Marguerite Holloway${n}`,
    createdFrom: 'staff',
    by,
  });
  const propertyId = randomUUID();
  await scope.tx.insert(schema.properties).values({
    id: propertyId,
    businessId: scope.businessId,
    address: { line1: `${n} Test Street`, town: 'Nottingham' },
    postcode: 'NG1 1AA',
    dedupeKey: `portal-${n}-${propertyId}`,
    ownerPartyId: partyId,
  });
  await appendEvent(scope, {
    type: 'property.created',
    actor: by,
    subjectId: propertyId,
    payload: {},
    idempotencyKey: `property.created:${propertyId}`,
  });
  const objectiveId = randomUUID();
  await scope.tx.insert(schema.objectives).values({
    id: objectiveId,
    businessId: scope.businessId,
    title: 'Fix the dripping kitchen tap',
    requestedByPartyId: partyId,
    propertyId,
  });
  await appendEvent(scope, {
    type: 'objective.created',
    actor: by,
    subjectId: objectiveId,
    payload: {},
    idempotencyKey: `objective.created:${objectiveId}`,
  });
  const jobId = randomUUID();
  await scope.tx.insert(schema.jobs).values({
    id: jobId,
    businessId: scope.businessId,
    objectiveId,
    propertyId,
    customerPartyId: partyId,
    stage,
    ...(options.tenantPartyId ? { tenantPartyId: options.tenantPartyId } : {}),
  });
  await appendEvent(scope, {
    type: 'job.created',
    actor: by,
    subjectId: jobId,
    payload: { objectiveId, stage },
    idempotencyKey: `job.created:${jobId}`,
    jobId,
  });
  return { partyId, jobId };
}

const eventsOf = (scope: BusinessScope, type: string, subjectId: string) =>
  scope.tx
    .select({ id: schema.events.id })
    .from(schema.events)
    .where(
      and(
        eq(schema.events.businessId, scope.businessId),
        eq(schema.events.type, type),
        eq(schema.events.subjectId, subjectId),
      ),
    );

describe('keeping a paid job in Handy Home', () => {
  it('records the account with its event, assigns the customer role and issues a 30-day link', async () => {
    await withBusiness(t.db, first, async (scope) => {
      const { partyId, jobId } = await aJob(scope, '700');
      expect((await loadPrincipal(scope, partyId))?.roles).toEqual([]);

      const kept = await keepJobInPortal(scope, { jobId, by: partyActor(partyId), now: NOW });
      expect(kept.link!.expiresAt.getTime()).toBe(NOW.getTime() + LANDLORD_LINK_DAYS * DAY);
      expect((await portalAccountOfParty(scope, partyId))?.jobId).toBe(jobId);
      expect((await eventsOf(scope, 'portal.joined', kept.accountId)).length).toBe(1);
      expect((await loadPrincipal(scope, partyId))?.roles).toEqual(['customer']);

      // The link signs them in with the customer role alone, until it runs out.
      const signedIn = await portalLinkPrincipal(scope, kept.link!.token, NOW);
      expect(signedIn?.principal).toMatchObject({ partyId, roles: ['customer'] });
      expect(
        await portalLinkPrincipal(scope, kept.link!.token, new Date(NOW.getTime() + 31 * DAY)),
      ).toBeNull();
      expect(await portalStandingOfJob(scope, jobId, NOW)).toBe('kept');
    });
  });

  it('keeps nothing new on a second tap: one account, one link, one event', async () => {
    await withBusiness(t.db, first, async (scope) => {
      const { partyId, jobId } = await aJob(scope, '701');
      const one = await keepJobInPortal(scope, { jobId, by: partyActor(partyId), now: NOW });
      const two = await keepJobInPortal(scope, { jobId, by: partyActor(partyId), now: NOW });
      expect(two.link).toBeNull();
      expect(two.accountId).toBe(one.accountId);
      expect((await eventsOf(scope, 'portal.joined', one.accountId)).length).toBe(1);
      expect(await portalOfLink(scope, one.link!.token, NOW)).not.toBeNull();
    });
  });

  it.each<[string, JobStage]>([
    ['not_paid', 'quoted'],
    ['not_paid', 'enquiry'],
    ['not_paid', 'cancelled'],
  ])('refuses %s for a job at %s', async (refusal, stage) => {
    await withBusiness(t.db, first, async (scope) => {
      const { partyId, jobId } = await aJob(
        scope,
        `8${['quoted', 'enquiry', 'cancelled'].indexOf(stage)}0`,
        stage,
      );
      await expect(
        keepJobInPortal(scope, { jobId, by: partyActor(partyId), now: NOW }),
      ).rejects.toMatchObject({
        refusal,
      });
      expect(await portalStandingOfJob(scope, jobId, NOW)).toBeNull();
    });
  });

  it("is never a landlord's or a tenant's: those pages have their own doors", async () => {
    await withBusiness(t.db, first, async (scope) => {
      const landlord = await aJob(scope, '720');
      await addLandlord(scope, {
        by,
        createdFrom: 'staff',
        name: 'Marguerite Holloway720',
        phone: '+447700900720',
        kind: 'landlord',
      });
      await expect(
        keepJobInPortal(scope, { jobId: landlord.jobId, by: partyActor(landlord.partyId) }),
      ).rejects.toBeInstanceOf(PortalRefusedError);
      expect(await portalStandingOfJob(scope, landlord.jobId, NOW)).toBeNull();

      const tenant = await partyForTypedPhone(scope, {
        phone: '+447700900721',
        name: 'Odalys Brankworth121',
        createdFrom: 'staff',
        by,
      });
      const repair = await aJob(scope, '722', 'accepted', { tenantPartyId: tenant.partyId });
      await expect(
        keepJobInPortal(scope, { jobId: repair.jobId, by: partyActor(repair.partyId) }),
      ).rejects.toMatchObject({ refusal: 'not_a_homeowner' });
    });
  });
});

describe('leaving, and asking for a link by number', () => {
  it('closes the link and the role, and a later keep opens it again with a new link', async () => {
    await withBusiness(t.db, first, async (scope) => {
      const { partyId, jobId } = await aJob(scope, '730');
      const kept = await keepJobInPortal(scope, { jobId, by: partyActor(partyId), now: NOW });
      expect(await leavePortal(scope, { partyId, by: partyActor(partyId), now: NOW })).toBe(true);
      expect(await leavePortal(scope, { partyId, by: partyActor(partyId), now: NOW })).toBe(false);
      expect(await portalLinkPrincipal(scope, kept.link!.token, NOW)).toBeNull();
      expect((await loadPrincipal(scope, partyId))?.roles).toEqual([]);
      expect(await portalAccountWithPhone(scope, '+447700900730')).toBeNull();
      expect(await portalStandingOfJob(scope, jobId, NOW)).toBe('offer');

      const again = await keepJobInPortal(scope, { jobId, by: partyActor(partyId), now: NOW });
      expect(again.link!.token).not.toBe(kept.link!.token);
      expect(await portalLinkPrincipal(scope, again.link!.token, NOW)).not.toBeNull();
    });
  });

  it('finds an open account by its number only, and a new link ends the one before', async () => {
    await withBusiness(t.db, first, async (scope) => {
      const { partyId, jobId } = await aJob(scope, '740');
      expect(await portalAccountWithPhone(scope, '+447700900740')).toBeNull();
      const kept = await keepJobInPortal(scope, { jobId, by: partyActor(partyId), now: NOW });
      const found = await portalAccountWithPhone(scope, '07700 900740');
      expect(found?.accountId).toBe(kept.accountId);

      // Within the hour, nothing new is made and the first link still opens.
      const soon = new Date(NOW.getTime() + 60_000);
      expect(
        await issuePortalLinkUnlessRecent(scope, {
          accountId: found!.accountId,
          by,
          now: soon,
          minAgeMs: 3_600_000,
        }),
      ).toBeNull();
      expect(await portalOfLink(scope, kept.link!.token, soon)).not.toBeNull();

      const later = new Date(NOW.getTime() + 2 * 3_600_000);
      const fresh = await issuePortalLinkUnlessRecent(scope, {
        accountId: found!.accountId,
        by,
        now: later,
        minAgeMs: 3_600_000,
      });
      expect(fresh).not.toBeNull();
      expect(await portalOfLink(scope, kept.link!.token, later)).toBeNull();
      expect(await portalOfLink(scope, fresh!.token, later)).not.toBeNull();
    });
  });
});

describe('two businesses', () => {
  it('shows the other business nothing of an account, and its link opens nothing there', async () => {
    const kept = await withBusiness(t.db, first, async (scope) => {
      const { partyId, jobId } = await aJob(scope, '750');
      return keepJobInPortal(scope, { jobId, by: partyActor(partyId), now: NOW });
    });
    await withBusiness(t.db, seeded.second, async (scope) => {
      expect(await portalAccountOfParty(scope, kept.partyId)).toBeNull();
      expect(await portalOfLink(scope, kept.link!.token, NOW)).toBeNull();
      expect(await portalAccountWithPhone(scope, '+447700900750')).toBeNull();
      const rows = await scope.tx.select().from(schema.portalAccounts);
      expect(rows.every((row) => row.businessId === scope.businessId)).toBe(true);
    });
  });
});

describe('a link that was never delivered', () => {
  it('is offered again, and the next tap makes the link without a second join', async () => {
    await withBusiness(t.db, first, async (scope) => {
      const { partyId, jobId } = await aJob(scope, '760');
      const one = await keepJobInPortal(scope, { jobId, by: partyActor(partyId), now: NOW });
      await restorePortalLink(scope, {
        accountId: one.accountId,
        replaced: { hash: null, expiresAt: null, issuedHash: one.link!.issuedHash },
        by: by,
      });
      expect(await portalOfLink(scope, one.link!.token, NOW)).toBeNull();
      expect(await portalStandingOfJob(scope, jobId, NOW)).toBe('offer');
      const again = await keepJobInPortal(scope, { jobId, by: partyActor(partyId), now: NOW });
      expect(again.link).not.toBeNull();
      expect(await portalOfLink(scope, again.link!.token, NOW)).not.toBeNull();
      expect((await eventsOf(scope, 'portal.joined', one.accountId)).length).toBe(1);
    });
  });

  it('puts back the link it replaced, only while the new one is still the live one', async () => {
    await withBusiness(t.db, first, async (scope) => {
      const { partyId, jobId } = await aJob(scope, '761');
      const one = await keepJobInPortal(scope, { jobId, by: partyActor(partyId), now: NOW });
      const later = new Date(NOW.getTime() + 2 * 3_600_000);
      const next = await issuePortalLinkUnlessRecent(scope, {
        accountId: one.accountId,
        by,
        now: later,
        minAgeMs: 3_600_000,
      });
      await restorePortalLink(scope, { accountId: one.accountId, replaced: next!.replaced, by });
      expect(await portalOfLink(scope, one.link!.token, later)).not.toBeNull();
      expect(await portalOfLink(scope, next!.token, later)).toBeNull();
    });
  });
});

describe('the getting-in words on a home', () => {
  it('stay the customer’s after an unrelated event on the home, and are never the office’s to lose silently', async () => {
    await withBusiness(t.db, first, async (scope) => {
      const { partyId, jobId } = await aJob(scope, '770');
      const [job] = await scope.tx
        .select({ propertyId: schema.jobs.propertyId })
        .from(schema.jobs)
        .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
      const propertyId = job!.propertyId!;
      const customer = partyActor(partyId);
      await setCustomerDoorNotes(scope, { propertyId, accessNotes: 'Side gate', parkingNotes: '', customer });
      await appendEvent(scope, {
        type: 'property.created',
        actor: by,
        subjectId: propertyId,
        payload: {},
        idempotencyKey: `unrelated:${randomUUID()}`,
      });
      expect(await customerDoorNotes(scope, { propertyId, customer })).toMatchObject({
        accessNotes: 'Side gate',
      });

      // Erasing the author clears their words; the office's words are left.
      expect(await clearDoorNotesWrittenBy(scope, { propertyId, authors: [customer], by })).toBe(true);
      await setAccessNotes(scope, {
        propertyId,
        accessNotes: 'Alarm code with the office',
        parkingNotes: '',
        by,
      });
      expect(await clearDoorNotesWrittenBy(scope, { propertyId, authors: [customer], by })).toBe(false);
      expect(await customerDoorNotes(scope, { propertyId, customer })).toBeNull();
    });
  });
});

describe('the words left for one visit', () => {
  it('stay on the job: the home is untouched, an unchanged save records nothing, and a blank clears', async () => {
    await withBusiness(t.db, first, async (scope) => {
      const { partyId, jobId } = await aJob(scope, '790');
      const customer = partyActor(partyId);
      expect(await jobDoorNotes(scope, jobId)).toBeNull();
      const noted = async () =>
        (
          await scope.tx
            .select({ id: schema.events.id })
            .from(schema.events)
            .where(
              and(
                eq(schema.events.businessId, scope.businessId),
                eq(schema.events.subjectId, jobId),
                eq(schema.events.type, 'job.access_noted'),
              ),
            )
        ).length;
      await setJobDoorNotes(scope, { jobId, accessNotes: ' Side gate ', parkingNotes: '', by: customer });
      expect(await jobDoorNotes(scope, jobId)).toEqual({ accessNotes: 'Side gate', parkingNotes: null });
      expect(await noted()).toBe(1);
      await setJobDoorNotes(scope, { jobId, accessNotes: 'Side gate', parkingNotes: '', by: customer });
      expect(await noted()).toBe(1);
      const [home] = await scope.tx
        .select({ words: schema.properties.accessNotes })
        .from(schema.jobs)
        .innerJoin(
          schema.properties,
          and(
            eq(schema.properties.businessId, schema.jobs.businessId),
            eq(schema.properties.id, schema.jobs.propertyId),
          ),
        )
        .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
      expect(home!.words).toBeNull();
      await setJobDoorNotes(scope, { jobId, accessNotes: '', parkingNotes: '', by: customer });
      expect(await jobDoorNotes(scope, jobId)).toBeNull();
    });
  });
});

describe('asking for a link again', () => {
  it('counts the attempt, not the link held: a link put back after a failed send still waits out the hour', async () => {
    await withBusiness(t.db, first, async (scope) => {
      const { partyId, jobId } = await aJob(scope, '780');
      const one = await keepJobInPortal(scope, { jobId, by: partyActor(partyId), now: NOW });
      const later = new Date(NOW.getTime() + 2 * 3_600_000);
      const next = await issuePortalLinkUnlessRecent(scope, {
        accountId: one.accountId,
        by,
        now: later,
        minAgeMs: 3_600_000,
      });
      await restorePortalLink(scope, { accountId: one.accountId, replaced: next!.replaced, by });
      const soon = new Date(later.getTime() + 60_000);
      expect(
        await issuePortalLinkUnlessRecent(scope, {
          accountId: one.accountId,
          by,
          now: soon,
          minAgeMs: 3_600_000,
        }),
      ).toBeNull();
      const afterAnHour = new Date(later.getTime() + 3_600_000);
      expect(
        await issuePortalLinkUnlessRecent(scope, {
          accountId: one.accountId,
          by,
          now: afterAnHour,
          minAgeMs: 3_600_000,
        }),
      ).not.toBeNull();
    });
  });

  it('puts nothing back when a newer link has since replaced the one that failed', async () => {
    await withBusiness(t.db, first, async (scope) => {
      const { partyId, jobId } = await aJob(scope, '781');
      const one = await keepJobInPortal(scope, { jobId, by: partyActor(partyId), now: NOW });
      const later = new Date(NOW.getTime() + 2 * 3_600_000);
      const failed = await issuePortalLinkUnlessRecent(scope, {
        accountId: one.accountId,
        by,
        now: later,
        minAgeMs: 3_600_000,
      });
      const newer = await issuePortalLink(scope, { accountId: one.accountId, by, now: later });
      await restorePortalLink(scope, { accountId: one.accountId, replaced: failed!.replaced, by });
      expect(await portalOfLink(scope, newer.token, later)).not.toBeNull();
      expect(await portalOfLink(scope, one.link!.token, later)).toBeNull();
    });
  });
});
