/**
 * The two ways a run of the materials import starts: the weekly Screwfix crawl on the worker's
 * queue, and a merchant's trade price list a person brings in. A price list is read outside any
 * transaction and written in one (`recordMaterialImport`). A crawl is many actor runs at Apify and
 * thousands of items, so it is read in slices: each slice does what it can in a few minutes, a
 * transaction per step started and per page read, and says when the next should run.
 */
import { and, eq, gt, ne } from 'drizzle-orm';
import { systemActor, type Actor } from '@handy-os/contracts';
import { schema, withBusiness, type Database, type BusinessScope } from '@handy-os/db';
import {
  attachMaterialImportSource,
  closeMaterialImport,
  crawlDetailOf,
  endMaterialImportStep,
  findMaterialImport,
  openMaterialImport,
  recordMaterialImport,
  suppliesGroup,
  type CrawlDetail,
  type CrawlStep,
  type ImportRunResult,
  type MaterialImportRow,
  type SkipCounts,
  type SupplierProduct,
} from './catalogue-import';
import {
  normaliseScrewfixItem,
  SCREWFIX_ACTOR_START_USD,
  SCREWFIX_OVERVIEW_ITEM_USD,
  ScrewfixApifyError,
  type ScrewfixApify,
} from './screwfix-apify';
import { loadMaterialsSettings, type MaterialsSettings } from './settings';
import { readTradePriceList, type TradePriceListOptions } from './trade-price-list';

export const MATERIALS_IMPORT_ACTOR = systemActor('materials-import');

const DAY_MS = 24 * 60 * 60 * 1000;
/** The hour, UTC, a scheduled import runs: before the day's quotes. */
const RUN_HOUR_UTC = 3;
/** How long one slice reads for: well inside the queue's five-minute lease. */
export const SLICE_BUDGET_MS = 3 * 60_000;
/** How long to wait before asking again after an actor run that has nothing new yet. */
export const POLL_MS = 60_000;
/** How many of a dataset's items one page reads, in one transaction. */
export const PAGE_SIZE = 500;

/**
 * The day the next scheduled import runs: the first day after `now` on the interval's grid, counted
 * from 1 Jan 1970. Every worker that asks in the same interval gets the same day, so the queue's
 * dedupe key keeps one run per day however many times it is asked.
 */
export function nextMaterialsImportOn(now: Date, intervalDays: number): string {
  let day = Math.floor(now.getTime() / DAY_MS) + 1;
  day += (intervalDays - (day % intervalDays)) % intervalDays;
  return new Date(day * DAY_MS).toISOString().slice(0, 10);
}

/** When the run named for a day goes. */
export const materialsImportRunAt = (runOn: string): Date => new Date(`${runOn}T0${RUN_HOUR_UTC}:00:00Z`);

/** The name of a day's scheduled run on `material_imports.run_key`. */
export const screwfixRunKey = (runOn: string) => `screwfix:${runOn}`;

/**
 * What a crawl reads, in order: each allowlisted category when the categories are due, then each
 * top-up keyword, whose group the sourcing setting routes to Screwfix. A group routed to a merchant
 * is not crawled at all.
 */
export function screwfixCrawlPlan(settings: MaterialsSettings, categoriesDue = true): CrawlStep[] {
  const routed = (group: CrawlStep['group']) => suppliesGroup(settings.sourcing, 'screwfix', group);
  return [
    ...(categoriesDue ? settings.screwfixCategories : [])
      .filter((c) => routed(c.group))
      .map((c) => ({ kind: 'category' as const, path: c.path, group: c.group, category: c.category })),
    ...settings.seedKeywords
      .filter((k) => routed(k.group))
      .map((k) => ({
        kind: 'keyword' as const,
        keyword: k.keyword,
        group: k.group,
        category: k.category,
        maxItems: settings.maxResultsPerKeyword,
      })),
  ];
}

/** How many more products a run may pay for, after one actor start, within what is left of the cap. */
export const affordableItems = (remainingUsd: number): number =>
  Math.max(0, Math.floor((remainingUsd - SCREWFIX_ACTOR_START_USD) / SCREWFIX_OVERVIEW_ITEM_USD + 1e-9));

export interface ScrewfixImportSlice {
  importId: string;
  outcome: MaterialImportRow['outcome'];
  /** The step the crawl is at, of how many. */
  step: number;
  steps: number;
  added: number;
  priced: number;
  skipped: number;
  spentUsd: number;
  /** When to run the next slice, from now; null once the crawl has ended. */
  againInMs: number | null;
}

const sliceOf = (row: MaterialImportRow, againInMs: number | null): ScrewfixImportSlice => {
  const detail = crawlDetailOf(row);
  return {
    importId: row.id,
    outcome: row.outcome,
    step: row.step,
    steps: detail.plan?.length ?? 0,
    added: row.added,
    priced: row.priced,
    skipped: row.skipped,
    spentUsd: detail.spentUsd ?? 0,
    againInMs,
  };
};

