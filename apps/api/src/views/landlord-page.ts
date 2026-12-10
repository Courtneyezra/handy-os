/**
 * What a signed-in landlord reads: their repairs, homes, visits, costs and papers. Every read starts
 * from the landlord who is signed in: a job is theirs only while they pay for it, a home only while
 * it names them, and a tenant's number only while the tenant still lives there.
 */
import {
  HOME_PAPER_DUE_DAYS,
  invoicePdfPath,
  RENTAL_UPDATE_DAYS,
  LANDLORD_REPAIR_STATES,
  quotePagePath,
  type JobStage,
  type MyCost,
  type MyHome,
  type MyLandlordView,
  type MyPaper,
  type MySortedIssue,
  type MyWish,
  type MyRepair,
  type MyRepairDetail,
  type MyVisit,
  type HomeRecordView,
} from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import { refundsOfJobs } from '@handy-os/desk';
import { keptFromLandlord, rentalAnswers } from '@handy-os/domain';
import { addressLine, homesOf, phonesOfParties, repairLandlordStands } from '@handy-os/identity';
import { activePlanHomeIds, invoicePdfTokenOfJob, renderHomeRecordPdf } from '@handy-os/money';
import {
  entriesUpdated,
  homeFilesOf,
  homeIssuesOf,
  nightVisitsOfHome,
  papersOfLandlord,
  signDocumentRead,
  type ObjectStore,
} from '@handy-os/orchestration';
import { findQuoteLinkForJob, lastSentQuote, quoteLinkStandingOf, shownPrice } from '@handy-os/quoting';
import { ukDay } from '@handy-os/scheduling';
import { and, asc, desc, eq, inArray, isNull, notInArray } from 'drizzle-orm';
import { absoluteObjectUrl, photoSigner } from '../object-url';
import { landlordOpenVisit } from './home-visits';
import { customerMediaOfJob } from './media';

const {
  bookings,
  businesses,
  conversations,
  documents,
  homeVisitChecks,
  homeVisits,
  invoices,
  jobCompletions,
  jobs,
  landlords,
  objectives,
  parties,
  payments,
  properties,
  senderIdentities,
  tenancies,
  turns,
} = schema;

type Landlord = typeof landlords.$inferSelect;

/** The landlord a signed-in person is, or null. */
export async function landlordOfParty(scope: BusinessScope, partyId: string): Promise<Landlord | null> {
  const [row] = await scope.tx
    .select()
    .from(landlords)
    .where(and(eq(landlords.businessId, scope.businessId), eq(landlords.partyId, partyId)));
  return row ?? null;
}

const nameOf = async (scope: BusinessScope, partyId: string): Promise<string> => {
  const [row] = await scope.tx
    .select({ name: parties.displayName })
    .from(parties)
    .where(and(eq(parties.businessId, scope.businessId), eq(parties.id, partyId)));
  return row!.name;
};

const whatsappOf = async (scope: BusinessScope): Promise<string | null> => {
  const [row] = await scope.tx
    .select({ address: senderIdentities.address })
    .from(senderIdentities)
    .where(
      and(
        eq(senderIdentities.businessId, scope.businessId),
        eq(senderIdentities.channel, 'whatsapp'),
        isNull(senderIdentities.retiredAt),
      ),
    );
  return row?.address ?? null;
};

const tenanciesOf = (scope: BusinessScope, landlordId: string) =>
  scope.tx
    .select()
    .from(tenancies)
    .where(and(eq(tenancies.businessId, scope.businessId), eq(tenancies.landlordId, landlordId)))
    .orderBy(asc(tenancies.startedAt), asc(tenancies.id));

interface Held {
  landlord: Landlord;
  addresses: Map<string, string>;
  /** By home: the owner's party, where it is not the landlord. */
  owners: Map<string, string>;
  lived: Awaited<ReturnType<typeof tenanciesOf>>;
  phones: Map<string, string>;
}

