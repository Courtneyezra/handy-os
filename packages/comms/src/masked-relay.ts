/**
 * A handyman's masked number (TECHNICAL-DECISIONS 10; PRD requirement 18, non-negotiable 6): each
 * handyman has one of the business's numbers, and every customer of his sees that one. He reaches
 * them only from the app, which knows the job: its Call button and its messages leave from his
 * number. Nobody sees anyone's own number, and every call and text is on the job.
 *
 *   openJobMaskedSession   the job is placed with a handyman: its session opens on his number. A job
 *                          that had another handyman tells the customer, once, who has it now
 *   endJobMaskedSession    the job is over: the number keeps reaching him for `call.masked_grace_days`
 *   placeOnMaskedLine      who a text or a call to a number is from: a customer of his live job, the
 *                          handyman himself, or anyone else (the business's)
 *   relayMaskedTurn        a customer's text is on the job and he is told in his app, with a link,
 *                          never her words or her number; his own text to his number goes nowhere,
 *                          and he is told once, from it, to use the app
 *
 * A customer's call to his number is about her job with him: it rings him with a screen naming the
 * job, and nobody after him (`beginInboundCall`). A caller or a texter with no live job with
 * him reaches Ben. With two live jobs between them, the newest takes it and he is told so; Ben is
 * shown (`masked_job_unclear`) only if he has not answered her two working hours later. STOP to the number is the sender's own opt-out, recorded on their contact by
 * the inbound path, and is never passed on. WhatsApp stays on the business number: a handyman's
 * number carries calls and SMS only.
 *
 * Proved by masked-relay.test.ts and the V1 journey `customer-reaches-handyman-on-his-number`.
 */
import { systemActor, type Actor } from '@handy-os/contracts';
import {
  jobContactPartyId,
  enqueueJob,
  schema,
  withBusiness,
  type BusinessContext,
  type BusinessScope,
  type Database,
} from '@handy-os/db';
import { parsePhone } from '@handy-os/identity';
import { raiseException } from '@handy-os/desk';
import { CONTACT_HOURS } from '@handy-os/scheduling';
import { and, eq, gt, inArray, isNotNull, isNull, ne } from 'drizzle-orm';
import { loadCallSettings } from './call-settings';
import { customerContactHeld, lockContact } from './contact-lock';
import { sendMessage, type GateDeps, type SendResult } from './gate';
import { handymanOf, holdForHandyman } from './handyman-first';
import { appLink, notifyHandyman, type NoticeResult } from './handyman-notice';
import { customerInputSequence } from './inbound-currentness';
import { handymanOnLine, maskedNumberOf } from './masked-numbers';
import {
  endMaskedSession,
  lockMasking,
  maskedSessionForJob,
  maskedSessionsAt,
  openMaskedSession,
  type MaskedSession,
} from './masked-sessions';

const { assignments, jobs, maskedSessions, objectives, parties, partyIdentifiers, turns } = schema;

const RELAY: Actor = systemActor('masked_relay');

const notCurrent = () =>
  Object.assign(new Error('the masked notice is no longer current'), {
    name: 'MaskedNoticeNotCurrentError',
    code: 'stale_desk_input',
  });

/** The one line a handyman gets back when he texts his own masked number from his phone. */
export const USE_THE_APP_LINE =
  'Texts to your Handy number do not reach customers. Message them from the job in the app:';

/** What he hears when he rings his own masked number. */
export const USE_THE_APP_CALL_LINE = 'To ring a customer, use the Call button on the job in the Handy app.';

/**
 * Open the job's session on the number of the handyman it was placed with. Null when the business
 * has no pool (nothing is masked, and the gate refuses his SMS), or when he has not been given a
 * number: then the job is held for Ben (`masked_number_missing`). A job another handyman had before
 * tells its customer, once, who has it now, from the new handyman's number.
 */
