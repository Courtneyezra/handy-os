/**
 * Work agreed outside the app, put into a handyman's jobs as already accepted:
 *
 *   placeVisit        move a paid visit to a chosen day (today and beside a full-day job included)
 *                     and give it to a named handyman
 *   recordOfflineJob  a job taken by phone or in person, booked with no quote
 *
 * Neither asks the diary whether the day fits, because the day has already been agreed, and neither
 * says anything to the customer unless asked. Both are rows and events in the caller's one
 * transaction. Driven by the operator program (apps/api `operator-commands.ts`, proved by
 * job-move.test.ts).
 */
import { randomUUID } from 'node:crypto';
import { type Actor, type DiarySlot, type JobStage } from '@handy-os/contracts';
import { appendEvent, enqueueJob, schema, type BusinessScope } from '@handy-os/db';
import { transitionJobStage } from '@handy-os/desk';
import { createParty, lockProperties, serviceDedupeKey } from '@handy-os/identity';
import { loadCheckout } from '@handy-os/money';
import { loadQuoteVersion } from '@handy-os/quoting';
import { loadJobBooking, placeBooking, ukDay } from '@handy-os/scheduling';
import type { TypedAddress } from '@handy-os/domain';
import { and, eq, inArray, sql } from 'drizzle-orm';
import {
  assignLead,
  giftTask,
  isJobOpen,
  isTreeJob,
  liveLead,
  lockJobRow,
  releaseLead,
  stillToSchedule,
  mayBePlacedOnTreeWork,
} from './assignments';
import { setClaim } from './picks';
import { insideTenantWindow, openChosenTenantPicks } from './tenant-picks';

const { bookings, jobClaims, jobs, objectives, parties, properties } = schema;

const PLACEABLE: readonly JobStage[] = ['accepted', 'scheduled', 'in_progress'];

export type PlacementRefusal =
  | 'past_day'
  | 'job_over'
  | 'not_booked'
  | 'started'
  | 'night_visit'
  | 'already_recorded'
  | 'not_tree_team'
  | 'tenant_window';

export class OperatorPlacementError extends Error {
  constructor(readonly reason: PlacementRefusal) {
    super(reason);
    this.name = 'OperatorPlacementError';
  }
}

export interface VisitPlacement {
  jobId: string;
  contractorPartyId: string;
  day: string;
  /** The part of the day; the visit's own when not given. */
  slot?: DiarySlot;
  by: Actor;
  tellCustomer: boolean;
}

export interface PlacedVisit {
  bookingId: string;
  /** What the visit was before, null where the job had no place at all. */
  before: { day: string; slot: DiarySlot; contractorPartyId: string | null } | null;
  slot: DiarySlot;
  changed: boolean;
  /** Whether a message to the customer was queued. */
  told: boolean;
}

/**
 * Move a job's paid visit to `day` and make the handyman its lead, as if they had accepted it. Works
 * on a booked visit (also one waiting on the Feed for another handyman, given back before or after its
 * work began) and on a paid job whose day is only held. The handyman holding it before is released
 * with no penalty.
 */