async function heldBy(scope: BusinessScope, landlord: Landlord): Promise<Held> {
  const homes = await homesOf(scope, landlord.partyId);
  const lived = await tenanciesOf(scope, landlord.id);
  return {
    landlord,
    addresses: new Map(homes.map((home) => [home.propertyId, addressLine(home.address, home.postcode)])),
    // The owner a manager named; a home the landlord owns themselves has none to show.
    owners: new Map(
      homes.flatMap((home) =>
        home.ownerPartyId && home.ownerPartyId !== landlord.partyId
          ? [[home.propertyId, home.ownerPartyId] as const]
          : [],
      ),
    ),
    lived,
    // Only the numbers of people living there now are ever read.
    phones: await phonesOfParties(
      scope,
      lived.filter((tenancy) => !tenancy.endedAt).map((tenancy) => tenancy.tenantPartyId),
    ),
  };
}

const UNPAID: readonly JobStage[] = ['enquiry', 'scoping', 'chat_scoping', 'quoted'];
const FINISHED: readonly JobStage[] = ['done', 'closed'];

/** The jobs this landlord pays for at their homes, newest first. */
async function jobsOf(scope: BusinessScope, held: Held, jobId?: string) {
  if (!held.addresses.size) return [];
  return scope.tx
    .select({ job: jobs, title: objectives.title })
    .from(jobs)
    .innerJoin(
      objectives,
      and(eq(objectives.businessId, jobs.businessId), eq(objectives.id, jobs.objectiveId)),
    )
    .where(
      and(
        eq(jobs.businessId, scope.businessId),
        eq(jobs.customerPartyId, held.landlord.partyId),
        inArray(jobs.propertyId, [...held.addresses.keys()]),
        notInArray(jobs.stage, ['cancelled', 'not_serviceable']),
        ...(jobId ? [eq(jobs.id, jobId)] : []),
      ),
    )
    .orderBy(desc(jobs.createdAt), desc(jobs.id));
}

type JobRow = Awaited<ReturnType<typeof jobsOf>>[number];

/** One repair as its landlord reads it, or null when the job is not (or not yet) one of theirs. */
async function repairOf(
  scope: BusinessScope,
  held: Held,
  { job, title }: JobRow,
  now: Date,
): Promise<MyRepair | null> {
  if (!(await repairLandlordStands(scope, job.id))) return null;
  const link = await findQuoteLinkForJob(scope, job.id);
  const sent = link ? await lastSentQuote(scope, link.quoteId) : null;
  // A landlord writing to Handy opens a record of their own: it is a repair once it has a price.
  if (!job.tenantPartyId && UNPAID.includes(job.stage) && !sent) return null;
  const [completion] = await scope.tx
    .select()
    .from(jobCompletions)
    .where(and(eq(jobCompletions.businessId, scope.businessId), eq(jobCompletions.jobId, job.id)))
    .orderBy(desc(jobCompletions.completedAt))
    .limit(1);
  const confirmed = !!completion?.customerSignedAt;
  const done = confirmed || FINISHED.includes(job.stage);
  const toConfirm = !done && !!completion && !job.closedAt;
  const unpaid = !done && !toConfirm && UNPAID.includes(job.stage);

  let price: MyRepair['price'] = null;
  if (unpaid && sent) {
    const { standing, versionId } = await quoteLinkStandingOf(scope, job.id, now);
    if ((standing === 'open' || standing === 'expired') && versionId === sent.id)
      price = {
        totalPence: (await shownPrice(scope, sent)).totalPence,
        days: job.tenantDays ?? [],
        lapsed: standing === 'expired',
      };
  }

  let booking: MyRepair['booking'] = null;
  if (!unpaid) {
    const [booked] = await scope.tx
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
    booking = { day: booked?.day ?? null, handyman: booked?.handyman.split(' ')[0] ?? null };
  }

  const paid = await scope.tx
    .select({ amountPence: payments.amountPence })
    .from(payments)
    .where(and(eq(payments.businessId, scope.businessId), eq(payments.jobId, job.id)));
  const refunded = await refundsOfJobs(scope, [job.id]);
  const paidPence =
    paid.reduce((sum, row) => sum + row.amountPence, 0) -
    refunded.reduce((sum, row) => sum + row.amountPence, 0);
  const invoice = done ? await invoiceOf(scope, job.id) : null;

  // The newest tenancy of this tenant at this home: whether they live there now decides their number.
  const tenancy = job.tenantPartyId
    ? held.lived
        .filter((t) => t.tenantPartyId === job.tenantPartyId && t.propertyId === job.propertyId)
        .at(-1)
    : undefined;
  const movedOut = !tenancy || !!tenancy.endedAt;

  return {
    jobId: job.id,
    title,
    propertyId: job.propertyId!,
    address: held.addresses.get(job.propertyId!)!,
    state: done ? 'done' : toConfirm || price ? 'needs_yes' : unpaid ? 'with_handy' : 'booked',
    step: done ? 'done' : price ? 'priced' : unpaid ? 'reported' : 'booked',
    tenant: job.tenantPartyId
      ? {
          name: tenancy?.givenName || 'Tenant',
          mobile: movedOut ? null : (held.phones.get(job.tenantPartyId) ?? null),
          movedOut,
        }
      : null,
    reportedAt: job.createdAt.toISOString(),
    price,
    quotePath: link && sent && !done ? quotePagePath(link.token) : null,
    toConfirm,
    booking,
    paidPence,
    invoicePence: invoice?.totalGrossPence ?? null,
    finishedAt: done
      ? ((completion?.customerSignedAt ?? completion?.completedAt ?? job.closedAt)?.toISOString() ?? null)
      : (completion?.completedAt.toISOString() ?? null),
    confirmed,
  };
}