export async function openJobMaskedSession(
  scope: BusinessScope,
  input: { jobId: string; contractorPartyId: string; by: Actor; openedAt?: Date },
  now: Date,
): Promise<MaskedSession | null> {
  await lockMasking(scope);
  const [job] = await scope.tx
    .select({ customerPartyId: jobContactPartyId })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, input.jobId)));
  if (!job) return null;
  if (!(await loadCallSettings(scope)).poolNumbers.length) return null;
  const number = await maskedNumberOf(scope, input.contractorPartyId);
  if (!number) {
    await raiseException(scope, {
      kind: 'held',
      reason: 'masked_number_missing',
      context: {},
      key: `masked_number:${input.jobId}:${input.contractorPartyId}`,
      jobId: input.jobId,
      by: input.by,
      at: now,
    });
    return null;
  }
  const session = await openMaskedSession(
    scope,
    {
      jobId: input.jobId,
      customerPartyId: job.customerPartyId,
      contractorPartyId: input.contractorPartyId,
      number,
      by: input.by,
      ...(input.openedAt ? { openedAt: input.openedAt } : {}),
    },
    now,
  );
  const [lead] = await scope.tx
    .select({ id: assignments.id })
    .from(assignments)
    .where(
      and(
        eq(assignments.businessId, scope.businessId),
        eq(assignments.jobId, input.jobId),
        eq(assignments.contractorPartyId, input.contractorPartyId),
        eq(assignments.role, 'lead'),
        isNull(assignments.releasedAt),
      ),
    );
  const [before] = await scope.tx
    .select({ id: assignments.id })
    .from(assignments)
    .where(
      and(
        eq(assignments.businessId, scope.businessId),
        eq(assignments.jobId, input.jobId),
        eq(assignments.role, 'lead'),
        ne(assignments.contractorPartyId, input.contractorPartyId),
        isNotNull(assignments.releasedAt),
      ),
    )
    .limit(1);
  if (session && lead && before)
    await enqueueJob(scope, {
      type: 'masked.reassigned',
      payload: { assignmentId: lead.id },
      dedupeKey: `masked.reassigned:${lead.id}`,
      runAt: now,
    });
  return session;
}

/** The job is over: its number reaches the handyman for the business's grace, then stops. */
export async function endJobMaskedSession(
  scope: BusinessScope,
  input: { jobId: string; by: Actor },
  now: Date,
): Promise<MaskedSession | null> {
  const { maskedGraceDays } = await loadCallSettings(scope);
  return endMaskedSession(scope, { ...input, graceDays: maskedGraceDays }, now);
}

export type MaskedLinePlace =
  /** The handyman, from his own phone, to his own number; his one live job, when he has one. */
  | { from: 'handyman'; contractorPartyId: string; jobId: string | null }
  /** A customer of his live job: the newest, and whether she has another with him on this number. */
  | { from: 'customer'; session: MaskedSession; unclear: boolean };

/**
 * Who a text or a call to a number is from, as far as masking goes. Null when the number is no
 * handyman's, or the sender is neither its handyman nor a customer with a live job with him: what
 * arrives is the business's, as for any of its numbers.
 */
export async function placeOnMaskedLine(
  scope: BusinessScope,
  input: { to: string; fromPartyId: string },
  now: Date,
): Promise<MaskedLinePlace | null> {
  const to = parsePhone(input.to);
  if (!to) return null;
  const handyman = await handymanOnLine(scope, to);
  if (!handyman) return null;
  if (handyman === input.fromPartyId) {
    const live = (
      await scope.tx
        .select({ jobId: maskedSessions.jobId, expiresAt: maskedSessions.expiresAt })
        .from(maskedSessions)
        .where(
          and(
            eq(maskedSessions.businessId, scope.businessId),
            eq(maskedSessions.contractorPartyId, handyman),
            eq(maskedSessions.poolNumber, to),
            eq(maskedSessions.state, 'open'),
          ),
        )
    ).filter((row) => !row.expiresAt || row.expiresAt.getTime() > now.getTime());
    return {
      from: 'handyman',
      contractorPartyId: handyman,
      jobId: live.length === 1 ? live[0]!.jobId : null,
    };
  }
  const sessions = (
    await maskedSessionsAt(scope, { number: to, customerPartyId: input.fromPartyId }, now)
  ).filter((session) => session.contractorPartyId === handyman);
  const [session] = sessions;
  return session ? { from: 'customer', session, unclear: sessions.length > 1 } : null;
}

