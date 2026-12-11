/**
 * An inbound call goes through the case router before it is put on a job (PRD.md requirement 1;
 * WORK-PACKAGES.md WP2, carried from WP1's known gaps). When the call starts nothing has been said,
 * so the bridge names a job only when the caller has exactly one open, or the one a handyman they
 * ring has accepted. Once the transcript is in, the router reads it against every case the caller
 * has open and records where it belongs with its confidence (`router.decided`):
 *
 *   one case, or content picks one   the call and its bridge go on that case's job
 *   a new job                        the call opens a new case, whatever else they have open
 *   several, and nothing says which  the call is held for Ben with the candidate jobs
 *   an escalation                    a complaint or legal call is Ben's first; a danger gets the safety line and a note
 *
 * A withheld number's call is nobody's case, so it is read only for an escalation: a complaint or legal
 * matter has the same card, beside the line Activity holds for the call, and a danger leaves a note
 * with no words, since there is no case file to hold them and no one to send the line to.
 *
 * Ben's card for an escalated call (`held:router_escalation:<turn>`; the founder's instruction of
 * 23 Nov 2026: a card only while the system has no next step of its own):
 *
 *   a reading below the confidence floor and nothing else   no card of its own. A call nothing
 *       places still has the which-job hold, its one card; a call that is placed goes on to the
 *       post-call reading (`handleCallTurn`), which reads the transcript itself and scopes it, sends
 *       the generic follow-up request, or raises its own fit card.
 *   a complaint or legal call the office answered   no card: Ben was on the call and
 *       heard it. The call is still not scoped by the desk.
 *   a complaint or legal call left on voicemail, or one their handyman took   the card, until the office is next
 *       connected with the customer for `call.min_talk_seconds` of talk (`clearCallCardsOnConnect`,
 *       judged when that call ends) or someone at the desk writes to them
 *       (`clearCallCardsOnPersonReply`), either of which picks the matter up.
 *   a safety reading, answered or not   no card: a note for Ben that holds nothing (`noteEmergency`),
 *       and the safety line inside the customer's open chat window, or with the which-job question
 *       when no one job fits. An urgent reading alone is answered as any other call.
 *
 * A call with no words (missed, nothing left on voicemail) is not read: there is nothing to read,
 * and it stays where the bridge put it. Ben's own outbound calls are placed from a case, so they are
 * not routed again.
 */
import {
  attributeTurnToJob,
  deskStartedJobsOf,
  holdForWhichJob,
  liveJobsOf,
  reconcileInboundCallCard,
  isSpamParty,
} from '@handy-os/comms';
import { appendEvent, schema, type BusinessScope } from '@handy-os/db';
import { raiseCallTask } from '@handy-os/scheduling';
import {
  NOT_A_CUSTOMER_ROLES,
  openCaseFilesOf,
  openWorkFilesOf,
  raiseException,
  raiseLeadFlag,
  recordFact,
  saveCaseFile,
  type Role,
  listOpenExceptions,
  releasedBurst,
  resolveException,
  tagReadAsSpam,
} from '@handy-os/desk';
import { emergencyNote, LEAD_FLAG_FACT } from '@handy-os/agents';
import type { Actor } from '@handy-os/contracts';
import { and, eq, like, sql } from 'drizzle-orm';
import {
  CASE_ROUTER,
  classifyBurst,
  openCasesOf,
  recordedRouting,
  type CaseRouterDeps,
  type RoutedBurst,
  asReleased,
  readAsSpam,
} from './case-routing';

const { bridgeCalls, partyIdentifiers, turns } = schema;

export type CallRouting =
  /** Not an inbound customer call with words on it: nothing was read. */
  | { kind: 'unrouted' }
  | { kind: 'skipped' }
  /** Where the call belongs. `jobId` null with `fresh`: a new case. */
  | { kind: 'case'; jobId: string | null; fresh: boolean }
  /** Ben decides: several cases fit, or the router escalated it. */
  | {
      kind: 'held';
      partyId: string;
      jobIds: string[];
      ask: boolean;
      /**
       * Ben answered a call the router escalated and it still names one case: the hold gives no card
       * (he heard it), so the intake must still send the post-call follow-up or raise a card.
       */
      followUp?: true;
      /** The danger the call reported: the question of which job it was about carries its safety line. */
      danger?: NonNullable<RoutedBurst['danger']>;
    };

