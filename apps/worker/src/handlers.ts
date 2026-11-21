/**
 * What the worker runs for each kind of queued work: the whole vocabulary, so a job type with no
 * handler does not compile.
 */
import {
  deliveryUnknownDue,
  escalateCallRecordingInScope,
  maskedUnclearBackstop,
  storeCallRecording,
  notifyCustomerOfHandyman,
  notifyHandyman,
  sendPicksAlert,
  sendPicksCustomerNotice,
  relayMaskedTurn,
  sendWaitingNotice,
  tellCustomerOfNewHandyman,
  type BridgeDeps,
  type GateDeps,
  type Providers,
} from '@handy-os/comms';
import { quotePagePath, systemActor } from '@handy-os/contracts';
import { withBusiness, type Database } from '@handy-os/db';
import {
  completeJob as presentBalance,
  expireCheckout,
  loadCheckout,
  runInvoiceReminder,
  type InvoicePdfDelivery,
  type DocumentStore,
  type PaymentProvider,
  type PayoutProvider,
} from '@handy-os/money';
import {
  completionBackstop,
  runDayMove,
  revalidateCustomerCompletion,
  raiseQuoteWaitAlert,
  sendQuoteWaitUpdate,
  startDraftOfferChain,
  reviewAcceptedAssignment,
  offerChainWork,
  postJobToFeed,
  alertUnclaimed,
  benOwnsJob,
  choosePicksAlerts,
  closeOffersWindow,
  lapseOffer,
  startPicksClocks,
  type MatchingNotifier,
  type OfferChainOptions,
} from '@handy-os/orchestration';
import { retryBookingConfirmation } from '@handy-os/scheduling';
import { inboundRecoveryDue, sendHoldingLine } from './failure-holding';
import { startApprovedReplyNudges } from './lead-agent';
import { releaseForModelRetry } from '@handy-os/desk';
import type { LeadNudges } from './dbos/lead-nudges';
import {
  authorizeSkuAutoSend,
  deliverApprovedQuote,
  retryApprovedQuoteLink,
  assertQuoteScopeCurrent,
  findQuoteLinkForJob,
  loadQuoteVersion,
  StaleQuoteScopeError,
  type ScrewfixApify,
} from '@handy-os/quoting';
import { confirmPreference } from './preference-confirmation';
import { askStopResume } from './stop-resume-check';
import { sendGreetingFollowUp } from './greeting-follow-up';
import { mediaReviewDue } from './media-review';
import { sendBalanceNotices } from './balance-notice';
import { benMissed, ringCallback } from './call-first';
import { weeklyPayoutRun } from './payout-run';
import { materialsImportRun } from './materials-import';
import { refreshQuoteFlex, draftWithQuoteAgent, type QuoteAgentLaneDeps } from './quote-agent-lane';
import type { DeadHandlers, QueueHandlers } from './queue';

export interface HandlerDependencies {
  db: Database;
  leadNudges?: () => LeadNudges | undefined;
  recordings?: Parameters<typeof storeCallRecording>[3];
  /** What tells people. The outbound gate's adapter, when there is one; a fake in tests. */
  notifier: MatchingNotifier;
  /**
   * The gate's providers, for a quote or a job change. Absent in a test that only runs the chain:
   * the notice is then held on Ben's queue, so a missing channel does not silently lose it.
   */
  providers?: Providers | null;
  /** The payment provider whose payments a closed checkout withdraws. The fake, until a live one is built. */
  payments: PaymentProvider;
  /** The bank the weekly run pays handymen through. Null when none is configured: the run then does nothing. */
  payouts?: PayoutProvider | null;
  /** Channel providers for the balance invoice and its reminders. Absent, a reminder is tried again. */
  comms?: GateDeps;
  invoicePdf?: InvoicePdfDelivery;
  /** The customer's web origin: a balance payment comes back to her quote page there. Absent, the provider's own. */
  webBaseUrl?: string;
  completionEvidence?: DocumentStore;
  /** How the offer chain chooses the next handyman, when it is not the plain matcher. */
  offerChain?: OfferChainOptions;
  /** The call bridge Ben is rung through. Absent, a due callback goes on his desk, and Ben's missed call waits for it. */
  bridge?: BridgeDeps;
  /** The quote agent's model and routing (WP5). Absent, a redraft is retried until it is configured. */
  quoteAgent?: QuoteAgentLaneDeps;
  /**
   * The lead agent's turn on a case Ben marked scoped (`leadScopedTurn` in ./lead-agent.ts), for
   * the business the work is for. Absent, the work is retried until the desk is configured.
   */
  scopedCase?: () =>
    | ((context: { businessId: string }, caseFileId: string, releasedItemId?: string) => Promise<unknown>)
    | undefined;
  /** The Apify client the weekly Screwfix crawl runs through. Null when `APIFY_TOKEN` is not set: the import is off. */
  screwfix?: ScrewfixApify | null;
}

