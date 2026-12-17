/**
 * What a signed-in homeowner reads in Your homes: their next visit, every job they pay for, and the
 * homes those jobs are at. Every read starts from the customer who is signed in: a job is theirs only
 * while they are its customer, and a home's getting-in words are shown to them only while they wrote
 * them (`customerDoorNotes`), as on the quote page.
 */
import {
  invoicePdfPath,
  partyActor,
  quotePagePath,
  type JobStage,
  type MyPortalView,
  type PortalJob,
} from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import { addressLine, customerDoorNotes } from '@handy-os/identity';
import { invoicePdfTokenOfJob } from '@handy-os/money';
import { signDocumentRead, type ObjectStore } from '@handy-os/orchestration';
import { ukDay } from '@handy-os/scheduling';
import { and, asc, desc, eq, exists, inArray, isNull, notInArray } from 'drizzle-orm';
import { absoluteObjectUrl } from '../object-url';
import { customerVisit } from '../quote-page';

const {
  bookings,
  documents,
  invoices,
  jobs,
  objectives,
  parties,
  payments,
  properties,
  quoteLinks,
  quotes,
  senderIdentities,
} = schema;

const BEFORE_PAYING = ['enquiry', 'scoping', 'chat_scoping', 'quoted'];
/** Finished jobs whose photos are signed on one read, newest first, and the photos of each: the page is read every half minute. */
const PHOTO_JOBS = 12;
const PHOTOS_PER_JOB = 6;
/** Jobs that never became work: kept in history only when something was paid for them. */
const CANCELLED = ['cancelled', 'not_serviceable'];

/**
 * The homes a customer may read and change the getting-in words of: those of jobs they are the
 * customer of and have paid to book, never a tenant's repair, a cancelled job or one still unpriced.
 * The page and the write route both ask here, so what is shown is what may be changed.
 */
export async function portalHomeIds(scope: BusinessScope, partyId: string): Promise<string[]> {
  const rows = await scope.tx
    .selectDistinct({ propertyId: jobs.propertyId })
    .from(jobs)
    .where(
      and(
        eq(jobs.businessId, scope.businessId),
        eq(jobs.customerPartyId, partyId),
        isNull(jobs.tenantPartyId),
        notInArray(jobs.stage, [...CANCELLED, ...BEFORE_PAYING]),
        // Paid is a recorded payment, not a stage the job has reached.
        exists(
          scope.tx
            .select({ one: payments.id })
            .from(payments)
            .where(and(eq(payments.businessId, jobs.businessId), eq(payments.jobId, jobs.id))),
        ),
      ),
    );
  return rows.flatMap((row) => (row.propertyId ? [row.propertyId] : []));
}

/** One of the customer's eligible homes as they read it, with the words they may change. */
export async function portalHome(
  scope: BusinessScope,
  partyId: string,
  propertyId: string,
): Promise<MyPortalView['homes'][number] | null> {
  if (!(await portalHomeIds(scope, partyId)).includes(propertyId)) return null;
  return homeOf(scope, partyId, propertyId);
}

/** The home as read, for one already known to be eligible (the page lists them once). */
async function homeOf(
  scope: BusinessScope,
  partyId: string,
  propertyId: string,
): Promise<MyPortalView['homes'][number] | null> {
  const [home] = await scope.tx
    .select({ address: properties.address, postcode: properties.postcode })
    .from(properties)
    .where(and(eq(properties.businessId, scope.businessId), eq(properties.id, propertyId)));
  if (!home) return null;
  const words = await customerDoorNotes(scope, { propertyId, customer: partyActor(partyId) });
  return {
    propertyId,
    address: addressLine(home.address, home.postcode),
    accessNotes: words?.accessNotes ?? null,
    parkingNotes: words?.parkingNotes ?? null,
    editable: words !== null,
  };
}