export async function selectedCallJob(
  scope: BusinessScope,
  turnId: string,
  jobId: string | null,
): Promise<boolean> {
  if (!jobId) return false;
  const [selected] = await scope.tx
    .select({ id: schema.events.id })
    .from(schema.events)
    .where(
      and(
        eq(schema.events.businessId, scope.businessId),
        eq(schema.events.subjectId, turnId),
        eq(schema.events.type, 'turn.job_attributed'),
        eq(schema.events.jobId, jobId),
        like(schema.events.actor, 'party:%'),
      ),
    )
    .limit(1);
  return !!selected;
}

/**
 * What puts a router card in front of Ben, for a call or an ambiguous text: a complaint or a legal
 * matter. A reported danger gets the safety line and a note, a reading below the confidence floor
 * is no card, and urgency alone is answered as any other message.
 */
export const forBen = <T extends string>(escalations: readonly T[]) =>
  escalations.filter((e) => e === 'complaint' || e === 'legal');

/**
 * Ben's note for an emergency: its words go on a case file of the conversation, once per turn and
 * wording because a turn is routed and retried more than once, and the card itself holds nothing a
 * person wrote. The writer of the note for calls and for a customer's which-job text; the lead
 * agent's own emergency turn writes the same words (`emergencyNote`) for a text placed on a job.
 */
export async function noteEmergency(
  scope: BusinessScope,
  input: {
    partyId: string | null;
    conversationId: string;
    turnId: string;
    words: string;
    by: Actor;
    at: Date;
  },
): Promise<void> {
  const about = input.partyId
    ? (await openCaseFilesOf(scope, input.partyId, true)).find(
        // A landlord's account conversation is no piece of work: a call is never about it.
        (held) => held.conversationId === input.conversationId && !held.file.landlordAccount,
      )
    : undefined;
  if (
    about &&
    !about.file.facts.some(
      (fact) =>
        fact.key === LEAD_FLAG_FACT &&
        fact.value === input.words &&
        fact.source.kind === 'thread' &&
        fact.source.turnId === input.turnId,
    )
  ) {
    const kept = recordFact(
      about.file,
      {
        key: LEAD_FLAG_FACT,
        value: input.words,
        source: { kind: 'thread', turnId: input.turnId },
        by: input.by,
      },
      { now: () => input.at },
    );
    if (!kept.ok) throw new Error(`the emergency's note was not kept: ${kept.reason}`);
    await saveCaseFile(scope, about, { by: input.by, now: input.at });
  }
  await raiseLeadFlag(scope, {
    turnId: input.turnId,
    conversationId: input.conversationId,
    jobId: null,
    by: input.by,
    at: input.at,
  });
}

/** The note a call's routing leaves for a reported danger; the step that knows what reached the customer adds its own. */
const noteCallDanger = (
  scope: BusinessScope,
  input: { partyId: string | null; conversationId: string; turnId: string; danger: string; at: Date },
) =>
  noteEmergency(scope, {
    partyId: input.partyId,
    conversationId: input.conversationId,
    turnId: input.turnId,
    words: emergencyNote(input.danger, ': reported on a call'),
    by: CASE_ROUTER,
    at: input.at,
  });

/** Whether the office took this inbound call itself: its bridge went from ringing the office to connected. */
async function officeAnswered(scope: BusinessScope, bridgeId: string): Promise<boolean> {
  const [answered] = await scope.tx
    .select({ id: schema.events.id })
    .from(schema.events)
    .where(
      and(
        eq(schema.events.businessId, scope.businessId),
        eq(schema.events.subjectId, bridgeId),
        eq(schema.events.type, 'bridge.advanced'),
        sql`${schema.events.payload}->>'from' = 'ringing_business'`,
        sql`${schema.events.payload}->>'to' = 'connected'`,
      ),
    )
    .limit(1);
  return !!answered;
}

