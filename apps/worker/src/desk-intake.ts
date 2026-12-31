/**
 * One inbound turn, from the channel layer to the desk and back out through the gate.
 *
 * The channel layer (@handy-os/comms) has already recorded the turn: who it is from, on which
 * conversation, with its photos. What happens here, for the turn the queue hands over:
 *
 *   land     the turn is put on the person's open conversation (@handy-os/desk), or one is opened
 *            for it with the job it is about, and the conversation is saved BEFORE the desk reads
 *            it. The conversation's turn carries the id of the recorded turn, so the two records
 *            name the same message.
 *   wait     a text or a photo on WhatsApp or SMS is answered only once the person has been quiet
 *            for the quiet window, and everything they sent inside it is answered as one turn
 *            (rulings 2, 27, 91). The burst is kept on the conversation with who holds it.
 *   route    where the message belongs is decided once, in @handy-os/comms live-jobs: a finished
 *            job closes its desk file; a turn on a live job (accepted, scheduled, in progress,
 *            verifying) is routed to its handyman and is not held for the quiet window; with one
 *            live job a turn that names none, or names a finished job, is routed the same way; two
 *            live jobs hold a turn that names none for Ben with no file. A turn on a finished job
 *            with no live job or two, a finished job's later message, and a new enquiry, are the
 *            desk's.
 *   answer   the desk routes, scopes, composes, guards and sends through the gate.
 *   record   the conversation is saved as the desk left it, with the run that handled the turn.
 *
 * If the process dies between the send and the last save, nothing of that run is on the
 * conversation, and the queue hands the turn over again. The saved burst names exactly the messages
 * the first attempt answered, so the second attempt asks the gate for the same send under the same
 * key, and the gate answers from its record with the words and lines that went. Those are what the
 * conversation records. Nothing is sent twice.
 *
 * Two passes never work one conversation at once: a burst that has been handed to the desk is held
 * until its pass finishes, fails and lets go, or outlives the lease; and a save names the revision
 * it read, so a pass that lost a race writes nothing and is tried again.
 *
 * Completed Ben calls use the injected post-call handoff; other calls are put on the record so the
 * desk knows the person has rung (ruling 259). Not here: the call bridge, a message that lands while a reply
 * is being written (it is its own turn, answered next), and the clock pass.
 */
import { randomUUID } from 'node:crypto';
import { staffReturnDue } from './staff-return';
import {
  attributeTurnToJob,
  inboundDocumentIds,
  inboundPdfs,
  inboundUnopened,
  inboundVoiceNotes,
  meterVoiceNotes,
  storeCustomerTurnMedia,
  transcribeCustomerVoiceNotes,
  type CustomerMediaDeps,
  type VoiceNoteDeps,
  conversationControl,
  setConversationControl,
  heldForJob,
  readHeldTurn,
  holdBeforeJoins,
  holdForWhichJob,
  joinWhichJobHold,
  unresolvedJobHolds,
  routeHeldTurn,
  linkConversationJob,
  liveJobsOf,
  leadOwnsQuote,
  openFileOfUnendedJob,
  deskStartedJobsOf,
  repeatJobIdOf,
  turnWords,
  unendedJob,
  liveAssigneeOf,
  notOnWhatsApp,
} from '@handy-os/comms';
import {
  AFTERCARE_TIMING,
  DESK_INBOUND_TOPIC,
  knownName,
  systemActor,
  type Actor,
  type Channel,
  parseTenantDaysNote,
  TENANT_DAYS_NOTE,
} from '@handy-os/contracts';
import {
  jobInvolves,
  enqueueJob,
  queueSchema,
  schema,
  withBusiness,
  type BusinessContext,
  type BusinessScope,
  type Database,
} from '@handy-os/db';
import {
  SAFETY_LINES,
  recordScopeAmendment,
  requiresScopeReview,
  scopeReadPending,
  anyScopeReadPending,
  CUSTOMER_TURN_QUIET_MS,
  NOT_A_CUSTOMER_ROLES,
  noteTenantHome,
  noteLandlordHomes,
  noteLetHomeWork,
  provesLandlord,
  appendTurn,
  approverFor,
  holdItem,
  loadCaseFile,
  restrictedScopeReview,
  supersedePricedScopeRequests,
  canonical,
  coveredByReply,
  createCaseFile,
  cancellationMatch,
  bookingChangeMatch,
  customerTurnOf,
  keepQuestions,
  questionsOf,
  dateChangeMatch,
  hasQuotedOrInvoicedJob,
  noteScopingBegun,
  joinEscalation,
  asksForCall,
  raiseBookingCancelled,
  raiseEscalation,
  open,
  openConversationEscalation,
  openCaseFilesOf,
  finishedCaseFilesOf,
  openEnquiryJob,
  partyOf,
  regulatedLineFor,
  regulatedWithoutLine,
  saveCaseFile,
  markJobUrgent,
  setStage,
  reopenCaseGate,
  turnsAsRead,
  type CaseFile,
  type DeskLike,
  type DeskResult,
  type Party,
  type Role,
  type StoredCaseFile,
  type Turn,
  type TurnMedia,
  type TurnWait,
  formReachOf,
  releasedBurst,
  tagReadAsSpam,
  scheduleStaffReturn,
} from '@handy-os/desk';
import {
  loadQuoteForJob,
  reviewQuoteScope,
  scopeReviewLineTitles,
  lastSentQuote,
  recordTenantDays,
  answersRepairPrice,
  repairsAwaitingLandlord,
  tagJobWithOffer,
} from '@handy-os/quoting';
import { repricesItself } from './quote-reprice';
import {
  addressesOfParty,
  can,
  isUkNonMobile,
  knownLandlordOf,
  liveTenanciesOf,
  loadPrincipal,
  tagJobWithFirstTouch,
} from '@handy-os/identity';
import { answersLandlordAsk, landlordSummary, makeLandlordYes } from '@handy-os/orchestration';
import { chatFiles, markLandlordPdfs } from './landlord-chat';
import { and, asc, desc, eq, exists, inArray, isNotNull, not, sql } from 'drizzle-orm';
import {
  plainAcknowledgement,
  emergencyIn,
  emergencyNote,
  type Emergency,
  type OpenCase,
} from '@handy-os/agents';
import type { RouterEscalation } from '@handy-os/contracts';
import {
  caseRouterInput,
  routerContact,
  classifyBurst,
  asReleased,
  recordedRouting,
  routerQuestionsOf,
  type RoutedBurst,
  openCasesOf,
  prefilterTurn,
  type CaseRouterDeps,
  readAsSpam,
} from './case-routing';
import { awaitingCheckAnswer, awaitingClaimAnswer } from './aftercare';
import { queueLandlordEmergencyNotice } from './landlord-reminder';
import { confirmWeekFromReply, raiseCallTask } from '@handy-os/scheduling';
import { forBen, noteEmergency, raiseRouterCard, routeCallTurn } from './call-case-routing';
import { queueGreetingFollowUp } from './greeting-follow-up';
import { LostQueueClaimError, type ClaimGuard } from './claim';

const { bridgeCalls, documents, eventOutbox, events, jobs, parties, partyIdentifiers, turns } = schema;

/**
 * Put a seasonal offer on the job a form or message belongs to. The intake route checked the offer
 * was live when the form or message arrived (`InboundDeps.offerOf`), so the job is tagged even if it
 * is opened a moment after the close. A job is tagged once; a later contact changes nothing.
 */
async function tagJobFromBurst(scope: BusinessScope, jobId: string, turnIds: string[], at: Date) {
  const [named] = await scope.tx
    .select({ offerKey: turns.offerKey, channel: turns.channel })
    .from(turns)
    .where(and(eq(turns.businessId, scope.businessId), inArray(turns.id, turnIds), isNotNull(turns.offerKey)))
    .orderBy(asc(turns.occurredAt))
    .limit(1);
  // The customer's first touch goes on the job whenever it has one, whether or not an offer was named.
  await tagJobWithFirstTouch(scope, { jobId, by: DESK_INTAKE, at });
  if (!named?.offerKey) return;
  await tagJobWithOffer(scope, {
    jobId,
    offerKey: named.offerKey,
    source: named.channel === 'form' ? 'form' : 'whatsapp',
    by: DESK_INTAKE,
    at,
    whileLive: false,
  });
}

/** The system, putting a recorded turn in front of the desk. The reply itself is the desk's own. */
export const DESK_INTAKE: Actor = systemActor('desk_intake');

/**
 * How long a burst handed to the desk is held for the pass that took it. A pass that has not
 * finished by then is taken to have died, and the next one takes the burst over.
 */
export const DESK_PASS_LEASE_MS = 5 * 60 * 1000;

/**
 * Whether the job's quote may still be amended: not once the handyman has signed the work off. New
 * work after that is a new case, which the lead opens in the after-job state (`new_job`), not a
 * change to the finished job's quote for Ben to review (scoreboard 3's s016, the tap job waiting at
 * `verifying` while its customer asked for woodwork glossed).
 */
export async function amendableJob(scope: BusinessScope, jobId: string): Promise<boolean> {
  const [job] = await scope.tx
    .select({ stage: jobs.stage })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)));
  return !!job && !['verifying', 'done', 'closed'].includes(job.stage);
}

export type IntakeSkip =
  /** No such inbound turn in this business. */
  | 'not_an_inbound_turn'
  /** A turn with nobody on it: a withheld number. */
  | 'no_party'
  /** Staff, a handyman or a supplier wrote in: no conversation is opened and nothing is sent. */
  | 'not_a_customer'
  /** The router read a stranger as selling to us: tagged as spam, nothing sent (./case-routing.ts). */
  | 'spam_tagged'
  /** A call is on the record so the desk knows they rang; answering it is the call bridge's. */
  | 'call'
  /** The desk has already handled this turn: in a burst with another, or on an earlier pass. */
  | 'already_handled'
  /** A known supplier's number or a system SMS: the router's pre-filter stopped it (./case-routing.ts). */
  | 'prefiltered'
  /**
   * The case router read the burst as no customer's case (its own pre-filter, or attachment none).
   * Not a deliberate silence: on an open case the stall watch puts it to Ben (./customer-waiting.ts).
   */
  | 'router_unattached'
  | 'masked_relay'
  /** A handyman's Yes to the weekly question: his usual week is vouched for again. */
  | 'week_confirmed'
  | 'communication_held'
  | 'acknowledgement'
  /** A claim on a finished job that left open whether the fault happened: it got the one fixed question. */
  | 'claim_asked'
  | 'claim_unsent'
  /** The guarantee question's delivery has not settled: it asks nothing yet, and its sent turn opens the wait if it goes. */
  | 'claim_unsettled'
  /** A greeting and nothing else, with no case open: it got the greeting line, and no case was opened (WP1). */
  | 'greeting';

export type IntakeOutcome =
  /** The desk read the turn. `result.decision` says what it did: a reply, a hold, or nothing. */
  | { outcome: 'handled'; caseFileId: string; turnIds: string[]; result: DeskResult }
  /**
   * A handyman holds the job, so the desk did not answer. `caseFileId` is the open conversation
   * the turn was kept on, or null when there was none and the channel record is the thread.
   */
  | {
      outcome: 'routed';
      caseFileId: string | null;
      turnIds: string[];
      contractorPartyId: string;
      /** The job it went to, when known: its handyman is told a message is waiting. */
      jobId: string | null;
    }
  /**
   * She has more than one live job and the message names none, or asks to book again while her desk
   * file is open on a job still going: it is held for Ben, and the desk did not read it.
   */
  | { outcome: 'held_for_job'; turnIds: string[]; jobIds: string[] }
  | { outcome: 'skipped'; reason: IntakeSkip }
  /** Not yet: the person may still be typing, or another pass holds the conversation. */
  | { outcome: 'waiting'; until: Date };