export function queueHandlers({
  db,
  notifier,
  providers,
  payments,
  payouts = null,
  comms,
  offerChain,
  bridge,
  recordings,
  invoicePdf,
  webBaseUrl,
  completionEvidence,
  quoteAgent,
  leadNudges,
  scopedCase,
  screwfix = null,
}: HandlerDependencies): QueueHandlers {
  const offers = offerChainWork(db, notifier, offerChain);
  return {
    'lead.nudges.start': async (work, now) => {
      const scheduler = leadNudges?.();
      if (!scheduler) throw new Error('lead nudges are not configured');
      await startApprovedReplyNudges(db, { businessId: work.businessId }, work.payload, scheduler, now);
    },
    'communication.confirm_preference': (work, now) => {
      if (!comms && !providers) throw new Error('preference confirmation transport is not configured');
      return confirmPreference(db, work, now, { gate: comms ?? { providers: providers! } });
    },
    'communication.stop_resume_check': (work, now) => {
      if (!comms && !providers) throw new Error("the stop's question transport is not configured");
      return askStopResume(db, work, now, { gate: comms ?? { providers: providers! } });
    },
    'greeting.follow_up': (work, now) => {
      if (!comms && !providers) throw new Error("the greeting's follow-up transport is not configured");
      return sendGreetingFollowUp(db, work, now, { gate: comms ?? { providers: providers! } });
    },
    'desk.holding_line': (work, now) => {
      if (!providers) throw new Error('the holding line transport is not configured');
      return sendHoldingLine(db, { businessId: work.businessId }, work.payload, {
        providers,
        now: () => now,
      });
    },
    'desk.delivery_unknown_due': (work, now) =>
      withBusiness(db, { businessId: work.businessId }, (scope) =>
        deliveryUnknownDue(scope, work.payload.turnId, systemActor('outbound_gate'), now),
      ),
    'desk.inbound_recovery_due': (work, now) =>
      inboundRecoveryDue(db, { businessId: work.businessId }, work.payload, now),
    'case.released': async (work) => {
      const run = scopedCase?.();
      if (!run) throw new Error('the released turn is not configured');
      return run({ businessId: work.businessId }, work.payload.caseFileId, work.payload.itemId);
    },
    'case.model_retry': async (work, now) => {
      const run = scopedCase?.();
      if (!run) throw new Error('the model retry is not configured');
      const released = await withBusiness(db, { businessId: work.businessId }, (scope) =>
        releaseForModelRetry(scope, { ...work.payload, at: now }),
      );
      if (!released) return 'skipped';
      return run({ businessId: work.businessId }, work.payload.caseFileId, work.payload.itemId);
    },
    'case.scoped': async (work) => {
      const run = scopedCase?.();
      if (!run) throw new Error('the scoped turn is not configured');
      return run({ businessId: work.businessId }, work.payload.caseFileId);
    },
    'media.review_due': (work, now) => mediaReviewDue(db, { businessId: work.businessId }, work.payload, now),
    'call.recording.store': async (work) => {
      if (!recordings) throw new Error('recording storage is not configured');
      await storeCallRecording(db, { businessId: work.businessId }, work.payload.documentId, recordings);
    },
    'call.remind': (work, now) =>
      ringCallback(db, { businessId: work.businessId }, work.payload.exceptionId, bridge, () => now),
    'call.ben_missed': (work, now) =>
      benMissed(db, { businessId: work.businessId }, work.payload.bridgeId, bridge, () => now),
    'offer.start': async (work, now) => {
      const context = { businessId: work.businessId };
      const auto = await withBusiness(db, context, async (scope) => {
        const version = await loadQuoteVersion(scope, work.payload.versionId);
        if (!version || version.jobId !== work.payload.jobId) return null;
        try {
          await assertQuoteScopeCurrent(scope, version);
        } catch (error) {
          if (!(error instanceof StaleQuoteScopeError)) throw error;
          // A superseded draft needs nothing; one held back by newer words is looked at again later.
          await startDraftOfferChain(scope, work.payload, now, offerChain);
          return null;
        }
        const authorized = await authorizeSkuAutoSend(scope, version.id, now);
        await startDraftOfferChain(scope, work.payload, now, offerChain);
        return authorized ? version : null;
      });
      if (auto) {
        const transport = providers ?? comms?.providers;
        if (!transport) throw new Error('auto-send quote delivery has no channel providers');
        // A link that does not go now is retried by the `quote.send_link` this queues.
        await deliverApprovedQuote(db, context, {
          providers: transport,
          jobId: auto.jobId,
          quoteId: auto.quoteId,
          versionId: auto.id,
          now,
          ...(webBaseUrl ? { publicSiteOrigin: webBaseUrl } : {}),
        });
      }
    },
    'quote.send_link': async (work, now) => {
      const transport = providers ?? comms?.providers;
      if (!transport) throw new Error('the quote link has no channel providers');
      const outcome = await retryApprovedQuoteLink(
        db,
        { businessId: work.businessId },
        {
          ...work.payload,
          providers: transport,
          now,
          ...(webBaseUrl ? { publicSiteOrigin: webBaseUrl } : {}),
        },
      );
      if (outcome === 'retry' || outcome === 'exhausted')
        throw new Error(`the quote link has not gone (${outcome})`);
      return outcome;
    },
    'booking.confirm_notice': async (work, now) => {
      const gate = comms ?? (providers ? { providers } : null);
      if (!gate) throw new Error("the booking confirmation's transport is not configured");
      const outcome = await retryBookingConfirmation(
        db,
        { businessId: work.businessId },
        work.payload.bookingId,
        {
          ...gate,
          now: () => now,
        },
      );
      if (outcome === 'retry' || outcome === 'exhausted')
        throw new Error(`the booking confirmation has not gone (${outcome})`);
      return outcome;
    },
    // The quote wait's two clocks (`startQuoteWait`): each reads where the wait has got to and does
    // nothing once the quote has gone. The chain's own timing is not touched.
    'quote.wait_update': (work, now) => {
      const transport = providers ?? comms?.providers;
      if (!transport) throw new Error("the quote wait's update transport is not configured");
      const claim = work.claim;
      return sendQuoteWaitUpdate(db, { businessId: work.businessId }, work.payload, {
        ...comms,
        providers: transport,
        now: () => now,
        ...(claim ? { assertCurrent: (scope) => claim.assertCurrent(scope) } : {}),
      });
    },
    'quote.wait_alert': (work, now) =>
      withBusiness(db, { businessId: work.businessId }, async (scope) => {
        await work.claim?.assertCurrent(scope);
        return raiseQuoteWaitAlert(scope, work.payload, now);
      }),
    'quote.refresh_flex': (work, now) =>
      refreshQuoteFlex(db, { businessId: work.businessId }, work.payload.versionId, quoteAgent ?? {}, now),
    'quote.flex_refresh': (work, now) =>
      refreshQuoteFlex(
        db,
        { businessId: work.businessId },
        work.payload.versionId,
        quoteAgent ?? {},
        now,
        'retain',
      ),
    'quote.flex_renew': (work, now) =>
      refreshQuoteFlex(
        db,
        { businessId: work.businessId },
        work.payload.versionId,
        quoteAgent ?? {},
        now,
        'renew',
      ),
    'quote.redraft': async (work, now) => {
      if (!quoteAgent) throw new Error('the quote agent is not configured');
      const result = await draftWithQuoteAgent(
        db,
        { businessId: work.businessId },
        { jobId: work.payload.jobId, sourceVersionId: work.payload.versionId },
        {
          ...quoteAgent,
          now: () => now,
          assertCurrent: async (scope) => {
            await quoteAgent.assertCurrent?.(scope);
            const source = await loadQuoteVersion(scope, work.payload.versionId);
            if (!source || source.jobId !== work.payload.jobId)
              throw new StaleQuoteScopeError(work.payload.versionId);
            await assertQuoteScopeCurrent(scope, source);
          },
        },
      );
      if (!result.drafted) throw new Error(`the redraft failed: ${result.run.error ?? 'no draft'}`);
      return { versionId: result.drafted.versionId, created: result.drafted.created };
    },
    'offer.notify': (work, now) => offers['offer.notify'](work, now),
    'offer.expire': (work, now) => offers['offer.expire'](work, now),
    'offer.retry': (work, now) => offers['offer.retry'](work, now),
    'offer.hold_lapse': (work, now) => offers['offer.hold_lapse'](work, now),
    'assignment.review': (work, now) =>
      withBusiness(db, { businessId: work.businessId }, (scope) =>
        reviewAcceptedAssignment(scope, work.payload.assignmentId, now),
      ),
    'escalation.notify': (work) => offers['escalation.notify'](work),
    // Ben's notice, then the owner's, for a card that blocks a customer and is still open.
    'desk.waiting_notice': (work, now) => {
      const transport = providers ?? comms?.providers;
      if (!transport) throw new Error("the waiting notice's transport is not configured");
      return sendWaitingNotice(db, { businessId: work.businessId }, work.payload, {
        ...comms,
        providers: transport,
        now: () => now,
      });
    },
    'masked.relay': async (work) => {
      if (!comms) throw new Error('masked.relay has no channel providers');
      return relayMaskedTurn(db, { businessId: work.businessId }, work.payload.turnId, comms);
    },
    'masked.reassigned': async (work) => {
      if (!comms) throw new Error('masked.reassigned has no channel providers');
      return tellCustomerOfNewHandyman(db, { businessId: work.businessId }, work.payload.assignmentId, comms);
    },
    'handyman.notify': async (work, now) => {
      const { jobId, contractorPartyId, kind, subjectId } = work.payload;
      return notifyHandyman(
        db,
        { businessId: work.businessId },
        {
          jobId,
          contractorPartyId,
          kind,
          idempotencyKey: `handyman.${kind}:${subjectId}`,
          ...(kind === 'quote_to_approve' ? { quoteVersionId: subjectId } : {}),
        },
        { providers: providers ?? null, now: () => now },
      );
    },
    // A problem handed to the handyman first has had its two working hours: Ben's card if it still stands.
    'handyman.backstop': async (work, now) => {
      const context = { businessId: work.businessId };
      if (work.payload.reason === 'completion_validation_failed')
        return completionBackstop(
          db,
          context,
          work.payload.jobId,
          completionEvidence ?? invoicePdf?.documents ?? null,
          now,
        );
      return withBusiness(db, context, async (scope) => {
        await work.claim?.assertCurrent(scope);
        return maskedUnclearBackstop(
          scope,
          { turnId: work.payload.subjectId, jobId: work.payload.jobId },
          now,
        );
      });
    },
    // A booked date that cannot stand, or her ask to move it: the date picker goes to her by itself.
    'booking.day_move': (work, now) =>
      runDayMove(db, { businessId: work.businessId }, work.payload, {
        gate: comms ?? (providers ? { providers } : null),
        ...(webBaseUrl ? { webBaseUrl } : {}),
        now,
      }),
    'customer.handyman_assigned': (work, now) =>
      notifyCustomerOfHandyman(db, { businessId: work.businessId }, work.payload.assignmentId, {
        providers: providers ?? null,
        now: () => now,
      }),
    'checkout.expire': (work, now) =>
      withBusiness(db, { businessId: work.businessId }, (scope) =>
        expireCheckout(scope, work.payload.checkoutId, now),
      ),
    // Outside any transaction: the provider is asked after the close has committed.
    'checkout.cancel_payment': async (work) => {
      const checkout = await withBusiness(db, { businessId: work.businessId }, (scope) =>
        loadCheckout(scope, work.payload.checkoutId),
      );
      if (!checkout?.providerReference || checkout.provider !== payments.name) return false;
      if (checkout.status === 'open' || checkout.status === 'paid') return false;
      await payments.cancelPayment(checkout.providerReference);
      return true;
    },
    'invoice.present': async (work, now) => {
      if (!comms || !invoicePdf) throw new Error('invoice.present is not configured');
      const context = { businessId: work.businessId };
      const validated = await revalidateCustomerCompletion(
        db,
        context,
        work.payload.jobId,
        completionEvidence ?? invoicePdf.documents,
      );
      if (validated?.status !== 'passed') return { outcome: 'completion_held' };
      const link = webBaseUrl
        ? await withBusiness(db, context, (scope) => findQuoteLinkForJob(scope, work.payload.jobId))
        : null;
      return presentBalance(
        db,
        context,
        { jobId: work.payload.jobId, by: systemActor('completion_balance') },
        {
          provider: payments,
          pdf: invoicePdf,
          at: now,
          deliver: (notices) => sendBalanceNotices(db, context, notices, { ...comms, now: () => now }),
          ...(link && webBaseUrl
            ? { returnUrl: `${webBaseUrl.replace(/\/+$/, '')}${quotePagePath(link.token)}?paid=1` }
            : {}),
        },
      );
    },
    'materials.import': (work, now) =>
      materialsImportRun(db, { businessId: work.businessId }, now, screwfix, work.claim, work.payload),
    'payout.weekly_run': (work, now) =>
      weeklyPayoutRun(db, { businessId: work.businessId }, work.payload.weekEndingOn, now, payouts),
    // A quoted job's post is its price page going out to the handymen: customer picks' clocks start.
    'feed.post_job': (work, now) =>
      withBusiness(db, { businessId: work.businessId }, async (scope) => {
        const posted = await postJobToFeed(scope, work.payload.jobId, now);
        if (posted === 'posted') await startPicksClocks(scope, work.payload.jobId, now);
        return posted;
      }),
    'picks.offers_close': (work, now) =>
      withBusiness(db, { businessId: work.businessId }, (scope) =>
        closeOffersWindow(scope, work.payload.jobId, now),
      ),
    'picks.ben_owns': (work, now) =>
      withBusiness(db, { businessId: work.businessId }, (scope) =>
        benOwnsJob(scope, work.payload.jobId, now),
      ),
    'picks.unclaimed': (work, now) =>
      withBusiness(db, { businessId: work.businessId }, (scope) =>
        alertUnclaimed(scope, work.payload.claimId, now),
      ),
    'picks.offer_lapse': (work, now) =>
      withBusiness(db, { businessId: work.businessId }, (scope) =>
        lapseOffer(scope, work.payload.offerId, now),
      ),
    // Who hears of a job on the Feed is chosen and recorded first, then each alert goes through the gate on its own.
    'picks.alert': async (work, now) => {
      const context = { businessId: work.businessId };
      const chosen = await withBusiness(db, context, (scope) => choosePicksAlerts(scope, work.payload, now));
      const deps = { providers: providers ?? comms?.providers ?? null, now: () => now };
      const outcomes: Record<string, number> = {};
      for (const alert of chosen) {
        const result = await sendPicksAlert(db, context, alert.alertId, deps);
        outcomes[result.outcome] = (outcomes[result.outcome] ?? 0) + 1;
      }
      return { alerted: chosen.length, outcomes };
    },
    'picks.tell_customer': (work, now) =>
      sendPicksCustomerNotice(db, { businessId: work.businessId }, work.payload, {
        providers: providers ?? comms?.providers ?? null,
        now: () => now,
      }),
    'invoice.remind': async (work, now) => {
      if (!comms) throw new Error('invoice.remind has no channel providers');
      return runInvoiceReminder(
        db,
        { businessId: work.businessId },
        { invoiceId: work.payload.invoiceId, step: work.payload.step, now },
        {
          deliver: (notices) =>
            sendBalanceNotices(db, { businessId: work.businessId }, notices, { ...comms, now: () => now }),
        },
      );
    },
  };
}

/** What the worker does once a job of these types is given up on. */
export function deadQueueHandlers(_deps: Pick<HandlerDependencies, 'db'>): DeadHandlers {
  return {
    'call.recording.store': (work, scope) => escalateCallRecordingInScope(scope, work.payload.documentId),
  };
}