export async function placeVisit(
  scope: BusinessScope,
  input: VisitPlacement,
  now: Date = new Date(),
): Promise<PlacedVisit> {
  const { contractorPartyId, day, by } = input;
  if (day < ukDay(now)) throw new OperatorPlacementError('past_day');
  const job = await lockJobRow(scope, input.jobId);
  // A job in progress was given back after its work began (`dropClaim`); one whose handyman has
  // tapped since is refused below as started.
  if (!isJobOpen(job) || !PLACEABLE.includes(job.stage)) throw new OperatorPlacementError('job_over');
  const [step] = await scope.tx
    .select({ progressStep: jobs.progressStep })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, job.id)));
  if (step?.progressStep) throw new OperatorPlacementError('started');
  const [night] = await scope.tx
    .select({ id: schema.nightVisits.id })
    .from(schema.nightVisits)
    .where(
      and(eq(schema.nightVisits.businessId, scope.businessId), eq(schema.nightVisits.visitJobId, job.id)),
    );
  // Taken only by the handyman accepting it, which charges the landlord's card first.
  if (night) throw new OperatorPlacementError('night_visit');
  // Before any booking or lead changes: an unqualified replacement leaves the current visit alone.
  if (!(await mayBePlacedOnTreeWork(scope, job.id, contractorPartyId, now)))
    throw new OperatorPlacementError('not_tree_team');

  // A day left to the tenant keeps their window until their link is open: a nearer day is refused before anything moves.
  if (await insideTenantWindow(scope, job.id, day, now)) throw new OperatorPlacementError('tenant_window');

  const standing = await loadJobBooking(scope, job.id);
  const [claim] = await scope.tx
    .select()
    .from(jobClaims)
    .where(
      and(
        eq(jobClaims.businessId, scope.businessId),
        eq(jobClaims.jobId, job.id),
        inArray(jobClaims.status, ['open', 'claimed']),
      ),
    );
  if (standing?.status !== 'confirmed' && !claim) throw new OperatorPlacementError('not_booked');
  const was = standing
    ? {
        day: standing.firstDay,
        slot: standing.slot as DiarySlot,
        contractorPartyId: standing.status === 'confirmed' ? standing.contractorPartyId : null,
      }
    : { day: claim!.day, slot: claim!.slot, contractorPartyId: null };
  const slot = input.slot ?? was.slot;

  const lead = await liveLead(scope, job.id);
  if (lead && lead !== contractorPartyId)
    for (const assignmentId of await releaseLead(scope, job.id, by, now, 'moved'))
      await appendEvent(scope, {
        type: 'assignment.pay_released',
        actor: by,
        subjectId: assignmentId,
        payload: { jobId: job.id, reason: 'desk', penaltyPence: 0 },
        idempotencyKey: `assignment.pay_released:${assignmentId}`,
        occurredAt: now,
        jobId: job.id,
        partyId: lead,
      });

  // What the checkout paid for, so a day booked here gets the same tasks as one the app booked.
  const paid = claim?.checkoutId ? await loadCheckout(scope, claim.checkoutId) : null;
  const version = paid ? await loadQuoteVersion(scope, paid.quoteVersionId) : null;
  const placed = await placeBooking(
    scope,
    {
      jobId: job.id,
      contractorPartyId,
      day,
      slot,
      minutes: claim?.minutes ?? standing!.minutes,
      by,
      tellCustomer: input.tellCustomer,
      declinedLineKeys: (version?.lines ?? [])
        .filter((line) => line.status === 'declined')
        .map((line) => line.lineKey),
      extraTasks: paid?.welcomeGift ? [giftTask(paid.welcomeGift)] : [],
    },
    now,
  );

  const newLead = lead !== contractorPartyId;
  // A day booked here is confirmed by its own message, and a new handyman by theirs. A confirmed
  // visit that only changes day has no message.
  const told = input.tellCustomer && (placed.booked || newLead);
  // The dated confirmation names the handyman, so a booking made here sends no second message.
  if (newLead)
    await assignLead(scope, { jobId: job.id, contractorPartyId, by }, now, {
      tellCustomer: input.tellCustomer && !placed.booked,
    });
  else if (placed.changed)
    await enqueueJob(
      scope,
      {
        type: 'handyman.notify',
        payload: { jobId: job.id, contractorPartyId, kind: 'date_change', subjectId: placed.bookingId },
        dedupeKey: `handyman.date_change:${placed.bookingId}:${now.toISOString()}`,
      },
      now,
    );

  const claimStands =
    claim?.status === 'claimed' &&
    claim.contractorPartyId === contractorPartyId &&
    claim.day === day &&
    claim.slot === slot &&
    claim.bookingId === placed.bookingId;
  if (claim && !claimStands)
    await setClaim(
      scope,
      claim,
      {
        status: 'claimed',
        contractorPartyId,
        claimedAt: now,
        bookingId: placed.bookingId,
        day,
        slot,
        // The sale's own terms (flexThrough, excludedDays) stay: they record what the customer bought,
        // which the lone-pay recheck reads, and the Feed's claim keeps them the same way.
        // They have accepted it: there is no hour left to hand it back without penalty.
        handBackUntil: null,
      },
      by,
      now,
    );
  if (stillToSchedule(job.stage))
    await transitionJobStage(scope, {
      jobId: job.id,
      to: 'scheduled',
      by,
      evidence: `booking:${placed.bookingId}`,
      at: now,
    });
  // A landlord who paid for their tenant to pick the day waited for the team to hold one: the link goes now.
  if (await isTreeJob(scope, job.id)) await openChosenTenantPicks(scope, { jobId: job.id, by }, now);
  return {
    bookingId: placed.bookingId,
    before: was,
    slot,
    changed: placed.changed || newLead || (!!claim && !claimStands),
    told,
  };
}

export interface OfflineJob {
  customerName: string;
  /** E.164. Kept as an access note, never as a way to message the customer. */
  phone: string | null;
  address: TypedAddress;
  work: string;
  day: string;
  slot: DiarySlot;
  minutes: number;
  contractorPartyId: string;
  by: Actor;
}