export interface IntakeDeps {
  classifyCommunication?: (turnId: string, claim: ClaimGuard) => Promise<boolean>;
  /** Supplied by the queue; checked in the transaction that commits a case or releases a burst. */
  claim?: ClaimGuard;
  /** Bind authoritative services to both queue ownership and the prepared input boundary. */
  deskForClaim?: (
    claim: ClaimGuard,
    burst: { held: StoredCaseFile; turnIds: string[]; holder: string },
  ) => DeskLike;
  /** The desk of this business: its gate sends for this business and no other (./desk-worker.ts). */
  desk: DeskLike;
  callTurn?: (turnId: string, claim?: ClaimGuard) => Promise<IntakeOutcome | null>;
  now?: () => Date;
  /** The quiet window. By default the signed eight seconds (ruling 91). */
  quietMs?: number;
  media?: CustomerMediaDeps;
  /** Transcribes a customer's voice notes before routing, so their words are the turn's (ruling 206). Unset, they stay unopened. */
  voiceNotes?: VoiceNoteDeps;
  /**
   * The case router (WP1, ./case-routing.ts): each burst the desk takes is read and the decision
   * recorded first, and an escalation reaches the desk as `TurnOptions.escalation`. Unset, the desk
   * reads every burst unrouted.
   */
  caseRouter?: CaseRouterDeps;
  leadAgent?: boolean;
  /**
   * The case router's own reply where the desk does not run: the which-job question, the greeting
   * line to a greeting alone, or the acknowledgement of an escalation, which for a safety emergency
   * carries its fixed advice and the push to ring us.
   */
  routerReply?: (
    partyId: string,
    turnId: string,
    kind: RouterReplyKind,
    emergency?: Emergency,
    claim?: ClaimGuard,
    /** The live jobs a `question` asks between, so the question can name them (ruling 277). */
    jobIds?: readonly string[],
    callbackTurnId?: string,
    /** For an emergency: whether its safety line was sent; for the guarantee question: whether it went. */
  ) => Promise<
    | void
    | { emergencySent: boolean }
    | { claimQuestion: 'sent' | 'failed' | 'undelivered' | 'held' | 'in_flight' }
  >;
}

export type TurnRow = typeof turns.$inferSelect;

/**
 * What the intake settles when the guarantee question did not go: nothing, once it was sent. It is settled as
 * asked only after it went. A first send no provider took is thrown so the queue retries it under the second key; a failed replacement is terminal (`undelivered`), owned by the unsent card the gate raised; a hold, an opt-out or a
 * failure the provider reported after taking it is honoured and leaves no question waiting; one still in flight is
 * settled as unsettled and left to the gate.
 */
export function claimQuestionUnsent(
  replied: Awaited<ReturnType<NonNullable<IntakeDeps['routerReply']>>>,
): { outcome: 'skipped'; reason: 'claim_unsent' | 'claim_unsettled' } | null {
  const went = replied && 'claimQuestion' in replied ? replied.claimQuestion : 'held';
  if (went === 'sent') return null;
  // Not settled: the gate's own reconciliation settles it, and the question's sent turn opens the wait then.
  if (went === 'in_flight') return { outcome: 'skipped', reason: 'claim_unsettled' };
  // First send never taken by a provider: thrown so the queue retries it, and the retry sends under the question's second key.
  if (went === 'failed') throw new Error('the guarantee question did not send');
  return { outcome: 'skipped', reason: 'claim_unsent' };
}

/** What the case router itself says where the desk does not run. */
export type RouterReplyKind = 'question' | 'acknowledgement' | 'greeting' | 'complaint' | 'claim_question';

function ambiguousEmergency(text: string, classification: RoutedBurst): Emergency | undefined {
  const danger = classification.danger;
  return (
    emergencyIn(text) ?? (danger ? { kind: danger, advice: SAFETY_LINES[danger], safety: danger } : undefined)
  );
}

const cardedEscalations = (classification: RoutedBurst) => forBen(classification.escalations);

function ambiguousReplyKind(classification: RoutedBurst): RouterReplyKind {
  const carded = cardedEscalations(classification);
  return carded.includes('complaint') ? 'complaint' : carded.length ? 'acknowledgement' : 'question';
}

const skipped = (reason: IntakeSkip): { go: false; outcome: IntakeOutcome } => ({
  go: false,
  outcome: { outcome: 'skipped', reason },
});

/** The handyman a burst goes to. */
type HandymanRoute = { to: string };

type Prepared =
  | {
      go: false;
      outcome: IntakeOutcome;
      routerReply?: {
        partyId: string;
        turnId: string;
        kind: RouterReplyKind;
        emergency?: Emergency;
        jobIds?: readonly string[];
        callbackTurnId?: string;
      };
    }
  | {
      go: true;
      held: StoredCaseFile;
      turnIds: string[];
      holder: string;
      route: HandymanRoute | null;
      classification?: RoutedBurst;
    };

/** A pass that failed after it took a burst: `cause` is what failed, `holder` the burst it held. */
export class BurstFailedError extends Error {
  constructor(
    readonly holder: string,
    cause: unknown,
  ) {
    super('the desk could not handle the burst it held', { cause });
    this.name = 'BurstFailedError';
  }
}

/**
 * Hand one recorded inbound turn to the desk. Throws when the database or the desk does: nothing of
 * the failed pass is kept, the burst is let go, and the caller tries the turn again. A failure after
 * the burst was taken is thrown as a `BurstFailedError` naming the burst, with the failure as its cause.
 */
export async function handleInboundTurn(
  db: Database,
  context: BusinessContext,
  turnId: string,
  deps: IntakeDeps,
): Promise<IntakeOutcome> {
  const outcome = await readInboundTurn(db, context, turnId, deps);
  if (outcome.outcome === 'waiting') return outcome;
  return withBusiness(db, context, async (scope): Promise<IntakeOutcome> => {
    await deps.claim?.assertCurrent(scope);
    if (!(await scopeReadPending(scope, turnId)) || (await heldForJob(scope, turnId))) return outcome;
    const [source] = await scope.tx
      .select({ payload: events.payload })
      .from(events)
      .where(
        and(
          eq(events.businessId, scope.businessId),
          eq(events.subjectId, turnId),
          eq(events.type, 'turn.recorded'),
        ),
      );
    const jobIds = (source?.payload as { candidateJobIds?: string[] } | undefined)?.candidateJobIds ?? [];
    if (!jobIds.length) return outcome;
    await holdForWhichJob(scope, { turnIds: [turnId], jobIds, by: DESK_INTAKE });
    return { outcome: 'held_for_job', turnIds: [turnId], jobIds };
  });
}

/** A customer's turn and the unread turns of its burst; empty for a handyman's or anyone else who is not a customer. */
async function customerBurstOf(db: Database, context: BusinessContext, turnId: string): Promise<string[]> {
  return withBusiness(db, context, (scope) => customerBurstIn(scope, turnId));
}

async function customerBurstIn(scope: BusinessScope, turnId: string): Promise<string[]> {
  const [row] = await scope.tx
    .select()
    .from(turns)
    .where(and(eq(turns.businessId, scope.businessId), eq(turns.id, turnId)));
  if (!row || row.direction !== 'inbound' || !row.partyIdentifierId) return [];
  const [from] = await scope.tx
    .select({ partyId: partyIdentifiers.partyId })
    .from(partyIdentifiers)
    .where(
      and(eq(partyIdentifiers.businessId, scope.businessId), eq(partyIdentifiers.id, row.partyIdentifierId)),
    );
  if (!from || NOT_A_CUSTOMER_ROLES.has(await roleOf(scope, from.partyId))) return [];
  return [...new Set([turnId, ...(await unreadOn(scope, row.conversationId)).map((turn) => turn.id)])];
}

