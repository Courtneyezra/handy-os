/**
 * The desk as the worker runs it: the turn loop of @handy-os/agents with the real gate behind it.
 *
 * A desk is one business's. Its gate is bound to the business it sends for, so a desk can only
 * ever send for the business whose queue it was built to work.
 */
import { Desk, modelLayer, type DeskDeps, type ModelLayer } from '@handy-os/agents';
import {
  reconcilePendingSends,
  detectOptOut,
  sendHoldingReply,
  sendMessage,
  type Providers,
  type BridgeDeps,
  type CustomerMediaDeps,
} from '@handy-os/comms';
import {
  loadCaseFile,
  raiseQuoteReview,
  threadHoldOfParty,
  DEFAULT_FIXED_LINES,
  SAFETY_LINES,
  type SafetyEmergencyKind,
  type EnquiryLocation,
} from '@handy-os/desk';
import { systemActor } from '@handy-os/contracts';
import { withBusiness, type BusinessContext, type Database } from '@handy-os/db';
import { reconcileMediaReviews } from './media-review';
import { handleCallTurn } from './post-call';
import { callFirst } from './call-first';
import { dateChangeLane } from './date-change';
import { createDeskGate } from './desk-gate';
import { runDeskQueue, type QueueDeps, type QueuePass } from './desk-queue';
import type { LeadNudges } from './dbos/lead-nudges';
import { leadAgentFor } from './lead-agent';
import { quotingLane } from './quote-draft';

export interface DeskWorkerDeps {
  /** The business's providers: what the gate sends through. */
  providers: Providers;
  /** Trusted local postcode coordinates. Unplaced locations go to Ben. */
  locatePostcode?: (postcode: string) => EnquiryLocation | null;
  /** The same voice and recording adapters used by the API bridge. */
  bridge?: BridgeDeps;
  /**
   * What the desk is handed besides its gate: the model client (unset, the model layer's own, which
   * reads no key until a call is made and falls back to its standby by itself, ruling 198), the
   * knowledge base, the fixed lines, the call offer (rulings 250, 258, 259), who is paged or told,
   * and the quoting lane (unset, the worker's own, which drafts through the one price writer).
   */
  desk?: Omit<DeskDeps, 'gate' | 'detectOptOut' | 'now'>;
  now?: () => Date;
  /** Origin where the existing customer quote link is served. */
  publicBaseUrl?: string;
  quietMs?: number;
  media?: CustomerMediaDeps;
  onError?: QueueDeps['onError'];
  draining?: QueueDeps['draining'];
  /**
   * The case router (WP1; ./case-routing.ts) reads each burst before the desk, on the desk's model
   * client, and records what it decided. The production worker switches it on.
   */
  caseRouter?: boolean;
  /**
   * SMS and email are not conversational (PRD.md requirement 4): a customer's goes on Ben's queue
   * with the one holding reply. The production worker switches it on.
   */
  holdingReply?: boolean;
  /**
   * The lead agent (WP3; ./lead-agent.ts) answers each customer turn past the desk's deterministic
   * stops, in place of the desk's own lanes and composer. The production worker switches it on.
   */
  leadAgent?: boolean;
  /** The lead agent's nudge schedule (./dbos/lead-nudges.ts), registered with DBOS. Absent, nothing nudges. */
  leadNudges?: LeadNudges;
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
    ...deps.desk,
    ...(deps.now ? { now: deps.now } : {}),
    client,
    reviewCustomerMedia: true,
    recordPriceReview: (file, item) =>
      withBusiness(db, context, async (scope) => {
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
    scoping: {
      ...deps.desk?.scoping,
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
      ),
    dateChange: deps.desk?.dateChange ?? dateChangeLane(db, context, deps.publicBaseUrl),
    quoting: deps.desk?.quoting ?? quotingLane(db, context, client, deps.locatePostcode),
    gate: createDeskGate(db, context, { providers: deps.providers, now: deps.now }),
    ...(deps.leadAgent
      ? { lead: deps.desk?.lead ?? leadAgentFor(db, context, deps.now, deps.leadNudges) }
      : {}),
    threadHold: async (_file, partyId) =>
      (await withBusiness(db, context, (scope) => threadHoldOfParty(scope, partyId))) ?? {
        held: false,
        by: null,
      },
    detectOptOut: (body) => {
      const match = detectOptOut(body);
      return match ? { keyword: match.keyword } : null;
    },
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
  return runDeskQueue(db, context, {
    callTurn: (turnId, claim) =>
      handleCallTurn(db, context, turnId, {
        client,
        claim,
        providers: deps.providers,
        now: deps.now ?? (() => new Date()),
      }),
    desk: deskFor(db, context, deps),
    leadAgent: deps.leadAgent,
    now: deps.now,
    quietMs: deps.quietMs,
    media: deps.media,
    onError: deps.onError,
    draining: deps.draining,
    ...(deps.caseRouter
      ? {
          caseRouter: { client },
          routerReply: async (
            partyId: string,
            turnId: string,
            kind: 'question' | 'acknowledgement',
            safety?: SafetyEmergencyKind,
          ) => {
            await sendMessage(
              db,
              context,
              {
                sender: 'system.case_router',
                approver: systemActor('case_router'),
                toPartyId: partyId,
                channel: 'whatsapp',
                body:
                  kind === 'question'
                    ? DEFAULT_FIXED_LINES.which_job
                    : safety
                      ? SAFETY_LINES[safety]
                      : DEFAULT_FIXED_LINES.escalation_ack,
                idempotencyKey: `case_${kind}:${turnId}`,
              },
              { providers: deps.providers, now: deps.now },
            );
          },
        }
      : {}),
    ...(deps.holdingReply
      ? {
          holdingReply: async (reply) => {
            await sendHoldingReply(db, context, reply, { providers: deps.providers, now: deps.now });
          },
        }
      : {}),
  });
}
