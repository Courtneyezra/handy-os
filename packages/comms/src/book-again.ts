/**
 * BOOK AGAIN IN ONE TAP. A customer who keeps a finished job in Handy Home books it again without
 * typing it out: the new enquiry is opened at the same home, marked as a repeat of that job so its day
 * is offered to the same handyman first (`holdClaimDay`), and their words reach the desk as a turn on
 * their own conversation. The desk then scopes and prices it as it prices any enquiry: nothing here
 * writes a quote, a price, a payment or a card. A homeowner has no saved card, so none is used.
 *
 * The job is marked `STARTED_AT_DESK`, as one Ben opens for someone is, so the turn joins it instead of
 * opening a second job. Asking again while the first one is still open starts nothing new.
 */
import { bookAgainMessage, partyActor, type Actor } from '@handy-os/contracts';
import { schema, appendEvent, type BusinessScope } from '@handy-os/db';
import { openEnquiryJob, STARTED_AT_DESK, titleUntitledJob } from '@handy-os/desk';
import { addressLine, addressesOfParty, customerDoorNotes, portalAccountOfParty } from '@handy-os/identity';
import { and, asc, eq, exists, inArray, isNull, notInArray, sql } from 'drizzle-orm';
import { recordInboundTurn } from './inbound';
import { ENDED_JOB_STAGES } from './live-jobs';

const { assignments, jobs, landlords, objectives, parties, payments, properties, turns } = schema;

export type BookAgainResult =
  { outcome: 'started'; jobId: string; created: boolean } | { outcome: 'refused'; reason: 'not_available' };

/** The most a new job's title may borrow from the one it repeats. */
const TITLE_MAX = 80;

/** What a repeat is made from: the finished job, and the number its replies go to. */
export interface BookAgainSource {
  id: string;
  title: string;
  propertyId: string;
  contact: Awaited<ReturnType<typeof addressesOfParty>>[number];
}

/**
 * The one test of whether a job may be booked again, read by the pages that offer the tap and by the
 * tap itself so they cannot disagree. Only a homeowner's own finished, paid job at a home, never a
 * landlord's or a tenant's repair, and only while their Handy Home account is open. Replies go to a
 * number a message of theirs has shown is theirs: the one they wrote about this job from, else one
 * proven on another message. A number only typed on a form is never one.
 */
export async function bookAgainSource(
  scope: BusinessScope,
  input: { partyId: string; fromJobId: string },
): Promise<BookAgainSource | null> {
  const account = await portalAccountOfParty(scope, input.partyId);
  if (!account || account.leftAt) return null;
  const [landlord] = await scope.tx
    .select({ id: landlords.id })
    .from(landlords)
    .where(and(eq(landlords.businessId, scope.businessId), eq(landlords.partyId, input.partyId)));
  if (landlord) return null;
  const [from] = await scope.tx
    .select({ id: jobs.id, title: objectives.title, propertyId: jobs.propertyId })
    .from(jobs)
    .innerJoin(
      objectives,
      and(eq(objectives.businessId, jobs.businessId), eq(objectives.id, jobs.objectiveId)),
    )
    .where(
      and(
        eq(jobs.businessId, scope.businessId),
        eq(jobs.id, input.fromJobId),
        eq(jobs.customerPartyId, input.partyId),
        isNull(jobs.tenantPartyId),
        inArray(jobs.stage, ['done', 'closed']),
        // Paid is a recorded payment, as Handy Home counts a home.
        exists(
          scope.tx
            .select({ one: payments.id })
            .from(payments)
            .where(and(eq(payments.businessId, jobs.businessId), eq(payments.jobId, jobs.id))),
        ),
      ),
    );
  if (!from?.propertyId) return null;
  const numbers = (await addressesOfParty(scope, input.partyId)).filter((a) => a.kind === 'phone_e164');
  const wroteFrom = await scope.tx
    .select({ identifierId: turns.partyIdentifierId })
    .from(turns)
    .where(
      and(
        eq(turns.businessId, scope.businessId),
        eq(turns.jobId, from.id),
        eq(turns.direction, 'inbound'),
        inArray(turns.channel, ['whatsapp', 'sms']),
      ),
    );
  const contact =
    numbers.find((a) => wroteFrom.some((turn) => turn.identifierId === a.identifierId)) ??
    numbers.find((a) => a.provenOn !== null);
  if (!contact) return null;
  return { id: from.id, title: from.title, propertyId: from.propertyId, contact };
}