async function readInboundTurn(
  db: Database,
  context: BusinessContext,
  turnId: string,
  deps: IntakeDeps,
): Promise<IntakeOutcome> {
  const now = deps.now ?? (() => new Date());
  const quietMs = deps.quietMs ?? CUSTOMER_TURN_QUIET_MS;
  const ready = new Set<string>();
  for (;;) {
    const pending = (await customerBurstOf(db, context, turnId)).filter((id) => !ready.has(id));
    if (!pending.length) break;
    for (const id of pending) {
      if (deps.voiceNotes) await transcribeCustomerVoiceNotes(db, context, id, deps.voiceNotes);
      if (deps.media) await storeCustomerTurnMedia(db, context, id, deps.media);
      ready.add(id);
    }
  }
  const burstReady = async (scope: BusinessScope) =>
    (await customerBurstIn(scope, turnId)).every((id) => ready.has(id));
  if (deps.classifyCommunication && deps.claim) {
    try {
      const communication = await deps.classifyCommunication(turnId, {
        assertCurrent: async (scope) => {
          await deps.claim!.assertCurrent(scope);
          if (!(await burstReady(scope)))
            throw Object.assign(new Error('the inbound burst changed'), { code: 'stale_desk_input' });
        },
      });
      if (communication) return { outcome: 'skipped', reason: 'communication_held' };
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'stale_desk_input')
        return { outcome: 'waiting', until: now() };
      throw error;
    }
  }
  // Communication preferences are classified before filtering out specialist work.
  const stopped = await withBusiness(db, context, async (scope) => {
    await deps.claim?.assertCurrent(scope);
    const [relayed] = await scope.tx
      .select({ id: turns.id })
      .from(turns)
      .where(and(eq(turns.businessId, scope.businessId), eq(turns.id, turnId), maskedRelayTurn(scope)))
      .limit(1);
    if (relayed) return 'masked_relay' as const;
    if (await confirmWeekFromReply(scope, turnId, now())) return 'week_confirmed' as const;
    return (await prefilterTurn(scope, turnId)) ? ('prefiltered' as const) : null;
  });
  if (stopped) return { outcome: 'skipped', reason: stopped };
  await withBusiness(db, context, async (scope) => {
    await deps.claim?.assertCurrent(scope);
    await resetEndedContact(scope, turnId, now());
  });
  // The wait on a chat a staff message holds is committed here, in a step of its own: routing, the router
  // model or a later rollback cannot delay or delete it. It is tied to this message and the hold, and
  // needs no case. Whether the message is one the AI would answer is checked when the wait runs out.
  await withBusiness(db, context, async (scope) => {
    await deps.claim?.assertCurrent(scope);
    const [received] = await scope.tx
      .select({ conversationId: turns.conversationId, at: turns.occurredAt, direction: turns.direction })
      .from(turns)
      .where(and(eq(turns.businessId, scope.businessId), eq(turns.id, turnId)));
    if (received?.direction === 'inbound')
      await scheduleStaffReturn(scope, {
        conversationId: received.conversationId,
        turnId,
        turnAt: received.at,
        at: now(),
        dueAt: staffReturnDue,
      });
  });
  if (deps.caseRouter) {
    // A call is routed by what was said before it is put on a job (PRD.md requirement 1; WP2).
    const router = deps.caseRouter;
    const routedCall = await withBusiness(db, context, async (scope) => {
      await deps.claim?.assertCurrent(scope);
      return routeCallTurn(scope, turnId, router, (partyId) => roleOf(scope, partyId), now());
    });
    if (routedCall.kind === 'skipped') return { outcome: 'skipped', reason: 'prefiltered' };
    if (routedCall.kind === 'held') {
      if (routedCall.ask && deps.routerReply) {
        // A call that reported a danger gets its safety line with the question, as a text does.
        const danger = routedCall.danger;
        const replied = await deps.routerReply(
          routedCall.partyId,
          turnId,
          'question',
          danger ? { kind: danger, advice: SAFETY_LINES[danger], safety: danger } : undefined,
          deps.claim,
          danger ? routedCall.jobIds : undefined,
        );
        if (danger)
          await withBusiness(db, context, async (scope) => {
            await deps.claim?.assertCurrent(scope);
            const [source] = await scope.tx
              .select({ conversationId: turns.conversationId })
              .from(turns)
              .where(and(eq(turns.businessId, scope.businessId), eq(turns.id, turnId)));
            if (!source) return;
            await noteEmergency(scope, {
              partyId: routedCall.partyId,
              conversationId: source.conversationId,
              turnId,
              words:
                replied && 'emergencySent' in replied && replied.emergencySent
                  ? emergencyNote(
                      danger,
                      ' on a call: the safety line went with the question of which job it is',
                    )
                  : emergencyNote(danger, ' on a call: no message could reach the customer, ring them'),
              by: DESK_INTAKE,
              at: now(),
            });
          });
      }
      if (routedCall.followUp) {
        // Ben took this call, so the hold raised no card; the follow-up he promised is still owed, or a
        // card when nothing can send it (a stall that held_for_job alone left silent: Nero, 5 Dec).
        const followed = await deps.callTurn?.(turnId, deps.claim);
        if (followed) return followed;
        await withBusiness(db, context, async (scope) => {
          await deps.claim?.assertCurrent(scope);
          const [turn] = await scope.tx
            .select({ conversationId: turns.conversationId, jobId: turns.jobId })
            .from(turns)
            .where(and(eq(turns.businessId, scope.businessId), eq(turns.id, turnId)));
          if (turn)
            await raiseRouterCard(
              scope,
              { id: turnId, conversationId: turn.conversationId },
              turn.jobId,
              now(),
            );
        });
      }
      return { outcome: 'held_for_job', turnIds: [turnId], jobIds: routedCall.jobIds };
    }
  }
  const call = await deps.callTurn?.(turnId, deps.claim);
  if (call) return call;
  // A customer's SMS or email goes on as WhatsApp does: the router reads it, the desk answers it on the
  // channel it came on, and on a live job it is his handyman's (the founder's decision of 18 Nov 2026).
  if (!deps.caseRouter) {
    const routed = await withBusiness(db, context, async (scope) => {
      await deps.claim?.assertCurrent(scope);
      if (!(await burstReady(scope))) return { outcome: 'waiting' as const, until: now() };
      return routeOrHold(scope, turnId, now(), quietMs, deps.leadAgent);
    });
    if (routed) return routed;
  }
  const prepared = await withBusiness(db, context, async (scope): Promise<Prepared> => {
    await deps.claim?.assertCurrent(scope);
    if (!(await burstReady(scope)))
      return { go: false as const, outcome: { outcome: 'waiting' as const, until: now() } };
    const out = await prepare(scope, turnId, now(), quietMs, deps.media, deps.caseRouter, deps.leadAgent);
    if (out.go) {
      // Before the tenancy: a home they let that they name is where the job is, whatever they rent.
      const letHome = await noteLetHomeWork(scope, out.held, {
        turnId: out.turnIds.at(-1)!,
        by: DESK_INTAKE,
        now: now(),
      });
      const tenant = await noteTenantHome(scope, out.held, { by: DESK_INTAKE, now: now() });
      // Before the record is read, so the reply is written from what their yes changed.
      const marked = await markLandlordPdfs(scope, out.held.file, out.turnIds);
      const changed = await makeLandlordYes(scope, out.held, {
        turnIds: out.turnIds,
        now: now(),
        ...(deps.media ? { files: chatFiles(deps.media) } : {}),
      });
      // After the tenancy, so a landlord who also rents is a landlord with a home of their own.
      const landlord = await noteLandlordHomes(scope, out.held, {
        turnId: out.turnIds.at(-1)!,
        read: () => {
          const asked = out.held.file.turns.filter((t) => t.direction === 'inbound').map((t) => t.body);
          return landlordSummary(scope, out.held.partyId, {}, now(), asked.join('\n'));
        },
      });
      if (letHome || tenant || landlord || marked || changed)
        out.held = await saveCaseFile(scope, out.held, { by: DESK_INTAKE, now: now() });
    }
    return out;
  });
  if (!prepared.go) {
    if (prepared.routerReply && deps.routerReply) {
      const replied = await deps.routerReply(
        prepared.routerReply.partyId,
        prepared.routerReply.turnId,
        prepared.routerReply.kind,
        prepared.routerReply.emergency,
        deps.claim,
        prepared.routerReply.jobIds,
        prepared.routerReply.callbackTurnId,
      );
      if (prepared.routerReply.kind === 'claim_question') {
        const unsent = claimQuestionUnsent(replied);
        if (unsent) return unsent;
      }
    }
    return prepared.outcome;
  }

  const { held, turnIds, holder } = prepared;
  let route = prepared.route;
  const { file } = held;
  let result: DeskResult;
  try {
    if (held.jobId)
      await withBusiness(db, context, async (scope) => {
        await deps.claim?.assertCurrent(scope);
        await assertBurstCurrent(scope, held.file.id, holder, now());
        const reviewed = file.scopeReviewTurnId;
        const stage = file.stage;
        const gateReopen = file.gateReopen;
        for (const id of turnIds) {
          const [row] = await scope.tx
            .select()
            .from(turns)
            .where(and(eq(turns.businessId, scope.businessId), eq(turns.id, id)));
          // The desk reads the burst unless it is routed to the handyman who holds the job.
          if (row)
            await reviewHandoff(
              scope,
              row,
              held.jobId!,
              file,
              now(),
              !route || !!prepared.classification?.escalations.length,
            );
        }
        // An urgent job carries the Priority marker on Ben's jobs list, in place of a card (ruling 284).
        if (
          prepared.classification?.urgency === 'urgent' ||
          prepared.classification?.escalations.includes('urgent')
        )
          await markJobUrgent(scope, { jobId: held.jobId!, turnId: turnIds.at(-1)!, by: DESK_INTAKE });
        if (file.scopeReviewTurnId !== reviewed || file.stage !== stage || file.gateReopen !== gateReopen)
          Object.assign(held, await saveCaseFile(scope, held, { by: DESK_INTAKE, now: now() }));
      });
    // A customer who writes on a chat a staff message took waits on a clock, from their oldest unanswered
    // message and before anything is drafted or routed, so a slow or failed draft cannot postpone it.
    await withBusiness(db, context, async (scope) => {
      await deps.claim?.assertCurrent(scope);
      const oldest = file.turns.find((t) => t.id === turnIds[0]);
      if (oldest)
        await scheduleStaffReturn(scope, {
          caseFileId: held.file.id,
          conversationId: held.conversationId,
          turnId: oldest.id,
          turnAt: new Date(oldest.at),
          at: now(),
          dueAt: staffReturnDue,
        });
    });
    // A message on a live job is his, a booked job's date change included (rulings 274, 275); the
    // desk reads it only when the router sent it to Ben first.
    let read: DeskResult | null = null;
    if (!route || prepared.classification?.escalations.length) {
      const burst = turnIds.map((id) => {
        const turn = file.turns.find((t) => t.id === id);
        if (!turn) throw new Error(`turn ${id} was handed to the desk and is not on conversation ${file.id}`);
        return turn;
      });
      const desk =
        deps.claim && deps.deskForClaim
          ? deps.deskForClaim(deps.claim, { held, turnIds, holder })
          : deps.desk;
      const customerTurn = customerTurnOf(burst);
      // The case router reads the burst before the desk does, and its decision is on the record first (WP1).
      const escalation: RouterEscalation[] = prepared.classification?.escalations ?? [];
      const judged = prepared.classification;
      // From the file: a replayed pass reads the routing back from a record that keeps no words.
      const questions = questionsOf(file, customerTurn.id);
      read = await desk.handleTurn(file, customerTurn, {
        ...(held.jobId ? { jobId: held.jobId } : {}),
        ...(route ? { pickerOnly: true } : {}),
        ...(escalation.length ? { escalation } : {}),
        // The router's judgements of danger, anger at us and their questions (batch 5).
        ...(judged?.danger ? { danger: judged.danger } : {}),
        ...(judged?.angerAtUs ? { angerAtUs: true } : {}),
        ...(questions.length ? { questions } : {}),
      });
      if (file.scopeReviewTurnId === customerTurn.id) {
        const scopeHold = await withBusiness(db, context, async (scope) => {
          await deps.claim?.assertCurrent(scope);
          await assertBurstCurrent(scope, held.file.id, holder, now());
          for (const id of turnIds) {
            const pending = await readHeldTurn(scope, id);
            if (!pending?.materialReviewRequired) continue;
            file.waits = (file.waits ?? []).filter((wait) => wait.holder !== holder);
            await saveCaseFile(scope, held, { by: DESK_INTAKE, runId: read!.runId, now: now() });
            return pending;
          }
          return null;
        });
        if (scopeHold)
          return {
            outcome: 'held_for_job',
            turnIds: scopeHold.messages.map((message) => message.id),
            jobIds: scopeHold.jobIds,
          };
      }
    }
    if (!route && read && !read.delivered)
      route = await withBusiness(db, context, async (scope) => {
        await deps.claim?.assertCurrent(scope);
        await assertBurstCurrent(scope, held.file.id, holder, now());
        return routeOf(scope, held, await liveJobsOf(scope, held.partyId), turnIds, deps.leadAgent);
      });
    if (route && !prepared.classification?.escalations.length && read?.decision !== 'send') {
      const contractorPartyId = route.to;
      const runId = read?.runId;
      await withBusiness(db, context, async (scope) => {
        await deps.claim?.assertCurrent(scope);
        await assertBurstCurrent(scope, held.file.id, holder, now());
        for (const id of turnIds) {
          const turn = file.turns.find((turn) => turn.id === id);
          if (turn) turn.handledBy = `routed:${contractorPartyId}`;
          if (held.jobId) await noteBookingRequest(scope, id, held.jobId, now());
        }
        file.waits = (file.waits ?? []).filter((w) => w.holder !== holder);
        await saveCaseFile(scope, held, { by: DESK_INTAKE, ...(runId ? { runId } : {}), now: now() });
      });
      if (!turnIds.includes(turnId)) return { outcome: 'waiting', until: now() };
      return {
        outcome: 'routed',
        caseFileId: file.id,
        turnIds,
        contractorPartyId: route.to,
        jobId: held.jobId ?? null,
      };
    }
    result = read!;
    for (const id of turnIds) {
      const turn = file.turns.find((t) => t.id === id);
      if (turn) turn.handledBy = result.runId;
    }
    file.waits = (file.waits ?? []).filter((w) => w.holder !== holder);
    await withBusiness(db, context, async (scope) => {
      await deps.claim?.assertCurrent(scope);
      await assertBurstCurrent(scope, held.file.id, holder, now());
      const saved = await saveCaseFile(scope, held, { by: DESK_INTAKE, runId: result.runId, now: now() });
      await noteScopingBegun(scope, saved, DESK_INTAKE);
      // The days a tenant gave go on the job, where the price's page and its send read them.
      const note = saved.file.facts.findLast((fact) => fact.key === `brief_note:${TENANT_DAYS_NOTE}`)?.value;
      const days = note ? parseTenantDaysNote(note.replace(/^"|"$/g, '')) : null;
      if (days && saved.jobId)
        await recordTenantDays(scope, { jobId: saved.jobId, days, by: DESK_INTAKE, at: now() });
    });
  } catch (error) {
    // Currentness is checked by the scoped services, separately from queue ownership. A correction
    // regroups unread input; it is not a failed attempt and must not keep replaying the old burst.
    if (error instanceof Error && 'code' in error && error.code === 'stale_desk_input') {
      await withBusiness(db, context, async (scope) => {
        await deps.claim?.assertCurrent(scope);
        await assertBurstCurrent(scope, held.file.id, holder, now());
        const current = (await loadCaseFile(scope, held.file.id))!;
        current.file.waits = (current.file.waits ?? []).filter((wait) => wait.holder !== holder);
        await saveCaseFile(scope, current, { by: DESK_INTAKE, now: now() });
      });
      return { outcome: 'waiting', until: now() };
    }
    await letGo(db, context, held.file.id, holder, now(), deps.claim).catch(() => undefined);
    throw new BurstFailedError(holder, error);
  }
  // A burst taken over from a pass that died may not hold the turn that was handed over: that one is next.
  if (!turnIds.includes(turnId)) return { outcome: 'waiting', until: now() };
  return { outcome: 'handled', caseFileId: file.id, turnIds, result };
}