async function invoiceOf(scope: BusinessScope, jobId: string) {
  const [invoice] = await scope.tx
    .select()
    .from(invoices)
    .where(and(eq(invoices.businessId, scope.businessId), eq(invoices.jobId, jobId)))
    .orderBy(desc(invoices.number))
    .limit(1);
  return invoice ?? null;
}

async function repairsOf(scope: BusinessScope, held: Held, now: Date): Promise<MyRepair[]> {
  const repairs: MyRepair[] = [];
  for (const row of await jobsOf(scope, held)) {
    const repair = await repairOf(scope, held, row, now);
    if (repair) repairs.push(repair);
  }
  // The sort is stable, so each state keeps newest first.
  return repairs.sort(
    (a, b) => LANDLORD_REPAIR_STATES.indexOf(a.state) - LANDLORD_REPAIR_STATES.indexOf(b.state),
  );
}

/** Every payment for a repair at their homes, and every refund of one, newest first. */
async function costsOf(scope: BusinessScope, held: Held): Promise<(MyCost & { propertyId: string })[]> {
  const rows = await jobsOf(scope, held);
  if (!rows.length) return [];
  const jobIds = rows.map((row) => row.job.id);
  const paid = await scope.tx
    .select({
      jobId: payments.jobId,
      paidOn: payments.taxPoint,
      amountPence: payments.amountPence,
      invoiceNumber: invoices.number,
    })
    .from(payments)
    .innerJoin(
      invoices,
      and(eq(invoices.businessId, payments.businessId), eq(invoices.id, payments.invoiceId)),
    )
    .where(and(eq(payments.businessId, scope.businessId), inArray(payments.jobId, jobIds)));
  const refunds = (await refundsOfJobs(scope, jobIds)).map((refund) => ({
    jobId: refund.jobId,
    paidOn: ukDay(refund.at),
    amountPence: -refund.amountPence,
    invoiceNumber: paid.find((row) => row.jobId === refund.jobId)!.invoiceNumber,
  }));
  return [...paid, ...refunds]
    .map(({ jobId, ...line }) => {
      const { job, title } = rows.find((row) => row.job.id === jobId)!;
      return {
        ...line,
        repair: title,
        propertyId: job.propertyId!,
        address: held.addresses.get(job.propertyId!)!,
      };
    })
    .sort((a, b) => b.paidOn.localeCompare(a.paidOn) || b.invoiceNumber - a.invoiceNumber);
}

