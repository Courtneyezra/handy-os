/**
 * A home's record and a customer's record, read from what is already held each time they are asked
 * for: nothing here is kept twice. Erased words and files never come back.
 */
import type {
  DeskCustomerRecordView,
  DeskHomeRecordView,
  DeskHomeVisits,
  DeskNote,
  RecordPhoto,
} from '@handy-os/contracts';
import { jobInvolves, schema, type BusinessScope } from '@handy-os/db';
import { addressesOfParty, addressLine, homesOf, notesAbout, type Note } from '@handy-os/identity';
import { invoiceBalance } from '@handy-os/money';
import { homeFilesOf, papersOfLandlord, signDocumentRead, type ObjectStore } from '@handy-os/orchestration';
import { quoteFirstSentAt } from '@handy-os/quoting';
import { and, asc, desc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import { absoluteObjectUrl, photoSigner } from '../object-url';
import { deskHomeVisits } from './home-visits';

const {
  bridgeCalls,
  calls,
  checkouts,
  conversations,
  documents,
  emailLog,
  invoices,
  jobCompletions,
  jobs,
  landlords,
  objectives,
  parties,
  properties,
  quotes,
  quoteVersions,
  roleAssignments,
  tenancies,
  turns,
} = schema;

const PHOTO_KINDS = ['customer_photo', 'customer_video', 'before', 'after'] as const;

/** Moved-over quotes are written by the cutover; the old app showed them to the customer. */
const OLD_APP = 'system:cutover';

export interface RecordFiles {
  store: ObjectStore;
  requestUrl: string;
}

async function namesOf(scope: BusinessScope, partyIds: readonly string[]): Promise<Map<string, string>> {
  if (!partyIds.length) return new Map();
  const rows = await scope.tx
    .select({ id: parties.id, name: parties.displayName })
    .from(parties)
    .where(and(eq(parties.businessId, scope.businessId), inArray(parties.id, [...new Set(partyIds)])));
  return new Map(rows.map((row) => [row.id, row.name]));
}

const noteView = (note: Note): DeskNote => ({
  noteId: note.id,
  text: note.text,
  by: note.by,
  at: note.at.toISOString(),
});

async function urlOf(
  files: RecordFiles,
  file: { storageKey: string; durability: string },
): Promise<string | null> {
  const signed = await signDocumentRead(files.store, file);
  return signed ? absoluteObjectUrl(files.requestUrl, signed) : null;
}

/** The photos and videos of these jobs, and with `waitingFrom` the ones that person sent for no job yet. */
async function photosOf(
  scope: BusinessScope,
  files: RecordFiles,
  jobIds: readonly string[],
  waitingFrom?: string,
): Promise<RecordPhoto[]> {
  const which = or(
    jobIds.length ? inArray(documents.jobId, [...jobIds]) : undefined,
    waitingFrom ? and(eq(documents.partyId, waitingFrom), isNull(documents.jobId)) : undefined,
  );
  if (!which) return [];
  const rows = await scope.tx
    .select({
      id: documents.id,
      jobId: documents.jobId,
      kind: documents.kind,
      storageKey: documents.storageKey,
      durability: documents.durability,
      createdAt: documents.createdAt,
    })
    .from(documents)
    .where(
      and(
        eq(documents.businessId, scope.businessId),
        inArray(documents.kind, [...PHOTO_KINDS]),
        isNull(documents.erasedAt),
        which,
      ),
    )
    .orderBy(asc(documents.createdAt), asc(documents.id));
  const out: RecordPhoto[] = [];
  for (const row of rows)
    out.push({
      documentId: row.id,
      jobId: row.jobId,
      media: row.kind === 'customer_video' ? 'video' : 'photo',
      from: row.kind === 'before' ? 'before' : row.kind === 'after' ? 'after' : 'customer',
      at: row.createdAt.toISOString(),
      url: await urlOf(files, row),
    });
  return out;
}

async function quotesOfJob(
  scope: BusinessScope,
  jobId: string,
): Promise<DeskHomeRecordView['jobs'][number]['quotes']> {
  const versions = await scope.tx
    .select({
      id: quoteVersions.id,
      versionNo: quoteVersions.versionNo,
      status: quoteVersions.status,
      totalPence: quoteVersions.totalPence,
      createdBy: quoteVersions.createdBy,
    })
    .from(quoteVersions)
    .innerJoin(
      quotes,
      and(eq(quotes.businessId, quoteVersions.businessId), eq(quotes.id, quoteVersions.quoteId)),
    )
    .where(and(eq(quoteVersions.businessId, scope.businessId), eq(quotes.jobId, jobId)))
    .orderBy(asc(quoteVersions.versionNo));
  const paid = new Set(
    (
      await scope.tx
        .select({ versionId: checkouts.quoteVersionId })
        .from(checkouts)
        .where(
          and(
            eq(checkouts.businessId, scope.businessId),
            eq(checkouts.jobId, jobId),
            eq(checkouts.status, 'paid'),
          ),
        )
    ).map((row) => row.versionId),
  );
  const out = [];
  for (const version of versions) {
    const sentAt = await quoteFirstSentAt(scope, version.id);
    const accepted = paid.has(version.id);
    const fromOldApp = version.createdBy === OLD_APP;
    if (!sentAt && !accepted && !fromOldApp) continue;
    out.push({
      versionId: version.id,
      versionNo: version.versionNo,
      status: version.status,
      totalPence: version.totalPence,
      sentAt: sentAt?.toISOString() ?? null,
      accepted,
      fromOldApp,
    });
  }
  return out;
}

async function invoicesOfJob(
  scope: BusinessScope,
  jobId: string,
): Promise<DeskHomeRecordView['jobs'][number]['invoices']> {
  const rows = await scope.tx
    .select({
      id: invoices.id,
      number: invoices.number,
      status: invoices.status,
      issuedAt: invoices.issuedAt,
    })
    .from(invoices)
    .where(and(eq(invoices.businessId, scope.businessId), eq(invoices.jobId, jobId)))
    .orderBy(asc(invoices.number));
  const out = [];
  for (const row of rows)
    out.push({
      invoiceId: row.id,
      number: row.number,
      status: row.status,
      issuedAt: row.issuedAt.toISOString(),
      ...(await invoiceTotals(scope, row.id)),
    });
  return out;
}

async function invoiceTotals(scope: BusinessScope, invoiceId: string) {
  const balance = await invoiceBalance(scope, invoiceId);
  return {
    totalPence: balance.totalGrossPence,
    paidPence: balance.paidPence,
    outstandingPence: balance.outstandingPence,
  };
}

async function jobsAt(
  scope: BusinessScope,
  files: RecordFiles,
  propertyId: string,
): Promise<DeskHomeRecordView['jobs']> {
  const rows = await scope.tx
    .select({
      jobId: jobs.id,
      title: objectives.title,
      stage: jobs.stage,
      createdAt: jobs.createdAt,
      customerPartyId: jobs.customerPartyId,
    })
    .from(jobs)
    .innerJoin(
      objectives,
      and(eq(objectives.businessId, jobs.businessId), eq(objectives.id, jobs.objectiveId)),
    )
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.propertyId, propertyId)))
    .orderBy(desc(jobs.createdAt), desc(jobs.id));
  const names = await namesOf(
    scope,
    rows.map((row) => row.customerPartyId),
  );
  const photos = await photosOf(
    scope,
    files,
    rows.map((row) => row.jobId),
  );
  const out = [];
  for (const row of rows) {
    const completions = await scope.tx
      .select({
        at: jobCompletions.completedAt,
        snags: jobCompletions.snags,
        extras: jobCompletions.extras,
        accessNotes: jobCompletions.accessNotes,
      })
      .from(jobCompletions)
      .where(and(eq(jobCompletions.businessId, scope.businessId), eq(jobCompletions.jobId, row.jobId)))
      .orderBy(asc(jobCompletions.completedAt));
    out.push({
      jobId: row.jobId,
      title: row.title,
      stage: row.stage,
      createdAt: row.createdAt.toISOString(),
      customer: { partyId: row.customerPartyId, name: names.get(row.customerPartyId)! },
      quotes: await quotesOfJob(scope, row.jobId),
      invoices: await invoicesOfJob(scope, row.jobId),
      photos: photos.filter((photo) => photo.jobId === row.jobId),
      leftovers: completions
        .filter((done) => done.snags || done.extras || done.accessNotes)
        .map((done) => ({ ...done, at: done.at.toISOString() })),
    });
  }
  return out;
}

