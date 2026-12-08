/**
 * A draft Ben asks Handy for while he makes a quote: the whole quote from what the customer sent, or
 * jobs made of words he typed. The quote agent drafts exactly as it does for Handy's own quotes, and
 * nothing is written: no version, no projection onto the job and nothing sent. What he does with the
 * jobs is priced by the writer when he previews and sends them.
 */
import { randomUUID } from 'node:crypto';
import {
  assumedFieldsOf,
  leadBriefOf,
  readIntakeLines,
  runQuoteAgent,
  type ModelClient,
  type QuoteAgentInput,
  type QuoteAgentRun,
} from '@handy-os/agents';
import { ManualQuoteWords, type ManualQuoteDraft } from '@handy-os/contracts';
import { schema, withBusiness, type BusinessContext, type Database } from '@handy-os/db';
import {
  approvedKnowledge,
  caseFileOfJob,
  namesAsbestos,
  projectedWork,
  quoterReopensSpent,
  recordPresentation,
  reopenAnswers,
  type CaseFile,
} from '@handy-os/desk';
import { assertManualDraftAllowed, findMoneyInText, manualDraftOf } from '@handy-os/quoting';
import { and, eq } from 'drizzle-orm';
import {
  agentDraftLines,
  quoteAgentInput,
  quoteAgentTools,
  readQuoteAgentJob,
  settledQuoteDraft,
  type QuoteIntakeLine,
} from './quote-agent-inputs';
import type { QuoteDayDeps } from './quote-visit';

export interface DeskQuoteDraftDeps extends QuoteDayDeps {
  client: ModelClient;
  now?: () => Date;
}

/** Why Ben got no draft, in words for his card. */
export class DeskQuoteDraftError extends Error {
  override name = 'DeskQuoteDraftError';
}

const NO_ANSWER = 'Handy could not answer. Try again.';
const NOTHING_TO_QUOTE = 'Handy found no work to quote in the messages.';

/** The latest turn the customer's side sent, which the intake reads the conversation up to. */
export function latestFromCustomer(file: CaseFile) {
  for (const turn of file.turns.toReversed()) {
    if (turn.direction !== 'inbound') continue;
    const party = file.parties.find((p) => p.personId === turn.partyId);
    if (party && !['internal', 'contractor', 'supplier'].includes(party.role)) return { turn, party };
  }
  return null;
}

/** Whether there is a message or call of the customer's side for Handy to draft from. */
export const customerHasBeenInTouch = (file: CaseFile): boolean => latestFromCustomer(file) !== null;

const scopeLinesOf = (scope: unknown): QuoteIntakeLine[] => {
  const lines = (scope as { lines?: unknown } | null)?.lines;
  return Array.isArray(lines)
    ? (lines as Array<QuoteIntakeLine & { lineId?: string }>)
        .filter((line) => typeof line.title === 'string')
        .map((line) => ({ ...line, lineKey: line.lineKey ?? line.lineId }))
    : [];
};

type RunDraft = NonNullable<QuoteAgentRun['draft']>;

/** What the draft leaves for Ben to look at before he sends it. */
function notesOf(draft: RunDraft, lines: ReturnType<typeof agentDraftLines>): ManualQuoteDraft['notes'] {
  return [
    ...lines.flatMap((line) =>
      [
        line.unresolved ? `${line.unresolved}. Add it as a part if it is needed.` : null,
        line.confidence < 0.5 ? 'Handy is not sure of the time or parts here.' : null,
        line.reviewNote ?? null,
      ].flatMap((text) => (text ? [{ lineKey: line.lineKey, text }] : [])),
    ),
    ...(draft.surveyNeeded ? [{ lineKey: null, text: 'Handy thinks this needs a visit first.' }] : []),
    ...draft.openQuestions.map((q) => ({ lineKey: null, text: `Not known yet: ${q.question}` })),
  ];
}

function wordsOf(draft: RunDraft): ManualQuoteDraft['words'] {
  const words = ManualQuoteWords.safeParse({
    headline: draft.headline.trim().slice(0, 120),
    jobTopLine: draft.jobTopLine.trim().slice(0, 200),
    summary: draft.explanation.trim().slice(0, 1500),
  });
  return words.success && !findMoneyInText(words.data).length ? words.data : null;
}