const daysAfter = (day: string, days: number) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

interface HomeFacts {
  bedrooms: number | null;
  noGas: boolean;
  dwellingType: string | null;
}

async function factsOf(scope: BusinessScope, propertyIds: string[]): Promise<Map<string, HomeFacts>> {
  const rows = propertyIds.length
    ? await scope.tx
        .select({
          id: properties.id,
          bedrooms: properties.bedrooms,
          noGas: properties.noGas,
          dwellingType: properties.propertyType,
        })
        .from(properties)
        .where(and(eq(properties.businessId, scope.businessId), inArray(properties.id, propertyIds)))
    : [];
  return new Map(rows.map(({ id, ...facts }) => [id, facts]));
}

/** The rental database's questions Handy's record answers for one home. */
function rentalOf(
  held: Held,
  propertyId: string,
  address: string,
  papers: Parameters<typeof rentalAnswers>[0]['papers'],
  facts: HomeFacts,
) {
  return rentalAnswers({
    address,
    dwellingType: facts.dwellingType,
    bedrooms: facts.bedrooms,
    noGas: facts.noGas,
    let: held.lived.some((tenancy) => tenancy.propertyId === propertyId && !tenancy.endedAt),
    papers,
  });
}

/** A plan home's record as a PDF; null when the home is not the landlord's or not on their plan. */
export async function myHomeRecord(
  scope: BusinessScope,
  partyId: string,
  propertyId: string,
  now: Date,
): Promise<HomeRecordView | null> {
  const landlord = await landlordOfParty(scope, partyId);
  if (!landlord) return null;
  const held = await heldBy(scope, landlord);
  const address = held.addresses.get(propertyId);
  if (!address || !(await activePlanHomeIds(scope, landlord.id)).includes(propertyId)) return null;
  const papers = (await papersOfLandlord(scope, landlord.id)).filter(
    (paper) => paper.propertyId === propertyId,
  );
  // The same pick as the panel's: the latest run-out date, and the newest filed among equals.
  const kinds = new Set<string>();
  const current = papers
    .toSorted((a, b) => b.dueOn.localeCompare(a.dueOn))
    .filter((paper) => !kinds.has(paper.kind) && kinds.add(paper.kind));
  const facts = (await factsOf(scope, [propertyId])).get(propertyId)!;
  const rows = rentalOf(held, propertyId, address, current, facts);
  const [business] = await scope.tx
    .select({ name: businesses.tradingName })
    .from(businesses)
    .where(eq(businesses.id, scope.businessId));
  const bytes = await renderHomeRecordPdf({
    business: business!.name,
    address,
    producedOn: ukDay(now),
    rows,
  });
  return {
    filename: 'home-record.pdf',
    pdfBase64: Buffer.from(bytes).toString('base64'),
  };
}