/**
 * The one number a repeat's replies and quote link go to: the verified one it was started from. Any
 * other address of the customer, an email typed on a form included, is never sent a repeat's private
 * link. Null for a job that is not a repeat.
 */
export async function repeatContactOf(scope: BusinessScope, jobId: string): Promise<string | null> {
  const [job] = await scope.tx
    .select({ pinned: sql<string | null>`${jobs.scope} ->> 'repeatContact'` })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)));
  return job?.pinned ?? null;
}

/**
 * Open a repeat of `fromJobId` for `partyId`. One at a time for a customer: the party's row is locked
 * before the open repeat is looked for, so two taps at once make one job.
 */
export async function startBookAgain(
  scope: BusinessScope,
  input: { partyId: string; fromJobId: string; note?: string; now: Date },
): Promise<BookAgainResult> {
  const refused: BookAgainResult = { outcome: 'refused', reason: 'not_available' };
  await scope.tx
    .select({ id: parties.id })
    .from(parties)
    .where(and(eq(parties.businessId, scope.businessId), eq(parties.id, input.partyId)))
    .for('update');
  const from = await bookAgainSource(scope, input);
  if (!from) return refused;

  // A first tap already opened one that has not ended: a second tap is the same booking, not another.
  const [open] = await scope.tx
    .select({ id: jobs.id })
    .from(jobs)
    .where(
      and(
        eq(jobs.businessId, scope.businessId),
        eq(jobs.customerPartyId, input.partyId),
        notInArray(jobs.stage, [...ENDED_JOB_STAGES]),
        sql`${jobs.scope} @> ${JSON.stringify({ repeatJobId: from.id })}::jsonb`,
      ),
    )
    .orderBy(asc(jobs.createdAt))
    .limit(1);
  if (open) return { outcome: 'started', jobId: open.id, created: false };
  const contact = from.contact;

  const by: Actor = partyActor(input.partyId);
  const { jobId } = await openEnquiryJob(scope, { customerPartyId: input.partyId, by, repeatJobId: from.id });
  const [started] = await scope.tx
    .update(jobs)
    .set({ scope: { repeatJobId: from.id, repeatContact: contact.value, [STARTED_AT_DESK]: true } })
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)))
    .returning({ scopeVersion: jobs.scopeVersion });
  await appendEvent(scope, {
    type: 'job.enquiry_projected',
    actor: by,
    subjectId: jobId,
    payload: { scopeVersion: started!.scopeVersion },
    idempotencyKey: `job.enquiry_projected:${jobId}:book-again`,
    jobId,
  });
  await titleUntitledJob(scope, {
    jobId,
    title: `Again: ${from.title}`.slice(0, TITLE_MAX),
    by,
    key: 'book-again',
  });

  const [home] = await scope.tx
    .select({ address: properties.address, postcode: properties.postcode })
    .from(properties)
    .where(and(eq(properties.businessId, scope.businessId), eq(properties.id, from.propertyId)));
  const words = await customerDoorNotes(scope, { propertyId: from.propertyId, customer: by });
  const [lead] = await scope.tx
    .select({ name: parties.displayName })
    .from(assignments)
    .innerJoin(
      parties,
      and(eq(parties.businessId, assignments.businessId), eq(parties.id, assignments.contractorPartyId)),
    )
    .where(
      and(
        eq(assignments.businessId, scope.businessId),
        eq(assignments.jobId, from.id),
        eq(assignments.role, 'lead'),
        isNull(assignments.releasedAt),
      ),
    );
  const note = input.note?.trim();
  const body = [
    bookAgainMessage(from.id, lead ? lead.name.split(' ')[0]! : null) +
      (note || `the same again: ${from.title}`),
    home ? `Address: ${addressLine(home.address, home.postcode)}` : '',
    words?.accessNotes ? `Getting in: ${words.accessNotes}` : '',
    words?.parkingNotes ? `Parking: ${words.parkingNotes}` : '',
  ]
    .filter(Boolean)
    .join('\n');
  await recordInboundTurn(scope, {
    from: contact,
    channel: 'form',
    // The turn is about this job and no other: the desk reads it on that job, whatever else is open.
    jobId,
    body,
    deliveryId: `book-again:${jobId}`,
    at: input.now,
  });
  return { outcome: 'started', jobId, created: true };
}
