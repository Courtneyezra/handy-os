/**
 * What the worker runs for each kind of queued work: the whole vocabulary, so a job type with no
 * handler does not compile.
 */
import {
  alertApprover,
  deliveryUnknownDue,
  escalateCallRecordingInScope,
  escalateInboundReceiptInScope,
  retryInboundReceipt,
  maskedUnclearBackstop,
  storeCallRecording,
  notifyCustomerOfHandyman,
  checkMissedCall,
  notifyHandyman,
  sendPicksAlert,
  sendPicksCustomerNotice,
  answerLandlordJoin,
  relayMaskedTurn,
  sendCallAlert,
  checkReady,
  noticeFailureOf,
  payNoticeAwaitsRecord,
  lineCheck,
  ringWaitingCall,
  sendNightVisitAlert,
  sendWaitingNotice,
  tellCustomerOfNewHandyman,
  type BridgeDeps,
  type CustomerMediaDeps,
  type GateDeps,
  type Providers,
  type PushProvider,
} from '@handy-os/comms';
import type { ModelClient } from '@handy-os/agents';
import { queueMaxAttempts, quotePagePath, systemActor, type GrowthDrafter } from '@handy-os/contracts';
import { enqueueJob, withBusiness, type BusinessScope, type Database } from '@handy-os/db';
import { staffReturnDue } from './staff-return';
import {
  CHECKOUT_CLOCK,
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
  chaseFoundWork,
  completionBackstop,
  runAddressAsk,
  paidDayAskDied,
  runAddressCheck,
  runDayMove,
  runDoorWait,
  sendHomeVisitLateNotice,
  sendLateNotice,
  revalidateCustomerCompletion,
  raiseQuoteWaitAlert,
  sendAvailabilityNotice,
  sendQuoteWaitUpdate,
  postJobToFeed,
  alertUnclaimed,
  bookUnpickedFlexible,
  choosePicksAlerts,
  closeInstantCheckout,
  instantPageWhen,
  lapseGap,
  lapseOffer,
  sendGapAsk,
  raiseIfNothingToBook,
  bookWithinLandlordLimit,
  escalateNightVisitRest,
  openNightMakeSafe,
  refundNightVisitCharge,
  retellCustomerOfCancel,
  runNightTick,
  sendNightVisitNotices,
  sendLandlordBookedNotice,
  sendLandlordFinishedNotice,
  sendTenantPickLink,
  endTenantPicks,
  sendHomePaperNotice,
  sendLandlordPlanNotice,
  sendGasCardRenewal,
  clearGrowthPreview,
  lapseGrowthDraft,
  runGrowthWeek,
  runPageIndexing,
  runSearchConsoleRead,
  runMapsRankRead,
  runAdScan,
  runCampaignBrief,
  type TregCaller,
  type MapsRankConfig,
  type SearchConsole,
  recheckLonePay,
} from '@handy-os/orchestration';
import {
  retryBookingConfirmation,
  runBookingReminders,
  runWeekNudges,
  sendBookingReminder,
  sendWeekConfirmed,
  sendWeekNudge,
  sendHomeVisitCalledOff,
  sendHomeVisitReport,
  sendHomeWishNotice,
} from '@handy-os/scheduling';
import { inboundRecoveryDue, sendHoldingLine } from './failure-holding';
import { startApprovedReplyNudges } from './lead-agent';
import { sendLandlordEmergencyNotice, sendLandlordReminder } from './landlord-reminder';
import { sendQuoteFollowUp } from './quote-follow-up';
import {
  raiseDeadRetryRecovery,
  raiseLateVisit,
  releaseForDraftRetry,
  releaseForModelRetry,
  returnToDesk,
} from '@handy-os/desk';
import type { LeadNudges } from './dbos/lead-nudges';
import {
  retryApprovedQuoteLink,
  type QuoteMessageComposer,
  assertQuoteScopeCurrent,
  findQuoteLinkForJob,
  loadQuoteVersion,
  StaleQuoteScopeError,
  type ScrewfixApify,
} from '@handy-os/quoting';
import { confirmPreference } from './preference-confirmation';
import { summariseCall } from './call-summary';
import { priceFoundWorkJob, type FoundWorkDeps } from './found-work';
import {
  escalateUnpricedFinding,
  priceHomeIssue,
  escalateUnpricedIssue,
  priceVisitFinding,
} from './home-visit-findings';
import { readRoomClip } from './home-visit-room';
import { readReturnedPaper } from './team-paper';
import { askStopResume } from './stop-resume-check';
import { sendGreetingFollowUp } from './greeting-follow-up';
import { mediaReviewDue } from './media-review';
import { sendBalanceNotices } from './balance-notice';
import { benMissed, lineNotice, ringCallback, ringCallbackFollowUp } from './call-first';
import { weeklyPayoutRun } from './payout-run';
import { weeklyMeasuringAgent } from './measuring-agent-run';
import { nightlyDeskScore } from './desk-score-run';
import { materialsImportRun } from './materials-import';
import { restartQuoteDraft } from './restart-quote';
import { priceNightVisitRest } from './night-visit-rest';
import { refreshQuoteFlex, draftWithQuoteAgent, type QuoteAgentLaneDeps } from './quote-agent-lane';
import type { DeadHandlers, QueueHandlers, QueueWork } from './queue';