/** The paper of each kind that runs out last, for each home: an old one filed late replaces nothing. */
async function currentPapers(
  scope: BusinessScope,
  held: Held,
  store: ObjectStore,
  requestUrl: string,
  now: Date,
): Promise<Map<string, MyPaper[]>> {
  const today = ukDay(now);
  const out = new Map<string, MyPaper[]>();
  const seen = new Set<string>();
  const filed = await papersOfLandlord(scope, held.landlord.id);
  const updated = await entriesUpdated(
    scope,
    filed.map((paper) => paper.paperId),
  );
  for (const paper of filed.toSorted((a, b) => b.dueOn.localeCompare(a.dueOn))) {
    const slot = `${paper.propertyId}:${paper.kind}`;
    if (seen.has(slot) || !held.addresses.has(paper.propertyId)) continue;
    seen.add(slot);
    const signed = paper.erasedAt ? null : await signDocumentRead(store, paper);
    out.set(paper.propertyId, [
      ...(out.get(paper.propertyId) ?? []),
      {
        paperId: paper.paperId,
        kind: paper.kind,
        dueOn: paper.dueOn,
        issuedOn: paper.issuedOn,
        reference: paper.reference,
        givenToTenant: paper.givenToTenant,
        updatePending:
          !updated.has(paper.paperId) &&
          paper.createdAt.getTime() > now.getTime() - RENTAL_UPDATE_DAYS * 86_400_000,
        due: paper.dueOn <= daysAfter(today, HOME_PAPER_DUE_DAYS),
        overdue: paper.dueOn < today,
        url: signed ? absoluteObjectUrl(requestUrl, signed) : null,
      },
    ]);
  }
  for (const papers of out.values()) papers.sort((a, b) => a.dueOn.localeCompare(b.dueOn));
  return out;
}

async function visitsOf(scope: BusinessScope, held: Held, now: Date): Promise<MyVisit[]> {
  const out: MyVisit[] = [];
  for (const [propertyId, address] of held.addresses) {
    const open = await landlordOpenVisit(scope, held.landlord.id, propertyId, now);
    const [last] = await scope.tx
      .select()
      .from(homeVisits)
      .where(
        and(
          eq(homeVisits.businessId, scope.businessId),
          eq(homeVisits.landlordId, held.landlord.id),
          eq(homeVisits.propertyId, propertyId),
          eq(homeVisits.status, 'done'),
        ),
      )
      .orderBy(desc(homeVisits.finishedAt))
      .limit(1);
    const checks = last
      ? await scope.tx
          .select()
          .from(homeVisitChecks)
          .where(
            and(
              eq(homeVisitChecks.businessId, scope.businessId),
              eq(homeVisitChecks.visitId, last.id),
              isNull(homeVisitChecks.redactedAt),
            ),
          )
          .orderBy(asc(homeVisitChecks.position))
      : [];
    if (!open && !last) continue;
    out.push({
      propertyId,
      address,
      open,
      last: last
        ? {
            finishedAt: last.finishedAt!.toISOString(),
            checks: checks.flatMap(({ kind, name, state, note }) =>
              state && state !== 'not_here' ? [{ kind, name, state, note }] : [],
            ),
          }
        : null,
    });
  }
  return out;
}

/**
 * What this landlord's tenants reported that needed no call-out, and the requests waiting on their
 * homes. Only homes the landlord still holds, and no words a tenant's erasure took down.
 */
async function issuesOf(
  scope: BusinessScope,
  held: Held,
): Promise<{ sorted: MySortedIssue[]; wishes: MyWish[] }> {
  const sorted: MySortedIssue[] = [];
  const wishes: MyWish[] = [];
  for (const issue of await homeIssuesOf(scope, held.landlord.id)) {
    const address = held.addresses.get(issue.propertyId);
    if (!address) continue;
    const stay = held.lived.findLast(
      (tenancy) =>
        tenancy.tenantPartyId === issue.tenantPartyId &&
        tenancy.propertyId === issue.propertyId &&
        !tenancy.endedAt,
    );
    const common = {
      issueId: issue.id,
      propertyId: issue.propertyId,
      address,
      title: issue.title,
      tenant: stay?.givenName || null,
    };
    if (issue.kind === 'sorted')
      sorted.push({
        ...common,
        sortedAt: (issue.settledAt ?? issue.createdAt).toISOString(),
        reopened: issue.status === 'reopened',
      });
    else
      wishes.push({
        ...common,
        askedAt: issue.createdAt.toISOString(),
        state: issue.status === 'next_visit' ? 'next_visit' : issue.status === 'priced' ? 'priced' : 'wished',
        jobId: issue.jobId,
      });
  }
  return { sorted, wishes };
}

