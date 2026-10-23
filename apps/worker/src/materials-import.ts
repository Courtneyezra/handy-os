/**
 * The weekly Screwfix import on the queue. The clock is the queue row: a `materials.import` job named
 * for its run day. Its first slice puts the next run on the clock, then begins the day's crawl; each
 * slice reads what it can in a few minutes and enqueues the next, until the crawl is read in. The
 * interval is the `materials.reprice_interval_days` setting, on a grid every worker computes the
 * same, so a redeploy never starts a second chain.
 *
 * With no `APIFY_TOKEN` the worker schedules nothing, and a run already on the queue scrapes nothing
 * and stops the chain: the import is on exactly when the token is configured.
 */
import type { QueueJobPayload } from '@handy-os/contracts';
import { enqueueJob, withBusiness, type Database } from '@handy-os/db';
import {
  loadMaterialsSettings,
  materialsImportRunAt,
  nextMaterialsImportOn,
  runScrewfixImport,
  type ScrewfixApify,
  type ScrewfixImportSlice,
} from '@handy-os/quoting';

import type { ClaimGuard } from './claim';

export const MATERIALS_IMPORT_DEDUPE = (runOn: string, slice = 0) =>
  slice === 0 ? `materials.import:screwfix:${runOn}` : `materials.import:screwfix:${runOn}:${slice}`;

export async function scheduleMaterialsImport(
  db: Database,
  business: { businessId: string },
  now: Date,
  claim?: ClaimGuard,
): Promise<{ runOn: string; enqueued: boolean }> {
  return withBusiness(db, business, async (scope) => {
    await claim?.assertCurrent(scope);
    const { settings } = await loadMaterialsSettings(scope);
    const runOn = nextMaterialsImportOn(now, settings.repriceIntervalDays);
    const { enqueued } = await enqueueJob(
      scope,
      {
        type: 'materials.import',
        payload: { supplier: 'screwfix', runOn },
        dedupeKey: MATERIALS_IMPORT_DEDUPE(runOn),
        runAt: materialsImportRunAt(runOn),
      },
      now,
    );
    return { runOn, enqueued };
  });
}

export type MaterialsImportOutcome =
  { outcome: 'ran'; result: ScrewfixImportSlice; next: string | null } | { outcome: 'not_configured' };

/**
 * The handler: on the day's first slice, put the next run on the clock (so a crawl that dies never
 * stops the chain); read one slice of the crawl; and while it is still running, enqueue the next
 * slice, named for its number so a retried slice never starts a second chain.
 */
export async function materialsImportRun(
  db: Database,
  business: { businessId: string },
  now: Date,
  apify: ScrewfixApify | null,
  claim?: ClaimGuard,
  payload: QueueJobPayload<'materials.import'> = {
    supplier: 'screwfix',
    runOn: now.toISOString().slice(0, 10),
  },
): Promise<MaterialsImportOutcome> {
  if (!apify) return { outcome: 'not_configured' };
  const slice = payload.slice ?? 0;
  const next = slice === 0 ? (await scheduleMaterialsImport(db, business, now, claim)).runOn : null;
  const result = await runScrewfixImport(db, business, { apify, runOn: payload.runOn, now, claim });
  if (result.againInMs !== null) {
    const againInMs = result.againInMs;
    await withBusiness(db, business, async (scope) => {
      await claim?.assertCurrent(scope);
      await enqueueJob(
        scope,
        {
          type: 'materials.import',
          payload: { supplier: 'screwfix', runOn: payload.runOn, slice: slice + 1 },
          dedupeKey: MATERIALS_IMPORT_DEDUPE(payload.runOn, slice + 1),
          runAt: new Date(now.getTime() + againInMs),
        },
        now,
      );
    });
  }
  return { outcome: 'ran', result, next };
}
