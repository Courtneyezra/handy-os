import { isBareYes, qualifiedStop } from '@handy-os/comms';
import { newerCallPreference } from '@handy-os/identity';
import { and, asc, desc, eq, isNull, lte, or } from 'drizzle-orm';
import {
  classifyCommunication,
  communicationBlocks,
  communicationSchema,
  withPreferenceEvidence,
  type CommunicationVerdict,
  type ModelClient,
} from '@handy-os/agents';
import {
  conversationControl,
  detectOptOut,
  isBareReminderRefusal,
  isSpamAddress,
  knownSuppliersOf,
  recordClassifiedOptOut,
  setConversationControl,
} from '@handy-os/comms';
import { schema, withBusiness, type BusinessContext, type BusinessScope, type Database } from '@handy-os/db';
import { CommunicationRecovery, DESK_INBOUND_TOPIC, systemActor } from '@handy-os/contracts';
import {
  isUnsureStopReply,
  applyCommunicationPreference,
  erasureMatch,
  openCaseFilesOf,
  recordAgentDecision,
  saveCaseFile,
  raiseCommunicationRecovery,
  readStopResume,
  stopControlsOf,
  turnWords,
} from '@handy-os/desk';
import { contactInputGuard, type DeskClaimGuard } from './desk-currentness';

const actor = systemActor('desk-communication');
const keyOf = (id: string) => `agent.decided:communication:${id}`;

export async function communicationOf(scope: BusinessScope, turnId: string) {
  const [event] = await scope.tx
    .select({ payload: schema.events.payload })
    .from(schema.events)
    .where(
      and(eq(schema.events.businessId, scope.businessId), eq(schema.events.idempotencyKey, keyOf(turnId))),
    );
  if (!event) return null;
  const args = (event.payload as { arguments: Record<string, unknown> }).arguments;
  let obsolete = args.preferenceCurrent === false;
  if (args.kind === 'call_only' || args.kind === 'calls_allowed') {
    const [source] = await scope.tx
      .select({ partyId: schema.partyIdentifiers.partyId })
      .from(schema.turns)
      .innerJoin(
        schema.partyIdentifiers,
        and(
          eq(schema.partyIdentifiers.businessId, schema.turns.businessId),
          eq(schema.partyIdentifiers.id, schema.turns.partyIdentifierId),
        ),
      )
      .where(and(eq(schema.turns.businessId, scope.businessId), eq(schema.turns.id, turnId)));
    if (source && (await newerCallPreference(scope, source.partyId, turnId, false))) obsolete = true;
  }
  if (args.blocked === true) {
    const [review] = await scope.tx
      .select({ context: schema.exceptions.context, payload: schema.events.payload })
      .from(schema.exceptions)
      .innerJoin(
        schema.events,
        and(
          eq(schema.events.businessId, schema.exceptions.businessId),
          eq(schema.events.subjectId, schema.exceptions.id),
          eq(schema.events.type, 'exception.resolved'),
        ),
      )
      .where(
        and(
          eq(schema.exceptions.businessId, scope.businessId),
          eq(schema.exceptions.publicKey, `held:communication:unresolved_hold:confirm_opt_out:${turnId}`),
        ),
      );
    const decision = (review?.payload as { communicationDecision?: string } | undefined)
      ?.communicationDecision;
    const context = review
      ? CommunicationRecovery.safeParse((review.context as { recovery?: unknown }).recovery)
      : null;
    const kind = context?.success ? context.data.communicationReview?.proposedKind : null;
    if (decision === 'decline_opt_out')
      return {
        scopeAmendment: args.scopeAmendment === true,
        verdict: { kind: 'none' as const, confidence: 1 },
        threshold: args.threshold as number,
        blocked: false,
        unsure: false,
      };
    if (
      decision === 'confirm_opt_out' &&
      (kind === 'call_only' || kind === 'calls_allowed' || kind === 'all_contact')
    )
      return {
        scopeAmendment: args.scopeAmendment === true,
        verdict: { kind: obsolete ? ('none' as const) : kind, confidence: 1 },
        threshold: args.threshold as number,
        blocked: kind === 'all_contact',
        unsure: false,
      };
  }
  const parsed = communicationSchema.safeParse({
    kind: obsolete ? 'none' : args.kind,
    confidence: args.confidence,
  });
  return {
    scopeAmendment: args.scopeAmendment === true,
    verdict: parsed.success ? parsed.data : null,
    threshold: args.threshold as number,
    blocked: args.blocked === true,
    // A stop read and not held is an unsure one (a sure stop always holds): the desk asks about it.
    unsure: args.kind === 'all_contact' && args.blocked === false,
  };
}

