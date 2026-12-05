/**
 * Something a home visit found that needs more than the visit includes becomes a repair for the
 * landlord, priced by the quote agent the way work found on a job is: from the handyman's note and
 * photo. The price writer approves and sends it as it does any other quote.
 */
import type { DescribeCall, DescribeResult } from '@handy-os/agents';
import { withBusiness, type BusinessContext, type Database } from '@handy-os/db';
import { openFindingRepair } from '@handy-os/orchestration';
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