/**
 * A customer's text to a handyman's number, sent while she has two live jobs with him: it is on the
 * newest, and it is his first (the founder's decision of 18 Nov 2026). His relay tells him it is on the newest of the two
 * (`message_filed`); Ben is shown (`masked_job_unclear`) only if he has not answered her two working
 * hours later (`maskedUnclearBackstop`), or at once when nobody holds the job.
 */
export async function holdUnclearMaskedTurn(
  scope: BusinessScope,
  input: { turnId: string; jobId: string; at: Date },
): Promise<void> {
  const handyman = await handymanOf(scope, input.jobId);
  if (!handyman) return raiseUnclear(scope, input);
  await holdForHandyman(
    scope,
    {
      jobId: input.jobId,
      contractorPartyId: handyman,
      reason: 'masked_job_unclear',
      subjectId: input.turnId,
      key: `masked_unclear:${input.turnId}`,
      clock: CONTACT_HOURS,
    },
    input.at,
  );
}

const raiseUnclear = async (scope: BusinessScope, input: { turnId: string; jobId: string; at: Date }) => {
  await raiseException(scope, {
    kind: 'held',
    reason: 'masked_job_unclear',
    context: {},
    key: `masked_unclear:${input.turnId}`,
    jobId: input.jobId,
    by: RELAY,
    at: input.at,
  });
};

/**
 * The backstop of a text put on the newest of two jobs: Ben is shown it unless something has gone
 * to the customer since (the handyman answered her). `raised` or `answered`.
 */
export async function maskedUnclearBackstop(
  scope: BusinessScope,
  input: { turnId: string; jobId: string },
  now: Date,
): Promise<'raised' | 'answered' | 'skipped'> {
  const [turn] = await scope.tx
    .select({ conversationId: turns.conversationId, occurredAt: turns.occurredAt })
    .from(turns)
    .where(and(eq(turns.businessId, scope.businessId), eq(turns.id, input.turnId)));
  if (!turn) return 'skipped';
  const [answer] = await scope.tx
    .select({ id: turns.id })
    .from(turns)
    .where(
      and(
        eq(turns.businessId, scope.businessId),
        eq(turns.conversationId, turn.conversationId),
        eq(turns.direction, 'outbound'),
        inArray(turns.status, ['sent', 'delivered']),
        gt(turns.occurredAt, turn.occurredAt),
      ),
    )
    .limit(1);
  if (answer) return 'answered';
  await raiseUnclear(scope, { ...input, at: now });
  return 'raised';
}

export type RelayOutcome =
  /** Her text: he was told it is waiting in his app. */
  | { outcome: 'notified'; send: NoticeResult }
  /** His own text: he was told, once, that texts reach customers only from the app. */
  | { outcome: 'redirected'; send: SendResult }
  /** Not a text to a handyman's number from one side of a live job, or Ben holds the customer. */
  | { outcome: 'skipped'; reason: 'not_a_masked_turn' | 'session_over' | 'contact_held' | 'not_current' };

/**
 * Follow a recorded text to a handyman's masked number. Hers is already on the job: he is told it is
 * waiting, with a link to the job's messages in his app (`customer_message`), never her words or her
 * number. His own, from his phone, reaches nobody: he is told once, from his number, to use the app,
 * with a link to the job (or his work, with more than one). Keyed on the turn: done once.
 */
