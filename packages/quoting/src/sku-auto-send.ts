/** Evidence adapter for the pure SKU gate. No price or quote state is written here. */
import { and, eq, inArray, isNull, notInArray } from 'drizzle-orm';
import { schema, type BusinessScope } from '@handy-os/db';
import { type Actor } from '@handy-os/contracts';
import {
  autonomyLevel,
  caseFileOfJob,
  lockAutonomy,
  readLadderDecisions,
  readSkuAutoSendPolicy,
  recordAgentDecision,
  recordReview,
} from '@handy-os/desk';
import {
  SKU_AUTO_SEND_ACTION,
  skuAutoSendEligibility,
  skuSegment,
  applyPerLineGuardrails,
} from '@handy-os/domain';
import type { QuoteVersionView } from './quotes';
import { loadPricingSettings } from './settings';
import { getReferencePrice } from './reference-rates';

const normal = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

export async function assessSkuAutoSend(scope: BusinessScope, version: QuoteVersionView, record = true) {
  const policy = await readSkuAutoSendPolicy(scope);
  const stored = await caseFileOfJob(scope, version.jobId);
  const [job] = await scope.tx
    .select()
    .from(schema.jobs)
    .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, version.jobId)));
  const [existingLead] =
    version.status === 'draft'
      ? await scope.tx
          .select({ id: schema.assignments.id })
          .from(schema.assignments)
          .where(
            and(
              eq(schema.assignments.businessId, scope.businessId),
              eq(schema.assignments.jobId, version.jobId),
              eq(schema.assignments.role, 'lead'),
              isNull(schema.assignments.releasedAt),
            ),
          )
      : [];
  const exceptions = await scope.tx
    .select({ id: schema.exceptions.id })
    .from(schema.exceptions)
    .where(
      and(
        eq(schema.exceptions.businessId, scope.businessId),
        isNull(schema.exceptions.resolvedAt),
        eq(schema.exceptions.jobId, version.jobId),
        notInArray(schema.exceptions.kind, ['unassigned', 'message_unsent']),
      ),
    );
  const skuIds = [...new Set(version.lines.flatMap((l) => (l.skuId ? [l.skuId] : [])))].sort();
  const services = skuIds.length
    ? await scope.tx
        .select()
        .from(schema.skus)
        .where(
          and(
            eq(schema.skus.businessId, scope.businessId),
            inArray(schema.skus.id, skuIds),
            eq(schema.skus.kind, 'service'),
            eq(schema.skus.isActive, true),
          ),
        )
    : [];
  const byId = new Map(services.map((s) => [s.id, s]));
  const levels: Record<string, string> = {};
  for (const skuId of skuIds) {
    const segment = skuSegment(skuId);
    await lockAutonomy(scope, SKU_AUTO_SEND_ACTION, segment);
    levels[segment] = await autonomyLevel(scope, SKU_AUTO_SEND_ACTION, segment);
  }
  const decisions = await readLadderDecisions(scope);
  const { settings } = await loadPricingSettings(scope);
  // Read the existing margin/reference floor; this gate never reprices a catalogue line or
  // invents a new profit threshold. The pricing engine owns these rules.
  const profitFloorPasses = version.lines.every((line) => {
    const reference = getReferencePrice(
      line.category,
      line.minutes + line.allowanceMinutes,
      settings.referenceContingencyPercent,
    );
    const guard = applyPerLineGuardrails({
      suggestedPricePence: line.labourPence,
      hourlyRatePence: reference.hourlyRatePence,
      minimumChargePence: reference.minimumChargePence,
      timeEstimateMinutes: line.minutes + line.allowanceMinutes,
      urgency: 'standard',
      minMarginPencePerHour: settings.minMarginPencePerHour,
    });
    return line.labourPence >= guard.floorPence;
  });
  // A picture's mere presence is insufficient. Require a high-confidence fact about this exact
  // scope, sourced to an opened, durable customer picture. Unknown provenance stays human-checked.
  const mediaSupports = (title: string, skuName: string | undefined) =>
    stored?.file.facts.some((f) => {
      const source = f.source;
      if (source.kind !== 'media_description' || (f.confidence ?? 0) < 0.9) return false;
      if (![title, skuName].some((text) => text && normal(text) === normal(f.value))) return false;
      const turn = stored.file.turns.find((t) => t.id === source.turnId && t.direction === 'inbound');
      return (
        turn?.media.some(
          (m) => m.id === source.mediaId && m.stored === 'durable' && m.description?.confidence === 'high',
        ) ?? false
      );
    }) ?? false;
  const decision = skuAutoSendEligibility(
    {
      lines: version.lines.map((l) => ({
        skuId: l.priceBasis === 'catalogue' && l.skuId && byId.has(l.skuId) ? l.skuId : null,
        // Catalogue pricing alone is not evidence that the service matched the scope. The
        // automatic matcher accepts exact names; an explicitly supplied but mismatched SKU
        // must not borrow that confidence from the legacy catalogue pricing path.
        confidence:
          l.skuId && normal(l.description) === normal(byId.get(l.skuId)?.name ?? '') ? l.confidence : 'low',
        mediaSupportsScope: mediaSupports(
          l.selectedTier
            ? `${l.description}: ${l.selectedTier}`
            : l.unitCount !== null
              ? `${l.description}: ${l.unitCount} units`
              : l.description,
          l.selectedTier || l.unitCount !== null ? undefined : l.skuId ? byId.get(l.skuId)?.name : undefined,
        ),
        needsReview: l.checkThis || !!l.unresolved || l.flags.length > 0,
      })),
      openQuestions: Array.isArray(version.openQuestions) ? version.openQuestions.length : 1,
      totalPence: version.totalPence,
      profitFloorPasses,
      pricingLimitsPass:
        version.breaches.length === 0 &&
        version.lines.every(
          (l) =>
            l.minutes > 0 &&
            (l.floorPence === null || l.labourPence >= l.floorPence) &&
            (l.ceilingPence === null || l.labourPence <= l.ceilingPence),
        ),
      flagged:
        !!existingLead ||
        !stored ||
        !job ||
        job.closedAt !== null ||
        !['enquiry', 'scoping', 'quoted'].includes(job.stage) ||
        job.regulatedFlags.length > 0 ||
        job.keepAnEye ||
        exceptions.length > 0 ||
        stored.file.held.length > 0 ||
        stored.file.flags.length > 0,
    },
    policy,
    { levels, decisions },
  );
  const reviewSample =
    decision.eligible && parseInt(version.id.replaceAll('-', '').slice(0, 8), 16) % policy.reviewEvery === 0;
  if (record && stored)
    for (const skuId of skuIds) {
      if (!byId.has(skuId)) continue;
      await recordAgentDecision(scope, {
        caseFileId: stored.file.id,
        jobId: version.jobId,
        agent: 'quote',
        action: SKU_AUTO_SEND_ACTION,
        arguments: { versionId: version.id, skuId, category: skuSegment(skuId), reviewSample },
        rationale: decision.eligible
          ? 'Catalogue scope passed the auto-send gate.'
          : 'Catalogue scope requires the handyman price check.',
        autonomy: decision.eligible ? 'auto' : 'approve',
        idempotencyKey: `sku-auto-send:${version.id}:${skuId}`,
      });
    }
  return { ...decision, reviewSample, skuIds };
}

/** Handyman checks seed the same per-SKU evidence that post-hoc reviews maintain. */
export async function reviewSkuDraft(
  scope: BusinessScope,
  version: QuoteVersionView,
  verdict: 'approved' | 'edited' | 'rejected',
  by: Actor,
  at: Date,
) {
  const rows = await scope.tx
    .select({ id: schema.events.id, payload: schema.events.payload })
    .from(schema.events)
    .where(
      and(
        eq(schema.events.businessId, scope.businessId),
        eq(schema.events.jobId, version.jobId),
        eq(schema.events.type, 'agent.decided'),
      ),
    );
  for (const row of rows) {
    const payload = row.payload as { action?: string; arguments?: { versionId?: string } };
    if (payload.action !== SKU_AUTO_SEND_ACTION || payload.arguments?.versionId !== version.id) continue;
    await recordReview(scope, { decisionEventId: row.id, operationId: version.id, verdict, by, at });
  }
}
