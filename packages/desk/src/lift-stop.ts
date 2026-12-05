/**
 * Lifting a person's all-contact stop by hand (ruling 131, "only fully named"). A STOP sent by
 * mistake, or a stop the desk read into words that were not one, is otherwise undone only in the
 * database. The lift names the person and every address a live all-contact stop is on; one left
 * unnamed is reported and nothing is lifted. Each stop is lifted through identity's `liftOptOut`
 * with a closed reason word on its event. The desk's stop holds on the person's open files are then
 * released, the stop's review card is closed, and the thread goes back to whoever had it before the
 * stop only if control is unchanged, nobody holds the thread, and no hold or open exception has
 * come since the stop took it. A stop honoured with no card says who had the thread on its reading's
 * record (`stopControlsOf`); a confirmed uncertain reading uses its resolved review history, and an
 * unconfirmed one keeps its confirm-or-decline card. Proved by `lift-stop.test.ts` and the journey
 * `ben-lifts-a-stop-messages-flow-again`.
 */
import {
  CONVERSATION_CONTROLS,
  EXCEPTION_CONTEXT,
  partyActor,
  STRICT_HANDOFFS_ACTOR,
  type Actor,
  type ConversationControl,
  type StopLiftReason,
} from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import {
  addressesOfParty,
  liftOptOut,
  optOutsOfParty,
  requireCapability,
  type Principal,
} from '@handy-os/identity';
import { conversationControl, setConversationControl } from '@handy-os/comms';
import { and, eq, inArray } from 'drizzle-orm';
import { recordDeclined } from './call-offer';
import { OPT_OUT_HOLD, releaseItem } from './case-file';
import { openCaseFilesOf, saveCaseFile } from './database-store';
import { listOpenExceptions, resolveException } from './exceptions';

export type StopLiftOutcome =
  /** Every all-contact stop on the person is lifted. */
  | { outcome: 'lifted'; lifted: number }
  /** A stop is on an address the lift did not name: reported, and nothing lifted (ruling 131). */
  | { outcome: 'not_fully_named'; unnamed: number }
  /** The person has no live all-contact stop. */
  | { outcome: 'no_stop' };

/** The control a stop took a conversation from, and the revision its own hand-over made. */
export interface StopControl {
  previousControl: ConversationControl;
  previousRevision: string;
  reviewRevision: string;
}

/** What the stops honoured with no card on this conversation took it from, as their readings recorded. */
export async function stopControlsOf(scope: BusinessScope, conversationId: string): Promise<StopControl[]> {
  const rows = await scope.tx
    .select({ payload: schema.events.payload })
    .from(schema.events)
    .innerJoin(
      schema.turns,
      and(
        eq(schema.turns.businessId, schema.events.businessId),
        eq(schema.turns.id, schema.events.subjectId),
      ),
    )
    .where(
      and(
        eq(schema.events.businessId, scope.businessId),
        eq(schema.events.type, 'router.decided'),
        eq(schema.turns.conversationId, conversationId),
      ),
    );
  return rows.flatMap(({ payload }) => {
    const read = payload as { action?: string; arguments?: Record<string, unknown> };
    if (read.action !== 'communication.classified') return [];
    const { previousControl, previousRevision, reviewRevision } = read.arguments ?? {};
    const control = CONVERSATION_CONTROLS.find((value) => value === previousControl);
    if (!control || typeof previousRevision !== 'string' || typeof reviewRevision !== 'string') return [];
    return [{ previousControl: control, previousRevision, reviewRevision }];
  });
}

/** The person's all-contact stops, by the address each is on: what a lift must name. */
export async function allContactStops(
  scope: BusinessScope,
  partyId: string,
): Promise<{ identifierId: string; kind: 'phone_e164' | 'email'; value: string }[]> {
  const addresses = await addressesOfParty(scope, partyId);
  const stopped = new Set(
    (await optOutsOfParty(scope, partyId)).filter((o) => o.scope === 'all').map((o) => o.identifierId),
  );
  return addresses
    .filter((address) => stopped.has(address.identifierId))
    .map(({ identifierId, kind, value }) => ({ identifierId, kind, value }));
}

