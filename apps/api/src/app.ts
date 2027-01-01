/**
 * The API as one app: the routes of the contract under /v1, behind the auth middleware, with Clerk's
 * webhook and the customer's quote page mounted apart from them.
 *
 * Every /v1 route is in `API_ROUTES` (@handy-os/contracts). A read is served the same way: the request
 * must be someone (401), they must hold one of the route's capabilities (403, asked of `can`), the
 * work runs in their business and no other (`withBusiness`), and the answer is held to the route's
 * schema before it leaves. A route is a read unless it says POST. `placeCall` places a bridged call,
 * the handyman's message leaves through the one outbound gate, a quote is approved or edited only
 * through the one price writer, Ben's putting a held message on its job sends nothing, and the job
 * commands take a booked job to done.
 *
 * The quote page is not behind a login (quote-page.ts): its link's token is the credential, and its
 * payment webhook proves itself by signature. It is mounted only when the app is given what it needs.
 */
import {
  closeHeldTurn,
  MaskedNumberError,
  readBenCalls,
  confirmBenCallFacts,
  placeAssignedCall,
  readyCall,
  placeBenCall,
  placeBenJobCall,
  readHandymanThread,
  routeHeldTurn,
  sendHandymanMessage,
  setMaskedNumber,
  type CallTranscriber,
  type GateDeps,
  type PlaceCallRefusal,
  type Providers,
  type VoiceProvider,
  checkSpamTags,
} from '@handy-os/comms';
import {
  API_ROUTES,
  DESK_LIVE_ROUTE,
  BenCallFacts,
  HandymanMessageRequest,
  JobReceiptRequest,
  JobManualPayoutRequest,
  LeftJobPartRequest,
  CisVerificationRequest,
  PayoutRecipientRequest,
  partyActor,
  RouteHeldTurnRequest,
  CloseHeldTurnRequest,
  isFounderSettingEditId,
  isUuid,
  INVITATION_CLAIM_PATH,
  PRIVACY_NOTICE_ROUTE,
  PrivacyNoticeView,
  InvitationClaimRequest,
  InvitationClaimView,
  quoteLinkPath,
  systemActor,
  type ApiResponse,
  type ApiRoute,
  type ApiRouteKey,
  type Actor,
  type QuoteShowcaseView,
  type RefundReason,
  type StagingAllowlist,
  reportFailure,
  DESK_INVOICE_PDF_PATH,
} from '@handy-os/contracts';
import { eraseParty, loadPrivacyNotice } from '@handy-os/compliance';
import { databaseReady, enqueueJob, schema, withBusiness, type BusinessScope } from '@handy-os/db';
import { and, eq } from 'drizzle-orm';
import { abilitiesOf, answerAbility } from '@handy-os/scheduling';
import { type EnquiryLocation, startDeskQuote, stopIgnoringSender, tagSenderAgain } from '@handy-os/desk';
import {
  LandlordNotFoundError,
  LandlordRefusedError,
  businessOfInvitationToken,
  can,
  claimInvitation,
  PermissionDeniedError,
  type Principal,
  addNote,
  NoteSubjectNotFoundError,
  setAccessNotes,
} from '@handy-os/identity';
import {
  requestOpeningBalances,
  sendBalanceNotices,
  NotFoundError as MoneyNotFoundError,
  MoneyRuleError,
  type PaymentProvider,
  invoicePdfTokenOfJob,
  loadInvoicePdf,
  bookkeepingExportFor,
  isoDate,
  vatReturnFor,
} from '@handy-os/money';
import {
  correctLetRooms,
  assertRoutingConfigured,
  isMemoryObjectStore,
  objectStoreFromEnv,
  ProfilePhotoError,
  arrangeTeam,
  arrangeWorkGallery,
  confirmTeamMember,
  confirmWorkExample,
  prepareTeamPhoto,
  setQuoteVideos,
  TeamError,
  prepareWorkExample,
  quoteShowcase,
  setBusinessReviews,
  setHeroImage,
  WorkGalleryError,
  requireJobFileLead,
  JobCommandError,
  proposeExtraWork,
  configuredVroom,
  manualQuoteVisit,
  DeskQuoteDraftError,
  draftQuoteForOperator,
  fillQuoteJobsForOperator,
  type DeskQuoteDraftDeps,
  reviseJobPost,
  instantPageWhen,
  type ObjectStore,
  ChatMarkRefused,
  chatMarksView,
  deskScoreView,
  markChat,
} from '@handy-os/orchestration';
import {
  previewManualQuote,
  sendManualQuote,
  ManualQuoteConflictError,
  type QuoteMessageComposer,
  JobNotFoundError,
  QuoteEditRejectedError,
  QuoteEconomicsError,
  QuoteVersionNotFoundError,
  StaleQuoteVersionError,
  StaleQuoteScopeError,
  QuotingSettingError,
  instantPriceOf,
  NoQuoteToOverrideError,
  overrideInstantPrice,
  closeRingItem,
  loadQuoteForJob,
  QuoteAlreadyAcceptedError,
  QuoteNotLapsedError,
  reissueQuote,
  ReissueSpentError,
  MeasuringAgentEditRefused,
  CustomerPriceEditRefused,
  customerPriceView,
  editCustomerPrice,
  editMeasuringAgent,
  measuringAgentView,
} from '@handy-os/quoting';
import { Hono } from 'hono';
import { cancelDeskJob, JobCancelError } from './actions/job-cancel';
import { JobMoveError, moveDeskJob } from './actions/job-move';
import { mountDeskWriting } from './desk-writing';
import {
  DeskActionError,
  raiseJobComplaint,
  raiseJobRefund,
  actOnCompletionCard,
  reassignDeskException,
  changeHeldPrice,
  priceFoundWorkCard,
  resolveDeskException,
  closeExceptionAsSpam,
  type ReassignBody,
} from './actions/exceptions';
import {
  ReceiptCheckedError,
  ReceiptNotUploadedError,
  ReceiptPhotoError,
  recordDayReceipt,
  requireReceiptObjects,
} from './receipts';
import { absoluteObjectUrl } from './object-url';
import { authenticateRequest, credentialOf, unauthenticated, type Auth } from './auth';
import {
  addHandyman,
  editHandyman,
  HandymanNotFoundError,
  HandymanRefusedError,
  askHandymanPhoto,
  storeHandymanPhoto,
  HandymanStoppedError,
  inviteHandyman,
  setHandymanActive,
} from './handymen';
import { mountHomeVisits, mountVisitReport } from './home-visits';
import { mountLandlordRecap } from './landlord-recap';
import { mountNightVisits } from './night-visits';
import { mountTenantPicks } from './tenant-picks';
import { mountLandlordPage } from './landlord-page';
import { mountPublicOffer } from './public-offer';
import { mountPublicWebsiteTests } from './public-website-tests';
import { mountPageRecordsFeed } from './page-records-feed';
import { landlordSessionOf, mountLandlordSession } from './landlord-session';
import { mountLandlordOffer } from './landlord-offer';
import { mountLandlordPlan } from './landlord-plan';
import {
  deskWriter,
  moveOut,
  newHome,
  newHomeList,
  newLandlord,
  newLink,
  newNote,
  newTenant,
  NoLandlordFormAddressError,
  type LandlordDeps,
} from './landlords';
import { deskLandlord, deskLandlords } from './views/landlords';
import { deskCallRecording, deskCustomerRecord, deskHomeRecord } from './views/records';
import {
  commandFailure,
  postComplete,
  postExtraAccept,
  postExtraDecline,
  postExtraReplies,
  postExtraWork,
  postSiteQuote,
  postSiteQuoteStart,
  postExtraSend,
  postExtraNotRight,
  postJobFile,
  postJobFileStored,
  postProgress,
  postRunningLate,
  type CommandDeps,
} from './commands';
import { manualQuoteStart } from './views/manual-quote';
import {
  deskCisReturn,
  deskJobMoney,
  deskPayoutRuns,
  deskPayouts,
  handymanStatements,
  handymanWeeklyStatements,
  jobPay,
  approveLeftJobPartFromDesk,
  recordManualFromDesk,
  recordVerificationFromDesk,
  setRecipientFromDesk,
  signOffFromDesk,
} from './job-money';
import { deskBrief } from './views/brief';
import { deskSpamTags } from './views/spam-tags';
import { deskCustomer, deskJobCustomer } from './views/customer';
import { deadLetters } from './views/dead-letters';
import { emailLogList, emailLogOne, markEmailRead } from './views/email-log';
import { founderView } from './views/founder';
import { deskVitals } from './views/vitals';
import { founderBookings } from './views/founder-bookings';
import {
  founderSetting,
  founderSettings,
  mayEdit,
  settingProposals,
  type SettingsViewer,
} from './views/founder-settings';
import {
  CosignRefused,
  decideProposal,
  previewSettingEdit,
  ProposalClosedError,
  saveSettingEdit,
  SettingEditRefused,
  StalePreviewError,
} from './founder-setting-edits';
import { deskHandymen } from './views/handymen';
import { AvailabilityRefused, changeHandymanAvailability, handymanAvailability } from './availability';
import { mountObjectRoutes } from './object-routes';
import {
  deskTeamFeedback,
  deskTeamJobs,
  deskTeamList,
  deskTeamNow,
  deskTeamPay,
  deskTeamPickups,
  deskTeamRecord,
} from './views/team';
import { deskHome } from './views/home';
import { overseeView } from './views/oversee';
import { overseeOutreach } from './views/oversee-outreach';
import { overseeTeam } from './views/oversee-team';
import { overseeWork } from './views/oversee-work';
import { operateView } from './views/operate';
import { acceptOperate, decideOperate, handOnOperate, type OperateDeps } from './actions/operate';
import { overseeLoop } from './views/oversee-loop';
import { servicesReader, type ServiceReaders } from './views/services';
import { liveStream, type LiveNotices } from './live';
import { askTheDesk } from './actions/ask-desk';
import { nudgeHandyman } from './actions/nudge';
import {
  deskErasurePerson,
  deskJobs,
  exceptionsQueue,
  heldTurn,
  withReceiptPhotos,
  type ExceptionSource,
} from './views/desk';
import { jobDates, handymanDay } from './views/day';
import { handymanInbox } from './views/inbox';
import { withThreadMedia } from './views/thread-media';
import { handymanWork } from './views/handyman';
import { handymanHandycam } from './views/handycam';
import { handymanHandycamFind } from './views/handycam-find';
import { handymanSiteQuote } from './views/site-quote';
import { me } from './views/me';
import { quoteForHandyman } from './views/quotes';
import { jobSheet } from './views/sheet';
import { createQuotePageRoutes, previewQuotePage, type QuotePageDeps } from './quote-page';
import { createChannelRoutes, handleClerkWebhook, type ChannelRouteDeps } from './webhooks';
import { mountFeed } from './feed';
import { mountOpsConsole } from './ops';
import {
  scoreboardSourceFrom,
  scoreboardView,
  type EvalRunSource,
  type ScoreboardSource,
} from '@handy-os/evals';