/**
 * Record a job taken outside the app as booked and accepted: the customer, the home, the work as its
 * one task, and the visit. No quote, price or invoice. The customer is given no phone or email
 * identifier, so nothing the app does later can message them.
 */
export async function recordOfflineJob(
  scope: BusinessScope,
  input: OfflineJob,
  now: Date = new Date(),
): Promise<{ jobId: string; bookingId: string }> {
  const { work, day, slot, by, contractorPartyId } = input;
  if (day < ukDay(now)) throw new OperatorPlacementError('past_day');
  const { postcode, ...address } = input.address;
  await lockProperties(scope);
  const dedupeKey = serviceDedupeKey(postcode, address);
  const [home] = await scope.tx
    .select({ id: properties.id, accessNotes: properties.accessNotes })
    .from(properties)
    .where(and(eq(properties.businessId, scope.businessId), eq(properties.dedupeKey, dedupeKey)));
  let propertyId = home?.id;
  if (propertyId) {
    // The same command run twice must not give the handyman the visit twice.
    const [same] = await scope.tx
      .select({ id: jobs.id })
      .from(jobs)
      .innerJoin(bookings, and(eq(bookings.businessId, jobs.businessId), eq(bookings.jobId, jobs.id)))
      .innerJoin(parties, and(eq(parties.businessId, jobs.businessId), eq(parties.id, jobs.customerPartyId)))
      .where(
        and(
          eq(jobs.businessId, scope.businessId),
          eq(jobs.propertyId, propertyId),
          eq(parties.displayName, input.customerName),
          eq(bookings.firstDay, day),
          eq(bookings.status, 'confirmed'),
          sql`${jobs.scope} ->> 'summary' = ${work}`,
        ),
      );
    if (same) throw new OperatorPlacementError('already_recorded');
  }

  const phoneNote = input.phone ? `Customer's phone: ${input.phone}` : null;
  const customerPartyId = await createParty(scope, {
    displayName: input.customerName,
    createdFrom: 'staff',
    by,
  });
  if (!propertyId) {
    propertyId = randomUUID();
    await scope.tx.insert(properties).values({
      id: propertyId,
      businessId: scope.businessId,
      dedupeKey,
      postcode,
      address,
      accessNotes: phoneNote,
    });
    await appendEvent(scope, {
      type: 'property.created',
      actor: by,
      subjectId: propertyId,
      payload: {},
      idempotencyKey: `property.created:${propertyId}`,
    });
  }
  // A home the app already has keeps its notes, and gains the number the handyman needs.
  if (home && phoneNote && !home.accessNotes?.includes(phoneNote)) {
    await scope.tx
      .update(properties)
      .set({ accessNotes: [home.accessNotes, phoneNote].filter(Boolean).join('\n') })
      .where(and(eq(properties.businessId, scope.businessId), eq(properties.id, home.id)));
    await appendEvent(scope, {
      type: 'property.address_recorded',
      actor: by,
      subjectId: home.id,
      payload: {},
      idempotencyKey: `property.address_recorded:${home.id}:offline:${now.toISOString()}`,
    });
  }
  const objectiveId = randomUUID();
  const title = work.slice(0, 120);
  await scope.tx.insert(objectives).values({
    id: objectiveId,
    businessId: scope.businessId,
    title,
    propertyId,
    requestedByPartyId: customerPartyId,
  });
  await appendEvent(scope, {
    type: 'objective.created',
    actor: by,
    subjectId: objectiveId,
    payload: {},
    idempotencyKey: `objective.created:${objectiveId}`,
    partyId: customerPartyId,
  });
  const jobId = randomUUID();
  await scope.tx.insert(jobs).values({
    id: jobId,
    businessId: scope.businessId,
    objectiveId,
    customerPartyId,
    propertyId,
    scope: { summary: work, offline: true },
  });
  await appendEvent(scope, {
    type: 'job.created',
    actor: by,
    subjectId: jobId,
    payload: { objectiveId, stage: 'enquiry' },
    idempotencyKey: `job.created:${jobId}`,
    jobId,
    partyId: customerPartyId,
  });
  const { bookingId } = await placeBooking(
    scope,
    {
      jobId,
      contractorPartyId,
      day,
      slot,
      minutes: input.minutes,
      by,
      tellCustomer: false,
      extraTasks: [{ key: `offline:${jobId}`, title, minutes: input.minutes }],
    },
    now,
  );
  await transitionJobStage(scope, {
    jobId,
    to: 'scheduled',
    by,
    evidence: `booking:${bookingId}`,
    at: now,
  });
  await assignLead(scope, { jobId, contractorPartyId, by }, now, { tellCustomer: false });
  return { jobId, bookingId };
}