/**
 * One slice of a day's Screwfix crawl. The first opens the run and freezes its plan; each reads on
 * from where the run's row says the last stopped, within `budgetMs`: it starts the step's actor run
 * if it has none, reads its dataset a page at a time, and moves to the next step once the actor run
 * has ended and its items are all read. Each of those is a transaction of its own, fenced by the
 * claim, so a slice that is killed loses at most the page in hand, and a crawl that stops part way
 * has changed only the items it read.
 *
 * Spend: before each actor run starts, what the run has cost so far (each start and each item read,
 * at the actor's price) is taken from `materials.apify_max_charge_usd`, and the actor run is capped
 * at what is left. When nothing is left the crawl ends, completed, with `stoppedBy: spend_cap`.
 *
 * A step whose actor run cannot be started, or stops short, is recorded and passed over; the crawl
 * fails only if no step succeeded. An actor started just before a slice died is not known to the
 * run, and the next slice starts that step again; repeated interruptions here can repeat the charge.
 */
export async function runScrewfixImport(
  db: Database,
  business: { businessId: string },
  deps: {
    apify: ScrewfixApify;
    runOn: string;
    now: Date;
    by?: Actor;
    claim?: { assertCurrent(scope: BusinessScope): Promise<void> };
    budgetMs?: number;
    pageSize?: number;
    /** The time as the slice goes on; `now` and the wall clock's progress since, by default. */
    clock?: () => Date;
  },
): Promise<ScrewfixImportSlice> {
  const by = deps.by ?? MATERIALS_IMPORT_ACTOR;
  const runKey = screwfixRunKey(deps.runOn);
  const began = performance.now();
  const clock = deps.clock ?? (() => new Date(deps.now.getTime() + (performance.now() - began)));
  const deadline = clock().getTime() + (deps.budgetMs ?? SLICE_BUDGET_MS);
  const fenced = <T>(write: (scope: BusinessScope) => Promise<T>) =>
    withBusiness(db, business, async (scope) => {
      await deps.claim?.assertCurrent(scope);
      return write(scope);
    });

  const found = await withBusiness(db, business, (scope) => findMaterialImport(scope, runKey));
  let run: MaterialImportRow = found ?? (await openCrawl());
  async function openCrawl(): Promise<MaterialImportRow> {
    const { settings } = await withBusiness(db, business, (scope) => loadMaterialsSettings(scope));
    return fenced(async (scope) => {
      await closeInterruptedCrawls(scope, by, deps.now);
      const plan = screwfixCrawlPlan(
        settings,
        await categoriesDue(scope, deps.now, settings.categoryCrawlIntervalDays),
      );
      return openMaterialImport(scope, {
        supplier: 'screwfix',
        source: 'apify',
        runKey,
        plan,
        maxChargeUsd: settings.apifyMaxChargeUsd,
        startedAt: deps.now,
        by,
      });
    });
  }

  for (;;) {
    if (run.outcome !== 'running') return sliceOf(run, null);
    const detail = crawlDetailOf(run);
    const step = detail.plan[run.step];
    const importId = run.id;
    if (!step) {
      const succeeded = detail.steps.some((s) => s.status === 'SUCCEEDED');
      run = await fenced((scope) =>
        closeMaterialImport(scope, importId, {
          outcome: succeeded ? 'completed' : 'failed',
          failure: succeeded
            ? null
            : detail.plan.length === 0
              ? 'no category or keyword is routed to Screwfix'
              : 'no actor run succeeded',
          finishedAt: clock(),
          by,
        }),
      );
      continue;
    }

    const stepNo = run.step;
    if (!run.sourceRunId) {
      const remaining = detail.maxChargeUsd - detail.spentUsd;
      const maxItems = Math.min(
        step.kind === 'keyword' ? step.maxItems : Infinity,
        affordableItems(remaining),
      );
      if (maxItems < 1) {
        run = await fenced((scope) =>
          closeMaterialImport(scope, importId, {
            outcome: 'completed',
            detail: { stoppedBy: 'spend_cap', stepsUnread: detail.plan.length - stepNo },
            finishedAt: clock(),
            by,
          }),
        );
        continue;
      }
      try {
        const source = await deps.apify.start(
          step.kind === 'category' ? { categoryPath: step.path } : { keyword: step.keyword },
          {
            maxItems,
            maxChargeUsd: Math.min(
              remaining,
              SCREWFIX_ACTOR_START_USD + maxItems * SCREWFIX_OVERVIEW_ITEM_USD,
            ),
          },
        );
        run = await fenced((scope) =>
          attachMaterialImportSource(scope, importId, {
            step: stepNo,
            source,
            chargedUsd: SCREWFIX_ACTOR_START_USD,
            by,
          }),
        );
      } catch (error) {
        if (!(error instanceof ScrewfixApifyError)) throw error;
        run = await fenced((scope) =>
          endMaterialImportStep(scope, importId, { step: stepNo, status: 'NOT-STARTED', by }),
        );
      }
    } else {
      const offset = run.itemsRead;
      // The state is read before the page: a run seen ended has pushed every item it will.
      const { state, status } = await deps.apify.run(run.sourceRunId);
      const items = await deps.apify.items(run.sourceDatasetId ?? '', offset, deps.pageSize ?? PAGE_SIZE);
      if (items.length) {
        const readAt = clock();
        const skipped: SkipCounts = {};
        const products: SupplierProduct[] = [];
        for (const raw of items) {
          const product = normaliseScrewfixItem(raw, step, skipped, readAt);
          if (product) products.push(product);
        }
        run = await fenced(async (scope) => {
          const { settings } = await loadMaterialsSettings(scope);
          await recordMaterialImport(scope, {
            supplier: 'screwfix',
            source: 'apify',
            products,
            skipped,
            page: {
              importId,
              step: stepNo,
              offset,
              items: items.length,
              chargedUsd: items.length * SCREWFIX_OVERVIEW_ITEM_USD,
            },
            sourcing: settings.sourcing,
            startedAt: deps.now,
            capturedAt: readAt,
            by,
          });
          return (await findMaterialImport(scope, runKey))!;
        });
      } else if (state !== 'running') {
        run = await fenced((scope) => endMaterialImportStep(scope, importId, { step: stepNo, status, by }));
      } else {
        return sliceOf(run, POLL_MS);
      }
    }
    if (clock().getTime() >= deadline && run.outcome === 'running') return sliceOf(run, 0);
  }
}

