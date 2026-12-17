/**
 * Something a home visit found that needs more than the visit includes becomes a repair for the
 * landlord, priced by the quote agent the way work found on a job is: from the handyman's note and
 * photo. The price writer approves and sends it as it does any other quote.
 */
import type { DescribeCall, DescribeResult } from '@handy-os/agents';
import { systemActor } from '@handy-os/contracts';
import { schema, withBusiness, type BusinessContext, type BusinessScope, type Database } from '@handy-os/db';
import { namesAsbestos, namesGasWork, raiseFindingUnpriced } from '@handy-os/desk';
import { issueRepairToPrice, openFindingRepair } from '@handy-os/orchestration';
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
  // As in work found on a job, gas work and asbestos are never priced by Handy: Ben has the card.
  if (namesGasWork(repair.note) || namesAsbestos(`${repair.note}\n${repair.clipWords ?? ''}`)) {
    await withBusiness(db, context, (scope) => escalateUnpricedFinding(scope, input, now));
    return 'skipped';
  }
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
  const photoWords = seen.flatMap((photo) => (photo?.ok ? [photo.description] : []));
  // A photo read as asbestos stops the find as it does in found work, before any model is asked for a price.
  if (photoWords.some(namesAsbestos)) {
    await withBusiness(db, context, (scope) => escalateUnpricedFinding(scope, input, now));
    return 'skipped';
  }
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
            ...(repair.clipWords ? [`On the room's clip: ${repair.clipWords}`] : []),
            ...photoWords.map((words) => `Photo: ${words}`),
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

/** Ben has a card to price a landlord's repair Handy gave up on, unless it already has a quote. */
async function raiseUnlessQuoted(
  scope: BusinessScope,
  input: { jobId: string; cardKey: string; by: ReturnType<typeof systemActor>; at: Date },
): Promise<boolean> {
  const { quotes } = schema;
  const [quoted] = await scope.tx
    .select({ id: quotes.id })
    .from(quotes)
    .where(and(eq(quotes.businessId, scope.businessId), eq(quotes.jobId, input.jobId)))
    .limit(1);
  if (quoted) return false;
  await raiseFindingUnpriced(scope, {
    jobId: input.jobId,
    checkId: input.cardKey,
    by: input.by,
    at: input.at,
  });
  return true;
}

/**
 * Handy has given up pricing a finding: its repair is opened, if no try got that far, and Ben has a
 * card to price it. A repair that already has a quote needs nobody.
 */
export async function escalateUnpricedFinding(
  scope: BusinessScope,
  input: { checkId: string },
  at: Date,
): Promise<'raised' | 'skipped'> {
  const repair = await openFindingRepair(scope, input.checkId);
  if (!repair) return 'skipped';
  const raised = await raiseUnlessQuoted(scope, {
    jobId: repair.jobId,
    cardKey: input.checkId,
    by: systemActor('home_visit'),
    at,
  });
  return raised ? 'raised' : 'skipped';
}

/**
 * A wish the landlord asked a price for, or a sorted issue whose fix did not hold, is priced the way
 * a finding is: from the tenant's words. The price writer approves and sends it as any other quote.
 */
export async function priceHomeIssue(
  db: Database,
  context: BusinessContext,
  input: { issueId: string },
  now: Date,
  deps: { quoteAgent: QuoteAgentLaneDeps },
): Promise<'skipped' | 'drafted'> {
  const repair = await withBusiness(db, context, (scope) => issueRepairToPrice(scope, input.issueId));
  if (!repair) return 'skipped';
  const result = await draftWithQuoteAgent(
    db,
    context,
    {
      jobId: repair.jobId,
      intakeLines: [
        {
          lineKey: 'wish',
          title: repair.title,
          detail:
            repair.kind === 'sorted'
              ? `A tenant's own fix did not hold: ${repair.title}`
              : `Asked for by a tenant, not urgent: ${repair.title}`,
        },
      ],
    },
    { ...deps.quoteAgent, now: () => now },
  );
  if (!result.drafted)
    throw new Error(`Handy could not price the request: ${result.run.error ?? 'no draft'}`);
  return 'drafted';
}

/** Handy gave up pricing a wish: Ben has a card to price its repair, once. */
export async function escalateUnpricedIssue(
  scope: BusinessScope,
  input: { issueId: string },
  at: Date,
): Promise<'raised' | 'skipped'> {
  const repair = await issueRepairToPrice(scope, input.issueId);
  if (!repair) return 'skipped';
  const raised = await raiseUnlessQuoted(scope, {
    jobId: repair.jobId,
    cardKey: input.issueId,
    by: systemActor('home_issue'),
    at,
  });
  return raised ? 'raised' : 'skipped';
}
