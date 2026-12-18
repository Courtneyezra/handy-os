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

const { assignments, jobs, landlords, objectives, parties, partyIdentifiers, payments, properties, turns } =
  schema;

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
  return (await bookAgainSources(scope, input.partyId, [input.fromJobId])).get(input.fromJobId) ?? null;
}

/** `bookAgainSource` for several of one customer's jobs in a handful of reads: the page's list uses it. */
export async function bookAgainSources(
  scope: BusinessScope,
  partyId: string,
  fromJobIds: readonly string[],
): Promise<Map<string, BookAgainSource>> {
  const out = new Map<string, BookAgainSource>();
  if (!fromJobIds.length) return out;
  const account = await portalAccountOfParty(scope, partyId);
  if (!account || account.leftAt) return out;
  const [landlord] = await scope.tx
    .select({ id: landlords.id })
    .from(landlords)
    .where(and(eq(landlords.businessId, scope.businessId), eq(landlords.partyId, partyId)));
  if (landlord) return out;
  const found = await scope.tx
    .select({ id: jobs.id, title: objectives.title, propertyId: jobs.propertyId })
    .from(jobs)
    .innerJoin(
      objectives,
      and(eq(objectives.businessId, jobs.businessId), eq(objectives.id, jobs.objectiveId)),
    )
    .where(
      and(
        eq(jobs.businessId, scope.businessId),
        inArray(jobs.id, [...fromJobIds]),
        eq(jobs.customerPartyId, partyId),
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
  const candidates = found.filter((job) => job.propertyId);
  if (!candidates.length) return out;
  const numbers = (await addressesOfParty(scope, partyId)).filter((a) => a.kind === 'phone_e164');
  const wrote = await scope.tx
    .select({ jobId: turns.jobId, identifierId: turns.partyIdentifierId })
    .from(turns)
    .where(
      and(
        eq(turns.businessId, scope.businessId),
        inArray(
          turns.jobId,
          candidates.map((job) => job.id),
        ),
        eq(turns.direction, 'inbound'),
        inArray(turns.channel, ['whatsapp', 'sms']),
      ),
    );
  for (const job of candidates) {
    const from = wrote.filter((turn) => turn.jobId === job.id);
    const contact =
      numbers.find((a) => from.some((turn) => turn.identifierId === a.identifierId)) ??
      numbers.find((a) => a.provenOn !== null);
    if (contact) out.set(job.id, { id: job.id, title: job.title, propertyId: job.propertyId!, contact });
  }
  return out;
}

/**
 * Where a repeat's replies and quote link may go while it is spoken to its customer: the number
 * the customer first spoke from on the job (its tap, or the message that opened it), read from that turn so no second copy of the number is
 * kept on the job. `phone` is null when the number no longer resolves for the customer (erased, or
 * no longer theirs): nothing is then sent, never a guess. Null for a job that is not a repeat, and for
 * anyone but the repeat's customer: a handyman's notice about the job goes to his own number.
 */
export async function repeatContactOf(
  scope: BusinessScope,
  jobId: string,
  partyId: string,
): Promise<{ phone: string | null } | null> {
  const [job] = await scope.tx
    .select({ repeat: sql<boolean>`${jobs.scope} ? 'repeatJobId'` })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId), eq(jobs.customerPartyId, partyId)));
  if (!job?.repeat) return null;
  // The number the customer first spoke from on this job: the tap's, or the WhatsApp lead that opened it.
  const [first] = await scope.tx
    .select({
      value: partyIdentifiers.value,
      kind: partyIdentifiers.kind,
      erasedAt: partyIdentifiers.erasedAt,
    })
    .from(turns)
    .innerJoin(
      partyIdentifiers,
      and(
        eq(partyIdentifiers.businessId, turns.businessId),
        eq(partyIdentifiers.id, turns.partyIdentifierId),
      ),
    )
    .where(
      and(
        eq(turns.businessId, scope.businessId),
        eq(turns.jobId, jobId),
        eq(turns.direction, 'inbound'),
        eq(partyIdentifiers.partyId, partyId),
      ),
    )
    .orderBy(asc(turns.createdAt))
    .limit(1);
  return { phone: first && first.kind === 'phone_e164' && !first.erasedAt ? first.value : null };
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
    // The turn is about this job and no other: the desk reads it on that job, whatever else is open.
    jobId,
    body,
    deliveryId: `book-again:${jobId}`,
    at: input.now,
  });
  return { outcome: 'started', jobId, created: true };
}
