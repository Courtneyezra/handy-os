/**
 * What happened to the quote links that were opened: which variant of each page test the link was
 * first opened under, whether the job was paid for, and the desk's reading of whose property it is.
 * The measuring agent reads it. The founder's who-books screen keeps its own reading of first opens
 * over its own window, so the two do not count the same links.
 *
 * Read only. Ids and closed words; the customer's words are never read.
 */
import {
  MEASURING_AGENT_GROUPS,
  type MeasuringAgentGroup,
  type QuotePageExperiment,
} from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import { and, eq, inArray, sql } from 'drizzle-orm';

const { caseFiles, events, quoteVersions, quotes, settingVersions } = schema;

interface Fact {
  dimension?: unknown;
  value?: unknown;
  status?: unknown;
  polarity?: unknown;
  observedAt?: unknown;
}

/**
 * The newest fact the desk holds of a dimension of the customer, as its closed word; `otherwise`
 * when it holds none. A fact counts when the desk holds it as supported or confirmed and not negated.
 */
export function pictureWord(record: unknown, dimension: string, otherwise = 'unknown'): string {
  const facts = ((record as { context?: { picture?: { facts?: Fact[] } } } | null)?.context?.picture?.facts ??
    []) as Fact[];
  const held = facts
    .filter(
      (fact) =>
        fact.dimension === dimension &&
        typeof fact.value === 'string' &&
        (fact.status === 'supported' || fact.status === 'confirmed') &&
        fact.polarity !== 'negated',
    )
    .sort((a, b) => String(a.observedAt).localeCompare(String(b.observedAt)));
  const word = held.at(-1)?.value;
  return typeof word === 'string' ? word : otherwise;
}

/**
 * Every value the desk holds of a dimension that can hold several (the worries), as closed words, in
 * the order first read. Counted on the same terms as `pictureWord`; empty when it holds none.
 */
export function pictureWords(record: unknown, dimension: string): string[] {
  const facts = ((record as { context?: { picture?: { facts?: Fact[] } } } | null)?.context?.picture?.facts ??
    []) as Fact[];
  const words = facts
    .filter(
      (fact) =>
        fact.dimension === dimension &&
        typeof fact.value === 'string' &&
        (fact.status === 'supported' || fact.status === 'confirmed') &&
        fact.polarity !== 'negated',
    )
    .sort((a, b) => String(a.observedAt).localeCompare(String(b.observedAt)))
    .map((fact) => fact.value as string);
  return [...new Set(words)];
}

/** The group the measuring agent files a customer in: the desk's reading of whose property it is. */
export function agentGroupOf(record: unknown): MeasuringAgentGroup {
  const word = pictureWord(record, 'property');
  return (MEASURING_AGENT_GROUPS as readonly string[]).includes(word)
    ? (word as MeasuringAgentGroup)
    : 'unknown';
}

/**
 * Whether a page test was running at an instant, from the history of `quoting.quote_page`: the
 * newest version at or before it decides, and none before it means the default, off.
 */
export async function testsRunning(scope: BusinessScope) {
  const versions = await scope.tx
    .select({ value: settingVersions.value, at: settingVersions.changedAt })
    .from(settingVersions)
    .where(
      and(eq(settingVersions.businessId, scope.businessId), eq(settingVersions.key, 'quoting.quote_page')),
    )
    .orderBy(settingVersions.changedAt);
  return (test: QuotePageExperiment, at: Date): boolean => {
    const stood = versions.filter((v) => v.at <= at).at(-1);
    const experiments = (stood?.value as { experiments?: Record<string, unknown> } | undefined)?.experiments;
    return experiments?.[test] === true;
  };
}

export interface QuoteOutcome {
  jobId: string;
  openedAt: Date;
  variation: Record<string, string> | null;
  paid: boolean;
  group: MeasuringAgentGroup;
  /** The pricing record and total of the version the link was first opened on. */
  pricing?: unknown;
  totalPence?: number;
}

/** The jobs whose quote link was first opened in [from, to), each with the variation it was shown. */
export async function readQuoteOutcomes(
  scope: BusinessScope,
  window: { from: Date; to: Date },
): Promise<QuoteOutcome[]> {
  const name = sql<string>`${events.payload} ->> 'name'`;
  const variation = sql<Record<string, string> | null>`${events.payload} -> 'variation'`;
  const opens = await scope.tx
    .select({
      jobId: quotes.jobId,
      variation,
      at: events.occurredAt,
      pricing: quoteVersions.pricing,
      totalPence: quoteVersions.totalPence,
    })
    .from(events)
    .innerJoin(
      quoteVersions,
      and(eq(quoteVersions.businessId, events.businessId), eq(quoteVersions.id, events.subjectId)),
    )
    .innerJoin(
      quotes,
      and(eq(quotes.businessId, quoteVersions.businessId), eq(quotes.id, quoteVersions.quoteId)),
    )
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.type, 'quote_page.interaction'),
        eq(name, 'quote_opened'),
      ),
    )
    .orderBy(events.occurredAt);
  // A link keeps its variant, so the first open names it. A job first opened outside the window is out.
  const first = new Map<string, (typeof opens)[number]>();
  for (const row of opens) if (!first.has(row.jobId)) first.set(row.jobId, row);
  const inWindow = [...first.values()].filter((r) => r.at >= window.from && r.at < window.to);
  if (!inWindow.length) return [];
  const jobIds = inWindow.map((r) => r.jobId);

  const paidJobs = new Set(
    (
      await scope.tx
        .select({ jobId: events.jobId })
        .from(events)
        .where(
          and(
            eq(events.businessId, scope.businessId),
            eq(events.type, 'checkout.paid'),
            inArray(events.jobId, jobIds),
          ),
        )
    ).flatMap((r) => (r.jobId ? [r.jobId] : [])),
  );
  const records = new Map<string, unknown>();
  for (const row of await scope.tx
    .select({ jobId: caseFiles.jobId, record: caseFiles.record })
    .from(caseFiles)
    .where(and(eq(caseFiles.businessId, scope.businessId), inArray(caseFiles.jobId, jobIds)))
    .orderBy(caseFiles.openedAt))
    if (row.jobId) records.set(row.jobId, row.record);

  return inWindow.map((r) => ({
    jobId: r.jobId,
    openedAt: r.at,
    variation: r.variation,
    paid: paidJobs.has(r.jobId),
    pricing: r.pricing,
    totalPence: r.totalPence,
    group: agentGroupOf(records.get(r.jobId)),
  }));
}