/**
 * Whether a run beginning now crawls the categories: when no run in the last
 * `categoryCrawlIntervalDays` read every category step to the end with status SUCCEEDED and no
 * stoppedBy marker (a day short, so a run on the weekly grid is never a day late). Incomplete
 * category sweeps stay due even when the crawl itself completed.
 * The categories are the expensive part; the runs between are the cheap keyword top-up.
 */
async function categoriesDue(scope: BusinessScope, now: Date, intervalDays: number): Promise<boolean> {
  const since = new Date(now.getTime() - (intervalDays - 1) * DAY_MS);
  const recent = await scope.tx
    .select({ detail: schema.materialImports.detail })
    .from(schema.materialImports)
    .where(
      and(
        eq(schema.materialImports.businessId, scope.businessId),
        eq(schema.materialImports.supplier, 'screwfix'),
        gt(schema.materialImports.startedAt, since),
        ne(schema.materialImports.outcome, 'failed'),
      ),
    );
  return !recent.some(({ detail }) => {
    const crawl = detail as Partial<CrawlDetail> & { stoppedBy?: string };
    const plan = crawl.plan ?? [];
    return (
      !crawl.stoppedBy &&
      plan.some((step) => step.kind === 'category') &&
      plan.every((step, index) =>
        step.kind !== 'category' ? true : crawl.steps?.[index]?.status === 'SUCCEEDED',
      )
    );
  });
}

/**
 * A crawl still running when a later one begins was cut off (its queue job died): it is closed as
 * failed, its items as written.
 */
async function closeInterruptedCrawls(scope: BusinessScope, by: Actor, now: Date): Promise<void> {
  const open = await scope.tx
    .select({ id: schema.materialImports.id })
    .from(schema.materialImports)
    .where(
      and(
        eq(schema.materialImports.businessId, scope.businessId),
        eq(schema.materialImports.supplier, 'screwfix'),
        eq(schema.materialImports.outcome, 'running'),
      ),
    );
  for (const { id } of open)
    await closeMaterialImport(scope, id, {
      outcome: 'failed',
      failure: 'interrupted: a later run began',
      finishedAt: now,
      by,
    });
}

/** Bring a merchant's exported trade price list onto the price list, as the person who brought it. */
export async function importTradePriceList(
  db: Database,
  business: { businessId: string },
  input: TradePriceListOptions & {
    csv: string;
    /** When the merchant's prices were exported; the time of the import when not known. */
    exportedAt?: Date;
    now: Date;
    by: Actor;
  },
): Promise<ImportRunResult & { rows: number }> {
  const read = readTradePriceList(input.csv, input);
  return withBusiness(db, business, async (scope) => {
    const { settings } = await loadMaterialsSettings(scope);
    const result = await recordMaterialImport(scope, {
      supplier: input.supplier,
      source: 'csv',
      products: read.products,
      skipped: read.skipped,
      detail: { rows: read.rows },
      sourcing: settings.sourcing,
      startedAt: input.now,
      capturedAt: input.exportedAt ?? input.now,
      by: input.by,
    });
    return { ...result, rows: read.rows };
  });
}