export interface HandlerDependencies {
  db: Database;
  leadNudges?: () => LeadNudges | undefined;
  recordings?: Parameters<typeof storeCallRecording>[3];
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
  /** The call bridge Ben is rung through. Absent, a due callback goes on his desk, and Ben's missed call waits for it. */
  bridge?: BridgeDeps;
  /** The quote agent's model and routing (WP5). Absent, a redraft is retried until it is configured. */
  quoteAgent?: QuoteAgentLaneDeps;
  /** The model that writes a stored call's short summary. Absent, calls read without one. */
  callSummaries?: ModelClient;
  /** Writes quote follow-ups for the customer. Without it the approved fixed words go. */
  quoteFollowUps?: ModelClient;
  /** Words the pages and offers the growth skill drafts each week. Absent, the week drafts nothing. */
  growthDrafter?: GrowthDrafter;
  /** The time the growth week reads once it holds the diary locks. Absent, the real clock. */
  clock?: () => Date;
  /** The photo description route, for extra work a handyman photographed and a paper he sent back. */
  describeMedia?: FoundWorkDeps['describe'];
  /** The provider his photos are copied from and the store they are kept in. Absent, a paper he sent back waits. */
  customerMedia?: CustomerMediaDeps;
  /**
   * Writes the quote message to the framework for the queued send (`quoteMessageComposer` in
   * @handy-os/agents), the same composer as every other delivery. Absent, the short fixed message goes.
   */
  quoteMessage?: QuoteMessageComposer;
  /**
   * The lead agent's turn on a case Ben marked scoped (`leadScopedTurn` in ./lead-agent.ts), for
   * the business the work is for. Absent, the work is retried until the desk is configured.
   */
  scopedCase?: () =>
    | ((context: { businessId: string }, caseFileId: string, releasedItemId?: string) => Promise<unknown>)
    | undefined;
  /** What the office's call alerts are pushed through. Null when no token is configured: none is sent. */
  push?: PushProvider | null;
  /** The Apify client the weekly Screwfix crawl runs through. Null when `APIFY_TOKEN` is not set: the import is off. */
  screwfix?: ScrewfixApify | null;
  /** The Search Console client the weekly read runs through. Null with no key, and always on staging: nothing is read. */
  searchConsole?: SearchConsole | null;
  /** The weekly Google Maps rank check; null when it is off (no key, or staging). */
  mapsRank?: MapsRankConfig | null;
  /** The one treg caller the monthly rival-ad scan sends through; null with no token, and always on staging: nothing is sent. */
  treg?: TregCaller | null;
  /** The business's own website hosts, left out of the rivals the ad scan looks up. */
  ownSites?: readonly string[];
  /** Fires when the worker begins to shut down; the weekly indexing check stops its requests at once. */
  shutdown?: AbortSignal;
  /** The live website's address and the fetch that reads it, for the weekly indexing check. */
  website?: { origin: string; fetchImpl?: typeof fetch } | null;
}

