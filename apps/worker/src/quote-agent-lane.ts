/**
 * The worker's quote agent lane (WP5): a scoped job's draft by the quote agent, and its redraft
 * after the handyman's answer. The agent's tools are answered from the services, each in its own
 * short transaction; the model is called outside every transaction; the price is written only by
 * the quoting package's price writer (`draftAgentQuote`), at Handy's price card, for the handyman
 * the job goes to, paid at his own rate card. A draft the desk asks for once its case passed the gate
 * (`holdForAnswers`) and whose open questions reopen the gate waits for the customer's answers
 * instead of going to a handyman;
 * the desk's turn reopens the gate and asks them (WP4), and the draft after the answers redrafts it.
 *
 * The agent reads what the photos and videos on the job's conversations showed, as the vision step
 * described them. Its `rate_card` tool answers with Handy's price card: the customer's price is the
 * same whoever does the work, and the handyman's own card is only his pay (call C5a). The draft's
 * travel distance, for the price factors, is the straight line from the handyman's base to the
 * property, where both are known.
 *
 * Which drafter a business runs is its `quoting.drafter` setting: the quote agent unless it says
 * `engine` (call C4a, 22 Oct 2026).
 * Proved by `quote-agent-journeys.test.ts` and `quote-agent-lane.test.ts`.
 */
import {
  assumeReopeningQuestions,
  settleAssumedQuestions,
  reopensGate,
  runQuoteAgent,
  type ModelClient,
  type QuoteAgentRun,
  type QuoteAgentInput,
  type QuoteAgentTools,
} from '@handy-os/agents';
import { isOpenGateField, type FlexTierRule } from '@handy-os/domain';
import { systemActor, isJobCategory, isUuid, type JobCategory } from '@handy-os/contracts';
import { schema, withBusiness, type BusinessContext, type BusinessScope, type Database } from '@handy-os/db';
import {
  approvedKnowledge,
  loadCaseFile,
  caseFileOfJob,
  recordPresentation,
  saveQuotePresentation,
  restoreQuotePresentations,
  CaseFileConflictError,
  type CaseFile,
} from '@handy-os/desk';
import {
  distanceMiles,
  matchJob,
  suggestSlots,
  type TravelTimeProvider,
  type VroomSolver,
} from '@handy-os/orchestration';
import {
  draftAgentQuote,
  QUOTE_AGENT,
  type QuoteVersionView,
  StaleQuoteScopeError,
  setQuoteFlexDays,
  renewQuoteFlexDays,
  retainQuoteFlexDays,
  loadFlexConfig,
  loadPriceCard,
  loadQuoteVersion,
  materialsCatalogue,
  searchMaterialsCatalogue,
  priorAttempt,
  longestPickMinutes,
  priorityReachEnds,
  similarPastQuotes,
  type DraftedQuote,
  type FlexDays,
} from '@handy-os/quoting';
import { addDays, capacityOverDays, ukDay, diaryMinutes } from '@handy-os/scheduling';
import { and, eq, isNull } from 'drizzle-orm';

export interface QuoteAgentLaneDeps {
  assertCurrent?: (scope: BusinessScope) => Promise<void>;
  client: ModelClient;
  /** The routing sidecar; null estimates the drive (no `HANDY_VROOM_URL`). */
  vroom?: VroomSolver | null;
  travel?: TravelTimeProvider;
  now?: () => Date;
}

export interface QuoteAgentLaneInput {
  caseFile?: CaseFile;
  jobId: string;
  /** The handyman the draft is for. Absent: whoever holds the job, else the first the matcher would offer it to. */
  handymanPartyId?: string | null;
  /** The intake's lines, where the desk ran it: what the customer described. */
  intakeLines?: Array<NonNullable<QuoteAgentInput['intakeLines']>[number] & { reviewNote?: string | null }>;
  /** A redraft from the draft that stands and the answer kept on it: the handyman's, or the customer's to a reopened gate. */
  sourceVersionId?: string;
  /** A re-price of Handy's standing price: kept as it stands when the redraft charges the same (`draftAgentQuote`). */
  keepIfUnchanged?: boolean;
  /**
   * Asked for once the case passed the gate: a draft whose questions reopen the gate waits for the
   * customer's answers and is not offered to a handyman (the desk's turn asks them).
   */
  holdForAnswers?: boolean;
  /**
   * The case has had the quoter's reopen it gets: the draft's questions that would reopen the gate
   * again are written on its lines as assumptions instead (`assumeReopeningQuestions`).
   */
  assumeOpenQuestions?: boolean;
  briefFields?: Readonly<Record<string, { value: unknown }>>;
  /**
   * The details the quote assumes rather than asks (`assumedFieldsOf`): a question about one stays
   * with the handyman and the lines state the assumption (`settleAssumedQuestions`).
   */
  assumedFields?: Parameters<typeof settleAssumedQuestions>[1];
  /** The customer's answers to the questions a reopened gate asked, for the redraft. */
  answers?: Array<{ question: string; answer: string }>;
}

