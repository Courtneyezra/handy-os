/**
 * What a signed-in homeowner reads in Handy Home: their next visit, every job they pay for, and the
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
  type PortalPhotos,
} from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import { bookAgainSources, reminderTemplateConfigured } from '@handy-os/comms';
import { addressLine, customerDoorNotes, hasMarketingConsent } from '@handy-os/identity';
import { businessOfInvoicePdfToken } from '@handy-os/money';
import { approvedReminders } from '@handy-os/quoting';
import { signDocumentRead, type ObjectStore } from '@handy-os/orchestration';
import { ukDay } from '@handy-os/scheduling';
import {
  and,
  asc,
  count,
  desc,
  eq,
  exists,
  inArray,
  isNotNull,
  isNull,
  notInArray,
  or,
  sql,
} from 'drizzle-orm';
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

type Stage = typeof jobs.$inferSelect.stage;
const BEFORE_PAYING: Stage[] = ['enquiry', 'scoping', 'chat_scoping', 'quoted'];
/** The most photos one job's own read signs. */
const PHOTOS_PER_JOB = 12;
/** Jobs that never became work: kept in history only when something was paid for them. */
const CANCELLED: Stage[] = ['cancelled', 'not_serviceable'];
/** A job that has ended: a repeat of it that is still open is `started`, and one that ended is not. */
const ENDED: Stage[] = ['done', 'closed', 'cancelled', 'not_serviceable'];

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
  // The newest words they left for a visit here, offered for confirmation while they differ from the home's.
  const [visit] = await scope.tx
    .select({ accessNotes: jobs.visitAccessNotes, parkingNotes: jobs.visitParkingNotes })
    .from(jobs)
    .where(
      and(
        eq(jobs.businessId, scope.businessId),
        eq(jobs.customerPartyId, partyId),
        eq(jobs.propertyId, propertyId),
        or(isNotNull(jobs.visitAccessNotes), isNotNull(jobs.visitParkingNotes)),
      ),
    )
    .orderBy(desc(jobs.createdAt), desc(jobs.id))
    .limit(1);
  const differs =
    visit &&
    (visit.accessNotes !== (words?.accessNotes ?? null) ||
      visit.parkingNotes !== (words?.parkingNotes ?? null));
  return {
    propertyId,
    address: addressLine(home.address, home.postcode),
    accessNotes: words?.accessNotes ?? null,
    parkingNotes: words?.parkingNotes ?? null,
    editable: words !== null,
    fromBooking: differs ? visit : null,
  };
}

/**
 * The finished-work photos of one job of this customer, signed for this read. Null for a job that is not
 * theirs, or not finished.
 */
export async function myPortalPhotos(
  scope: BusinessScope,
  partyId: string,
  jobId: string,
  store: ObjectStore,
  requestUrl: string,
): Promise<PortalPhotos | null> {
  const [job] = await scope.tx
    .select({ stage: jobs.stage, progressStep: jobs.progressStep })
    .from(jobs)
    .where(
      and(
        eq(jobs.businessId, scope.businessId),
        eq(jobs.id, jobId),
        eq(jobs.customerPartyId, partyId),
        isNull(jobs.tenantPartyId),
      ),
    );
  if (
    !job ||
    CANCELLED.includes(job.stage) ||
    customerVisit(job.stage as JobStage, job.progressStep) !== 'done'
  )
    return null;
  const files = await scope.tx
    .select({ storageKey: documents.storageKey, durability: documents.durability })
    .from(documents)
    .where(
      and(
        eq(documents.businessId, scope.businessId),
        eq(documents.jobId, jobId),
        eq(documents.kind, 'after'),
        isNull(documents.erasedAt),
      ),
    )
    .orderBy(asc(documents.createdAt), asc(documents.id))
    .limit(PHOTOS_PER_JOB);
  const photos: PortalPhotos['photos'] = [];
  for (const file of files) {
    const signed = await signDocumentRead(store, {
      storageKey: file.storageKey,
      durability: file.durability as 'stored' | 'local_only',
    });
    if (signed) photos.push({ url: absoluteObjectUrl(requestUrl, signed) });
  }
  return { photos };
}

/** The lead handyman's name on each of these jobs, the one a repeat's day is first offered to. */
async function leadNamesOf(scope: BusinessScope, jobIds: readonly string[]): Promise<Map<string, string>> {
  const leads = await scope.tx
    .select({ jobId: schema.assignments.jobId, name: schema.parties.displayName })
    .from(schema.assignments)
    .innerJoin(
      schema.parties,
      and(
        eq(schema.parties.businessId, schema.assignments.businessId),
        eq(schema.parties.id, schema.assignments.contractorPartyId),
      ),
    )
    .where(
      and(
        eq(schema.assignments.businessId, scope.businessId),
        inArray(schema.assignments.jobId, [...jobIds]),
        eq(schema.assignments.role, 'lead'),
        isNull(schema.assignments.releasedAt),
      ),
    );
  return new Map(leads.map((lead) => [lead.jobId, lead.name]));
}

/** The finished jobs of this customer that already have a repeat open. */
async function openRepeatsOf(scope: BusinessScope, partyId: string): Promise<Set<string>> {
  const rows = await scope.tx
    .select({ from: sql<string>`${jobs.scope} ->> 'repeatJobId'` })
    .from(jobs)
    .where(
      and(
        eq(jobs.businessId, scope.businessId),
        eq(jobs.customerPartyId, partyId),
        notInArray(jobs.stage, ENDED),
        sql`${jobs.scope} ? 'repeatJobId'`,
      ),
    );
  return new Set(rows.map((row) => row.from));
}

/**
 * What the quote page of one job offers this signed-in account: the tap, or nothing when the job is not
 * the account's to book again. Reads that job alone, not the whole of Handy Home.
 */
