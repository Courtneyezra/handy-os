import { and, asc, eq, inArray } from 'drizzle-orm';
/**
 * The desk as the worker runs it: the turn loop of @handy-os/agents with the real gate behind it.
 *
 * A desk is one business's. Its gate is bound to the business it sends for, so a desk can only
 * ever send for the business whose queue it was built to work.
 */
import {
  Desk,
  kbReaderOf,
  modelLayer,
  communicationThreshold,
  type DeskDeps,
  type ModelLayer,
  type ProductLinkReader,
  type Emergency,
  readCallReply,
  quoteMessageComposer,
} from '@handy-os/agents';
import {
  reconcilePendingSends,
  holdForWhichJob,
  liveJobsOf,
  readHeldTurn,
  routeHeldTurn,
  attributeTurnToJob,
  passComplaintToHandyman,
  recordClassifiedOptOut,
  sendMessage,
  senderIdentityFor,
  customerInputSequence,
  placeBenCall,
  type Providers,
  type BridgeDeps,
  type CustomerMediaDeps,
  type VoiceNoteDeps,
  showTyping,
} from '@handy-os/comms';
import {
  approvedKnowledge,
  clearDeskModelUnavailable,
  isInServiceArea,
  loadCaseFile,
  recordScopeAmendment,
  anyScopeReadPending,
  completeScopeRead,
  requiresScopeReview,
  approvedScopeJobIds,
  raiseQuoteReview,
  dropJoblessStaffCopies,
  landStaffHistoryOnReturn,
  threadHoldOfParty,
  asksForCall,
  offerAnswerOf,
  CALL_IN_CHAT_LINE,
  CALL_UNCONNECTED_LINE,
  raiseRegulatedWork,
  raiseLeadFlag,
  DEFAULT_FIXED_LINES,
  whichJobLine,
  emergencyDelivery,
  stopcockSentenceFor,
  resolveException,
  type EnquiryLocation,
} from '@handy-os/desk';
import { reviewQuoteScope, scopeReviewLineTitles, lastSentQuote } from '@handy-os/quoting';
import { CLAIM_QUESTION, REMINDER_OPT_OUT_LINE, exceptionKey, systemActor } from '@handy-os/contracts';
import { schema, withBusiness, type BusinessContext, type BusinessScope, type Database } from '@handy-os/db';
import { reconcileMediaReviews } from './media-review';
import { handleCallTurn } from './post-call';
import { callFirst } from './call-first';
import { dateChangeLane } from './date-change';
import { createDeskGate } from './desk-gate';
import { REMINDER_OFFER_LINE, reminderOfferDue, reminderOfferPort } from './reminder-offer';
import { runDeskQueue, type QueueDeps, type QueuePass } from './desk-queue';
import type { LeadNudges } from './dbos/lead-nudges';
import { leadAgentFor } from './lead-agent';
import { quotingLane } from './quote-draft';
import { communicationOf, classifyInboundCommunication } from './communication-intake';
import { amendableJob, reviewCommunicationScope, routeOf, type RouterReplyKind } from './desk-intake';
import { scopeReprice } from './quote-reprice';
import { awaitingCheckAnswer } from './aftercare';
import { queueLandlordEmergencyNotice } from './landlord-reminder';
import { deskInputGuard, type DeskClaimGuard } from './desk-currentness';

/**
 * The desk as production runs it: the case router before the desk, and the lead agent answering each
 * turn, SMS and email included on their own channel (the founder's decision of 18 Nov 2026). The production worker and every runner
 * that claims to exercise the production path spread this one value, so they cannot drift apart.
 */
export const PRODUCTION_DESK_FLAGS = {
  caseRouter: true,
  leadAgent: true,
} as const satisfies Pick<DeskWorkerDeps, 'caseRouter' | 'leadAgent'>;

