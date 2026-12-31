/**
 * The worker's quote agent lane (WP5): a scoped job's draft by the quote agent, and its redraft
 * after the handyman's answer. What the agent is given is gathered by @handy-os/orchestration
 * (`quote-agent-inputs.ts`), shared with the draft Ben asks the desk for. The agent's tools are answered from the services, each in its own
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
  reopensGate,
  runQuoteAgent,
  type ModelClient,
  type QuoteAgentRun,
  type settleAssumedQuestions,
} from '@handy-os/agents';
import { GATE_TAXONOMY, systemActor } from '@handy-os/contracts';
import { note } from '@handy-os/telemetry';
import { withBusiness, type BusinessContext, type BusinessScope, type Database } from '@handy-os/db';
import {
  approvedKnowledge,
  caseFileOfJob,
  recordPresentation,
  saveQuotePresentation,
  restoreQuotePresentations,
  CaseFileConflictError,
  type CaseFile,
} from '@handy-os/desk';
import {
  agentDraftLines,
  dateFullness,
  quoteAgentInput,
  quoteAgentTools,
  readQuoteAgentJob,
  settledQuoteDraft,
  type PriorLines,
  type QuoteIntakeLine,
  type TravelTimeProvider,
  type VroomSolver,
} from '@handy-os/orchestration';
import {
  draftAgentQuote,
  QUOTE_AGENT,
  type QuoteVersionView,
  setQuoteFlexDays,
  renewQuoteFlexDays,
  retainQuoteFlexDays,
  loadDatePricesConfig,
  loadFlexConfig,
  loadQuoteVersion,
  longestPickMinutes,
  recordPriceFirst,
  type DraftedQuote,
  type FlexDays,
} from '@handy-os/quoting';
import { diaryMinutes } from '@handy-os/scheduling';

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
  intakeLines?: QuoteIntakeLine[];
  /** A name for this draft's attempt where it is not the job's first or a redraft of one version (`night-rest:<visit>`): the price writer keeps one draft per attempt key. */
  attemptKey?: string;
  /** A redraft from the draft that stands and the answer kept on it: the handyman's, or the customer's to a reopened gate. */
  sourceVersionId?: string;
  /** A re-price of Handy's standing price: kept as it stands when the redraft charges the same (`draftAgentQuote`). */
  keepIfUnchanged?: boolean;
  /** On a re-price: the titles of the standing quote's jobs the customer withdrew. */
  withdrawn?: readonly string[];
  /**
   * Asked for once the case passed the gate: a draft whose questions reopen the gate waits for the
   * customer's answers and is not offered to a handyman (the desk's turn asks them).
   */
  holdForAnswers?: boolean;
  /** The restart of a stalled customer's draft: held for a person's check, never sent by itself. */
  holdForRestart?: boolean;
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

const jobName = (title: string) => title.trim().replace(/\s+/g, ' ').replace(/\.$/, '').toLowerCase();

/**
 * The standing quote's lines for the jobs the customer withdrew, an either-or option going with its
 * job. A title the reading still lists as well is left alone: which of the two went is not known.
 */
function withdrawnKeys(
  intake: ReadonlyArray<{ title: string }>,
  prior: PriorLines,
  withdrawn: readonly string[],
): string[] {
  const listed = new Set(intake.map((line) => jobName(line.title)));
  const gone = new Set(withdrawn.map(jobName).filter((title) => !listed.has(title)));
  const keys = new Set(
    prior
      .filter((line) => !line.insteadOf && gone.has(jobName(line.description)))
      .map((line) => line.lineKey),
  );
  return prior
    .filter((line) => keys.has(line.lineKey) || (line.insteadOf && keys.has(line.insteadOf)))
    .map((line) => line.lineKey);
}

/**
 * A re-price's reading names the jobs afresh (line_1, line_2), and a drafter answers under those
 * names. The reading copies a job's title where the customer left it alone, so such a job goes to the
 * drafter under its key on the standing quote: what is kept for it, Ben's price first, is found by
 * that key. Jobs sharing a title pair in order, and only where both sides hold as many.
 */
