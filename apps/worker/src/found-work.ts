/**
 * Handy's reading of what a handyman showed on site (`extra.price`). His video is read, what is said
 * on it and what it shows, and kept with the find; his photos are described; and the quote agent
 * drafts what is new, what agreed work changes and what comes off, or asks him what it cannot price
 * without. `recordFoundPrice` (@handy-os/orchestration) takes the questions or has the price writer
 * price the changes. Gas work and asbestos stop here, as soon as they are read, and go to the
 * operator. The handyman gives no time estimate. The models are called outside every transaction.
 *
 * The operator is asked after `FOUND_WORK_PRICE_WAIT_MS` without a price. `extra.chase` does that,
 * and so does the clock here: the queue runs one job at a time, so while Handy is still pricing,
 * the chase behind it cannot run.
 */
import { recordFromUsage, runQuoteAgent, type DescribeCall, type DescribeResult } from '@handy-os/agents';
import { alertApprover, type GateDeps } from '@handy-os/comms';
import { FOUND_WORK_PRICE_WAIT_MS } from '@handy-os/contracts';
import { schema, withBusiness, type BusinessContext, type Database } from '@handy-os/db';
import { approvedKnowledge, namesAsbestos } from '@handy-os/desk';
import {
  chaseFoundWork,
  foundWorkToPrice,
  quoteAgentTools,
  recordFoundNeverPriced,
  recordFoundPrice,
  recordVideoWords,
} from '@handy-os/orchestration';
import { and, eq } from 'drizzle-orm';
import type { QuoteAgentLaneDeps } from './quote-agent-lane';

export interface FoundWorkDeps {
  quoteAgent: QuoteAgentLaneDeps;
  /** The video and photo reading route. Absent, Handy prices from the typed words, if there are any. */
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
): Promise<'skipped' | 'priced' | 'held'> {
  const waitMs = deps.waitMs ?? FOUND_WORK_PRICE_WAIT_MS;
  const find = await withBusiness(db, context, (scope) => foundWorkToPrice(scope, input));
  if (!find) return 'skipped';
  // The queue runs one job at a time, so the operator is messaged from here rather than behind it.
  const tellOperator = async (exceptionId: string, at: Date) => {
    if (deps.gate) await alertApprover(db, context, { exceptionId }, { ...deps.gate, now: () => at });
  };
  const neverPriced = async (reason: 'gas' | 'asbestos') => {
    const at = deps.quoteAgent.now?.() ?? now;
    const held = await recordFoundNeverPriced(db, context, { ...input, reason }, at);
    if (held) await tellOperator(held, at);
    return 'held' as const;
  };
  let chasing: Promise<unknown> = Promise.resolve();
  const clock = setTimeout(() => {
    chasing = (async () => {
      const at = new Date(now.getTime() + waitMs);
      const exceptionId = await chaseFoundWork(db, context, input, at);
      if (exceptionId) await tellOperator(exceptionId, at);
    })();
    // The queued chase and alert still stand behind this one: a failure here is theirs to repeat.
    chasing.catch(() => undefined);
  }, waitMs);
  try {
    let said = find.videoWords;
    // A voice note stands where a video would: the same words come out of it, so pricing is one path.
    const spoken = find.video
      ? { file: find.video, kind: 'video' as const, what: 'video' }
      : find.voice
        ? { file: find.voice, kind: 'audio' as const, what: 'voice note', seconds: find.voice.seconds }
        : null;
    if (said === null && spoken && deps.describe) {
      const read = await deps.describe({
        path: spoken.file.storageKey,
        kind: spoken.kind,
        mimeType: '',
        mediaId: spoken.file.documentId,
        customerContext: find.description,
        purpose: 'found_work',
        ...(spoken.kind === 'audio' ? { audioSeconds: spoken.seconds } : {}),
      });
      // What he showed or said is what there is to price from: without it there is nothing.
      if (!read.ok) throw new Error(`Handy could not read the ${spoken.what} of the work: ${read.reason}`);
      said = read.description;
      const held = await recordVideoWords(
        db,
        context,
        {
          ...input,
          words: said,
          call: {
            ...recordFromUsage('vision', read.model, null, read.usage, read.durationMs),
            ...(read.route ? { route: read.route } : {}),
            ...(read.reportedModel !== undefined ? { reportedModel: read.reportedModel } : {}),
            ...(read.audioSeconds ? { audioSeconds: read.audioSeconds } : {}),
          },
        },
        now,
      );
      if (held) {
        await tellOperator(held, now);
        return 'held';
      }
    }
    const words = [find.description, said].filter(Boolean).join('\n');
    if (!words) throw new Error('there is nothing of the work Handy can read');
    const described = await Promise.all(
      find.photos.map((photo) =>
        deps.describe?.({
          path: photo.storageKey,
          kind: 'image',
          mimeType: '',
          mediaId: photo.documentId,
          customerContext: words,
        }),
      ),
    );
    const mediaAnalysis = described.flatMap((result) => (result?.ok ? [`Photo: ${result.description}`] : []));
    if (mediaAnalysis.some(namesAsbestos)) return await neverPriced('asbestos');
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
    const agreed = find.standing.lines.filter((line) => line.status !== 'declined');
    const run = await runQuoteAgent(
      {
        brief: { category: agreed[0]?.category ?? 'other', job: words },
        foundWork: {
          description: words,
          agreed: agreed.map(({ lineKey, description, minutes }) => ({ lineKey, description, minutes })),
          ...(find.replies.length ? { replies: find.replies } : {}),
        },
        ...(mediaAnalysis.length ? { mediaAnalysis } : {}),
        handyman: find.leadPartyId ?? '',
        address: place.postcode,
        // The extra stays with the visit or takes a day of its own when it is offered: no dates here.
        tiers: [],
        knowledge: await withBusiness(db, context, (scope) => approvedKnowledge(scope, now)),
      },
      quoteAgentTools(db, context, { jobId: find.jobId, ...place }, { ...deps.quoteAgent, now }),
      deps.quoteAgent.client,
    );
    if (!run.draft) throw new Error(`Handy could not price the extra work: ${run.error ?? 'no draft'}`);
    if (run.draft.gasWork) return await neverPriced('gas');
    await recordFoundPrice(
      db,
      context,
      {
        ...input,
        asbestos: run.draft.asbestos,
        surveyNeeded: run.draft.surveyNeeded,
        removeLineKeys: run.draft.removedLines ?? [],
        // Only what could change the lines or the time a lot is worth keeping the customer waiting for.
        questions: find.mayAsk
          ? run.draft.openQuestions.filter((q) => q.impact === 'high').map((q) => q.question)
          : [],
        lines: run.draft.lines
          // An either-or option has no place on work the customer answers whole.
          .filter((line) => !line.insteadOf)
          .map((line) => ({
            lineKey: line.lineKey,
            ...(line.replaces ? { replaces: line.replaces } : {}),
            description: line.description,
            category: line.category,
            subcategories: line.subcategories,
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
