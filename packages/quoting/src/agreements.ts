/**
 * What the customer agreed on a job, as a chain: the version their payment bought, then each version
 * made by extra work they accepted and each lot of options they added after booking. A version a
 * person approved after that is not agreed, so it is never read in its place. The handyman's agreed
 * work and the lists of parts made for a job both read this chain.
 */
import { schema, type BusinessScope } from '@handy-os/db';
import { loadPaidCheckout } from '@handy-os/money';
import { and, eq, inArray, isNotNull } from 'drizzle-orm';
import { loadQuoteVersion, type QuoteLineView } from './quotes';
import { optionsAddedAfterBooking, serviceOptionOfLine } from './service-options';

const { events, extraWork, quoteVersions } = schema;

export interface Agreement {
  versionId: string;
  /** Null for the version the first accepted extra work replaced, when no payment is on record. */
  on: Date | null;
  /** New line key to the agreed line it redoes. */
  replaced: Record<string, string>;
  /** Set when the agreement is options added to `versionId` after booking, rather than the version. */
  options?: ReadonlySet<string>;
}

async function acceptedExtras(scope: BusinessScope, jobIds: readonly string[]) {
  const rows = await scope.tx
    .select({
      jobId: extraWork.jobId,
      versionId: extraWork.quoteVersionId,
      replaced: extraWork.replacedLines,
      answer: extraWork.answer,
      createdAt: extraWork.createdAt,
    })
    .from(extraWork)
    .where(
      and(
        eq(extraWork.businessId, scope.businessId),
        inArray(extraWork.jobId, [...jobIds]),
        eq(extraWork.status, 'accepted'),
        isNotNull(extraWork.quoteVersionId),
      ),
    );
  return rows
    .map((row) => ({
      jobId: row.jobId,
      versionId: row.versionId!,
      replaced: row.replaced,
      on: row.answer ? new Date(row.answer.at) : row.createdAt,
    }))
    .sort((a, b) => a.on.getTime() - b.on.getTime());
}

/** The options the customer added after booking, each lot with the version it joined. */
async function addedOptions(scope: BusinessScope, jobIds: readonly string[]) {
  const rows = await scope.tx
    .select({
      jobId: events.jobId,
      versionId: quoteVersions.id,
      pricing: quoteVersions.pricing,
      payload: events.payload,
      on: events.occurredAt,
    })
    .from(events)
    .innerJoin(
      quoteVersions,
      and(eq(quoteVersions.businessId, events.businessId), eq(quoteVersions.id, events.subjectId)),
    )
    .where(
      and(
        eq(events.businessId, scope.businessId),
        inArray(events.jobId, [...jobIds]),
        eq(events.type, 'quote.service_options_chosen'),
      ),
    );
  return rows.flatMap((row) => {
    // The same event records a choice made at booking, which the paid version already stands for.
    const after: readonly string[] = optionsAddedAfterBooking(row);
    const options = (row.payload as { options: string[] }).options.filter((o) => after.includes(o));
    return options.length
      ? [{ jobId: row.jobId!, versionId: row.versionId, replaced: {}, on: row.on, options: new Set(options) }]
      : [];
  });
}

/** Everything agreed after the payment, oldest first. */
export async function laterAgreements(scope: BusinessScope, jobIds: readonly string[]) {
  const [extras, added] = [await acceptedExtras(scope, jobIds), await addedOptions(scope, jobIds)];
  return [...extras, ...added].sort((a, b) => a.on.getTime() - b.on.getTime());
}

/** The job's agreements in order: the paid version first, then each later one. Empty with nothing agreed. */
export async function agreementsOf(
  scope: BusinessScope,
  jobId: string,
): Promise<{ agreements: Agreement[]; later: Agreement[] }> {
  const checkout = await loadPaidCheckout(scope, jobId);
  const later: Agreement[] = await laterAgreements(scope, [jobId]);
  let first: Agreement | null = checkout
    ? { versionId: checkout.quoteVersionId, on: checkout.paidAt, replaced: {} }
    : null;
  if (!first && later.length) {
    const before = (await loadQuoteVersion(scope, later[0]!.versionId))?.supersedesVersionId;
    if (before) first = { versionId: before, on: null, replaced: {} };
  }
  return { agreements: first ? [first, ...later] : later, later };
}

export interface AgreedLine {
  /** The version the line stands in. */
  versionId: string;
  line: QuoteLineView;
}

/**
 * The lines the customer agreed, as the chain leaves them: each version replaces what stood, and
 * options added after booking join the lines. The version the last agreement named is `versionId`.
 * Null when nothing is agreed.
 */
export async function agreedLinesOf(
  scope: BusinessScope,
  jobId: string,
): Promise<{ versionId: string; lines: AgreedLine[] } | null> {
  const { agreements, later } = await agreementsOf(scope, jobId);
  if (!agreements.length) return null;
  let lines: AgreedLine[] = [];
  let versionId = agreements[0]!.versionId;
  for (const agreement of agreements) {
    const version = await loadQuoteVersion(scope, agreement.versionId);
    if (!version) continue;
    const sold = version.lines.filter((line) => line.status !== 'declined');
    if (agreement.options) {
      const options = agreement.options;
      lines = [
        ...lines,
        ...sold
          .filter((line) => options.has(serviceOptionOfLine(line) ?? ''))
          .map((line) => ({ versionId: version.id, line })),
      ];
    } else {
      // Options added to this version later are their own agreement.
      const joined = new Set(
        later.flatMap((one) => (one.versionId === version.id ? [...(one.options ?? [])] : [])),
      );
      lines = sold
        .filter((line) => !joined.has(serviceOptionOfLine(line) ?? ''))
        .map((line) => ({ versionId: version.id, line }));
    }
    versionId = version.id;
  }
  return { versionId, lines };
}
