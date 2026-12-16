/**
 * What the quote agent is given to draft a job, and how its draft is read: one gathering for Handy's
 * automatic quotes (the worker's lane) and for a draft Ben asks the desk for, so the same
 * conversation gets the same draft from either.
 */
import {
  assumeReopeningQuestions,
  settleAssumedQuestions,
  type QuoteAgentInput,
  type QuoteAgentRun,
  type QuoteAgentTools,
} from '@handy-os/agents';
import { isJobCategory, type JobCategory } from '@handy-os/contracts';
import { schema, withBusiness, type BusinessContext, type BusinessScope, type Database } from '@handy-os/db';
import { loadCaseFile, type CaseFile } from '@handy-os/desk';
import { isOpenGateField } from '@handy-os/domain';
import {
  loadPriceCard,
  loadQuoteVersion,
  materialsCatalogue,
  priorAttempt,
  searchMaterialsCatalogue,
  similarPastQuotes,
  StaleQuoteScopeError,
  type AgentDraftLine,
} from '@handy-os/quoting';
import { and, eq, isNull } from 'drizzle-orm';
import { matchJob } from './matcher';
import { suggestTierDays, travelMilesOf, type QuoteDayDeps } from './quote-visit';

/** A line of the intake's reading, as the quote agent is handed it. */
export type QuoteIntakeLine = NonNullable<QuoteAgentInput['intakeLines']>[number] & {
  reviewNote?: string | null;
};

export type PriorLines = NonNullable<Awaited<ReturnType<typeof priorAttempt>>>['lines'];

export interface QuoteAgentJob {
  scopeVersion: number;
  title: string;
  scope: Record<string, unknown>;
  postcode: string | null;
  latitude: number | null;
  longitude: number | null;
  handyman: string | null;
  category: JobCategory;
  /** What the photos and videos on the job's conversations showed, as the vision step described them. */
  mediaAnalysis: string[];
  /** From the handyman's base to the property in a straight line; null when either is unknown. */
  travelDistanceMiles: number | null;
  /** The lines of the version being redrafted; none on a first draft. */
  sourceLines: PriorLines;
}

/** At most this many media descriptions reach the agent, the latest kept. */
const MEDIA_FOR_QUOTE = 12;

/** What the photos and videos on these conversations showed, in words, each once, the latest kept. */
export function mediaDescriptionsOf(files: ReadonlyArray<Pick<CaseFile, 'turns'>>): string[] {
  const seen = new Set<string>();
  const described: string[] = [];
  for (const file of files)
    for (const turn of file.turns)
      for (const media of turn.media ?? []) {
        const words = media.description?.description.trim();
        if (!words || seen.has(media.id)) continue;
        seen.add(media.id);
        described.push(`${media.kind === 'video' ? 'Video' : 'Photo'}: ${words.slice(0, 600)}`);
      }
  return described.slice(-MEDIA_FOR_QUOTE);
}

async function mediaAnalysisOf(scope: BusinessScope, jobId: string): Promise<string[]> {
  const rows = await scope.tx
    .select({ id: schema.caseFiles.id })
    .from(schema.caseFiles)
    .where(and(eq(schema.caseFiles.businessId, scope.businessId), eq(schema.caseFiles.jobId, jobId)));
  const files: CaseFile[] = [];
  for (const { id } of rows) {
    const stored = await loadCaseFile(scope, id);
    if (stored) files.push(stored.file);
  }
  return mediaDescriptionsOf(files);
}

