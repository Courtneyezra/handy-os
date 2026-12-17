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
  type MyPortalView,
  type PortalJob,
} from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import { addressLine, customerDoorNotes } from '@handy-os/identity';
import { invoicePdfTokenOfJob } from '@handy-os/money';
import { invoiceOf, signDocumentRead, type ObjectStore } from '@handy-os/orchestration';
import { findQuoteLinkForJob } from '@handy-os/quoting';
import { and, asc, desc, eq, isNull, notInArray } from 'drizzle-orm';
import { absoluteObjectUrl } from '../object-url';

const { bookings, documents, jobs, objectives, parties, payments, properties, senderIdentities } = schema;

const BEFORE_PAYING = ['enquiry', 'scoping', 'chat_scoping', 'quoted'];
const FINISHED = ['done', 'closed'];

export async function myPortal(
  scope: BusinessScope,
  partyId: string,
  store: ObjectStore,
  requestUrl: string,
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

  const rows = await scope.tx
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
        notInArray(jobs.stage, ['cancelled', 'not_serviceable', 'enquiry', 'scoping', 'chat_scoping']),
      ),
    )
    .orderBy(desc(jobs.createdAt), desc(jobs.id));

  const list: PortalJob[] = [];
  const propertyIds = new Set<string>();
  for (const { job, title } of rows) {
    const done = FINISHED.includes(job.stage);
    const unpaid = BEFORE_PAYING.includes(job.stage);
    if (job.propertyId) propertyIds.add(job.propertyId);
    const [home] = job.propertyId
      ? await scope.tx
          .select({ address: properties.address, postcode: properties.postcode })
          .from(properties)
          .where(and(eq(properties.businessId, scope.businessId), eq(properties.id, job.propertyId)))
      : [];
    const [booked] = unpaid
      ? []
      : await scope.tx
          .select({ day: bookings.firstDay, handyman: parties.displayName })
          .from(bookings)
          .innerJoin(
            parties,
            and(eq(parties.businessId, bookings.businessId), eq(parties.id, bookings.contractorPartyId)),
          )
          .where(
            and(
              eq(bookings.businessId, scope.businessId),
              eq(bookings.jobId, job.id),
              eq(bookings.status, 'confirmed'),
              isNull(bookings.changeOfBookingId),
            ),
          )
          .orderBy(desc(bookings.confirmedAt))
          .limit(1);
    const paid = await scope.tx
      .select({ amountPence: payments.amountPence })
      .from(payments)
      .where(and(eq(payments.businessId, scope.businessId), eq(payments.jobId, job.id)));
    const link = await findQuoteLinkForJob(scope, job.id);
    const invoice = done ? await invoiceOf(scope, job.id) : null;
    const invoiceToken = invoice ? await invoicePdfTokenOfJob(scope, job.id) : null;
    const photos: PortalJob['photos'] = [];
    if (done) {
      const finished = await scope.tx
        .select({ storageKey: documents.storageKey, durability: documents.durability })
        .from(documents)
        .where(
          and(
            eq(documents.businessId, scope.businessId),
            eq(documents.jobId, job.id),
            eq(documents.kind, 'after'),
            isNull(documents.erasedAt),
          ),
        )
        .orderBy(asc(documents.createdAt), asc(documents.id));
      for (const file of finished) {
        const signed = await signDocumentRead(store, {
          storageKey: file.storageKey,
          durability: file.durability as 'stored' | 'local_only',
        });
        if (signed) photos.push({ url: absoluteObjectUrl(requestUrl, signed) });
      }
    }
    list.push({
      jobId: job.id,
      title,
      address: home ? addressLine(home.address, home.postcode) : null,
      state: done ? 'done' : unpaid ? 'with_handy' : 'booked',
      day: booked?.day ?? null,
      handyman: booked?.handyman.split(' ')[0] ?? null,
      paidPence: paid.reduce((sum, row) => sum + row.amountPence, 0),
      quotePath: link ? quotePagePath(link.token) : null,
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

  const upcoming = list
    .filter((job) => job.state === 'booked')
    .sort((a, b) => (a.day ?? '9999').localeCompare(b.day ?? '9999'))[0];

  const homes: MyPortalView['homes'] = [];
  for (const propertyId of propertyIds) {
    const [home] = await scope.tx
      .select({ address: properties.address, postcode: properties.postcode })
      .from(properties)
      .where(and(eq(properties.businessId, scope.businessId), eq(properties.id, propertyId)));
    if (!home) continue;
    const words = await customerDoorNotes(scope, { propertyId, customer: partyActor(partyId) });
    homes.push({
      propertyId,
      address: addressLine(home.address, home.postcode),
      accessNotes: words?.accessNotes ?? null,
      parkingNotes: words?.parkingNotes ?? null,
      editable: words !== null,
    });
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
