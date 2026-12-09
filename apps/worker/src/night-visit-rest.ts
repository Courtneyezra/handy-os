/**
 * What a made-safe home still needs is priced by Handy from the video the night visit's handyman filed:
 * a new price on the tenant's repair, through the same quote agent a home visit's finding goes through,
 * which the price writer then approves and sends as any other quote. It never goes on the visit's job,
 * so it never joins the night charge. Where Handy cannot price it, Ben's card has the video
 * (`escalateNightVisitRest`, once the queue gives up on this job).
 */
import type { DescribeCall, DescribeResult } from '@handy-os/agents';
import { withBusiness, type BusinessContext, type Database } from '@handy-os/db';
import { nightVisitRestToPrice } from '@handy-os/orchestration';
import { draftWithQuoteAgent, type QuoteAgentLaneDeps } from './quote-agent-lane';

export interface NightVisitRestDeps {
  quoteAgent: QuoteAgentLaneDeps;
  /** The video reading route. Absent, Handy cannot price it and Ben is asked. */
  describe?: (input: DescribeCall) => Promise<DescribeResult>;
}

export async function priceNightVisitRest(
  db: Database,
  context: BusinessContext,
  input: { visitId: string },
  now: Date,
  deps: NightVisitRestDeps,
): Promise<'skipped' | 'drafted'> {
  const rest = await withBusiness(db, context, (scope) => nightVisitRestToPrice(scope, input.visitId));
  if (!rest) return 'skipped';
  if (!deps.describe) throw new Error('Handy has no way to read the video of what is left to fix');
  const read = await deps.describe({
    path: rest.video.storageKey,
    kind: 'video',
    mimeType: '',
    mediaId: rest.video.id,
    customerContext: 'What is left to fix after a night visit made the home safe',
    purpose: 'found_work',
  });
  if (!read.ok) throw new Error(`Handy could not read the video of what is left: ${read.reason}`);
  const asked = rest.scopeLines.filter(
    (line): line is { lineKey?: string; title: string; detail?: string } =>
      typeof (line as { title?: unknown }).title === 'string',
  );
  const result = await draftWithQuoteAgent(
    db,
    context,
    {
      jobId: rest.jobId,
      // Its own attempt, so a desk draft of the same job never stands in for it.
      attemptKey: `${rest.jobId}:night-rest:${input.visitId}`,
      // A redraft from the price that stands, so what was already agreed stays and what is left is added.
      ...(rest.standingVersionId ? { sourceVersionId: rest.standingVersionId } : {}),
      intakeLines: [
        ...asked,
        {
          lineKey: 'night-rest',
          title: 'What is left to fix after the night visit',
          detail: `The handyman filmed what is left to fix once the home was safe: ${read.description}`,
        },
      ],
    },
    { ...deps.quoteAgent, now: () => now },
  );
  if (!result.drafted)
    throw new Error(`Handy could not price what is left: ${result.run.error ?? 'no draft'}`);
  return 'drafted';
}