function underStandingKeys<T extends { lineKey?: string; title: string }>(
  intake: readonly T[],
  prior: PriorLines,
  withdrawn: readonly string[],
): T[] {
  const standing = prior.filter((line) => !line.insteadOf && !withdrawn.includes(line.lineKey));
  const keys = intake.map((line, index) => {
    const title = jobName(line.title);
    const read = intake.filter((other) => jobName(other.title) === title);
    const held = standing.filter((other) => jobName(other.description) === title);
    return read.length === held.length
      ? held[intake.slice(0, index).filter((other) => jobName(other.title) === title).length]?.lineKey
      : undefined;
  });
  const claimed = new Set([...keys.filter((key) => key !== undefined), ...withdrawn]);
  const taken = new Set([...intake, ...prior].map((line) => line.lineKey));
  let next = 1;
  return intake.map((line, index) => {
    if (keys[index]) return { ...line, lineKey: keys[index] };
    if (!line.lineKey || !claimed.has(line.lineKey)) return line;
    while (taken.has(`new-${next}`)) next++;
    return { ...line, lineKey: `new-${next++}` };
  });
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
  const attemptKey = input.attemptKey ?? agentDraftAttemptKey(input.jobId, input.sourceVersionId);
  const receiptKey = `quote:${attemptKey}`;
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
  const job = await readQuoteAgentJob(db, context, input, now);
  const scopeLines = Array.isArray(job.scope.lines)
    ? (job.scope.lines as NonNullable<QuoteAgentLaneInput['intakeLines']>).filter(
        (l) => typeof l.title === 'string',
      )
    : [];
  const read = input.intakeLines ?? scopeLines;
  const withdrawn = withdrawnKeys(read, job.sourceLines, input.withdrawn ?? []);
  const intakeLines = input.keepIfUnchanged ? underStandingKeys(read, job.sourceLines, withdrawn) : read;
  const standingKeys = input.keepIfUnchanged
    ? intakeLines
        .filter((line) =>
          job.sourceLines.some(
            (held) =>
              !held.insteadOf &&
              held.lineKey === line.lineKey &&
              jobName(held.description) === jobName(line.title),
          ),
        )
        .map((line) => line.lineKey!)
    : [];
  const run = await runQuoteAgent(
    quoteAgentInput(job, {
      intakeLines,
      knowledge: await withBusiness(db, context, approvedKnowledge),
      presentation,
      answers: input.answers,
      withdrawnKeys: withdrawn,
      standingKeys,
    }),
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
  const draft = settledQuoteDraft(run.draft, input);
  const awaitingAnswers = !!input.holdForAnswers && reopensGate(draft);
  const drafted = await draftAgentQuote(
    db,
    context,
    {
      jobId: input.jobId,
      expectedScopeVersion: job.scopeVersion,
      pricedForPartyId: job.handyman,
      lines: agentDraftLines(draft.lines, intakeLines),
      openQuestions: draft.openQuestions,
      explanation: draft.explanation,
      headline:
        draft.headline || draft.jobTopLine
          ? { contextualHeadline: draft.headline, jobTopLine: draft.jobTopLine }
          : null,
      pricingContext: { travelDistanceMiles: job.travelDistanceMiles },
      flexDays: draft.flexDates as FlexDays,
      attemptKey,
      sourceVersionId: input.sourceVersionId,
      ...(input.keepIfUnchanged ? { keepIfUnchanged: true } : {}),
      awaitingAnswers,
      ...(input.holdForRestart ? { holdForRestart: true } : {}),
      scopeConfident: draft.scopeConfident,
      scopeNote: draft.scopeNote || null,
      surveyNeeded: draft.surveyNeeded,
      testAlternatives: agentDraftLines(
        (run.draft.priceFirst ?? []).flatMap((q) => (q.other ? [q.other] : [])),
        intakeLines,
      ),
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
  // The price-first test records only: a failure to record it is noted on the trace and must never cost the customer a quote.
  if (drafted.created && run.draft.priceFirst?.length)
    await withBusiness(db, context, (scope) =>
      recordPriceFirst(scope, {
        quoteId: drafted.quoteId,
        versionId: drafted.versionId,
        jobId: input.jobId,
        questions: run.draft!.priceFirst!.map((q) => {
          // The total with the other answer in its line's place, as an either-or option is priced; the
          // swing is its distance from the quote's own total, as a percent of it.
          const priced = q.other && drafted.priceFirst?.find((p) => p.lineKey === q.other!.lineKey);
          return {
            impact: q.impact,
            twoAnswers: q.twoAnswers,
            // 0 where the model said no answer could change the price; null only where nothing could be measured.
            swingPct: priced
              ? (Math.abs(priced.otherTotalPence - priced.quoteTotalPence) / priced.quoteTotalPence) * 100
              : q.unchanging
                ? 0
                : null,
            // The count-based desk asks only on a draft held for the customer's answers.
            asked:
              awaitingAnswers &&
              draft.openQuestions.some(
                (o) => o.question === q.question && GATE_TAXONOMY.reopenImpacts.includes(o.impact),
              ),
          };
        }),
        by: systemActor('price-first-test'),
        now,
      }),
    ).catch((error: unknown) =>
      note('step', 'price-first test not recorded', {
        metadata: { jobId: input.jobId, versionId: drafted.versionId, error: String(error) },
      }),
    );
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
  const job = await readQuoteAgentJob(db, context, { jobId: version.jobId, handymanPartyId: handyman }, now);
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
  // Under busy_quiet, the engine reports how full each Pick a Day date is; the price writer prices it.
  const datePrices = await withBusiness(db, context, loadDatePricesConfig);
  if (datePrices.mode === 'busy_quiet' && !datePrices.killed && days.pick_a_day?.length) {
    const fullness = await withBusiness(db, context, (scope) =>
      dateFullness(
        scope,
        version.jobId,
        days.pick_a_day!.map((day) => day.date),
        now,
      ),
    );
    days.pick_a_day = days.pick_a_day.map((day) => {
      const bps = fullness.get(day.date)?.fullnessBps;
      return bps == null ? day : { ...day, fullnessBps: bps };
    });
  }
  const write =
    mode === 'renew' ? renewQuoteFlexDays : retainInherited ? retainQuoteFlexDays : setQuoteFlexDays;
  return write(db, context, { versionId, pricedFor: version.pricedFor, minutes, days }, now);
}
