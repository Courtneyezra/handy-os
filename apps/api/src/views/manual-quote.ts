/** The catalogue and existing receipt documents Ben can use on this job. Prices remain the engine's. */
import type { BusinessScope } from '@handy-os/db';
import { schema } from '@handy-os/db';
import { loadEmergencyRate } from '@handy-os/quoting';
import { and, asc, eq } from 'drizzle-orm';

export async function manualQuoteStart(scope: BusinessScope, jobId: string) {
  const [job] = await scope.tx
    .select()
    .from(schema.jobs)
    .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
  if (!job) return null;
  const [quote] = await scope.tx
    .select({ id: schema.quotes.id })
    .from(schema.quotes)
    .where(and(eq(schema.quotes.businessId, scope.businessId), eq(schema.quotes.jobId, jobId)));
  const skus = await scope.tx
    .select()
    .from(schema.skus)
    .where(and(eq(schema.skus.businessId, scope.businessId), eq(schema.skus.isActive, true)))
    .orderBy(asc(schema.skus.name));
  const receipts = await scope.tx
    .select()
    .from(schema.documents)
    .where(
      and(
        eq(schema.documents.businessId, scope.businessId),
        eq(schema.documents.jobId, jobId),
        eq(schema.documents.kind, 'receipt'),
        eq(schema.documents.durability, 'stored'),
      ),
    )
    .orderBy(asc(schema.documents.createdAt));
  return {
    jobId,
    available: !quote && !job.closedAt && ['enquiry', 'scoping', 'chat_scoping'].includes(job.stage),
    services: skus
      .filter((s) => s.kind === 'service' && s.shape)
      .map((s) => ({
        skuCode: s.code,
        name: s.name,
        shape: s.shape!,
        tiers: (s.tiers ?? []).map((t) => t.label),
      })),
    materials: skus.filter((s) => s.kind === 'material').map((s) => ({ skuCode: s.code, name: s.name })),
    receipts: receipts.map((r) => ({ documentId: r.id, createdAt: r.createdAt.toISOString() })),
    emergencyRate: await loadEmergencyRate(scope),
  };
}