export async function readQuoteAgentJob(
  db: Database,
  context: BusinessContext,
  input: {
    jobId: string;
    handymanPartyId?: string | null;
    intakeLines?: readonly QuoteIntakeLine[];
    sourceVersionId?: string;
  },
  now: Date,
): Promise<QuoteAgentJob> {
  return withBusiness(db, context, async (scope) => {
    const [job] = await scope.tx
      .select({
        scopeVersion: schema.jobs.scopeVersion,
        scope: schema.jobs.scope,
        title: schema.objectives.title,
        postcode: schema.properties.postcode,
        latitude: schema.properties.latitude,
        longitude: schema.properties.longitude,
      })
      .from(schema.jobs)
      .innerJoin(
        schema.objectives,
        and(
          eq(schema.objectives.businessId, schema.jobs.businessId),
          eq(schema.objectives.id, schema.jobs.objectiveId),
        ),
      )
      .leftJoin(
        schema.properties,
        and(
          eq(schema.properties.businessId, schema.jobs.businessId),
          eq(schema.properties.id, schema.jobs.propertyId),
        ),
      )
      .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, input.jobId)));
    if (!job) throw new Error(`this business has no job ${input.jobId}`);
    const [lead] = await scope.tx
      .select({ partyId: schema.assignments.contractorPartyId })
      .from(schema.assignments)
      .where(
        and(
          eq(schema.assignments.businessId, scope.businessId),
          eq(schema.assignments.jobId, input.jobId),
          eq(schema.assignments.role, 'lead'),
          isNull(schema.assignments.releasedAt),
        ),
      );
    let handyman = input.handymanPartyId ?? lead?.partyId ?? null;
    if (!handyman)
      handyman = (await matchJob(scope, { jobId: input.jobId }, now))[0]?.contractorPartyId ?? null;
    const prior = input.sourceVersionId
      ? await priorAttempt(scope, input.jobId, input.sourceVersionId)
      : null;
    if (input.sourceVersionId && !prior) throw new Error('The redraft source does not belong to this job.');
    const priorVersion = prior ? await loadQuoteVersion(scope, prior.versionId) : null;
    if (priorVersion) {
      const [receipt] = await scope.tx
        .select({ id: schema.events.id })
        .from(schema.events)
        .where(
          and(
            eq(schema.events.businessId, scope.businessId),
            eq(schema.events.jobId, input.jobId),
            eq(
              schema.events.idempotencyKey,
              `quote.agent_draft:${input.jobId}:redraft:${input.sourceVersionId}`,
            ),
          ),
        );
      // A redraft consumes the pending answer; accepting the old quote still stays fenced.
      if (!receipt && priorVersion.scopeVersion !== job.scopeVersion)
        throw new StaleQuoteScopeError(priorVersion.id);
    }
    const named = input.intakeLines?.map((l) => l.category).find((c) => isJobCategory(c));
    const category: JobCategory =
      (named as JobCategory | undefined) ?? priorVersion?.lines[0]?.category ?? 'other';
    return {
      scopeVersion: job.scopeVersion,
      title: job.title,
      scope: (job.scope ?? {}) as Record<string, unknown>,
      postcode: job.postcode ?? null,
      latitude: job.latitude ?? null,
      longitude: job.longitude ?? null,
      handyman,
      category,
      mediaAnalysis: await mediaAnalysisOf(scope, input.jobId),
      sourceLines: prior?.lines ?? [],
      travelDistanceMiles: await travelMilesOf(scope, handyman, {
        latitude: job.latitude ?? null,
        longitude: job.longitude ?? null,
      }),
    };
  });
}

/** The quote agent's input for a scoped job. */
export function quoteAgentInput(
  job: QuoteAgentJob,
  read: {
    intakeLines: readonly QuoteIntakeLine[];
    knowledge: QuoteAgentInput['knowledge'];
    presentation?: QuoteAgentInput['presentation'];
    answers?: Array<{ question: string; answer: string }>;
    withdrawnKeys?: string[];
    standingKeys?: string[];
  },
): QuoteAgentInput {
  return {
    brief: {
      category: job.category,
      job: job.title,
      ...(typeof job.scope.summary === 'string' ? { summary: job.scope.summary } : {}),
      ...(read.answers?.length ? { customer_answers: read.answers } : {}),
    },
    intakeLines: read.intakeLines.map((line) => ({
      lineKey: line.lineKey,
      title: line.title,
      detail: line.detail,
      category: line.category,
      ...(line.subcategories?.length ? { subcategories: line.subcategories } : {}),
      assumptions: line.assumptions,
      notIncluded: line.notIncluded,
      quantity: line.quantity,
    })),
    ...(read.withdrawnKeys?.length ? { withdrawnKeys: read.withdrawnKeys } : {}),
    ...(read.standingKeys?.length ? { standingKeys: read.standingKeys } : {}),
    ...(job.mediaAnalysis.length ? { mediaAnalysis: job.mediaAnalysis } : {}),
    handyman: job.handyman ?? '',
    address: job.postcode,
    knowledge: read.knowledge,
    presentation: read.presentation,
  };
}

