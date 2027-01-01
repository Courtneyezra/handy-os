/**
 * The job sheet: one job with its scope, tasks, materials and media, cut to who is asking.
 *
 * Staff see all of it, including the door. The job's handyman sees the work, and the customer's
 * name and the door only once the job is booked (scheduled, in progress, or being checked) and
 * still open. Once it is done, closed or cancelled, the work and his own record only. A handyman
 * who has only been offered the job sees the work and the area, and nothing that says whose home
 * it is. Anyone else is told there is no such job.
 */
import type {
  EventActorKind,
  JobDeskFacts,
  JobSheet,
  JobStage,
  JobViewer,
  ProgressStep,
} from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import {
  addressLine,
  can,
  notesAbout,
  payerNameLockOf,
  payerNameOfJob,
  phonesOfParties,
  type Principal,
} from '@handy-os/identity';
import {
  extraWorkForHandyman,
  handBackUntilOf,
  homeFileOf,
  jobBookingState,
  jobCancelState,
  signDocumentRead,
  supplierCostingOf,
  supplierPartsFor,
  wordsToPutRight,
  type ObjectStore,
  doorYesWait,
} from '@handy-os/orchestration';
import { receiptsRefundedOnJob } from '@handy-os/desk';
import { invoiceBalance, liveInvoiceId } from '@handy-os/money';
import {
  loadCurrentQuoteVersions,
  instantPriceOf,
  loadPriceLock,
  quoteFirstSentAt,
  quoteFollowUpsSent,
} from '@handy-os/quoting';
import { extraVisitsOfJob } from '@handy-os/scheduling';
import { and, asc, desc, eq, gt, inArray, isNull, ne, sql } from 'drizzle-orm';
import { absoluteObjectUrl, photoSigner } from '../object-url';
import { agreedWorkOf } from './agreed-work';
import { cancelledOf, FROM_OLD_APP, quoteRows } from './customer-records';
import { loadJobs, PHOTO_KINDS } from './jobs';
import { loadOfferTrails } from './offers';

const { assignments, bookings, documents, events, jobs, offers, parties, tasks } = schema;

/** The door is on the sheet only while the booked job is still open. */
const DOOR_STAGES = new Set<JobStage>(['scheduled', 'in_progress', 'verifying']);

/**
 * Media on the sheet. Counts elsewhere stay on PHOTO_KINDS; receipts, price photos and signatures are files
 * too, for the desk and the job's handyman. Open offers expose photos and customer videos only.
 */
const MEDIA_KINDS = [...PHOTO_KINDS, 'customer_video'] as const;
const SHEET_KINDS = [
  ...MEDIA_KINDS,
  'receipt',
  'price_photo',
  'signature',
  'extra_work_photo',
  'extra_work_video',
] as const;

/** A job sold on an unsure scope is its handyman's to check from payment until it is signed off. */
const CHECK_FIRST_STAGES = new Set<JobStage>(['accepted', 'scheduled', 'in_progress']);

/** The most events a sheet's timeline carries: the newest are kept. */
const TIMELINE_LIMIT = 200;

/**
 * The order a table's rows were recorded in: each row's place in the event record. Rows written in
 * one transaction share a `created_at`, so the clock cannot say which came first; the record can.
 */
const recordedOrder = (table: typeof tasks | typeof documents, name: 'tasks' | 'documents') =>
  asc(
    sql`(select min(${events.seq}) from ${events} where ${events.businessId} = ${table.businessId} and ${events.subjectTable} = ${name} and ${events.subjectId} = ${table.id})`,
  );

const ACTOR_KINDS: Record<string, EventActorKind> = { party: 'person', agent: 'agent', system: 'system' };

async function deskFacts(scope: BusinessScope, jobId: string, now: Date): Promise<JobDeskFacts> {
  const version = (await loadCurrentQuoteVersions(scope, [jobId])).get(jobId);
  const invoiceId = await liveInvoiceId(scope, jobId);
  const invoice = invoiceId ? await invoiceBalance(scope, invoiceId) : null;
  const [place] = await scope.tx
    .select({
      propertyId: schema.properties.id,
      address: schema.properties.address,
      postcode: schema.properties.postcode,
    })
    .from(schema.jobs)
    .innerJoin(
      schema.properties,
      and(
        eq(schema.properties.businessId, schema.jobs.businessId),
        eq(schema.properties.id, schema.jobs.propertyId),
      ),
    )
    .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
  return {
    home: place
      ? { propertyId: place.propertyId, address: addressLine(place.address, place.postcode) }
      : null,
    versions: await quoteRows(scope, [jobId], now),
    quote: version
      ? {
          fromOldApp: version.createdBy === FROM_OLD_APP,
          totalPence: version.totalPence,
          lines: version.lines.map((line) => ({
            description: line.description,
            pence: line.labourPence + line.materialsPence + line.adjustmentPence,
          })),
          sentAt: (await quoteFirstSentAt(scope, version.id))?.toISOString() ?? null,
          openedAt: (await loadPriceLock(scope, version.id, now)).openedAt?.toISOString() ?? null,
          followUps: (await quoteFollowUpsSent(scope, jobId, version.id)).size,
        }
      : null,
    paidPence: invoice?.paidPence ?? 0,
    refundedPence: await receiptsRefundedOnJob(scope, jobId),
    leftPence: !invoice
      ? null
      : (await cancelledOf(scope, [jobId])).has(jobId)
        ? 0
        : invoice.outstandingPence,
  };
}