export interface AppOptions {
  auth: Auth;
  /** What the Services chip reads: each prepaid service's balance. Absent, the chip's list is empty. */
  serviceReaders?: ServiceReaders;
  /**
   * Where the desk's live stream hears of changes. Absent, `GET /v1/desk/live` answers 503 and the
   * desk keeps polling.
   */
  live?: LiveNotices;
  /** How often a quiet live stream sends a comment line, for tests; the route's own interval otherwise. */
  liveHeartbeatMs?: number;
  /**
   * Extra cards merged into the exceptions table, for the queue and the 8am brief alike. Empty unless
   * a test adds one. The table is always read; these do not replace it.
   */
  exceptionSources?: readonly ExceptionSource[];
  /**
   * What places a bridged call. Absent, `placeCall` answers 503: the host has not handed a voice
   * provider in, and nothing is dialled.
   */
  calls?: {
    voice: VoiceProvider;
    publicBaseUrl: string;
    transcriber?: CallTranscriber;
    /** Whether a number may be dialled. Absent, any number may. */
    dialAllowed?: (phone: string) => boolean;
  };
  /**
   * The customer's quote page: its payment provider, the webhook's secrets and the two origins. Not
   * given, the page's routes are not served at all.
   */
  quotePage?: Omit<QuotePageDeps, 'db' | 'now'>;
  /**
   * The channel providers a handyman's message is sent through. Without them the thread can still
   * be read, and a send answers 503: nothing is sent.
   */
  providers?: Providers;
  /** Booking confirmation and the job-lifecycle notices. Absent, a command that would text the customer answers 503. */
  notices?: GateDeps | null;
  /** Where photos and signatures are kept. The memory store when not given. */
  photos?: ObjectStore;
  /**
   * How an approved quote's link is sent. When omitted, approving still stands and the link is not
   * sent: a caller with no providers sends nothing.
   */
  /**
   * Where an approved quote's link goes: the gate's providers, the customer's web origin, and the
   * quote message's composer (`quoteMessageComposer` in @handy-os/agents), the same as every other
   * delivery's. Without a composer the short fixed message goes.
   */
  delivery?: {
    providers: Providers;
    publicSiteOrigin?: string;
    now?: () => Date;
    compose?: QuoteMessageComposer;
  };
  /**
   * The model Handy drafts with when Ben asks it to draft a quote or fill in a job he types. Absent,
   * the desk offers neither and the routes answer 503.
   */
  quoteAgent?: DeskQuoteDraftDeps;
  /** For tests: takes the sending of a landlord's asked-for link, which the answer does not wait for. */
  background?: (work: Promise<void>) => void;
  /** For tests: the landlord agreement in force, in place of the one in `@handy-os/contracts`. */
  landlordAgreement?: { version: number; approvedOn: string | null };
  /** How many homes the founding offer covers, where not `FOUNDING_OFFER.homes`: tests only. */
  landlordFoundingHomes?: number;
  /** What a refund Ben resolves goes back through. Absent, resolving one as refunded answers 503. */
  payments?: PaymentProvider;
  /**
   * Provider webhooks and the public enquiry form. Absent, those paths are not served. Mounted
   * ahead of the login middleware: a provider has no session.
   */
  channels?: Omit<ChannelRouteDeps, 'db'>;
  /**
   * The business whose customer privacy notice this deployment publishes (`/privacy` on the site):
   * the one business a deployment serves. Absent, the notice's route is not served.
   */
  privacyNotice?: { businessId: string };
  /**
   * The founder's preview of a page draft: the key its signed, expiring links are made with, and the
   * website's address they point at. Absent, a preview answers 503 and the public read refuses every link.
   */
  pagePreview?: { secret: string; websiteOrigin?: string };
  /**
   * The one business a deployment serves, whose landlords may ask for their private link by number.
   * Absent, that route is not served.
   */
  businessId?: string;
  /**
   * Where the ops console's eval view reads the nightly runs from. Absent, the environment chooses:
   * Langfuse when `LANGFUSE_*` is set, or none.
   */
  evalRuns?: EvalRunSource | null;
  /**
   * Where the founder's scoreboard page reads the evaluation harness's runs from. Absent, the
   * environment chooses: Langfuse when `LANGFUSE_*` is set, else `HANDY_EVAL_RESULTS_DIR`, or none.
   */
  evalScoreboards?: ScoreboardSource | null;
  /**
   * Staging's allowlist: a handyman Ben adds, or a person he starts a quote for, may be given only
   * these test addresses. Absent (outside staging), any.
   */
  stagingAllowlist?: StagingAllowlist;
  /** Places the postcode Ben types for a new quote; absent, at the centre of its district. */
  locatePostcode?: (postcode: string) => EnquiryLocation | null;
}

/** What a route's read is handed: who is asking, their business's transaction, the path's parameters, the time. */
interface Ask {
  principal: Principal;
  scope: BusinessScope;
  params: Record<string, string>;
  now: Date;
  /** This request's URL, so a memory-store path can be handed to the browser as an absolute URL. */
  requestUrl: string;
}

type Env = { Variables: { principal: Principal } };

const refuse = (status: 400 | 403 | 404 | 409 | 422 | 500 | 502 | 503, error: string, reason?: string) =>
  Response.json({ error, ...(reason ? { reason } : {}) }, { status });

const PLACE_STATUS: Record<PlaceCallRefusal, 403 | 404 | 409 | 422 | 502 | 503> = {
  forbidden: 403,
  not_found: 404,
  unassigned: 409,
  assignee_busy: 409,
  no_customer_phone: 422,
  no_assignee_phone: 422,
  do_not_contact: 422,
  switched_off: 503,
  no_business_number: 503,
  no_pool_number: 503,
  dial_failed: 502,
};

/** A caller's idempotency key, when they send one. Absent, the bridge mints its own. */
const RUN_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

class RouteRefusal extends Error {
  constructor(
    readonly status: 400 | 403 | 404 | 409,
    readonly code: string,
  ) {
    super(code);
    this.name = 'RouteRefusal';
  }
}

/** Whether a path segment is a real calendar date: a bad one is a 404, never a thrown 500. */
function isCalendarDate(value: string): boolean {
  try {
    isoDate(value);
    return true;
  } catch {
    return false;
  }
}

function refusalOf(error: unknown): Response | null {
  if (error instanceof RouteRefusal) return refuse(error.status, error.code);
  if (error instanceof QuoteEconomicsError) return refuse(409, 'quote_economics');
  if (error instanceof QuoteEditRejectedError || error instanceof ReceiptPhotoError)
    return refuse(400, 'rejected');
  if (error instanceof ReceiptNotUploadedError) return refuse(409, 'not_uploaded');
  if (error instanceof ManualQuoteConflictError) return refuse(409, 'stale');
  if (error instanceof DeskQuoteDraftError) return refuse(502, 'no_draft', error.message);
  if (error instanceof StaleQuoteVersionError || error instanceof StaleQuoteScopeError)
    return refuse(409, 'stale');
  if (error instanceof ReceiptCheckedError) return refuse(409, 'already_checked');
  if (error instanceof QuoteVersionNotFoundError || error instanceof JobNotFoundError)
    return refuse(404, 'not_found');
  if (error instanceof PermissionDeniedError) return refuse(403, 'forbidden');
  return null;
}

