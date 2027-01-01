/**
 * The scoping benchmark's frozen case set (HAO-1988, part scoping-bench). It is built only from
 * sources that already label work independently of the scoping code: the gate taxonomy's declared
 * fields (what the quote drafter is handed as the brief), the price card's categories, the signed
 * and V1 journeys, and the invented scoping fixtures. It never runs the gate or a model to decide a
 * label. What those sources cannot label is written down as `unestablished` with its reason, never
 * filled with a guess, and the baseline records no number until a replay has produced one.
 *
 * `scoping-bench/manifest.json` is this function's output, committed; `pnpm evals:scoping-bench`
 * rewrites it and the test fails when the committed file differs from what the sources now give.
 */
import { GATE_TAXONOMY, JOB_CATEGORIES } from '@handy-os/contracts';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const SCOPING_BENCH_DIR = fileURLToPath(new URL('../scoping-bench', import.meta.url));
export const SCOPING_BENCH_MANIFEST = path.join(SCOPING_BENCH_DIR, 'manifest.json');
const PACKAGE_DIR = fileURLToPath(new URL('..', import.meta.url));

/** The three routes of the approved plan: A quote first, B one paid visit, C a staff callback. */
export const SCOPING_ROUTES = { A: 'quote', B: 'paid_visit', C: 'callback' } as const;

export const REQUESTED_PRICE_CATEGORY_COUNT = 29;

export interface BenchCase {
  id: string;
  kind: 'complete' | 'omission';
  priceCategory: string;
  taxonomyCategory: string;
  lines: Array<{ lineKey: string; kind: string }>;
  supplied: string[];
  omitted: string | null;
  expectedEvidence: Record<string, string>;
  route: 'quote' | 'ask';
  nextQuestion: { field: string; label: string } | null;
  /** The order the invented customer answers in: the omitted input, then nothing more is asked. */
  answerOrder: string[];
  labelSource: string;
}

export interface JourneyRef {
  id: string;
  file: string;
  pending: boolean;
  why: string;
}

interface Unestablished {
  what: string;
  reason: string;
}

export interface ScopingBench {
  version: 1;
  labelSources: Record<string, string | number>;
  priceCategories: Array<{
    id: string;
    coverage: 'covered' | 'unestablished';
    taxonomyCategories: string[];
    reason?: string;
  }>;
  requestedPriceCategoryCount: number;
  foundPriceCategoryCount: number;
  cases: BenchCase[];
  journeyRefs: {
    mixed: JourneyRef[];
    stale: JourneyRef[];
    unsupported: JourneyRef[];
    pending: JourneyRef[];
  };
  unestablished: Unestablished[];
  baseline: {
    status: 'missing';
    reason: string;
    metrics: Record<
      'askCount' | 'automaticQuoteFirstShare' | 'scopeCoverage' | 'sideAnswer' | 'progress',
      null
    >;
  };
}

const JOURNEY_DIRS = ['journeys', 'v1', 'fixtures/scoping'];

function readRef(id: string, why: string): JourneyRef {
  for (const dir of JOURNEY_DIRS) {
    const file = path.join(PACKAGE_DIR, dir, `${id}.json`);
    if (!fs.existsSync(file)) continue;
    const body = JSON.parse(fs.readFileSync(file, 'utf8')) as { pending?: unknown };
    return { id, file: `packages/evals/${dir}/${id}.json`, pending: Boolean(body.pending), why };
  }
  throw new Error(`the benchmark names ${id}, which no journey or fixture file has`);
}

/** Every journey id the catalogue marks pending, so a pending case is read, not typed. */
function pendingJourneyIds(): string[] {
  const ids: string[] = [];
  for (const dir of ['journeys', 'v1']) {
    const full = path.join(PACKAGE_DIR, dir);
    for (const name of fs
      .readdirSync(full)
      .filter((f) => f.endsWith('.json'))
      .sort()) {
      const body = JSON.parse(fs.readFileSync(path.join(full, name), 'utf8')) as {
        id?: string;
        pending?: unknown;
      };
      if (body.pending && body.id) ids.push(body.id);
    }
  }
  return ids;
}