export async function deskHomeRecord(
  scope: BusinessScope,
  propertyId: string,
  now: Date,
  files: RecordFiles,
): Promise<DeskHomeRecordView | null> {
  const [home] = await scope.tx
    .select()
    .from(properties)
    .where(and(eq(properties.businessId, scope.businessId), eq(properties.id, propertyId)));
  if (!home) return null;
  // The manager is the landlord where there is one, as `homeOf` has it.
  const holder = home.managingPartyId ?? home.ownerPartyId;
  const [landlord] = holder
    ? await scope.tx
        .select({ id: landlords.id, partyId: landlords.partyId })
        .from(landlords)
        .where(and(eq(landlords.businessId, scope.businessId), eq(landlords.partyId, holder)))
    : [];
  const lived = await scope.tx
    .select()
    .from(tenancies)
    .where(and(eq(tenancies.businessId, scope.businessId), eq(tenancies.propertyId, propertyId)))
    .orderBy(asc(tenancies.startedAt), asc(tenancies.id));
  const names = await namesOf(scope, landlord ? [landlord.partyId] : []);
  const papers = landlord ? await papersOfLandlord(scope, landlord.id) : [];
  const visits: DeskHomeVisits = landlord
    ? await deskHomeVisits(scope, landlord.id, propertyId, now)
    : { open: null, done: [] };
  const file = (await homeFilesOf(scope, [propertyId], photoSigner(files.store, files.requestUrl))).get(
    propertyId,
  )!;
  return {
    propertyId,
    address: addressLine(home.address, home.postcode),
    accessNotes: home.accessNotes,
    parkingNotes: home.parkingNotes,
    landlord: landlord
      ? { landlordId: landlord.id, partyId: landlord.partyId, name: names.get(landlord.partyId)! }
      : null,
    tenants: lived.map((tenancy) => ({
      tenancyId: tenancy.id,
      partyId: tenancy.tenantPartyId,
      name: tenancy.givenName,
      startedAt: tenancy.startedAt.toISOString(),
      endedAt: tenancy.endedAt?.toISOString() ?? null,
    })),
    jobs: await jobsAt(scope, files, propertyId),
    file,
    visits,
    papers: papers
      .filter((paper) => paper.propertyId === propertyId)
      .map(({ paperId, kind, dueOn }) => ({ paperId, kind, dueOn })),
    notes: (await notesAbout(scope, { propertyIds: [propertyId] })).map(noteView),
  };
}

