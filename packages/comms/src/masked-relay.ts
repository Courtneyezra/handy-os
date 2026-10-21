/**
 * The masked relay (TECHNICAL-DECISIONS 10; PRD requirement 18, non-negotiable 6): a job's customer
 * and its handyman reach each other through the job's pool number, and neither sees the other's own.
 *
 *   openJobMaskedSession   the job is placed with a handyman: its session opens on the number the
 *                          customer was already shown for it, when that is free for both of them
 *   endJobMaskedSession    the job is over: the number keeps relaying for `call.masked_grace_days`
 *   relayMaskedTurn        a text to the number from one side goes to the other from the same number,
 *                          through the one gate, and both turns are on the job
 *   beginMaskedCall        a call to the number from one side rings the other, showing the number,
 *                          recorded on the job, both sides told it is recorded
 *
 * A text or a call to a pool number from anyone who is not in a live session on it is the business's,
 * as before (`isOwnAddress`): nothing is relayed. STOP to the number is the sender's own opt-out,
 * recorded on their contact by the inbound path, and is never passed on.
 *
 * Proved by masked-relay.test.ts and the V1 journey `masked-call-and-message-land-on-the-case`.
 */
import { randomUUID } from 'node:crypto';
import { partyActor, systemActor, type Actor } from '@handy-os/contracts';
import {
  appendEvent,
  schema,
  withBusiness,
  type BusinessContext,
  type BusinessScope,
  type Database,
} from '@handy-os/db';
import {
  addressesOfParty,
  findPartyByAddress,
  optOutBarring,
  parsePhone,
  partyArrivedFrom,
} from '@handy-os/identity';
import { raiseException } from '@handy-os/desk';
import { and, eq } from 'drizzle-orm';
import { loadCallSettings } from './call-settings';
import { REFUSED_LINE, emptyTwiml, sayThenHangup, sayTwiml, xmlEscape } from './call-twiml';
import { sendMessage, type GateDeps, type SendResult } from './gate';
import { recordInboundTurn } from './inbound';
import {
  endMaskedSession,
  maskedSessionAt,
  maskedSessionForJob,
  NoPoolNumberError,
  openMaskedSession,
  type MaskedSession,
} from './masked-sessions';
import { poolLineOf } from './pool-lines';

const { calls, jobs, partyIdentifiers, turns } = schema;

const RELAY: Actor = systemActor('masked_relay');
/** How long the other side's phone rings before a masked call gives up. */
export const MASKED_RING_SECONDS = 30;

/**
 * Open the job's session with the handyman it was placed with. Null when the pool is empty (nothing
 * is masked, and the gate refuses his SMS), or when every number is already in use by one of them:
 * then the job is held for Ben (`masked_pool_full`), because the pool is smaller than the live jobs
 * one person has, and a reply to the job's number reaches the business, not the other side.
 */
export async function openJobMaskedSession(
  scope: BusinessScope,
  input: { jobId: string; contractorPartyId: string; by: Actor },
  now: Date,
): Promise<MaskedSession | null> {
  const [job] = await scope.tx
    .select({ customerPartyId: jobs.customerPartyId })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, input.jobId)));
  if (!job) return null;
  const { poolNumbers } = await loadCallSettings(scope);
  try {
    return await openMaskedSession(
      scope,
      {
        jobId: input.jobId,
        customerPartyId: job.customerPartyId,
        contractorPartyId: input.contractorPartyId,
        pool: poolNumbers,
        preferred: poolLineOf(poolNumbers, input.jobId),
        by: input.by,
      },
      now,
    );
  } catch (error) {
    if (!(error instanceof NoPoolNumberError)) throw error;
    // Every number is already one of theirs: the pool is too small for the live jobs. Ben is told.
    await raiseException(scope, {
      kind: 'held',
      reason: 'masked_pool_full',
      context: {},
      key: `masked_pool:${input.jobId}`,
      jobId: input.jobId,
      by: input.by,
      at: now,
    });
    return null;
  }
}