export interface DeskWorkerDeps {
  /** The business's providers: what the gate sends through. */
  providers: Providers;
  /** Trusted local postcode coordinates. An unplaced location does not hold the price. */
  locatePostcode?: ((postcode: string) => EnquiryLocation | null) & { readonly listed?: boolean };
  /** The same voice and recording adapters used by the API bridge. */
  bridge?: BridgeDeps;
  /**
   * What the desk is handed besides its gate: the model client (unset, the model layer's own, which
   * reads no key until a call is made and falls back to its standby by itself, ruling 198), the
   * knowledge base, the fixed lines, the call offer (rulings 250, 258, 259), who is paged or told,
   * and the quoting lane (unset, the worker's own, which drafts through the one price writer).
   */
  desk?: Omit<DeskDeps, 'gate' | 'now'>;
  now?: () => Date;
  /**
   * Whether the desk shows the customer the WhatsApp typing indicator while it writes (a Twilio beta).
   * On unless false; the production worker turns it off with `HANDY_TYPING_INDICATOR=off`.
   */
  typingIndicator?: boolean;
  /** Told, in one line, each time a typing indicator call fails; the reply has already gone on regardless. */
  typingFailed?: (line: string) => void;
  /** Origin where the existing customer quote link is served. */
  publicBaseUrl?: string;
  quietMs?: number;
  media?: CustomerMediaDeps;
  /** Transcribes a customer's voice notes at intake (ruling 206); unset, each is answered as unopened. */
  voiceNotes?: VoiceNoteDeps;
  onError?: QueueDeps['onError'];
  draining?: QueueDeps['draining'];
  /**
   * The case router (WP1; ./case-routing.ts) reads each burst before the desk, on the desk's model
   * client, and records what it decided. The production worker switches it on.
   */
  caseRouter?: boolean;
  /**
   * Whether the desk's first reply in a new chat ends with the way to refuse quote reminders
   * (HAO-1956). The production worker switches it on; a test about anything else leaves it off so its
   * first reply stays the one message it asserts.
   */
  reminderOffer?: boolean;
  /**
   * The lead agent (WP3; ./lead-agent.ts) answers each customer turn past the desk's deterministic
   * stops, in place of the desk's own lanes and composer. The production worker switches it on.
   */
  leadAgent?: boolean;
  /**
   * The quote goes as the lead's own reply on the turn it is approved (the founder, 26 Nov 2026).
   * Default on. The V1 journey player switches it off for the V1 copies, which send the
   * link at a beat of their own through the same queued delivery; the signed desk journeys play with it on.
   */
  quoteAsReply?: boolean;
  /** The lead agent's nudge schedule (./dbos/lead-nudges.ts), registered with DBOS. Absent, nothing nudges. */
  leadNudges?: LeadNudges;
  /**
   * How the lead agent's turn reads a product link a customer sent. Unset, the safe
   * fetcher (`readProductLink` in @handy-os/agents); the conversation runner hands in its fixtures.
   */
  readProductLink?: ProductLinkReader;
  assertCurrent?: (scope: BusinessScope) => Promise<void>;
  assertReviewCurrent?: (scope: BusinessScope) => Promise<void>;
}