async function customerHomes(
  scope: BusinessScope,
  partyId: string,
  jobPropertyIds: readonly string[],
): Promise<DeskCustomerRecordView['homes']> {
  const rented = await scope.tx
    .select({
      tenancyId: tenancies.id,
      propertyId: tenancies.propertyId,
      startedAt: tenancies.startedAt,
      endedAt: tenancies.endedAt,
      landlordId: landlords.id,
      landlordPartyId: landlords.partyId,
    })
    .from(tenancies)
    .innerJoin(
      landlords,
      and(eq(landlords.businessId, tenancies.businessId), eq(landlords.id, tenancies.landlordId)),
    )
    .where(and(eq(tenancies.businessId, scope.businessId), eq(tenancies.tenantPartyId, partyId)))
    .orderBy(asc(tenancies.startedAt), asc(tenancies.id));
  const lets = (await homesOf(scope, partyId)).map((home) => home.propertyId);
  const ids = [...new Set([...jobPropertyIds, ...rented.map((t) => t.propertyId), ...lets])];
  if (!ids.length) return [];
  const rows = await scope.tx
    .select({ id: properties.id, address: properties.address, postcode: properties.postcode })
    .from(properties)
    .where(and(eq(properties.businessId, scope.businessId), inArray(properties.id, ids)))
    .orderBy(asc(properties.createdAt), asc(properties.id));
  const names = await namesOf(
    scope,
    rented.map((tenancy) => tenancy.landlordPartyId),
  );
  return rows.map((row) => {
    const as: DeskCustomerRecordView['homes'][number]['as'] = [];
    if (jobPropertyIds.includes(row.id)) as.push('job');
    if (rented.some((tenancy) => tenancy.propertyId === row.id)) as.push('tenant');
    if (lets.includes(row.id)) as.push('landlord');
    return {
      propertyId: row.id,
      address: addressLine(row.address, row.postcode),
      as,
      tenancies: rented
        .filter((tenancy) => tenancy.propertyId === row.id)
        .map((tenancy) => ({
          tenancyId: tenancy.tenancyId,
          landlord: {
            landlordId: tenancy.landlordId,
            partyId: tenancy.landlordPartyId,
            name: names.get(tenancy.landlordPartyId)!,
          },
          startedAt: tenancy.startedAt.toISOString(),
          endedAt: tenancy.endedAt?.toISOString() ?? null,
        })),
    };
  });
}