export async function myLandlord(
  scope: BusinessScope,
  partyId: string,
  store: ObjectStore,
  requestUrl: string,
  now: Date,
): Promise<MyLandlordView | null> {
  const landlord = await landlordOfParty(scope, partyId);
  if (!landlord) return null;
  const held = await heldBy(scope, landlord);
  const repairs = await repairsOf(scope, held, now);
  const costs = await costsOf(scope, held);
  const papers = await currentPapers(scope, held, store, requestUrl, now);
  const thisYear = ukDay(now).slice(0, 4);
  const files = await homeFilesOf(scope, [...held.addresses.keys()], photoSigner(store, requestUrl));
  const homes: MyHome[] = [];
  const onPlan = new Set(await activePlanHomeIds(scope, landlord.id));
  const facts = await factsOf(scope, [...held.addresses.keys()]);
  const sign = photoSigner(store, requestUrl);
  const ownerNames = new Map<string, string>();
  for (const [propertyId, partyId] of held.owners) ownerNames.set(propertyId, await nameOf(scope, partyId));
  for (const [propertyId, address] of held.addresses)
    homes.push({
      propertyId,
      address,
      ownerName: ownerNames.get(propertyId) ?? null,
      bedrooms: facts.get(propertyId)!.bedrooms,
      dwellingType: facts.get(propertyId)!.dwellingType,
      noGas: facts.get(propertyId)!.noGas,
      rental: onPlan.has(propertyId)
        ? rentalOf(held, propertyId, address, papers.get(propertyId) ?? [], facts.get(propertyId)!)
        : null,
      tenants: held.lived
        .filter((tenancy) => tenancy.propertyId === propertyId && !tenancy.endedAt)
        .map((tenancy) => ({
          name: tenancy.givenName || 'Tenant',
          mobile: held.phones.get(tenancy.tenantPartyId) ?? null,
        })),
      openRepairs: repairs.filter((repair) => repair.propertyId === propertyId && repair.state !== 'done')
        .length,
      papers: papers.get(propertyId) ?? [],
      yearPence: costs
        .filter((cost) => cost.propertyId === propertyId && cost.paidOn.startsWith(thisYear))
        .reduce((sum, cost) => sum + cost.amountPence, 0),
      file: files.get(propertyId)!,
      nightVisits: (await nightVisitsOfHome(scope, propertyId, sign, 'taken')).map((visit) => ({
        visitId: visit.id,
        state: visit.status,
        handyman: visit.handymanName,
        pricePence: visit.pricePence,
        reportedAt: visit.reportedAt.toISOString(),
        acceptedAt: visit.acceptedAt?.toISOString() ?? null,
        arrivalAt: visit.arrivalAt?.toISOString() ?? null,
        reachedAt: visit.reachedAt?.toISOString() ?? null,
        safeAt: visit.safeAt?.toISOString() ?? null,
        photos: visit.photos.map((photo) => ({ photoId: photo.id, kind: photo.kind, url: photo.url })),
      })),
    });
  const [business] = await scope.tx
    .select({ name: businesses.tradingName })
    .from(businesses)
    .where(eq(businesses.id, scope.businessId));
  return {
    name: await nameOf(scope, landlord.partyId),
    business: business!.name,
    manager: landlord.kind === 'manager',
    whatsapp: await whatsappOf(scope),
    repairs,
    homes,
    visits: await visitsOf(scope, held, now),
    costs: costs.map(({ propertyId: _, ...cost }) => cost),
    ...(await issuesOf(scope, held)),
  };
}

/**
 * The tenant's chat about a repair: only what passed between the tenant and Handy about this job,
 * from when the tenant had been told their landlord sees it until they moved out.
 */