/** The job is over: its number relays for the business's grace, then stops. */
export async function endJobMaskedSession(
  scope: BusinessScope,
  input: { jobId: string; by: Actor },
  now: Date,
): Promise<MaskedSession | null> {
  const { maskedGraceDays } = await loadCallSettings(scope);
  return endMaskedSession(scope, { ...input, graceDays: maskedGraceDays }, now);
}

export type RelayOutcome =
  | { outcome: 'relayed'; to: 'customer' | 'handyman'; send: SendResult }
  /** Not a text to a live session's number from one side of it, or nothing to pass on. */
  | { outcome: 'skipped'; reason: 'not_a_masked_turn' | 'session_over' };

/**
 * Pass a recorded text to a job's masked number on to the other side. The handyman's words go to the
 * customer as his own message (`contractor.message`); the customer's go to his phone as a relay
 * (`system.masked_relay`). Both leave from the job's number through the gate, which also refuses
 * words that carry anyone's own number or email. The send is keyed on the turn: relayed once.
 */
export async function relayMaskedTurn(
  db: Database,
  context: BusinessContext,
  turnId: string,
  deps: GateDeps,
): Promise<RelayOutcome> {
  const now = (deps.now ?? (() => new Date()))();
  const found = await withBusiness(db, context, async (scope) => {
    const [turn] = await scope.tx
      .select({
        jobId: turns.jobId,
        body: turns.body,
        channel: turns.channel,
        direction: turns.direction,
        partyId: partyIdentifiers.partyId,
      })
      .from(turns)
      .innerJoin(
        partyIdentifiers,
        and(
          eq(partyIdentifiers.businessId, turns.businessId),
          eq(partyIdentifiers.id, turns.partyIdentifierId),
        ),
      )
      .where(and(eq(turns.businessId, scope.businessId), eq(turns.id, turnId)));
    if (!turn?.jobId || turn.direction !== 'inbound' || turn.channel !== 'sms' || !turn.body.trim())
      return { relay: false as const, reason: 'not_a_masked_turn' as const };
    const session = await maskedSessionForJob(scope, turn.jobId, now);
    if (!session || (session.customerPartyId !== turn.partyId && session.contractorPartyId !== turn.partyId))
      return { relay: false as const, reason: 'session_over' as const };
    return { relay: true as const, turn, session };
  });
  if (!found.relay) return { outcome: 'skipped', reason: found.reason };
  const { turn, session } = found;
  const fromHandyman = turn.partyId === session.contractorPartyId;
  const send = await sendMessage(
    db,
    context,
    fromHandyman
      ? {
          sender: 'contractor.message',
          approver: partyActor(turn.partyId),
          toPartyId: session.customerPartyId,
          channel: 'sms',
          body: turn.body,
          jobId: session.jobId,
          idempotencyKey: `masked.relay:${turnId}`,
        }
      : {
          sender: 'system.masked_relay',
          approver: RELAY,
          toPartyId: session.contractorPartyId,
          channel: 'sms',
          body: turn.body,
          jobId: session.jobId,
          idempotencyKey: `masked.relay:${turnId}`,
        },
    deps,
  );
  return { outcome: 'relayed', to: fromHandyman ? 'customer' : 'handyman', send };
}

export interface MaskedCallInput {
  callSid: string;
  from: string;
  to: string;
}

/**
 * A call to a pool number. From one side of a live session on it, the other side is rung from the
 * same number, and the call is put on the job: a turn on the caller's conversation and a call row
 * the provider's later reports move on. Null when the caller is in no live session on the number:
 * the call is the business's (the call bridge's inbound ladder).
 */
