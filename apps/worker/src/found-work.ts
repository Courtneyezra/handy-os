/**
 * Handy's price for extra work a handyman described on site (`extra.price`). The photos are
 * described, the quote agent drafts lines for the new work beside the ones the job already has, and
 * `recordFoundPrice` (@handy-os/orchestration) has the price writer price them. The handyman gives
 * no time estimate. The models are called outside every transaction.
 *
 * The operator is asked after `FOUND_WORK_PRICE_WAIT_MS` without a price. `extra.chase` does that,
 * and so does the clock here: the queue runs one job at a time, so while Handy is still pricing,
 * the chase behind it cannot run.
 */
import { runQuoteAgent, type DescribeCall, type DescribeResult } from '@handy-os/agents';
import { alertApprover, type GateDeps } from '@handy-os/comms';
import { FOUND_WORK_PRICE_WAIT_MS } from '@handy-os/contracts';
import { schema, withBusiness, type BusinessContext, type Database } from '@handy-os/db';
import { approvedKnowledge } from '@handy-os/desk';
import { chaseFoundWork, foundWorkToPrice, recordFoundPrice } from '@handy-os/orchestration';
import { and, eq } from 'drizzle-orm';
import { quoteAgentTools, type QuoteAgentLaneDeps } from './quote-agent-lane';

export interface FoundWorkDeps {
  quoteAgent: QuoteAgentLaneDeps;
  /** The photo description route. Absent, Handy prices from the words alone. */
  describe?: (input: DescribeCall) => Promise<DescribeResult>;
  /** The gate, for the operator's message when pricing runs past its time. */
  gate?: GateDeps;
  /** How long Handy has before the operator is asked. Tests shorten it. */
  waitMs?: number;
}

export async function priceFoundWorkJob(
  db: Database,
  context: BusinessContext,
  input: { extraWorkId: string; round: number },
  now: Date,
  deps: FoundWorkDeps,
): Promise<'skipped' | 'priced'> {
  const waitMs = deps.waitMs ?? FOUND_WORK_PRICE_WAIT_MS;
  const find = await withBusiness(db, context, (scope) => foundWorkToPrice(scope, input));
  if (!find) return 'skipped';
  let chasing: Promise<unknown> = Promise.resolve();
  const clock = setTimeout(() => {
    chasing = (async () => {
      const at = new Date(now.getTime() + waitMs);
      const exceptionId = await chaseFoundWork(db, context, input, at);
      if (exceptionId && deps.gate)
        await alertApprover(db, context, { exceptionId }, { ...deps.gate, now: () => at });
    })();
    // The queued chase and alert still stand behind this one: a failure here is theirs to repeat.
    chasing.catch(() => undefined);
  }, waitMs);
  try {
    const described = await Promise.all(
      find.photos.map((photo) =>
        deps.describe?.({
          path: photo.storageKey,
          kind: 'image',
          mimeType: '',
          mediaId: photo.documentId,
          customerContext: find.description,
        }),
      ),
    );
    const [job] = await withBusiness(db, context, (scope) =>
      scope.tx
        .select({
          postcode: schema.properties.postcode,
          latitude: schema.properties.latitude,
          longitude: schema.properties.longitude,
        })
        .from(schema.jobs)
        .leftJoin(
          schema.properties,
          and(
            eq(schema.properties.businessId, schema.jobs.businessId),
            eq(schema.properties.id, schema.jobs.propertyId),
          ),
        )
        .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, find.jobId))),
    );
    const place = {
      postcode: job?.postcode ?? null,
      latitude: job?.latitude ?? null,
      longitude: job?.longitude ?? null,
    };
    const mediaAnalysis = described.flatMap((result) => (result?.ok ? [`Photo: ${result.description}`] : []));
    const run = await runQuoteAgent(
      {
        brief: { category: find.standing.lines[0]?.category ?? 'other', job: find.description },
        foundWork: {
          description: find.description,
          alreadyQuoted: find.standing.lines.map((line) => line.description),
        },
        ...(mediaAnalysis.length ? { mediaAnalysis } : {}),
        handyman: find.leadPartyId ?? '',
        address: place.postcode,
        // The extra stays with the visit or takes a day of its own when it is offered: no dates here.
        tiers: [],
        knowledge: await withBusiness(db, context, approvedKnowledge),
      },
      quoteAgentTools(db, context, { jobId: find.jobId, ...place }, { ...deps.quoteAgent, now }),
      deps.quoteAgent.client,
    );
    if (!run.draft) throw new Error(`Handy could not price the extra work: ${run.error ?? 'no draft'}`);
    await recordFoundPrice(
      db,
      context,
      {
        ...input,
        surveyNeeded: run.draft.surveyNeeded,
        lines: run.draft.lines
          // An either-or option has no place on work the customer answers whole.
          .filter((line) => !line.insteadOf)
          .map((line) => ({
            lineKey: line.lineKey,
            description: line.description,
            category: line.category,
            notIncluded: line.notIncluded,
            minutes: line.minutes,
            unitCount: line.unitCount,
            ...(line.extraMinutes ? { extraMinutes: line.extraMinutes } : {}),
            materials: line.materials,
            allowances: line.allowances,
            unresolved: line.unresolved,
            confidence: line.confidence,
            assumptions: line.assumptions,
            scopeSteps: line.scopeSteps,
          })),
      },
      deps.quoteAgent.now?.() ?? now,
    );
    return 'priced';
  } finally {
    clearTimeout(clock);
    await chasing.catch(() => undefined);
  }
}
