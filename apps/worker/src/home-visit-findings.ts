/**
 * Something a home visit found that needs more than the visit includes becomes a repair for the
 * landlord, priced by the quote agent the way work found on a job is: from the handyman's note and
 * photo. The price writer approves and sends it as it does any other quote.
 */
import type { DescribeCall, DescribeResult } from '@handy-os/agents';
import { systemActor } from '@handy-os/contracts';
import { schema, withBusiness, type BusinessContext, type BusinessScope, type Database } from '@handy-os/db';
import { raiseFindingUnpriced } from '@handy-os/desk';
import { openFindingRepair } from '@handy-os/orchestration';
import { and, eq } from 'drizzle-orm';
import { draftWithQuoteAgent, type QuoteAgentLaneDeps } from './quote-agent-lane';

export interface FindingDeps {
  quoteAgent: QuoteAgentLaneDeps;
  /** The photo reading route. Absent, Handy prices from the handyman's words. */
  describe?: (input: DescribeCall) => Promise<DescribeResult>;
}

export async function priceVisitFinding(
  db: Database,
  context: BusinessContext,
  input: { checkId: string },
  now: Date,
  deps: FindingDeps,
): Promise<'skipped' | 'drafted'> {
  const repair = await withBusiness(db, context, (scope) => openFindingRepair(scope, input.checkId));
  if (!repair) return 'skipped';
  const seen = await Promise.all(
    repair.photos.map((photo) =>
      deps.describe?.({
        path: photo.storageKey,
        kind: 'image',
        mimeType: '',
        mediaId: photo.documentId,
        customerContext: repair.note,
      }),
    ),
  );
  const result = await draftWithQuoteAgent(
    db,
    context,
    {
      jobId: repair.jobId,
      handymanPartyId: repair.handymanPartyId,
      intakeLines: [
        {
          lineKey: 'finding',
          title: repair.title,
          detail: [
            `Found on a home visit, in the ${repair.room.toLowerCase()}: ${repair.note}`,
            ...seen.flatMap((photo) => (photo?.ok ? [`Photo: ${photo.description}`] : [])),
          ].join('\n'),
        },
      ],
    },
    { ...deps.quoteAgent, now: () => now },
  );
  if (!result.drafted)
    throw new Error(`Handy could not price the finding: ${result.run.error ?? 'no draft'}`);
  return 'drafted';
}

/**
 * Handy has given up pricing a finding: its repair is opened, if no try got that far, and Ben has a
 * card to price it. A repair that already has a quote needs nobody.
 */
export async function escalateUnpricedFinding(
  scope: BusinessScope,
  input: { checkId: string },
  at: Date,
): Promise<void> {
  const repair = await openFindingRepair(scope, input.checkId);
  if (!repair) return;
  const { quotes } = schema;
  const [quoted] = await scope.tx
    .select({ id: quotes.id })
    .from(quotes)
    .where(and(eq(quotes.businessId, scope.businessId), eq(quotes.jobId, repair.jobId)))
    .limit(1);
  if (quoted) return;
  await raiseFindingUnpriced(scope, {
    jobId: repair.jobId,
    checkId: input.checkId,
    by: systemActor('home_visit'),
    at,
  });
}
