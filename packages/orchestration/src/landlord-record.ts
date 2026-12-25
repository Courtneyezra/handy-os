/**
 * A landlord's homes and the repairs they pay for, as the record holds them: what their page and the
 * desk both answer from, so the two never disagree about where a repair stands. A job is theirs only
 * while they pay for it, a home only while it names them, and a tenant's number only while the tenant
 * still lives there.
 */
import {
  LANDLORD_REPAIR_STATES,
  quotePagePath,
  systemActor,
  type JobStage,
  type MyRepair,
} from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import { refundsOfJobs } from '@handy-os/desk';
import { addressLine, homesOf, phonesOfParties, repairLandlordStands } from '@handy-os/identity';
import { invoiceBalance } from '@handy-os/money';
import {
  createQuoteLink,
  findQuoteLinkForJob,
  loadQuoteVersion,
  quoteLinkStandingOf,
  shownPrice,
} from '@handy-os/quoting';
import { and, asc, desc, eq, inArray, isNotNull, isNull, ne, notInArray } from 'drizzle-orm';

const {
  bookings,
  homeIssues,
  invoices,
  jobCompletions,
  jobs,
  landlords,
  objectives,
  parties,
  payments,
  quoteVersions,
  quotes,
  tenancies,
} = schema;

const LINK_MAKER = systemActor('landlord_page');

export type Landlord = typeof landlords.$inferSelect;

/** The landlord a signed-in person is, or null. */
export async function landlordOfParty(scope: BusinessScope, partyId: string): Promise<Landlord | null> {
  const [row] = await scope.tx
    .select()
    .from(landlords)
    .where(and(eq(landlords.businessId, scope.businessId), eq(landlords.partyId, partyId)));
  return row ?? null;
}

const tenanciesOf = (scope: BusinessScope, landlordId: string) =>
  scope.tx
    .select()
    .from(tenancies)
    .where(and(eq(tenancies.businessId, scope.businessId), eq(tenancies.landlordId, landlordId)))
    .orderBy(asc(tenancies.startedAt), asc(tenancies.id));

export interface Held {
  landlord: Landlord;
  addresses: Map<string, string>;
  /** By home: the owner's party, where it is not the landlord. */
  owners: Map<string, string>;
  lived: Awaited<ReturnType<typeof tenanciesOf>>;
  phones: Map<string, string>;
}

export async function heldBy(scope: BusinessScope, landlord: Landlord): Promise<Held> {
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
export async function jobsOf(scope: BusinessScope, held: Held, jobId?: string) {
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

export type JobRow = Awaited<ReturnType<typeof jobsOf>>[number];

/** One repair as its landlord reads it, or null when the job is not (or not yet) one of theirs. */
export async function repairOf(
  scope: BusinessScope,
  held: Held,
  { job, title }: JobRow,
  now: Date,
): Promise<MyRepair | null> {
  if (!(await repairLandlordStands(scope, job.id))) return null;
  // Handy's approved price is what makes it a repair, whether or not the message carrying it went.
  const approved = await approvedVersionOf(scope, job.id);
  const [asked] = await scope.tx
    .select({ id: homeIssues.id })
    .from(homeIssues)
    .where(and(eq(homeIssues.businessId, scope.businessId), eq(homeIssues.jobId, job.id)))
    .limit(1);
  // A landlord writing to Handy opens a record of their own: it is a repair once it has an approved
  // price, and a draft Ben holds for review stays out of sight. One asked for from the home's list
  // shows at once, as waiting for its price.
  if (!job.tenantPartyId && !asked && UNPAID.includes(job.stage) && !approved) return null;
  let link = await findQuoteLinkForJob(scope, job.id);
  if (!link && approved) {
    const made = await createQuoteLink(scope, { quoteId: approved.quoteId, by: LINK_MAKER });
    link = { linkId: made.linkId, quoteId: made.quoteId, jobId: made.jobId, token: made.token };
  }
  const [completion] = await scope.tx
    .select()
    .from(jobCompletions)
    .where(and(eq(jobCompletions.businessId, scope.businessId), eq(jobCompletions.jobId, job.id)))
    .orderBy(desc(jobCompletions.completedAt))
    .limit(1);
  const signed = !!completion?.customerSignedAt;
  // The landlord's answer, a dispute included, is not the end: the job is Done only once the
  // completion check passed, and until then Ben's card may still hold it.
  const passed = completion?.validationStatus === 'passed';
  const onHold = signed && !passed;
  // A recorded check decides; a finished stage alone stands only for a job with no completion record.
  const done = completion ? passed : FINISHED.includes(job.stage);
  // An older closed job whose check still awaits her answer can be confirmed all the same.
  const toConfirm =
    !done &&
    !onHold &&
    !!completion &&
    (!job.closedAt || completion.validationStatus === 'awaiting_customer');
  const unpaid = !done && !onHold && !toConfirm && UNPAID.includes(job.stage);
  const signOff: MyRepair['signOff'] = !onHold
    ? 'none'
    : completion?.verdict === 'not_happy'
      ? 'asked'
      : 'checking';

  let price: MyRepair['price'] = null;
  if (unpaid && approved) {
    const { standing, versionId } = await quoteLinkStandingOf(scope, job.id, now);
    const version =
      (standing === 'open' || standing === 'expired') && versionId === approved.id
        ? await loadQuoteVersion(scope, approved.id)
        : null;
    if (version)
      price = {
        totalPence: (await shownPrice(scope, version)).totalPence,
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
  const owedPence =
    invoice && invoice.status === 'open'
      ? Math.max(0, (await invoiceBalance(scope, invoice.id)).outstandingPence)
      : 0;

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
    quotePath: link && approved && !done ? quotePagePath(link.token) : null,
    toConfirm,
    booking,
    paidPence,
    invoicePence: invoice?.totalGrossPence ?? null,
    finishedAt: done
      ? ((completion?.customerSignedAt ?? completion?.completedAt ?? job.closedAt)?.toISOString() ?? null)
      : (completion?.completedAt.toISOString() ?? null),
    confirmed: signed && completion?.verdict !== 'not_happy',
    signOff,
    owedPence,
    payUrl: owedPence > 0 ? (invoice?.balancePayUrl ?? null) : null,
  };
}

/** The job's newest version a person approved, or null while Handy's price has not been approved. */
async function approvedVersionOf(scope: BusinessScope, jobId: string) {
  const [version] = await scope.tx
    .select({ id: quoteVersions.id, quoteId: quoteVersions.quoteId })
    .from(quoteVersions)
    .innerJoin(
      quotes,
      and(eq(quotes.businessId, quoteVersions.businessId), eq(quotes.id, quoteVersions.quoteId)),
    )
    .where(
      and(
        eq(quoteVersions.businessId, scope.businessId),
        eq(quotes.jobId, jobId),
        eq(quoteVersions.status, 'approved'),
        isNotNull(quoteVersions.approvedBy),
      ),
    )
    .orderBy(desc(quoteVersions.versionNo))
    .limit(1);
  return version ?? null;
}

export async function invoiceOf(scope: BusinessScope, jobId: string) {
  const [invoice] = await scope.tx
    .select()
    .from(invoices)
    .where(
      and(eq(invoices.businessId, scope.businessId), eq(invoices.jobId, jobId), ne(invoices.status, 'void')),
    )
    .orderBy(desc(invoices.number))
    .limit(1);
  return invoice ?? null;
}

export async function repairsOf(scope: BusinessScope, held: Held, now: Date): Promise<MyRepair[]> {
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
