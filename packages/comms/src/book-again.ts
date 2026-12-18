/**
 * BOOK AGAIN IN ONE TAP. A customer who keeps a finished job in Your homes books it again without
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

const { assignments, jobs, objectives, parties, payments, properties } = schema;

export type BookAgainResult =
  { outcome: 'started'; jobId: string; created: boolean } | { outcome: 'refused'; reason: 'not_available' };

/** The most a new job's title may borrow from the one it repeats. */
const TITLE_MAX = 80;

/**
 * Open a repeat of `fromJobId` for `partyId`. Only a finished, paid job of theirs at a home, never a
 * tenant's repair, and only while their Your homes account is open.
 */
export async function startBookAgain(
  scope: BusinessScope,
  input: { partyId: string; fromJobId: string; note?: string; now: Date },
): Promise<BookAgainResult> {
  const refused: BookAgainResult = { outcome: 'refused', reason: 'not_available' };
  const account = await portalAccountOfParty(scope, input.partyId);
  if (!account || account.leftAt) return refused;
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
        // Paid is a recorded payment, as Your homes counts a home.
        exists(
          scope.tx
            .select({ one: payments.id })
            .from(payments)
            .where(and(eq(payments.businessId, jobs.businessId), eq(payments.jobId, jobs.id))),
        ),
      ),
    );
  if (!from?.propertyId) return refused;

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

  // The turn goes from a number of theirs, one a message proved before one somebody only typed: the
  // account's private link already vouches for who is tapping, and the desk replies on this number.
  const numbers = (await addressesOfParty(scope, input.partyId)).filter((a) => a.kind === 'phone_e164');
  const contact = numbers.find((a) => a.provenOn !== null) ?? numbers[0];
  if (!contact) return refused;

  const by: Actor = partyActor(input.partyId);
  const { jobId } = await openEnquiryJob(scope, { customerPartyId: input.partyId, by, repeatJobId: from.id });
  const [started] = await scope.tx
    .update(jobs)
    .set({ scope: { repeatJobId: from.id, [STARTED_AT_DESK]: true } })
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
    body,
    deliveryId: `book-again:${jobId}`,
    at: input.now,
  });
  return { outcome: 'started', jobId, created: true };
}