/** How the principal stands to the job, or null when it is none of theirs. */
async function viewerOf(
  scope: BusinessScope,
  principal: Principal,
  jobId: string,
  now: Date,
): Promise<JobViewer | null> {
  if (can(principal, 'desk.view_all')) return 'desk';
  if (can(principal, 'jobs.view_assigned')) {
    const [held] = await scope.tx
      .select({ id: assignments.id })
      .from(assignments)
      .where(
        and(
          eq(assignments.businessId, scope.businessId),
          eq(assignments.jobId, jobId),
          eq(assignments.contractorPartyId, principal.partyId),
          isNull(assignments.releasedAt),
        ),
      );
    if (held) return 'assigned';
  }
  if (can(principal, 'offers.respond')) {
    const [open] = await scope.tx
      .select({ id: offers.id })
      .from(offers)
      .where(
        and(
          eq(offers.businessId, scope.businessId),
          eq(offers.jobId, jobId),
          eq(offers.contractorPartyId, principal.partyId),
          isNull(offers.response),
          eq(offers.awaitingDays, false),
          gt(offers.expiresAt, now),
        ),
      );
    if (open) return 'offered';
  }
  return null;
}

export async function jobSheet(
  scope: BusinessScope,
  principal: Principal,
  jobId: string,
  now: Date,
  store: ObjectStore | null = null,
  requestUrl: string | null = null,
): Promise<JobSheet | null> {
  const viewer = await viewerOf(scope, principal, jobId, now);
  if (!viewer) return null;
  const record = (await loadJobs(scope, [jobId])).get(jobId);
  if (!record) return null;

  const work = await scope.tx
    .select({
      taskId: tasks.id,
      title: tasks.title,
      trade: tasks.trade,
      estimatedMinutes: tasks.estimatedMinutes,
      status: tasks.status,
    })
    .from(tasks)
    .where(and(eq(tasks.businessId, scope.businessId), eq(tasks.jobId, jobId), ne(tasks.status, 'cancelled')))
    .orderBy(recordedOrder(tasks, 'tasks'));

  const pictures = await scope.tx
    .select({
      documentId: documents.id,
      kind: documents.kind,
      taskId: documents.taskId,
      storageKey: documents.storageKey,
      durability: documents.durability,
    })
    .from(documents)
    .where(
      and(
        eq(documents.businessId, scope.businessId),
        eq(documents.jobId, jobId),
        inArray(documents.kind, viewer === 'offered' ? MEDIA_KINDS : SHEET_KINDS),
      ),
    )
    .orderBy(recordedOrder(documents, 'documents'));

  const [lead] = await scope.tx
    .select({ partyId: parties.id, name: parties.displayName, assignedAt: assignments.assignedAt })
    .from(assignments)
    .innerJoin(
      parties,
      and(eq(parties.businessId, assignments.businessId), eq(parties.id, assignments.contractorPartyId)),
    )
    .where(
      and(
        eq(assignments.businessId, scope.businessId),
        eq(assignments.jobId, jobId),
        eq(assignments.role, 'lead'),
        isNull(assignments.releasedAt),
      ),
    );

  const [progressRow] = await scope.tx
    .select({
      step: jobs.progressStep,
      propertyId: jobs.propertyId,
      customerPartyId: jobs.customerPartyId,
      tenantPartyId: jobs.tenantPartyId,
    })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)));
  const [booked] = await scope.tx
    .select({ day: bookings.firstDay })
    .from(bookings)
    .where(
      and(
        eq(bookings.businessId, scope.businessId),
        eq(bookings.jobId, jobId),
        eq(bookings.status, 'confirmed'),
      ),
    );
  const extraVisits = viewer !== 'offered' && booked ? await extraVisitsOfJob(scope, jobId) : [];
  const toPutRight = viewer === 'offered' ? null : await wordsToPutRight(scope, jobId);
  const checkFirst =
    viewer !== 'offered' &&
    CHECK_FIRST_STAGES.has(record.card.stage) &&
    (await instantPriceOf(scope, jobId)).checkFirst;
  const showDoor =
    viewer === 'desk' || (viewer === 'assigned' && record.open && DOOR_STAGES.has(record.card.stage));
  const notes =
    viewer === 'assigned' && showDoor && progressRow
      ? await notesAbout(scope, {
          partyIds: [
            progressRow.customerPartyId,
            ...(progressRow.tenantPartyId ? [progressRow.tenantPartyId] : []),
          ],
          propertyIds: progressRow.propertyId ? [progressRow.propertyId] : [],
        })
      : [];
  // The customer's own number is the desk's alone, and only for staff who may see it.
  const customerPhone =
    viewer === 'desk' && can(principal, 'customers.see_contact')
      ? (await phonesOfParties(scope, [record.customerPartyId])).get(record.customerPartyId)
      : undefined;
  const step = progressRow?.step;
  const progress =
    viewer !== 'offered' && step && booked ? { step: step as ProgressStep, day: booked.day } : undefined;

  const handBackUntil =
    viewer === 'assigned' ? await handBackUntilOf(scope, principal.partyId, jobId, now) : null;
  const waitingForYes = viewer === 'assigned' ? await doorYesWait(scope, jobId) : null;

  const sheet: JobSheet = {
    job: record.card,
    viewer,
    scope: {
      summary: record.scopeSummary,
      version: record.scopeVersion,
      ...(record.scopeLines.length ? { lines: record.scopeLines } : {}),
    },
    tasks: work,
    materials: record.materials,
    photos: await Promise.all(
      pictures.map(async (picture) => {
        const signed = store ? await signDocumentRead(store, picture) : null;
        const url = signed && requestUrl ? absoluteObjectUrl(requestUrl, signed) : signed;
        return {
          documentId: picture.documentId,
          kind: picture.kind,
          url,
          ...(picture.taskId ? { taskId: picture.taskId } : {}),
        };
      }),
    ),
    ...(progress ? { progress } : {}),
    ...(handBackUntil ? { handBackUntil: handBackUntil.toISOString() } : {}),
    ...(waitingForYes ? { waitingForYes } : {}),
    ...(extraVisits.length ? { extraVisits: extraVisits.map(({ days, slot }) => ({ days, slot })) } : {}),
    visit: showDoor
      ? {
          customerName: record.customerName,
          address: record.address,
          accessNotes: record.accessNotes,
          parkingNotes: record.parkingNotes,
          ...(customerPhone ? { customerPhone } : {}),
          ...(notes.length
            ? {
                notes: notes.map((note) => ({
                  about: note.partyId ? ('customer' as const) : ('home' as const),
                  text: note.text,
                  at: note.at.toISOString(),
                })),
              }
            : {}),
        }
      : null,
    lead: lead && viewer !== 'offered' ? { ...lead, assignedAt: lead.assignedAt.toISOString() } : null,
    ...(showDoor && progressRow?.propertyId
      ? {
          homeFile: await homeFileOf(
            scope,
            progressRow.propertyId,
            store && requestUrl ? photoSigner(store, requestUrl) : undefined,
          ),
        }
      : {}),
    ...(toPutRight ? { putRight: { words: toPutRight } } : {}),
    ...(checkFirst ? { checkFirst } : {}),
    offers: [],
    timeline: [],
  };
  if (viewer === 'assigned') {
    const extra = await extraWorkForHandyman(scope, jobId, principal.partyId);
    if (extra) sheet.extraWork = extra;
    // Read here, not with the quote he can edit: a price held back must not hide what was paid for.
    if (lead?.partyId === principal.partyId) {
      const agreed = await agreedWorkOf(scope, jobId);
      if (agreed) sheet.agreed = agreed;
      // Where to collect the parts, by merchant: names, quantities and item numbers, never a cost.
      const parts = (await supplierPartsFor(scope, [jobId], principal.partyId)).get(jobId);
      if (parts) sheet.parts = parts;
    }
  }
  if (viewer !== 'desk') return sheet;

  const place = await jobBookingState(scope, jobId, now);
  sheet.booking = place
    ? {
        days: place.days,
        slot: place.slot,
        movable: place.movable,
        dayMovable: place.dayMovable,
        move: place.move
          ? {
              kind: place.move.kind,
              reason: place.move.reason,
              requestedAt: place.move.requestedAt.toISOString(),
            }
          : null,
      }
    : null;
  sheet.cancel = await jobCancelState(scope, jobId);
  sheet.desk = await deskFacts(scope, jobId, now);
  const supplierOrders = await supplierCostingOf(scope, jobId);
  if (supplierOrders) sheet.desk.supplierOrders = supplierOrders;
  const payer = await payerNameOfJob(scope, jobId);
  sheet.quoteName = {
    name: payer?.name ?? null,
    organisation: payer?.kind === 'org',
    locked: await payerNameLockOf(scope, jobId),
  };
  sheet.offers = (await loadOfferTrails(scope, [jobId])).get(jobId) ?? [];
  const recorded = await scope.tx
    .select({ type: events.type, occurredAt: events.occurredAt, actor: events.actor, seq: events.seq })
    .from(events)
    .where(and(eq(events.businessId, scope.businessId), eq(events.jobId, jobId)))
    .orderBy(desc(events.seq))
    .limit(TIMELINE_LIMIT);
  sheet.timeline = recorded.reverse().map((event) => ({
    type: event.type,
    at: event.occurredAt.toISOString(),
    actor: ACTOR_KINDS[event.actor.split(':')[0] ?? ''] ?? 'system',
  }));
  return sheet;
}