async function assertBurstCurrent(
  scope: BusinessScope,
  caseFileId: string,
  holder: string,
  at: Date,
): Promise<void> {
  const stored = await loadCaseFile(scope, caseFileId);
  const wait = stored?.file.waits?.find((w) => w.holder === holder);
  if (!wait?.handedAt || Date.parse(wait.handedAt) + DESK_PASS_LEASE_MS <= at.getTime())
    throw new LostQueueClaimError();
}

/** A pass that failed lets its burst go, so the next attempt need not wait out the lease. Only what the first save kept is touched. */
async function letGo(
  db: Database,
  context: BusinessContext,
  caseFileId: string,
  holder: string,
  at: Date,
  claim?: ClaimGuard,
): Promise<void> {
  await withBusiness(db, context, async (scope) => {
    await claim?.assertCurrent(scope);
    const held = await loadCaseFile(scope, caseFileId);
    const wait = held?.file.waits?.find((w) => w.holder === holder);
    if (!held || !wait || !wait.handedAt || Date.parse(wait.handedAt) + DESK_PASS_LEASE_MS <= at.getTime())
      return;
    wait.handedAt = null;
    await saveCaseFile(scope, held, { by: DESK_INTAKE });
  });
}

/**
 * A turn the queue has given up on takes off the conversation the burst its last pass held (`holder`,
 * when it got that far) and every burst of the person's that a failed pass let go of, or still held
 * when its lease ran out, so no stale burst outlives a give-up and the person's next turn is answered
 * on its own. The turn stays on the
 * conversation, unanswered, for a person to pick up.
 */
export async function dropBurstOf(
  scope: BusinessScope,
  turnId: string,
  holder: string | null,
  at: Date,
): Promise<void> {
  const [from] = await scope.tx
    .select({ partyId: partyIdentifiers.partyId })
    .from(turns)
    .innerJoin(
      partyIdentifiers,
      and(
        eq(partyIdentifiers.businessId, turns.businessId),
        eq(partyIdentifiers.id, turns.partyIdentifierId),
      ),
    )
    .where(and(eq(turns.businessId, scope.businessId), eq(turns.id, turnId)));
  if (!from) return;
  for (const held of await openCaseFilesOf(scope, from.partyId, true)) {
    const stale = (w: TurnWait) =>
      w.partyId === from.partyId &&
      (w.holder === holder || !w.handedAt || Date.parse(w.handedAt) + DESK_PASS_LEASE_MS <= at.getTime());
    if (!(held.file.waits ?? []).some(stale)) continue;
    held.file.waits = (held.file.waits ?? []).filter((w) => !stale(w));
    await saveCaseFile(scope, held, { by: DESK_INTAKE });
  }
}

// ---------------------------------------------------------------- landing the turn

async function lockCustomerJobs(scope: BusinessScope, partyId: string): Promise<void> {
  const customerJobs = () =>
    scope.tx
      .select({ id: jobs.id })
      .from(jobs)
      .where(and(eq(jobs.businessId, scope.businessId), jobInvolves(partyId)))
      .orderBy(asc(jobs.id));
  const locked = await customerJobs().for('no key update');
  await scope.tx
    .select({ id: parties.id })
    .from(parties)
    .where(and(eq(parties.businessId, scope.businessId), eq(parties.id, partyId)))
    .for('update');
  const current = await customerJobs();
  if (current.some((job) => !locked.some((held) => held.id === job.id)))
    throw new Error('customer jobs changed before intake acquired its locks');
}