export async function myPortal(
  scope: BusinessScope,
  partyId: string,
  store: ObjectStore,
  requestUrl: string,
  now: Date,
): Promise<MyPortalView | null> {
  const [me] = await scope.tx
    .select({ name: parties.displayName })
    .from(parties)
    .where(and(eq(parties.businessId, scope.businessId), eq(parties.id, partyId), isNull(parties.erasedAt)));
  if (!me) return null;
  const [whatsapp] = await scope.tx
    .select({ address: senderIdentities.address })
    .from(senderIdentities)
    .where(
      and(
        eq(senderIdentities.businessId, scope.businessId),
        eq(senderIdentities.channel, 'whatsapp'),
        isNull(senderIdentities.retiredAt),
      ),
    );

  const all = await scope.tx
    .select({ job: jobs, title: objectives.title })
    .from(jobs)
    .innerJoin(
      objectives,
      and(eq(objectives.businessId, jobs.businessId), eq(objectives.id, jobs.objectiveId)),
    )
    .where(
      and(
        eq(jobs.businessId, scope.businessId),
        eq(jobs.customerPartyId, partyId),
        isNull(jobs.tenantPartyId),
        notInArray(jobs.stage, ['enquiry', 'scoping', 'chat_scoping']),
      ),
    )
    .orderBy(desc(jobs.createdAt), desc(jobs.id));
  const jobIds = all.map((row) => row.job.id);

  // One read for each kind of thing, for every job at once: the page is read every half minute.
  const paidRows = jobIds.length
    ? await scope.tx
        .select({ jobId: payments.jobId, amountPence: payments.amountPence })
        .from(payments)
        .where(and(eq(payments.businessId, scope.businessId), inArray(payments.jobId, jobIds)))
    : [];
  const paidOf = new Map<string, number>();
  for (const row of paidRows) paidOf.set(row.jobId!, (paidOf.get(row.jobId!) ?? 0) + row.amountPence);

  // A cancelled job stays in history only when it was paid for.
  const rows = all.filter(({ job }) => !CANCELLED.includes(job.stage) || (paidOf.get(job.id) ?? 0) > 0);
  const kept = rows.map(({ job }) => job.id);

  const addressRows = rows.length
    ? await scope.tx
        .select({ id: properties.id, address: properties.address, postcode: properties.postcode })
        .from(properties)
        .where(
          and(
            eq(properties.businessId, scope.businessId),
            inArray(properties.id, [
              ...new Set(rows.flatMap(({ job }) => (job.propertyId ? [job.propertyId] : []))),
            ]),
          ),
        )
    : [];
  const addressOf = new Map(addressRows.map((row) => [row.id, addressLine(row.address, row.postcode)]));

  // The booking as the job link reads it: the newest confirmed one that is not an offer on hold.
  const bookedRows = kept.length
    ? await scope.tx
        .select({
          jobId: bookings.jobId,
          day: bookings.firstDay,
          handyman: parties.displayName,
          confirmedAt: bookings.confirmedAt,
        })
        .from(bookings)
        .innerJoin(
          parties,
          and(eq(parties.businessId, bookings.businessId), eq(parties.id, bookings.contractorPartyId)),
        )
        .where(
          and(
            eq(bookings.businessId, scope.businessId),
            inArray(bookings.jobId, kept),
            eq(bookings.status, 'confirmed'),
            eq(bookings.offerHold, false),
            isNull(bookings.changeOfBookingId),
          ),
        )
        .orderBy(desc(bookings.confirmedAt))
    : [];
  const bookedOf = new Map<string, (typeof bookedRows)[number]>();
  for (const row of bookedRows) if (!bookedOf.has(row.jobId)) bookedOf.set(row.jobId, row);

  // Finished as the job's own page says it: signed off by the handyman counts, not only a closed stage.
  const isDone = (job: (typeof rows)[number]['job']) =>
    !CANCELLED.includes(job.stage) && customerVisit(job.stage as JobStage, job.progressStep) === 'done';
  const doneIds = rows.filter(({ job }) => isDone(job)).map(({ job }) => job.id);
  const finishedFiles = doneIds.length
    ? await scope.tx
        .select({
          jobId: documents.jobId,
          storageKey: documents.storageKey,
          durability: documents.durability,
        })
        .from(documents)
        .where(
          and(
            eq(documents.businessId, scope.businessId),
            inArray(documents.jobId, doneIds.slice(0, PHOTO_JOBS)),
            eq(documents.kind, 'after'),
            isNull(documents.erasedAt),
          ),
        )
        .orderBy(asc(documents.createdAt), asc(documents.id))
    : [];

  const linkRows = kept.length
    ? await scope.tx
        .select({ jobId: quotes.jobId, token: quoteLinks.token })
        .from(quoteLinks)
        .innerJoin(
          quotes,
          and(eq(quotes.businessId, quoteLinks.businessId), eq(quotes.id, quoteLinks.quoteId)),
        )
        .where(and(eq(quoteLinks.businessId, scope.businessId), inArray(quotes.jobId, kept)))
        .orderBy(asc(quoteLinks.createdAt), asc(quoteLinks.id))
    : [];
  const tokenOf = new Map<string, string>();
  for (const row of linkRows) if (row.jobId && !tokenOf.has(row.jobId)) tokenOf.set(row.jobId, row.token);
  const invoiceRows = doneIds.length
    ? await scope.tx
        .select({
          jobId: invoices.jobId,
          number: invoices.number,
          totalGrossPence: invoices.totalGrossPence,
        })
        .from(invoices)
        .where(and(eq(invoices.businessId, scope.businessId), inArray(invoices.jobId, doneIds)))
        .orderBy(desc(invoices.number))
    : [];
  const invoiceOf = new Map<string, (typeof invoiceRows)[number]>();
  for (const row of invoiceRows) if (!invoiceOf.has(row.jobId)) invoiceOf.set(row.jobId, row);

  const list: PortalJob[] = [];
  for (const { job, title } of rows) {
    const done = isDone(job);
    const cancelled = CANCELLED.includes(job.stage);
    const unpaid = BEFORE_PAYING.includes(job.stage);
    const booked = cancelled ? undefined : bookedOf.get(job.id);
    const token = tokenOf.get(job.id);
    const invoice = done ? (invoiceOf.get(job.id) ?? null) : null;
    const invoiceToken = invoice ? await invoicePdfTokenOfJob(scope, job.id) : null;
    const photos: PortalJob['photos'] = [];
    for (const file of finishedFiles.filter((f) => f.jobId === job.id).slice(0, PHOTOS_PER_JOB)) {
      const signed = await signDocumentRead(store, {
        storageKey: file.storageKey,
        durability: file.durability as 'stored' | 'local_only',
      });
      if (signed) photos.push({ url: absoluteObjectUrl(requestUrl, signed) });
    }
    list.push({
      jobId: job.id,
      title,
      address: job.propertyId ? (addressOf.get(job.propertyId) ?? null) : null,
      state: cancelled ? 'cancelled' : done ? 'done' : unpaid ? 'with_handy' : 'booked',
      day: booked?.day ?? null,
      handyman: booked?.handyman.split(' ')[0] ?? null,
      paidPence: paidOf.get(job.id) ?? 0,
      quotePath: token ? quotePagePath(token) : null,
      invoice: invoice
        ? {
            number: invoice.number,
            totalPence: invoice.totalGrossPence,
            url: invoiceToken ? absoluteObjectUrl(requestUrl, invoicePdfPath(invoiceToken)) : null,
          }
        : null,
      photos,
      createdAt: job.createdAt.toISOString(),
    });
  }

  // The next visit is the soonest booked day that has not passed; a paid job with no day yet comes after.
  const today = ukDay(now);
  const upcoming = list
    .filter((job) => job.state === 'booked' && (job.day === null ? job.paidPence > 0 : job.day >= today))
    .sort((a, b) => (a.day ?? '9999').localeCompare(b.day ?? '9999'))[0];

  const homes: MyPortalView['homes'] = [];
  for (const propertyId of await portalHomeIds(scope, partyId)) {
    const home = await homeOf(scope, partyId, propertyId);
    if (home) homes.push(home);
  }

  return {
    name: me.name,
    whatsapp: whatsapp?.address ?? null,
    next: upcoming
      ? { jobId: upcoming.jobId, title: upcoming.title, day: upcoming.day, handyman: upcoming.handyman }
      : null,
    jobs: list,
    homes,
  };
}