/** The desk of one business, sending through THE ONE GATE and reading an opt-out as the channel layer does. */
export function deskFor(db: Database, context: BusinessContext, deps: DeskWorkerDeps): Desk {
  const client = deps.desk?.client ?? modelLayer();
  const describe =
    deps.desk?.scoping?.describe ??
    ('describe' in client && typeof client.describe === 'function'
      ? (input: Parameters<ModelLayer['describe']>[0]) => (client as ModelLayer).describe(input)
      : undefined);
  // A turn reaches describe_media before routing and again through Scoping. One provider attempt
  // per medium per pass also bounds failure latency; the next inbound pass may retry a failed one.
  const descriptions = new Map<string, ReturnType<ModelLayer['describe']>>();
  return new Desk({
    // The knowledge base's approved entries, the same ones the lead agent reads, on the desk's own
    // clock, so a replayed day says the policy and offer current on that day.
    kb: kbReaderOf(() => withBusiness(db, context, (scope) => approvedKnowledge(scope, deps.now?.()))),
    ...deps.desk,
    ...(deps.now ? { now: deps.now } : {}),
    client,
    // A turn the models answered ends the business's alert that the desk cannot answer
    // (@handy-os/desk `raiseDeskModelUnavailable`); it is raised with the held turn's card.
    modelHealth: async (report) => {
      await deps.desk?.modelHealth?.(report);
      if (report.outcome.verdict !== 'ok') return;
      await withBusiness(db, context, (scope) => clearDeskModelUnavailable(scope, { at: report.at }));
    },
    scopeReviewLineTitles: (file) =>
      withBusiness(db, context, async (scope) => {
        const stored = await loadCaseFile(scope, file.id);
        return stored?.jobId && file.job.quoteRef
          ? scopeReviewLineTitles(scope, stored.jobId, file.job.quoteRef)
          : [];
      }),
    quoteOf: (file) =>
      withBusiness(db, context, async (scope) => {
        const stored = await loadCaseFile(scope, file.id);
        if (!stored?.jobId) return null;
        // A finished job's quote is never amended: new work after it is a new case.
        if (!(await amendableJob(scope, stored.jobId))) return null;
        const [quote] = await scope.tx
          .select({ id: schema.quotes.id })
          .from(schema.quotes)
          .where(and(eq(schema.quotes.businessId, scope.businessId), eq(schema.quotes.jobId, stored.jobId)));
        if (!quote) return null;
        const [approved] = await scope.tx
          .select({ id: schema.quoteVersions.id })
          .from(schema.quoteVersions)
          .where(
            and(
              eq(schema.quoteVersions.businessId, scope.businessId),
              eq(schema.quoteVersions.quoteId, quote.id),
              eq(schema.quoteVersions.status, 'approved'),
            ),
          )
          .limit(1);
        return approved || (await lastSentQuote(scope, quote.id)) ? quote.id : null;
      }),
    reprice: scopeReprice(db, context, {
      now: deps.now,
      assertCurrent: deps.assertReviewCurrent ?? deps.assertCurrent,
      amendable: amendableJob,
    }),
    reviewCustomerMedia: true,
    finishScopeRead: (file, turn, route) =>
      withBusiness(db, context, async (scope) => {
        await (deps.assertReviewCurrent ?? deps.assertCurrent)?.(scope);
        const ids = turn.burst ?? [turn.id];
        if (!(await anyScopeReadPending(scope, ids))) return { holdId: null, handoff: false };
        if (route.scopeAmendment) await recordScopeAmendment(scope, ids);
        const selected = (await readHeldTurn(scope, ids[0]!))?.attributedJobId;
        if (selected) {
          if (route.fallback) return { holdId: ids[0]!, handoff: false };
          await completeScopeRead(scope, ids);
          return { holdId: null, handoff: false };
        }
        const material = await requiresScopeReview(scope, ids);
        if (material || route.fallback) {
          if (!route.fallback) await completeScopeRead(scope, ids);
          const jobs = [
            ...new Set([
              ...(await liveJobsOf(scope, turn.partyId, true)).map((job) => job.jobId),
              ...(await approvedScopeJobIds(scope, ids[0]!)),
            ]),
          ];
          await holdForWhichJob(scope, { turnIds: ids, jobIds: jobs, by: systemActor('desk-scope-review') });
          return { holdId: ids[0]!, handoff: false };
        }
        await completeScopeRead(scope, ids);
        const stored = await loadCaseFile(scope, file.id);
        if (!stored?.jobId) return { holdId: null, handoff: false };
        for (const id of ids) {
          const held = await readHeldTurn(scope, id);
          if (held && !held.attributedJobId)
            await routeHeldTurn(scope, {
              turnId: held.turnId,
              jobId: stored.jobId,
              by: systemActor('desk-intake'),
            });
          await attributeTurnToJob(scope, {
            turnId: id,
            jobId: stored.jobId,
            by: systemActor('desk-intake'),
            selected: true,
          });
        }
        const handoff = await routeOf(
          scope,
          stored,
          await liveJobsOf(scope, turn.partyId),
          ids,
          deps.leadAgent,
        );
        return {
          holdId: null,
          handoff: !!handoff,
        };
      }),
    holdScopeAmendment: (_file, turn) =>
      withBusiness(db, context, async (scope) => {
        await (deps.assertReviewCurrent ?? deps.assertCurrent)?.(scope);
        const turnIds = turn.burst ?? [turn.id];
        await recordScopeAmendment(scope, turnIds);
        return (await holdForWhichJob(scope, { turnIds, by: systemActor('desk-scope-review') }))
          ? turnIds[0]!
          : null;
      }),
    reviewScopeChange: (file, turn, review) =>
      withBusiness(db, context, async (scope) => {
        await (deps.assertReviewCurrent ?? deps.assertCurrent)?.(scope);
        const stored = await loadCaseFile(scope, file.id);
        if (!stored?.jobId) return;
        const versions = await reviewQuoteScope(scope, {
          jobId: stored.jobId,
          turnId: turn.id,
          by: systemActor('desk-scope-review'),
          pendingOnly: review?.pendingOnly,
        });
        if (review?.item) {
          review.item.scopeReview = {
            jobId: stored.jobId,
            sourceTurnId: turn.id,
            versionIds: versions.map((version) => version.id),
          };
          review.item.missing.name =
            versions
              .map((version) => `quote ${version.quoteId}, version ${version.id}, source ${turn.id}`)
              .join('; ') || 'the current scope and quote version';
        }
      }),
    recordPriceReview: (file, item) =>
      withBusiness(db, context, async (scope) => {
        await deps.assertCurrent?.(scope);
        const stored = await loadCaseFile(scope, file.id);
        if (!stored) throw new Error('price review needs a durable conversation');
        await raiseQuoteReview(scope, {
          jobId: stored.jobId,
          conversationId: stored.conversationId,
          subjectId: item.id,
          by: systemActor('desk-price-review'),
          at: deps.now?.(),
        });
      }),
    // A complaint about work done is the handyman's who did the job, and Ben is told (the founder, 26 Nov 2026).
    complaintToHandyman: (file, turn) =>
      withBusiness(db, context, async (scope) => {
        await deps.assertCurrent?.(scope);
        const stored = await loadCaseFile(scope, file.id);
        if (!stored) return null;
        const passed = await passComplaintToHandyman(scope, {
          customerPartyId: stored.partyId,
          turnIds: turn.burst?.length ? turn.burst : [turn.id],
          conversationId: stored.conversationId,
          // Only a conversation the router tied to finished work names its job; any other complaint finds it as before.
          jobId: stored.file.stage === 'done' ? stored.jobId : null,
          by: systemActor('desk-complaint'),
          now: deps.now?.() ?? new Date(),
        });
        return passed ? { firstName: passed.firstName } : null;
      }),
    answersAftercareCheck: (file, turn) =>
      withBusiness(db, context, async (scope) => {
        const stored = await loadCaseFile(scope, file.id);
        if (!stored?.jobId) return false;
        return awaitingCheckAnswer(
          scope,
          stored.jobId,
          stored.conversationId,
          new Date(turn.at),
          turn.burst?.length ? turn.burst : [turn.id],
        );
      }),
    scoping: {
      ...deps.desk?.scoping,
      serviceArea: (postcode) => withBusiness(db, context, (scope) => isInServiceArea(scope, postcode)),
      ...(describe
        ? {
            describe: (input: Parameters<ModelLayer['describe']>[0]) => {
              const key = `${input.mediaId}:${input.path}`;
              let result = descriptions.get(key);
              if (!result) {
                result = describe(input);
                descriptions.set(key, result);
              }
              return result;
            },
          }
        : {}),
    },
    callOffer:
      deps.desk?.callOffer ??
      callFirst(
        db,
        context,
        deps.bridge ? { ...deps.bridge, providers: deps.providers } : undefined,
        deps.now ?? (() => new Date()),
        deps.assertCurrent,
      ),
    dateChange: deps.desk?.dateChange ?? dateChangeLane(db, context, deps.publicBaseUrl),
    quoting:
      deps.desk?.quoting ??
      quotingLane(db, context, client, deps.locatePostcode, deps.assertCurrent, deps.now),
    gate: createDeskGate(db, context, {
      providers: deps.providers,
      now: deps.now,
      assertCurrent: deps.assertCurrent,
      ...(deps.typingFailed ? { log: deps.typingFailed } : {}),
    }),
    ...(deps.typingIndicator === false
      ? {}
      : {
          typing: async (request) => {
            const shown = await showTyping(db, context, { providers: deps.providers }, request);
            if (shown.outcome === 'failed')
              deps.typingFailed?.(`typing indicator failed: ${shown.error ?? 'unknown'}`);
            return shown;
          },
        }),
    ...(deps.leadAgent
      ? {
          lead:
            deps.desk?.lead ??
            leadAgentFor(
              db,
              context,
              deps.now,
              deps.leadNudges,
              deps.assertCurrent,
              deps.readProductLink,
              // The quote message is written on the desk's own model client, as every other
              // delivery's is (`quoteMessageComposer`).
              deps.quoteAsReply === false
                ? undefined
                : {
                    providers: deps.providers,
                    ...(deps.publicBaseUrl ? { publicSiteOrigin: deps.publicBaseUrl } : {}),
                    compose: quoteMessageComposer(client),
                  },
              {
                providers: deps.providers,
                ...(deps.publicBaseUrl ? { publicSiteOrigin: deps.publicBaseUrl } : {}),
              },
              {
                ...(deps.media ? { media: deps.media } : {}),
                ...(describe ? { describe } : {}),
              },
            ),
        }
      : {}),
    // An emergency's reply pushes them to ring the business's own number for calls (ruling 279).
    ringUs:
      deps.desk?.ringUs ??
      (async () =>
        (await withBusiness(db, context, (scope) => senderIdentityFor(scope, 'call')))?.address ?? null),
    emergencyHeard:
      deps.desk?.emergencyHeard ??
      ((_file, turn) =>
        withBusiness(db, context, async (scope) => {
          await deps.assertCurrent?.(scope);
          await queueLandlordEmergencyNotice(scope, turn.id, (deps.now ?? (() => new Date()))());
        })),
    // What the lead agent puts on Ben's list beside a reply that went is a card that holds nothing:
    // the conversation carries on (the `lead_flag` reason).
    leadFlagCard:
      deps.desk?.leadFlagCard ??
      ((_file, turn) =>
        withBusiness(db, context, async (scope) => {
          await deps.assertCurrent?.(scope);
          const [row] = await scope.tx
            .select({ conversationId: schema.turns.conversationId, jobId: schema.turns.jobId })
            .from(schema.turns)
            .where(and(eq(schema.turns.businessId, scope.businessId), eq(schema.turns.id, turn.id)));
          if (!row) throw new Error(`the flagged turn ${turn.id} is not on record`);
          await raiseLeadFlag(scope, {
            turnId: turn.id,
            conversationId: row.conversationId,
            jobId: row.jobId,
            by: systemActor('lead'),
            at: (deps.now ?? (() => new Date()))(),
          });
        })),
    // Gas or other regulated work is answered and Ben is told, as a card that holds nothing (rulings
    // 240, 254): the conversation carries on.
    notify:
      deps.desk?.notify ??
      ((notice) =>
        withBusiness(db, context, async (scope) => {
          await deps.assertCurrent?.(scope);
          const [turn] = await scope.tx
            .select({ conversationId: schema.turns.conversationId, jobId: schema.turns.jobId })
            .from(schema.turns)
            .where(and(eq(schema.turns.businessId, scope.businessId), eq(schema.turns.id, notice.turnId)));
          if (!turn) throw new Error(`the regulated work's turn ${notice.turnId} is not on record`);
          await raiseRegulatedWork(scope, {
            conversationId: turn.conversationId,
            jobId: turn.jobId,
            by: systemActor('desk'),
            at: new Date(notice.at),
          });
        })),
    suggestWhileHeld: true,
    threadHold: async (file, partyId) =>
      (await withBusiness(db, context, async (scope) => {
        const hold = await threadHoldOfParty(scope, partyId);
        await dropJoblessStaffCopies(scope, file);
        // Once the chat is known to have come back, the case that reads the waiting message carries what
        // staff sent, even when it opened only now.
        if (hold?.returned && file.turns.some((turn) => hold.returned?.includes(turn.id)))
          await landStaffHistoryOnReturn(scope, file, partyId, hold.returned);
        return hold;
      })) ?? {
        held: false,
        by: null,
      },
    ...(deps.reminderOffer ? { reminderOffer: reminderOfferPort(db, context) } : {}),
    readCommunication: (_file, turn) =>
      withBusiness(db, context, async (scope) => {
        const sources = await scope.tx
          .select({ id: schema.events.subjectId })
          .from(schema.events)
          .where(
            and(
              eq(schema.events.businessId, scope.businessId),
              eq(schema.events.type, 'turn.recorded'),
              inArray(schema.events.subjectId, turn.burst ?? [turn.id]),
            ),
          )
          .orderBy(asc(schema.events.seq));
        if (sources.length !== (turn.burst ?? [turn.id]).length) return null;
        const ids = sources.map((source) => source.id);
        const reads: Awaited<ReturnType<typeof communicationOf>>[] = [];
        for (const id of ids) reads.push(await communicationOf(scope, id));
        if (reads.some((read) => !read)) return null;
        const preference = reads.findLast(
          (read) => read?.verdict?.kind === 'call_only' || read?.verdict?.kind === 'calls_allowed',
        )?.verdict;
        const previous = preference
          ? reads.findLastIndex(
              (read) =>
                (read?.verdict?.kind === 'call_only' || read?.verdict?.kind === 'calls_allowed') &&
                read.verdict.kind !== preference.kind,
            )
          : -1;
        const calls = ids.filter(
          (_id, i) => i > previous && reads[i]?.verdict?.kind === preference?.kind && !!preference,
        );
        const verdict = preference
          ? {
              ...preference,
              confidence: Math.min(
                ...reads
                  .filter((read, i) => i > previous && read?.verdict?.kind === preference.kind)
                  .map((read) => read!.verdict!.confidence),
              ),
            }
          : reads.at(-1)!.verdict!;
        return {
          verdict,
          sourceTurnIds: calls,
          threshold: reads.at(-1)!.threshold,
          unsure: !preference && reads.at(-1)!.unsure,
          scopeAmendment: reads.some((read) => read?.scopeAmendment),
          scopeReadPending: await anyScopeReadPending(scope, ids),
        };
      }),
    commitCommunication: (_file, turn, kind) =>
      withBusiness(db, context, async (scope) => {
        await (deps.assertReviewCurrent ?? deps.assertCurrent)?.(scope);
        if (kind)
          return recordClassifiedOptOut(scope, {
            partyId: turn.partyId,
            turnIds: [turn.burst?.at(-1) ?? turn.id],
            kind,
            at: (deps.now ?? (() => new Date()))(),
          });
        return;
      }),
  });
}

