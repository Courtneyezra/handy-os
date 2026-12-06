/**
 * THE RESTART: a customer an earlier fault left without a quote (a draft that broke and was never
 * retried, a promised call that never came) gets their quote draft started again, and nothing
 * reaches them until a person has read it and pressed Send.
 *
 * Either the draft is ready, and it is held for Ben's check (`quote_review`, reason `restarted`, so
 * the card shows its lines and price and its Send is the only way it goes), or it is not: Handy
 * cannot yet price the work, or the work was never described. Then Ben's card holds one fixed
 * message (`missed_enquiry_revival`: sorry, still need it doing?, reply STOP to opt out), and
 * approving the card is what sends it, through the one gate (`sendProposedReply`, @handy-os/comms).
 * No model writes a word a customer reads; the model only reads the conversation and drafts the
 * price.
 *
 * Restarting twice does not do twice: a job with a quote, an ended job, a customer who asked us to
 * stop, a job with a restart card already open, and one nobody has written to us about are skipped.
 * The model is called outside every transaction.
 */
import { randomUUID } from 'node:crypto';
import { readIntakeLines } from '@handy-os/agents';
import { ENDED_JOB_STAGES } from '@handy-os/comms';
import { APPROVED_TEMPLATES, greetingFirstName, systemActor } from '@handy-os/contracts';
import { schema, withBusiness, type BusinessContext, type Database } from '@handy-os/db';
import {
  approverFor,
  caseFileOfJob,
  holdItem,
  missingFor,
  optOutItem,
  projectEnquiry,
  saveCaseFile,
} from '@handy-os/desk';
import { optOutBarring } from '@handy-os/identity';
import { latestFromCustomer } from '@handy-os/orchestration';
import { and, eq, notInArray } from 'drizzle-orm';
import { draftWithQuoteAgent, type QuoteAgentLaneDeps } from './quote-agent-lane';

const RESTART = systemActor('quote-restart');

/** The fixed message that goes to a customer who was left waiting, when no quote can be sent yet. */
export const RESTART_TEMPLATE = 'missed_enquiry_revival';

/** Opens the reason of the held message, and is how a restart that already stands is found. */
export const RESTART_REPLY_HOLD = 'send_proposed: restart of a customer left without a quote';

export type RestartSkip =
  'no_conversation' | 'no_customer_message' | 'job_ended' | 'has_quote' | 'opted_out' | 'already_restarted';

export type RestartOutcome =
  | { outcome: 'quote_held'; versionId: string }
  | { outcome: 'reply_proposed'; itemId: string; why: 'questions' | 'no_draft' | 'no_work' }
  | { outcome: 'skipped'; reason: RestartSkip };

const skipped = (reason: RestartSkip): RestartOutcome => ({ outcome: 'skipped', reason });

/** The words Ben sees, and the customer gets, when the restart has no quote to send. */
export function restartReplyWords(name: string | null | undefined): string {
  const variables: Record<string, string> = { '1': greetingFirstName(name) ?? 'there' };
  return APPROVED_TEMPLATES[RESTART_TEMPLATE]!.body.replace(
    /\{\{(\d+)\}\}/g,
    (_m, n: string) => variables[n] ?? '',
  );
}