/**
 * Their calls: those the provider reported against them, and the bridged ones to them. A bridge is
 * one call here, though the provider reports each of its legs.
 */
async function callsOf(
  scope: BusinessScope,
  partyId: string,
  files: RecordFiles,
): Promise<DeskCustomerRecordView['calls']> {
  const bridges = await scope.tx
    .select()
    .from(bridgeCalls)
    .where(and(eq(bridgeCalls.businessId, scope.businessId), eq(bridgeCalls.customerPartyId, partyId)));
  const bridged = bridges.flatMap((bridge) => (bridge.callId ? [bridge.callId] : []));
  const legs = new Set(bridges.flatMap((bridge) => [bridge.parentCallSid, bridge.customerCallSid]));
  const rows = (
    await scope.tx
      .select()
      .from(calls)
      .where(
        and(
          eq(calls.businessId, scope.businessId),
          bridged.length
            ? or(eq(calls.partyId, partyId), inArray(calls.id, bridged))
            : eq(calls.partyId, partyId),
        ),
      )
      .orderBy(desc(calls.occurredAt), desc(calls.id))
  ).filter((row) => bridged.includes(row.id) || !legs.has(row.providerCallId));
  const out = [];
  for (const row of rows) {
    const bridge = bridges.find((each) => each.callId === row.id);
    const turnId = bridge?.turnId ?? row.turnId;
    const [turn] = turnId
      ? await scope.tx
          .select({ body: turns.body, summary: turns.callSummary, redactedAt: turns.redactedAt })
          .from(turns)
          .where(and(eq(turns.businessId, scope.businessId), eq(turns.id, turnId)))
      : [];
    const words = turn && !turn.redactedAt ? turn : undefined;
    out.push({
      callId: row.id,
      at: row.occurredAt.toISOString(),
      direction: bridge?.direction ?? row.direction,
      status: row.status,
      durationSeconds: bridge?.durationSeconds ?? row.durationSeconds,
      transcript: words?.body.trim() || null,
      summary: words?.summary ?? null,
      recording: !!(await recordingUrl(scope, row.id, files)),
    });
  }
  return out;
}

/** The stored audio of one call, a bridge's included, or null when there is none to play. */
async function recordingDocument(scope: BusinessScope, callId: string) {
  const [call] = await scope.tx
    .select({ own: calls.recordingDocumentId, bridged: bridgeCalls.recordingDocumentId })
    .from(calls)
    .leftJoin(
      bridgeCalls,
      and(eq(bridgeCalls.businessId, calls.businessId), eq(bridgeCalls.callId, calls.id)),
    )
    .where(and(eq(calls.businessId, scope.businessId), eq(calls.id, callId)));
  const documentId = call?.own ?? call?.bridged;
  if (!documentId) return null;
  const [file] = await scope.tx
    .select({ storageKey: documents.storageKey, durability: documents.durability })
    .from(documents)
    .where(
      and(
        eq(documents.businessId, scope.businessId),
        eq(documents.id, documentId),
        eq(documents.kind, 'call_recording'),
        isNull(documents.erasedAt),
      ),
    );
  return file ?? null;
}

