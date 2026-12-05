/**
 * The worker's quoting lane: the job a conversation was opened for, and a draft of its quote.
 *
 * The draft is the quote agent's (WP5), priced at Handy's price card with no model in the price,
 * unless the business's `quoting.drafter` setting says `engine` or the worker has no quote agent;
 * then, and when a quote agent run fails, it is `draftQuoteFromIntake`, the engine's draft. The
 * quote agent is the default (call C4a, 22 Oct 2026). A draft the desk asks for once its case passed the gate is asked for in the gate's
 * terms: a quote agent draft whose questions reopen the gate waits for the customer's answers, and
 * the draft after them redrafts it (WP4). The price is written only by the quoting package's price
 * writer. This file never writes a price of its own. The model is the desk's client, through the
 * adapters in @handy-os/agents, or a fake a test hands in.
 */
import { and, eq } from 'drizzle-orm';
import {
  projectEnquiry,
  fullPostcodeIn,
  recordJobCustomerTimeframe,
  type EnquiryLocation,
  type CaseFile,
  restoreQuotePresentations,
  CaseFileConflictError,
  caseFileOfJob,
  type Fact,
} from '@handy-os/desk';
import { handRepairToLandlord } from '@handy-os/identity';
import { systemActor } from '@handy-os/contracts';
import { schema, withBusiness, type BusinessContext, type BusinessScope, type Database } from '@handy-os/db';
import { configuredVroom } from '@handy-os/orchestration';
import {
  draftQuoteFromIntake,
  loadQuoteDrafter,
  loadQuoteVersion,
  storedAgentDraft,
  type DraftFromIntakeDeps,
  type IntakeLine,
} from '@handy-os/quoting';
import {
  asEstimatorRunner,
  leadBriefOf,
  assumedFieldsOf,
  asQuotingModel,
  type DraftedLines,
  type DraftInput,
  type ModelClient as DeskModel,
  type QuotingLane,
} from '@handy-os/agents';

import {
  agentDraftAttemptKey,
  draftWithQuoteAgent,
  quoteGateState,
  type QuoteAgentLaneDeps,
} from './quote-agent-lane';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The job this conversation was opened for, or null when it has none or the id is not a job row. */
export async function jobIdOf(
  db: Database,
  context: BusinessContext,
  caseFileId: string,
): Promise<string | null> {
  if (!UUID.test(caseFileId)) return null;
  return withBusiness(db, context, async (scope) => {
    const [row] = await scope.tx
      .select({ jobId: schema.caseFiles.jobId })
      .from(schema.caseFiles)
      .where(and(eq(schema.caseFiles.businessId, scope.businessId), eq(schema.caseFiles.id, caseFileId)));
    return row?.jobId ?? null;
  });
}

/** Estimate and price the intake, and read the draft back. Throws when the version was not stored. */
export async function draftScopedQuote(
  db: Database,
  context: BusinessContext,
  input: {
    jobId: string;
    lines: IntakeLine[];
    customerTimeframeFact?: Fact;
    caseFile?: CaseFile;
    location?: EnquiryLocation | null;
    gate?: DraftInput['gate'];
    reprice?: DraftInput['reprice'];
  },
  deps: DraftFromIntakeDeps & { quoteAgent?: QuoteAgentLaneDeps },
): Promise<DraftedLines> {
  // A re-price is the quote agent's or nobody's: the engine's draft cannot redraft a standing price.
  if (input.reprice && !deps.quoteAgent) throw new Error('a re-price needs the quote agent');
  if (input.caseFile)
    await withBusiness(db, context, async (scope) => {
      await deps.assertCurrent?.(scope);
      await projectEnquiry(scope, {
        jobId: input.jobId,
        file: input.caseFile!,
        lines: input.lines,
        location: input.location,
        by: systemActor('desk-intake'),
        ...(input.reprice ? { amend: true } : {}),
      });
    });
  // Before anything is priced, so the price, its factors and its link are the landlord's.
  await withBusiness(db, context, async (scope) => {
    await deps.assertCurrent?.(scope);
    await handRepairToLandlord(scope, { jobId: input.jobId, by: systemActor('desk-intake') });
  });
  const customerTimeframeFact = input.customerTimeframeFact;
  if (customerTimeframeFact)
    await withBusiness(db, context, async (scope) => {
      await deps.assertCurrent?.(scope);
      return recordJobCustomerTimeframe(scope, {
        jobId: input.jobId,
        fact: customerTimeframeFact,
        by: systemActor('desk-intake'),
      });
    });
  const drafter = input.reprice
    ? 'quote_agent'
    : deps.quoteAgent
      ? await withBusiness(db, context, (scope) => loadQuoteDrafter(scope))
      : 'engine';
  const agent =
    drafter === 'quote_agent' && deps.quoteAgent
      ? await draftWithQuoteAgent(
          db,
          context,
          {
            jobId: input.jobId,
            caseFile: input.caseFile,
            briefFields: input.caseFile ? leadBriefOf(input.caseFile, new Map()).fields : {},
            assumedFields: input.caseFile ? assumedFieldsOf(input.caseFile) : [],
            intakeLines: input.lines.map((l) => ({ ...l, lineKey: l.lineId })),
            // A re-price redrafts Handy's standing price, keeps it when the charge is the same, and
            // waits for no answer: its questions are assumptions on its lines.
            ...(input.reprice
              ? {
                  sourceVersionId: input.reprice.sourceVersionId,
                  withdrawn: input.reprice.withdrawn,
                  keepIfUnchanged: true,
                  assumeOpenQuestions: true,
                }
              : {}),
            ...(input.gate
              ? {
                  holdForAnswers: !input.gate.reopenSpent,
                  ...(input.gate.reopenSpent ? { assumeOpenQuestions: true } : {}),
                  answers: input.gate.answers,
                  ...(input.gate.redraftOf ? { sourceVersionId: input.gate.redraftOf } : {}),
                }
              : {}),
          },
          { ...deps.quoteAgent, assertCurrent: deps.assertCurrent },
        )
      : null;
  if (input.gate?.redraftOf && (!agent?.drafted || agent.drafted.versionId === input.gate.redraftOf))
    throw new Error('the quote agent did not produce a replacement draft');
  if (input.reprice && !agent?.drafted)
    throw new Error(`the quote agent did not re-price the job (${agent?.run.error ?? 'no draft'})`);
  const drafted = agent?.drafted
    ? { ...agent.drafted, estimatorFailed: null }
    : await draftQuoteFromIntake(db, context, { jobId: input.jobId, intakeLines: input.lines }, deps);
  const read = await readDraft(db, context, drafted, !!input.gate);
  return agent?.drafted?.unchanged ? { ...read, unchanged: true } : read;
}