export interface QuoteAgentLaneResult {
  drafted: DraftedQuote | null;
  run: QuoteAgentRun;
  handymanPartyId: string | null;
  /** The draft waits for the customer's answers: no handyman has been offered it. */
  awaitingAnswers: boolean;
  openQuestions: NonNullable<QuoteAgentRun['draft']>['openQuestions'];
}

interface JobRead {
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

async function travelOf(
  scope: BusinessScope,
  handyman: string | null,
  property: { latitude: number | null; longitude: number | null },
): Promise<number | null> {
  if (!handyman || !isUuid(handyman) || property.latitude === null || property.longitude === null)
    return null;
  const [profile] = await scope.tx
    .select({
      latitude: schema.contractorProfiles.baseLatitude,
      longitude: schema.contractorProfiles.baseLongitude,
    })
    .from(schema.contractorProfiles)
    .where(
      and(
        eq(schema.contractorProfiles.businessId, scope.businessId),
        eq(schema.contractorProfiles.partyId, handyman),
      ),
    );
  if (profile?.latitude == null || profile.longitude == null) return null;
  return distanceMiles(
    { latitude: profile.latitude, longitude: profile.longitude },
    { latitude: property.latitude, longitude: property.longitude },
  );
}

async function readJob(
  db: Database,
  context: BusinessContext,
  input: QuoteAgentLaneInput,
  now: Date,
): Promise<JobRead> {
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
      travelDistanceMiles: await travelOf(scope, handyman, {
        latitude: job.latitude ?? null,
        longitude: job.longitude ?? null,
      }),
    };
  });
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
  deps: Pick<QuoteAgentLaneDeps, 'vroom' | 'travel'> & { now: Date; slotLimit?: number },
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
      scoped(async (scope) => {
        if (!handyman) return { tier, days: [] };
        const rules = (await loadFlexConfig(scope)).tiers;
        const rule = rules.find((r) => r.tier === tier);
        if (!rule) return { tier, days: [] };
        const reach = await suggestionReach(scope, rules, rule, handyman, deps.now);
        if (!reach) return { tier, days: [] };
        const slots = await suggestSlots(
          scope,
          {
            handymanPartyId: handyman,
            place: { postcode: job.postcode, latitude: job.latitude, longitude: job.longitude },
            tier,
            ...reach,
            jobMinutes: minutes,
            excludeJobId: job.jobId,
            // Pick a Day offers every day of its reach, each priced by its route band.
            limit: tier === 'pick_a_day' ? Number.POSITIVE_INFINITY : deps.slotLimit,
          },
          deps.now,
          { vroom: deps.vroom ?? null, ...(deps.travel ? { provider: deps.travel } : {}) },
        );
        return {
          tier,
          days: slots.days.map((d) => ({
            date: d.date,
            slot: d.slot,
            routeReason: d.routeReason,
            source: slots.source,
            addedDriveMinutes: d.addedDriveMinutes,
            jobsThatDay: d.jobsThatDay,
          })),
        };
      }),
  };
}

/** How far ahead the quote page reads his diary for its dates (`QUOTE_DATES_AHEAD`, apps/api/src/quote-page.ts). */
const QUOTE_DATES_AHEAD = 28;

/**
 * Where a tier's suggested days may fall: its reach from tomorrow, less the days the quote page keeps
 * for Priority (`priorityReachEnds`, the page's own rule), so every day stored is one the page shows.
 * Priority and Relax (`business_picks`) keep their whole reach. Null when nothing of the tier's reach
 * is left.
 */
export async function suggestionReach(
  scope: BusinessScope,
  rules: readonly FlexTierRule[],
  rule: FlexTierRule,
  handymanPartyId: string,
  now: Date,
): Promise<{ startOffsetDays: number; windowDays: number } | null> {
  const whole = { startOffsetDays: 1, windowDays: rule.horizonDays };
  if (rule.premium || rule.chooser === 'business_picks') return whole;
  const firstDay = addDays(ukDay(now), 1);
  const diary = await capacityOverDays(
    scope,
    { contractorPartyId: handymanPartyId, from: firstDay, days: QUOTE_DATES_AHEAD },
    now,
  );
  // A day with working hours, booked up or not, as the page reads it.
  const nextWorkingDay = diary.find((day) => day.window !== undefined)?.day ?? null;
  const reachEnds = priorityReachEnds(rules, firstDay, nextWorkingDay);
  if (reachEnds === null) return whole;
  let startOffsetDays = 1;
  while (addDays(firstDay, startOffsetDays - 1) <= reachEnds) startOffsetDays++;
  const windowDays = rule.horizonDays - (startOffsetDays - 1);
  return windowDays > 0 ? { startOffsetDays, windowDays } : null;
}