export function buildScopingBench(): ScopingBench {
  const cases: BenchCase[] = [];
  const byPrice = new Map<string, string[]>();
  for (const cat of GATE_TAXONOMY.categories) {
    byPrice.set(cat.jobCategory, [...(byPrice.get(cat.jobCategory) ?? []), cat.id]);
    const required = cat.fields.filter((f) => !f.optional);
    const evidence = Object.fromEntries(required.map((f) => [f.key, f.evidence]));
    const base = {
      priceCategory: cat.jobCategory,
      taxonomyCategory: cat.id,
      lines: [{ lineKey: 'l1', kind: cat.id }],
      expectedEvidence: evidence,
      labelSource: `gate-taxonomy.json v${GATE_TAXONOMY.version} required fields of ${cat.id}`,
    };
    cases.push({
      ...base,
      id: `${cat.id}--complete`,
      kind: 'complete',
      supplied: required.map((f) => f.key),
      omitted: null,
      route: 'quote',
      nextQuestion: null,
      answerOrder: [],
    });
    for (const f of required) {
      cases.push({
        ...base,
        id: `${cat.id}--omit-${f.key}`,
        kind: 'omission',
        supplied: required.filter((r) => r.key !== f.key).map((r) => r.key),
        omitted: f.key,
        route: 'ask',
        nextQuestion: { field: f.key, label: f.label },
        answerOrder: [f.key],
      });
    }
  }

  const priceCategories = JOB_CATEGORIES.map((id) => {
    const taxonomyCategories = byPrice.get(id) ?? [];
    return taxonomyCategories.length
      ? { id, coverage: 'covered' as const, taxonomyCategories }
      : {
          id,
          coverage: 'unestablished' as const,
          taxonomyCategories,
          reason: 'no declared required inputs: the gate taxonomy has no category that prices as this',
        };
  });

  const pending = pendingJourneyIds()
    .sort()
    .map((id) => readRef(id, 'the catalogue marks it pending, so it is reported and not played'));

  return {
    version: 1,
    labelSources: {
      gateTaxonomyVersion: GATE_TAXONOMY.version,
      priceCategories: 'JOB_CATEGORIES in @handy-os/contracts',
      journeys: 'packages/evals/journeys.signed.json and packages/evals/v1',
      fixtures: 'packages/evals/fixtures/scoping (invented)',
    },
    priceCategories,
    requestedPriceCategoryCount: REQUESTED_PRICE_CATEGORY_COUNT,
    foundPriceCategoryCount: JOB_CATEGORIES.length,
    cases,
    journeyRefs: {
      mixed: [
        readRef('two-small-jobs-one-visit', 'two jobs scoped and booked as one visit'),
        readRef('scoping-bed-and-tap-next-question', 'two jobs, one next question'),
        readRef('three-messages-at-once', 'several messages in one burst'),
      ],
      stale: [
        readRef('quoted-chat-closes-after-30-days', 'a quote left to age out'),
        readRef('offer-lapses-after-a-day', 'an offer that lapses'),
        readRef('goes-quiet-then-returns', 'a customer returning after silence'),
      ],
      unsupported: [
        readRef('scoping-gas-work-declined', 'gas work the desk does not take'),
        readRef('unclear-job-no-offers', 'a job too unclear to price'),
      ],
      pending,
    },
    unestablished: [
      {
        what: 'the 29th price category',
        reason: `the brief names ${REQUESTED_PRICE_CATEGORY_COUNT}; JOB_CATEGORIES and the price card's fail map hold ${JOB_CATEGORIES.length}`,
      },
      {
        what: 'required inputs for every price category the taxonomy does not price as',
        reason:
          'the quote drafter is handed the gate brief; no other source declares per-category required inputs',
      },
      {
        what: 'mixed A/B/C cases',
        reason:
          'route B (paid visit) is not on main (HAO-405), and no signed journey labels a job across A, B and C',
      },
      {
        what: 'privacy and age windows',
        reason:
          'no signed rule fixes how old evidence may be or how long scoping material is kept for scoping; the compliance retention settings are per business',
      },
      {
        what: 'the as-built replay',
        reason:
          'a live replay spends on models and this task may not run paid checks; scripted models would record the script, not the desk',
      },
    ],
    baseline: {
      status: 'missing',
      reason: 'no as-built replay has run; no estimate is recorded in its place',
      metrics: {
        askCount: null,
        automaticQuoteFirstShare: null,
        scopeCoverage: null,
        sideAnswer: null,
        progress: null,
      },
    },
  };
}

export function loadScopingBenchManifest(): ScopingBench {
  return JSON.parse(fs.readFileSync(SCOPING_BENCH_MANIFEST, 'utf8')) as ScopingBench;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  fs.mkdirSync(SCOPING_BENCH_DIR, { recursive: true });
  fs.writeFileSync(SCOPING_BENCH_MANIFEST, `${JSON.stringify(buildScopingBench(), null, 2)}\n`);
}
