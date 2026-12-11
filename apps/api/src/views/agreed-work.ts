/**
 * What the customer agreed, as the job's handyman reads it: the version their payment bought, then
 * each version made by extra work they accepted. A version a person approved after that is not
 * agreed, so it is never shown in its place.
 */
import type { HandymanAgreedLine, HandymanAgreedWork } from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import { customerSuppliedIn, feedSupply, namesPrice, questionOwners, stillToConfirm } from '@handy-os/domain';
import { loadPaidCheckout } from '@handy-os/money';
import { loadQuoteVersion, materialSourceOf, type QuoteVersionView } from '@handy-os/quoting';
import { and, eq, inArray, isNotNull } from 'drizzle-orm';

const { checkouts, extraWork, jobs } = schema;

/** Stages at which the customer has not booked. */
const UNBOOKED: ReadonlySet<string> = new Set(['enquiry', 'scoping', 'chat_scoping', 'quoted']);

const words = (stored: unknown): string[] =>
  Array.isArray(stored)
    ? stored.filter((word): word is string => typeof word === 'string' && !!word.trim() && !namesPrice(word))
    : [];

function linesOf(version: QuoteVersionView): HandymanAgreedLine[] {
  const sold = version.lines.filter((line) => line.status !== 'declined');
  const about = sold.map((line) => ({ title: line.description, category: line.category }));
  const assumed = sold.map((line) => words(line.assumptions));
  const questions = [
    ...(Array.isArray(version.openQuestions) ? (version.openQuestions as unknown[]) : []).flatMap((item) => {
      const { question, field } = (item ?? {}) as { question?: unknown; field?: unknown };
      return typeof question === 'string' && !namesPrice(question)
        ? [{ question, field: typeof field === 'string' ? field : null }]
        : [];
    }),
    ...assumed.flat().flatMap((assumption) => {
      const question = stillToConfirm(assumption);
      return question ? [{ question, field: null }] : [];
    }),
  ];
  const checks = sold.map(() => new Set<string>());
  for (const item of questions) {
    const owners = questionOwners(item, about);
    // A question about no line in particular is a check on all of them.
    for (const index of owners.length ? owners : sold.keys()) checks[index]!.add(item.question);
  }
  return sold.map((line, index) => {
    // As on the Feed: a receipt is for something already bought, so there is nothing to bring.
    const materials = line.materials.filter((material) => materialSourceOf(material) !== 'receipt');
    const supply = feedSupply({ materials, assumptions: assumed[index]! });
    return {
      lineKey: line.lineKey,
      description: line.description,
      minutes: line.minutes,
      included: [
        ...new Set([
          ...words(line.scopeSteps),
          ...assumed[index]!.filter((word) => !stillToConfirm(word) && !customerSuppliedIn(word)),
        ]),
      ],
      notIncluded: words(line.notIncluded),
      supply: supply.by === 'none' ? null : supply.note,
      checkOnArrival: [...checks[index]!],
    };
  });
}

interface Agreement {
  versionId: string;
  /** Null for the version the first accepted extra work replaced, when no payment is on record. */
  on: Date | null;
  /** New line key to the agreed line it redoes. */
  replaced: Record<string, string>;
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

/** When each job's work was last agreed. A job with no agreement on record is left out. */
export async function agreedDates(
  scope: BusinessScope,
  jobIds: readonly string[],
): Promise<Map<string, string>> {
  if (!jobIds.length) return new Map();
  const paid = await scope.tx
    .select({ jobId: checkouts.jobId, on: checkouts.paidAt })
    .from(checkouts)
    .where(
      and(
        eq(checkouts.businessId, scope.businessId),
        inArray(checkouts.jobId, [...jobIds]),
        eq(checkouts.status, 'paid'),
      ),
    );
  const dates = new Map<string, Date>();
  for (const { jobId, on } of [...paid, ...(await acceptedExtras(scope, jobIds))]) {
    const held = dates.get(jobId);
    if (on && (!held || on > held)) dates.set(jobId, on);
  }
  return new Map([...dates].map(([jobId, on]) => [jobId, on.toISOString()]));
}

/**
 * The agreed work on a job, with what each later agreement added, changed or took off marked.
 * `standing` is the job's current version, shown only if approved and nothing has been agreed.
 * Whether the person asking may read the job is the caller's to check.
 */
export async function agreedWorkOf(
  scope: BusinessScope,
  jobId: string,
  standing: QuoteVersionView,
): Promise<HandymanAgreedWork | null> {
  const checkout = await loadPaidCheckout(scope, jobId);
  const extras: Agreement[] = await acceptedExtras(scope, [jobId]);
  let first: Agreement | null = checkout
    ? { versionId: checkout.quoteVersionId, on: checkout.paidAt, replaced: {} }
    : null;
  if (!first && extras.length) {
    const before = (await loadQuoteVersion(scope, extras[0]!.versionId))?.supersedesVersionId;
    if (before) first = { versionId: before, on: null, replaced: {} };
  }
  const agreements = first ? [first, ...extras] : extras;

  if (!agreements.length) {
    if (standing.status !== 'approved') return null;
    const [job] = await scope.tx
      .select({ stage: jobs.stage })
      .from(jobs)
      .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)));
    return {
      agreedOn: null,
      waitingForCustomer: !!job && UNBOOKED.has(job.stage),
      versionNo: standing.versionNo,
      lines: linesOf(standing),
      removed: [],
    };
  }

  let lines: HandymanAgreedLine[] = [];
  let versionNo = 0;
  let removed: HandymanAgreedWork['removed'] = [];
  for (const [index, agreement] of agreements.entries()) {
    const version = await loadQuoteVersion(scope, agreement.versionId);
    if (!version) continue;
    const next = linesOf(version);
    if (index > 0 && agreement.on) {
      const on = agreement.on.toISOString();
      const before = new Map(lines.map((line) => [line.lineKey, line]));
      const redone = new Set<string>();
      for (const line of next) {
        const oldKey = before.has(line.lineKey) ? line.lineKey : agreement.replaced[line.lineKey];
        const old = oldKey ? before.get(oldKey) : undefined;
        if (oldKey && old) redone.add(oldKey);
        if (!old) line.changed = { on, added: true };
        else if (workOf(old) !== workOf(line))
          line.changed = {
            on,
            added: false,
            ...(old.description !== line.description ? { was: old.description } : {}),
          };
        else if (old.changed) line.changed = old.changed;
      }
      removed = [
        ...removed,
        ...lines
          .filter((line) => !redone.has(line.lineKey))
          .map((line) => ({ description: line.description, on })),
      ];
    }
    lines = next;
    versionNo = version.versionNo;
  }
  const last = agreements.at(-1)!;
  return {
    agreedOn: last.on?.toISOString() ?? null,
    waitingForCustomer: false,
    versionNo,
    lines,
    removed,
  };
}

/** What makes a line a different piece of work. Checks are left out: a redraft words them afresh. */
const workOf = (line: HandymanAgreedLine): string =>
  JSON.stringify([line.description, line.minutes, line.included, line.notIncluded, line.supply]);
