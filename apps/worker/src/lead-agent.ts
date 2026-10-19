/**
 * The lead agent as the worker runs it (docs/handover/WORK-PACKAGES.md WP3): its state config read
 * from the `state_config` table, synced once per business from the repository's file; its tools'
 * reads wired to the real services (the facts file, the case's quote, the diary through the one
 * availability resolver, the gate); and its decisions written to the decision log.
 */
import {
  approvedFacts,
  loadBusinessFacts,
  loadStateConfigFile,
  oneLine,
  seamGate,
  type LeadDeskDeps,
  type LeadPorts,
  type QuoteSummary,
} from '@handy-os/agents';
import { systemActor, type LeadState } from '@handy-os/contracts';
import { schema, withBusiness, type BusinessContext, type Database } from '@handy-os/db';
import {
  loadCaseFile,
  recordAgentDecision,
  saveCaseFile,
  stateConfigFor,
  syncStateConfig,
  type CaseFile,
} from '@handy-os/desk';
import { loadQuoteForJob, quoteLinkWasSent } from '@handy-os/quoting';
import { capacityOverDays, ukDay } from '@handy-os/scheduling';
import { and, eq, gt, isNull } from 'drizzle-orm';
import type { LeadNudgeDue, LeadNudges } from './dbos/lead-nudges';
import type { Desk } from '@handy-os/agents';

const FACTS = loadBusinessFacts();
/** The businesses whose `state_config` this process has synced from the repository's file. */
const synced = new WeakMap<Database, Map<string, Promise<void>>>();

function syncOnce(db: Database, context: BusinessContext): Promise<void> {
  let byBusiness = synced.get(db);
  if (!byBusiness) synced.set(db, (byBusiness = new Map()));
  let done = byBusiness.get(context.businessId);
  if (!done) {
    done = withBusiness(db, context, async (scope) => {
      await syncStateConfig(scope, loadStateConfigFile(), systemActor('state-config'));
    }).catch((error: unknown) => {
      byBusiness!.delete(context.businessId);
      throw error;
    });
    byBusiness.set(context.businessId, done);
  }
  return done;
}

/** The case's quote, read back as the agent may say it: lines, total and deposit; figures are read, never written. */
async function readQuote(
  db: Database,
  context: BusinessContext,
  quoteId: string,
): Promise<QuoteSummary | null> {
  return withBusiness(db, context, async (scope) => {
    const [quote] = await scope.tx
      .select({ jobId: schema.quotes.jobId })
      .from(schema.quotes)
      .where(and(eq(schema.quotes.businessId, scope.businessId), eq(schema.quotes.id, quoteId)));
    if (!quote) return null;
    const job = await loadQuoteForJob(scope, quote.jobId);
    const version = job?.current;
    if (!version) return null;
    return {
      ref: quoteId,
      status: version.status === 'draft' ? 'draft' : 'sent',
      lines: version.lines.map((l) => ({
        id: l.lineKey,
        label: l.description,
        pence: l.linePence,
        status: null,
      })),
      totalPence: version.totalPence,
      depositPence: version.depositPence,
      link: null,
    };
  });
}

/** Days the assigned handyman's diary has room on, through the one resolver. None while nobody is assigned. */
async function proposeSlots(
  db: Database,
  context: BusinessContext,
  jobId: string | null,
  within: 'this_week' | 'next_week' | 'two_weeks',
  now: Date,
) {
  if (!jobId) return [];
  return withBusiness(db, context, async (scope) => {
    const [assigned] = await scope.tx
      .select({ contractorPartyId: schema.assignments.contractorPartyId })
      .from(schema.assignments)
      .where(
        and(
          eq(schema.assignments.businessId, scope.businessId),
          eq(schema.assignments.jobId, jobId),
          isNull(schema.assignments.releasedAt),
        ),
      );
    if (!assigned) return [];
    const days = await capacityOverDays(
      scope,
      {
        contractorPartyId: assigned.contractorPartyId,
        from: ukDay(now),
        days: within === 'this_week' ? 7 : 14,
      },
      now,
    );
    return days
      .filter((d) => d.offered && d.freeMinutes.am + d.freeMinutes.pm > 0)
      .slice(within === 'next_week' ? 7 : 0)
      .map((d) => ({ date: d.day, reason: null }));
  });
}

/** The agent's own messages on a conversation, newest last: what a nudge schedule runs from. */
const agentTurns = (file: CaseFile) =>
  file.turns.filter((t) => t.direction === 'outbound' && t.approver?.startsWith('agent:'));