async function resetEndedContact(scope: BusinessScope, turnId: string, now: Date): Promise<void> {
  const [row] = await scope.tx
    .select({
      direction: turns.direction,
      conversationId: turns.conversationId,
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
  if (!row || row.direction !== 'inbound' || NOT_A_CUSTOMER_ROLES.has(await roleOf(scope, row.partyId)))
    return;
  await lockCustomerJobs(scope, row.partyId);
  await scope.tx
    .select({ id: schema.conversations.id })
    .from(schema.conversations)
    .where(
      and(
        eq(schema.conversations.businessId, scope.businessId),
        eq(schema.conversations.id, row.conversationId),
      ),
    )
    .for('update');
  const control = await conversationControl(scope, row.conversationId);
  if (control.control === 'handyman' && (await liveJobsOf(scope, row.partyId)).length === 0)
    await setConversationControl(scope, {
      conversationId: row.conversationId,
      control: 'desk',
      by: DESK_INTAKE,
      at: now,
    });
}

async function prepare(
  scope: BusinessScope,
  turnId: string,
  now: Date,
  quietMs: number,
  mediaDeps?: CustomerMediaDeps,
  router?: CaseRouterDeps,
  leadAgent = false,
): Promise<Prepared> {
  let [row] = await scope.tx
    .select()
    .from(turns)
    .where(and(eq(turns.businessId, scope.businessId), eq(turns.id, turnId)));
  if (!row || row.direction !== 'inbound') return skipped('not_an_inbound_turn');
  if (!row.partyIdentifierId) return skipped('no_party');
  const [from] = await scope.tx
    .select({ partyId: partyIdentifiers.partyId, value: partyIdentifiers.value })
    .from(partyIdentifiers)
    .where(
      and(eq(partyIdentifiers.businessId, scope.businessId), eq(partyIdentifiers.id, row.partyIdentifierId)),
    );
  if (!from) return skipped('no_party');
  await lockCustomerJobs(scope, from.partyId);
  const [current] = await scope.tx
    .select()
    .from(turns)
    .where(and(eq(turns.businessId, scope.businessId), eq(turns.id, turnId)));
  if (!current) throw new Error('the intake turn is missing');
  row = current;
  const role = await roleOf(scope, from.partyId);
  if (NOT_A_CUSTOMER_ROLES.has(role)) return skipped('not_a_customer');
  // Ben unticked their spam tag: what they sent while tagged is read now, as from a customer.
  const released = await releasedBurst(scope, row.id);

  if (!row.jobId && (await heldForJob(scope, row.id))) {
    const pending = (await unresolvedJobHolds(scope, row.conversationId, row.channel)).find((hold) =>
      hold.turnIds.includes(row.id),
    );
    // A hold later bursts joined is answered as it was raised: its reply is the first burst's, sent once.
    const raised = pending ? await holdBeforeJoins(scope, pending.turnId) : null;
    const decisionTurnId = (raised ?? pending?.turnIds)?.at(-1);
    const classification = decisionTurnId ? await recordedRouting(scope, decisionTurnId) : null;
    if (pending && decisionTurnId && classification?.attachment === 'ambiguous') {
      const held = await scope.tx
        .select()
        .from(turns)
        .where(and(eq(turns.businessId, scope.businessId), inArray(turns.id, pending.turnIds)))
        .orderBy(asc(turns.occurredAt), asc(turns.id));
      const emergency = ambiguousEmergency(held.map(turnWords).join('\n'), classification);
      if (emergency) await queueLandlordEmergencyNotice(scope, pending.turnId, now);
      return {
        go: false,
        outcome: { outcome: 'held_for_job', turnIds: pending.turnIds, jobIds: pending.jobIds },
        routerReply: {
          partyId: from.partyId,
          turnId: decisionTurnId,
          kind: ambiguousReplyKind(classification),
          ...(emergency
            ? { emergency, callbackTurnId: held.find((source) => asksForCall(turnWords(source)))?.id }
            : {}),
          jobIds: pending.jobIds,
        },
      };
    }
    return skipped('already_handled');
  }

  let standing = await openFileOfUnendedJob(scope, from.partyId, { by: DESK_INTAKE, now });
  if (standing?.jobId) standing.file.contactJobId = standing.jobId;
  const live = await liveJobsOf(scope, from.partyId);
  // Jobs Ben opened for them that this, perhaps their first message, may be about.
  const fromDesk = await deskStartedJobsOf(scope, from.partyId);
  // What the person had open before this burst lands: what the case router attaches it against.
  const picked = (await scopeReadPending(scope, row.id)) ? await readHeldTurn(scope, row.id) : null;
  const ownerRead = picked?.attributedJobId;
  const ownerHeld = picked?.attributedJobId ? picked.messages.map((m) => m.id) : [];
  // A job finished within its guarantee is still a conversation a thank-you, a referral or a claim may
  // belong to. The router reads these beside her open cases but never as one: a new enquiry opens as
  // it would with none, whatever she has had done before.
  const aftercare =
    router && !ownerRead
      ? await finishedCaseFilesOf(
          scope,
          from.partyId,
          new Date(now.getTime() - AFTERCARE_TIMING.finishedChatLapsesAfterDays * 86_400_000),
        )
      : [];
  const openFiles = router || ownerRead ? await openCaseFilesOf(scope, from.partyId, true) : [];
  const files = router || ownerRead ? [...openFiles, ...aftercare] : standing ? [standing] : [];
  // A landlord's account conversation is theirs only from an address that proves them.
  const asLandlord =
    !!router && !!(await knownLandlordOf(scope, from.partyId)) && (await provesLandlord(scope, row.id));
  const openCases: OpenCase[] = await openCasesOf(
    scope,
    asLandlord ? openFiles : openFiles.filter((f) => !f.file.landlordAccount),
    [...live, ...fromDesk],
  );
  const finishedCases: OpenCase[] = await openCasesOf(
    scope,
    aftercare.filter((f) => !f.file.landlordAccount),
    [],
  );
  for (const finished of aftercare)
    if (
      finished.jobId &&
      (await awaitingCheckAnswer(scope, finished.jobId, finished.conversationId, row.occurredAt))
    ) {
      const shown = finishedCases.find((c) => c.ref === `case:${finished.jobId}`);
      if (shown) shown.awaitsCheckAnswer = true;
    }
  for (const finished of aftercare)
    if (
      finished.jobId &&
      (await awaitingClaimAnswer(scope, finished.jobId, finished.conversationId, row.occurredAt))
    ) {
      const shown = finishedCases.find((c) => c.ref === `case:${finished.jobId}`);
      if (shown) shown.awaitsClaimAnswer = true;
    }
  const contact = routerContact(role, asLandlord);
  if (ownerRead) {
    standing = files.find((f) => f.jobId === ownerRead) ?? null;
    router = undefined;
  }
  if (router) standing = files.find((f) => f.file.waits?.some((w) => w.turnIds.includes(row.id))) ?? standing;
  const handed = standing?.file.waits?.find((w) => w.partyId === from.partyId);
  // Another pass has the person's burst: this turn comes back once that pass is done, or its lease has run out.
  const leaseEnds = handed?.handedAt ? Date.parse(handed.handedAt) + DESK_PASS_LEASE_MS : 0;
  if (leaseEnds > now.getTime()) {
    const until = new Date(Math.min(leaseEnds, now.getTime() + Math.max(quietMs, 1_000)));
    return { go: false, outcome: { outcome: 'waiting', until } };
  }

  if (row.channel === 'call') {
    // The call is the caller's turn on the record. With no conversation open there is nothing to put
    // it on: one opened later reads that they have rung from the recorded turns (`hasRungBefore`).
    if (standing && !standing.file.turns.some((t) => t.id === row.id)) {
      land(standing.file, from.partyId, row, []);
      await saveCaseFile(scope, standing, { by: DESK_INTAKE, now });
    }
    const jobId = row.jobId ?? (live.length === 1 ? live[0]!.jobId : null);
    if (jobId) {
      await attributeTurnToJob(scope, { turnId: row.id, jobId, by: DESK_INTAKE });
      await settleHandoff(scope, row, jobId, 'call', now);
    }
    return skipped('call');
  }

  // A burst already handed to the desk is answered as it was handed: a send may have gone for it.
  if (standing && handed) {
    const holder = randomUUID();
    handed.holder = holder;
    handed.handedAt = now.toISOString();
    await syncControl(scope, standing.file, from.partyId, row.conversationId, now);
    const held = await saveCaseFile(scope, standing, { by: DESK_INTAKE, now });
    const route = await routeOf(scope, standing, live, handed.turnIds, leadAgent);
    const handedTurns = handed.turnIds.map((id) => standing!.file.turns.find((t) => t.id === id)!);
    // As below: a voice note alone that could not be transcribed is the desk's, never the router's.
    const voiceNoteAlone =
      handedTurns.every((t) => !t.body.trim() && !t.media.length) &&
      handedTurns.some((t) => t.unopened?.includes('voice note'));
    const classification =
      router && !voiceNoteAlone
        ? await classifyBurst(
            scope,
            caseRouterInput(customerTurnOf(handedTurns), role, openCases, now, asLandlord, finishedCases),
            handed.turnIds.at(-1)!,
            router,
            now,
          )
        : undefined;
    return { go: true, held, turnIds: handed.turnIds, holder, route, classification };
  }

  if (
    router &&
    files.some((f) => {
      const t = f.file.turns.find((t) => t.id === row.id);
      return t && (t.handledBy || coveredByReply(f.file, t));
    })
  )
    return skipped('already_handled');
  const done = (t: Turn | undefined) => !!t && (!!t.handledBy || coveredByReply(standing!.file, t));
  if (done(standing?.file.turns.find((t) => t.id === row.id))) return skipped('already_handled');

  const dateTarget = dateChangeMatch(row.body)
    ? (live.find((job) => job.jobId === row.jobId) ?? (live.length === 1 ? live[0] : undefined))
    : undefined;
  const dateJob = dateTarget && (await scheduled(scope, dateTarget.jobId)) ? dateTarget : null;
  let dateJobId = ownerRead || dateJob?.jobId || null;

  // Everything the person has sent that the desk has not read goes together, once they are quiet.
  // A reply that will be routed to the handyman on her one live job is not held for that window.
  // A turn already on another job that has not ended, or held for Ben, stays where it was put: a
  // later enquiry must not take it, even when its queue row is still pending. With more than one
  // live job, her other turns that name no job are held for Ben by their own queue rows.
  const quiet =
    (!!router || live.length !== 1 || repeatJobIdOf(row) !== null) &&
    (row.channel === 'whatsapp' || row.channel === 'sms');
  const unread = quiet ? await unreadOn(scope, row.conversationId, row.channel) : [];
  const waiting = unread.some((t) => t.id === row.id) ? unread : [...unread, row];
  const heldAsSpam = (released ?? []).filter((id) => !waiting.some((t) => t.id === id));
  const candidates = [
    ...waiting,
    ...(heldAsSpam.length
      ? await scope.tx
          .select()
          .from(turns)
          .where(and(eq(turns.businessId, scope.businessId), inArray(turns.id, heldAsSpam)))
      : []),
  ].filter((t) => !done(standing?.file.turns.find((x) => x.id === t.id)));
  const burst: TurnRow[] = [];
  for (const turn of candidates) {
    if (
      !router &&
      turn.jobId &&
      turn.jobId !== standing?.jobId &&
      turn.jobId !== dateJobId &&
      (await unendedJob(scope, turn.jobId))
    )
      continue;
    if (!router && !turn.jobId && turn.id !== row.id && live.length > 1) continue;
    if (!turn.jobId && (await heldForJob(scope, turn.id))) continue;
    if (standing && turn.id !== row.id && repeatJobIdOf(turn)) continue;
    burst.push(turn);
  }
  burst.sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime());
  if (!burst.some((turn) => turn.id === row.id)) return skipped('already_handled');
  if (quiet) {
    const due = burst[burst.length - 1]!.occurredAt.getTime() + quietMs;
    if (due > now.getTime()) return { go: false, outcome: { outcome: 'waiting', until: new Date(due) } };
  }

  // A landlord's yes to the change they were asked about, and a paper sent with no words, are about
  // their own record: the router would card a bare "yes" and open a job for a bare photo. A photo
  // while they have work open may be of that work, so only a PDF is taken as a paper then.
  const account = asLandlord ? files.find((f) => f.file.landlordAccount) : undefined;
  const barePaper =
    asLandlord &&
    burst.every((t) => !turnWords(t).trim()) &&
    (burst.some((t) => inboundPdfs(t.media).length) ||
      (burst.some((t) => inboundDocumentIds(t.media).length) && openCases.every((c) => c.account)));
  const ownRecord =
    barePaper ||
    (!!account?.file.landlordAsk &&
      (await answersLandlordAsk(scope, {
        ask: account.file.landlordAsk,
        turnIds: burst.map((t) => t.id),
        now,
      })));
  if (ownRecord) {
    standing = account ?? null;
    router = undefined;
  }

  let classification: RoutedBurst | undefined;
  /** The turns this pass's reading covers: any other turn of the burst was read on its own before. */
  const classified: string[] = [];
  // A voice note alone that could not be transcribed has no words for the router to read: it would
  // read it as unclear and hold it for Ben (the bench, 26 Oct 2026). It goes to the desk unrouted,
  // which asks for it typed.
  const voiceNoteAlone =
    burst.every((t) => !turnWords(t).trim() && !inboundDocumentIds(t.media).length) &&
    burst.some((t) => inboundUnopened(t.media).includes('voice note'));
  if (router && !voiceNoteAlone) {
    classification = await classifyBurst(
      scope,
      {
        channel: row.channel as 'whatsapp' | 'sms' | 'email' | 'form',
        text: burst.map(turnWords).join('\n'),
        mediaCount: burst.flatMap((t) => inboundDocumentIds(t.media)).length,
        contact,
        openCases,
        finishedCases,
        at: now,
      },
      burst.at(-1)!.id,
      router,
      now,
    );
    classified.push(...burst.map((t) => t.id));
    // The burst may end on a message sent since the untick, which the untick still stands over.
    if (released) classification = asReleased(classification);
    else if (
      readAsSpam(classification) &&
      (await tagReadAsSpam(scope, {
        turnId: burst.at(-1)!.id,
        confidence: classification.confidence ?? 0,
        at: now,
      }))
    )
      return skipped('spam_tagged');
    if (classification.prefiltered || classification.attachment === 'none')
      return skipped('router_unattached');
    // A greeting with nothing in it opens no job and no case: it gets the greeting line, and the
    // person's next message is the one that opens their case. If none comes, one follow-up goes
    // two hours on (ruling 281).
    if (classification.greeting && !standing && !openCases.length) {
      await queueGreetingFollowUp(scope, burst.at(-1)!, now);
      return {
        go: false,
        outcome: { outcome: 'skipped', reason: 'greeting' },
        routerReply: { partyId: from.partyId, turnId: burst.at(-1)!.id, kind: 'greeting' },
      };
    }
    // A claim on a finished job that does not say whether the fault happened gets the one fixed question on its
    // own, sent through the gate and recorded with its sent turn; nothing else is said and nothing goes to the handyman.
    if (
      classification.claimClarify &&
      classification.caseId?.startsWith('case:') &&
      !classification.escalations.length
    )
      return {
        go: false,
        outcome: { outcome: 'skipped', reason: 'claim_asked' },
        routerReply: {
          partyId: from.partyId,
          turnId: burst.at(-1)!.id,
          kind: 'claim_question',
          jobIds: [classification.caseId.slice('case:'.length)],
        },
      };
    if (
      classification.attachment === 'ambiguous' &&
      !classification.escalations.length &&
      !classification.questions?.length &&
      row.channel === 'whatsapp' &&
      plainAcknowledgement(
        burst.map(turnWords).join('\n'),
        burst.flatMap((t) => inboundDocumentIds(t.media)).length,
      )
    )
      return skipped('acknowledgement');
    if (classification.attachment === 'ambiguous') {
      const jobIds = openCases.filter((c) => !c.account).map((c) => c.ref.slice(5));
      const turnIds = burst.map((t) => t.id);
      const emergency = ambiguousEmergency(burst.map(turnWords).join('\n'), classification);
      // The customer was told when the conversation's escalation opened; until Ben closes it, a later
      // message that names no one case waits with the one he has, on his one card, without the
      // acknowledgement again, as a case's own escalation does (desk.ts). A complaint and a safety
      // emergency still go.
      if (
        classification.escalations.length &&
        !emergency &&
        !classification.escalations.includes('complaint')
      ) {
        const card = await openConversationEscalation(scope, row.conversationId);
        const heldTurnId = card?.context.turnId;
        if (
          card &&
          heldTurnId &&
          !turnIds.includes(heldTurnId) &&
          (await joinWhichJobHold(scope, { heldTurnId, turnIds, jobIds, by: DESK_INTAKE }))
        ) {
          const joined = await joinEscalation(scope, {
            key: card.key,
            escalations: classification.escalations,
            turnId: burst.at(-1)!.id,
            by: DESK_INTAKE,
            at: now,
          });
          if (joined) return { go: false, outcome: { outcome: 'held_for_job', turnIds, jobIds } };
        }
      }
      const carded = cardedEscalations(classification);
      // A reading the router was unsure of, or found urgent, is no card (the founder's decision of 18 Nov 2026); while the
      // customer has still to say which job an earlier message was about, a later one waits with
      // it, without the question again.
      if (classification.escalations.length && !carded.length && !emergency) {
        const pending = (await unresolvedJobHolds(scope, row.conversationId, row.channel)).find(
          (hold) => !hold.turnIds.some((id) => turnIds.includes(id)),
        );
        if (
          pending &&
          (await joinWhichJobHold(scope, { heldTurnId: pending.turnId, turnIds, jobIds, by: DESK_INTAKE }))
        )
          return { go: false, outcome: { outcome: 'held_for_job', turnIds, jobIds } };
      }
      await holdForWhichJob(scope, { turnIds, jobIds, by: DESK_INTAKE });
      // Any other reading is no card: the customer is asked which job, an emergency with its safety
      // line and a note for Ben, and the message is answered on the one they name.
      if (emergency) {
        await noteEmergency(scope, {
          partyId: from.partyId,
          conversationId: row.conversationId,
          turnId: burst[0]!.id,
          words: emergencyNote(
            emergency.kind,
            ': the safety advice goes with the question of which job it is',
          ),
          by: DESK_INTAKE,
          at: now,
        });
        await queueLandlordEmergencyNotice(scope, burst[0]!.id, now);
      }
      if (carded.length)
        await raiseEscalation(scope, {
          subjectId: row.id,
          escalations: carded,
          turnId: row.id,
          conversationId: row.conversationId,
          jobId: null,
          by: DESK_INTAKE,
          at: now,
        });
      return {
        go: false,
        outcome: { outcome: 'held_for_job', turnIds, jobIds },
        routerReply: {
          partyId: from.partyId,
          turnId: burst.at(-1)!.id,
          kind: ambiguousReplyKind(classification),
          ...(emergency
            ? { emergency, callbackTurnId: burst.find((source) => asksForCall(turnWords(source)))?.id }
            : {}),
          jobIds,
        },
      };
    }
    standing = files.find((f) => `case:${f.jobId ?? f.file.id}` === classification!.caseId) ?? null;
    dateJobId = classification.caseId ? classification.caseId.slice(5) : null;
    if (standing) {
      dateJobId = null;
      const pending = standing.file.waits?.find(
        (w) => w.handedAt && Date.parse(w.handedAt) + DESK_PASS_LEASE_MS > now.getTime(),
      );
      if (pending)
        return {
          go: false,
          outcome: {
            outcome: 'waiting',
            until: new Date(Date.parse(pending.handedAt!) + DESK_PASS_LEASE_MS),
          },
        };
    }
  }
  if (router && classification?.caseId && !classification.escalations.length) {
    const jobId = standing?.jobId ?? dateJobId;
    if (jobId)
      for (const pending of await unresolvedJobHolds(scope, row.conversationId, row.channel)) {
        const earlier = await recordedRouting(scope, pending.turnIds.at(-1)!);
        if (!earlier?.ask || earlier.escalations.length) continue;
        if (!pending.liveJobIds.includes(jobId)) break;
        const pendingRead =
          pending.materialReviewRequired || (await anyScopeReadPending(scope, pending.turnIds));
        if (
          !pendingRead &&
          (await routeHeldTurn(scope, { turnId: pending.turnId, jobId, by: DESK_INTAKE })) !== 'routed'
        )
          break;
        const original = await scope.tx
          .select()
          .from(turns)
          .where(
            and(
              eq(turns.businessId, scope.businessId),
              inArray(
                turns.id,
                pending.messages.map((message) => message.id),
              ),
            ),
          );
        burst.unshift(
          ...pending.turnIds
            .map((id) => original.find((turn) => turn.id === id)!)
            .filter((turn) => turn && !burst.some((t) => t.id === turn.id)),
        );
        burst.sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime());
        break;
      }
  }
  const media = await mediaOf(scope, burst, mediaDeps);
  const [first, ...rest] = burst as [TurnRow, ...TurnRow[]];
  let file: CaseFile;
  if (standing) {
    file = standing.file;
    // A name the party gained since the conversation opened (a WhatsApp profile name, one the customer
    // typed) reaches the file's greetings and case lines.
    const [named] = await scope.tx
      .select({ displayName: parties.displayName })
      .from(parties)
      .where(and(eq(parties.businessId, scope.businessId), eq(parties.id, from.partyId)));
    const heldParty = partyOf(file, from.partyId);
    const known = knownName(named?.displayName);
    if (heldParty && known && heldParty.name !== known) heldParty.name = known;
    // The channel is on the party before its turn lands, so the turn opens that channel's window.
    await reachOf(scope, partyOf(file, from.partyId)!, row.channel, from.value);
    for (const t of burst)
      if (!file.turns.some((x) => x.id === t.id)) land(file, from.partyId, t, media.get(t.id) ?? []);
  } else {
    file = await openFor(scope, { partyId: from.partyId, address: from.value, role, first, media, now });
    await reachOf(scope, partyOf(file, from.partyId)!, row.channel, from.value);
    for (const t of rest) land(file, from.partyId, t, media.get(t.id) ?? []);
  }
  await syncControl(scope, file, from.partyId, row.conversationId, now);

  const holder = randomUUID();
  const wait: TurnWait = {
    partyId: from.partyId,
    channel: row.channel,
    turnIds: burst.map((t) => t.id),
    dueAt: now.toISOString(),
    holder,
    handedAt: now.toISOString(),
  };
  (file.waits ??= []).push(wait);
  // Kept with this first save: a pass that fails is replayed from the file and the router's record,
  // and the record holds no words. A message the router read before this pass (one that waited behind
  // another pass, or was held until its job was named or picked) brings the questions read in it then.
  const earlier = await routerQuestionsOf(
    scope,
    [...ownerHeld, ...burst.map((t) => t.id)].filter((id) => !classified.includes(id)),
  );
  keepQuestions(file, burst.at(-1)!.id, [...new Set([...earlier, ...(classification?.questions ?? [])])]);

  if (standing) {
    // The file's own job, while it has not ended: the enquiry, or the one live job this file is.
    // More than one live job is not a guess, so those turns stay unnamed.
    if (standing.jobId && (router || live.length <= 1)) {
      for (const turn of burst)
        await attributeTurnToJob(scope, {
          turnId: turn.id,
          jobId: standing.jobId,
          by: DESK_INTAKE,
          selected: !!router,
        });
      await tagJobFromBurst(
        scope,
        standing.jobId,
        burst.map((t) => t.id),
        now,
      );
    }
    const held = await saveCaseFile(scope, standing, { by: DESK_INTAKE, now });
    const route = await routeOf(scope, standing, live, wait.turnIds, leadAgent);

    return { go: true, held, turnIds: wait.turnIds, holder, route, classification };
  }
  // A landlord asking about their own record starts no work: no job and no call task for it.
  if (ownRecord || classification?.intent === 'landlord_account') {
    file.landlordAccount = true;
    const held = await createCaseFile(scope, {
      file,
      conversationId: row.conversationId,
      partyId: from.partyId,
      jobId: null,
      by: DESK_INTAKE,
    });
    return { go: true, held, turnIds: wait.turnIds, holder, route: null, classification };
  }
  // A conversation is one per job: opening one opens the job, and the turns of this burst name it.
  const repeatJobId = repeatJobIdOf(first);
  const jobId =
    dateJobId ??
    // Unread by a router, their message is about the one job Ben opened for them.
    (!classification && fromDesk.length === 1 ? fromDesk[0]!.jobId : null) ??
    (
      await openEnquiryJob(scope, {
        customerPartyId: from.partyId,
        by: DESK_INTAKE,
        ...(repeatJobId ? { repeatJobId } : {}),
      })
    ).jobId;
  await linkConversationJob(scope, { conversationId: row.conversationId, jobId, by: DESK_INTAKE });
  file.contactJobId = jobId;
  for (const turn of burst) {
    await attributeTurnToJob(scope, { turnId: turn.id, jobId, by: DESK_INTAKE, selected: !!router });
  }
  await tagJobFromBurst(
    scope,
    jobId,
    burst.map((t) => t.id),
    now,
  );
  const held = await createCaseFile(scope, {
    file,
    conversationId: row.conversationId,
    partyId: from.partyId,
    jobId,
    by: DESK_INTAKE,
  });
  // Escalated leads already have Ben's card; only routine leads need a call task (PRD 5; WP2). Out of
  // hours it is due the next working morning (call first, ruling 266). Gas read as safety with no
  // emergency in it is no escalation: the gas line goes, Ben is told, and the lead is a routine one
  // (rulings 240, 254; golden conversation 120).
  const words = burst.map(turnWords).join('\n');
  const gasOnly =
    !!classification?.escalations.length &&
    classification.escalations.every((e) => e === 'safety') &&
    !emergencyIn(words) &&
    regulatedLineFor(words) === 'gas' &&
    !regulatedWithoutLine('regulated', words);
  // A web form lead the desk can reach itself is not Ben's (the founder, 13 and 14 Nov 2026): it is
  // acknowledged on WhatsApp, or answered by email, and scoped there, so it raises no call task. One
  // who left only a landline is his to ring, and keeps it. A send the gate refuses or the provider
  // fails raises its own held card from the desk's turn.
  const deskReaches =
    first.channel === 'form' &&
    formReachOf((await addressesOfParty(scope, from.partyId)).map((a) => a.value)) !== 'ben';
  // A landlord answering a repair's price is Handy's to answer from that quote, not a lead to ring.
  const repairReply =
    !!leadAgent && answersRepairPrice(await repairsAwaitingLandlord(scope, from.partyId, now), [words]);
  if (
    (!classification?.escalations.length || gasOnly) &&
    !deskReaches &&
    !repairReply &&
    (await callFirstOn(scope))
  )
    // On the conversation, not the job: Ben's call is to the lead, and it never holds the job up.
    await raiseCallTask(scope, {
      conversationId: row.conversationId,
      jobId: null,
      firstTurnId: first.id,
      turnIds: burst.map((turn) => turn.id),
      mediaCount: burst.flatMap((t) => inboundDocumentIds(t.media)).length,
      formFields: await formFieldsOf(scope, first, from.partyId),
      at: first.occurredAt,
      by: DESK_INTAKE,
      // A form lead who left only a landline cannot be answered in writing: they are Ben's to ring.
      mustRing: first.channel === 'form',
    });
  const route = await routeOf(scope, held, live, wait.turnIds, leadAgent);

  return { go: true, held, turnIds: wait.turnIds, holder, route, classification };
}