/** The price writer's attempt key for a job's first draft, or for the redraft from a version. */
export const agentDraftAttemptKey = (jobId: string, sourceVersionId?: string | null): string =>
  `${jobId}:${sourceVersionId ? `redraft:${sourceVersionId}` : 'first'}`;

/**
 * Draft (or redraft) the job's quote with the quote agent and store it through the price writer.
 * A failed agent run stores nothing and comes back with its error, for the caller's fallback.
 */
export async function draftWithQuoteAgent(
  db: Database,
  context: BusinessContext,
  input: QuoteAgentLaneInput,
  deps: QuoteAgentLaneDeps,
): Promise<QuoteAgentLaneResult> {
  const now = (deps.now ?? (() => new Date()))();
  const pictureSnapshot = await withBusiness(db, context, (scope) => caseFileOfJob(scope, input.jobId));
  const pictureFile = input.caseFile ?? pictureSnapshot?.file;
  if (input.caseFile && input.caseFile.id !== pictureSnapshot?.file.id)
    throw new CaseFileConflictError(input.caseFile.id);
  if (pictureFile && pictureSnapshot) restoreQuotePresentations(pictureFile, pictureSnapshot.file);
  const receiptKey = `quote:${agentDraftAttemptKey(input.jobId, input.sourceVersionId)}`;
  const presentation = pictureFile
    ? recordPresentation(
        pictureFile,
        {
          purpose: 'quote',
          sourceTurnId: pictureFile.turns.at(-1)?.id ?? null,
          key: receiptKey,
        },
        { now: () => now },
      )
    : undefined;
  const job = await readJob(db, context, input, now);
  const scopeLines = Array.isArray(job.scope.lines)
    ? (job.scope.lines as NonNullable<QuoteAgentLaneInput['intakeLines']>).filter(
        (l) => typeof l.title === 'string',
      )
    : [];
  const intakeLines = input.intakeLines ?? scopeLines;
  const run = await runQuoteAgent(
    {
      brief: {
        category: job.category,
        job: job.title,
        ...(typeof job.scope.summary === 'string' ? { summary: job.scope.summary } : {}),
        ...(input.answers?.length ? { customer_answers: input.answers } : {}),
      },
      intakeLines: intakeLines.map((line) => ({
        lineKey: line.lineKey,
        title: line.title,
        detail: line.detail,
        category: line.category,
        assumptions: line.assumptions,
        notIncluded: line.notIncluded,
        quantity: line.quantity,
      })),
      ...(job.mediaAnalysis.length ? { mediaAnalysis: job.mediaAnalysis } : {}),
      handyman: job.handyman ?? '',
      address: job.postcode,
      knowledge: await withBusiness(db, context, approvedKnowledge),
      presentation,
    },
    quoteAgentTools(
      db,
      context,
      { jobId: input.jobId, ...job, sourceVersionId: input.sourceVersionId },
      { ...deps, now },
    ),
    deps.client,
  );
  if (!run.draft)
    return { drafted: null, run, handymanPartyId: job.handyman, awaitingAnswers: false, openQuestions: [] };
  const draft = assumeReopeningQuestions(
    settleAssumedQuestions(run.draft, input.assumedFields ?? []),
    (question) =>
      !!input.assumeOpenQuestions || isOpenGateField(question.field ?? '', input.briefFields ?? {}),
  );
  const awaitingAnswers = !!input.holdForAnswers && reopensGate(draft);
  const drafted = await draftAgentQuote(
    db,
    context,
    {
      jobId: input.jobId,
      expectedScopeVersion: job.scopeVersion,
      pricedForPartyId: job.handyman,
      lines: draft.lines.map((line) => ({
        lineKey: line.lineKey,
        ...(line.insteadOf ? { insteadOf: line.insteadOf } : {}),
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
        reviewNote:
          intakeLines
            .filter((source, index) =>
              [line.lineKey, ...(line.foldedKeys ?? [])].includes(source.lineKey ?? `intake-${index + 1}`),
            )
            .map((source) => source.reviewNote)
            .filter(Boolean)
            .join('; ') || undefined,
        scopeSteps: line.scopeSteps,
      })),
      openQuestions: draft.openQuestions,
      explanation: draft.explanation,
      headline:
        draft.headline || draft.jobTopLine
          ? { contextualHeadline: draft.headline, jobTopLine: draft.jobTopLine }
          : null,
      pricingContext: { travelDistanceMiles: job.travelDistanceMiles },
      flexDays: draft.flexDates as FlexDays,
      attemptKey: agentDraftAttemptKey(input.jobId, input.sourceVersionId),
      sourceVersionId: input.sourceVersionId,
      ...(input.keepIfUnchanged ? { keepIfUnchanged: true } : {}),
      awaitingAnswers,
      scopeConfident: draft.scopeConfident,
      scopeNote: draft.scopeNote || null,
      surveyNeeded: draft.surveyNeeded,
    },
    now,
    async (scope) => {
      await deps.assertCurrent?.(scope);
      const current = await caseFileOfJob(scope, input.jobId);
      if (current?.file.id !== pictureSnapshot?.file.id || current?.revision !== pictureSnapshot?.revision)
        throw new CaseFileConflictError(pictureSnapshot?.file.id ?? input.jobId);
    },
    async (scope, draft) => {
      if (!pictureFile) return;
      if (!draft.created) {
        pictureFile.context!.presentations = pictureFile.context!.presentations!.filter(
          (r) => r.id !== `presentation:${receiptKey}`,
        );
        const current = await caseFileOfJob(scope, input.jobId);
        if (current) restoreQuotePresentations(pictureFile, current.file, draft.versionId);
        return;
      }
      const receipt = pictureFile.context!.presentations!.find((r) => r.id === `presentation:${receiptKey}`)!;
      receipt.quoteVersionId = draft.versionId;
      if (pictureSnapshot)
        await saveQuotePresentation(scope, pictureSnapshot, pictureFile, receipt, systemActor('quote-agent'));
    },
  );
  const stored = await withBusiness(db, context, (scope) => loadQuoteVersion(scope, drafted.versionId));
  if (!stored) throw new Error('the draft was not stored');
  return {
    drafted,
    run,
    handymanPartyId: job.handyman,
    ...quoteGateState(stored, !!input.holdForAnswers),
  };
}