export function queueHandlers({
  db,
  providers,
  payments,
  payouts = null,
  comms,
  bridge,
  recordings,
  invoicePdf,
  webBaseUrl,
  completionEvidence,
  quoteAgent,
  describeMedia,
  customerMedia,
  callSummaries,
  quoteFollowUps,
  growthDrafter,
  clock = () => new Date(),
  quoteMessage,
  leadNudges,
  scopedCase,
  push = null,
  screwfix = null,
  searchConsole = null,
  mapsRank = null,
  treg = null,
  ownSites = [],
  shutdown,
  website = null,
}: HandlerDependencies): QueueHandlers {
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
    'case.staff_return': async (work, now) => {
      // The waiting customer's message is read again by the normal intake; its answer restarts the quote
      // follow-ups as any answer does. Only a release with nobody waiting restarts them directly (the API).
      const returned = await withBusiness(db, { businessId: work.businessId }, (scope) =>
        returnToDesk(scope, { ...work.payload, at: now, dueAt: staffReturnDue }),
      );
      return returned.outcome === 'run' ? 'ran' : 'skipped';
    },
    'case.draft_retry': async (work, now) => {
      const run = scopedCase?.();
      if (!run) throw new Error('the draft retry is not configured');
      const released = await withBusiness(db, { businessId: work.businessId }, (scope) =>
        releaseForDraftRetry(scope, { ...work.payload, at: now }),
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
    'inbound.message.retry': (work, now) =>
      retryInboundReceipt(db, { businessId: work.businessId }, work.payload.receiptId, { now: () => now }),
    'call.recording.store': async (work) => {
      if (!recordings) throw new Error('recording storage is not configured');
      return storeCallRecording(db, { businessId: work.businessId }, work.payload.documentId, recordings);
    },
    'call.summarise': async (work, now) => {
      if (!callSummaries) return 'skipped';
      return summariseCall(db, { businessId: work.businessId }, work.payload.turnId, {
        client: callSummaries,
        now,
      });
    },
    'call.remind': (work, now) =>
      ringCallback(db, { businessId: work.businessId }, work.payload.exceptionId, bridge, () => now),
    'call.follow_up': (work, now) =>
      ringCallbackFollowUp(db, { businessId: work.businessId }, work.payload.exceptionId, bridge, () => now),
    'call.ben_missed': (work, now) =>
      benMissed(db, { businessId: work.businessId }, work.payload.bridgeId, bridge, () => now),
    'call.missed_check': (work, now) =>
      checkMissedCall(db, { businessId: work.businessId }, work.payload.bridgeId, { now: () => now }),
    'night_visit.alert_ben': (work, now) =>
      sendNightVisitAlert(db, { businessId: work.businessId }, work.payload, { push, now: () => now }),
    'night_visit.refund_charge': (work, now) =>
      refundNightVisitCharge(
        { db, context: { businessId: work.businessId }, provider: payments },
        work.payload,
        now,
      ),
    'night_visit.tick': (work, now) =>
      withBusiness(db, { businessId: work.businessId }, async (scope) => {
        await work.claim?.assertCurrent(scope);
        return runNightTick(scope, work.payload, now);
      }),
    'night_visit.told': async (work, now) => {
      const gate = comms ?? (providers ? { providers } : null);
      if (!gate) throw new Error("the night visit's notice has no transport configured");
      return sendNightVisitNotices(db, { businessId: work.businessId }, work.payload, {
        ...gate,
        now: () => now,
      });
    },
    'call.alert': (work, now) =>
      sendCallAlert(db, { businessId: work.businessId }, work.payload, { push, now: () => now }),
    'call.ready_check': (work, now) =>
      checkReady(db, { businessId: work.businessId }, work.payload, { push, now: () => now }),
    'call.line_check': (work, now) =>
      lineCheck(db, { businessId: work.businessId }, work.payload, { now: () => now }),
    'call.line_notice': (work, now) =>
      lineNotice(db, { businessId: work.businessId }, work.payload.bridgeId, bridge, () => now),
    'call.ring': async (work, now) => {
      // With no voice provider nothing can ring, and ringWaitingCall makes the call a miss.
      const outcome = await ringWaitingCall(db, { businessId: work.businessId }, work.payload, {
        publicBaseUrl: '',
        ...bridge,
        now: () => now,
      });
      // A call a newer message or a takeover superseded is ended here (a state change), while the same
      // word from any other handler means nothing was done.
      return outcome === 'refused' ? 'superseded' : outcome;
    },
    'home_visit.report': (work, now) => {
      const transport = providers ?? comms?.providers;
      if (!transport) throw new Error("the visit report's transport is not configured");
      return sendHomeVisitReport(
        db,
        { businessId: work.businessId },
        { ...work.payload, attempt: work.attempt },
        { providers: transport, now: () => now, ...(webBaseUrl ? { publicSiteOrigin: webBaseUrl } : {}) },
      );
    },
    'home_visit.called_off': (work, now) => {
      const transport = providers ?? comms?.providers;
      if (!transport) throw new Error("the visit notice's transport is not configured");
      return sendHomeVisitCalledOff(db, { businessId: work.businessId }, work.payload, {
        providers: transport,
        now: () => now,
      });
    },
    'home_visit.late_notice': async (work, now) => {
      const gate = comms ?? (providers ? { providers } : null);
      if (!gate) throw new Error("the running-late notice's transport is not configured");
      const outcome = await sendHomeVisitLateNotice(db, { businessId: work.businessId }, work.payload, {
        gate,
        now,
      });
      if (outcome === 'retry' || outcome === 'exhausted')
        throw new Error(`the running-late notice has not gone (${outcome})`);
      return outcome;
    },
    'home_visit.room_read': (work) =>
      readRoomClip(db, { businessId: work.businessId }, work.payload, { describe: describeMedia }),
    'home_visit.finding': (work, now) => {
      if (!quoteAgent) throw new Error('the quote agent is not configured');
      return priceVisitFinding(db, { businessId: work.businessId }, work.payload, now, {
        quoteAgent,
        describe: describeMedia,
      });
    },
    'night_visit.price_rest': (work, now) => {
      if (!quoteAgent) throw new Error('the quote agent is not configured');
      return priceNightVisitRest(db, { businessId: work.businessId }, work.payload, now, {
        quoteAgent,
        describe: describeMedia,
      });
    },
    'home_issue.price': (work, now) => {
      if (!quoteAgent) throw new Error('the quote agent is not configured');
      return priceHomeIssue(db, { businessId: work.businessId }, work.payload, now, {
        quoteAgent,
      });
    },
    'home_issue.tenant_notice': async (work, now) => {
      const gate = comms ?? (providers ? { providers } : null);
      if (!gate) throw new Error("the tenant's request notice transport is not configured");
      return sendHomeWishNotice(db, { businessId: work.businessId }, work.payload, {
        ...gate,
        now: () => now,
      });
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
          ...(quoteMessage ? { compose: quoteMessage } : {}),
          pageStart: instantPageWhen,
        },
      );
      if (outcome === 'retry' || outcome === 'exhausted')
        throw new Error(`the quote link has not gone (${unsentOn(work, outcome)})`);
      return outcome;
    },
    'quote.follow_up': (work, now) => {
      const gate = comms ?? (providers ? { providers } : null);
      if (!gate) throw new Error("the quote's follow-up transport is not configured");
      return sendQuoteFollowUp(db, work, now, {
        gate,
        ...(quoteFollowUps ? { writer: quoteFollowUps } : {}),
        ...(webBaseUrl ? { publicSiteOrigin: webBaseUrl } : {}),
      });
    },
    'landlord.price_reminder': (work, now) => {
      const gate = comms ?? (providers ? { providers } : null);
      if (!gate) throw new Error("the landlord reminder's transport is not configured");
      return sendLandlordReminder(db, work, now, {
        gate,
        ...(webBaseUrl ? { publicSiteOrigin: webBaseUrl } : {}),
      });
    },
    'landlord.emergency_notice': (work, now) => {
      const gate = comms ?? (providers ? { providers } : null);
      if (!gate) throw new Error("the landlord's emergency notice has no transport configured");
      return sendLandlordEmergencyNotice(db, work, now, { gate });
    },
    'landlord_plan.notice': (work, now) => {
      const gate = comms ?? (providers ? { providers } : null);
      if (!gate) throw new Error("the landlord plan's notice has no transport configured");
      return sendLandlordPlanNotice(db, { businessId: work.businessId }, work.payload, {
        ...gate,
        now: () => now,
        ...(webBaseUrl ? { publicSiteOrigin: webBaseUrl } : {}),
      });
    },
    'gas_card.renewal': async (work, now) => {
      const gate = comms ?? (providers ? { providers } : null);
      if (!gate) throw new Error("the Gas Safe card ask's transport is not configured");
      const outcome = await sendGasCardRenewal(db, { businessId: work.businessId }, work.payload, {
        ...gate,
        ...(webBaseUrl ? { publicSiteOrigin: webBaseUrl } : {}),
        now: () => now,
      });
      if (outcome === 'retry') throw new Error('the Gas Safe card ask has not gone yet');
      return outcome;
    },
    'home_paper.notice': (work, now) => {
      const gate = comms ?? (providers ? { providers } : null);
      if (!gate) throw new Error("the home paper's notice has no transport configured");
      return sendHomePaperNotice(db, { businessId: work.businessId }, work.payload, {
        ...gate,
        now: () => now,
        ...(webBaseUrl ? { publicSiteOrigin: webBaseUrl } : {}),
      });
    },
    'landlord_plan.auto_book': async (work, now) => {
      const money = { db, context: { businessId: work.businessId }, provider: payments };
      // An emergency out of hours that someone on call can take is met by a make-safe visit first;
      // otherwise, and once that visit is over, the repair is booked as it always was.
      if ((await openNightMakeSafe(money, { jobId: work.payload.jobId }, now)) === 'opened') return 'waiting';
      return bookWithinLandlordLimit(money, work.payload, now);
    },
    'landlord_plan.booked_notice': (work, now) => {
      const gate = comms ?? (providers ? { providers } : null);
      if (!gate) throw new Error("the landlord's booking notice has no transport configured");
      return sendLandlordBookedNotice(db, { businessId: work.businessId }, work.payload, {
        ...gate,
        now: () => now,
        ...(webBaseUrl ? { publicSiteOrigin: webBaseUrl } : {}),
      });
    },
    'landlord.finished_notice': (work, now) => {
      const gate = comms ?? (providers ? { providers } : null);
      if (!gate) throw new Error("the landlord's finished-work notice has no transport configured");
      return sendLandlordFinishedNotice(db, { businessId: work.businessId }, work.payload.jobId, {
        ...gate,
        now: () => now,
        ...(webBaseUrl ? { publicSiteOrigin: webBaseUrl } : {}),
      });
    },
    'tenant_picks.link_notice': async (work, now) => {
      const gate = comms ?? (providers ? { providers } : null);
      if (!gate) throw new Error("the tenant's pick link has no transport configured");
      const outcome = await sendTenantPickLink(db, { businessId: work.businessId }, work.payload, {
        ...gate,
        now: () => now,
        ...(webBaseUrl ? { publicSiteOrigin: webBaseUrl } : {}),
      });
      if (outcome === 'retry') throw new Error('the tenant pick link has not gone');
      return outcome;
    },
    'tenant_picks.window_end': (work, now) =>
      withBusiness(db, { businessId: work.businessId }, (scope) =>
        endTenantPicks(scope, work.payload.jobId, now),
      ),
    'job.cancelled_notice': async (work, now) => {
      const gate = comms ?? (providers ? { providers } : null);
      if (!gate) throw new Error("the cancelled job's message has no transport configured");
      const outcome = await retellCustomerOfCancel(db, { businessId: work.businessId }, work.payload, {
        ...gate,
        now: () => now,
      });
      if (outcome === 'retry' || outcome === 'exhausted')
        throw new Error(`the cancelled job's message has not gone (${unsentOn(work, outcome)})`);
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
        work.payload.moveId,
      );
      if (outcome === 'retry' || outcome === 'exhausted')
        throw new Error(`the booking confirmation has not gone (${unsentOn(work, outcome)})`);
      return outcome;
    },
    'lone_pay.recheck': (work, now) =>
      withBusiness(db, { businessId: work.businessId }, (scope) =>
        recheckLonePay(scope, { jobId: work.payload.jobId, now }),
      ),
    'availability.nudge_run': (work, now) =>
      runWeekNudges(db, { businessId: work.businessId }, work.payload.day, now),
    'availability.nudge': async (work, now) => {
      const gate = comms ?? (providers ? { providers } : null);
      if (!gate) throw new Error("the weekly question's transport is not configured");
      const outcome = await sendWeekNudge(db, { businessId: work.businessId }, work.payload, {
        ...gate,
        ...(webBaseUrl ? { publicSiteOrigin: webBaseUrl } : {}),
        now: () => now,
      });
      if (outcome === 'retry' || outcome === 'exhausted')
        throw new Error(`the weekly question has not gone (${outcome})`);
      return outcome;
    },
    'availability.week_confirmed': async (work, now) => {
      const gate = comms ?? (providers ? { providers } : null);
      if (!gate) throw new Error("the weekly question's transport is not configured");
      const outcome = await sendWeekConfirmed(db, { businessId: work.businessId }, work.payload, {
        ...gate,
        now: () => now,
      });
      if (outcome === 'retry' || outcome === 'exhausted')
        throw new Error(`the weekly question's thanks have not gone (${outcome})`);
      return outcome;
    },
    'team.paper_returned': (work, now) => {
      const gate = comms ?? (providers ? { providers } : null);
      if (!gate || !customerMedia || !describeMedia)
        throw new Error('the reading of a paper a handyman sent back is not configured');
      return readReturnedPaper(db, { businessId: work.businessId }, work.payload, now, {
        gate,
        media: customerMedia,
        describe: describeMedia,
      });
    },
    'booking.reminder_run': (work, now) =>
      runBookingReminders(db, { businessId: work.businessId }, work.payload.day, now),
    'booking.reminder': async (work, now) => {
      const gate = comms ?? (providers ? { providers } : null);
      if (!gate) throw new Error("the booking reminder's transport is not configured");
      const outcome = await sendBookingReminder(db, { businessId: work.businessId }, work.payload, {
        ...gate,
        now: () => now,
      });
      if (outcome === 'retry' || outcome === 'exhausted')
        throw new Error(`the booking reminder has not gone (${outcome})`);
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
    'quote.tell_availability': async (work, now) => {
      const transport = providers ?? comms?.providers;
      if (!transport) throw new Error("the availability notice's transport is not configured");
      const claim = work.claim;
      const result = await sendAvailabilityNotice(db, { businessId: work.businessId }, work.payload, {
        ...comms,
        providers: transport,
        now: () => now,
        ...(webBaseUrl ? { publicSiteOrigin: webBaseUrl } : {}),
        ...(claim ? { assertCurrent: (scope) => claim.assertCurrent(scope) } : {}),
      });
      // The sweep asks once for a version, so a job that finished without an address would never be told.
      const noAddress = result.outcome === 'skipped' && result.reason === 'no_site';
      if (noAddress || result.outcome === 'retry' || result.outcome === 'exhausted')
        throw new Error(`the availability notice has not gone (${noAddress ? 'no_site' : result.outcome})`);
      return result;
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
    'quote.restart': async (work, now) => {
      if (!quoteAgent) throw new Error('the quote agent is not configured');
      return restartQuoteDraft(db, { businessId: work.businessId }, work.payload, {
        ...quoteAgent,
        now: () => now,
      });
    },
    // Ben's notice, then the owner's, for a card that blocks a customer and is still open.
    'extra.price': (work, now) => {
      if (!quoteAgent) throw new Error('the quote agent is not configured');
      const transport = providers ?? comms?.providers;
      return priceFoundWorkJob(db, { businessId: work.businessId }, work.payload, now, {
        quoteAgent,
        describe: describeMedia,
        ...(transport ? { gate: { providers: transport } } : {}),
      });
    },
    'extra.chase': (work, now) => chaseFoundWork(db, { businessId: work.businessId }, work.payload, now),
    'extra.alert': (work, now) => {
      const transport = providers ?? comms?.providers;
      if (!transport) throw new Error("the extra work alert's transport is not configured");
      return alertApprover(db, { businessId: work.businessId }, work.payload, {
        providers: transport,
        now: () => now,
      });
    },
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
    'landlord.join': async (work, now) => {
      const gate = comms ?? (providers ? { providers } : null);
      if (!gate) throw new Error('landlord.join has no channel providers');
      await answerLandlordJoin(db, { businessId: work.businessId }, work.payload.turnId, {
        ...gate,
        now: () => now,
        publicSiteOrigin: webBaseUrl,
      });
    },
    'masked.reassigned': async (work) => {
      if (!comms) throw new Error('masked.reassigned has no channel providers');
      return tellCustomerOfNewHandyman(db, { businessId: work.businessId }, work.payload.assignmentId, comms);
    },
    'handyman.notify': async (work, now) => {
      const { jobId, contractorPartyId, kind, subjectId, about, answerWithinMinutes, round } = work.payload;
      return notifyHandyman(
        db,
        { businessId: work.businessId },
        {
          jobId,
          contractorPartyId,
          kind,
          subjectId,
          ...(about ? { about } : {}),
          ...(answerWithinMinutes ? { answerWithinMinutes } : {}),
          // A night visit is asked of each handyman in turn and repeated: each ask is its own message.
          idempotencyKey:
            kind === 'night_visit'
              ? `handyman.night_visit:${subjectId}:${contractorPartyId}:${round ?? 0}`
              : // A complaint chased again is a message of its own, never the first notice replayed.
                kind === 'complaint' && round
                ? `handyman.complaint:${subjectId}:chase${round}`
                : `handyman.${kind}:${subjectId}`,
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
    // The handyman has waited at the door for the customer's early-start yes: Ben has the card if none came.
    'job.early_start_door_wait': (work, now) =>
      runDoorWait(db, { businessId: work.businessId }, work.payload, now),
    'booking.address_ask': async (work, now) => {
      const outcome = await runAddressAsk(db, { businessId: work.businessId }, work.payload, {
        gate: comms ?? (providers ? { providers } : null),
        ...(webBaseUrl ? { webBaseUrl } : {}),
        now,
      });
      if (outcome === 'retry' || outcome === 'exhausted')
        throw new Error(`the message about the address has not gone (${unsentOn(work, outcome)})`);
      return outcome;
    },
    'booking.address_check': (work, now) =>
      runAddressCheck(db, { businessId: work.businessId }, work.payload, now),
    // Nothing is sent for a paid job with no day: one still waiting on that lost day is Ben's card.
    'booking.paid_day_ask': (work, now) =>
      withBusiness(db, { businessId: work.businessId }, (scope) => paidDayAskDied(scope, work.payload, now)),
    'booking.paid_day_fallback': (work, now) =>
      withBusiness(db, { businessId: work.businessId }, (scope) => paidDayAskDied(scope, work.payload, now)),
    'booking.late_notice': async (work, now) => {
      const gate = comms ?? (providers ? { providers } : null);
      if (!gate) throw new Error("the running-late notice's transport is not configured");
      const outcome = await sendLateNotice(db, { businessId: work.businessId }, work.payload, {
        gate,
        ...(webBaseUrl ? { webBaseUrl } : {}),
        now,
      });
      if (outcome === 'retry' || outcome === 'exhausted')
        throw new Error(`the running-late notice has not gone (${outcome})`);
      return outcome;
    },
    'customer.handyman_assigned': (work, now) =>
      notifyCustomerOfHandyman(db, { businessId: work.businessId }, work.payload.assignmentId, {
        providers: providers ?? null,
        now: () => now,
      }),
    'checkout.expire': (work, now) =>
      withBusiness(db, { businessId: work.businessId }, async (scope) => {
        const { checkoutId } = work.payload;
        const expired = await expireCheckout(scope, checkoutId, now);
        const released = await closeInstantCheckout(scope, { checkoutId, by: CHECKOUT_CLOCK }, now);
        // A checkout already closed can still hold a claim's day; that release is the rule's action too.
        return expired || released ? 'expired' : 'unchanged';
      }),
    // The provider is asked outside any transaction, after the close has committed.
    'checkout.cancel_payment': async (work, now) => {
      const closed = await withBusiness(db, { businessId: work.businessId }, async (scope) => {
        // Every close but a refused payment queues this, a replaced or superseded checkout's among them.
        const released = await closeInstantCheckout(
          scope,
          { checkoutId: work.payload.checkoutId, by: CHECKOUT_CLOCK },
          now,
        );
        return { released, checkout: await loadCheckout(scope, work.payload.checkoutId) };
      });
      // A day released here is the rule's action whether or not the provider had a payment to cancel.
      const { checkout, released } = closed;
      if (!checkout?.providerReference || checkout.provider !== payments.name) return released;
      if (checkout.status === 'open' || checkout.status === 'paid') return released;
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
    'growth.draft_lapse': (work, now) =>
      withBusiness(db, { businessId: work.businessId }, (scope) =>
        lapseGrowthDraft(scope, work.payload.draftId, now),
      ),
    'growth.search_console': async (work, now) => {
      if (!searchConsole) return { outcome: 'skipped' as const };
      return runSearchConsoleRead(
        db,
        { businessId: work.businessId },
        {
          client: searchConsole,
          now,
          runOn: work.payload.runOn,
          ...(work.claim ? { assertCurrent: (scope) => work.claim!.assertCurrent(scope) } : {}),
        },
      );
    },
    'growth.maps_rank': async (work, now) => {
      if (!mapsRank) return { outcome: 'skipped' as const };
      return runMapsRankRead(
        db,
        { businessId: work.businessId },
        {
          config: mapsRank,
          now,
          runOn: work.payload.runOn,
          ...(work.claim ? { assertCurrent: (scope) => work.claim!.assertCurrent(scope) } : {}),
        },
      );
    },
    'growth.ad_scan': async (work, now) => {
      if (!treg) return { outcome: 'skipped' as const };
      const claim = work.claim
        ? { assertCurrent: (scope: BusinessScope) => work.claim!.assertCurrent(scope) }
        : {};
      const scan = await runAdScan(
        db,
        { businessId: work.businessId },
        { treg, now, runOn: work.payload.runOn, ownSites, ...claim },
      );
      // A stop (the cap, a refusal) is told once by treg's own record; the brief waits for a scan that kept ads.
      if (scan.outcome === 'stopped' || !growthDrafter) return scan;
      const brief = await runCampaignBrief(
        db,
        { businessId: work.businessId },
        { now, runOn: work.payload.runOn, drafter: growthDrafter, ...claim },
      );
      return { ...scan, brief };
    },
    'growth.page_indexing': async (work, now) => {
      if (!searchConsole || !website) return { outcome: 'skipped' as const };
      return runPageIndexing(
        db,
        { businessId: work.businessId },
        {
          client: searchConsole,
          now,
          runOn: work.payload.runOn,
          pages: website,
          ...(shutdown ? { signal: shutdown } : {}),
          ...(work.claim ? { assertCurrent: (scope) => work.claim!.assertCurrent(scope) } : {}),
        },
      );
    },
    'growth.weekly': async (work, now) => {
      if (!growthDrafter) return { outcome: 'skipped' as const };
      const week = await runGrowthWeek(
        db,
        { businessId: work.businessId },
        {
          now,
          runOn: work.payload.runOn,
          drafter: growthDrafter,
          clock,
          ...(work.claim ? { assertCurrent: (scope) => work.claim!.assertCurrent(scope) } : {}),
        },
      );
      // A week that drafted nothing, or was switched off, did nothing the decision record should show.
      return { ...week, outcome: week.drafted.length ? ('drafted' as const) : ('nothing' as const) };
    },
    'desk_score.nightly': (work, now) =>
      nightlyDeskScore(db, { businessId: work.businessId }, now, work.payload.day),
    'growth.preview_clear': (work, now) =>
      withBusiness(db, { businessId: work.businessId }, (scope) =>
        clearGrowthPreview(scope, work.payload.draftId, now),
      ),
    'measuring_agent.weekly': (work, now) =>
      weeklyMeasuringAgent(db, { businessId: work.businessId }, now, work.payload.runOn),
    'payout.weekly_run': (work, now) =>
      weeklyPayoutRun(db, { businessId: work.businessId }, work.payload.weekEndingOn, now, payouts),
    // A quoted job's post is made as its price page goes out: one with nothing to book there is Ben's.
    'feed.post_job': (work, now) =>
      withBusiness(db, { businessId: work.businessId }, async (scope) => {
        const posted = await postJobToFeed(scope, work.payload.jobId, now);
        if (posted === 'posted') await raiseIfNothingToBook(scope, work.payload.jobId, now);
        return posted;
      }),
    // Retired clocks: one queued before handymen's prices were retired finishes with nothing done.
    'picks.no_offer_alert': async () => 'retired',
    'picks.offers_close': async () => 'retired',
    'picks.ben_owns': async () => 'retired',
    'picks.unclaimed': (work, now) =>
      withBusiness(db, { businessId: work.businessId }, (scope) =>
        alertUnclaimed(scope, work.payload.claimId, now),
      ),
    'picks.flex_due': (work, now) =>
      withBusiness(db, { businessId: work.businessId }, (scope) =>
        bookUnpickedFlexible(scope, work.payload.claimId, now),
      ),
    'picks.offer_lapse': (work, now) =>
      withBusiness(db, { businessId: work.businessId }, (scope) =>
        lapseOffer(scope, work.payload.offerId, now),
      ),
    'picks.gap_ask': (work, now) =>
      sendGapAsk(db, { businessId: work.businessId }, work.payload.offerId, {
        providers: providers ?? comms?.providers ?? null,
        now: () => now,
        ...(webBaseUrl ? { webBaseUrl } : {}),
      }),
    'picks.gap_lapse': (work, now) =>
      withBusiness(db, { businessId: work.businessId }, (scope) =>
        lapseGap(scope, work.payload.offerId, now),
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

/**
 * Why a keyed send's job has not sent it on this try. Its last try leaves nothing to try again, so a
 * send that would be retried is spent, as one out of keys is: the job dies saying `exhausted`
 * whichever key that try used, and the error sweep keeps one tag for one failure. The quote link,
 * the booking confirmation and the address ask often begin with no try made at once, so their last
 * try need not reach their last key.
 */
const unsentOn = (work: QueueWork, outcome: 'retry' | 'exhausted') =>
  outcome === 'retry' && work.attempt >= queueMaxAttempts(work.type) ? 'exhausted' : outcome;

const deadRetry = <T extends 'case.model_retry' | 'case.draft_retry'>(
  job: T,
  work: QueueWork<T>,
  scope: BusinessScope,
  at: Date,
) =>
  raiseDeadRetryRecovery(scope, {
    ...work.payload,
    job,
    attempts: work.attempt,
    by: systemActor('desk'),
    at,
  });

/** How long after it ran out of tries a changed-work notice held for its pay is looked at again. */
const NOTICE_RESUME_AFTER_MS = 60 * 60 * 1000;

/** What the worker does once a job of these types is given up on. */
export function deadQueueHandlers(_deps: Pick<HandlerDependencies, 'db'>): DeadHandlers {
  return {
    'call.recording.store': (work, scope) => escalateCallRecordingInScope(scope, work.payload.documentId),
    'inbound.message.retry': (work, scope, at) =>
      escalateInboundReceiptInScope(scope, {
        receiptId: work.payload.receiptId,
        attempts: work.attempt,
        at,
      }),
    // A notice of changed work that ran out of tries waiting for its pay stays the same notice: it is queued
    // again, unchanged and under the same message key, so the gate sends it once with the amount once
    // recorded. Ben closing its card ends it.
    'handyman.notify': async (work, scope, at) => {
      const { kind, subjectId } = work.payload;
      if (kind !== 'work_changed' && kind !== 'extra_visit_booked') return;
      const key = `handyman.${kind}:${subjectId}`;
      // Its final failure was a wait for pay, or a worker losing its lease: the resumed try sends it with
      // its amount once recorded (before or after this callback) and holds it for Ben when still unrecorded.
      // A closed card, an answer the gate already holds for the key, an unmatched older notice, a notice of no accepted change and a notice that failed
      // for another reason are not resumed.
      const held = await payNoticeAwaitsRecord(
        scope,
        {
          jobId: work.payload.jobId,
          contractorPartyId: work.payload.contractorPartyId,
          subjectId,
          idempotencyKey: key,
        },
        at,
        noticeFailureOf(work.lastError),
      );
      if (!held) return;
      await enqueueJob(
        scope,
        {
          type: 'handyman.notify',
          payload: work.payload,
          dedupeKey: `handyman.${kind}:${subjectId}:resume:${work.id}`,
          runAt: new Date(at.getTime() + NOTICE_RESUME_AFTER_MS),
        },
        at,
      );
    },
    'case.model_retry': (work, scope, at) => deadRetry('case.model_retry', work, scope, at),
    'case.draft_retry': (work, scope, at) => deadRetry('case.draft_retry', work, scope, at),
    // An ask or its fallback that failed, or an older worker discarded, leaves the day Ben's to find.
    'booking.paid_day_ask': (work, scope, at) => paidDayAskDied(scope, work.payload, at),
    'booking.paid_day_fallback': (work, scope, at) => paidDayAskDied(scope, work.payload, at),
    'home_visit.finding': (work, scope, at) => escalateUnpricedFinding(scope, work.payload, at),
    'home_issue.price': (work, scope, at) => escalateUnpricedIssue(scope, work.payload, at),
    'night_visit.price_rest': (work, scope, at) => escalateNightVisitRest(scope, work.payload, at),
    'home_visit.late_notice': async (work, scope, at) => {
      const { visitId, day, fits } = work.payload;
      const by = systemActor('running_late');
      const raised = [
        ...(fits ? [] : [await raiseLateVisit(scope, { visitId, day, why: 'no_fit', by, at })]),
        await raiseLateVisit(scope, { visitId, day, why: 'untold', by, at }),
      ];
      return raised.some(Boolean);
    },
  };
}