export async function routeCallTurn(
  scope: BusinessScope,
  turnId: string,
  router: CaseRouterDeps,
  roleOf: (partyId: string) => Promise<Role>,
  now: Date,
): Promise<CallRouting> {
  const [row] = await scope.tx
    .select({
      id: turns.id,
      channel: turns.channel,
      direction: turns.direction,
      body: turns.body,
      jobId: turns.jobId,
      conversationId: turns.conversationId,
      partyId: partyIdentifiers.partyId,
    })
    .from(turns)
    .leftJoin(
      partyIdentifiers,
      and(
        eq(partyIdentifiers.businessId, turns.businessId),
        eq(partyIdentifiers.id, turns.partyIdentifierId),
      ),
    )
    .where(and(eq(turns.businessId, scope.businessId), eq(turns.id, turnId)));
  if (!row || row.channel !== 'call' || row.direction !== 'inbound' || !row.body.trim())
    return { kind: 'unrouted' };
  const [bridge] = await scope.tx
    .select()
    .from(bridgeCalls)
    .where(and(eq(bridgeCalls.businessId, scope.businessId), eq(bridgeCalls.turnId, turnId)))
    .for('update');
  if (!bridge || bridge.direction !== 'inbound') return { kind: 'unrouted' };
  if (!row.partyId) {
    const read = await classifyBurst(
      scope,
      {
        channel: 'call',
        text: row.body,
        mediaCount: 0,
        contact: { known: false, kind: 'unknown' },
        openCases: [],
        at: now,
      },
      turnId,
      router,
      now,
    );
    if (!read.prefiltered && forBen(read.escalations).length && !(await officeAnswered(scope, bridge.id)))
      await raiseRouterCard(scope, row, row.jobId, now);
    if (!read.prefiltered && read.danger)
      await noteCallDanger(scope, {
        partyId: null,
        conversationId: row.conversationId,
        turnId,
        danger: read.danger,
        at: now,
      });
    return { kind: 'unrouted' };
  }
  const partyId = row.partyId;
  if (NOT_A_CUSTOMER_ROLES.has(await roleOf(partyId))) {
    await reconcileInboundCallCard(scope, turnId, null, now);
    return { kind: 'skipped' };
  }
  if (await isSpamParty(scope, partyId)) return { kind: 'skipped' };
  const released = await releasedBurst(scope, turnId);

  // The call's turn is queued more than once (recorded, completed, transcribed): the first reading
  // puts the call on its case, and later passes take that decision as it stands.
  const decided = await recordedRouting(scope, turnId);
  if (decided?.attachment === 'ambiguous' && row.jobId && (await selectedCallJob(scope, turnId, row.jobId))) {
    if (bridge.jobId !== row.jobId) {
      await scope.tx
        .update(bridgeCalls)
        .set({ jobId: row.jobId, updatedAt: now })
        .where(and(eq(bridgeCalls.businessId, scope.businessId), eq(bridgeCalls.id, bridge.id)));
      await appendEvent(scope, {
        type: 'bridge.noted',
        actor: CASE_ROUTER,
        subjectId: bridge.id,
        payload: {},
        idempotencyKey: `bridge.noted:${bridge.id}:selected:${row.jobId}`,
        occurredAt: now,
        jobId: row.jobId,
      });
    }
    await reconcileInboundCallCard(scope, turnId, row.jobId, now);
    if (forBen(decided.escalations).length) return { kind: 'held', partyId, jobIds: [row.jobId], ask: false };
    return { kind: 'case', jobId: row.jobId, fresh: false };
  }
  const files = await openWorkFilesOf(scope, partyId);
  const live = await liveJobsOf(scope, partyId);
  const openCases = await openCasesOf(scope, files, [...live, ...(await deskStartedJobsOf(scope, partyId))]);
  const read = await classifyBurst(
    scope,
    {
      channel: 'call',
      text: row.body,
      mediaCount: 0,
      contact: { known: true, kind: 'customer' },
      openCases,
      at: now,
    },
    turnId,
    router,
    now,
  );
  const routed = released ? asReleased(read) : read;
  if (
    !released &&
    readAsSpam(routed) &&
    (await tagReadAsSpam(scope, { turnId, confidence: routed.confidence ?? 0, at: now }))
  ) {
    await closeSpamCallCards(scope, row.conversationId, now);
    return { kind: 'skipped' };
  }
  const jobId =
    routed.prefiltered || ['none', 'ambiguous', 'new'].includes(routed.attachment) || !routed.caseId
      ? null
      : jobOfRef(routed.caseId, files);
  await reconcileInboundCallCard(scope, turnId, jobId, now);
  if (!routed.prefiltered && routed.danger)
    await noteCallDanger(scope, {
      partyId,
      conversationId: row.conversationId,
      turnId,
      danger: routed.danger,
      at: now,
    });
  if (routed.prefiltered || routed.attachment === 'none') return { kind: 'skipped' };
  const candidates = openCases.map((c) => jobOfRef(c.ref, files)).filter((id): id is string => !!id);
  const escalated = forBen(routed.escalations).length > 0;
  if (routed.attachment === 'ambiguous' || escalated) {
    if (routed.attachment === 'ambiguous') {
      if (row.jobId) {
        await scope.tx
          .update(turns)
          .set({ jobId: null })
          .where(and(eq(turns.businessId, scope.businessId), eq(turns.id, turnId)));
        await appendEvent(scope, {
          type: 'turn.job_unattributed',
          subjectId: turnId,
          actor: CASE_ROUTER,
          payload: { jobId: row.jobId },
          idempotencyKey: `turn.job_unattributed:${turnId}:${row.jobId}`,
          occurredAt: now,
        });
      }
      if (bridge.jobId) {
        await scope.tx
          .update(bridgeCalls)
          .set({ jobId: null, contractorPartyId: null, updatedAt: now })
          .where(and(eq(bridgeCalls.businessId, scope.businessId), eq(bridgeCalls.id, bridge.id)));
        await appendEvent(scope, {
          type: 'bridge.noted',
          subjectId: bridge.id,
          actor: CASE_ROUTER,
          payload: {},
          idempotencyKey: `bridge.noted:${bridge.id}:unplaced:${bridge.jobId}`,
          occurredAt: now,
        });
      }
      await holdForWhichJob(scope, { turnIds: [turnId], jobIds: candidates, by: CASE_ROUTER });
    }
    // A call the office answered is one Ben heard himself: the card would tell him nothing.
    if (escalated && !(await officeAnswered(scope, bridge.id)))
      await raiseRouterCard(scope, row, routed.caseId ? jobOfRef(routed.caseId, files) : null, now);
    // Ben was on an answered call: he knows which job it was, so the customer is not asked again.
    return {
      kind: 'held',
      partyId,
      jobIds: candidates,
      // The router asks nothing of a reading it escalated, but a danger no one job fits still needs
      // its safety line, which goes with the question (as a text's does).
      ask:
        (routed.ask || (!!routed.danger && routed.attachment === 'ambiguous')) &&
        bridge.status !== 'completed',
      ...(routed.danger ? { danger: routed.danger } : {}),
      ...(escalated && routed.attachment !== 'ambiguous' && (await officeAnswered(scope, bridge.id))
        ? { followUp: true as const }
        : {}),
    };
  }
  const fresh = routed.attachment === 'new' || !routed.caseId;
  if (fresh && bridge.status === 'missed' && bridge.conversationId) {
    const [enabled] = await scope.tx
      .select({ value: schema.settings.value })
      .from(schema.settings)
      .where(
        and(eq(schema.settings.businessId, scope.businessId), eq(schema.settings.key, 'call.first_enabled')),
      );
    if (enabled?.value !== false)
      await raiseCallTask(scope, {
        conversationId: bridge.conversationId,
        jobId: null,
        firstTurnId: turnId,
        turnIds: [turnId],
        mediaCount: 0,
        at: bridge.occurredAt,
        by: CASE_ROUTER,
      });
  }
  if (!decided && jobId !== bridge.jobId) {
    await scope.tx
      .update(bridgeCalls)
      .set({ jobId, ...(fresh ? { contractorPartyId: null } : {}), updatedAt: now })
      .where(and(eq(bridgeCalls.businessId, scope.businessId), eq(bridgeCalls.id, bridge.id)));
    await appendEvent(scope, {
      type: 'bridge.noted',
      actor: CASE_ROUTER,
      subjectId: bridge.id,
      payload: {},
      idempotencyKey: `bridge.noted:${bridge.id}:routed`,
      occurredAt: now,
      channel: 'call',
      ...(jobId ? { jobId } : {}),
    });
    // A new case's job is opened with its case file, which takes the turn then (call-facts.ts).
    if (jobId) await attributeTurnToJob(scope, { turnId, jobId, by: CASE_ROUTER, selected: true });
  }
  return { kind: 'case', jobId, fresh };
}

/** The call rang before anything was said: what it left for Ben goes with the tag. */
async function closeSpamCallCards(scope: BusinessScope, conversationId: string, at: Date): Promise<void> {
  for (const card of await listOpenExceptions(scope))
    if (
      card.conversationId === conversationId &&
      card.kind === 'held' &&
      (card.reason === 'call_task' || card.reason === 'call_back_now')
    )
      await resolveException(scope, { key: card.key, resolution: 'cleared', by: CASE_ROUTER, at });
}

export const raiseRouterCard = (
  scope: BusinessScope,
  turn: { id: string; conversationId: string },
  jobId: string | null,
  at: Date,
) =>
  raiseException(scope, {
    kind: 'held',
    key: `held:router_escalation:${turn.id}`,
    reason: 'router_escalation',
    conversationId: turn.conversationId,
    jobId,
    context: {},
    by: CASE_ROUTER,
    at,
  });

/** The job a router case ref stands for: the conversation's job, else the live job it names. */
function jobOfRef(
  ref: string,
  files: ReadonlyArray<{ jobId: string | null; file: { id: string } }>,
): string | null {
  const id = ref.slice('case:'.length);
  const file = files.find((f) => (f.jobId ?? f.file.id) === id);
  return file ? file.jobId : id;
}