/** Call-first is on unless the business has switched it off (`call.first_enabled`). */
async function callFirstOn(scope: BusinessScope): Promise<boolean> {
  const [setting] = await scope.tx
    .select({ value: schema.settings.value })
    .from(schema.settings)
    .where(
      and(eq(schema.settings.businessId, scope.businessId), eq(schema.settings.key, 'call.first_enabled')),
    );
  return setting?.value !== false;
}

/** The web form's fields a lead filled in, by name: what Ben's call task lists. None for another channel. */
async function formFieldsOf(scope: BusinessScope, first: TurnRow, partyId: string): Promise<string[]> {
  if (first.channel !== 'form') return [];
  const addresses = await addressesOfParty(scope, partyId);
  return [
    'name',
    ...(addresses.some((a) => a.kind === 'phone_e164') ? ['phone'] : []),
    ...(addresses.some((a) => a.kind === 'email') ? ['email'] : []),
    ...(/(^|\n)Postcode: /.test(first.body) ? ['postcode'] : []),
    'message',
  ];
}

async function settleHandoff(
  scope: BusinessScope,
  row: TurnRow,
  jobId: string,
  handledBy: string,
  now: Date,
  held?: StoredCaseFile,
): Promise<void> {
  const save = !held;
  if (!held) {
    const [record] = await scope.tx
      .select({ id: schema.caseFiles.id })
      .from(schema.caseFiles)
      .where(and(eq(schema.caseFiles.businessId, scope.businessId), eq(schema.caseFiles.jobId, jobId)))
      .orderBy(desc(schema.caseFiles.updatedAt))
      .limit(1);
    if (!record) return;
    held = (await loadCaseFile(scope, record.id))!;
  }
  const file = held.file;
  if (!file.turns.some((turn) => turn.id === row.id)) land(file, held.partyId, row, []);
  const turn = file.turns.find((turn) => turn.id === row.id)!;
  await reviewHandoff(scope, row, jobId, file, now);
  turn.handledBy = handledBy;
  if (save) await saveCaseFile(scope, held, { by: DESK_INTAKE, now });
}

/**
 * Holds a possible change to quoted work for a person. Answers whether it was left to the desk
 * instead, which asks the customer and re-prices it.
 */
export async function reviewHandoff(
  scope: BusinessScope,
  row: TurnRow,
  jobId: string,
  file: CaseFile,
  now: Date,
  /** The desk reads this turn next and re-prices a change that is not a restricted matter itself. */
  deskReprices = false,
): Promise<boolean> {
  if (!(await amendableJob(scope, jobId))) return false;
  const quote = await loadQuoteForJob(scope, jobId);
  const restricted =
    restrictedScopeReview(turnWords(row)) ??
    (quote
      ? restrictedScopeReview(turnWords(row), await scopeReviewLineTitles(scope, jobId, quote.quoteId))
      : null);
  // A change only the router read, on a job whose standing price is Handy's own (or one the handyman
  // who holds it approved before handymen stopped pricing): nothing is held here. The desk re-prices
  // it on its turn (./quote-reprice.ts) and holds it only if that fails.
  if (!restricted && deskReprices && (await repricesItself(scope, jobId))) return true;
  const evidence = restricted ?? ((await requiresScopeReview(scope, [row.id])) ? 'uncertain' : null);
  if (evidence && quote && !(await lastSentQuote(scope, quote.quoteId))) {
    const [version] = await scope.tx
      .select({ id: schema.quoteVersions.id, status: schema.quoteVersions.status })
      .from(schema.quoteVersions)
      .where(
        and(
          eq(schema.quoteVersions.businessId, scope.businessId),
          eq(schema.quoteVersions.quoteId, quote.quoteId),
          inArray(schema.quoteVersions.status, ['draft', 'approved', 'held']),
        ),
      )
      .orderBy(desc(schema.quoteVersions.versionNo))
      .limit(1);
    if (version?.status === 'draft') {
      if (!file.gateReopen) {
        const reopened = reopenCaseGate(
          file,
          {
            versionId: version.id,
            fields: [
              {
                key: 'job_type',
                label: 'The corrected work to quote',
                evidence: 'answer',
                minConfidence: 0.8,
              },
            ],
          },
          { now: () => now },
        );
        if (!reopened.ok) throw new Error(reopened.reason);
        reopened.value.atMessage = turnsAsRead(file).findIndex((turn) => turn.id === row.id);
      } else if (file.stage === 'ready')
        setStage(file, 'scoping', 'the customer corrected the undelivered scope', { now: () => now });
      return false;
    }
  }
  if (evidence && quote && file.scopeReviewTurnId !== row.id) {
    await recordScopeAmendment(scope, [row.id]);
    if (await holdForWhichJob(scope, { turnIds: [row.id], by: DESK_INTAKE })) return false;
    const versions = await reviewQuoteScope(scope, {
      jobId,
      turnId: row.id,
      by: DESK_INTAKE,
      pendingOnly: evidence !== 'explicit',
    });
    const control = await conversationControl(scope, row.conversationId);
    const heldItem = holdItem(
      file,
      {
        asked: turnWords(row),
        reason: `scope_changed:${row.id}: possible amendment to quote ${quote.quoteId}; ${evidence === 'clarify' ? 'clarify which job or quoted work the customer means before deciding' : 'review the source against the current work before deciding'}`,
        approver:
          control.control === 'human' ? { kind: 'human', id: control.by ?? 'ben' } : approverFor(file, null),
        missing: {
          kind: 'row',
          name:
            versions
              .map((version) => `quote ${version.quoteId}, version ${version.id}, source ${row.id}`)
              .join('; ') || 'the current scope and quote version',
        },
        turnId: row.id,
      },
      { now: () => now },
    );
    if (heldItem.ok)
      heldItem.value.scopeReview = {
        jobId,
        sourceTurnId: row.id,
        versionIds: versions.map((version) => version.id),
      };
    file.scopeReviewTurnId = row.id;
  }
  return false;
}

