/**
 * For tests only: a stand-in for whatever tells people (it sends nothing and remembers what it was
 * asked to send; the real one is the outbound gate's adapter in @handy-os/comms), and invented
 * handymen and jobs to match. Nobody here is real.
 */
import { randomUUID } from 'node:crypto';
import { refuseProductionHost, systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness, type BusinessContext, type Database } from '@handy-os/db';
import { priceTestJob } from '@handy-os/quoting/testing';
import { assignRole } from '@handy-os/identity';
import { setStandingDay, ukDay } from '@handy-os/scheduling';
import type { LatLng } from './distance';
import { setContractorProfile } from './profiles';
import type { JobUnassignedNotice, MatchingNotifier, OfferMadeNotice } from './notifications';

export type RecordedNotice =
  ({ kind: 'offer_made' } & OfferMadeNotice) | ({ kind: 'job_unassigned' } & JobUnassignedNotice);

export interface FakeNotifier extends MatchingNotifier {
  /** Everything it was asked to send, in order, repeats included. */
  readonly notices: RecordedNotice[];
  /** What a channel that honours the idempotency key would have sent: each notice once. */
  delivered(): RecordedNotice[];
  /** Refuse the next so many notices, as a channel that is down would. */
  failNext(times: number): void;
}

export function createFakeNotifier(): FakeNotifier {
  refuseProductionHost('the fake notifier');
  const notices: RecordedNotice[] = [];
  let failing = 0;
  const take = (notice: RecordedNotice) => {
    if (failing > 0) {
      failing--;
      return Promise.reject(new Error('the channel is down'));
    }
    notices.push(notice);
    return Promise.resolve();
  };
  return {
    notices,
    delivered: () => [...new Map(notices.map((n) => [n.idempotencyKey, n])).values()],
    failNext: (times) => {
      failing = times;
    },
    offerMade: (notice) => take({ kind: 'offer_made', ...notice }),
    jobUnassigned: (notice) => take({ kind: 'job_unassigned', ...notice }),
  };
}

// ---------------------------------------------------------------- invented people and jobs

const FIXTURE = systemActor('test-fixture');

/** The middle of Nottingham. */
export const TEST_CENTRE: LatLng = { latitude: 52.9548, longitude: -1.1581 };
/** A point so many miles due north of the middle of Nottingham. */
export const milesNorth = (miles: number): LatLng => ({
  latitude: TEST_CENTRE.latitude + miles / 69.1,
  longitude: TEST_CENTRE.longitude,
});

export interface TestHandyman {
  skills: readonly string[];
  accreditations?: readonly string[];
  /** Null for a handyman nobody has placed on the map. */
  base?: LatLng | null;
  radiusMiles?: number;
  /** The business's rating of him, 1 to 5; unrated unless given. */
  rating?: number | null;
  /** The weekdays of his standing week, 09:00 to 18:00; Monday to Friday unless given. */
  days?: readonly number[];
  /** When his standing week was vouched for. */
  now: Date;
  /** His name as the business holds it; "Test Handyman" unless given. */
  displayName?: string;
}

/** An invented handyman: a party with the contractor role, a profile and a vouched standing week. */
export async function addTestHandyman(
  db: Database,
  business: BusinessContext,
  handyman: TestHandyman,
): Promise<string> {
  return withBusiness(db, business, async (scope) => {
    const partyId = randomUUID();
    await scope.tx.insert(schema.parties).values({
      id: partyId,
      businessId: scope.businessId,
      kind: 'person',
      displayName: handyman.displayName ?? 'Test Handyman',
      createdFrom: 'staff',
    });
    await appendEvent(scope, {
      type: 'party.created',
      actor: FIXTURE,
      subjectId: partyId,
      payload: { kind: 'person', createdFrom: 'staff' },
      idempotencyKey: `test:party.created:${partyId}`,
    });
    await assignRole(scope, { partyId, role: 'contractor', by: FIXTURE });
    await setContractorProfile(
      scope,
      {
        partyId,
        skills: handyman.skills,
        accreditations: handyman.accreditations,
        base: handyman.base === undefined ? TEST_CENTRE : handyman.base,
        radiusMiles: handyman.radiusMiles ?? 10,
        rating: handyman.rating ?? null,
        by: FIXTURE,
      },
      handyman.now,
    );
    for (const dayOfWeek of handyman.days ?? [1, 2, 3, 4, 5])
      await setStandingDay(
        scope,
        { partyId, dayOfWeek, startTime: '09:00', endTime: '18:00', isActive: true, by: FIXTURE },
        handyman.now,
      );
    return partyId;
  });
}

