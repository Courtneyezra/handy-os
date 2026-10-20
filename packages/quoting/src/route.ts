/**
 * From a scoped job to a draft quote, in one step:
 *
 *   intake      the job's lines, as the desk scoped them: no figures
 *   estimator   measures: time ranges, materials from the price list, flags (estimator.ts). No price
 *   engine      prices: the only engine, with the business's settings and price list (engine.ts)
 *   draft       the engine's draft, stored by the one price writer for the assigned handyman
 *
 * The estimator failing never leaves a job without a draft: every line is then priced from the
 * reference rate and flagged, with the failure as the reason, so a person always has something to
 * look at. Nothing here reaches a customer.
 *
 * Lifted from handyservices-app `runRouteAChain` (server/comms-v2/ported/route-a.ts); see
 * docs/pricing-provenance.md.
 */
import { isUuid, type JobCategory } from '@handy-os/contracts';
import { withBusiness, type BusinessContext, type BusinessScope, type Database } from '@handy-os/db';
import type { ContextualSignals } from './engine-types';
import { estimateOrFallback, type IntakeLine } from './estimator';
import type { AgentRunner, ModelClient } from './model';
import { draftQuote, JobNotFoundError } from './price-writer';
import { findEngineDraft, type DraftedQuote } from './quotes';
import { loadPricingSettings } from './settings';
import { loadSkuLookup } from './sku';

export interface DraftFromIntakeInput {
  jobId: string;
  intakeLines: IntakeLine[];
  signals?: Partial<ContextualSignals>;
  customerContext?: string;
  visitCount?: number;
  travelDistanceMiles?: number;
  scheduledDate?: Date | string | null;
}

export interface DraftFromIntakeDeps {
  assertCurrent?: (scope: BusinessScope) => Promise<void>;
  llm: ModelClient;
  runner: AgentRunner;
  history?: (category: JobCategory, keywords: string[]) => Promise<number[]>;
  retryDelayMs?: number;
}

export interface DraftFromIntake extends DraftedQuote {
  /** Why the estimator failed, when it did: the draft was then priced from reference rates, every line flagged. */
  estimatorFailed: string | null;
}

export async function draftQuoteFromIntake(
  db: Database,
  context: BusinessContext,
  input: DraftFromIntakeInput,
  deps: DraftFromIntakeDeps,
): Promise<DraftFromIntake> {
  if (!isUuid(input.jobId)) throw new JobNotFoundError(input.jobId);
  const before = await withBusiness(db, context, async (scope) => {
    const found = await findEngineDraft(scope, input.jobId);
    if (!found) throw new JobNotFoundError(input.jobId);
    if (found.existing) return { existing: found.existing, scopeVersion: found.scopeVersion };
    await deps.assertCurrent?.(scope);
    const { settings } = await loadPricingSettings(scope);
    return {
      existing: null,
      scopeVersion: found.scopeVersion,
      settings,
      skuLookup: await loadSkuLookup(scope),
    };
  });
  // This scope of the job already has its draft: nothing is estimated or priced again.
  if (before.existing) return { ...before.existing, estimatorFailed: null };

  const estimate = await estimateOrFallback(input.intakeLines, {
    runner: deps.runner,
    skuLookup: before.skuLookup,
    allowance: { setupMinutes: before.settings.setupMinutes, cleanupMinutes: before.settings.cleanupMinutes },
    ...(deps.history ? { history: deps.history } : {}),
  });
  const drafted = await draftQuote(
    db,
    context,
    {
      jobId: input.jobId,
      expectedScopeVersion: before.scopeVersion,
      estimate,
      ...(input.signals ? { signals: input.signals } : {}),
      ...(input.customerContext ? { customerContext: input.customerContext } : {}),
      ...(input.visitCount != null ? { visitCount: input.visitCount } : {}),
      ...(input.travelDistanceMiles != null ? { travelDistanceMiles: input.travelDistanceMiles } : {}),
      ...(input.scheduledDate ? { scheduledDate: input.scheduledDate } : {}),
    },
    { llm: deps.llm, retryDelayMs: deps.retryDelayMs, assertCurrent: deps.assertCurrent },
  );
  return { ...drafted, estimatorFailed: estimate.status === 'failed' ? (estimate.error ?? 'failed') : null };
}
