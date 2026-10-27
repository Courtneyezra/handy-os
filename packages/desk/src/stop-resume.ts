/**
 * A stop sent by mistake (ruling 277, the captain: "'stop' requests sent by mistake ... doesnt need
 * to go to ben"). After a stop the desk sends nothing but its one line, except one question: when
 * the customer writes again, they are asked once, through the stop's own sender, whether they want
 * to keep hearing from us. Their next message is the answer. A clear yes, read in code, lifts the
 * stop as Ben's lift does (`liftAllContactStops`, reason `customer_asked_to_resume`, by the
 * customer); anything else leaves it, and nothing more is asked of that stop. A stop that confirms one
 * the customer was already asked about is never asked about (`confirmsAnUnsureStop`). A later stop is a new
 * stop and has its own question. Ben's card for the stop is raised as before and closed by the lift.
 * Proved by `apps/worker/src/communication-intake.test.ts`.
 */
import { partyActor } from '@handy-os/contracts';
import { enqueueJob, queueSchema, schema, type BusinessScope } from '@handy-os/db';
import { isBareAcknowledgement, isClearYes, sendResultOf } from '@handy-os/comms';
import { and, desc, eq, isNull, lt } from 'drizzle-orm';
import { recordAgentDecision } from './decision-log';
import { liftAllContactStops } from './lift-stop';

/** The send of a stop's question, and its answer, are each keyed on the stop: once per stop. */
export const stopResumeKeys = (consentId: string) => ({
  asked: `stop_resume_check:${consentId}`,
  answered: `stop_resume_answer:${consentId}`,
});

/** Whether a decision with this key is on the record. */
export async function decidedOnce(scope: BusinessScope, key: string): Promise<boolean> {
  const [event] = await scope.tx
    .select({ id: schema.events.id })
    .from(schema.events)
    .where(
      and(
        eq(schema.events.businessId, scope.businessId),
        eq(schema.events.idempotencyKey, `agent.decided:${key}`),
      ),
    );
  return !!event;
}

async function recordedSeq(scope: BusinessScope, turnId: string): Promise<number | null> {
  const [event] = await scope.tx
    .select({ seq: schema.events.seq })
    .from(schema.events)
    .where(
      and(
        eq(schema.events.businessId, scope.businessId),
        eq(schema.events.subjectId, turnId),
        eq(schema.events.type, 'turn.recorded'),
      ),
    );
  return event?.seq ?? null;
}

/** The person's newest live all-contact stop, and where it stands on the record: its source turn. */
async function newestStop(scope: BusinessScope, partyId: string) {
  const [stop] = await scope.tx
    .select({
      consentId: schema.consents.id,
      sourceTurnId: schema.consents.recordedFromTurnId,
      seq: schema.events.seq,
    })
    .from(schema.consents)
    .innerJoin(
      schema.partyIdentifiers,
      and(
        eq(schema.partyIdentifiers.businessId, schema.consents.businessId),
        eq(schema.partyIdentifiers.id, schema.consents.partyIdentifierId),
      ),
    )
    .innerJoin(
      schema.events,
      and(
        eq(schema.events.businessId, schema.consents.businessId),
        eq(schema.events.subjectId, schema.consents.id),
        eq(schema.events.type, 'consent.recorded'),
      ),
    )
    .where(
      and(
        eq(schema.consents.businessId, scope.businessId),
        eq(schema.partyIdentifiers.partyId, partyId),
        eq(schema.consents.kind, 'opt_out'),
        eq(schema.consents.scope, 'all'),
        isNull(schema.consents.liftedAt),
      ),
    )
    .orderBy(desc(schema.events.seq))
    .limit(1);
  if (!stop) return null;
  const source = stop.sourceTurnId ? await recordedSeq(scope, stop.sourceTurnId) : null;
  return { consentId: stop.consentId, sourceTurnId: stop.sourceTurnId, since: source ?? stop.seq };
}

/** A question of ours about stopping messages ("Just to check, did you mean to stop all messages from us?"). */
const ASKED_ABOUT_STOPPING =
  /[^.?!]*\b(?:stop|messages from us|hear(?:ing)? from us|unsubscribe)\b[^.?!]*\?/i;

/**
 * Whether the stop confirms one the customer was already asked about (golden conversation 135's
 * "Yes please, stop them all"): our message just before the stop's own asked whether they meant to
 * stop, or the customer's message before it was read as an unsure stop, which the desk answers by
 * asking. Such a stop was meant, so it is never asked about again (ruling 277 asks only of a stop
 * that reads as sent by mistake).
 */
