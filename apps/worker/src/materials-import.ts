/**
 * The weekly Screwfix import on the queue. The clock is the queue row: a `materials.import` job named
 * for its run day, which, once run, enqueues the next. The interval is the `materials.reprice_interval_days`
 * setting, on a grid every worker computes the same, so a redeploy never starts a second chain.
 *
 * With no `APIFY_TOKEN` the worker schedules nothing, and a run already on the queue scrapes nothing
 * and stops the chain: the import is on exactly when the token is configured.
 */
import { enqueueJob, withBusiness, type Database } from '@handy-os/db';
import {
  loadMaterialsSettings,
  materialsImportRunAt,
  nextMaterialsImportOn,
  runScrewfixImport,
  type ScrewfixImportResult,
  type ScrewfixSearch,
} from '@handy-os/quoting';

import type { ClaimGuard } from './claim';

export const MATERIALS_IMPORT_DEDUPE = (runOn: string) => `materials.import:screwfix:${runOn}`;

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
  { outcome: 'ran'; result: ScrewfixImportResult; next: string } | { outcome: 'not_configured' };

/** The handler: run the import with the configured search, then put the next run on the clock. */
export async function materialsImportRun(
  db: Database,
  business: { businessId: string },
  now: Date,
  search: ScrewfixSearch | null,
  claim?: ClaimGuard,
): Promise<MaterialsImportOutcome> {
  if (!search) return { outcome: 'not_configured' };
  const result = await runScrewfixImport(db, business, { search, now, claim });
  const { runOn: next } = await scheduleMaterialsImport(db, business, now, claim);
  return { outcome: 'ran', result, next };
}