export async function beginMaskedCall(
  scope: BusinessScope,
  input: MaskedCallInput,
  deps: { publicBaseUrl: string; now: Date; dialAllowed?: (phone: string) => boolean },
): Promise<string | null> {
  const from = parsePhone(input.from);
  const to = parsePhone(input.to);
  if (!from || !to || !input.callSid) return null;
  const caller = await findPartyByAddress(scope, { kind: 'phone_e164', value: from });
  if (!caller) return null;
  const initial = await maskedSessionAt(scope, { poolNumber: to, fromPartyId: caller.partyId }, deps.now);
  if (!initial) return null;
  await scope.tx
    .select({ id: jobs.id })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, initial.jobId)))
    .for('no key update');
  const session = await maskedSessionAt(scope, { poolNumber: to, fromPartyId: caller.partyId }, deps.now);
  if (!session || session.id !== initial.id) return null;
  const settings = await loadCallSettings(scope);
  const otherPartyId = session.from === 'customer' ? session.contractorPartyId : session.customerPartyId;
  const other = (await addressesOfParty(scope, otherPartyId)).find((a) => a.kind === 'phone_e164')?.value;

  const [known] = await scope.tx
    .select({ id: calls.id })
    .from(calls)
    .where(and(eq(calls.businessId, scope.businessId), eq(calls.providerCallId, input.callSid)));
  if (!known) {
    const arrived = await partyArrivedFrom(scope, {
      address: { kind: 'phone_e164', value: from },
      channel: 'call',
      createdFrom: 'call',
      at: deps.now,
      by: RELAY,
    });
    const turn = await recordInboundTurn(scope, {
      from: arrived,
      channel: 'call',
      body: '',
      deliveryId: input.callSid,
      at: deps.now,
      jobId: session.jobId,
    });
    const callId = randomUUID();
    await scope.tx.insert(calls).values({
      id: callId,
      businessId: scope.businessId,
      providerCallId: input.callSid,
      direction: 'inbound',
      status: 'ringing',
      partyId: arrived.partyId,
      conversationId: turn.conversationId,
      turnId: turn.turnId,
      occurredAt: deps.now,
    });
    await appendEvent(scope, {
      type: 'call.recorded',
      actor: RELAY,
      subjectId: callId,
      payload: { direction: 'inbound', status: 'ringing' },
      idempotencyKey: `call.recorded:${input.callSid}`,
      occurredAt: deps.now,
      channel: 'call',
      partyId: arrived.partyId,
      jobId: session.jobId,
    });
  }

  // A handyman does not ring a customer who has asked not to be contacted; nobody rings a number
  // the deployment may not dial.
  if (
    !settings.enabled ||
    !other ||
    (deps.dialAllowed && !deps.dialAllowed(other)) ||
    (session.from === 'handyman' && (await optOutBarring(scope, otherPartyId, 'service_reply')))
  )
    return sayThenHangup(settings.voice, REFUSED_LINE);

  const base = deps.publicBaseUrl.replace(/\/+$/, '');
  const root = `${base}/webhooks/twilio/${scope.businessId}`;
  const notice = settings.recording
    ? `<Say voice="${xmlEscape(settings.voice)}">${xmlEscape(settings.recordingNotice)}</Say>`
    : '';
  const record = settings.recording
    ? ` record="record-from-answer-dual" recordingStatusCallback="${xmlEscape(`${root}/recording-status`)}" recordingStatusCallbackEvent="completed" recordingStatusCallbackMethod="POST"`
    : '';
  const answered = settings.recording ? ` url="${xmlEscape(`${root}/masked-notice`)}" method="POST"` : '';
  return (
    `<?xml version="1.0" encoding="UTF-8"?><Response>${notice}` +
    `<Dial callerId="${xmlEscape(session.poolNumber)}" timeout="${MASKED_RING_SECONDS}" ringTone="uk"${record}>` +
    `<Number${answered}>${xmlEscape(other)}</Number>` +
    `</Dial></Response>`
  );
}

/** What the answering side of a masked call hears before the two are joined: the recording notice. */
export async function maskedCallNotice(db: Database, context: BusinessContext): Promise<string> {
  return withBusiness(db, context, async (scope) => {
    const settings = await loadCallSettings(scope);
    return settings.recording ? sayTwiml(settings.voice, settings.recordingNotice) : emptyTwiml();
  });
}
