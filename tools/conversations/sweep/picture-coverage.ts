/**
 * Picture coverage: how much of the customer picture (@handy-os/desk `customer-picture.ts`) a
 * conversation ended with, and what it cost in questions. Per customer, the share of the picture's
 * dimensions that hold a fact the desk's own extraction and grounding left `confirmed` or
 * `supported` on the case when the conversation ended. Commercial facts are left out: only a
 * verified service record fills them, never a conversation.
 *
 * It is read off the journey inspection's last checkpoint, so a saved run is measured as a new one
 * is, and a run played before the metric existed can be measured too. It reads what production
 * stored and judges nothing itself: unknown stays unknown, and a dimension nobody spoke about is
 * simply not covered.
 *
 * "Without extra questions" is read beside it, not assumed: everything the desk asked (each
 * question, by its parts, and each request to send or tell, as the house checks count them) and the
 * customer's turns are counted off the transcript the same way for both runs of a comparison, so a
 * rise in coverage bought by asking more shows as a rise in asks.
 */
import { askParts } from '@handy-os/agents';
import { PICTURE_DIMENSIONS, type PictureDimension, type PictureFact } from '@handy-os/contracts';
import { isAsk, sentencesOf } from '../checks';
import type { PersonaResult } from './play';

/** The dimensions a customer's own words can fill. */
export const COVERAGE_DIMENSIONS: PictureDimension[] = PICTURE_DIMENSIONS.filter(
  (d) => d !== 'commercialFacts',
);

export interface PictureCoverage {
  /** Each covered dimension with the values held and whether any of them is confirmed. */
  dimensions: { dimension: PictureDimension; values: string[]; status: 'confirmed' | 'supported' }[];
  covered: number;
  of: number;
  /** Everything the desk asked of the customer: questions by their parts, and requests to send or tell. */
  asks: number;
  /** Turns the customer wrote (the runner's own steps aside). */
  customerTurns: number;
}

/** The asks in one desk message, as `max_questions` counts them (../checks.ts). */
const asksIn = (body: string) =>
  sentencesOf(body)
    .filter(isAsk)
    .flatMap((s) => (s.endsWith('?') ? askParts(s) : [s])).length;

const held = (fact: PictureFact) => fact.status === 'confirmed' || fact.status === 'supported';

/** The picture facts the customer's cases ended with, or null when the run kept no inspection. */
function factsAtEnd(r: Pick<PersonaResult, 'inspection'>): PictureFact[] | null {
  const last = r.inspection?.checkpoints.at(-1);
  if (!last) return null;
  return last.state.cases.flatMap((c) => c.file.context?.picture?.facts ?? []);
}

/** One customer's coverage, or null when the conversation left nothing to read it from. */
export function pictureCoverage(
  r: Pick<PersonaResult, 'inspection' | 'transcript' | 'turns'>,
): PictureCoverage | null {
  const facts = factsAtEnd(r);
  if (!facts) return null;
  const dimensions = COVERAGE_DIMENSIONS.flatMap((dimension) => {
    const mine = facts.filter((f) => f.dimension === dimension && held(f));
    if (!mine.length) return [];
    return [
      {
        dimension,
        values: [...new Set(mine.map((f) => f.value ?? ''))].filter(Boolean).sort(),
        status: mine.some((f) => f.status === 'confirmed') ? ('confirmed' as const) : ('supported' as const),
      },
    ];
  });
  return {
    dimensions,
    covered: dimensions.length,
    of: COVERAGE_DIMENSIONS.length,
    asks: r.transcript
      .map((line) => /^\d+\. desk: ([\s\S]*)$/.exec(line)?.[1])
      .reduce((n, body) => n + (body ? asksIn(body) : 0), 0),
    customerTurns: r.turns.filter((t) => !t.customer[0]?.startsWith('[')).length,
  };
}

export interface CoverageSummary {
  /** Customers whose coverage could be read. */
  measured: number;
  /** Covered dimension slots over every measured customer, and the slots there were. */
  covered: number;
  of: number;
  /** covered / of, or null when nothing was measured. */
  rate: number | null;
  /** Customers with at least one dimension covered. */
  withAny: number;
  /** Customers covering each dimension. */
  byDimension: Record<string, number>;
  meanAsks: number | null;
  meanCustomerTurns: number | null;
}

const mean = (values: number[]) =>
  values.length ? Math.round((values.reduce((s, v) => s + v, 0) / values.length) * 100) / 100 : null;

/** Coverage over a set of customers. */
export function summariseCoverage(
  results: readonly Pick<PersonaResult, 'inspection' | 'transcript' | 'turns'>[],
): CoverageSummary {
  const read = results.map(pictureCoverage).filter((c): c is PictureCoverage => c !== null);
  const covered = read.reduce((s, c) => s + c.covered, 0);
  const of = read.reduce((s, c) => s + c.of, 0);
  return {
    measured: read.length,
    covered,
    of,
    rate: of ? Math.round((covered / of) * 1000) / 1000 : null,
    withAny: read.filter((c) => c.covered > 0).length,
    byDimension: Object.fromEntries(
      COVERAGE_DIMENSIONS.map((d) => [
        d,
        read.filter((c) => c.dimensions.some((x) => x.dimension === d)).length,
      ]),
    ),
    meanAsks: mean(read.map((c) => c.asks)),
    meanCustomerTurns: mean(read.map((c) => c.customerTurns)),
  };
}

/** The first words of a persona's style, as the group it is counted in ("Busy professional"). */
export const styleOf = (style: string): string => style.split(/[:,]/)[0]!.trim();

const pct = (rate: number | null) => (rate === null ? '-' : `${Math.round(rate * 1000) / 10}%`);
const cell = (c: PictureCoverage | null) =>
  c
    ? `${c.covered}/${c.of}${c.dimensions.length ? ` (${c.dimensions.map((d) => `${d.dimension}: ${d.values.join('+')}${d.status === 'supported' ? ', supported' : ''}`).join('; ')})` : ''}`
    : 'not measured';

/** The coverage section of the sweep's summary. */
export function coverageMarkdown(results: readonly PersonaResult[]): string[] {
  const all = summariseCoverage(results);
  const styles = [...new Set(results.map((r) => styleOf(r.persona.style)))].sort();
  return [
    '## Picture coverage',
    '',
    `The share of the customer picture's ${COVERAGE_DIMENSIONS.length} dimensions (${COVERAGE_DIMENSIONS.join(', ')}) that ended confirmed or supported, per customer, with what the desk asked to get there.`,
    '',
    '| customers | measured | covered | coverage | with any signal | asks a customer | customer turns |',
    '| --- | --- | --- | --- | --- | --- | --- |',
    ...[
      ['all', results] as const,
      ...styles.map((s) => [s, results.filter((r) => styleOf(r.persona.style) === s)] as const),
    ].map(([name, group]) => {
      const c = name === 'all' ? all : summariseCoverage(group);
      return `| ${name} | ${c.measured}/${group.length} | ${c.covered}/${c.of} | ${pct(c.rate)} | ${c.withAny} | ${c.meanAsks ?? '-'} | ${c.meanCustomerTurns ?? '-'} |`;
    }),
    '',
    `By dimension (customers covering it): ${Object.entries(all.byDimension)
      .map(([d, n]) => `${d} ${n}`)
      .join(', ')}`,
    '',
    ...[...results]
      .sort((a, b) => a.id.localeCompare(b.id))
      .map((r) => `- ${r.id}: ${cell(pictureCoverage(r))}`),
    '',
  ];
}