async function confirmsAnUnsureStop(scope: BusinessScope, sourceTurnId: string | null): Promise<boolean> {
  if (!sourceTurnId) return false;
  const [source] = await scope.tx
    .select({ conversationId: schema.turns.conversationId, occurredAt: schema.turns.occurredAt })
    .from(schema.turns)
    .where(and(eq(schema.turns.businessId, scope.businessId), eq(schema.turns.id, sourceTurnId)));
  if (!source) return false;
  const earlier = await scope.tx
    .select({ id: schema.turns.id, direction: schema.turns.direction, body: schema.turns.body })
    .from(schema.turns)
    .where(
      and(
        eq(schema.turns.businessId, scope.businessId),
        eq(schema.turns.conversationId, source.conversationId),
        lt(schema.turns.occurredAt, source.occurredAt),
      ),
    )
    .orderBy(desc(schema.turns.occurredAt))
    .limit(10);
  const ours = earlier.find((turn) => turn.direction === 'outbound');
  const theirs = earlier.find((turn) => turn.direction === 'inbound');
  if (
    ours &&
    (!theirs || earlier.indexOf(ours) < earlier.indexOf(theirs)) &&
    ASKED_ABOUT_STOPPING.test(ours.body)
  )
    return true;
  if (!theirs) return false;
  const [read] = await scope.tx
    .select({ payload: schema.events.payload })
    .from(schema.events)
    .where(
      and(
        eq(schema.events.businessId, scope.businessId),
        eq(schema.events.idempotencyKey, `agent.decided:communication:${theirs.id}`),
      ),
    );
  const args = (read?.payload as { arguments?: { kind?: unknown; blocked?: unknown } } | undefined)
    ?.arguments;
  return args?.kind === 'all_contact' && args.blocked === false;
}

export type StopResumeOutcome =
  /** The stop's question is queued. */
  | 'asked'
  /** The answer was a clear yes: the stop is lifted. */
  | 'lifted'
  /** The answer was anything else, or a new stop came before the question went: the stop stands. */
  | 'kept';

/**
 * Read a customer's message against their stop, in the transaction that records how it was read.
 * `stopping` is a message read as a stop, or as possibly one: it never prompts the question and is
 * never a yes. Returns null when the message changes nothing: there is no stop, it came before the
 * stop or before the question went, it only says thanks, or the question was already answered.
 */
export async function readStopResume(
  scope: BusinessScope,
  input: { partyId: string; turnId: string; words: string; stopping: boolean; at: Date },
): Promise<StopResumeOutcome | null> {
  const stop = await newestStop(scope, input.partyId);
  if (!stop) return null;
  const seq = await recordedSeq(scope, input.turnId);
  if (seq === null || seq <= stop.since) return null;
  const keys = stopResumeKeys(stop.consentId);
  if (await decidedOnce(scope, keys.answered)) return null;
  const answer = (outcome: 'lifted' | 'kept', why: string) =>
    recordAgentDecision(scope, {
      turnId: input.turnId,
      agent: 'router',
      action: 'communication.stop_resume_answer',
      autonomy: 'auto',
      arguments: { consentId: stop.consentId, outcome },
      rationale: why,
      idempotencyKey: keys.answered,
      at: input.at,
    });
  const asked = await sendResultOf(scope, keys.asked);
  if (!asked) {
    if (input.stopping) {
      // Stopped again before the question went: it is not asked.
      const [queued] = await scope.tx
        .select({ id: queueSchema.queueJobs.id })
        .from(queueSchema.queueJobs)
        .where(
          and(
            eq(queueSchema.queueJobs.businessId, scope.businessId),
            eq(queueSchema.queueJobs.dedupeKey, keys.asked),
          ),
        );
      if (!queued) return null;
      await answer('kept', 'the customer stopped again before the question went; the stop stands');
      return 'kept';
    }
    if (isBareAcknowledgement(input.words)) return null;
    if (await confirmsAnUnsureStop(scope, stop.sourceTurnId)) {
      await answer('kept', 'the stop confirmed one the customer was asked about; it is not asked again');
      return 'kept';
    }
    const { enqueued } = await enqueueJob(
      scope,
      {
        type: 'communication.stop_resume_check',
        payload: { consentId: stop.consentId, turnId: input.turnId },
        dedupeKey: keys.asked,
      },
      input.at,
    );
    return enqueued ? 'asked' : null;
  }
  if (asked.outcome !== 'sent' && asked.outcome !== 'pending' && asked.outcome !== 'unknown') return null;
  const askedSeq = await recordedSeq(scope, asked.turnId);
  if (askedSeq === null || seq <= askedSeq) return null;
  if (!isClearYes(input.words)) {
    await answer('kept', "the answer to the stop's question was not a clear yes; the stop stands");
    return 'kept';
  }
  await answer('lifted', "the customer answered the stop's question with a clear yes; the stop is lifted");
  await liftAllContactStops(scope, {
    partyId: input.partyId,
    reason: 'customer_asked_to_resume',
    by: partyActor(input.partyId),
    at: input.at,
    answeredBy: input.turnId,
  });
  return 'lifted';
}