/** Null too while a store that keeps files has not yet copied this one. */
async function recordingUrl(
  scope: BusinessScope,
  callId: string,
  files: RecordFiles,
): Promise<string | null> {
  const file = await recordingDocument(scope, callId);
  return file ? urlOf(files, file) : null;
}

export async function deskCallRecording(
  scope: BusinessScope,
  callId: string,
  files: RecordFiles,
): Promise<{ url: string } | null> {
  const url = await recordingUrl(scope, callId, files);
  return url ? { url } : null;
}

async function emailsOf(scope: BusinessScope, partyId: string): Promise<DeskCustomerRecordView['emails']> {
  const addresses = (await addressesOfParty(scope, partyId))
    .filter((identifier) => identifier.kind === 'email')
    .map((identifier) => identifier.value);
  const rows = await scope.tx
    .select({
      emailId: emailLog.id,
      from: emailLog.fromAddress,
      subject: emailLog.subject,
      receivedAt: emailLog.receivedAt,
      unverified: emailLog.unverified,
    })
    .from(emailLog)
    .where(
      and(
        eq(emailLog.businessId, scope.businessId),
        isNull(emailLog.redactedAt),
        addresses.length
          ? or(eq(emailLog.partyId, partyId), inArray(sql`lower(${emailLog.fromAddress})`, addresses))
          : eq(emailLog.partyId, partyId),
      ),
    )
    .orderBy(desc(emailLog.receivedAt), desc(emailLog.id));
  return rows.map((row) => ({ ...row, receivedAt: row.receivedAt.toISOString() }));
}

async function firstContactOf(
  scope: BusinessScope,
  partyId: string,
): Promise<DeskCustomerRecordView['firstContact']> {
  const [first] = await scope.tx
    .select({ channel: turns.channel, at: turns.occurredAt })
    .from(turns)
    .innerJoin(
      conversations,
      and(eq(conversations.businessId, turns.businessId), eq(conversations.id, turns.conversationId)),
    )
    .where(
      and(
        eq(turns.businessId, scope.businessId),
        eq(conversations.partyId, partyId),
        eq(turns.direction, 'inbound'),
      ),
    )
    .orderBy(asc(turns.occurredAt), asc(turns.id))
    .limit(1);
  return first ? { channel: first.channel, at: first.at.toISOString() } : null;
}

/** Roles that make someone staff or a handyman, whose record this is not. A tenant or landlord has one. */
const TEAM_ROLES = ['owner', 'admin', 'operator', 'contractor'] as const;

/** Null for nobody here, and for one of the team who has no job of their own. `may.email` is who may read mail. */
export async function deskCustomerRecord(
  scope: BusinessScope,
  partyId: string,
  may: { email: boolean },
  files: RecordFiles,
): Promise<DeskCustomerRecordView | null> {
  if (!(await namesOf(scope, [partyId])).size) return null;
  const theirs = await scope.tx
    .select({ id: jobs.id, propertyId: jobs.propertyId })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), jobInvolves(partyId)));
  if (!theirs.length) {
    const [team] = await scope.tx
      .select({ id: roleAssignments.id })
      .from(roleAssignments)
      .where(
        and(
          eq(roleAssignments.businessId, scope.businessId),
          eq(roleAssignments.partyId, partyId),
          inArray(roleAssignments.role, [...TEAM_ROLES]),
          isNull(roleAssignments.revokedAt),
        ),
      )
      .limit(1);
    if (team) return null;
  }
  return {
    partyId,
    homes: await customerHomes(
      scope,
      partyId,
      theirs.flatMap((job) => (job.propertyId ? [job.propertyId] : [])),
    ),
    photos: await photosOf(
      scope,
      files,
      theirs.map((job) => job.id),
      partyId,
    ),
    notes: (await notesAbout(scope, { partyIds: [partyId] })).map(noteView),
    calls: await callsOf(scope, partyId, files),
    emails: may.email ? await emailsOf(scope, partyId) : [],
    firstContact: await firstContactOf(scope, partyId),
  };
}