export async function bookAgainOfferOfJob(
  scope: BusinessScope,
  partyId: string,
  jobId: string,
): Promise<{ jobId: string; handyman: string | null; started: boolean } | null> {
  const source = (await bookAgainSources(scope, partyId, [jobId])).get(jobId);
  if (!source) return null;
  const lead = (await leadNamesOf(scope, [jobId])).get(jobId);
  return {
    jobId,
    handyman: lead?.split(' ')[0] ?? null,
    started: (await openRepeatsOf(scope, partyId)).has(jobId),
  };
}

/**
 * What the Book again card says of a finished job: the same sources `startBookAgain` accepts, read for
 * every finished job at once, and the lead of each job being repeated, the one the day's hold starts from.
 */
async function bookAgainOffers(
  scope: BusinessScope,
  partyId: string,
  doneJobIds: readonly string[],
  repeatOpen: ReadonlySet<string>,
  homeById: ReadonlyMap<string, MyPortalView['homes'][number]>,
): Promise<Map<string, NonNullable<PortalJob['bookAgain']>>> {
  const sources = await bookAgainSources(scope, partyId, doneJobIds);
  const out = new Map<string, NonNullable<PortalJob['bookAgain']>>();
  if (!sources.size) return out;
  const leadName = await leadNamesOf(scope, [...sources.keys()]);
  for (const [jobId, source] of sources)
    out.set(jobId, {
      propertyId: source.propertyId,
      handyman: leadName.get(jobId)?.split(' ')[0] ?? null,
      started: repeatOpen.has(jobId),
      accessNotes: homeById.get(source.propertyId)?.accessNotes ?? null,
      parkingNotes: homeById.get(source.propertyId)?.parkingNotes ?? null,
    });
  return out;
}

/** What the reminders perk is to this account right now, as the send clock would read it. */
async function remindersOf(
  scope: BusinessScope,
  partyId: string,
): Promise<MyPortalView['perks']['reminders']> {
  if (!(await hasMarketingConsent(scope, partyId))) return 'off';
  const live = (await approvedReminders(scope)).length > 0 && (await reminderTemplateConfigured(scope));
  return live ? 'on' : 'waiting';
}

export async function myPortal(
  scope: BusinessScope,
  partyId: string,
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
  const photoRows = doneIds.length
    ? await scope.tx
        .select({ jobId: documents.jobId, count: count() })
        .from(documents)
        .where(
          and(
            eq(documents.businessId, scope.businessId),
            inArray(documents.jobId, doneIds),
            eq(documents.kind, 'after'),
            isNull(documents.erasedAt),
          ),
        )
        .groupBy(documents.jobId)
    : [];
  const photoCountOf = new Map(photoRows.map((row) => [row.jobId, row.count]));

  // One read for every invoice PDF: the oldest document of each job, as `invoicePdfTokenOfJob` reads it.
  const pdfRows = doneIds.length
    ? await scope.tx
        .select({ jobId: documents.jobId, storageKey: documents.storageKey })
        .from(documents)
        .where(
          and(
            eq(documents.businessId, scope.businessId),
            inArray(documents.jobId, doneIds),
            eq(documents.kind, 'invoice_pdf'),
          ),
        )
        .orderBy(asc(documents.createdAt), asc(documents.id))
    : [];
  const pdfTokenOf = new Map<string, string>();
  for (const row of pdfRows) {
    const token = row.storageKey.match(/^invoice-pdf\/(.+)\.pdf$/)?.[1];
    if (
      row.jobId &&
      token &&
      !pdfTokenOf.has(row.jobId) &&
      businessOfInvoicePdfToken(token) === scope.businessId
    )
      pdfTokenOf.set(row.jobId, token);
  }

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

  const homes: MyPortalView['homes'] = [];
  for (const propertyId of await portalHomeIds(scope, partyId)) {
    const home = await homeOf(scope, partyId, propertyId);
    if (home) homes.push(home);
  }
  const homeById = new Map(homes.map((home) => [home.propertyId, home]));

  // Which finished jobs already have a repeat open: one read for every job.
  const repeatOpen = await openRepeatsOf(scope, partyId);

  const againOf = await bookAgainOffers(scope, partyId, doneIds, repeatOpen, homeById);
  const list: PortalJob[] = [];
  for (const { job, title } of rows) {
    const done = isDone(job);
    const cancelled = CANCELLED.includes(job.stage);
    const unpaid = BEFORE_PAYING.includes(job.stage);
    const booked = cancelled ? undefined : bookedOf.get(job.id);
    const token = tokenOf.get(job.id);
    const invoice = done ? (invoiceOf.get(job.id) ?? null) : null;
    const invoiceToken = invoice ? (pdfTokenOf.get(job.id) ?? null) : null;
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
      photoCount: done ? (photoCountOf.get(job.id) ?? 0) : 0,
      // The same finished jobs `startBookAgain` accepts, asked of the same function.
      bookAgain: againOf.get(job.id) ?? null,
      createdAt: job.createdAt.toISOString(),
    });
  }

  // The next visit is the soonest booked day that has not passed; a paid job with no day yet comes after.
  const today = ukDay(now);
  const upcoming = list
    .filter((job) => job.state === 'booked' && (job.day === null ? job.paidPence > 0 : job.day >= today))
    .sort((a, b) => (a.day ?? '9999').localeCompare(b.day ?? '9999'))[0];

  return {
    name: me.name,
    whatsapp: whatsapp?.address ?? null,
    next: upcoming
      ? { jobId: upcoming.jobId, title: upcoming.title, day: upcoming.day, handyman: upcoming.handyman }
      : null,
    jobs: list,
    homes,
    perks: { reminders: await remindersOf(scope, partyId) },
  };
}