async function classifySingleCommunication(
  db: Database,
  context: BusinessContext,
  turnId: string,
  deps: {
    client: ModelClient;
    claim: DeskClaimGuard;
    threshold: number;
    now: () => Date;
    reviewScope: (scope: BusinessScope, turnId: string) => Promise<void>;
  },
): Promise<boolean> {
  const input = await withBusiness(db, context, async (scope) => {
    await deps.claim.assertCurrent(scope);
    const [row] = await scope.tx
      .select()
      .from(schema.turns)
      .where(and(eq(schema.turns.businessId, scope.businessId), eq(schema.turns.id, turnId)));
    if (
      !row ||
      row.direction !== 'inbound' ||
      !['sms', 'whatsapp', 'email'].includes(row.channel) ||
      !row.partyIdentifierId
    )
      return null;
    const [from] = await scope.tx
      .select({ partyId: schema.partyIdentifiers.partyId, address: schema.partyIdentifiers.value })
      .from(schema.partyIdentifiers)
      .where(
        and(
          eq(schema.partyIdentifiers.businessId, scope.businessId),
          eq(schema.partyIdentifiers.id, row.partyIdentifierId),
        ),
      );
    if (!from) return null;
    const prior = await communicationOf(scope, turnId);
    if (prior) return { prior };
    const contact = await conversationControl(scope, row.conversationId);
    const turns = await scope.tx
      .select()
      .from(schema.turns)
      .where(
        and(
          eq(schema.turns.businessId, scope.businessId),
          eq(schema.turns.conversationId, row.conversationId),
          eq(schema.turns.direction, 'inbound'),
        ),
      )
      .orderBy(asc(schema.turns.occurredAt));
    const listed =
      (await knownSuppliersOf(scope)).has(from.address) || (await isSpamAddress(scope, from.address));
    const files = await openCaseFilesOf(scope, from.partyId, true);
    const jobIds = files.flatMap((file) => (file.jobId ? [file.jobId] : []));
    const cases = files.map((file) => ({ id: file.file.id, revision: file.revision }));
    const [ours] = await scope.tx
      .select({
        body: schema.turns.body,
        status: schema.turns.status,
      })
      .from(schema.turns)
      .where(
        and(
          eq(schema.turns.businessId, scope.businessId),
          eq(schema.turns.conversationId, row.conversationId),
          eq(schema.turns.direction, 'outbound'),
          lte(schema.turns.occurredAt, row.occurredAt),
        ),
      )
      .orderBy(desc(schema.turns.occurredAt))
      .limit(1);
    const stopChecked =
      !!ours && (ours.status === 'sent' || ours.status === 'delivered') && isUnsureStopReply(ours.body);
    const lastOutbound = ours?.body ?? null;
    // The subjects of our emails on the conversation: a reply to one of them may be a bare refusal.
    const ourSubjects =
      row.channel === 'email'
        ? (
            await scope.tx
              .selectDistinct({ subject: schema.turns.subject })
              .from(schema.turns)
              .where(
                and(
                  eq(schema.turns.businessId, scope.businessId),
                  eq(schema.turns.conversationId, row.conversationId),
                  eq(schema.turns.direction, 'outbound'),
                  eq(schema.turns.channel, 'email'),
                ),
              )
          ).map((sent) => sent.subject)
        : [];
    return {
      row,
      partyId: from.partyId,
      listed,
      contact,
      turns,
      jobIds,
      cases,
      stopChecked,
      lastOutbound,
      ourSubjects,
    };
  });
  if (!input) return false;
  if (input.prior) return input.prior.blocked;
  const guard = contactInputGuard(
    deps.claim,
    {
      partyId: input.partyId,
      conversationId: input.row.conversationId,
      jobId: input.row.jobId,
      jobIds: input.jobIds,
      cases: input.cases,
      seen: input.turns.map((t) => t.id),
      contactRevision: input.contact.revision,
    },
    true,
  );
  await withBusiness(db, context, guard);
  // A yes to the desk's one question about an unsure stop is the stop (ruling 277).
  const exact =
    detectOptOut(turnWords(input.row)) ??
    (input.stopChecked && isBareYes(turnWords(input.row)) ? { scope: 'all' as const } : null);
  // The reply the offer to refuse reminders asks for is that refusal, with no model asked (HAO-2015).
  const bareRefusal = !exact && !input.listed && isBareReminderRefusal(input.row, input.ourSubjects);
  // A listed sender's words reach no model (`prefilterTurn`); a stop in so many words still counts.
  if (!exact && input.listed) return false;
  // The messages before this one, so a preference stated there is context, never read again as new.
  const at = input.turns.findIndex((t) => t.id === turnId);
  const earlier = input.turns.slice(0, at === -1 ? input.turns.length : at);
  const reading = exact
    ? {
        verdict: { kind: 'all_contact', confidence: 1 } as CommunicationVerdict,
        scopeAmendment: false,
        call: null,
      }
    : bareRefusal
      ? {
          verdict: { kind: 'marketing_only', confidence: 1 } as CommunicationVerdict,
          scopeAmendment: false,
          call: null,
        }
      : isBareYes(turnWords(input.row))
        ? {
            verdict: { kind: 'none', confidence: 1 } as CommunicationVerdict,
            scopeAmendment: false,
            call: null,
          }
        : await classifyCommunication(
            deps.client,
            turnWords(input.row),
            earlier.map((t) => turnWords(t)).join('\n'),
          );
  const read = {
    ...reading,
    verdict: withPreferenceEvidence(
      reading.verdict,
      turnWords(input.row),
      input.lastOutbound,
      deps.threshold,
    ),
  };
  // A stop put off or made conditional is never a sure one: it is asked about once (ruling 277).
  const qualified = !exact && read.verdict?.kind === 'all_contact' && qualifiedStop(turnWords(input.row));
  const confident = read.verdict && read.verdict.confidence >= deps.threshold && !qualified;
  // A failed reading holds the conversation for a person. A sure stop is honoured at once, with no
  // card. An unsure stop holds nothing: the desk answers the rest of the message and asks about the
  // stop once (ruling 277). An unsure wish not to be rung is honoured as read.
  const flagged = communicationBlocks(read.verdict, deps.threshold, turnWords(input.row));
  const blocked =
    flagged &&
    (!read.verdict ||
      !Number.isFinite(read.verdict.confidence) ||
      (read.verdict.kind === 'all_contact' && !!confident));
  // A stop that asks us to delete what we hold about them is Ben's to verify and carry out, sure or
  // unsure (golden 157; rulings 46, 273): a legal request, never only asked about. The batch-5 live
  // re-play (30 Oct 2026) read "Please delete everything you hold about me" at all_contact 0.80, under
  // the threshold, and the turn then went to the job's handyman.
  const erasure = read.verdict?.kind === 'all_contact' && !!erasureMatch(turnWords(input.row));
  const unsureStop =
    flagged &&
    !blocked &&
    !erasure &&
    (read.verdict?.kind === 'all_contact' || read.verdict?.kind === 'none');
  const quieter =
    flagged && !blocked && read.verdict?.kind === 'call_only' && Number.isFinite(read.verdict.confidence);
  // A refusal of quote reminders is recorded as read, sure or unsure: less contact is the safe way to
  // be wrong, and it bars only the reminders (rule A14).
  const refusesReminders = read.verdict?.kind === 'marketing_only';
  const review = flagged && !blocked && erasure;
  const failed = blocked && !(read.verdict?.kind === 'all_contact' && confident);
  return withBusiness(db, context, async (scope) => {
    await guard(scope);
    const prior = await communicationOf(scope, turnId);
    if (prior) return prior.blocked;
    const kind = confident
      ? read.verdict!.kind
      : quieter
        ? 'call_only'
        : refusesReminders
          ? 'marketing_only'
          : null;
    let preferenceCurrent = true;
    if (
      kind === 'call_only' ||
      kind === 'calls_allowed' ||
      kind === 'all_contact' ||
      kind === 'marketing_only'
    ) {
      preferenceCurrent = await recordClassifiedOptOut(scope, {
        partyId: input.partyId,
        turnIds: [turnId],
        kind,
        at: deps.now(),
      });
    }
    if (preferenceCurrent && (kind === 'call_only' || kind === 'calls_allowed')) {
      for (const stored of await openCaseFilesOf(scope, input.partyId, true)) {
        const source = stored.file.turns.find((t) => t.id === turnId) ?? {
          id: turnId,
          partyId: input.partyId,
        };
        applyCommunicationPreference(stored.file, source, kind === 'call_only');
        await saveCaseFile(scope, stored, { by: actor, now: deps.now() });
      }
    }
    // After a stop: a later message is asked the stop's one question, and the answer to it is read
    // here, before the desk sees the turn, so a clear yes is answered as normal (ruling 277).
    if (read.verdict)
      await readStopResume(scope, {
        partyId: input.partyId,
        turnId,
        words: turnWords(input.row),
        stopping: flagged,
        at: deps.now(),
      });
    // The control this reading took the conversation from, so a lifted stop gives it back: a card
    // keeps it on its review, a stop honoured with no card on the reading's record.
    let taken: { previousControl: string; previousRevision: string; reviewRevision: string } | null = null;
    if (blocked || review) {
      const pending = await scope.tx
        .select({ context: schema.exceptions.context })
        .from(schema.exceptions)
        .where(
          and(
            eq(schema.exceptions.businessId, scope.businessId),
            eq(schema.exceptions.conversationId, input.row.conversationId),
            isNull(schema.exceptions.resolvedAt),
          ),
        );
      const inherited =
        input.contact.by === actor
          ? [
              ...pending
                .map((row) => CommunicationRecovery.safeParse(row.context.recovery))
                .flatMap((parsed) =>
                  parsed.success && parsed.data.communicationReview?.requiresConfirmation
                    ? [parsed.data.communicationReview]
                    : [],
                ),
              ...(await stopControlsOf(scope, input.row.conversationId)),
            ].find(
              (review) =>
                review.reviewRevision === input.contact.revision && review.previousControl !== 'human',
            )
          : undefined;

      if (blocked)
        await setConversationControl(scope, {
          conversationId: input.row.conversationId,
          control: 'human',
          by: actor,
          at: deps.now(),
        });
      const reviewControl = await conversationControl(scope, input.row.conversationId);
      const from = {
        previousControl: inherited?.previousControl ?? input.contact.control,
        previousRevision: inherited?.previousRevision ?? input.contact.revision,
        reviewRevision: reviewControl.revision,
      };
      if (blocked && !failed) taken = from;
      // A sure stop is honoured with no card, unless it also asks us to delete their data.
      if (failed || review || erasure)
        await raiseCommunicationRecovery(scope, {
          conversationId: input.row.conversationId,
          jobId: input.row.jobId,
          sourceId: `confirm_opt_out:${turnId}`,
          turnId,
          failureKind: 'unresolved_hold',
          by: actor,
          at: deps.now(),
          communicationReview: {
            requiresConfirmation: !confident,
            sourceTurnIds: [turnId],
            // A refusal of reminders never holds anything (`communicationBlocks`), so no review proposes one.
            proposedKind: read.verdict?.kind === 'marketing_only' ? null : (read.verdict?.kind ?? null),
            confidence: read.verdict?.confidence ?? null,
            threshold: deps.threshold,
            previousControl: from.previousControl,
            previousRevision: from.previousRevision,
            reviewRevision: from.reviewRevision,
          },
        });
    }
    await recordAgentDecision(scope, {
      turnId,
      agent: 'router',
      action: 'communication.classified',
      autonomy: 'auto',
      arguments: {
        kind: read.verdict?.kind ?? 'unknown',
        confidence: read.verdict?.confidence ?? -1,
        threshold: deps.threshold,
        blocked,
        preferenceCurrent,
        exact: !!exact,
        ...(bareRefusal ? { bareRefusal: true } : {}),
        scopeAmendment: read.scopeAmendment === true,
        ...taken,
        ...(typeof read.call?.costPence === 'number' ? { costPence: read.call.costPence } : {}),
      },
      rationale: failed
        ? 'the reading failed, so the conversation is held for a person'
        : blocked
          ? 'a stop: honoured at once, all contact suppressed'
          : review
            ? 'an unsure stop that asks us to delete their data is put to Ben; the rest of the message is answered'
            : unsureStop
              ? 'an unsure stop: the desk asks about it once and answers the rest of the message'
              : quieter
                ? 'an unsure wish not to be rung is honoured as read'
                : bareRefusal
                  ? 'a bare NO REMINDERS: the refusal of quote reminders, recorded as a marketing-only opt-out'
                  : refusesReminders
                    ? 'a refusal of quote reminders, recorded as read as a marketing-only opt-out'
                    : 'communication classification accepted',
      idempotencyKey: `communication:${turnId}`,
      at: deps.now(),
    });
    await deps.reviewScope(scope, turnId);
    return blocked;
  });
}