export function leadAgentFor(
  db: Database,
  context: BusinessContext,
  now: () => Date = () => new Date(),
  nudges?: LeadNudges,
): LeadDeskDeps {
  return {
    ...(nudges
      ? {
          nudges: {
            async sent(file, from) {
              await nudges.start({
                businessId: context.businessId,
                caseFileId: file.id,
                fromTurnId: from.turnId,
                sentAt: from.sentAt,
                nudges: from.nudges,
              });
            },
            async replied(file) {
              const last = agentTurns(file).at(-1);
              if (last) await nudges.cancel(context.businessId, file.id, last.id, 'reply');
            },
          },
        }
      : {}),
    async config(state: LeadState) {
      await syncOnce(db, context);
      return withBusiness(db, context, (scope) => stateConfigFor(scope, state));
    },
    async enrich(_file, leadCase) {
      if (!leadCase.jobId || leadCase.state === 'not_serviceable') return leadCase;
      const jobId = leadCase.jobId;
      return withBusiness(db, context, async (scope) => {
        const [job] = await scope.tx
          .select({ stage: schema.jobs.stage })
          .from(schema.jobs)
          .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
        const quote = await loadQuoteForJob(scope, jobId);
        const version = quote?.current ?? null;
        const sent =
          version && version.status !== 'draft' ? await quoteLinkWasSent(scope, version.id) : false;
        const stage = job?.stage;
        const state =
          stage === 'accepted' || stage === 'scheduled'
            ? 'booked'
            : stage === 'in_progress' || stage === 'verifying' || stage === 'done' || stage === 'closed'
              ? 'post_job'
              : sent
                ? 'quoted'
                : leadCase.state;
        return {
          ...leadCase,
          state,
          quote: quote
            ? {
                ref: quote.quoteId,
                status: state === 'booked' || state === 'post_job' ? 'accepted' : sent ? 'sent' : 'draft',
              }
            : leadCase.quote,
        };
      });
    },
    ports(file): LeadPorts {
      return {
        facts: (topic) => approvedFacts(FACTS, topic),
        readQuote: (ref) => readQuote(db, context, ref),
        proposeSlots: ({ jobId, within }) =>
          proposeSlots(db, context, jobId ?? file.contactJobId ?? null, within, now()),
        gate: (brief) => seamGate(brief),
      };
    },
    async recordDecisions(file, turn, decisions) {
      await withBusiness(db, context, async (scope) => {
        for (const d of decisions)
          await recordAgentDecision(scope, {
            caseFileId: file.id,
            turnId: turn.turnId,
            jobId: turn.jobId,
            runId: turn.runId,
            agent: 'lead',
            action: d.action,
            tool: d.tool,
            arguments: { ...d.arguments, configVersion: turn.configVersion },
            rationale: oneLine(d.rationale, d.action),
            autonomy: d.autonomy,
            at: now(),
            idempotencyKey: `${turn.runId}:${d.step}`,
          });
      });
    },
  };
}

/**
 * A nudge falling due (./dbos/lead-nudges.ts): the conversation is read, and if nobody has written
 * since the agent's message the schedule runs from, the lead agent's nudge turn runs and the
 * conversation is saved. Anything inbound since, and the nudge is skipped: the schedule ends.
 */
export function leadNudgeDue(
  db: Database,
  context: BusinessContext,
  deskOf: () => Desk,
  now: () => Date = () => new Date(),
): (due: LeadNudgeDue) => Promise<'sent' | 'skipped'> {
  return async ({ caseFileId, fromTurnId }) => {
    const held = await withBusiness(db, context, async (scope) => {
      const stored = await loadCaseFile(scope, caseFileId);
      if (!stored) return null;
      // The record of turns, not the conversation's copy: a message still in its quiet window is
      // on the record before the desk has put it on the conversation.
      const [sent] = await scope.tx
        .select({ occurredAt: schema.turns.occurredAt })
        .from(schema.turns)
        .where(and(eq(schema.turns.businessId, scope.businessId), eq(schema.turns.id, fromTurnId)));
      if (!sent) return null;
      const [answered] = await scope.tx
        .select({ id: schema.turns.id })
        .from(schema.turns)
        .where(
          and(
            eq(schema.turns.businessId, scope.businessId),
            eq(schema.turns.conversationId, stored.conversationId),
            eq(schema.turns.direction, 'inbound'),
            gt(schema.turns.occurredAt, sent.occurredAt),
          ),
        )
        .limit(1);
      return answered ? null : stored;
    });
    if (!held) return 'skipped';
    const from = held.file.turns.findIndex((t) => t.id === fromTurnId);
    if (from < 0 || held.file.turns.slice(from + 1).some((t) => t.direction === 'inbound')) return 'skipped';
    const result = await deskOf().nudge(held.file);
    await withBusiness(db, context, (scope) =>
      saveCaseFile(scope, held, { by: systemActor('lead-nudge'), runId: result.runId, now: now() }),
    );
    return result.delivered ? 'sent' : 'skipped';
  };
}