/**
 * Lift the person's all-contact stop. Refuses a principal without `contacts.lift_stop`, and an
 * address that is not the person's (a TypeError). Marketing and call-only withdrawals stay.
 */
export async function liftStop(
  scope: BusinessScope,
  input: {
    principal: Principal;
    partyId: string;
    identifierIds: readonly string[];
    reason: StopLiftReason;
    at: Date;
  },
): Promise<StopLiftOutcome> {
  requireCapability(input.principal, 'contacts.lift_stop');
  return liftAllContactStops(scope, { ...input, by: partyActor(input.principal.partyId) });
}

/**
 * The lift itself, with no permission asked: `liftStop` asks it for a person, and the stop's own
 * question asks it when the customer answers it with a clear yes (ruling 277), `by` the customer.
 * `identifierIds` omitted names every address a stop is on. `answeredBy`, the customer's turn that
 * said yes to the stop's question: that yes takes no call offer still standing from before the stop
 * (the sweep's s011 rang Ben on it), so the offer is left as declined.
 */
export async function liftAllContactStops(
  scope: BusinessScope,
  input: {
    partyId: string;
    identifierIds?: readonly string[];
    reason: StopLiftReason;
    by: Actor;
    at: Date;
    answeredBy?: string;
  },
): Promise<StopLiftOutcome> {
  const by = input.by;
  const files = await openCaseFilesOf(scope, input.partyId, true);
  const jobIds = [...new Set(files.flatMap((file) => (file.jobId ? [file.jobId] : [])))].sort();
  for (const jobId of jobIds)
    await scope.tx
      .select({ id: schema.jobs.id })
      .from(schema.jobs)
      .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)))
      .for('no key update');
  // One lift of a person at a time, against the stop the intake records under the same lock.
  await scope.tx
    .select({ id: schema.parties.id })
    .from(schema.parties)
    .where(and(eq(schema.parties.businessId, scope.businessId), eq(schema.parties.id, input.partyId)))
    .for('update');
  const currentFiles = await openCaseFilesOf(scope, input.partyId, true);
  if (currentFiles.some((file) => file.jobId && !jobIds.includes(file.jobId)))
    throw new TypeError('the customer jobs changed; retry the lift');
  const addresses = new Set((await addressesOfParty(scope, input.partyId)).map((a) => a.identifierId));
  const { identifierIds } = input;
  if (identifierIds && (!identifierIds.length || identifierIds.some((id) => !addresses.has(id))))
    throw new TypeError("a lift names only the person's own addresses");
  const stops = (await optOutsOfParty(scope, input.partyId)).filter((o) => o.scope === 'all');
  if (!stops.length) return { outcome: 'no_stop' };
  const named = new Set(identifierIds ?? stops.map((stop) => stop.identifierId));
  const unnamed = new Set(stops.filter((o) => !named.has(o.identifierId)).map((o) => o.identifierId));
  if (unnamed.size) return { outcome: 'not_fully_named', unnamed: unnamed.size };
  for (const stop of stops)
    await liftOptOut(scope, { consentId: stop.consentId, by, reason: input.reason, at: input.at });

  const words = `Stop lifted (${input.reason})`;
  for (const stored of currentFiles) {
    // An uncertain reading waits on its own confirm-or-decline card; only confirmed stops are released.
    const holds = stored.file.held.filter(
      (item) => item.reason.includes(OPT_OUT_HOLD) && !item.reason.startsWith('confirm_opt_out:'),
    );
    const offer =
      input.answeredBy && stored.file.callOffer?.state === 'offered' ? stored.file.callOffer : null;
    if (offer)
      recordDeclined(offer, input.at, "the customer's yes answered the stop's question", input.answeredBy!);
    if (!holds.length) {
      if (offer) await saveCaseFile(scope, stored, { by, now: input.at });
      continue;
    }
    for (const item of holds) {
      // The capability check above authorizes the person; the item keeps its approver slot.
      const released = releaseItem(stored.file, item.id, item.approver, words, { now: () => input.at });
      if (!released.ok) throw new TypeError(released.reason);
    }
    await saveCaseFile(scope, stored, { by, now: input.at });
  }

  const conversations = await scope.tx
    .select({ id: schema.conversations.id })
    .from(schema.conversations)
    .where(
      and(
        eq(schema.conversations.businessId, scope.businessId),
        eq(schema.conversations.partyId, input.partyId),
      ),
    );
  const history = await scope.tx
    .select()
    .from(schema.exceptions)
    .where(and(eq(schema.exceptions.businessId, scope.businessId), eq(schema.exceptions.kind, 'held')));
  const decisions = await scope.tx
    .select({ subjectId: schema.events.subjectId, payload: schema.events.payload })
    .from(schema.events)
    .where(and(eq(schema.events.businessId, scope.businessId), eq(schema.events.type, 'exception.resolved')));
  for (const conversation of conversations) {
    await scope.tx
      .select({ id: schema.conversations.id })
      .from(schema.conversations)
      .where(
        and(
          eq(schema.conversations.businessId, scope.businessId),
          eq(schema.conversations.id, conversation.id),
        ),
      )
      .for('update');
    const reviews: StopControl[] = await stopControlsOf(scope, conversation.id);
    for (const row of history) {
      if (row.conversationId !== conversation.id) continue;
      const review = EXCEPTION_CONTEXT.held.parse(row.context).recovery?.communicationReview;
      if (!review || review.proposedKind !== 'all_contact') continue;
      if (row.resolvedAt) {
        // A sure stop's card the desk closed as honoured still says who had the thread.
        const swept = !review.requiresConfirmation && row.resolvedBy === STRICT_HANDOFFS_ACTOR;
        const confirmed =
          review.requiresConfirmation &&
          decisions.some(
            (event) =>
              event.subjectId === row.id &&
              (event.payload as { communicationDecision?: string }).communicationDecision ===
                'confirm_opt_out',
          );
        if (!swept && !confirmed) continue;
      } else {
        if (review.requiresConfirmation) continue;
        await resolveException(scope, {
          key: row.publicKey,
          resolution: 'cleared',
          by,
          at: input.at,
          note: words,
        });
      }
      if (review.reviewRevision) reviews.push({ ...review, reviewRevision: review.reviewRevision });
    }
    const current = await conversationControl(scope, conversation.id);
    const review = reviews.find((review) => review.reviewRevision === current.revision);
    if (
      !review ||
      review.previousControl === 'human' ||
      current.control !== 'human' ||
      current.humanHoldsThread
    )
      continue;
    // What was already open when the stop took the thread lived beside the control it goes back to
    // (a lead's call task, a reply held for Ben), so only what came since the stop keeps it: a card
    // raised after the stop's hand-over on the record, or a hold placed after it.
    const [handover] = await scope.tx
      .select({ seq: schema.events.seq, at: schema.events.occurredAt })
      .from(schema.events)
      .where(and(eq(schema.events.businessId, scope.businessId), eq(schema.events.id, current.revision)));
    const files = await openCaseFilesOf(scope, input.partyId, true);
    const open = (await listOpenExceptions(scope)).filter(
      (row) =>
        row.conversationId === conversation.id ||
        (row.jobId && files.some((file) => file.jobId === row.jobId)),
    );
    const raised = open.length
      ? await scope.tx
          .select({ id: schema.events.subjectId, seq: schema.events.seq })
          .from(schema.events)
          .where(
            and(
              eq(schema.events.businessId, scope.businessId),
              eq(schema.events.type, 'exception.raised'),
              inArray(
                schema.events.subjectId,
                open.map((row) => row.id),
              ),
            ),
          )
      : [];
    const pending = open.some(
      (row) => !handover || !raised.some((event) => event.id === row.id && event.seq < handover.seq),
    );
    const held = files.some((stored) =>
      stored.file.held.some(
        (item) =>
          !stored.file.releases.some((release) => release.itemId === item.id) &&
          !(handover && Date.parse(item.since) < handover.at.getTime()),
      ),
    );
    if (!pending && !held)
      await setConversationControl(scope, {
        conversationId: conversation.id,
        control: review.previousControl,
        by,
        at: input.at,
      });
  }
  return { outcome: 'lifted', lifted: stops.length };
}