/** One pass over a business's inbound turns: each is scoped and answered through the gate. */
export async function workDeskQueue(
  db: Database,
  context: BusinessContext,
  deps: DeskWorkerDeps,
): Promise<QueuePass> {
  const client = deps.desk?.client ?? modelLayer();
  await reconcilePendingSends(db, context, (deps.now ?? (() => new Date()))());
  await reconcileMediaReviews(db, context, (deps.now ?? (() => new Date()))());
  const threshold = communicationThreshold(deps.desk?.communicationThreshold);
  const placeEmergencyCallback = async (turnId: string, claim?: DeskClaimGuard) => {
    const [source] = await withBusiness(db, context, (scope) =>
      scope.tx
        .select({
          conversationId: schema.turns.conversationId,
          body: schema.turns.body,
          channel: schema.turns.channel,
        })
        .from(schema.turns)
        .where(and(eq(schema.turns.businessId, scope.businessId), eq(schema.turns.id, turnId))),
    );
    if (!source) throw new Error('the emergency turn is missing');
    if (!asksForCall(source.body)) return;
    const read = await readCallReply(client, {
      text: source.body,
      thread: `>> customer: ${source.body}`,
      offered: 'none',
    });
    const answer = offerAnswerOf(read.reply, source.body);
    if (answer?.kind === 'declined') return;
    const immediate = answer?.kind === 'now' || answer?.kind === 'yes';
    const called =
      immediate && deps.bridge?.voice
        ? await placeBenCall(
            db,
            context,
            {
              conversationId: source.conversationId,
              jobId: null,
              runId: `emergency:${turnId}:call_now`,
              // An emergency rings at once, with no heads-up wait.
              immediate: true,
            },
            {
              ...deps.bridge,
              providers: deps.providers,
              now: deps.now,
              ...(claim ? { assertCurrent: (scope: BusinessScope) => claim.assertCurrent(scope) } : {}),
            },
          )
        : { ok: false };
    if (called.ok) return;
    // No call time is booked and a call that cannot be placed raises no card: the chat carries on.
    const [conversation] = await withBusiness(db, context, (scope) =>
      scope.tx
        .select({ partyId: schema.conversations.partyId })
        .from(schema.conversations)
        .where(
          and(
            eq(schema.conversations.businessId, scope.businessId),
            eq(schema.conversations.id, source.conversationId),
          ),
        ),
    );
    if (!conversation?.partyId) throw new Error('the call request conversation has no customer');
    await sendMessage(
      db,
      context,
      {
        sender: 'system.case_router',
        approver: systemActor('case_router'),
        toPartyId: conversation.partyId,
        preparedThrough: await withBusiness(db, context, (scope) =>
          customerInputSequence(scope, conversation.partyId!),
        ),
        channel: emergencyDelivery({ channel: source.channel, advice: '' }).channel,
        body: answer?.kind === 'later' ? CALL_IN_CHAT_LINE : CALL_UNCONNECTED_LINE,
        idempotencyKey: `emergency_callback:${turnId}:chat`,
      },
      {
        providers: deps.providers,
        now: deps.now,
        ...(claim ? { assertCurrent: (scope: BusinessScope) => claim.assertCurrent(scope) } : {}),
      },
    );
  };
  const queueDeps: QueueDeps = {
    classifyCommunication: (turnId, claim) =>
      classifyInboundCommunication(db, context, turnId, {
        client,
        claim,
        threshold,
        now: deps.now ?? (() => new Date()),
        reviewScope: (scope, id) => reviewCommunicationScope(scope, id, (deps.now ?? (() => new Date()))()),
      }),
    callTurn: (turnId, claim) =>
      handleCallTurn(db, context, turnId, {
        client,
        claim,
        providers: deps.providers,
        now: deps.now ?? (() => new Date()),
      }),
    deskForClaim: (claim, burst) => {
      const assertCurrent = deskInputGuard(claim, burst);
      const scoped = deskFor(db, context, {
        ...deps,
        assertCurrent,
        assertReviewCurrent: deskInputGuard(claim, burst, true),
      });
      return {
        handleTurn: async (file, turn, options) => {
          // An already human-owned snapshot is consumed silently by Desk. Service guards still
          // reject automated effects; the preflight must not keep that silent turn pending forever.
          await withBusiness(db, context, (scope) =>
            file.parties.find((party) => party.personId === turn.partyId)?.control
              ? claim.assertCurrent(scope)
              : assertCurrent(scope),
          );
          return scoped.handleTurn(file, turn, options);
        },
        clockPass: (file) => scoped.clockPass(file),
      };
    },
    desk: deskFor(db, context, deps),
    leadAgent: deps.leadAgent,
    now: deps.now,
    quietMs: deps.quietMs,
    media: deps.media,
    voiceNotes: deps.voiceNotes,
    onError: deps.onError,
    draining: deps.draining,
    ...(deps.caseRouter
      ? {
          caseRouter: { client },
          routerReply: async (
            partyId: string,
            turnId: string,
            kind: RouterReplyKind,
            emergency?: Emergency,
            claim?: DeskClaimGuard,
            jobIds?: readonly string[],
            callbackTurnId?: string,
          ) => {
            const question =
              (kind === 'question' || emergency) && jobIds?.length
                ? whichJobLine(await withBusiness(db, context, (scope) => jobTitles(scope, jobIds)))
                : DEFAULT_FIXED_LINES.which_job;
            // A safety emergency is told to ring us beside its safety line (ruling 279), and asked which
            // job it is about, so the conversation is not left waiting on Ben.
            const ringUs = emergency
              ? await withBusiness(db, context, (scope) => senderIdentityFor(scope, 'call'))
              : null;
            const [source] = await withBusiness(db, context, (scope) =>
              scope.tx
                .select({ channel: schema.turns.channel })
                .from(schema.turns)
                .where(and(eq(schema.turns.businessId, scope.businessId), eq(schema.turns.id, turnId))),
            );
            const stopcock =
              emergency?.kind === 'water'
                ? await withBusiness(db, context, (scope) =>
                    stopcockSentenceFor(scope, { partyId, channel: source?.channel ?? 'form' }),
                  )
                : null;
            const emergencyReply = emergency
              ? emergencyDelivery({
                  channel: source?.channel ?? 'whatsapp',
                  advice: emergency.advice,
                  stopcock,
                  number: ringUs?.address,
                })
              : null;
            if (kind === 'claim_question' && jobIds?.[0])
              return {
                claimQuestion: await sendClaimQuestion(
                  db,
                  context,
                  { partyId, turnId, jobId: jobIds[0], channel: answerChannel(source?.channel) },
                  {
                    providers: deps.providers,
                    now: deps.now,
                    ...(claim ? { assertCurrent: (scope: BusinessScope) => claim.assertCurrent(scope) } : {}),
                  },
                ),
              };
            // A bare hello is the customer's first reply from the desk like any other (HAO-1956): it
            // carries the reminder opt-out, as no emergency, complaint or escalation answer does.
            const offer =
              deps.reminderOffer === true &&
              !emergencyReply &&
              kind === 'greeting' &&
              (await withBusiness(db, context, (scope) =>
                reminderOfferDue(scope, partyId, answerChannel(source?.channel)),
              ));
            const first = await sendMessage(
              db,
              context,
              {
                sender: 'system.case_router',
                preparedThrough: turnId,
                approver: systemActor('case_router'),
                toPartyId: partyId,
                channel: emergencyReply?.channel ?? answerChannel(source?.channel),
                body:
                  emergencyReply?.body ??
                  (kind === 'question'
                    ? question
                    : kind === 'greeting'
                      ? offer
                        ? `${DEFAULT_FIXED_LINES.greeting}\n\n${REMINDER_OPT_OUT_LINE}`
                        : DEFAULT_FIXED_LINES.greeting
                      : kind === 'complaint'
                        ? DEFAULT_FIXED_LINES.complaint
                        : DEFAULT_FIXED_LINES.escalation_ack),
                ...(offer ? { lines: [REMINDER_OFFER_LINE] } : {}),
                // Its own key beside an emergency's: the which-job question for the same turn follows it.
                idempotencyKey: `case_${emergencyReply ? 'emergency' : kind}:${turnId}`,
              },
              {
                providers: deps.providers,
                now: deps.now,
                ...(claim ? { assertCurrent: (scope: BusinessScope) => claim.assertCurrent(scope) } : {}),
              },
            );
            if (emergencyReply && jobIds && jobIds.length > 1)
              await sendMessage(
                db,
                context,
                {
                  sender: 'system.case_router',
                  approver: systemActor('case_router'),
                  toPartyId: partyId,
                  preparedThrough: turnId,
                  channel: emergencyReply.channel,
                  body: question,
                  idempotencyKey: `case_question:${turnId}`,
                },
                {
                  providers: deps.providers,
                  now: deps.now,
                  ...(claim ? { assertCurrent: (scope: BusinessScope) => claim.assertCurrent(scope) } : {}),
                },
              );
            if (emergency && callbackTurnId) await placeEmergencyCallback(callbackTurnId, claim);
            return emergency ? { emergencySent: first.outcome === 'sent' } : undefined;
          },
        }
      : {}),
  };
  return runDeskQueue(db, context, queueDeps);
}