type RunDraft = NonNullable<QuoteAgentRun['draft']>;

/**
 * The run's draft with the questions the desk does not ask written onto its lines: those about a
 * detail the quote assumes, and those that would reopen a gate that is not to be reopened.
 */
export function settledQuoteDraft(
  draft: RunDraft,
  rules: {
    assumedFields?: Parameters<typeof settleAssumedQuestions>[1];
    briefFields?: Readonly<Record<string, { value: unknown }>>;
    assumeOpenQuestions?: boolean;
  },
): RunDraft {
  return assumeReopeningQuestions(
    settleAssumedQuestions(draft, rules.assumedFields ?? []),
    (question) =>
      !!rules.assumeOpenQuestions || isOpenGateField(question.field ?? '', rules.briefFields ?? {}),
  );
}

/** The draft's lines as the price writer takes them, each with what the intake would have a person check. */
export function agentDraftLines(
  lines: RunDraft['lines'],
  intakeLines: readonly QuoteIntakeLine[],
): AgentDraftLine[] {
  return lines.map((line) => ({
    lineKey: line.lineKey,
    ...(line.insteadOf ? { insteadOf: line.insteadOf } : {}),
    ...(line.unchanged ? { unchanged: true } : {}),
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
    reviewNote:
      intakeLines
        .filter((source, index) =>
          [line.lineKey, ...(line.foldedKeys ?? [])].includes(source.lineKey ?? `intake-${index + 1}`),
        )
        .map((source) => source.reviewNote)
        .filter(Boolean)
        .join('; ') || undefined,
    scopeSteps: line.scopeSteps,
  }));
}

/** The agent's tools, answered from this business's rows and the routing sidecar. */
export function quoteAgentTools(
  db: Database,
  context: BusinessContext,
  job: {
    jobId: string;
    postcode: string | null;
    latitude: number | null;
    longitude: number | null;
    sourceVersionId?: string;
  },
  deps: QuoteDayDeps & { now: Date; slotLimit?: number },
): QuoteAgentTools {
  const scoped = <T>(run: (scope: BusinessScope) => Promise<T>) => withBusiness(db, context, run);
  return {
    // Handy's price card: the customer's price is the same whoever does the work (call C5a).
    rate_card: () =>
      scoped(async (scope) => {
        const card = await loadPriceCard(scope);
        return {
          ref: `pricecard:v${card.version}`,
          version: card.version,
          hourlyPence: card.hourlyPence,
          minimumChargePence: card.minimumChargePence,
          materialsMarkupBps: card.materialsMarkupBps,
          categoryHourlyPence: card.categoryHourlyPence,
          categoryMinimumPence: card.categoryMinimumPence,
        };
      }),
    materials_catalogue: (category) => scoped((scope) => materialsCatalogue(scope, category, deps.now)),
    materials_search: (terms) => scoped((scope) => searchMaterialsCatalogue(scope, terms, deps.now)),
    similar_past_quotes: (category) =>
      scoped((scope) => similarPastQuotes(scope, category, { excludeJobId: job.jobId })),
    prior_attempt: () =>
      job.sourceVersionId
        ? scoped((scope) => priorAttempt(scope, job.jobId, job.sourceVersionId))
        : Promise.resolve(null),
    suggest_slots: (handyman, _address, tier, minutes) =>
      scoped(async (scope) => ({
        tier,
        days: handyman
          ? await suggestTierDays(
              scope,
              {
                jobId: job.jobId,
                handyman,
                place: { postcode: job.postcode, latitude: job.latitude, longitude: job.longitude },
                tier,
                minutes,
                slotLimit: deps.slotLimit,
              },
              deps.now,
              deps,
            )
          : [],
      })),
  };
}