export interface TestJob {
  id?: string;
  customerPartyId: string;
  postcode?: string;
  priced?: boolean;
  skills: readonly string[];
  accreditations?: readonly string[];
  /** The work in minutes; an hour unless given. */
  minutes?: number;
  /** Null for a job whose address has not been placed. */
  location?: LatLng | null;
  /** `district` for a job placed at its postcode district's centre, not its own postcode. */
  locationSource?: 'postcode' | 'district';
}

/** An invented job: an objective, a job at a property, and one task that names what it needs. */
export async function addTestJob(db: Database, business: BusinessContext, job: TestJob): Promise<string> {
  return withBusiness(db, business, async (scope) => {
    const { tx, businessId } = scope;
    const record = (type: 'property.created' | 'objective.created', subjectId: string) =>
      appendEvent(scope, {
        type,
        actor: FIXTURE,
        subjectId,
        payload: {},
        idempotencyKey: `test:${type}:${subjectId}`,
      });
    const location = job.location === undefined ? TEST_CENTRE : job.location;

    const propertyId = randomUUID();
    await tx.insert(schema.properties).values({
      id: propertyId,
      businessId,
      address: { line1: '2 Test Street', town: 'Nottingham' },
      postcode: job.postcode,
      dedupeKey: `test-${propertyId}`,
      latitude: location?.latitude ?? null,
      longitude: location?.longitude ?? null,
      locationSource: location ? (job.locationSource ?? null) : null,
    });
    await record('property.created', propertyId);

    const objectiveId = randomUUID();
    await tx.insert(schema.objectives).values({
      id: objectiveId,
      businessId,
      title: 'Test job',
      requestedByPartyId: job.customerPartyId,
      propertyId,
    });
    await record('objective.created', objectiveId);

    const jobId = job.id ?? randomUUID();
    await tx.insert(schema.jobs).values({
      id: jobId,
      businessId,
      objectiveId,
      propertyId,
      customerPartyId: job.customerPartyId,
      stage: 'scoping',
    });
    await appendEvent(scope, {
      type: 'job.created',
      actor: FIXTURE,
      subjectId: jobId,
      payload: { objectiveId, stage: 'scoping' },
      idempotencyKey: `test:job.created:${jobId}`,
      jobId,
    });

    const taskId = randomUUID();
    await tx.insert(schema.tasks).values({
      id: taskId,
      businessId,
      jobId,
      title: 'Test task',
      requiredSkills: [...job.skills],
      requiredAccreditations: [...(job.accreditations ?? [])],
      capability: 'human',
      estimatedMinutes: job.minutes ?? 60,
    });
    await appendEvent(scope, {
      type: 'task.created',
      actor: FIXTURE,
      subjectId: taskId,
      payload: { jobId },
      idempotencyKey: `test:task.created:${taskId}`,
      jobId,
    });
    if (job.priced) await priceTestJob(scope, jobId, job.minutes ?? 60);
    return jobId;
  });
}

/**
 * Offers alerts a handyman has already had today, on other jobs that are not this test's: each a row
 * and its event, as `choosePicksAlerts` records them, so the daily cap counts them.
 */
export async function recordEarlierOfferAlerts(
  db: Database,
  business: BusinessContext,
  input: { partyId: string; onJobId: string; count: number; now: Date },
): Promise<void> {
  await withBusiness(db, business, async (scope) => {
    for (let i = 0; i < input.count; i += 1) {
      const id = randomUUID();
      const subjectId = randomUUID();
      await scope.tx.insert(schema.picksAlerts).values({
        id,
        businessId: scope.businessId,
        jobId: input.onJobId,
        contractorPartyId: input.partyId,
        kind: 'offers',
        subjectId,
        day: ukDay(input.now),
        createdAt: input.now,
      });
      await appendEvent(scope, {
        type: 'picks_alert.chosen',
        actor: FIXTURE,
        subjectId: id,
        payload: { jobId: input.onJobId, contractorPartyId: input.partyId, kind: 'offers', subjectId },
        idempotencyKey: `test:picks_alert.chosen:${id}`,
      });
    }
  });
}