/** A text or an email is answered on the channel it came on (the founder's decision of 18 Nov 2026). */
const answerChannel = (channel: string | undefined): 'whatsapp' | 'sms' | 'email' =>
  channel === 'sms' || channel === 'email' ? channel : 'whatsapp';

/**
 * The one fixed guarantee question, sent on its own through the gate. Its gate record carries the finished job and
 * the message it answers, so the sent turn is itself the proof it went and the wait for her answer needs no second
 * write. A failure no provider took (no delivery id on the turn) is final for its key and never reached her, so it
 * gets one more attempt under its own key, and the message-unsent card of the first is closed once the second goes.
 * A failure the provider reported after taking the message stays with the gate's recovery card and is never sent
 * again, and one still in flight is left to settle as sent or failed.
 */
export async function sendClaimQuestion(
  db: Database,
  context: BusinessContext,
  input: { partyId: string; turnId: string; jobId: string; channel: 'whatsapp' | 'sms' | 'email' },
  deps: Parameters<typeof sendMessage>[3],
): Promise<'sent' | 'failed' | 'undelivered' | 'held' | 'in_flight'> {
  const send = (keySuffix: string) =>
    sendMessage(
      db,
      context,
      {
        sender: 'system.case_router',
        preparedThrough: input.turnId,
        approver: systemActor('case_router'),
        toPartyId: input.partyId,
        channel: input.channel,
        body: CLAIM_QUESTION,
        idempotencyKey: `case_claim_question:${input.turnId}${keySuffix}`,
        jobId: input.jobId,
        claimQuestionFor: input.turnId,
      },
      deps,
    );
  // The gate keeps every receipt a provider gave for the turn, though a failure after acceptance clears the current
  // delivery id before an approved email fallback goes, so only the receipts say whether any provider ever took it.
  const providerTook = (turnId: string) =>
    withBusiness(db, context, async (scope) => {
      const [row] = await scope.tx
        .select({ deliveryId: schema.turns.deliveryId, receipts: schema.turns.deliveryReceipts })
        .from(schema.turns)
        .where(and(eq(schema.turns.businessId, scope.businessId), eq(schema.turns.id, turnId)));
      return !!row && (!!row.deliveryId || row.receipts.length > 0);
    });
  const clearUnsent = (turnId: string) =>
    withBusiness(db, context, (scope) =>
      resolveException(scope, {
        key: exceptionKey.messageUnsent(turnId),
        resolution: 'cleared',
        by: systemActor('case_router'),
      }),
    );
  let result = await send('');
  let replaced = false;
  if (result.outcome === 'failed') {
    if (await providerTook(result.turnId)) return 'undelivered';
    if (result.duplicate) {
      const first = result.turnId;
      result = await send(':again');
      replaced = true;
      // One recovery stays for the question. Once the replacement went, is in flight (it settles later and
      // closes only its own card) or failed (it raised its own card), the first try's card is closed; a refused
      // replacement raised none, so the first stays.
      if (result.outcome !== 'refused') await clearUnsent(first);
    }
  }
  if (result.outcome === 'sent') return 'sent';
  // A replacement that failed has used both keys: another replay would only find them failed and exhaust the
  // inbound, so its holding line and recovery card would sit beside the unsent card that already owns it.
  if (result.outcome === 'failed')
    return replaced || (await providerTook(result.turnId)) ? 'undelivered' : 'failed';
  return result.outcome === 'pending' || result.outcome === 'unknown' ? 'in_flight' : 'held';
}

/** Each job's display title, in the order asked, for the which-job question; null where a job has none. */
async function jobTitles(scope: BusinessScope, jobIds: readonly string[]): Promise<(string | null)[]> {
  const rows = await scope.tx
    .select({ id: schema.jobs.id, title: schema.objectives.title })
    .from(schema.jobs)
    .innerJoin(
      schema.objectives,
      and(
        eq(schema.objectives.businessId, schema.jobs.businessId),
        eq(schema.objectives.id, schema.jobs.objectiveId),
      ),
    )
    .where(and(eq(schema.jobs.businessId, scope.businessId), inArray(schema.jobs.id, [...jobIds])));
  return jobIds.map((id) => rows.find((row) => row.id === id)?.title ?? null);
}