async function messagesOf(
  scope: BusinessScope,
  held: Held,
  job: JobRow['job'],
): Promise<Pick<MyRepairDetail, 'messages' | 'messagesHeld'>> {
  if (!job.tenantPartyId) return { messages: [], messagesHeld: null };
  const stays = held.lived.filter(
    (t) => t.tenantPartyId === job.tenantPartyId && t.propertyId === job.propertyId,
  );
  const told = stays.flatMap((t) => (t.welcomedAt ? [t.welcomedAt.getTime()] : []));
  if (!told.length) return { messages: [], messagesHeld: 'tenant_not_welcomed' };
  const since = Math.min(...told);
  const latest = stays.at(-1)!;
  const rows = await scope.tx
    .select({
      direction: turns.direction,
      channel: turns.channel,
      status: turns.status,
      body: turns.body,
      at: turns.occurredAt,
    })
    .from(turns)
    .innerJoin(
      conversations,
      and(eq(conversations.businessId, turns.businessId), eq(conversations.id, turns.conversationId)),
    )
    .where(
      and(
        eq(turns.businessId, scope.businessId),
        eq(turns.jobId, job.id),
        eq(conversations.partyId, job.tenantPartyId),
        isNull(turns.redactedAt),
      ),
    )
    .orderBy(asc(turns.occurredAt), asc(turns.id));
  const read = rows.filter(
    (row) =>
      row.at.getTime() >= since &&
      (!latest.endedAt || row.at <= latest.endedAt) &&
      // Words that never reached the tenant are not part of their chat.
      (row.direction === 'inbound' || row.status === 'sent' || row.status === 'delivered'),
  );
  const kept = keptFromLandlord(
    read.map((row) => ({ from: row.direction === 'inbound' ? 'tenant' : 'handy', words: row.body })),
    await nameOf(scope, held.landlord.partyId),
  );
  return {
    messagesHeld: null,
    messages: read.map((row, index) => {
      const from = row.direction === 'inbound' ? ('tenant' as const) : ('handy' as const);
      const at = row.at.toISOString();
      // A call's words are a transcript nobody has read for what it says of the landlord.
      if (row.channel === 'call') return { from, at, kind: 'call' as const, body: '' };
      if (kept[index]) return { from, at, kind: 'withheld' as const, body: '' };
      return { from, at, kind: 'message' as const, body: row.body };
    }),
  };
}

export async function myRepair(
  scope: BusinessScope,
  partyId: string,
  jobId: string,
  store: ObjectStore,
  requestUrl: string,
  now: Date,
): Promise<MyRepairDetail | null> {
  const landlord = await landlordOfParty(scope, partyId);
  if (!landlord) return null;
  const held = await heldBy(scope, landlord);
  const [row] = await jobsOf(scope, held, jobId);
  const repair = row ? await repairOf(scope, held, row, now) : null;
  if (!row || !repair) return null;

  const theirs = await customerMediaOfJob(scope, { jobId });
  const work = await scope.tx
    .select({ storageKey: documents.storageKey, durability: documents.durability })
    .from(documents)
    .where(
      and(
        eq(documents.businessId, scope.businessId),
        eq(documents.jobId, jobId),
        inArray(documents.kind, ['before', 'after']),
        isNull(documents.erasedAt),
      ),
    )
    .orderBy(asc(documents.createdAt), asc(documents.id));
  const photos: MyRepairDetail['photos'] = [];
  for (const file of [...theirs, ...work.map((file) => ({ ...file, media: 'photo' as const }))]) {
    const durability = file.durability as 'stored' | 'local_only';
    const signed = await signDocumentRead(store, { storageKey: file.storageKey, durability });
    if (signed) photos.push({ url: absoluteObjectUrl(requestUrl, signed), media: file.media });
  }

  const invoice = repair.state === 'done' ? await invoiceOf(scope, jobId) : null;
  const token = invoice ? await invoicePdfTokenOfJob(scope, jobId) : null;
  return {
    repair,
    whatsapp: await whatsappOf(scope),
    ...(await messagesOf(scope, held, row.job)),
    photos,
    invoice: invoice
      ? {
          number: invoice.number,
          totalPence: invoice.totalGrossPence,
          url: token ? absoluteObjectUrl(requestUrl, invoicePdfPath(token)) : null,
        }
      : null,
  };
}