export function quoteGateState(version: QuoteVersionView, askedUnderGate: boolean) {
  const openQuestions = version.openQuestions as NonNullable<QuoteAgentRun['draft']>['openQuestions'];
  return {
    openQuestions,
    awaitingAnswers:
      askedUnderGate &&
      version.createdBy === QUOTE_AGENT &&
      version.status === 'draft' &&
      reopensGate({ openQuestions }),
  };
}

/**
 * Suggest the version's Flex and Relax days again from its handyman's diary: `set` them when it has
 * none yet, `retain` the inherited ones the planner still verifies, or `renew` a sent quote's stale
 * ones (`quote.flex_renew`).
 */
export async function refreshQuoteFlex(
  db: Database,
  context: BusinessContext,
  versionId: string,
  deps: Pick<QuoteAgentLaneDeps, 'vroom' | 'travel'>,
  now: Date,
  mode: 'set' | 'retain' | 'renew' = 'set',
): Promise<boolean> {
  const retainInherited = mode === 'retain';
  const version = await withBusiness(db, context, (scope) => loadQuoteVersion(scope, versionId));
  if (!version?.pricedFor || !['draft', 'held', 'approved', 'offered'].includes(version.status)) return false;
  const handyman = version.pricedFor.slice(6);
  const job = await readJob(db, context, { jobId: version.jobId, handymanPartyId: handyman }, now);
  const tools = quoteAgentTools(
    db,
    context,
    { jobId: version.jobId, ...job },
    {
      ...deps,
      now,
      slotLimit: retainInherited ? Number.POSITIVE_INFINITY : undefined,
    },
  );
  const config = await withBusiness(db, context, loadFlexConfig);
  const minutes = longestPickMinutes(version.lines, version.alternatives);
  const visitMinutes = await withBusiness(db, context, (scope) =>
    diaryMinutes(scope, minutes, [...version.lines, ...version.alternatives]),
  );
  const days: FlexDays = {};
  // Priority's days are the diary's when the customer looks, not the route's.
  for (const rule of config.tiers)
    if (!rule.premium)
      days[rule.tier] = (await tools.suggest_slots(handyman, job.postcode, rule.tier, visitMinutes)).days;
  const write =
    mode === 'renew' ? renewQuoteFlexDays : retainInherited ? retainQuoteFlexDays : setQuoteFlexDays;
  return write(db, context, { versionId, pricedFor: version.pricedFor, minutes, days }, now);
}
