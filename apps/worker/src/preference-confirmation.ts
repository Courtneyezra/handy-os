import { and, eq, inArray } from 'drizzle-orm';
import {
  conversationControl,
  conversationOf,
  sendMessage,
  sendResultOf,
  type GateDeps,
  type SendResult,
} from '@handy-os/comms';
import { withBusiness, schema, type BusinessScope, type Database } from '@handy-os/db';
import {
  canonical,
  open,
  openCaseFilesOf,
  render,
  runGuards,
  recordAgentDecision,
  raiseCommunicationRecovery,
  type FixedLine,
  type ReplyChannel,
  turnWords,
} from '@handy-os/desk';
import { PREFERENCE_CONFIRMATIONS, systemActor } from '@handy-os/contracts';
import { contactInputGuard, StaleDeskInputError } from './desk-currentness';
import { LostQueueClaimError } from './claim';
import type { QueueWork } from './queue';

export const PREFERENCE_CONFIRMATION = PREFERENCE_CONFIRMATIONS.call_only;

export async function confirmPreference(
  db: Database,
  work: QueueWork<'communication.confirm_preference'>,
  now: Date,
  deps: { gate: GateDeps },
) {
  if (!work.claim) throw new LostQueueClaimError();
  const claim = work.claim;
  const context = { businessId: work.businessId };
  const { consentId, turnId, contactRevision, jobId, scopeVersion } = work.payload;
  const key = `communication_preference:${consentId}`;
  const resultKey = `agent.decided:${key}`;
  const input = await withBusiness(db, context, async (scope) => {
    await claim.assertCurrent(scope);
    const [done] = await scope.tx
      .select({ id: schema.events.id })
      .from(schema.events)
      .where(
        and(eq(schema.events.businessId, scope.businessId), eq(schema.events.idempotencyKey, resultKey)),
      );
    if (done) return null;
    const [source] = await scope.tx
      .select({
        turn: schema.turns,
        consentKind: schema.consents.kind,
        consentScope: schema.consents.scope,
        address: schema.partyIdentifiers.value,
        partyId: schema.partyIdentifiers.partyId,
      })
      .from(schema.turns)
      .innerJoin(
        schema.partyIdentifiers,
        and(
          eq(schema.partyIdentifiers.businessId, schema.turns.businessId),
          eq(schema.partyIdentifiers.id, schema.turns.partyIdentifierId),
        ),
      )
      .innerJoin(
        schema.consents,
        and(
          eq(schema.consents.businessId, schema.turns.businessId),
          eq(schema.consents.id, consentId),
          eq(schema.consents.recordedFromTurnId, schema.turns.id),
          inArray(schema.consents.scope, ['call', 'all']),
        ),
      )
      .where(and(eq(schema.turns.businessId, scope.businessId), eq(schema.turns.id, turnId)));
    if (!source) throw new Error('preference confirmation source is missing');
    // A channel preference given in answer to the call offer was already answered by the lead's own
    // reply ("No worries, text is fine"); a second, fixed line after a polite no reads oddly.
    const answeredOffer =
      source.consentScope === 'call' &&
      (await openCaseFilesOf(scope, source.partyId, true)).some(
        ({ file, conversationId }) =>
          file.callOffer &&
          conversationId === source.turn.conversationId &&
          Date.parse(file.callOffer.offeredAt) < source.turn.occurredAt.getTime(),
      );
    // "Calls are allowed again" is true only of calls that were stopped: a first call request
    // ("Could someone ring me?") had nothing to lift (the live sweep, 26 Oct 2026: s020, s051).
    const [stopped] =
      source.consentKind === 'consent' && source.consentScope === 'call'
        ? await scope.tx
            .select({ id: schema.consents.id })
            .from(schema.consents)
            .innerJoin(
              schema.partyIdentifiers,
              and(
                eq(schema.partyIdentifiers.businessId, schema.consents.businessId),
                eq(schema.partyIdentifiers.id, schema.consents.partyIdentifierId),
              ),
            )
            .where(
              and(
                eq(schema.consents.businessId, scope.businessId),
                eq(schema.partyIdentifiers.partyId, source.partyId),
                eq(schema.consents.kind, 'opt_out'),
                eq(schema.consents.scope, 'call'),
              ),
            )
            .limit(1)
        : [{ id: consentId }];
    return {
      ...source,
      answeredOffer,
      neverStopped: !stopped,
      jobId: source.turn.jobId ?? jobId ?? (await conversationOf(scope, source.partyId))?.jobId ?? null,
      prior: await sendResultOf(scope, key),
      contact: await conversationControl(scope, source.turn.conversationId),
    };
  });
  if (!input) return;
  // A stop's one line (Q15) goes though the stop itself handed the conversation to a person and
  // moved its contact revision; a channel preference waits on both, as before.
  const stop = input.consentScope === 'all' && input.consentKind === 'opt_out';
  const finish = async (outcome: string, reason: string, receiptId?: string) =>
    withBusiness(db, context, async (scope) => {
      await claim.assertCurrent(scope);
      const [done] = await scope.tx
        .select({ id: schema.events.id })
        .from(schema.events)
        .where(
          and(eq(schema.events.businessId, scope.businessId), eq(schema.events.idempotencyKey, resultKey)),
        );
      if (done) return;
      await recordAgentDecision(scope, {
        turnId,
        agent: 'router',
        action: 'communication.confirmation',
        arguments: { consentId, outcome, reason, ...(receiptId ? { receiptTurnId: receiptId } : {}) },
        rationale: `Preference confirmation: ${outcome}; ${reason}`,
        autonomy: 'auto',
        idempotencyKey: key,
        at: now,
      });
      // A channel preference's line that could not go is a decision, not a card: nothing failed that
      // the customer can see. A stop's line, and a delivery that may have half gone, still reach Ben.
      const delivery = outcome === 'unknown' || outcome === 'pending' || outcome === 'failed';
      if (outcome !== 'sent' && outcome !== 'skipped' && (stop || delivery))
        await raiseCommunicationRecovery(scope, {
          conversationId: input.turn.conversationId,
          jobId: input.jobId,
          sourceId: key,
          turnId,
          failureKind:
            outcome === 'unknown' || outcome === 'pending' ? 'delivery_unknown' : 'unresolved_hold',
          failureCode: reason,
          by: systemActor('desk-communication'),
          at: now,
        });
    });
  const receipt = (result: SendResult) =>
    finish(
      result.outcome,
      result.outcome === 'refused' ? result.reason : result.outcome,
      'turnId' in result ? result.turnId : undefined,
    );
  if (input.prior) return receipt(input.prior);
  if (input.answeredOffer) return finish('skipped', 'call_offer_answered');
  if (input.neverStopped) return finish('skipped', 'calls_never_stopped');
  const currentJobId = input.jobId;
  const guard = stop
    ? (scope: BusinessScope) => claim.assertCurrent(scope)
    : contactInputGuard(
        claim,
        {
          partyId: input.partyId,
          conversationId: input.turn.conversationId,
          jobId: currentJobId,
          seen: [turnId],
          contactRevision,
        },
        true,
      );
  const assertCurrent = async (scope: BusinessScope) => {
    await guard(scope);
    if (!stop && currentJobId && scopeVersion !== null) {
      const [job] = await scope.tx
        .select({ scopeVersion: schema.jobs.scopeVersion })
        .from(schema.jobs)
        .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, currentJobId)));
      if (job?.scopeVersion !== scopeVersion) throw new StaleDeskInputError();
    }
  };
  try {
    await withBusiness(db, context, assertCurrent);
    if (input.contact.control === 'human' && !stop)
      return finish('blocked', `${input.contact.control}_control`);
    const channel = input.turn.channel as ReplyChannel;
    const address = canonical(input.address);
    if (!address || !['whatsapp', 'sms', 'email'].includes(channel))
      return finish('blocked', 'unsupported_source');
    const opened = open(
      {
        identity: {
          ok: true,
          personId: input.partyId,
          customerId: null,
          role: 'new_person',
          isNew: false,
          canonical: address,
          propertyId: null,
          landlordId: null,
          name: null,
        },
        channel,
        address: input.address,
        firstTurn: {
          at: input.turn.occurredAt.toISOString(),
          channel,
          kind: 'text',
          body: turnWords(input.turn),
          media: [],
        },
      },
      { now: () => now },
    );
    if (!opened.ok) return finish('blocked', 'source_not_opened');
    const file = opened.value;
    const turn = file.turns[0]!;
    turn.id = turnId;
    const party = file.parties[0]!;
    party.prefersText = input.consentKind === 'opt_out' && !stop;
    const line: FixedLine = {
      kind: 'communication_preference',
      text: stop
        ? PREFERENCE_CONFIRMATIONS.all_contact
        : input.consentKind === 'opt_out'
          ? PREFERENCE_CONFIRMATIONS.call_only
          : PREFERENCE_CONFIRMATIONS.calls_allowed,
      kbId: null,
    };
    // The line goes as written with no model asked, a stop's and a channel preference's alike: a
    // composer that had to return the fixed words exactly only ever added a way to fail.
    const guards = runGuards({
      file,
      party,
      turn,
      reply: line.text,
      factIds: [],
      kbIds: [],
      kbRows: [],
      fixedLines: [line],
      proposedSubject: null,
      liveQuoteRefs: new Set<string>(),
      composed: null,
      shape: null,
    });
    const rendered = render(channel, line.text, { name: null, asTyped: true });
    if (!guards.ok || !rendered.ok) return finish('blocked', 'confirmation_guard_failed');
    return receipt(
      await sendMessage(
        db,
        context,
        {
          sender: stop ? 'system.opt_out_confirmation' : 'system.preference_confirmation',
          preparedThrough: turnId,
          approver: systemActor(stop ? 'opt_out_confirmation' : 'preference_confirmation'),
          toPartyId: input.partyId,
          channel,
          body: rendered.bubbles.map((bubble) => bubble.text).join('\n---\n'),
          lines: [line],
          idempotencyKey: key,
          runId: key,
          ...(stop ? {} : { contactRevision }),
          ...(currentJobId ? { jobId: currentJobId } : {}),
        },
        { ...deps.gate, now: () => now, assertCurrent },
      ),
    );
  } catch (error) {
    if (error instanceof LostQueueClaimError) throw error;
    if (error instanceof StaleDeskInputError) return finish('blocked', 'stale_desk_input');
    throw error;
  }
}