export async function restartQuoteDraft(
  db: Database,
  context: BusinessContext,
  input: { jobId: string },
  deps: QuoteAgentLaneDeps,
): Promise<RestartOutcome> {
  const now = (deps.now ?? (() => new Date()))();
  const read = await withBusiness(db, context, async (scope) => {
    const [job] = await scope.tx
      .select({ stage: schema.jobs.stage, scope: schema.jobs.scope })
      .from(schema.jobs)
      .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, input.jobId)));
    const stored = await caseFileOfJob(scope, input.jobId);
    const standing = await scope.tx
      .select({ id: schema.quoteVersions.id })
      .from(schema.quoteVersions)
      .innerJoin(
        schema.quotes,
        and(
          eq(schema.quotes.businessId, schema.quoteVersions.businessId),
          eq(schema.quotes.id, schema.quoteVersions.quoteId),
        ),
      )
      .where(
        and(
          eq(schema.quoteVersions.businessId, scope.businessId),
          eq(schema.quotes.jobId, input.jobId),
          notInArray(schema.quoteVersions.status, ['declined', 'superseded']),
        ),
      );
    return { job, file: stored?.file ?? null, hasQuote: standing.length > 0 };
  });
  if (!read.job || !read.file) return skipped('no_conversation');
  if ((ENDED_JOB_STAGES as readonly string[]).includes(read.job.stage)) return skipped('job_ended');
  if (read.hasQuote) return skipped('has_quote');
  if (optOutItem(read.file)) return skipped('opted_out');
  if (read.file.held.some((item) => item.reason.startsWith(RESTART_REPLY_HOLD)))
    return skipped('already_restarted');
  const latest = latestFromCustomer(read.file);
  if (!latest) return skipped('no_customer_message');

  // A copy of the conversation: reading it records nothing on the real one.
  const file = structuredClone(read.file);
  const asked = (read.job.scope as { lines?: unknown } | null)?.lines;
  const hasWork = Array.isArray(asked) && asked.some((l: { title?: unknown }) => typeof l.title === 'string');
  if (!hasWork) {
    const intake = await readIntakeLines(file, latest.turn, latest.party, deps.client);
    if ('error' in intake) return proposeReply(db, context, input.jobId, latest.party.name, 'no_draft', now);
    if (!intake.lines.length)
      return proposeReply(db, context, input.jobId, latest.party.name, 'no_work', now);
    await withBusiness(db, context, async (scope) => {
      await deps.assertCurrent?.(scope);
      await projectEnquiry(scope, {
        jobId: input.jobId,
        file: read.file!,
        lines: intake.lines,
        location: null,
        by: RESTART,
      });
    });
  }

  const drafted = await draftWithQuoteAgent(
    db,
    context,
    { jobId: input.jobId, holdForAnswers: true, holdForRestart: true },
    { ...deps, now: () => now },
  );
  if (!drafted.drafted) return proposeReply(db, context, input.jobId, latest.party.name, 'no_draft', now);
  if (drafted.awaitingAnswers)
    return proposeReply(db, context, input.jobId, latest.party.name, 'questions', now);
  return { outcome: 'quote_held', versionId: drafted.drafted.versionId };
}

/** Put the fixed message on Ben's card; it goes only when a person approves that card. */
async function proposeReply(
  db: Database,
  context: BusinessContext,
  jobId: string,
  name: string | null | undefined,
  why: 'questions' | 'no_draft' | 'no_work',
  now: Date,
): Promise<RestartOutcome> {
  return withBusiness(db, context, async (scope) => {
    const stored = await caseFileOfJob(scope, jobId);
    if (!stored) return skipped('no_conversation');
    const file = stored.file;
    if (file.held.some((item) => item.reason.startsWith(RESTART_REPLY_HOLD)))
      return skipped('already_restarted');
    // The message is marketing copy to the gate, which would refuse it: Ben is not asked to approve words that cannot go.
    if (await optOutBarring(scope, stored.partyId, 'marketing')) return skipped('opted_out');
    const latest = latestFromCustomer(file);
    const asked = latest?.turn.body.trim().slice(0, 200) || 'the customer was left without a quote';
    const key = `restart:${jobId}:${randomUUID()}`;
    const held = holdItem(
      file,
      {
        approver: approverFor(file, null),
        asked,
        reason: `${RESTART_REPLY_HOLD} (${why}; ${key})`,
        missing: missingFor('send_proposed'),
        turnId: latest?.turn.id ?? null,
        proposal: {
          channel: 'whatsapp',
          body: restartReplyWords(name),
          template: { id: RESTART_TEMPLATE, variables: { '1': greetingFirstName(name) ?? 'there' } },
          runId: randomUUID(),
          key,
          answers: true,
        },
      },
      { now: () => now },
    );
    if (!held.ok) throw new Error(held.reason);
    await saveCaseFile(scope, stored, { by: RESTART, now });
    return { outcome: 'reply_proposed', itemId: held.value.id, why } as const;
  });
}