export async function classifyInboundCommunication(
  ...args: Parameters<typeof classifySingleCommunication>
): Promise<boolean> {
  const [db, context, turnId, deps] = args;
  const pending = await withBusiness(db, context, async (scope) => {
    await deps.claim.assertCurrent(scope);
    const [source] = await scope.tx
      .select({ conversationId: schema.turns.conversationId })
      .from(schema.turns)
      .where(and(eq(schema.turns.businessId, scope.businessId), eq(schema.turns.id, turnId)));
    if (!source) return [];
    return scope.tx
      .select({ id: schema.turns.id })
      .from(schema.turns)
      .innerJoin(
        schema.events,
        and(
          eq(schema.events.businessId, schema.turns.businessId),
          eq(schema.events.subjectId, schema.turns.id),
          eq(schema.events.type, 'turn.recorded'),
        ),
      )
      .innerJoin(
        schema.eventOutbox,
        and(
          eq(schema.eventOutbox.businessId, schema.events.businessId),
          eq(schema.eventOutbox.eventId, schema.events.id),
        ),
      )
      .where(
        and(
          eq(schema.turns.businessId, scope.businessId),
          eq(schema.turns.conversationId, source.conversationId),
          eq(schema.turns.direction, 'inbound'),
          eq(schema.eventOutbox.topic, DESK_INBOUND_TOPIC),
          or(eq(schema.eventOutbox.status, 'pending'), eq(schema.turns.id, turnId)),
        ),
      )
      .orderBy(asc(schema.events.seq));
  });
  let blocked = false;
  for (const id of [...new Set(pending.length ? pending.map((row) => row.id) : [turnId])]) {
    if (await classifySingleCommunication(db, context, id, deps)) blocked = true;
  }
  return blocked;
}