async function scheduled(scope: BusinessScope, jobId: string): Promise<boolean> {
  const [job] = await scope.tx
    .select({ stage: jobs.stage })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)));
  return job?.stage === 'scheduled';
}

/**
 * A customer calling a live job off: the message is the handyman's as any other is, and Ben gets a
 * card that holds nothing, since a cancellation with a deposit paid is a refund and his (ruling 139;
 * golden conversation 148).
 */
async function noteBookingRequest(
  scope: BusinessScope,
  turnId: string,
  jobId: string,
  now: Date,
): Promise<void> {
  const [row] = await scope.tx
    .select({ body: turns.body, conversationId: turns.conversationId })
    .from(turns)
    .where(and(eq(turns.businessId, scope.businessId), eq(turns.id, turnId)));
  if (!row) return;
  // A move she asks for is the AI's: she is sent the date picker by itself, and the handyman is told
  // (ruling 252, the founder's decision of 18 Nov 2026). Ben has the card only when no link can go (`booking.day_move`).
  if (bookingChangeMatch(row.body)) {
    await enqueueJob(
      scope,
      {
        type: 'booking.day_move',
        payload: { jobId, reason: 'booking_change', subjectId: turnId },
        dedupeKey: `booking.day_move:booking_change:${turnId}`,
      },
      now,
    );
    return;
  }
  if (cancellationMatch(row.body))
    await raiseBookingCancelled(scope, {
      conversationId: row.conversationId,
      jobId,
      by: DESK_INTAKE,
      at: now,
    });
}

/** The handyman a burst on an open file goes to: the file's job is live and every turn of the burst is on it. */
export async function routeOf(
  scope: BusinessScope,
  standing: StoredCaseFile,
  live: { jobId: string; contractorPartyId: string }[],
  turnIds: string[],
  leadAgent = false,
): Promise<HandymanRoute | null> {
  const job = live.find((j) => j.jobId === standing.jobId);
  if (!job || !turnIds.length) return null;
  if (await anyScopeReadPending(scope, turnIds)) return null;
  if (leadAgent && (await leadOwnsQuote(scope, job.jobId))) return null;
  const rows = await scope.tx
    .select({ jobId: turns.jobId, body: turns.body })
    .from(turns)
    .where(and(eq(turns.businessId, scope.businessId), inArray(turns.id, turnIds)));
  if (rows.length !== turnIds.length || rows.some((r) => r.jobId !== job.jobId)) return null;
  return { to: job.contractorPartyId };
}

/**
 * Where her message belongs, before a desk file is opened for it. The rules are in
 * `@handy-os/comms` live-jobs. A finished job's file is closed first. A turn on a live job is
 * routed to that handyman, unless it is her one live job and her open file is that same job, in
 * which case the caller lands it there and then routes it. A turn on a job that has since finished
 * is read as if it named none, except that with more than one live job it is the desk's, not held.
 * With more than one live job a turn that names none is held for Ben once she is quiet, and no file
 * is opened. With exactly one, it is put on that job and routed the same way. A "Book again" is
 * never a live job's: with her desk file open on a job still going it is held for Ben, and otherwise
 * it is the desk's. What she sends after it is routed as any other message. Anything else is the
 * desk's, which opens a file only when she has none whose job is still going.
 */
async function routeOrHold(
  scope: BusinessScope,
  turnId: string,
  now: Date,
  quietMs: number,
  leadAgent = false,
): Promise<IntakeOutcome | null> {
  let [row] = await scope.tx
    .select()
    .from(turns)
    .where(and(eq(turns.businessId, scope.businessId), eq(turns.id, turnId)));
  if (!row || row.direction !== 'inbound' || row.channel === 'call' || !row.partyIdentifierId) return null;
  if ((await scopeReadPending(scope, row.id)) && (await readHeldTurn(scope, row.id))?.attributedJobId)
    return null;
  const [from] = await scope.tx
    .select({ partyId: partyIdentifiers.partyId })
    .from(partyIdentifiers)
    .where(
      and(eq(partyIdentifiers.businessId, scope.businessId), eq(partyIdentifiers.id, row.partyIdentifierId)),
    );
  if (!from) return null;
  if (NOT_A_CUSTOMER_ROLES.has(await roleOf(scope, from.partyId))) return null;
  await lockCustomerJobs(scope, from.partyId);
  const [current] = await scope.tx
    .select()
    .from(turns)
    .where(and(eq(turns.businessId, scope.businessId), eq(turns.id, turnId)));
  if (!current) throw new Error('the intake turn is missing');
  row = current;
  const live = await liveJobsOf(scope, from.partyId);
  if (leadAgent) {
    const target = row.jobId ?? (live.length === 1 ? live[0]!.jobId : null);
    if (target && (await leadOwnsQuote(scope, target))) return null;
  }
  // Close a file whose job has ended before choosing, including when the message is then held.
  const standing = await openFileOfUnendedJob(scope, from.partyId, { by: DESK_INTAKE, now });
  // Repeat work belongs to the desk rather than an unrelated live visit: it opens its own enquiry,
  // where ownership is checked. While her desk file is open on a job still going, it is held for Ben.
  if (repeatJobIdOf(row)) {
    if (!standing?.jobId) return null;
    if (await heldForJob(scope, row.id)) return { outcome: 'skipped', reason: 'already_handled' };
    const jobIds = [...new Set([...live.map((job) => job.jobId), standing.jobId])];
    await holdForWhichJob(scope, { turnIds: [row.id], jobIds, by: DESK_INTAKE });
    return { outcome: 'held_for_job', turnIds: [row.id], jobIds };
  }
  if (row.jobId && (await unendedJob(scope, row.jobId))) {
    // Already on a job that is going: a live one is that handyman's; any other is the conversation
    // the desk already has open.
    const named = live.find((job) => job.jobId === row.jobId);
    if (!named) return null;
    if (live.length === 1 && standing?.jobId === named.jobId) return null;
    await noteBookingRequest(scope, row.id, named.jobId, now);
    await settleHandoff(scope, row, named.jobId, `routed:${named.contractorPartyId}`, now);
    return {
      outcome: 'routed',
      caseFileId: null,
      turnIds: [row.id],
      contractorPartyId: named.contractorPartyId,
      jobId: named.jobId,
    };
  }
  if (live.length > 1) {
    if (row.jobId) return null;
    if (await heldForJob(scope, row.id)) return { outcome: 'skipped', reason: 'already_handled' };
    const quiet = row.channel === 'whatsapp' || row.channel === 'sms';
    const unread = quiet ? await unreadOn(scope, row.conversationId, row.channel) : [];
    const burst: TurnRow[] = [];
    for (const turn of unread.some((unreadTurn) => unreadTurn.id === row.id) ? unread : [...unread, row])
      if (!turn.jobId && !(await heldForJob(scope, turn.id))) burst.push(turn);
    burst.sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime());
    if (!burst.length) return { outcome: 'skipped', reason: 'already_handled' };
    const due = burst[burst.length - 1]!.occurredAt.getTime() + quietMs;
    if (quiet && due > now.getTime()) return { outcome: 'waiting', until: new Date(due) };
    const turnIds = burst.map((turn) => turn.id);
    const jobIds = live.map((job) => job.jobId);
    await holdForWhichJob(scope, { turnIds, jobIds, by: DESK_INTAKE });
    return { outcome: 'held_for_job', turnIds, jobIds };
  }
  if (live.length !== 1) return null;
  const only = live[0]!;
  // Her open file is this job: the caller lands the turn on it, then routes. A file for a
  // different job stays open and does not take the message.
  if (standing?.jobId === only.jobId) return null;
  await attributeTurnToJob(scope, { turnId: row.id, jobId: only.jobId, by: DESK_INTAKE });
  await noteBookingRequest(scope, row.id, only.jobId, now);
  await settleHandoff(scope, row, only.jobId, `routed:${only.contractorPartyId}`, now);
  return {
    outcome: 'routed',
    caseFileId: null,
    turnIds: [row.id],
    contractorPartyId: only.contractorPartyId,
    jobId: only.jobId,
  };
}

/**
 * Who wrote in, as the desk's record names them. Staff and handymen are asked of `can`, never read
 * from a role's name; a person with a live tenancy is a tenant; anyone else is a customer, known once
 * a job of theirs has been quoted or invoiced.
 */
export async function roleOf(scope: BusinessScope, partyId: string): Promise<Role> {
  const principal = await loadPrincipal(scope, partyId);
  if (principal && can(principal, 'desk.view_all')) return 'internal';
  if (principal && can(principal, 'offers.respond')) return 'contractor';
  if ((await liveTenanciesOf(scope, partyId)).length) return 'tenant';
  return (await hasQuotedOrInvoicedJob(scope, partyId)) ? 'known_customer' : 'new_person';
}

/** A text to a handyman's masked number that the masked path follows (`masked.relay`), not the desk. */
const maskedRelayTurn = (scope: BusinessScope) =>
  and(
    exists(
      scope.tx
        .select({ id: queueSchema.queueJobs.id })
        .from(queueSchema.queueJobs)
        .where(
          and(
            eq(queueSchema.queueJobs.businessId, scope.businessId),
            eq(queueSchema.queueJobs.type, 'masked.relay'),
            sql`${queueSchema.queueJobs.payload}->>'turnId' = ${turns.id}::text`,
          ),
        ),
    ),
  )!;

/** The inbound turns on a channel of a conversation that the desk has not been through yet: the ones still on its queue. */
async function unreadOn(scope: BusinessScope, conversationId: string, channel?: Channel): Promise<TurnRow[]> {
  const rows = await scope.tx
    .select({ turn: turns })
    .from(eventOutbox)
    .innerJoin(events, and(eq(events.businessId, eventOutbox.businessId), eq(events.id, eventOutbox.eventId)))
    .innerJoin(turns, and(eq(turns.businessId, events.businessId), eq(turns.id, events.subjectId)))
    .where(
      and(
        eq(eventOutbox.businessId, scope.businessId),
        eq(eventOutbox.topic, DESK_INBOUND_TOPIC),
        eq(eventOutbox.status, 'pending'),
        eq(events.type, 'turn.recorded'),
        eq(turns.conversationId, conversationId),
        channel ? eq(turns.channel, channel) : undefined,
        eq(turns.direction, 'inbound'),
        not(maskedRelayTurn(scope)),
      ),
    )
    .orderBy(asc(turns.occurredAt), asc(events.seq));
  return rows.map((r) => r.turn);
}