export async function relayMaskedTurn(
  db: Database,
  context: BusinessContext,
  turnId: string,
  deps: Omit<GateDeps, 'providers'> & { providers: GateDeps['providers'] | null },
): Promise<RelayOutcome> {
  const now = (deps.now ?? (() => new Date()))();
  const found = await withBusiness(db, context, async (scope) => {
    const [turn] = await scope.tx
      .select({
        jobId: turns.jobId,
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
    if (!turn || turn.direction !== 'inbound' || turn.channel !== 'sms')
      return { kind: 'skip' as const, reason: 'not_a_masked_turn' as const };
    const own = await maskedNumberOf(scope, turn.partyId);
    if (own && (await handymanOnLine(scope, own)) === turn.partyId) {
      const link = await appLink(scope, turn.jobId ? `/jobs/${turn.jobId}/messages` : '/work');
      return { kind: 'redirect' as const, contractorPartyId: turn.partyId, jobId: turn.jobId, link };
    }
    if (!turn.jobId) return { kind: 'skip' as const, reason: 'not_a_masked_turn' as const };
    const session = await maskedSessionForJob(scope, turn.jobId, now);
    if (!session || session.customerPartyId !== turn.partyId)
      return { kind: 'skip' as const, reason: 'session_over' as const };
    if (await customerContactHeld(scope, session.jobId))
      return { kind: 'skip' as const, reason: 'contact_held' as const };
    // With two live jobs with him on this number, it is on the newest: he is told so (the founder's decision of 18 Nov 2026).
    const unclear =
      (
        await maskedSessionsAt(scope, { number: session.poolNumber, customerPartyId: turn.partyId }, now)
      ).filter((other) => other.contractorPartyId === session.contractorPartyId).length > 1;
    return { kind: 'notify' as const, session, unclear };
  });
  if (found.kind === 'skip') return { outcome: 'skipped', reason: found.reason };
  if (found.kind === 'notify') {
    try {
      return {
        outcome: 'notified',
        send: await notifyHandyman(
          db,
          context,
          {
            jobId: found.session.jobId,
            contractorPartyId: found.session.contractorPartyId,
            kind: found.unclear ? 'message_filed' : 'customer_message',
            idempotencyKey: `masked.relay:${turnId}`,
          },
          {
            ...deps,
            assertCurrent: async (scope) => {
              await deps.assertCurrent?.(scope);
              const held = await customerContactHeld(scope, found.session.jobId);
              const session = await maskedSessionForJob(
                scope,
                found.session.jobId,
                (deps.now ?? (() => new Date()))(),
              );
              const [lead] = await scope.tx
                .select({ id: assignments.id })
                .from(assignments)
                .where(
                  and(
                    eq(assignments.businessId, scope.businessId),
                    eq(assignments.jobId, found.session.jobId),
                    eq(assignments.contractorPartyId, found.session.contractorPartyId),
                    eq(assignments.role, 'lead'),
                    isNull(assignments.releasedAt),
                  ),
                );
              if (
                held ||
                !lead ||
                !session ||
                session.contractorPartyId !== found.session.contractorPartyId ||
                session.customerPartyId !== found.session.customerPartyId ||
                session.poolNumber !== found.session.poolNumber ||
                (await handymanOnLine(scope, found.session.poolNumber)) !== found.session.contractorPartyId
              )
                throw notCurrent();
            },
          },
        ),
      };
    } catch (error) {
      if (error instanceof Error && error.name === 'MaskedNoticeNotCurrentError')
        return { outcome: 'skipped', reason: 'not_current' };
      throw error;
    }
  }
  if (!deps.providers) throw new Error('masked.relay has no channel providers');
  const send = await sendMessage(
    db,
    context,
    {
      sender: 'system.masked_relay',
      approver: RELAY,
      toPartyId: found.contractorPartyId,
      channel: 'sms',
      body: `${USE_THE_APP_LINE} ${found.link}`,
      ...(found.jobId ? { jobId: found.jobId } : {}),
      idempotencyKey: `masked.relay:${turnId}`,
    },
    { ...deps, providers: deps.providers },
  );
  return { outcome: 'redirected', send };
}

/**
 * The job's new handyman has it now: tell its customer once, by SMS from his number, so the next
 * text or call she makes about it reaches him. Nothing is sent once he no longer holds it.
 */
export async function tellCustomerOfNewHandyman(
  db: Database,
  context: BusinessContext,
  assignmentId: string,
  deps: GateDeps,
): Promise<SendResult | { outcome: 'skipped'; reason: 'not_current' }> {
  const now = (deps.now ?? (() => new Date()))();
  const found = await withBusiness(db, context, async (scope) => {
    const [lead] = await scope.tx
      .select({
        jobId: assignments.jobId,
        contractorPartyId: assignments.contractorPartyId,
        name: parties.displayName,
        title: objectives.title,
      })
      .from(assignments)
      .innerJoin(
        parties,
        and(eq(parties.businessId, assignments.businessId), eq(parties.id, assignments.contractorPartyId)),
      )
      .innerJoin(jobs, and(eq(jobs.businessId, assignments.businessId), eq(jobs.id, assignments.jobId)))
      .innerJoin(
        objectives,
        and(eq(objectives.businessId, jobs.businessId), eq(objectives.id, jobs.objectiveId)),
      )
      .where(
        and(
          eq(assignments.businessId, scope.businessId),
          eq(assignments.id, assignmentId),
          eq(assignments.role, 'lead'),
          isNull(assignments.releasedAt),
        ),
      );
    if (!lead) return null;
    const session = await maskedSessionForJob(scope, lead.jobId, now);
    if (!session || session.contractorPartyId !== lead.contractorPartyId) return null;
    const first = lead.name.trim().split(/\s+/)[0] || 'Your new handyman';
    return {
      session,
      body: handoverLine(first, lead.title),
      preparedThrough: await customerInputSequence(scope, session.customerPartyId),
    };
  });
  if (!found) return { outcome: 'skipped', reason: 'not_current' };
  try {
    return await sendMessage(
      db,
      context,
      {
        sender: 'system.masked_handover',
        preparedThrough: found.preparedThrough,
        approver: systemActor('masked_handover'),
        toPartyId: found.session.customerPartyId,
        channel: 'sms',
        body: found.body,
        jobId: found.session.jobId,
        idempotencyKey: `masked.reassigned:${assignmentId}`,
      },
      {
        ...deps,
        assertCurrent: async (scope) => {
          await lockContact(scope, found.session.customerPartyId, found.session.jobId);
          await deps.assertCurrent?.(scope);
          const [lead] = await scope.tx
            .select({ id: assignments.id })
            .from(assignments)
            .where(
              and(
                eq(assignments.businessId, scope.businessId),
                eq(assignments.id, assignmentId),
                eq(assignments.jobId, found.session.jobId),
                eq(assignments.contractorPartyId, found.session.contractorPartyId),
                eq(assignments.role, 'lead'),
                isNull(assignments.releasedAt),
              ),
            );
          const session = await maskedSessionForJob(
            scope,
            found.session.jobId,
            (deps.now ?? (() => new Date()))(),
          );
          if (
            !lead ||
            !session ||
            session.contractorPartyId !== found.session.contractorPartyId ||
            session.customerPartyId !== found.session.customerPartyId ||
            session.poolNumber !== found.session.poolNumber
          )
            throw notCurrent();
        },
      },
    );
  } catch (error) {
    if (error instanceof Error && error.name === 'MaskedNoticeNotCurrentError')
      return { outcome: 'skipped', reason: 'not_current' };
    throw error;
  }
}

/** "Your job (Fix the tap) is now with Sam, who will be in touch. This is his number for it." */
export function handoverLine(name: string, title: string | null): string {
  const job = title?.trim() ? `Your job (${title.trim()})` : 'Your job';
  return `${job} is now with ${name}, who will be in touch. This is his number for it.`;
}