/** A stored draft as the desk reads it. Throws when the version was not stored. */
async function readDraft(
  db: Database,
  context: BusinessContext,
  drafted: { quoteId: string; versionId: string; created: boolean; estimatorFailed: string | null },
  askedUnderGate: boolean,
): Promise<DraftedLines> {
  const view = await withBusiness(db, context, (scope) => loadQuoteVersion(scope, drafted.versionId));
  if (!view) throw new Error('the draft was not stored');
  return {
    quoteId: drafted.quoteId,
    versionId: drafted.versionId,
    created: drafted.created,
    estimatorFailed: drafted.estimatorFailed,
    lines: view.lines.map((line) => ({
      lineKey: line.lineKey,
      description: line.description,
      aiMinutes: line.aiMinutes,
      minutes: line.minutes,
      timeSource: line.timeSource,
    })),
    ...quoteGateState(view, askedUnderGate),
  };
}

/**
 * The quote agent's draft an earlier attempt of the desk's turn stored for this job (the same first
 * draft, or the same redraft), read back with no model called. Null when there is none.
 */
export async function storedScopedQuote(
  db: Database,
  context: BusinessContext,
  input: { jobId: string; gate?: DraftInput['gate']; reprice?: DraftInput['reprice']; caseFile?: CaseFile },
): Promise<DraftedLines | null> {
  const stored = await withBusiness(db, context, (scope) =>
    storedAgentDraft(scope, {
      jobId: input.jobId,
      attemptKey: agentDraftAttemptKey(input.jobId, input.reprice?.sourceVersionId ?? input.gate?.redraftOf),
    }),
  );
  if (stored && input.caseFile) {
    const held = await withBusiness(db, context, (scope) => caseFileOfJob(scope, input.jobId));
    if (held && held.file.id !== input.caseFile.id) throw new CaseFileConflictError(input.caseFile.id);
    if (held) restoreQuotePresentations(input.caseFile, held.file, stored.versionId);
  }
  return stored ? readDraft(db, context, { ...stored, estimatorFailed: null }, !!input.gate) : null;
}

/** The lane the worker's desk runs: look the job up, then draft through the one price writer. */
export function quotingLane(
  db: Database,
  context: BusinessContext,
  client: DeskModel,
  locatePostcode: (postcode: string) => EnquiryLocation | null = () => null,
  assertCurrent?: (scope: BusinessScope) => Promise<void>,
  now?: () => Date,
): QuotingLane {
  return {
    jobIdOf: (file: CaseFile) => jobIdOf(db, context, file.id),
    draft: {
      stored: (input) => storedScopedQuote(db, context, input),
      draft: (input) =>
        draftScopedQuote(
          db,
          context,
          {
            jobId: input.jobId,
            lines: input.lines,
            caseFile: input.caseFile,
            location: input.caseFile
              ? locatePostcode(fullPostcodeIn(input.caseFile.job.location) ?? '')
              : null,
            ...(input.customerTimeframeFact ? { customerTimeframeFact: input.customerTimeframeFact } : {}),
            ...(input.gate ? { gate: input.gate } : {}),
            ...(input.reprice ? { reprice: input.reprice } : {}),
          },
          {
            llm: asQuotingModel(client),
            runner: asEstimatorRunner(client),
            assertCurrent,
            quoteAgent: { client, vroom: configuredVroom(), now },
          },
        ),
    },
  };
}