/** The whole quote drafted from the customer's messages, photos and calls. One paid model request, or two, and up to two price searches. */
export async function draftQuoteForOperator(
  db: Database,
  context: BusinessContext,
  input: { jobId: string; byPartyId: string },
  deps: DeskQuoteDraftDeps,
): Promise<ManualQuoteDraft> {
  const now = (deps.now ?? (() => new Date()))();
  const read = await withBusiness(db, context, async (scope) => {
    await assertManualDraftAllowed(scope, { ...input, whole: true });
    const [job] = await scope.tx
      .select({ scope: schema.jobs.scope })
      .from(schema.jobs)
      .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, input.jobId)));
    return { scope: job!.scope, file: (await caseFileOfJob(scope, input.jobId))?.file ?? null };
  });
  // A copy of the conversation: what reading it records is never saved.
  const file = read.file ? structuredClone(read.file) : null;
  let intakeLines = scopeLinesOf(read.scope);
  let unscoped: ReturnType<typeof projectedWork> | null = null;
  if (!intakeLines.length) {
    const latest = file && latestFromCustomer(file);
    if (!latest) throw new DeskQuoteDraftError(NOTHING_TO_QUOTE);
    const intake = await readIntakeLines(file, latest.turn, latest.party, deps.client);
    if ('error' in intake) throw new DeskQuoteDraftError(NO_ANSWER);
    if (!intake.lines.length) throw new DeskQuoteDraftError(NOTHING_TO_QUOTE);
    unscoped = projectedWork(intake.lines);
    intakeLines = intake.lines.map((line) => ({ ...line, lineKey: line.lineId }));
  }
  const presentation = file
    ? recordPresentation(
        file,
        { purpose: 'quote', sourceTurnId: file.turns.at(-1)?.id ?? null, key: `quote:desk:${randomUUID()}` },
        { now: () => now },
      )
    : undefined;
  const stored = await readQuoteAgentJob(db, context, { jobId: input.jobId, intakeLines }, now);
  // A job the desk has not scoped is described as projecting this reading would have written it.
  const job = unscoped
    ? { ...stored, title: unscoped.title, scope: { ...stored.scope, summary: unscoped.summary } }
    : stored;
  const run = await runDraft(
    db,
    context,
    input.jobId,
    job,
    quoteAgentInput(job, {
      intakeLines,
      knowledge: await withBusiness(db, context, approvedKnowledge),
      presentation,
      answers: file ? reopenAnswers(file) : [],
    }),
    deps,
    now,
  );
  const draft = settledQuoteDraft(run, {
    assumedFields: file ? assumedFieldsOf(file) : [],
    briefFields: file ? leadBriefOf(file, new Map()).fields : {},
    assumeOpenQuestions: !!file && quoterReopensSpent(file),
  });
  const lines = agentDraftLines(draft.lines, intakeLines);
  const written = await withBusiness(db, context, (scope) => manualDraftOf(scope, lines));
  return { ...written, words: wordsOf(draft), notes: notesOf(draft, lines) };
}

/** Jobs made of words Ben typed or pasted, one for each piece of work. One paid model request. */
export async function fillQuoteJobsForOperator(
  db: Database,
  context: BusinessContext,
  input: {
    jobId: string;
    byPartyId: string;
    words: string;
    listed: ReadonlyArray<{ title: string; minutes: number }>;
  },
  deps: DeskQuoteDraftDeps,
): Promise<ManualQuoteDraft> {
  const now = (deps.now ?? (() => new Date()))();
  await withBusiness(db, context, (scope) => assertManualDraftAllowed(scope, { ...input, whole: false }));
  const job = await readQuoteAgentJob(db, context, { jobId: input.jobId }, now);
  const draft = await runDraft(
    db,
    context,
    input.jobId,
    job,
    {
      brief: { category: 'other', job: input.words },
      foundWork: {
        typed: true,
        description: input.words,
        agreed: input.listed.map((line, index) => ({
          lineKey: `listed_${index + 1}`,
          description: line.title,
          minutes: line.minutes,
        })),
      },
      ...(job.mediaAnalysis.length ? { mediaAnalysis: job.mediaAnalysis } : {}),
      handyman: job.handyman ?? '',
      address: job.postcode,
      knowledge: await withBusiness(db, context, approvedKnowledge),
    },
    deps,
    now,
  );
  const notes: ManualQuoteDraft['notes'] = [];
  if (draft.asbestos || namesAsbestos(input.words))
    return {
      jobs: [],
      partNames: {},
      words: null,
      notes: [{ lineKey: null, text: 'This names asbestos, which Handy does not quote.' }],
    };
  if (draft.gasWork) notes.push({ lineKey: null, text: 'Handy does not price gas work. Check these jobs.' });
  // The card's keys are its own: the agent's names would collide with the jobs already listed.
  const keys = new Map(draft.lines.map((line) => [line.lineKey, randomUUID()]));
  const lines = agentDraftLines(draft.lines, []).map(({ insteadOf, ...line }) => ({
    ...line,
    lineKey: keys.get(line.lineKey)!,
    ...(insteadOf && keys.has(insteadOf) ? { insteadOf: keys.get(insteadOf)! } : {}),
  }));
  const written = await withBusiness(db, context, (scope) => manualDraftOf(scope, lines));
  // Words about work that made no job would stand in for the words of jobs already drafted.
  return {
    ...written,
    words: lines.length ? wordsOf(draft) : null,
    notes: [...notes, ...notesOf(draft, lines)],
  };
}

/** The quote agent's draft for Ben. No days are asked for: the writer reads the visit when he previews. */
async function runDraft(
  db: Database,
  context: BusinessContext,
  jobId: string,
  job: Awaited<ReturnType<typeof readQuoteAgentJob>>,
  input: QuoteAgentInput,
  deps: DeskQuoteDraftDeps,
  now: Date,
): Promise<RunDraft> {
  const run = await runQuoteAgent(
    { ...input, tiers: [] },
    quoteAgentTools(db, context, { jobId, ...job }, { ...deps, now }),
    deps.client,
  );
  if (!run.draft) throw new DeskQuoteDraftError(NO_ANSWER);
  return run.draft;
}