/** Each turn's photos and videos, as the conversation carries them: the documents the channel layer kept. */
async function mediaOf(
  scope: BusinessScope,
  rows: TurnRow[],
  deps?: CustomerMediaDeps,
): Promise<Map<string, TurnMedia[]>> {
  const idsOf = (row: TurnRow) => inboundDocumentIds(row.media);
  const ids = rows.flatMap(idsOf);
  const kept = ids.length
    ? await scope.tx
        .select({
          id: documents.id,
          kind: documents.kind,
          durability: documents.durability,
          storageKey: documents.storageKey,
        })
        .from(documents)
        .where(and(eq(documents.businessId, scope.businessId), inArray(documents.id, ids)))
    : [];
  const readable = await Promise.all(
    kept.map(async (doc) => {
      const head =
        deps && !doc.storageKey.startsWith('provider/')
          ? await deps.store.head(doc.storageKey).catch(() => null)
          : null;
      return { ...doc, mime: head?.contentType ?? null };
    }),
  );
  const byId = new Map(readable.map((d) => [d.id, d]));
  return new Map(
    rows.map((row) => [
      row.id,
      idsOf(row).flatMap((id): TurnMedia[] => {
        const doc = byId.get(id);
        if (!doc || (doc.kind !== 'customer_photo' && doc.kind !== 'customer_video')) return [];
        const kind = doc.kind === 'customer_photo' ? 'image' : 'video';
        return [
          {
            id,
            kind,
            mime: doc.mime ?? `${kind}/*`,
            path: doc.mime ? doc.storageKey : null,
            url: null,
            description: null,
            stored: doc.durability === 'stored' ? 'durable' : 'local_only',
          },
        ];
      }),
    ]),
  );
}

const kindOf = (row: TurnRow, media: TurnMedia[]): Turn['kind'] =>
  row.channel === 'form' ? 'form' : row.channel === 'call' ? 'system' : media.length ? 'media' : 'text';

/** Put a recorded turn on a conversation, under the recorded turn's own id. */
function land(file: CaseFile, partyId: string, row: TurnRow, media: TurnMedia[]): void {
  // A conversation's turns are in order. One that reaches it late is dated after what it follows.
  const last = file.turns[file.turns.length - 1];
  const at = new Date(Math.max(row.occurredAt.getTime(), last ? Date.parse(last.at) : 0)).toISOString();
  const landed = appendTurn(file, {
    id: row.id,
    at,
    channel: row.channel,
    direction: 'inbound',
    partyId,
    kind: kindOf(row, media),
    body: turnWords(row),
    media,
    unopened: inboundUnopened(row.media),
    ...voiceNotesOf(row),
    mediaFailed: media.filter((item) => !item.path).length,
    runId: null,
    approver: null,
    ...(row.deliveryId ? { deliveryId: `${row.channel}:${row.deliveryId}` } : {}),
  });
  if (!landed.ok)
    throw new Error(`turn ${row.id} could not be put on conversation ${file.id}: ${landed.reason}`);
  meterVoiceNotes(file, row);
}

/** How many voice notes a recorded turn's words were transcribed from, for the turn on the file. */
function voiceNotesOf(row: TurnRow): Pick<Turn, 'voiceNotes'> {
  const n = inboundVoiceNotes(row.media).length;
  return n ? { voiceNotes: n } : {};
}

/** Open a conversation on a person's first unread turn, with what the record already says of them. */
async function openFor(
  scope: BusinessScope,
  input: {
    partyId: string;
    address: string;
    role: Role;
    first: TurnRow;
    media: Map<string, TurnMedia[]>;
    now: Date;
  },
): Promise<CaseFile> {
  const { partyId, first } = input;
  const key = canonical(input.address);
  if (!key) throw new Error(`the address turn ${first.id} arrived from is not in its stored form`);
  const [person] = await scope.tx
    .select({ displayName: parties.displayName })
    .from(parties)
    .where(and(eq(parties.businessId, scope.businessId), eq(parties.id, partyId)));
  const name = knownName(person?.displayName);
  const media = input.media.get(first.id) ?? [];
  const opened = open(
    {
      identity: {
        ok: true,
        personId: partyId,
        customerId: null,
        role: input.role,
        isNew: input.role === 'new_person',
        canonical: key,
        propertyId: null,
        landlordId: null,
        // A party nobody has named yet is kept as "Unknown" (@handy-os/identity), which is not a name.
        name,
      },
      channel: first.channel,
      address: input.address,
      firstTurn: {
        at: first.occurredAt.toISOString(),
        channel: first.channel,
        kind: kindOf(first, media),
        body: turnWords(first),
        media,
        unopened: inboundUnopened(first.media),
        ...voiceNotesOf(first),
        mediaFailed: media.filter((item) => !item.path).length,
        ...(first.deliveryId ? { deliveryId: `${first.channel}:${first.deliveryId}` } : {}),
      },
    },
    {
      now: () => input.now,
      // The conversation is a row and its first turn is the recorded one: both ids are uuids of the record.
      newId: (prefix) =>
        prefix === 'case' ? randomUUID() : prefix === 'turn' ? first.id : `${prefix}_${randomUUID()}`,
    },
  );
  if (!opened.ok) throw new Error(`no conversation could be opened for turn ${first.id}: ${opened.reason}`);
  meterVoiceNotes(opened.value, first);
  const party = partyOf(opened.value, partyId)!;
  party.alreadyRung ||= await hasRungBefore(scope, first.conversationId);
  return opened.value;
}

/**
 * Whether a call from this person is on the record: they have had the touch point a call offer is
 * for (ruling 259). A voicemail is not one: nobody answered it (the captain, 26 Oct 2026).
 */
async function hasRungBefore(scope: BusinessScope, conversationId: string): Promise<boolean> {
  const [call] = await scope.tx
    .select({ id: turns.id })
    .from(turns)
    .where(
      and(
        eq(turns.businessId, scope.businessId),
        eq(turns.conversationId, conversationId),
        eq(turns.channel, 'call'),
        eq(turns.direction, 'inbound'),
        exists(
          scope.tx
            .select({ id: bridgeCalls.id })
            .from(bridgeCalls)
            .where(
              and(
                eq(bridgeCalls.businessId, turns.businessId),
                eq(bridgeCalls.turnId, turns.id),
                inArray(bridgeCalls.status, ['connected', 'completed']),
              ),
            ),
        ),
      ),
    )
    .limit(1);
  return !!call;
}

/** Records that a party can be reached on a channel, once. */
function carries(party: Party, kind: Channel, address: string, lastInboundAt: string | null = null): void {
  if (!party.channels.some((c) => c.kind === kind)) party.channels.push({ kind, address, lastInboundAt });
}

/**
 * Where a reply can reach the person. The channel they wrote on carries its own reply. A form
 * cannot, so its reply opens by WhatsApp, else SMS (ruling 250's web-form detail), else email.
 *
 * WhatsApp is on the list only where they have written to us on it from that number, which is the
 * one proof the record holds that the number is on WhatsApp, with the window as their last message
 * left it. Where that window has shut the gate refuses free text, which never goes by SMS instead
 * (ruling 34), so the turn is held for a person. SMS must pass the approved-copy and availability policy at the gate.
 * A number WhatsApp has refused is marked, so the reply is planned by email where they left one.
 */
async function reachOf(scope: BusinessScope, party: Party, channel: Channel, address: string): Promise<void> {
  carries(party, channel, address);
  if (channel !== 'form') return;
  for (const held of await addressesOfParty(scope, party.personId)) {
    if (held.kind === 'email') carries(party, 'email', held.value);
    if (held.kind !== 'phone_e164') continue;
    const [last] = await scope.tx
      .select({ at: turns.occurredAt })
      .from(turns)
      .where(
        and(
          eq(turns.businessId, scope.businessId),
          eq(turns.partyIdentifierId, held.identifierId),
          eq(turns.channel, 'whatsapp'),
          eq(turns.direction, 'inbound'),
        ),
      )
      .orderBy(desc(turns.occurredAt))
      .limit(1);
    if (last) carries(party, 'whatsapp', held.value, last.at.toISOString());
    if (!isUkNonMobile(held.value)) carries(party, 'sms', held.value);
    const refused = await notOnWhatsApp(scope, held.identifierId);
    for (const reached of party.channels) if (reached.address === held.value) reached.notOnWhatsApp = refused;
  }
}

/** The conversation's copy of who holds the customer, from the channel layer's record: the desk composes nothing while a person does. */
export async function syncControl(
  scope: BusinessScope,
  file: CaseFile,
  partyId: string,
  conversationId: string,
  now: Date,
): Promise<void> {
  const party = partyOf(file, partyId);
  if (!party) return;
  const { control, by, since, revision } = await conversationControl(scope, conversationId);
  file.contactRevision = revision;
  if (control !== 'human') {
    delete party.control;
    return;
  }
  party.control = {
    approver: by ?? 'a person',
    reason: 'taken over at the desk',
    since: (since ?? now).toISOString(),
  };
}

export async function reviewCommunicationScope(
  scope: BusinessScope,
  turnId: string,
  at: Date,
): Promise<void> {
  const [row] = await scope.tx
    .select()
    .from(turns)
    .where(and(eq(turns.businessId, scope.businessId), eq(turns.id, turnId)));
  if (!row?.partyIdentifierId) return;
  const [from] = await scope.tx
    .select({ partyId: partyIdentifiers.partyId })
    .from(partyIdentifiers)
    .where(
      and(eq(partyIdentifiers.businessId, scope.businessId), eq(partyIdentifiers.id, row.partyIdentifierId)),
    );
  if (!from) return;
  const unread = await unreadOn(scope, row.conversationId, row.channel);
  const turnIds: string[] = [];
  for (const turn of [...unread, row])
    if (
      (turn.id === row.id || !turn.jobId) &&
      !turnIds.includes(turn.id) &&
      !(await heldForJob(scope, turn.id))
    )
      turnIds.push(turn.id);
  if (await heldForJob(scope, row.id)) return;
  if (await holdForWhichJob(scope, { turnIds, by: DESK_INTAKE })) return;
  const standing = await openFileOfUnendedJob(scope, from.partyId, { by: DESK_INTAKE, now: at });
  const jobId = row.jobId ?? standing?.jobId;
  if (!jobId) return;
  if (standing?.jobId === jobId) {
    const previous = standing.file.scopeReviewTurnId;
    const stage = standing.file.stage;
    const gateReopen = standing.file.gateReopen;
    if (!standing.file.turns.some((turn) => turn.id === row.id)) land(standing.file, from.partyId, row, []);
    // The desk reads this message next unless it is routed to the handyman who holds the job, as
    // production's `routeOf` routes it, or a person holds the thread: then a change to its work is
    // held for a person as before. The desk answers about a quote whose link it sent while a
    // handyman holds the job, and drafts his revision of it (the captain, 30 Nov 2026).
    const deskReads =
      !(await liveAssigneeOf(scope, jobId)) ||
      ((await conversationControl(scope, row.conversationId)).control !== 'human' &&
        (!(await liveJobsOf(scope, from.partyId)).some((job) => job.jobId === jobId) ||
          (await leadOwnsQuote(scope, jobId))));
    await reviewHandoff(scope, row, jobId, standing.file, at, deskReads);
    if (standing.file.scopeReviewTurnId === turnId)
      supersedePricedScopeRequests(
        standing.file,
        standing.file.turns.find((turn) => turn.id === turnId)!,
      );
    if (
      standing.file.scopeReviewTurnId !== previous ||
      standing.file.stage !== stage ||
      standing.file.gateReopen !== gateReopen
    )
      await saveCaseFile(scope, standing, { by: DESK_INTAKE, now: at });
  } else {
    const evidence =
      restrictedScopeReview(turnWords(row)) ??
      ((await requiresScopeReview(scope, [row.id])) ? 'uncertain' : null);
    if (evidence && (await loadQuoteForJob(scope, jobId)))
      await reviewQuoteScope(scope, { jobId, turnId, by: DESK_INTAKE, pendingOnly: evidence !== 'explicit' });
  }
}