export function createApp(options: AppOptions): Hono<Env> {
  const {
    auth,
    live,
    liveHeartbeatMs = DESK_LIVE_ROUTE.heartbeatMs,
    exceptionSources = [],
    calls,
    quotePage,
    providers,
    notices = null,
    photos = objectStoreFromEnv(),
    delivery,
    payments,
    channels,
    privacyNotice,
    businessId,
    evalScoreboards = scoreboardSourceFrom(process.env),
    stagingAllowlist,
    quoteAgent,
    locatePostcode,
  } = options;
  assertRoutingConfigured();
  const app = new Hono<Env>();

  app.get('/health', (c) => c.json({ status: 'ok' }));
  app.get('/ready', async (c) => {
    const ready = await databaseReady(auth.db);
    return c.json({ status: ready ? 'ready' : 'not_ready' }, ready ? 200 : 503);
  });

  // Apart from the routes: authenticated by Clerk's signature over the raw body, not by a session.
  app.all('/webhooks/clerk', (c) => handleClerkWebhook(auth, c.req.raw));

  if (channels) {
    const handle = createChannelRoutes({
      ...(calls ? { voice: calls.voice } : {}),
      emailLogStore: photos,
      ...channels,
      db: auth.db,
    });
    app.all('/webhooks/twilio/*', (c) => handle(c.req.raw));
    app.all('/webhooks/resend/*', (c) => handle(c.req.raw));
    app.all('/v1/forms/*', (c) => handle(c.req.raw));
  }

  if (quotePage) {
    // Apart from the routes too: the link's token is the credential, and the provider's webhook its signature.
    const quotes = createQuotePageRoutes({
      photos,
      ...quotePage,
      db: auth.db,
      now: auth.now,
      ...(stagingAllowlist ? { allowedPhones: stagingAllowlist.phones } : {}),
      ...(notices && !quotePage.notices ? { notices } : {}),
    });
    for (const path of [
      '/public/v1/quotes/*',
      '/public/v1/invoices/*',
      '/public/v1/showcase/*',
      '/q/*',
      '/webhooks/payments/*',
    ])
      app.all(path, (c) => quotes(c.req.raw));
  }

  if (privacyNotice) {
    // Apart from the routes too: anyone may read the notice, so it asks for no session and no token.
    // It answers what is the business's own; the wording is the page's.
    app.get(PRIVACY_NOTICE_ROUTE, async (c) => {
      const view = await withBusiness(auth.db, { businessId: privacyNotice.businessId }, loadPrivacyNotice);
      return view ? c.json(PrivacyNoticeView.parse(view)) : refuse(404, 'not_found');
    });
  }

  if (isMemoryObjectStore(photos)) mountObjectRoutes(app, photos);

  const landlordDeps: LandlordDeps = {
    ...((delivery?.providers ?? providers) ? { providers: delivery?.providers ?? providers } : {}),
    ...(delivery?.publicSiteOrigin ? { publicSiteOrigin: delivery.publicSiteOrigin } : {}),
    ...(stagingAllowlist ? { stagingAllowlist } : {}),
    ...(auth.now ? { now: auth.now } : {}),
  };
  // Apart from the routes too: a landlord's private link, and asking for a fresh one.
  mountLandlordSession(app, auth.db, {
    ...landlordDeps,
    ...(businessId ? { businessId } : {}),
    ...(options.background ? { background: options.background } : {}),
    ...(quotePage?.onError ? { onError: quotePage.onError } : {}),
  });
  // The website's offer form: public, so it too sits apart from the routes.
  mountLandlordOffer(app, auth.db, landlordDeps);
  // The live offer, for the public website: no sign-in, no personal data.
  mountPublicOffer(app, auth.db, () => auth.now?.() ?? new Date());
  // Which website page tests run, for the web service that chooses a visitor's version.
  mountPublicWebsiteTests(app, auth.db);
  mountPageRecordsFeed(app, auth.db, options.pagePreview ?? null, auth.now);
  mountVisitReport(app, auth.db, photos, () => auth.now?.() ?? new Date());
  mountLandlordRecap(app, auth.db, () => auth.now?.() ?? new Date());
  mountTenantPicks(app, auth.db, () => auth.now?.() ?? new Date());

  // Apart from the routes too: the login claiming an invitation is nobody here until it has. The
  // provider's session says which login; the invitation link's token says which business and which
  // invitation, and is the whole of the claim's authority.
  app.post(INVITATION_CLAIM_PATH, async (c) => {
    const credential = credentialOf(c.req.raw);
    const now = auth.now?.() ?? new Date();
    const identity = credential && auth.provider ? await auth.provider.authenticate(credential) : null;
    if (!identity || !(identity.expiresAt.getTime() > now.getTime())) return unauthenticated();
    const body = InvitationClaimRequest.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return refuse(400, 'invalid');
    const businessId = businessOfInvitationToken(body.data.token);
    if (!businessId) return refuse(409, 'invitation_refused');
    const outcome = await withBusiness(auth.db, { businessId }, (scope) =>
      claimInvitation(
        scope,
        {
          token: body.data.token,
          provider: identity.provider,
          subject: identity.subject,
          by: systemActor('invitation-link'),
        },
        now,
      ),
    );
    if (outcome === 'refused') return refuse(409, 'invitation_refused');
    return c.json(InvitationClaimView.parse({ businessId }));
  });

  app.use('/v1/*', async (c, next): Promise<Response | void> => {
    const link = await landlordSessionOf(auth, c.req.raw);
    if (link === 'refused') return c.json({ error: 'unsupported_media_type' }, 415);
    const principal = link ?? (await authenticateRequest(auth, c.req.raw));
    if (!principal) return unauthenticated();
    c.set('principal', principal);
    await next();
    // What these routes answer is about people; no cache between the API and the person keeps it.
    c.header('cache-control', 'no-store');
  });

  /** Serve one route of the contract. A read that answers null is a 404. */
  const serve = <K extends ApiRouteKey>(key: K, read: (ask: Ask) => Promise<ApiResponse<K> | null>) => {
    const route: ApiRoute = API_ROUTES[key];
    if (route.method && route.method !== 'GET') throw new Error(`${key} is a ${route.method}; serve() reads`);
    app.get(route.path, async (c) => {
      const principal = c.get('principal');
      if (route.anyOf.length && !route.anyOf.some((capability) => can(principal, capability)))
        return refuse(403, 'forbidden');
      const now = auth.now?.() ?? new Date();
      const answer = await withBusiness(auth.db, principal, (scope) =>
        read({ principal, scope, params: c.req.param(), now, requestUrl: c.req.url }),
      );
      if (answer === null) return refuse(404, 'not_found');
      return c.json(route.response.parse(answer));
    });
  };

  serve('me', ({ scope, principal }) => me(scope, principal));
  serve('handymanHandycam', ({ scope, principal, now }) => handymanHandycam(scope, principal.partyId, now));
  serve('handymanSiteQuote', async ({ scope, principal, params, now }) =>
    isUuid(params.jobId!) ? handymanSiteQuote(scope, principal.partyId, params.jobId!, now) : null,
  );
  serve('handymanHandycamFind', async ({ scope, principal, params }) =>
    isUuid(params.jobId!) ? handymanHandycamFind(scope, principal.partyId, params.jobId!) : null,
  );
  serve('handymanWork', ({ scope, principal, requestUrl, now }) =>
    handymanWork(scope, principal.partyId, photos, requestUrl, now),
  );
  serve('jobPay', ({ scope, principal, params }) =>
    isUuid(params.jobId) ? jobPay(scope, principal.partyId, params.jobId) : Promise.resolve(null),
  );
  serve('deskPayouts', ({ scope, now }) => deskPayouts(scope, now));
  serve('deskInstantPrice', async ({ scope, params }) => {
    if (!isUuid(params.jobId)) return null;
    const answer = await instantPriceOf(scope, params.jobId);
    return answer.scopeVersion === 0 ? null : { jobId: params.jobId, ...answer };
  });
  serve('deskPayoutRuns', ({ scope, now }) => deskPayoutRuns(scope, now));
  serve('handymanStatements', ({ scope, principal }) => handymanStatements(scope, principal.partyId));
  serve('handymanWeeklyStatements', ({ scope, principal, now }) =>
    handymanWeeklyStatements(scope, principal.partyId, now),
  );
  serve('deskCisReturn', ({ scope, params }) =>
    /^\d{4}-\d{2}-\d{2}$/.test(params.date ?? '')
      ? deskCisReturn(scope, params.date!)
      : Promise.resolve(null),
  );
  for (const key of ['deskCisVerification', 'deskPayoutRecipient'] as const) {
    const route = API_ROUTES[key];
    app.post(route.path, async (c) => {
      const principal = c.get('principal');
      if (!route.anyOf.some((capability) => can(principal, capability))) return refuse(403, 'forbidden');
      const partyId = c.req.param('partyId');
      if (!partyId || !isUuid(partyId)) return refuse(404, 'not_found');
      const raw = await c.req.json().catch(() => null);
      const parsed = route.body.safeParse(raw);
      if (!parsed.success) return refuse(400, 'invalid');
      try {
        const result = await withBusiness(auth.db, principal, (scope): Promise<unknown> =>
          key === 'deskCisVerification'
            ? recordVerificationFromDesk(scope, principal, partyId, CisVerificationRequest.parse(parsed.data))
            : setRecipientFromDesk(scope, principal, partyId, PayoutRecipientRequest.parse(parsed.data)),
        );
        return c.json(route.response.parse(result));
      } catch (error) {
        if (error instanceof MoneyNotFoundError) return refuse(404, 'not_found');
        if (error instanceof MoneyRuleError) return refuse(422, 'money_not_ready');
        if (error instanceof PermissionDeniedError) return refuse(403, 'forbidden');
        throw error;
      }
    });
  }
  {
    // Ben gives a handyman one of the business's pool numbers as his masked number, or takes it back.
    const route = API_ROUTES.deskHandymanMaskedNumber;
    app.post(route.path, async (c) => {
      const principal = c.get('principal');
      if (!route.anyOf.some((capability) => can(principal, capability))) return refuse(403, 'forbidden');
      const partyId = c.req.param('partyId');
      if (!partyId || !isUuid(partyId)) return refuse(404, 'not_found');
      const parsed = route.body.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) return refuse(400, 'invalid');
      try {
        const { maskedNumber } = await withBusiness(auth.db, principal, (scope) =>
          setMaskedNumber(scope, {
            partyId,
            maskedNumber: parsed.data.maskedNumber,
            by: partyActor(principal.partyId),
          }),
        );
        return c.json(route.response.parse({ partyId, maskedNumber }));
      } catch (error) {
        if (error instanceof MaskedNumberError)
          return error.refusal === 'no_profile'
            ? refuse(404, 'not_found')
            : refuse(409, `masked_number_${error.refusal}`);
        throw error;
      }
    });
  }
  serve('handymanAbilities', async ({ scope, principal }) => ({
    abilities: await abilitiesOf(scope, principal.partyId),
  }));
  {
    // His own yes or no to a sub-category: his word, so only for himself.
    const route = API_ROUTES.handymanAbilityAnswer;
    app.post(route.path, async (c) => {
      const principal = c.get('principal');
      if (!route.anyOf.some((capability) => can(principal, capability))) return refuse(403, 'forbidden');
      const parsed = route.body.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) return refuse(400, 'invalid');
      const abilities = await withBusiness(auth.db, principal, async (scope) => {
        await answerAbility(scope, {
          partyId: principal.partyId,
          subcategory: parsed.data.subcategory,
          answer: parsed.data.answer,
          by: 'handyman',
          actor: partyActor(principal.partyId),
        });
        return abilitiesOf(scope, principal.partyId);
      });
      return c.json(route.response.parse({ abilities }));
    });
  }
  {
    // Ben takes a yes away. A no or an unanswered sub-category is left as it is.
    const route = API_ROUTES.deskHandymanAbilityRemove;
    app.post(route.path, async (c) => {
      const principal = c.get('principal');
      if (!route.anyOf.some((capability) => can(principal, capability))) return refuse(403, 'forbidden');
      const partyId = c.req.param('partyId');
      if (!partyId || !isUuid(partyId)) return refuse(404, 'not_found');
      const parsed = route.body.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) return refuse(400, 'invalid');
      const abilities = await withBusiness(auth.db, principal, async (scope) => {
        const [profile] = await scope.tx
          .select({ id: schema.contractorProfiles.id })
          .from(schema.contractorProfiles)
          .where(
            and(
              eq(schema.contractorProfiles.businessId, scope.businessId),
              eq(schema.contractorProfiles.partyId, partyId),
            ),
          );
        if (!profile) return null;
        const before = (await abilitiesOf(scope, partyId)).find(
          (a) => a.subcategory === parsed.data.subcategory,
        );
        if (before?.answer === 'yes')
          await answerAbility(scope, {
            partyId,
            subcategory: parsed.data.subcategory,
            answer: 'no',
            by: 'desk',
            actor: partyActor(principal.partyId),
          });
        return abilitiesOf(scope, partyId);
      });
      if (!abilities) return refuse(404, 'not_found');
      return c.json(route.response.parse({ abilities }));
    });
  }
  mountHomeVisits(app, auth.db, photos, landlordDeps, notices);
  mountNightVisits(app, auth.db, {
    payments: payments ?? quotePage?.payments ?? null,
    ...(landlordDeps.now ? { now: landlordDeps.now } : {}),
  });
  mountLandlordPage(app, auth.db, photos, landlordDeps);
  mountLandlordPlan(app, auth.db, {
    ...landlordDeps,
    ...(options.landlordAgreement ? { agreement: options.landlordAgreement } : {}),
    ...(options.landlordFoundingHomes !== undefined ? { foundingHomes: options.landlordFoundingHomes } : {}),
    payments: payments ?? quotePage?.payments ?? null,
    ...(quotePage?.onError ? { onError: quotePage.onError } : {}),
  });
  serve('deskHomeRecord', ({ scope, params, now, requestUrl }) =>
    isUuid(params.propertyId)
      ? deskHomeRecord(scope, params.propertyId, now, { store: photos, requestUrl })
      : Promise.resolve(null),
  );
  serve('deskCustomerRecord', ({ scope, principal, params, requestUrl }) =>
    isUuid(params.partyId)
      ? deskCustomerRecord(
          scope,
          params.partyId,
          { email: can(principal, 'email.read') },
          { store: photos, requestUrl },
        )
      : Promise.resolve(null),
  );
  serve('deskCallRecording', ({ scope, params, requestUrl }) =>
    isUuid(params.callId)
      ? deskCallRecording(scope, params.callId, { store: photos, requestUrl })
      : Promise.resolve(null),
  );
  serve('deskLandlords', ({ scope, now }) => deskLandlords(scope, now));
  serve('deskLandlord', ({ scope, params, now, requestUrl }) =>
    isUuid(params.landlordId)
      ? deskLandlord(scope, params.landlordId, now, photos, requestUrl)
      : Promise.resolve(null),
  );
  {
    // Ben's landlords: add one, their homes and tenants, move a tenant out, notes and the link.
    type Params = Record<string, string>;
    const db = auth.db;
    const commands = {
      deskAddLandlord: (principal: Principal, _params: Params, body: unknown) =>
        newLandlord(db, deskWriter(principal), API_ROUTES.deskAddLandlord.body.parse(body), landlordDeps),
      deskAddHome: (principal: Principal, params: Params, body: unknown) =>
        newHome(
          db,
          deskWriter(principal),
          params.landlordId!,
          API_ROUTES.deskAddHome.body.parse(body),
          landlordDeps,
        ),
      deskAddHomeList: (principal: Principal, params: Params, body: unknown) =>
        newHomeList(
          db,
          deskWriter(principal),
          params.landlordId!,
          API_ROUTES.deskAddHomeList.body.parse(body),
          landlordDeps,
        ),
      deskAddTenant: (principal: Principal, params: Params, body: unknown) =>
        newTenant(
          db,
          deskWriter(principal),
          params.landlordId!,
          params.propertyId!,
          API_ROUTES.deskAddTenant.body.parse(body),
          landlordDeps,
        ),
      deskMoveOut: (principal: Principal, params: Params) =>
        moveOut(db, principal, params.tenancyId!, landlordDeps),
      deskLandlordNote: (principal: Principal, params: Params, body: unknown) =>
        newNote(
          db,
          principal,
          params.landlordId!,
          API_ROUTES.deskLandlordNote.body.parse(body),
          landlordDeps,
        ),
      deskLandlordLink: (principal: Principal, params: Params, body: unknown) =>
        newLink(
          db,
          principal,
          params.landlordId!,
          API_ROUTES.deskLandlordLink.body.parse(body),
          landlordDeps,
        ),
    } as const;
    for (const key of Object.keys(commands) as (keyof typeof commands)[]) {
      const route: ApiRoute = API_ROUTES[key];
      app.post(route.path, async (c) => {
        const principal = c.get('principal');
        if (!route.anyOf.some((capability) => can(principal, capability))) return refuse(403, 'forbidden');
        const params: Params = c.req.param();
        if (!Object.values(params).every(isUuid)) return refuse(404, 'not_found');
        const parsed = route.body?.safeParse(await c.req.json().catch(() => null));
        if (parsed && !parsed.success) return refuse(400, 'invalid');
        try {
          return c.json(route.response.parse(await commands[key](principal, params, parsed?.data)));
        } catch (error) {
          if (error instanceof LandlordRefusedError) return refuse(422, error.refusal);
          if (error instanceof LandlordNotFoundError) return refuse(404, 'not_found');
          if (error instanceof NoLandlordFormAddressError) return refuse(409, 'no_app_address');
          throw error;
        }
      });
    }
  }
  {
    // Ben's handymen: add one, change his details, invite him, stop or restart his work.
    const handymenDeps = {
      ...((delivery?.providers ?? providers) ? { providers: delivery?.providers ?? providers } : {}),
      ...(delivery?.publicSiteOrigin ? { publicSiteOrigin: delivery.publicSiteOrigin } : {}),
      ...(stagingAllowlist ? { stagingAllowlist } : {}),
      ...(auth.now ? { now: auth.now } : {}),
    };
    const handymanRefusal = (error: unknown): Response | null => {
      if (error instanceof HandymanRefusedError) return refuse(422, error.refusal);
      if (error instanceof HandymanNotFoundError) return refuse(404, 'not_found');
      if (error instanceof HandymanStoppedError) return refuse(409, 'handyman_stopped');
      if (error instanceof ProfilePhotoError)
        return error.refusal === 'invalid'
          ? refuse(400, 'invalid')
          : error.refusal === 'not_uploaded'
            ? refuse(409, 'not_uploaded')
            : refuse(404, 'not_found');
      return null;
    };
    type Call = { params: Record<string, string>; requestUrl: string };
    const commands = {
      deskHandymanPhoto: async (principal: Principal, partyId: string | null, body: unknown, call: Call) => {
        const asked = await askHandymanPhoto(
          auth.db,
          principal,
          partyId!,
          API_ROUTES.deskHandymanPhoto.body.parse(body),
          photos,
        );
        return { ...asked, uploadUrl: absoluteObjectUrl(call.requestUrl, asked.uploadUrl) };
      },
      deskHandymanPhotoStored: async (
        principal: Principal,
        partyId: string | null,
        body: unknown,
        call: Call,
      ) => {
        const slot = API_ROUTES.deskHandymanPhotoStored.body.parse(body ?? {}).slot ?? 'photo';
        const stored = await storeHandymanPhoto(
          auth.db,
          principal,
          partyId!,
          call.params.documentId ?? '',
          photos,
          auth.now?.() ?? new Date(),
          slot,
        );
        return {
          partyId: partyId!,
          photoUrl: stored.photoUrl ? absoluteObjectUrl(call.requestUrl, stored.photoUrl) : null,
          ...(slot !== 'photo' ? { slot } : {}),
        };
      },
      deskAddHandyman: (principal: Principal, _partyId: string | null, body: unknown) =>
        addHandyman(auth.db, principal, API_ROUTES.deskAddHandyman.body.parse(body), handymenDeps),
      deskEditHandyman: (principal: Principal, partyId: string | null, body: unknown) =>
        editHandyman(
          auth.db,
          principal,
          partyId!,
          API_ROUTES.deskEditHandyman.body.parse(body),
          handymenDeps,
        ),
      deskInviteHandyman: (principal: Principal, partyId: string | null, body: unknown) =>
        inviteHandyman(
          auth.db,
          principal,
          partyId!,
          API_ROUTES.deskInviteHandyman.body.parse(body).channel,
          handymenDeps,
        ),
      deskHandymanActive: (principal: Principal, partyId: string | null, body: unknown) =>
        setHandymanActive(
          auth.db,
          principal,
          partyId!,
          API_ROUTES.deskHandymanActive.body.parse(body).active,
          handymenDeps,
        ),
    } as const;
    for (const key of Object.keys(commands) as (keyof typeof commands)[]) {
      const route: ApiRoute = API_ROUTES[key];
      app.post(route.path, async (c) => {
        const principal = c.get('principal');
        if (!route.anyOf.some((capability) => can(principal, capability))) return refuse(403, 'forbidden');
        const partyId = key === 'deskAddHandyman' ? null : (c.req.param('partyId') ?? '');
        if (partyId !== null && !isUuid(partyId)) return refuse(404, 'not_found');
        const parsed = route.body!.safeParse(await c.req.json().catch(() => null));
        if (!parsed.success) return refuse(400, 'invalid');
        try {
          const call = { params: c.req.param(), requestUrl: c.req.url };
          return c.json(route.response.parse(await commands[key](principal, partyId, parsed.data, call)));
        } catch (error) {
          const refused = handymanRefusal(error);
          if (refused) return refused;
          throw error;
        }
      });
    }
  }
  {
    // What the quote page shows of the business: its Google reviews and its gallery of example work.
    const showcaseUrls = (view: QuoteShowcaseView, requestUrl: string): QuoteShowcaseView => ({
      ...view,
      hero: view.hero
        ? { ...view.hero, url: view.hero.url ? absoluteObjectUrl(requestUrl, view.hero.url) : null }
        : null,
      gallery: view.gallery.map((item) => ({
        ...item,
        url: item.url ? absoluteObjectUrl(requestUrl, item.url) : null,
      })),
      team: view.team.map((member) => ({
        ...member,
        url: member.url ? absoluteObjectUrl(requestUrl, member.url) : null,
      })),
    });
    serve('deskQuoteShowcase', async ({ scope, requestUrl }) =>
      showcaseUrls(await quoteShowcase(scope, photos), requestUrl),
    );
    const showcaseCommands = {
      deskQuoteReviews: async (scope: BusinessScope, by: Actor, body: unknown) => {
        await setBusinessReviews(scope, API_ROUTES.deskQuoteReviews.body.parse(body).reviews, by);
        return null;
      },
      deskWorkExample: async (scope: BusinessScope, by: Actor, body: unknown, requestUrl: string) => {
        const asked = await prepareWorkExample(
          scope,
          { ...API_ROUTES.deskWorkExample.body.parse(body), by },
          photos,
        );
        return {
          documentId: asked.documentId,
          uploadUrl: absoluteObjectUrl(requestUrl, asked.url),
          headers: asked.headers,
        };
      },
      deskWorkExampleStored: async (
        scope: BusinessScope,
        by: Actor,
        body: unknown,
        _requestUrl: string,
        params: Record<string, string>,
      ) => {
        const stored = API_ROUTES.deskWorkExampleStored.body.parse(body);
        await confirmWorkExample(
          scope,
          { documentId: params.documentId ?? '', caption: stored.caption, real: stored.real, by },
          photos,
        );
        return null;
      },
      deskHeroImage: async (scope: BusinessScope, by: Actor, body: unknown) => {
        await setHeroImage(
          scope,
          { documentId: API_ROUTES.deskHeroImage.body.parse(body).documentId, by },
          photos,
        );
        return null;
      },
      deskWorkGallery: async (scope: BusinessScope, by: Actor, body: unknown) => {
        await arrangeWorkGallery(scope, { items: API_ROUTES.deskWorkGallery.body.parse(body).items, by });
        return null;
      },
      deskTeamPhoto: async (scope: BusinessScope, by: Actor, body: unknown, requestUrl: string) => {
        const asked = await prepareTeamPhoto(
          scope,
          { ...API_ROUTES.deskTeamPhoto.body.parse(body), by },
          photos,
        );
        return {
          documentId: asked.documentId,
          uploadUrl: absoluteObjectUrl(requestUrl, asked.url),
          headers: asked.headers,
        };
      },
      deskTeamMemberStored: async (
        scope: BusinessScope,
        by: Actor,
        body: unknown,
        _requestUrl: string,
        params: Record<string, string>,
      ) => {
        const named = API_ROUTES.deskTeamMemberStored.body.parse(body);
        await confirmTeamMember(scope, { documentId: params.documentId ?? '', ...named, by }, photos);
        return null;
      },
      deskTeam: async (scope: BusinessScope, by: Actor, body: unknown) => {
        await arrangeTeam(scope, { members: API_ROUTES.deskTeam.body.parse(body).members, by });
        return null;
      },
      deskQuoteVideos: async (scope: BusinessScope, by: Actor, body: unknown) => {
        await setQuoteVideos(scope, API_ROUTES.deskQuoteVideos.body.parse(body).items, by);
        return null;
      },
    } as const;
    for (const key of Object.keys(showcaseCommands) as (keyof typeof showcaseCommands)[]) {
      const route: ApiRoute = API_ROUTES[key];
      app.post(route.path, async (c) => {
        const principal = c.get('principal');
        if (!route.anyOf.some((capability) => can(principal, capability))) return refuse(403, 'forbidden');
        const parsed = route.body!.safeParse(await c.req.json().catch(() => null));
        if (!parsed.success) return refuse(400, 'invalid');
        try {
          const answer = await withBusiness(auth.db, principal, async (scope) => {
            const done = await showcaseCommands[key](
              scope,
              partyActor(principal.partyId),
              parsed.data,
              c.req.url,
              c.req.param(),
            );
            return done ?? showcaseUrls(await quoteShowcase(scope, photos), c.req.url);
          });
          return c.json(route.response.parse(answer));
        } catch (error) {
          if (error instanceof TeamError)
            return error.refusal === 'not_found'
              ? refuse(404, 'not_found')
              : error.refusal === 'not_uploaded'
                ? refuse(409, 'not_uploaded')
                : error.refusal === 'full'
                  ? refuse(409, 'team_full')
                  : refuse(400, 'invalid');
          if (error instanceof WorkGalleryError)
            return error.refusal === 'not_found'
              ? refuse(404, 'not_found')
              : error.refusal === 'not_uploaded'
                ? refuse(409, 'not_uploaded')
                : error.refusal === 'full'
                  ? refuse(409, 'gallery_full')
                  : refuse(400, 'invalid');
          if (error instanceof QuotingSettingError) return refuse(400, 'invalid');
          throw error;
        }
      });
    }
  }
  serve('deskDeadLetters', ({ scope }) => deadLetters(scope));
  serve('deskOversee', ({ scope, principal }) => overseeView(scope, principal));
  serve('deskOverseeWork', ({ scope }) => overseeWork(scope));
  serve('deskOverseeOutreach', ({ scope, principal }) => overseeOutreach(scope, principal));
  serve('deskOverseeTeam', ({ scope, now }) => overseeTeam(scope, now));
  serve('deskOperate', ({ scope, principal, now }) => operateView(scope, principal, now));
  serve('deskOverseeLoop', ({ scope, principal, now }) => overseeLoop(scope, principal, now));
  serve('deskEmail', ({ scope }) => emailLogList(scope));
  serve('deskEmailOne', ({ scope, params, requestUrl }) =>
    isUuid(params.emailId) ? emailLogOne(scope, params.emailId, photos, requestUrl) : Promise.resolve(null),
  );
  serve('deskJobMoney', async ({ scope, params, now }) => {
    if (!isUuid(params.jobId)) return null;
    try {
      return await deskJobMoney(scope, params.jobId, now);
    } catch (error) {
      if (error instanceof MoneyNotFoundError) return null;
      throw error;
    }
  });
  for (const key of ['signOffJob', 'recordManualPayout', 'approveLeftJobPart'] as const) {
    const route = API_ROUTES[key];
    app.post(route.path, async (c) => {
      const principal = c.get('principal');
      if (!route.anyOf.some((capability) => can(principal, capability))) return refuse(403, 'forbidden');
      const jobId = c.req.param('jobId');
      if (!jobId || !isUuid(jobId)) return refuse(404, 'not_found');
      const raw = await c.req.json().catch(() => null);
      const parsed = route.body.safeParse(raw);
      if (!parsed.success) return refuse(400, 'invalid');
      try {
        const now = auth.now?.() ?? new Date();
        const result = await withBusiness(auth.db, principal, (scope) =>
          key === 'signOffJob'
            ? signOffFromDesk(scope, principal, jobId, now)
            : key === 'approveLeftJobPart'
              ? approveLeftJobPartFromDesk(
                  scope,
                  principal,
                  jobId,
                  LeftJobPartRequest.parse(parsed.data),
                  now,
                )
              : recordManualFromDesk(scope, principal, jobId, JobManualPayoutRequest.parse(parsed.data), now),
        );
        return c.json(route.response.parse(result));
      } catch (error) {
        if (error instanceof MoneyNotFoundError) return refuse(404, 'not_found');
        if (error instanceof MoneyRuleError) return refuse(422, 'money_not_ready');
        if (error instanceof PermissionDeniedError) return refuse(403, 'forbidden');
        throw error;
      }
    });
  }
  serve('handymanDay', ({ scope, principal, now }) => handymanDay(scope, principal.partyId, now));

  serve('jobDates', async ({ scope, principal, params, now }) => {
    const { jobId } = params;
    return isUuid(jobId) ? jobDates(scope, principal, jobId, now) : null;
  });
  serve('deskExceptions', ({ scope, now, requestUrl }) =>
    exceptionsQueue(scope, now, exceptionSources).then((view) =>
      withReceiptPhotos(scope, view, photos, requestUrl),
    ),
  );
  app.post(API_ROUTES.deskStartQuote.path, async (c) => {
    const route = API_ROUTES.deskStartQuote;
    const principal = c.get('principal');
    if (!route.anyOf.some((capability) => can(principal, capability))) return refuse(403, 'forbidden');
    const parsed = route.body.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return refuse(400, 'invalid');
    const result = await withBusiness(auth.db, principal, (scope) =>
      startDeskQuote(scope, {
        request: parsed.data,
        byPartyId: principal.partyId,
        ...(locatePostcode ? { locate: locatePostcode } : {}),
        ...(stagingAllowlist ? { allowedPhones: stagingAllowlist.phones } : {}),
      }),
    );
    return c.json(route.response.parse(result));
  });
  serve('deskManualQuote', async ({ scope, params }) =>
    isUuid(params.jobId) ? manualQuoteStart(scope, params.jobId, !!quoteAgent) : null,
  );
  {
    const route = API_ROUTES.deskRestartQuote;
    app.post(route.path, async (c) => {
      const principal = c.get('principal');
      if (!route.anyOf.some((capability) => can(principal, capability))) return refuse(403, 'forbidden');
      const jobId = c.req.param('jobId');
      if (!isUuid(jobId)) return refuse(404, 'not_found');
      if (!route.body.safeParse(await c.req.json().catch(() => null)).success) return refuse(400, 'invalid');
      const now = auth.now?.() ?? new Date();
      const found = await withBusiness(auth.db, principal, async (scope) => {
        const [job] = await scope.tx
          .select({ id: schema.jobs.id })
          .from(schema.jobs)
          .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
        if (!job) return false;
        await enqueueJob(
          scope,
          { type: 'quote.restart', payload: { jobId }, dedupeKey: `quote.restart:${jobId}` },
          now,
        );
        return true;
      });
      if (!found) return refuse(404, 'not_found');
      return c.json(route.response.parse({ queued: true }));
    });
  }
  for (const key of ['deskManualQuoteDraft', 'deskManualQuoteFill'] as const) {
    const route = API_ROUTES[key];
    app.post(route.path, async (c) => {
      const principal = c.get('principal');
      if (!route.anyOf.some((capability) => can(principal, capability))) return refuse(403, 'forbidden');
      const jobId = c.req.param('jobId');
      if (!isUuid(jobId)) return refuse(404, 'not_found');
      const body: unknown = await c.req.json().catch(() => null);
      const words =
        key === 'deskManualQuoteFill' ? API_ROUTES.deskManualQuoteFill.body.safeParse(body) : null;
      if (!(words ?? route.body.safeParse(body)).success) return refuse(400, 'invalid');
      if (!quoteAgent) return refuse(503, 'unavailable');
      const asked = { jobId, byPartyId: principal.partyId };
      const deps = { ...quoteAgent, now: () => auth.now?.() ?? new Date() };
      try {
        const draft = words?.success
          ? await fillQuoteJobsForOperator(auth.db, principal, { ...asked, ...words.data }, deps)
          : await draftQuoteForOperator(auth.db, principal, asked, deps);
        return c.json(route.response.parse(draft));
      } catch (error) {
        const refused = refusalOf(error);
        if (refused) return refused;
        throw error;
      }
    });
  }
  for (const key of ['deskManualQuotePreview', 'deskManualQuoteSend'] as const) {
    const route = API_ROUTES[key];
    const sending = key === 'deskManualQuoteSend';
    app.post(route.path, async (c) => {
      const principal = c.get('principal');
      if (!route.anyOf.some((capability) => can(principal, capability))) return refuse(403, 'forbidden');
      const jobId = c.req.param('jobId');
      if (!isUuid(jobId)) return refuse(404, 'not_found');
      const parsed = route.body.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) return refuse(400, 'invalid');
      const { previewKey, save, ...request } = { previewKey: '', ...parsed.data } as typeof parsed.data & {
        previewKey: string;
        save?: boolean;
      };
      const now = auth.now?.() ?? new Date();
      try {
        await requireReceiptObjects(auth.db, principal, jobId, { lines: request.jobs }, photos);
        const visit = await manualQuoteVisit(
          auth.db,
          principal,
          { jobId, minutes: request.jobs.reduce((sum, job) => sum + job.minutes, 0) },
          { vroom: configuredVroom() },
          now,
        );
        const input = { jobId, byPartyId: principal.partyId, request, visit };
        if (!sending)
          return c.json(route.response.parse(await previewManualQuote(auth.db, principal, input)));
        const result = await sendManualQuote(auth.db, principal, {
          ...input,
          previewKey,
          ...(save ? { save } : {}),
          publicSiteOrigin: delivery?.publicSiteOrigin,
          ...(delivery
            ? {
                delivery: {
                  providers: delivery.providers,
                  now: delivery.now?.() ?? now,
                  ...(delivery.compose ? { compose: delivery.compose } : {}),
                  pageStart: instantPageWhen,
                },
              }
            : {}),
        });
        // Handymen read a job's post, so it follows the work Ben has just quoted.
        await withBusiness(auth.db, principal, (scope) =>
          reviseJobPost(scope, {
            jobId,
            versionId: result.versionId,
            by: partyActor(principal.partyId),
            now,
          }),
        );
        return c.json(route.response.parse(result));
      } catch (error) {
        if (error instanceof QuoteEditRejectedError)
          return c.json({ error: 'rejected', reason: error.errors.join(' ') }, 400);
        const refused = refusalOf(error);
        if (refused) return refused;
        throw error;
      }
    });
  }
  // The founder's settings: what a change would do, then the change itself, only as previewed.
  const viewerOf = (principal: Principal): SettingsViewer => ({
    actor: partyActor(principal.partyId),
    mayCosign: (signer) => can(principal, signer === 'ben' ? 'approvals.decide' : 'settings.manage'),
    may: (capability) => can(principal, capability),
  });
  for (const key of ['founderSettingPreview', 'founderSettingSave'] as const) {
    const route = API_ROUTES[key];
    app.post(route.path, async (c) => {
      const principal = c.get('principal');
      if (!route.anyOf.some((capability) => can(principal, capability))) return refuse(403, 'forbidden');
      const settingId = c.req.param('settingId');
      if (!isFounderSettingEditId(settingId)) return refuse(404, 'not_found');
      if (!mayEdit(settingId, viewerOf(principal))) return refuse(403, 'forbidden');
      const raw: unknown = await c.req.json().catch(() => null);
      try {
        if (key === 'founderSettingPreview') {
          const preview = await withBusiness(auth.db, principal, (scope) =>
            previewSettingEdit(scope, settingId, raw),
          );
          return c.json(API_ROUTES.founderSettingPreview.response.parse(preview));
        }
        const body = API_ROUTES.founderSettingSave.body.safeParse(raw);
        if (!body.success) return refuse(400, 'invalid');
        const saved = await withBusiness(auth.db, principal, async (scope) => {
          await saveSettingEdit(scope, settingId, { ...body.data, by: partyActor(principal.partyId) });
          return founderSetting(scope, settingId, viewerOf(principal));
        });
        return c.json(API_ROUTES.founderSettingSave.response.parse(saved));
      } catch (error) {
        if (error instanceof SettingEditRefused)
          return c.json({ error: 'refused', reason: error.reasons.join(' ') }, 400);
        if (error instanceof StalePreviewError)
          return c.json({ error: 'stale_preview', reason: error.message }, 409);
        throw error;
      }
    });
  }
  serve('settingProposals', ({ scope, principal }) => settingProposals(scope, viewerOf(principal)));
  // A co-sign makes the waiting change live, or declines it; never by the person who asked for it.
  app.post(API_ROUTES.settingProposalDecide.path, async (c) => {
    const principal = c.get('principal');
    const route = API_ROUTES.settingProposalDecide;
    if (!route.anyOf.some((capability) => can(principal, capability))) return refuse(403, 'forbidden');
    const proposalId = c.req.param('proposalId');
    if (!isUuid(proposalId)) return refuse(404, 'not_found');
    const body = route.body.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return refuse(400, 'invalid');
    try {
      const status = await withBusiness(auth.db, principal, (scope) =>
        decideProposal(scope, proposalId, {
          decision: body.data.decision,
          by: partyActor(principal.partyId),
          mayCosign: viewerOf(principal).mayCosign,
        }),
      );
      if (status === 'stale')
        return c.json({ error: 'stale', reason: 'the setting changed since this was asked for' }, 409);
      return c.json(route.response.parse({ status }));
    } catch (error) {
      if (error instanceof CosignRefused) return c.json({ error: 'forbidden', reason: error.message }, 403);
      if (error instanceof ProposalClosedError)
        return error.status === 'not found'
          ? refuse(404, 'not_found')
          : c.json({ error: 'closed', reason: error.message }, 409);
      throw error;
    }
  });
  serve('deskCalls', ({ scope }) => readBenCalls(scope));
  serve('deskJobs', ({ scope, principal }) => deskJobs(scope, principal));
  app.get(DESK_LIVE_ROUTE.path, (c) => {
    const principal = c.get('principal');
    if (!DESK_LIVE_ROUTE.anyOf.some((capability) => can(principal, capability)))
      return refuse(403, 'forbidden');
    if (!live) return refuse(503, 'unavailable');
    return liveStream(live, principal.businessId, liveHeartbeatMs);
  });
  const readServices = servicesReader(options.serviceReaders, () => auth.now?.() ?? new Date());
  serve('deskServices', () => readServices());
  serve('deskHome', ({ scope, now }) => deskHome(scope, now, exceptionSources));
  serve('deskSpamTags', ({ scope }) => deskSpamTags(scope));
  serve('deskBrief', ({ scope, principal, now }) =>
    deskBrief(scope, now, principal.partyId, exceptionSources),
  );
  serve('deskCustomer', ({ scope, params, now }) =>
    isUuid(params.partyId) ? deskCustomer(scope, params.partyId, now) : Promise.resolve(null),
  );
  serve('deskJobCustomer', ({ scope, params, now }) =>
    isUuid(params.jobId) ? deskJobCustomer(scope, params.jobId, now) : Promise.resolve(null),
  );
  const pageDeps = quotePage && { ...(photos ? { photos } : {}), ...quotePage, db: auth.db };
  serve('deskQuotePreview', async ({ scope, params, now }) =>
    pageDeps && isUuid(params.jobId) ? previewQuotePage(scope, params.jobId!, pageDeps, now) : null,
  );
  if (quotePage) {
    // The desk reads an invoice's PDF as itself; the customer's link stays theirs.
    app.get(DESK_INVOICE_PDF_PATH, async (c) => {
      const principal = c.get('principal');
      if (!can(principal, 'desk.view_all')) return refuse(403, 'forbidden');
      const invoiceId = c.req.param('invoiceId')!;
      const pdf = isUuid(invoiceId)
        ? await withBusiness(auth.db, principal, async (scope) => {
            const [invoice] = await scope.tx
              .select({ jobId: schema.invoices.jobId, status: schema.invoices.status })
              .from(schema.invoices)
              .where(
                and(eq(schema.invoices.businessId, scope.businessId), eq(schema.invoices.id, invoiceId)),
              );
            const token =
              invoice && invoice.status !== 'void' ? await invoicePdfTokenOfJob(scope, invoice.jobId) : null;
            return token ? loadInvoicePdf(scope, quotePage.documents, token) : null;
          })
        : null;
      if (!pdf) return refuse(404, 'not_found');
      return new Response(Buffer.from(pdf), {
        status: 200,
        headers: {
          'content-type': 'application/pdf',
          'content-disposition': 'inline; filename="invoice.pdf"',
          'cache-control': 'private, no-store',
        },
      });
    });
  }
  serve('deskTeamList', ({ scope, now }) => deskTeamList(scope, now));
  serve('deskTeamRecord', ({ scope, params, now }) => deskTeamRecord(scope, params.partyId ?? '', now));
  serve('deskTeamNow', ({ scope, params, now }) =>
    deskTeamNow(scope, params.partyId ?? '', now, exceptionSources),
  );
  const after = (requestUrl: string) => new URL(requestUrl).searchParams.get('after');
  serve('deskTeamJobs', ({ scope, params, requestUrl }) =>
    deskTeamJobs(scope, params.partyId ?? '', after(requestUrl)),
  );
  serve('deskTeamPickups', ({ scope, params, requestUrl }) =>
    deskTeamPickups(scope, params.partyId ?? '', after(requestUrl)),
  );
  serve('deskTeamFeedback', ({ scope, params, requestUrl }) =>
    deskTeamFeedback(scope, params.partyId ?? '', after(requestUrl)),
  );
  serve('deskTeamPay', ({ scope, params, now, requestUrl }) =>
    deskTeamPay(scope, params.partyId ?? '', now, after(requestUrl)),
  );
  serve('deskHandymen', ({ scope, now, requestUrl }) => deskHandymen(scope, now, { photos, requestUrl }));
  serve('handymanAvailability', ({ scope, principal, params, now }) =>
    handymanAvailability(scope, principal, params.partyId ?? '', now),
  );
  {
    const route = API_ROUTES.setHandymanAvailability;
    app.post(route.path, async (c) => {
      const principal = c.get('principal');
      if (!route.anyOf.some((capability) => can(principal, capability))) return refuse(403, 'forbidden');
      const parsed = route.body.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) return refuse(400, 'invalid');
      try {
        const now = auth.now?.() ?? new Date();
        const view = await withBusiness(auth.db, principal, (scope) =>
          changeHandymanAvailability(scope, principal, c.req.param('partyId') ?? '', parsed.data, now),
        );
        return c.json(route.response.parse(view));
      } catch (error) {
        if (error instanceof AvailabilityRefused)
          return refuse(error.code === 'not_found' ? 404 : error.code === 'invalid' ? 400 : 422, error.code);
        throw error;
      }
    });
  }
  serve('founderView', ({ scope, now }) => founderView(scope, now));
  serve('deskVitals', ({ scope, now }) => deskVitals(scope, now));
  serve('founderBookings', ({ scope, now }) => founderBookings(scope, now));
  serve('founderVatReturn', async ({ scope, params }) => {
    const quarterStart = params.quarterStart ?? '';
    if (!isCalendarDate(quarterStart) || !quarterStart.endsWith('-01')) return null;
    return vatReturnFor(scope, quarterStart);
  });
  serve('founderBookkeepingExport', async ({ scope, params }) => {
    const from = params.from ?? '';
    const to = params.to ?? '';
    if (!isCalendarDate(from) || !isCalendarDate(to) || to < from) return null;
    const book = await bookkeepingExportFor(scope, from, to);
    return {
      periodStart: book.periodStart,
      periodEnd: book.periodEnd,
      rowCount: book.rows.length,
      adviserNote: book.adviserNote,
      csv: book.csv,
    };
  });
  serve('measuringAgent', ({ scope }) => measuringAgentView(scope));
  serve('deskScore', ({ scope }) => deskScoreView(scope));
  serve('deskChatMarks', ({ scope }) => chatMarksView(scope));
  app.post(API_ROUTES.measuringAgentEdit.path, async (c) => {
    const principal = c.get('principal');
    const route = API_ROUTES.measuringAgentEdit;
    if (!route.anyOf.some((capability) => can(principal, capability))) return refuse(403, 'forbidden');
    const body = route.body.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return refuse(400, 'invalid');
    try {
      const view = await withBusiness(auth.db, principal, async (scope) => {
        await editMeasuringAgent(scope, body.data, partyActor(principal.partyId));
        return measuringAgentView(scope);
      });
      return c.json(route.response.parse(view));
    } catch (error) {
      if (error instanceof MeasuringAgentEditRefused)
        return c.json({ error: 'refused', reason: error.message }, 409);
      throw error;
    }
  });
  serve('customerPrice', ({ scope }) => customerPriceView(scope));
  app.post(API_ROUTES.customerPriceEdit.path, async (c) => {
    const principal = c.get('principal');
    const route = API_ROUTES.customerPriceEdit;
    if (!route.anyOf.some((capability) => can(principal, capability))) return refuse(403, 'forbidden');
    const body = route.body.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return refuse(400, 'invalid');
    try {
      const view = await withBusiness(auth.db, principal, async (scope) => {
        await editCustomerPrice(scope, body.data, partyActor(principal.partyId));
        return customerPriceView(scope);
      });
      return c.json(route.response.parse(view));
    } catch (error) {
      if (error instanceof CustomerPriceEditRefused)
        return c.json({ error: 'refused', reason: error.message }, 409);
      throw error;
    }
  });
  serve('founderSettings', ({ scope, principal }) => founderSettings(scope, viewerOf(principal)));
  serve('founderEvals', () => scoreboardView(evalScoreboards));
  serve('deskHeldTurn', async ({ scope, params }) => {
    const { turnId } = params;
    return isUuid(turnId) ? heldTurn(scope, turnId) : null;
  });
  serve('jobSheet', async ({ scope, principal, params, now, requestUrl }) => {
    const { jobId } = params;
    return isUuid(jobId) ? jobSheet(scope, principal, jobId, now, photos, requestUrl) : null;
  });
  serve('handymanInbox', ({ scope, principal, now, requestUrl }) =>
    handymanInbox(scope, principal.partyId, now, photos, requestUrl),
  );
  serve('handymanThread', async ({ scope, principal, params, now, requestUrl }) => {
    const { jobId } = params;
    if (!isUuid(jobId)) return null;
    const thread = await readHandymanThread(scope, {
      jobId,
      partyId: principal.partyId,
      desk: can(principal, 'desk.view_all'),
      now,
    });
    return withThreadMedia(scope, thread, photos, requestUrl);
  });
  serve('handymanQuote', async ({ scope, principal, params }) => {
    const { jobId } = params;
    return isUuid(jobId) ? quoteForHandyman(scope, principal.partyId, jobId) : null;
  });

  const message = API_ROUTES.handymanMessage;
  app.post(message.path, async (c) => {
    const principal = c.get('principal');
    if (!message.anyOf.some((capability) => can(principal, capability))) return refuse(403, 'forbidden');
    if (!providers) return refuse(503, 'unavailable');
    const { jobId } = c.req.param();
    if (!isUuid(jobId)) return refuse(404, 'not_found');
    const body = HandymanMessageRequest.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return refuse(400, 'invalid');
    const now = auth.now?.() ?? new Date();
    const result = await sendHandymanMessage(
      auth.db,
      principal,
      {
        jobId,
        contractorPartyId: principal.partyId,
        ...(body.data.text !== undefined ? { text: body.data.text } : {}),
        ...(body.data.preset !== undefined ? { preset: body.data.preset } : {}),
        ...(body.data.answersComplaint !== undefined ? { answersComplaint: body.data.answersComplaint } : {}),
        idempotencyKey: body.data.idempotencyKey,
      },
      { providers, now: () => now },
    );
    if (result.outcome === 'absent') return refuse(404, 'not_found');
    return c.json(message.response.parse(result));
  });

  /** Serve one POST route. A body the contract does not recognise is a 400, before any change. */
  const servePost = <
    K extends
      | 'deskErasurePerson'
      | 'deskChatMarkEdit'
      | 'resolveException'
      | 'deskHeldPriceChange'
      | 'deskFoundWorkPrice'
      | 'deskCompletionAction'
      | 'reassignException'
      | 'openingBalances'
      | 'deskCallFacts'
      | 'deskInstantPriceOverride'
      | 'deskReissueQuoteHeld'
      | 'deskNudgeHandyman'
      | 'deskAsk'
      | 'deskEmailRead'
      | 'closeAsSpam'
      | 'stopIgnoringSender'
      | 'deskCustomerNote'
      | 'deskHomeNote'
      | 'deskHomeAccess'
      | 'deskHomeLetRooms'
      | 'tagSender'
      | 'confirmSpam'
      | 'deskOperateAccept'
      | 'deskOperateHandOn'
      | 'deskOperateDecide',
  >(
    key: K,
    act: (ask: {
      principal: Principal;
      params: Record<string, string>;
      body: unknown;
      now: Date;
    }) => Promise<ApiResponse<K>>,
  ) => {
    const route: ApiRoute = API_ROUTES[key];
    app.post(route.path, async (c) => {
      const principal = c.get('principal');
      if (route.anyOf.length && !route.anyOf.some((capability) => can(principal, capability)))
        return refuse(403, 'forbidden');
      const raw: unknown = await c.req.json().catch(() => null);
      const parsed = route.body?.safeParse(raw);
      if (!parsed?.success) return refuse(400, 'bad_request');
      const now = auth.now?.() ?? new Date();
      try {
        const answer = await act({ principal, params: c.req.param(), now, body: parsed.data });
        return c.json(route.response.parse(answer));
      } catch (error) {
        if (error instanceof DeskActionError) return refuse(error.status, error.code, error.reason);
        throw error;
      }
    });
  };

  // The office's own notes on a customer or a home, and the words for getting in and parking.
  const writeDown = async <T>(principal: Principal, write: (scope: BusinessScope) => Promise<T>) => {
    try {
      return await withBusiness(auth.db, principal, write);
    } catch (error) {
      if (error instanceof NoteSubjectNotFoundError) throw new DeskActionError(404, 'not_found');
      throw error;
    }
  };
  const named = (value: string | undefined) => {
    if (!isUuid(value)) throw new DeskActionError(404, 'not_found');
    return value;
  };
  for (const [key, subject] of [
    ['deskCustomerNote', (params: Record<string, string>) => ({ partyId: named(params.partyId) })],
    ['deskHomeNote', (params: Record<string, string>) => ({ propertyId: named(params.propertyId) })],
  ] as const)
    servePost(key, async ({ principal, params, body }) => {
      const about = subject(params);
      const { text } = API_ROUTES[key].body.parse(body);
      return {
        noteId: await writeDown(principal, (scope) =>
          addNote(scope, { about, text, by: partyActor(principal.partyId) }),
        ),
      };
    });
  servePost('deskHomeLetRooms', async ({ principal, params, body, now }) => {
    const propertyId = named(params.propertyId);
    const { letRooms } = API_ROUTES.deskHomeLetRooms.body.parse(body);
    try {
      await withBusiness(auth.db, principal, (scope) =>
        correctLetRooms(scope, { propertyId, letRooms, by: partyActor(principal.partyId) }, now),
      );
    } catch (error) {
      if (error instanceof LandlordNotFoundError) throw new DeskActionError(404, 'not_found');
      throw error;
    }
    return { letRooms };
  });
  servePost('deskHomeAccess', async ({ principal, params, body }) => {
    const propertyId = named(params.propertyId);
    const words = API_ROUTES.deskHomeAccess.body.parse(body);
    await writeDown(principal, (scope) =>
      setAccessNotes(scope, { propertyId, ...words, by: partyActor(principal.partyId) }),
    );
    return { accessNotes: words.accessNotes || null, parkingNotes: words.parkingNotes || null };
  });

  servePost('deskErasurePerson', ({ principal, body }) =>
    withBusiness(auth.db, principal, (scope) =>
      deskErasurePerson(scope, API_ROUTES.deskErasurePerson.body.parse(body).identifier),
    ),
  );

  servePost('deskInstantPriceOverride', async ({ principal, params, body, now }) => {
    if (!isUuid(params.jobId)) throw new DeskActionError(404, 'not_found');
    const { instant } = API_ROUTES.deskInstantPriceOverride.body.parse(body);
    try {
      const answer = await withBusiness(auth.db, principal, (scope) =>
        overrideInstantPrice(
          scope,
          { jobId: params.jobId!, instant, by: partyActor(principal.partyId) },
          now,
        ),
      );
      return { jobId: params.jobId!, ...answer };
    } catch (error) {
      if (error instanceof NoQuoteToOverrideError) throw new DeskActionError(404, 'not_found');
      throw error;
    }
  });
  servePost('deskReissueQuoteHeld', async ({ principal, params, now }) => {
    const jobId = params.jobId ?? '';
    if (!isUuid(jobId)) throw new DeskActionError(404, 'not_found');
    const current = await withBusiness(
      auth.db,
      principal,
      async (scope) => (await loadQuoteForJob(scope, jobId))?.current,
    );
    if (!current || current.status !== 'approved') throw new DeskActionError(404, 'not_found');
    try {
      const made = await reissueQuote(
        auth.db,
        principal,
        { versionId: current.id, by: partyActor(principal.partyId), ourDelay: true },
        now,
      );
      return {
        jobId,
        versionId: made.versionId,
        kind: made.kind,
        previousTotalPence: made.previousTotalPence,
        totalPence: made.totalPence,
      };
    } catch (error) {
      if (
        error instanceof QuoteNotLapsedError ||
        error instanceof ReissueSpentError ||
        error instanceof QuoteAlreadyAcceptedError
      )
        throw new DeskActionError(409, 'stale');
      throw error;
    }
  });
  servePost('deskCallFacts', async ({ principal, params, body, now }) => {
    if (!isUuid(params.bridgeId)) throw new DeskActionError(404, 'not_found');
    const answer = await withBusiness(auth.db, principal, (scope) =>
      confirmBenCallFacts(
        scope,
        params.bridgeId!,
        BenCallFacts.parse(body),
        partyActor(principal.partyId),
        now,
      ),
    );
    if (!answer) throw new DeskActionError(400, 'bad_request');
    return answer;
  });
  servePost('openingBalances', async ({ principal, body, now }) => {
    const input = body as { dryRun: boolean; invoiceId?: string };
    if (!payments || !notices) throw new DeskActionError(503, 'payments_not_configured');
    try {
      return {
        items: await requestOpeningBalances(
          auth.db,
          principal,
          { ...input, by: partyActor(principal.partyId) },
          {
            provider: payments,
            at: now,
            deliver: (outbound) =>
              sendBalanceNotices(auth.db, principal, outbound, { ...notices, now: () => now }),
          },
        ),
      };
    } catch (error) {
      if (error instanceof MoneyNotFoundError) throw new DeskActionError(404, 'not_found');
      if (error instanceof MoneyRuleError) throw new DeskActionError(400, 'bad_request');
      throw error;
    }
  });

  servePost('deskChatMarkEdit', async ({ principal, body, now }) => {
    const { id, mark } = API_ROUTES.deskChatMarkEdit.body.parse(body);
    try {
      return await withBusiness(auth.db, principal, async (scope) => {
        await markChat(scope, id, mark, partyActor(principal.partyId), now);
        return chatMarksView(scope);
      });
    } catch (error) {
      if (error instanceof ChatMarkRefused) throw new DeskActionError(404, 'not_found');
      throw error;
    }
  });
  servePost('deskHeldPriceChange', ({ principal, params, body, now }) =>
    changeHeldPrice(
      auth.db,
      principal,
      params.exceptionId ?? '',
      API_ROUTES.deskHeldPriceChange.body.parse(body),
      now,
    ),
  );

  servePost('deskFoundWorkPrice', ({ principal, params, body }) =>
    priceFoundWorkCard(
      auth.db,
      principal,
      params.exceptionId ?? '',
      API_ROUTES.deskFoundWorkPrice.body.parse(body),
      notices && commands.quoteLinkUrl ? { ...notices, quoteLinkUrl: commands.quoteLinkUrl } : null,
    ),
  );

  servePost('deskCompletionAction', ({ principal, params, body, now }) =>
    actOnCompletionCard(
      auth.db,
      principal,
      params.exceptionId ?? '',
      API_ROUTES.deskCompletionAction.body.parse(body),
      now,
      { evidence: photos, payments: payments ?? null },
    ),
  );

  const resolveCard = (
    principal: Principal,
    exceptionId: string,
    now: Date,
    body: {
      resolution: Parameters<typeof resolveDeskException>[3];
      versionId?: string;
      note?: string;
      editedBody?: string;
      reply?: true;
      amountPence?: number;
      refundReason?: RefundReason;
    },
  ) =>
    resolveDeskException(
      auth.db,
      principal,
      exceptionId,
      body.resolution,
      now,
      body.note,
      notices && commands.quoteLinkUrl ? { ...notices, quoteLinkUrl: commands.quoteLinkUrl } : null,
      delivery ?? null,
      body.amountPence,
      payments ?? null,
      body.refundReason,
      body.editedBody,
      body.reply,
      body.versionId,
    );
  servePost('resolveException', ({ principal, params, body, now }) =>
    resolveCard(principal, params.exceptionId ?? '', now, body as Parameters<typeof resolveCard>[3]),
  );
  // Operate changes a card only through the desk's own resolve and reassign.
  const operating = (principal: Principal, now: Date): OperateDeps => ({
    resolve: (exceptionKey, note) =>
      resolveCard(principal, exceptionKey, now, { resolution: 'cleared', note }),
    reassignToFounder: (exceptionKey) =>
      reassignDeskException(auth.db, principal, exceptionKey, { to: 'founder' } as ReassignBody, now),
  });
  servePost('deskOperateAccept', ({ principal, params, now }) =>
    acceptOperate(auth.db, principal, params.commitmentId ?? '', now),
  );
  servePost('deskOperateHandOn', ({ principal, params, now }) =>
    handOnOperate(auth.db, principal, params.commitmentId ?? '', now, operating(principal, now)),
  );
  servePost('deskOperateDecide', ({ principal, params, body, now }) =>
    decideOperate(
      auth.db,
      principal,
      params.commitmentId ?? '',
      (body as { note: string }).note,
      now,
      operating(principal, now),
    ),
  );
  servePost('closeAsSpam', ({ principal, params, now }) =>
    closeExceptionAsSpam(auth.db, principal, params.exceptionId ?? '', now),
  );
  servePost('stopIgnoringSender', ({ principal, params, now }) => {
    const partyId = params.partyId ?? '';
    if (!isUuid(partyId)) throw new DeskActionError(404, 'not_found');
    return withBusiness(auth.db, principal, async (scope) => {
      await stopIgnoringSender(scope, { partyId, by: partyActor(principal.partyId), at: now });
      return { outcome: 'done' as const };
    });
  });
  servePost('tagSender', ({ principal, params, now }) => {
    const partyId = params.partyId ?? '';
    if (!isUuid(partyId)) throw new DeskActionError(404, 'not_found');
    return withBusiness(auth.db, principal, async (scope) => {
      await tagSenderAgain(scope, { partyId, by: partyActor(principal.partyId), at: now });
      return { outcome: 'done' as const };
    });
  });
  servePost('confirmSpam', ({ principal, body, now }) => {
    const { ids } = body as { ids?: string[] };
    return withBusiness(auth.db, principal, async (scope) => {
      await checkSpamTags(scope, { ...(ids ? { ids } : {}), by: partyActor(principal.partyId), at: now });
      return { outcome: 'done' as const };
    });
  });
  const raiseOnJob = (key: 'raiseJobComplaint' | 'raiseJobRefund') => {
    const route: ApiRoute = API_ROUTES[key];
    app.post(route.path, async (c) => {
      const principal = c.get('principal');
      if (route.anyOf.length && !route.anyOf.some((capability) => can(principal, capability)))
        return refuse(403, 'forbidden');
      const jobId = c.req.param('jobId') ?? '';
      if (!isUuid(jobId)) return refuse(404, 'not_found');
      const raw: unknown = await c.req.json().catch(() => null);
      const parsed = route.body?.safeParse(raw);
      if (!parsed?.success) return refuse(400, 'bad_request');
      const now = auth.now?.() ?? new Date();
      try {
        const answer =
          key === 'raiseJobComplaint'
            ? await raiseJobComplaint(auth.db, principal, jobId, now)
            : await raiseJobRefund(
                auth.db,
                principal,
                jobId,
                (parsed.data as { amountPence: number }).amountPence,
                now,
                (parsed.data as { reason: RefundReason }).reason,
              );
        return c.json(route.response.parse(answer));
      } catch (error) {
        if (error instanceof DeskActionError) return refuse(error.status, error.code);
        throw error;
      }
    });
  };
  raiseOnJob('raiseJobComplaint');
  raiseOnJob('raiseJobRefund');
  servePost('deskEmailRead', async ({ principal, params, now }) => {
    if (!isUuid(params.emailId)) throw new DeskActionError(404, 'not_found');
    const found = await withBusiness(auth.db, principal, (scope) =>
      markEmailRead(scope, params.emailId!, principal.partyId, now),
    );
    if (!found) throw new DeskActionError(404, 'not_found');
    return { ok: true as const };
  });
  servePost('deskNudgeHandyman', ({ principal, params, now }) =>
    nudgeHandyman(auth.db, principal, params.jobId ?? '', now),
  );
  servePost('deskAsk', ({ principal, body, now }) =>
    askTheDesk(auth.db, principal, (body as { text: string }).text, now, exceptionSources),
  );
  servePost('reassignException', ({ principal, params, body, now }) =>
    reassignDeskException(auth.db, principal, params.exceptionId ?? '', body as ReassignBody, now),
  );

  const erase = API_ROUTES.erasePerson;
  app.post(erase.path, async (c) => {
    const principal = c.get('principal');
    if (!erase.anyOf.some((capability) => can(principal, capability))) return refuse(403, 'forbidden');
    const partyId = c.req.param('partyId') ?? '';
    if (!isUuid(partyId)) return refuse(404, 'not_found');
    const body = erase.body.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return refuse(400, 'bad_request');
    const outcome = await eraseParty(
      auth.db,
      principal,
      {
        partyId,
        verifiedBy: body.data.verifiedBy,
        by: partyActor(principal.partyId),
        now: auth.now?.() ?? new Date(),
      },
      { files: photos },
    );
    if (outcome.outcome === 'refused')
      return refuse(outcome.reason === 'not_found' ? 404 : 409, outcome.reason);
    return c.json(erase.response.parse(outcome));
  });

  const ringResolve = API_ROUTES.deskRingResolve;
  app.post(ringResolve.path, async (c) => {
    const principal = c.get('principal');
    if (!ringResolve.anyOf.some((capability) => can(principal, capability))) return refuse(403, 'forbidden');
    const { versionId } = c.req.param();
    if (!isUuid(versionId)) return refuse(404, 'not_found');
    const body = ringResolve.body.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return refuse(400, 'invalid');
    const result = await withBusiness(auth.db, principal, (scope) =>
      closeRingItem(
        scope,
        { versionId, outcome: body.data.outcome, by: partyActor(principal.partyId) },
        auth.now?.() ?? new Date(),
      ),
    );
    if (result === 'not_found') return refuse(404, 'not_found');
    return c.json(ringResolve.response.parse({ status: 'closed' }));
  });

  const benCallDeps = (placing: NonNullable<typeof calls>) => ({
    voice: placing.voice,
    publicBaseUrl: placing.publicBaseUrl,
    ...(placing.dialAllowed ? { dialAllowed: placing.dialAllowed } : {}),
    ...(auth.now ? { now: auth.now } : {}),
  });

  const leadCall = API_ROUTES.deskLeadCall;
  app.post(leadCall.path, async (c) => {
    const principal = c.get('principal');
    if (!leadCall.anyOf.some((capability) => can(principal, capability))) return refuse(403, 'forbidden');
    if (!calls) return refuse(503, 'not_configured');
    const { conversationId } = c.req.param();
    if (!isUuid(conversationId)) return refuse(404, 'not_found');
    const key = c.req.header('idempotency-key');
    if (key !== undefined && !RUN_ID.test(key)) return refuse(400, 'invalid_idempotency_key');
    const result = await placeBenCall(
      auth.db,
      principal,
      // Ben clicked Call himself: he is ready, so the office is rung at once.
      { conversationId, runId: key ?? crypto.randomUUID(), immediate: true },
      benCallDeps(calls),
    );
    if (!result.ok) return refuse(PLACE_STATUS[result.reason], result.reason);
    return c.json(leadCall.response.parse({ bridgeId: result.bridgeId, status: result.status }));
  });

  const jobCall = API_ROUTES.deskJobCall;
  app.post(jobCall.path, async (c) => {
    const principal = c.get('principal');
    if (!jobCall.anyOf.some((capability) => can(principal, capability))) return refuse(403, 'forbidden');
    if (!calls) return refuse(503, 'not_configured');
    const { jobId } = c.req.param();
    if (!isUuid(jobId)) return refuse(404, 'not_found');
    const key = c.req.header('idempotency-key');
    if (key !== undefined && !RUN_ID.test(key)) return refuse(400, 'invalid_idempotency_key');
    const result = await placeBenJobCall(
      auth.db,
      principal,
      { jobId, runId: key ?? crypto.randomUUID() },
      benCallDeps(calls),
    );
    if (!result.ok) return refuse(PLACE_STATUS[result.reason], result.reason);
    return c.json(jobCall.response.parse({ bridgeId: result.bridgeId, status: result.status }));
  });

  const ready = API_ROUTES.deskReadyCall;
  app.post(ready.path, async (c) => {
    const principal = c.get('principal');
    if (!ready.anyOf.some((capability) => can(principal, capability))) return refuse(403, 'forbidden');
    const { bridgeId } = c.req.param();
    if (!isUuid(bridgeId)) return refuse(404, 'not_found');
    const outcome = await readyCall(auth.db, principal, bridgeId, auth.now?.() ?? new Date());
    return c.json(ready.response.parse({ outcome }));
  });

  const place = API_ROUTES.placeCall;
  app.post(place.path, async (c) => {
    const principal = c.get('principal');
    if (place.anyOf.length && !place.anyOf.some((capability) => can(principal, capability)))
      return refuse(403, 'forbidden');
    if (!calls) return refuse(503, 'not_configured');
    const { jobId } = c.req.param();
    if (!isUuid(jobId)) return refuse(404, 'not_found');
    const key = c.req.header('idempotency-key');
    if (key !== undefined && !RUN_ID.test(key)) return refuse(400, 'invalid_idempotency_key');
    const result = await placeAssignedCall(
      auth.db,
      principal,
      { jobId, ...(key ? { runId: key } : {}) },
      {
        voice: calls.voice,
        publicBaseUrl: calls.publicBaseUrl,
        ...(calls.transcriber ? { transcriber: calls.transcriber } : {}),
        ...(calls.dialAllowed ? { dialAllowed: calls.dialAllowed } : {}),
        ...(auth.now ? { now: auth.now } : {}),
      },
    );
    if (!result.ok) return refuse(PLACE_STATUS[result.reason], result.reason);
    return c.json(place.response.parse({ bridgeId: result.bridgeId, status: result.status }));
  });

  const route = API_ROUTES.deskRouteHeldTurn;
  app.post(route.path, async (c) => {
    const principal = c.get('principal');
    if (!route.anyOf.some((capability) => can(principal, capability))) return refuse(403, 'forbidden');
    const { turnId } = c.req.param();
    if (!isUuid(turnId)) return refuse(404, 'not_found');
    const body = RouteHeldTurnRequest.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return refuse(400, 'invalid');
    const result = await withBusiness(auth.db, principal, (scope) =>
      routeHeldTurn(scope, { turnId, jobId: body.data.jobId, by: partyActor(principal.partyId) }),
    );
    if (result === 'absent') return refuse(404, 'not_found');
    if (result === 'not_listed') return refuse(400, 'not_listed');
    return c.json(route.response.parse({ outcome: 'routed', jobId: body.data.jobId }));
  });

  const close = API_ROUTES.deskCloseHeldTurn;
  app.post(close.path, async (c) => {
    const principal = c.get('principal');
    if (!close.anyOf.some((capability) => can(principal, capability))) return refuse(403, 'forbidden');
    const { turnId } = c.req.param();
    if (!isUuid(turnId)) return refuse(404, 'not_found');
    const body = CloseHeldTurnRequest.safeParse(await c.req.json().catch(() => ({})));
    if (!body.success) return refuse(400, 'invalid');
    const result = await withBusiness(auth.db, principal, (scope) =>
      closeHeldTurn(scope, { turnId, by: partyActor(principal.partyId), note: body.data.note }),
    ).catch((error: unknown) => {
      if (error instanceof TypeError) return 'forbidden' as const;
      throw error;
    });
    if (result === 'forbidden') return refuse(403, 'forbidden');
    if (result === 'absent') return refuse(404, 'not_found');
    return c.json(close.response.parse({ outcome: 'done' }));
  });

  const commands: CommandDeps = {
    db: auth.db,
    notices,
    photos,
    balance:
      quotePage?.payments && notices
        ? {
            provider: quotePage.payments,
            pdf: { documents: quotePage.documents, publicBaseUrl: quotePage.publicBaseUrl },
            now: auth.now,
          }
        : null,
    quoteLinkUrl: quotePage
      ? (token) => `${quotePage.publicBaseUrl.replace(/\/+$/, '')}${quoteLinkPath(token)}`
      : null,
  };
  mountDeskWriting(app, {
    db: auth.db,
    providers,
    quoteLinkUrl: commands.quoteLinkUrl ?? null,
    now: () => auth.now?.() ?? new Date(),
  });
  // Ben moves a booked job: to another handyman on the same day, or to another day the customer picks.
  const move = API_ROUTES.deskMoveJob;
  app.post(move.path, async (c) => {
    const principal = c.get('principal');
    if (!move.anyOf.some((capability) => can(principal, capability))) return refuse(403, 'forbidden');
    const jobId = c.req.param('jobId') ?? '';
    if (!isUuid(jobId)) return refuse(404, 'not_found');
    const body = move.body.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return refuse(400, 'bad_request');
    const now = auth.now?.() ?? new Date();
    try {
      const answer = await moveDeskJob(
        auth.db,
        principal,
        jobId,
        body.data,
        now,
        notices && commands.quoteLinkUrl ? { ...notices, quoteLinkUrl: commands.quoteLinkUrl } : null,
      );
      return c.json(move.response.parse(answer));
    } catch (error) {
      if (error instanceof JobMoveError) return refuse(error.status, error.code);
      throw error;
    }
  });
  // Ben cancels a job before its work starts: the day freed, everything paid refunded, both told.
  const cancel = API_ROUTES.deskCancelJob;
  app.post(cancel.path, async (c) => {
    const principal = c.get('principal');
    if (!cancel.anyOf.some((capability) => can(principal, capability))) return refuse(403, 'forbidden');
    const jobId = c.req.param('jobId') ?? '';
    if (!isUuid(jobId)) return refuse(404, 'not_found');
    if (!cancel.body.safeParse(await c.req.json().catch(() => null)).success)
      return refuse(400, 'bad_request');
    const now = auth.now?.() ?? new Date();
    try {
      const answer = await cancelDeskJob(auth.db, principal, jobId, now, {
        notices,
        payments: payments ?? null,
      });
      return c.json(cancel.response.parse(answer));
    } catch (error) {
      if (error instanceof JobCancelError) return refuse(error.status, error.code);
      throw error;
    }
  });

  const command = (
    key:
      | 'jobProgress'
      | 'jobRunningLate'
      | 'jobComplete'
      | 'jobExtraWork'
      | 'jobSiteQuoteStart'
      | 'jobSiteQuote'
      | 'jobExtraWorkReplies'
      | 'jobExtraWorkSend'
      | 'jobExtraWorkNotRight'
      | 'jobExtraWorkAccept'
      | 'jobExtraWorkDecline',
    run: (principal: Principal, jobId: string, request: Request) => Promise<unknown>,
  ) => {
    const route: ApiRoute = API_ROUTES[key];
    app.post(route.path, async (c) => {
      const principal = c.get('principal');
      if (route.anyOf.length && !route.anyOf.some((capability) => can(principal, capability)))
        return refuse(403, 'forbidden');
      const jobId = c.req.param('jobId') ?? '';
      try {
        const answer = await run(principal, jobId, c.req.raw);
        return c.json(route.response.parse(answer));
      } catch (error) {
        const refused = commandFailure(error);
        if (refused) return refused;
        throw error;
      }
    });
  };
  command('jobProgress', (principal, jobId, request) => postProgress(commands, principal, jobId, request));
  command('jobRunningLate', (principal, jobId, request) =>
    postRunningLate(commands, principal, jobId, request),
  );

  const upload = API_ROUTES.jobFileUpload;
  app.post(upload.path, async (c) => {
    const principal = c.get('principal');
    if (!upload.anyOf.some((capability) => can(principal, capability))) return refuse(403, 'forbidden');
    try {
      const answer = await postJobFile(commands, principal, c.req.param('jobId') ?? '', c.req.raw);
      return c.json(upload.response.parse(answer));
    } catch (error) {
      const refused = commandFailure(error);
      if (refused) return refused;
      throw error;
    }
  });
  const stored = API_ROUTES.jobFileStored;
  app.post(stored.path, async (c) => {
    const principal = c.get('principal');
    if (!stored.anyOf.some((capability) => can(principal, capability))) return refuse(403, 'forbidden');
    try {
      const answer = await postJobFileStored(
        commands,
        principal,
        c.req.param('jobId') ?? '',
        c.req.param('documentId') ?? '',
        c.req.raw,
      );
      return c.json(stored.response.parse(answer));
    } catch (error) {
      const refused = commandFailure(error);
      if (refused) return refused;
      throw error;
    }
  });

  const receipt = API_ROUTES.jobReceipt;
  app.post(receipt.path, async (c) => {
    const principal = c.get('principal');
    if (!receipt.anyOf.some((capability) => can(principal, capability))) return refuse(403, 'forbidden');
    const { jobId } = c.req.param();
    try {
      await requireJobFileLead(auth.db, principal, jobId ?? '', principal.partyId);
      const body = JobReceiptRequest.safeParse(await c.req.json().catch(() => null));
      if (!body.success) return refuse(400, 'rejected');
      const filed = await recordDayReceipt(auth.db, principal, jobId ?? '', body.data, photos);
      if (!filed) return refuse(404, 'not_found');
      // An overspend is put to the customer before the work continues: extra work of materials
      // alone, the receipt's amount over the quote at cost. Where it cannot be asked (he has not
      // arrived, or other extra work is already open), Ben's card is what stands and he is told to call.
      let askedCustomer = false;
      // Asked only where she can be told: a proposal nobody hears of would hold the job for nothing.
      if (filed.ask && commands.notices && commands.quoteLinkUrl) {
        try {
          const asked = await proposeExtraWork(
            auth.db,
            principal,
            {
              jobId: jobId ?? '',
              byPartyId: principal.partyId,
              line: {
                title: filed.ask.title,
                category: filed.ask.category,
                minutes: 0,
                materials: [
                  {
                    name: filed.ask.name,
                    quantity: 1,
                    receiptUnitPence: filed.overspendPence,
                    receiptDocumentId: filed.documentId,
                  },
                ],
              },
              materialsOnly: true,
            },
            { ...commands.notices, quoteLinkUrl: commands.quoteLinkUrl },
          );
          askedCustomer = asked.status === 'proposed' && asked.lineKey.startsWith('materials-');
        } catch (error) {
          if (!(error instanceof JobCommandError) && !(error instanceof QuoteEditRejectedError)) throw error;
        }
      }
      return c.json(
        receipt.response.parse({
          documentId: filed.documentId,
          outcome: filed.outcome,
          overspendPence: filed.overspendPence,
          askedCustomer,
        }),
      );
    } catch (error) {
      const refused = commandFailure(error) ?? refusalOf(error);
      if (refused) return refused;
      throw error;
    }
  });
  command('jobComplete', (principal, jobId, request) => postComplete(commands, principal, jobId, request));
  command('jobExtraWork', (principal, jobId, request) => postExtraWork(commands, principal, jobId, request));
  command('jobSiteQuoteStart', (principal, jobId, request) =>
    postSiteQuoteStart(commands, principal, jobId, request),
  );
  command('jobSiteQuote', (principal, jobId, request) => postSiteQuote(commands, principal, jobId, request));
  command('jobExtraWorkReplies', (principal, jobId, request) =>
    postExtraReplies(commands, principal, jobId, request),
  );
  command('jobExtraWorkSend', (principal, jobId, request) =>
    postExtraSend(commands, principal, jobId, request),
  );
  command('jobExtraWorkNotRight', (principal, jobId, request) =>
    postExtraNotRight(commands, principal, jobId, request),
  );
  command('jobExtraWorkAccept', (principal, jobId, request) =>
    postExtraAccept(commands, principal, jobId, request),
  );
  command('jobExtraWorkDecline', (principal, jobId, request) =>
    postExtraDecline(commands, principal, jobId, request),
  );

  mountOpsConsole(app, { ...options, photos, notices });
  mountFeed({ app, options: { ...options, photos, notices } }, photos);

  app.notFound(() => refuse(404, 'not_found'));
  app.onError((error, c) => {
    // The reason stays in the log; the answer says only that it was ours.
    reportFailure({ route: c.req.routePath }, error);
    return refuse(500, 'internal');
  });
  return app;
}
