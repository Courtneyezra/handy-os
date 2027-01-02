/**
 * The customer's quote page, as the API serves it: the quote behind a link, book-and-pay in one
 * step, the payment provider's webhook that settles it, and the link's preview.
 *
 *   GET  /public/v1/quotes/:token            the quote as it stands. Reads only
 *   POST /public/v1/quotes/:token/open       the customer has it open: the first one starts the price lock
 *   POST /public/v1/quotes/:token/checkout   hold the date and start the one payment
 *   POST /public/v1/quotes/:token/refresh    the customer asks for the expired quote again: its one reissue
 *   POST /public/v1/quotes/:token/cancel     the customer cancels the payment in progress, to choose again
 *   POST /public/v1/quotes/:token/extra-work/accept   the customer accepts the extra work found on site
 *   POST /public/v1/quotes/:token/extra-work/decline  the customer declines it
 *   POST /public/v1/quotes/:token/concern    the customer says a paid job is not right: one complaint
 *   POST /public/v1/quotes/:token/price      what the lines kept come to at a date tier. Reads only
 *   POST /public/v1/quotes/:token/message-us the customer asks to talk: the business's WhatsApp, through the gate
 *   POST /webhooks/payments/:businessId      the provider says what became of a payment, or of a
 *                                            landlord plan's card page
 *   GET  /q/:token                           the link that is sent: its preview, and the way to the page
 *   GET  /q/:token/preview.png               the preview picture
 *   GET  /public/v1/invoices/:token.pdf      the balance invoice's PDF, once the work is finished
 *
 * Nobody signs in to read a quote. The link's token is the whole credential: it names its business,
 * so the request runs in that business's scope and no other, and carries a part nobody can guess.
 * A token that opens nothing is a 404 that says nothing more.
 * It also authorizes customer completion; QUOTE_PAGE_ROUTES in contracts owns that route contract.
 *
 * Nothing here decides a price, a date or a posting. The price is the approved version's (the one
 * price writer), the dates are the one resolver's, the deposit is the money package's rule, and the
 * money moves through `settleCheckout`, which posts to the one ledger. This file puts them in order:
 *
 *   choice     the lines the customer keeps and the date tier they pick (`quote-choice.ts`): the lines
 *              kept are the job and what is charged, at the tier's discount from the price writer;
 *              the tier says which place is held. Their answers are recorded with the checkout.
 *   checkout   one transaction holds the date and opens the checkout for the payment window: as long
 *              as the date is held (the longer of the hold and the provider's shortest session),
 *              never beyond the price lock; the provider is asked for the payment, expiring then
 *              too, after it commits, never inside it; a second records what the provider said
 *   cancel     the provider withdraws the payment first; only then is the checkout closed, and the
 *              customer chooses again at the price that is still held
 *   webhook    proves itself by signature over its raw body before a field is read, then one
 *              transaction issues the invoice, records the payment, books the date and moves the
 *              job on. A payment for a checkout that no longer stands books nothing: it is held
 *              unallocated for the desk. Delivered twice, it changes nothing the second time.
 *              When a date was booked, the customer is texted the date and the handyman's name
 *              after that transaction, through the one gate. A text that is refused or throws
 *              does not undo the booking and does not fail the webhook.
 *
 * Like the channel routes these are plain `Request` to `Response` functions; `createApp` mounts them.
 */
import { randomUUID } from 'node:crypto';
import type { GateDeps } from '@handy-os/comms';
import {
  HANDYMAN_SCENE_SLOTS,
  SCENE_FOR_CATEGORY,
  type HandymanSceneSlot,
  APPROVED_TEMPLATES,
  CustomerCompletionRequest,
  HERO_IMAGE_VARIANTS,
  IMAGE_VARIANT_CONTENT_TYPE,
  imageVariantStorageKey,
  THUMB_IMAGE_VARIANT,
  SCENE_IMAGE_VARIANT,
  VIDEO_CLIP_VARIANT,
  VIDEO_POSTER_VARIANT,
  type ImageVariantName,
  type ImageVariants,
  ANOTHER_JOB_MESSAGE,
  bookAgainMessage,
  DateChangeChoice,
  PaidDayChoice,
  DateChangeConfirmation,
  exceptionKey,
  greetingFirstName,
  invoicePdfPath,
  isUuid,
  JOB_STAGES,
  partyActor,
  QUOTE_PAGE_ROUTES,
  QuoteCheckoutRequest,
  QuoteConcernRequest,
  QuoteExtraWorkAnswer,
  QuoteServiceAddressRequest,
  quoteLinkPath,
  quotePagePath,
  QuotePageView,
  PUBLIC_SHOWCASE_ROUTES,
  PublicShowcaseView,
  QuoteWidenWindowRequest,
  QuoteApproveRequest,
  QuoteBookInstantRequest,
  QuoteEarlierAnswer,
  QuotePicksView,
  systemActor,
  type Actor,
  type CustomerVisit,
  type JobStage,
  type ProgressStep,
  QuoteChoicePriceRequest,
  QuotePageInteraction,
  quotePageInteractionDetail,
  QuoteRefusalReason,
  type QuoteBookingStep,
  type QuotePageInteractionDetail,
  type QuotePageInteractionName,
  type QuoteChoicePrice,
  type QuoteMessageUsSent,
  type QuoteCheckoutRefusal,
  type QuoteCheckoutStarted,
  type QuoteServiceAddressRefusal,
  QuoteExtrasRequest,
  type QuoteExtrasRefusal,
  QuoteAddressPickRequest,
  QuoteAddressSearchRequest,
  type QuoteAddressPicked,
  type QuoteAddressSearchRefusal,
  type QuoteAddressSuggestions,
  type QuoteWalletCheckoutStarted,
  type PricedLine,
  type QuotePageLine,
  type WelcomeGiftGrant,
  wistiaSwatchUrl,
  cancellationWords,
  ServiceOptionSet,
  type ServiceOption,
} from '@handy-os/contracts';
import { nudgeHandyman, customerInputSequence, ENDED_JOB_STAGES, sendMessage } from '@handy-os/comms';
import { pageImageCache } from './page-image-cache';
import {
  enqueueJob,
  queueSchema,
  schema,
  withBusiness,
  type BusinessScope,
  type Database,
  isTenantsRepair,
} from '@handy-os/db';
import {
  clearPaymentFailed,
  readCancellationPolicy,
  raiseComplaint,
  clearNoBookableDates,
  noteBookableDates,
  raiseNoBookableDates,
  raisePaidWithoutDate,
  raiseAddressOutsideQuote,
  clearAddressCards,
  jobPostcodeOf,
  raisePaymentFailed,
  recordServiceAddress,
  resolveException,
  addressSearchAreaOf,
  serviceAddressNeed,
  takesServiceAddress,
  transitionJobStage,
  versionOffersEvenings,
  widenJobCustomerTimeframe,
} from '@handy-os/desk';
import {
  customerWindow,
  needsSoonest,
  priceBand,
  recommendedWay,
  widenTarget,
  type CustomerWindow,
} from '@handy-os/domain';
import {
  confirmCustomerCompletion,
  objectStoreFromEnv,
  signDocumentRead,
  type ObjectStore,
  workExampleRead,
  workPreviewRead,
  workGalleryFiles,
  heroImageFile,
  teamFiles,
  teamPhotoRead,
  heroImageRead,
  heroPreviewPhoto,
  sceneFile,
  sceneFilesOf,
  recordedVariants,
  type SceneFile,
  paidJobMoney,
  declineExtraWork,
  pendingExtraWork,
  answeredExtraWork,
  attachClaimCheckout,
  instantBookingPaid,
  noteBookedWithinLimit,
  cancelledJob,
  closeUnallocatedRefunded,
  noteNightVisitPaid,
  settleCheckoutPayment,
  PicksBookRefusal,
  picksDiary,
  picksToday,
  datesForTier,
  teamDiaryDates,
  answerGap,
  quotePicksView,
  closeInstantCheckout,
  approvableCardOf,
  approveWithSavedCard,
  giftTask,
  instantCheckoutTakes,
  instantPageFlexible,
  orderPlacesByStrategy,
  packerSettings,
  placeAccepts,
  startInstantBooking,
  paidDayPicker,
  openTenantPicks,
  recordTenantPicksChosen,
  tenantPicksChosenOn,
  PaidDayUnavailableError,
  pickPaidDay,
  earlyStartFor,
  recordEarlyStartRequest,
  readHandycamEnabled,
} from '@handy-os/orchestration';
import {
  completeJob as presentBalance,
  sendBalanceNotices,
  cancelCheckout,
  failCheckout,
  loadCheckout,
  InvoiceExistsError,
  invoicePdfTokenOfJob,
  businessOfInvoicePdfToken,
  loadInvoicePdf,
  PaymentInProgressError,
  loadOpenCheckout,
  loadPaidCheckout,
  openCheckout,
  assertCheckoutCustomer,
  CheckoutCustomerUnavailableError,
  RepairHomeGoneError,
  paymentPlan,
  readMoneySetting,
  ServiceAddressRequiredError,
  recordPaymentRequested,
  recordProviderFee,
  applyBalanceOutcome,
  confirmHeldRefund,
  refundCustomer,
  expireCheckout,
  type DocumentStore,
  type PaymentEvent,
  type PaymentProvider,
  type WalletPayments,
  loadPaymentTerms,
  sumPence,
  completeCardPage,
  addInvoiceLines,
  pricedLinesOfQuote,
  invoicedWindowPence,
  reviseAgreedPay,
  optionPurchaseCause,
  keepReceipt,
  payableOnce,
  heldChargeCheckout,
} from '@handy-os/money';
import {
  businessOfQuoteLinkToken,
  findQuoteLink,
  findQuoteLinkForJob,
  loadPriceLock,
  loadQuoteForJob,
  readQuoteForJob,
  loadQuoteVersion,
  onSiteMinutes,
  priceFocusedOf,
  priorityPlaces,
  priorityReachEnds,
  followUpUrgencyOf,
  tierDays,
  QuoteAlreadyAcceptedError,
  QuoteEconomicsError,
  withQuoteEconomics,
  customerContribution,
  quotePaymentTerms,
  recordCheckoutEconomics,
  serviceOptionVatRateBps,
  serviceOptionQuotedLines,
  QuoteNotLapsedError,
  quotePageVariationFor,
  loadBusinessReviews,
  loadQuoteVideos,
  recordQuoteOpened,
  recordQuotePageInteraction,
  wayOfChoice,
  reissueQuote,
  ReissueSpentError,
  StaleQuoteVersionError,
  StaleQuoteScopeError,
  withdrawRevision,
  grantWelcomeGift,
  flexOptionsOf,
  eveningFeeOf,
  recordDateRouteChoice,
  routeBanded,
  addServiceOptionLinesAfterBooking,
  isServiceOptionLine,
  addedAfterBooking,
  optionWorkPence,
  priceServiceOptions,
  shownPrice,
  steppedCharge,
  QuoteLinesFixedError,
  ServiceOptionUnavailableError,
  serviceOptionsLeft,
  serviceOptionOfLine,
  serviceOptionsOffered,
  TENANT_REPAIR_INCLUDED,
  welcomeGiftOffer,
  WelcomeGiftUnavailableError,
  type QuoteMessaging,
  type QuoteVersionView,
  instantPriceOf,
  isFastTrackLine,
  isFixedPriceCoverLine,
  keptLinesPriced,
  loadPriceBandPercent,
  landlordQuoteOf,
  raiseRepairHomeGone,
  recordedServiceOptions,
  namesAnotherGuaranteePeriod,
  refuseUnderFloorLoneDate,
  readLoneVisitSettings,
} from '@handy-os/quoting';
import {
  landlordOwnJobOf,
  accessTenantOf,
  noteAccessTenant,
  recordTenantAtJobHome,
  LandlordRefusedError,
  payerNameOfJob,
  repairLandlordStands,
  type AddressLookup,
  type PayerName,
} from '@handy-os/identity';
import {
  dateChangePicker,
  extraVisitsOfJob,
  holdDateChange,
  confirmDateChange,
  DateChangeFeeChangedError,
  BookingNotConfirmedError,
  BookingNotFoundError,
  growVisit,
  lockDiary,
  placeExtraWork,
  addDays,
  keptToTenantDays,
  quoteDiary,
  confirmBooking,
  holdSlot,
  JobAlreadyBookedError,
  loadJobBooking,
  releaseHold,
  sendBookingConfirmation,
  BOOKING_CONFIRMATION_RETRY_DELAY_MS,
  SLOT_HOLD_MINUTES,
  SlotUnavailableError,
  ukDay,
  diaryMinutes,
  priorityWithheldOn,
  planHomeVisits,
} from '@handy-os/scheduling';
import { and, asc, eq, isNull, sql, TransactionRollbackError } from 'drizzle-orm';
import { acceptOrRaiseBelowPaid, commandFailure } from './commands';
import {
  answersOf,
  chargeFor,
  chargeOptions,
  ChoiceRefused,
  arrivalTold,
  chargeChoice,
  chargedDue,
  checkoutPriceOf,
  declinedOptions,
  optionEconomicsLines,
  pickedFor,
  linesOnPage,
  optionMinutes,
  optionsToAdd,
  recordAnswers,
  recordOptions,
  resolveChoice,
  sameCharge,
  stepWhole,
  tiersOnPage,
  bookableDates,
  totalsOf,
  type DiaryDate,
} from './quote-choice';
import { contextOnPage } from './quote-context';
import { recordedQuoteChoices, type QuoteChoices } from './quote-choices';
import {
  PREVIEW_HEIGHT,
  PREVIEW_WIDTH,
  quoteLinkDocument,
  renderQuotePreview,
  type QuotePreview,
} from './quote-preview';
import { customerMediaOfJob, extraWorkPhotosOfJob, extraWorkVideosOfJob } from './views/media';
import { presentationOfVersion } from './views/presentation';
import { MAX_WEBHOOK_BYTES, rawBody } from './webhooks';

const {
  assignments,
  businesses,
  contractorProfiles,
  documents,
  invoices,
  jobs,
  objectives,
  parties,
  quotes,
  quoteLinks,
  senderIdentities,
} = schema;

export interface QuotePageDeps {
  db: Database;
  photos?: ObjectStore;
  /**
   * The payment provider, or null while none is configured: the page then offers no date to book and
   * pay, a checkout is refused before any date is held, and the provider's webhook is answered that
   * payments are not configured.
   */
  payments: PaymentProvider | null;
  /** Where the balance invoice's PDF is kept. The fake, until a durable store is built. */
  documents: DocumentStore;
  /** The business's signing secret for the provider's webhook, or null when it has none. Never in the database. */
  paymentWebhookSecretFor(businessId: string): Promise<string | null> | string | null;
  /** The origin the API is reached at, e.g. `https://api.example.invalid`: where a quote link points. */
  publicBaseUrl: string;
  /** The origin of the web app, where the customer reads the quote. */
  webBaseUrl: string;
  now?: () => Date;
  /** Staging: the only numbers a tenant may be recorded on from the page. */
  allowedPhones?: readonly string[];
  /** Told of a failure behind a route. It is given the route and the error, never a body. */
  onError?: (error: unknown, route: string) => void;
  /**
   * Sends the customer's confirmation as soon as a date is booked: the day, the arrival window and
   * the handyman's name. Absent, the worker's queued send is the first.
   */
  notices?: GateDeps | null;
  /**
   * Where the customer's line answers and date tiers are kept, and what a choice is charged as.
   * Defaults to `recordedQuoteChoices`, over the quote's stored answers and tiers.
   */
  choices?: QuoteChoices;
  /** Answers the address form's search. Absent or null, the address is typed. */
  addressLookup?: AddressLookup | null;
}

/**
 * The most one link may ask the address provider in an hour: each ask costs the business, and a few
 * entries of one address need far fewer. Counted in the process, so a restart starts it again.
 */
const ADDRESS_ASKS_AN_HOUR = { search: 60, pick: 15 } as const;
const HOUR = 60 * 60_000;

/** How far ahead the customer can pick a date: four weeks from tomorrow. */
export { QUOTE_DATES_AHEAD } from '@handy-os/scheduling';
/** A book-and-pay request is three short fields. */
export const MAX_CHECKOUT_BYTES = 1024;
/** A page interaction is a name and one short detail. */
const MAX_INTERACTION_BYTES = 256;
const MAX_COMPLETION_BYTES = 12_000;
/** The header the payment provider signs its webhook in. */
export const PAYMENT_SIGNATURE_HEADER = 'x-payment-signature';

const PROVIDER_ACTOR = systemActor('payment-provider');

/** The first name of a person as recorded: what a customer is shown of a handyman, and greeted by. */
export const firstNameOf = (displayName: string): string => displayName.trim().split(/\s+/)[0] ?? '';

// ---------------------------------------------------------------- what stands behind a link

interface Standing {
  token: string;
  jobId: string;
  stage: JobStage;
  customerPartyId: string;
  customerName: string;
  jobTitle: string;
  repeatHandymanUnavailable: boolean;
  business: { name: string; vatNumber: string | null; whatsapp: string | null; phone: string | null };
  /**
   * The job's lead: the handyman who accepted it, whose diary the date comes from and whose skin
   * the page wears (ruling 45): his photo and introduction, each null until the business sets them.
   */
  handyman: {
    partyId: string;
    name: string;
    /** His profile photo's document, when the business has set one and it has not been erased. */
    photo: { id: string; storageKey: string; durability: string; variants: ImageVariants } | null;
    intro: string | null;
    /** His trades as his profile records them. */
    trades: string[];
    /** The quote-page scenes the business has set for him (`HANDYMAN_SCENE_SLOTS`). */
    scenes: Partial<Record<HandymanSceneSlot, SceneFile>>;
  } | null;
  /** The payer named on the quote: the page greets them in the customer's place. */
  payer: PayerName | null;
  /** The approved version that stands. Null while the quote is a draft, or held for the operator. */
  version: QuoteVersionView | null;
}

/**
 * Everything a quote link stands for, or null for a token this business never issued. By default it
 * reads the quote under the job and customer locks (`loadQuoteForJob`), as a request that writes on
 * it needs; a request that only shows it passes `readQuoteForJob`, which locks nothing.
 */
async function standingOf(
  scope: BusinessScope,
  token: string,
  quoteOf: typeof loadQuoteForJob = loadQuoteForJob,
): Promise<Standing | null> {
  const link = await findQuoteLink(scope, token);
  if (!link) return null;
  const { tx, businessId } = scope;
  const [job] = await tx
    .select({
      stage: jobs.stage,
      scope: jobs.scope,
      customerPartyId: jobs.customerPartyId,
      customerName: parties.displayName,
      jobTitle: objectives.title,
    })
    .from(jobs)
    .innerJoin(parties, and(eq(parties.businessId, jobs.businessId), eq(parties.id, jobs.customerPartyId)))
    .innerJoin(
      objectives,
      and(eq(objectives.businessId, jobs.businessId), eq(objectives.id, jobs.objectiveId)),
    )
    .where(and(eq(jobs.businessId, businessId), eq(jobs.id, link.jobId)));
  const [business] = await tx
    .select({
      name: businesses.tradingName,
      vatRegistered: businesses.vatRegistered,
      vatNumber: businesses.vatNumber,
    })
    .from(businesses)
    .where(eq(businesses.id, businessId));
  if (!job || !business) return null;
  const [phone] = await tx
    .select({ address: senderIdentities.address })
    .from(senderIdentities)
    .where(
      and(
        eq(senderIdentities.businessId, businessId),
        eq(senderIdentities.channel, 'call'),
        isNull(senderIdentities.retiredAt),
      ),
    );
  const [whatsapp] = await tx
    .select({ address: senderIdentities.address })
    .from(senderIdentities)
    .where(
      and(
        eq(senderIdentities.businessId, businessId),
        eq(senderIdentities.channel, 'whatsapp'),
        isNull(senderIdentities.retiredAt),
      ),
    );
  const [lead] = await tx
    .select({
      partyId: assignments.contractorPartyId,
      name: parties.displayName,
      photoId: documents.id,
      photoKey: documents.storageKey,
      photoDurability: documents.durability,
      photoVariants: documents.imageVariants,
      photoErasedAt: documents.erasedAt,
      intro: contractorProfiles.intro,
      skills: contractorProfiles.skills,
    })
    .from(assignments)
    .innerJoin(
      parties,
      and(eq(parties.businessId, assignments.businessId), eq(parties.id, assignments.contractorPartyId)),
    )
    .leftJoin(
      contractorProfiles,
      and(
        eq(contractorProfiles.businessId, assignments.businessId),
        eq(contractorProfiles.partyId, assignments.contractorPartyId),
      ),
    )
    .leftJoin(
      documents,
      and(
        eq(documents.businessId, contractorProfiles.businessId),
        eq(documents.id, contractorProfiles.photoDocumentId),
      ),
    )
    .where(
      and(
        eq(assignments.businessId, businessId),
        eq(assignments.jobId, link.jobId),
        eq(assignments.role, 'lead'),
        isNull(assignments.releasedAt),
      ),
    );
  const sourceId = (job.scope as { repeatJobId?: unknown } | null)?.repeatJobId;
  const [preferred] =
    typeof sourceId === 'string' && isUuid(sourceId)
      ? await tx
          .select({ partyId: assignments.contractorPartyId })
          .from(assignments)
          .where(
            and(
              eq(assignments.businessId, businessId),
              eq(assignments.jobId, sourceId),
              eq(assignments.role, 'lead'),
              isNull(assignments.releasedAt),
            ),
          )
      : [];
  const current = (await quoteOf(scope, link.jobId))?.current ?? null;
  return {
    token,
    jobId: link.jobId,
    ...job,
    repeatHandymanUnavailable: Boolean(preferred && lead && preferred.partyId !== lead.partyId),
    business: {
      name: business.name,
      vatNumber: business.vatRegistered ? business.vatNumber : null,
      whatsapp: whatsapp?.address ?? null,
      phone: phone?.address ?? null,
    },
    payer: await payerNameOfJob(scope, link.jobId),
    handyman: lead
      ? {
          partyId: lead.partyId,
          name: lead.name,
          photo:
            lead.photoId && lead.photoKey && lead.photoDurability && !lead.photoErasedAt
              ? {
                  id: lead.photoId,
                  storageKey: lead.photoKey,
                  durability: lead.photoDurability,
                  variants: recordedVariants(lead.photoVariants),
                }
              : null,
          intro: lead.intro,
          scenes: await sceneFilesOf(scope, lead.partyId),
          // His trades as Handy names them (`HANDYMAN_SKILLS`), once each; "other" names no trade.
          trades: [...new Set((lead.skills ?? []).map((skill) => skill.replace(/_minor$/, '')))].filter(
            (skill) => skill !== 'other',
          ),
        }
      : null,
    version: current?.status === 'approved' ? current : null,
  };
}

/**
 * The deposit and pay-in-full rules the page shows and the charge takes. The share of the labour is
 * the pricing setting the quote's own deposit was worked from, so the handyman's screen, the page
 * and the charge are one rule.
 */

type QuoteOnPage = NonNullable<QuotePageView['quote']>;

/** Extra work waiting for the customer's answer: what it changes and the job as it would stand. */
async function extraWorkOnPage(
  scope: BusinessScope,
  standing: Standing,
  apiBase: string,
  choices: QuoteChoices,
  now: Date,
): Promise<QuotePageView['extraWork']> {
  const offer = await pendingExtraWork(scope, standing.jobId, now);
  const videos = offer?.videoId ? await extraWorkVideosOfJob(scope, standing.jobId) : [];
  const photos = offer?.photoIds.length ? await extraWorkPhotosOfJob(scope, standing.jobId) : [];
  return offer
    ? {
        extraWorkId: offer.extraWorkId,
        title: offer.title,
        pricePence: offer.pricePence,
        videoUrl: videoLink(standing, apiBase, videos, offer.videoId),
        photoUrls: photoLinks(standing, apiBase, photos, offer.photoIds),
        changes: offer.changes,
        otherWorkChanged: offer.otherWorkChanged,
        lines: linesOnPage(offer.version, await choices.lineAnswersOf(scope, offer.version)),
        totalPence: offer.totalPence,
        later: offer.later,
        noDay: offer.noDay,
        ...((await readHandycamEnabled(scope)) ? { payerPage: true as const } : {}),
      }
    : null;
}

/** This link's address for a video of extra work, or null when there is none to watch. */
function videoLink(
  standing: Standing,
  apiBase: string,
  videos: readonly { documentId: string }[],
  videoId: string | null,
): string | null {
  return videoId && videos.some((video) => video.documentId === videoId)
    ? `${apiBase}${QUOTE_PAGE_ROUTES.customerMedia.replace(':token', standing.token).replace(':documentId', videoId)}`
    : null;
}

/** This link's addresses for the photos of extra work that the page may show, in the order he took them. */
function photoLinks(
  standing: Standing,
  apiBase: string,
  photos: readonly { documentId: string }[],
  photoIds: readonly string[],
): string[] {
  const shown = new Set(photos.map((photo) => photo.documentId));
  return photoIds
    .filter((id) => shown.has(id))
    .map(
      (id) =>
        `${apiBase}${QUOTE_PAGE_ROUTES.customerMedia.replace(':token', standing.token).replace(':documentId', id)}`,
    );
}

/** The changes to the work the customer has already answered, with the video of each. Absent when none. */
async function extraWorkRecordOnPage(
  scope: BusinessScope,
  standing: Standing,
  apiBase: string,
): Promise<Pick<QuotePageView, 'extraWorkRecord'>> {
  const answered = await answeredExtraWork(scope, standing.jobId);
  if (!answered.length) return {};
  const videos = await extraWorkVideosOfJob(scope, standing.jobId);
  const photos = await extraWorkPhotosOfJob(scope, standing.jobId);
  return {
    extraWorkRecord: answered.map(({ videoId, photoIds, ...answer }) => ({
      ...answer,
      videoUrl: videoLink(standing, apiBase, videos, videoId),
      photoUrls: photoLinks(standing, apiBase, photos, photoIds),
    })),
  };
}

/** Display only the typed public projection, never evidence, cohort or internal policy inputs. */
function adjustmentsOnPage(version: QuoteVersionView, accepted: readonly string[]) {
  const pricing = version.pricing as {
    factors?: { name?: string; label?: string; perLinePence?: number[] }[];
  };
  const labels: Record<string, string> = {
    commercial_bundle: 'Several jobs in one visit',
    commercial_portfolio: 'Portfolio discount',
    commercial_demand: 'Busy week',
    commercial_limit: 'Combined adjustment limit',
  };
  return (pricing.factors ?? []).flatMap((factor) => {
    if (!factor.name || !labels[factor.name] || !factor.label || !Array.isArray(factor.perLinePence))
      return [];
    const pence = version.lines.reduce(
      (sum, line, index) => sum + (accepted.includes(line.lineKey) ? (factor.perLinePence![index] ?? 0) : 0),
      0,
    );
    return pence ? [{ label: labels[factor.name]!, pence, reason: factor.label }] : [];
  });
}

/**
 * The words the business has set for each kind of proof, and only those: an unset one is left out,
 * so the page cannot say how records are kept or who is vetted when nobody recorded it.
 */
async function proofOnPage(scope: BusinessScope): Promise<QuotePageView['proof']> {
  const invoiceRecords = await readMoneySetting(scope, 'proof.invoice_records');
  const proofOfWork = await readMoneySetting(scope, 'proof.proof_of_work');
  const vetting = await readMoneySetting(scope, 'invoice.dbs');
  const proof = {
    ...(invoiceRecords ? { invoice_records: invoiceRecords } : {}),
    ...(proofOfWork ? { proof_of_work: proofOfWork } : {}),
    ...(vetting ? { vetting } : {}),
  };
  return Object.keys(proof).length ? proof : undefined;
}

/**
 * The extras a booked job can still take: the offer that was made before booking, less what is on the
 * job, until the day before the visit. Null once none is left, the job has ended, or the visit is
 * tomorrow or under way. `workPence` is the base their percentage was priced on.
 */
async function bookedExtras(
  scope: BusinessScope,
  standing: Standing,
  chargedLines: readonly PricedLine[],
  booking: Awaited<ReturnType<typeof loadJobBooking>>,
  now: Date,
) {
  const version = standing.version;
  if (!version || booking?.status !== 'confirmed') return null;
  if ((ENDED_JOB_STAGES as readonly string[]).includes(standing.stage)) return null;
  if (ukDay(now) >= booking.firstDay) return null;
  // The window is two hours inside the part of the day picked while booking: it cannot be added after.
  const offered = (await serviceOptionsLeft(scope, version)).filter((o) => o.option !== 'arrival_window');
  if (!offered.length) return null;
  return { version, offered, workPence: optionWorkPence(version, chargedLines) };
}

/** Why extras were not added, to roll the transaction back: nothing of an addition stays half done. */
class ExtrasRefused extends Error {
  constructor(readonly refusal: QuoteExtrasRefusal) {
    super(refusal);
  }
}

/**
 * The quote as the page shows it. Its price is the lines the customer keeps: every line until they
 * answer, and once paid, what they were charged (`charged`), the tier's discount included. The
 * tiers are offered only while the quote is open (`dates` given).
 */
async function quoteOnPage(
  scope: BusinessScope,
  version: QuoteVersionView,
  choices: QuoteChoices,
  options: {
    charged?: PricedLine[];
    /** `today`: Handy's price can still book a part of today, at Priority's price. */
    dates?: {
      dates: DiaryDate[];
      firstDay: string;
      nextWorkingDay: string | null;
      today?: boolean;
      unnamed?: boolean;
      /** The days a team day adds, which only Pick a Day offers (`teamDiaryDates`). */
      teamDates?: DiaryDate[];
    };
    /** The welcome gift booked with the visit: a £0 line, and its minutes on site. */
    gift?: WelcomeGiftGrant | null;
    paid?: boolean;
    commitment?: Awaited<ReturnType<typeof loadOpenCheckout>>;
  } = {},
): Promise<QuoteOnPage> {
  const { answers, answerable, accepted } = await answersOf(scope, choices, version);
  const terms = await quotePaymentTerms(scope, version.pricing);
  // What they were charged, and an agreed job's re-read, is never stepped again.
  const charge =
    options.charged || options.paid ? null : await chargeFor(scope, choices, version, accepted, null);
  const base = charge ? await stepWhole(scope, version, accepted, charge, { priced: [], lines: [] }) : null;
  const lines =
    options.charged ?? base?.lines ?? (await chargeFor(scope, choices, version, accepted, null)).lines;
  const totals = await totalsOf(scope, lines, terms, {
    version,
    accepted,
    gift: options.gift,
    historical: options.paid,
    commitment: options.commitment,
  });
  const full = paymentPlan(lines, 'pay_in_full', terms);
  // The fast-track booking's own line, for the page to read back between the jobs and the total.
  const fastTrackPence = sumPence(lines.filter(isFastTrackLine).map((line) => line.grossPence));
  // The retired fixed-price guarantee's own line, on a quote paid while it was still charged.
  const fixedPriceCoverPence = sumPence(lines.filter(isFixedPriceCoverLine).map((line) => line.grossPence));
  const messaging = version.messaging as Partial<QuoteMessaging> | null;
  const words = (value: unknown): string | null =>
    typeof value === 'string' && value.trim() ? value.trim() : null;
  // The engine's words, held to the one guarantee the page gives: a draft stored while its claims
  // offered a 90-day guarantee still carries it.
  const said = (value: unknown): string | null => {
    const text = words(value);
    return text && !namesAnotherGuaranteePeriod(text) ? text : null;
  };
  const kept = version.lines.filter((line) => accepted.includes(line.lineKey));
  const passedOver = declinedOptions(version);
  const presentation = await presentationOfVersion(scope, version);
  return {
    versionId: version.id,
    ...(passedOver.length ? { declinedOptions: passedOver } : {}),
    adjustments: adjustmentsOnPage(version, accepted),
    presentation,
    ...((await versionOffersEvenings(scope, version))
      ? {
          eveningFeePence: eveningFeeOf(version.pricing),
          eveningPriorityFeePence: eveningFeeOf(version.pricing, 'priority'),
        }
      : {}),
    explanation: words(choices.explanationOf(version)),
    answerable: answerable && !options.charged,
    dateTiers: options.dates
      ? await tiersOnPage(
          scope,
          choices,
          version,
          accepted,
          options.dates.dates,
          options.dates.firstDay,
          terms,
          options.dates.nextWorkingDay,
          [],
          options.dates.today ?? false,
          { unnamed: options.dates.unnamed, teamDates: options.dates.teamDates ?? [] },
        )
      : [],
    headline: said(messaging?.contextualHeadline),
    message: said(messaging?.contextualMessage),
    bullets: (Array.isArray(messaging?.valueBullets) ? messaging.valueBullets : []).filter(
      (bullet): bullet is string => said(bullet) !== null,
    ),
    lines: options.gift
      ? [...linesOnPage(version, answers), giftLine(options.gift)]
      : linesOnPage(version, answers),
    totalPence: totals.totalPence,
    ...(fastTrackPence ? { fastTrackPence } : {}),
    ...(fixedPriceCoverPence ? { fixedPriceCoverPence } : {}),
    ...(base?.stepPence ? { stepPence: base.stepPence } : {}),
    vatPence: totals.vatPence,
    deposit: totals.deposit,
    payInFull: { duePence: full.dueOnAcceptancePence, discountPence: full.discountPence },
    estimatedMinutes: onSiteMinutes(kept) + (options.gift?.minutes ?? 0),
  };
}

/** The welcome gift as a line of the visit: free, with what it would have cost. */
const giftLine = (gift: WelcomeGiftGrant): QuotePageLine => ({
  key: 'welcome_gift',
  answer: 'accepted',
  description: gift.label,
  pricePence: 0,
  includesMaterials: false,
  notIncluded: [],
  category: gift.category,
  giftListPricePence: gift.listPricePence,
});

/** The welcome gift on offer to the customer of a quote, as the page shows it. Absent when none is. */
async function giftOnPage(
  scope: BusinessScope,
  standing: Standing,
  version: QuoteVersionView,
  now?: Date,
): Promise<Pick<QuotePageView, 'welcomeGift'>> {
  const offer = await welcomeGiftOffer(scope, {
    ...(now ? { now } : {}),
    version,
    jobId: standing.jobId,
    customerPartyId: standing.customerPartyId,
    handymanPartyId: standing.handyman?.partyId ?? null,
  });
  return offer
    ? {
        welcomeGift: {
          options: offer.options,
          minQuotePence: offer.minQuotePence,
          ...(offer.seasonalOffer ? { offerName: offer.seasonalOffer.name } : {}),
        },
      }
    : {};
}

/** The gift a choice names, checked again, or null for none. Refused as the page words it. */
async function giftFor(
  scope: BusinessScope,
  standing: Standing,
  version: QuoteVersionView,
  giftId: string | undefined,
  accepted: readonly string[],
  commitment: Awaited<ReturnType<typeof loadOpenCheckout>> = null,
  now?: Date,
): Promise<WelcomeGiftGrant | null> {
  if (!giftId) return null;
  const standingLines = version.lines.filter((line) => line.status !== 'declined');
  if (
    commitment?.quoteVersionId === version.id &&
    commitment.welcomeGift?.skuId === giftId &&
    accepted.length === standingLines.length &&
    standingLines.every((line) => accepted.includes(line.lineKey))
  )
    return commitment.welcomeGift;
  try {
    return await grantWelcomeGift(scope, {
      ...(now ? { now } : {}),
      version,
      jobId: standing.jobId,
      customerPartyId: standing.customerPartyId,
      handymanPartyId: standing.handyman?.partyId ?? null,
      giftId,
      acceptedLineKeys: accepted,
    });
  } catch (error) {
    if (error instanceof WelcomeGiftUnavailableError) throw new ChoiceRefused('gift_unavailable');
    throw error;
  }
}

/**
 * The trust line, only from settings the business has set. An unset claim is left out, so the page
 * cannot print "insured" or a rating that nobody recorded.
 */
/** How a showcase's addresses are built: by quote link on the quote page, by business on the website. */
interface ShowcaseUrls {
  /** One of a photo's web-sized copies, or null when it has none of that name. */
  copy: (documentId: string, variants: ImageVariants, name: ImageVariantName) => string | null;
  /** The original behind a gallery file or a team photo, for a file with no web-sized copy. */
  original: (documentId: string, of: 'gallery' | 'team') => string;
  /** A gallery video's muted preview clip, where this surface moves its thumbnails with one. */
  preview?: (documentId: string) => string;
}

/**
 * The reviews, the gallery of example work, the team and the videos, each absent while the business
 * has set none. A file is served through the page's own address, never a bucket's.
 */
async function showcaseParts(
  scope: BusinessScope,
  urls: ShowcaseUrls,
): Promise<Pick<QuotePageView, 'reviews' | 'workGallery' | 'team' | 'videos'>> {
  const reviews = await loadBusinessReviews(scope);
  const files = await workGalleryFiles(scope);
  const team = await teamFiles(scope);
  const videos = (await loadQuoteVideos(scope)).items;
  return {
    ...(team.length
      ? {
          team: team.map((member) => ({
            firstName: member.firstName,
            role: member.role,
            photoUrl:
              urls.copy(member.documentId, member.variants, THUMB_IMAGE_VARIANT) ??
              urls.original(member.documentId, 'team'),
          })),
        }
      : {}),
    ...(videos.length
      ? {
          videos: videos.map((video) => ({
            ...video,
            posterUrl: video.posterUrl ?? wistiaSwatchUrl(video.wistiaId),
          })),
        }
      : {}),
    ...(reviews
      ? {
          reviews: {
            source: reviews.source,
            rating: reviews.rating,
            count: reviews.count,
            url: reviews.url,
            reviews: reviews.reviews,
          },
        }
      : {}),
    ...(files.length
      ? {
          workGallery: files.map((file) => {
            // A photo is its own still; a video's one copy is its poster.
            const poster =
              file.media === 'video' ? urls.copy(file.documentId, file.variants, VIDEO_POSTER_VARIANT) : null;
            const preview =
              file.variants.some((variant) => variant.name === VIDEO_CLIP_VARIANT) &&
              urls.preview?.(file.documentId);
            return {
              ...(preview ? { previewUrl: preview } : {}),
              url:
                (file.media === 'photo' && urls.copy(file.documentId, file.variants, THUMB_IMAGE_VARIANT)) ||
                urls.original(file.documentId, 'gallery'),
              media: file.media,
              caption: file.caption,
              ...(file.real ? { real: true as const } : {}),
              ...(poster ? { posterUrl: poster } : {}),
            };
          }),
        }
      : {}),
  };
}

/** The quote page's showcase and its hero, all addressed by this quote link. */
async function showcaseOnPage(
  scope: BusinessScope,
  standing: Standing,
  apiBase: string,
): Promise<
  Pick<QuotePageView, 'reviews' | 'workGallery' | 'heroImageUrl' | 'heroImageSrcSet' | 'team' | 'videos'>
> {
  const token = standing.token;
  const hero = heroSceneOf(standing) ?? (await heroImageFile(scope));
  const heroSizes = hero ? heroSrcSet(apiBase, token, hero) : null;
  return {
    ...(await showcaseParts(scope, {
      copy: (documentId, variants, name) => variantUrl(apiBase, token, documentId, variants, name),
      original: (documentId, of) =>
        `${apiBase}${(of === 'team' ? QUOTE_PAGE_ROUTES.teamPhoto : QUOTE_PAGE_ROUTES.workExample).replace(':token', token).replace(':documentId', documentId)}`,
      preview: (documentId) =>
        `${apiBase}${QUOTE_PAGE_ROUTES.workPreview.replace(':token', token).replace(':documentId', documentId)}`,
    })),
    ...(hero
      ? heroSizes
        ? { heroImageUrl: heroSizes.src, heroImageSrcSet: heroSizes.srcSet }
        : { heroImageUrl: `${apiBase}${QUOTE_PAGE_ROUTES.heroImage.replace(':token', token)}` }
      : {}),
  };
}

/** The showcase the public website reads: the same parts, addressed by business, never by quote link, and the cancellation terms customers are told. */
async function publicShowcase(scope: BusinessScope, apiBase: string): Promise<PublicShowcaseView> {
  const base = (route: string) => `${apiBase}${route.replace(':businessId', scope.businessId)}`;
  const parts = await showcaseParts(scope, {
    copy: (documentId, variants, name) => {
      const variant = variants.find((candidate) => candidate.name === name);
      return variant
        ? base(PUBLIC_SHOWCASE_ROUTES.image)
            .replace(':documentId', documentId)
            .replace(':sha256', variant.sha256)
        : null;
    },
    original: (documentId) => base(PUBLIC_SHOWCASE_ROUTES.media).replace(':documentId', documentId),
  });
  return { ...parts, cancellation: { terms: cancellationWords(await readCancellationPolicy(scope)) } };
}

/** The stored key of the copy of `documentId` whose hash is `sha256`, among files that hold copies. */
function copyKeyOf(
  candidates: ReadonlyArray<{ id: string; storageKey: string; variants: ImageVariants }>,
  documentId: string,
  sha256: string,
): string | null {
  for (const file of candidates) {
    if (file.id !== documentId) continue;
    const variant = file.variants.find((candidate) => candidate.sha256 === sha256);
    if (variant) return imageVariantStorageKey(file.storageKey, variant.name);
  }
  return null;
}

/** The stored key of one web-sized copy of a showcase picture (a gallery photo or video poster, or a team face), found by its own hash. */
async function showcaseImageKey(
  scope: BusinessScope,
  documentId: string,
  sha256: string,
): Promise<string | null> {
  const files = [...(await workGalleryFiles(scope)), ...(await teamFiles(scope))];
  return copyKeyOf(
    files.map((file) => ({ id: file.documentId, storageKey: file.storageKey, variants: file.variants })),
    documentId,
    sha256,
  );
}

/**
 * The landlord's page: a tenant's repair whose landlord still stands, or the landlord's or manager's
 * own job at a home they keep, where they pick the day or, at a let home, may leave it to their
 * tenant. Empty on any other job.
 */
async function repairHomeOnPage(
  scope: BusinessScope,
  standing: Standing,
): Promise<Pick<QuotePageView, 'repairHome' | 'landlord'>> {
  const { jobId } = standing;
  if (!(await repairLandlordStands(scope, jobId))) return {};
  // Their own job first: it carries their tenant once booked, and is still not the tenant's repair.
  const own = await landlordOwnJobOf(scope, jobId);
  const tenants = own ? null : await landlordQuoteOf(scope, jobId);
  const home = tenants?.home ?? own?.home;
  if (home === undefined) return {};
  const card = await approvableCardOf(scope, jobId);
  const kept = (standing.version?.lines ?? []).filter((line) => line.status !== 'declined');
  const exact = pricedLinesOfQuote(kept);
  // The limit is judged on the price the plan would book, which has the £50 step taken off.
  const { lines } = standing.version
    ? await steppedCharge(
        scope,
        standing.version,
        kept.map((line) => line.lineKey),
        exact,
        exact.length,
      )
    : { lines: exact };
  const total = sumPence(lines.map((line) => line.grossPence));
  const [booked] = await scope.tx
    .select({ id: schema.events.id })
    .from(schema.events)
    .where(
      and(
        eq(schema.events.businessId, scope.businessId),
        eq(schema.events.subjectId, jobId),
        eq(schema.events.type, 'job.booked_within_limit'),
      ),
    )
    .limit(1);
  return {
    repairHome: home,
    landlord: {
      savedCard: card?.approvable ? { brand: card.brand, last4: card.last4 } : null,
      limitPence: card?.limitPence ?? 0,
      withinLimit: card !== null && total <= card.limitPence,
      tenantDays: tenants?.days ?? [],
      bookedUnderLimit: booked !== undefined,
      ...(own ? { ownJob: true as const } : {}),
      ...(own && (await tenantToLeaveItTo(scope, jobId)) ? { tenantAtHome: true as const } : {}),
    },
  };
}

/** Whether someone rents the home of a landlord's own job and can be left to pick its day. */
async function tenantToLeaveItTo(scope: BusinessScope, jobId: string): Promise<boolean> {
  const [job] = await scope.tx
    .select({ customerPartyId: schema.jobs.customerPartyId, propertyId: schema.jobs.propertyId })
    .from(schema.jobs)
    .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
  return !!job && (await accessTenantOf(scope, job)) !== null;
}

/** Whether the job's price link is the landlord's page, which is in no experiment: its readings join no arm. */
async function onLandlordsPage(scope: BusinessScope, jobId: string): Promise<boolean> {
  return (await landlordQuoteOf(scope, jobId)) !== null || (await landlordOwnJobOf(scope, jobId)) !== null;
}

/** Her own photos and videos of this job, as this link's own addresses for them. Absent while none. */
async function customerMediaOnPage(
  scope: BusinessScope,
  standing: Standing,
  apiBase: string,
): Promise<Pick<QuotePageView, 'customerMedia'>> {
  const files = await customerMediaOfJob(scope, standing);
  if (!files.length) return {};
  return {
    customerMedia: files.map((file) => ({
      url: `${apiBase}${QUOTE_PAGE_ROUTES.customerMedia.replace(':token', standing.token).replace(':documentId', file.documentId)}`,
      media: file.media,
    })),
  };
}

/**
 * The scene of the job's handyman that heads the page: the one for the kind of work of the quote's
 * largest line, else his banner. Null when he has neither, or no handyman holds the job: the page
 * then shows the business's own hero, if it has one.
 */
function heroSceneOf(standing: Standing): SceneFile | null {
  const held = standing.handyman?.scenes;
  if (!held) return null;
  const lines = (standing.version?.lines ?? []).filter((line) => line.status !== 'declined');
  const main = lines.reduce<(typeof lines)[number] | null>(
    (best, line) => (!best || line.linePence > best.linePence ? line : best),
    null,
  );
  const fits = main ? SCENE_FOR_CATEGORY[main.category] : undefined;
  return (fits ? held[fits] : undefined) ?? held.banner ?? null;
}

/** His banner, guarantee and estimator scenes as this link's own addresses; null when he has none. */
function sceneLinks(
  standing: Standing,
  apiBase: string,
): { scenes: Partial<Record<'banner' | 'guarantee' | 'estimator', string>> } | null {
  const scenes: Partial<Record<'banner' | 'guarantee' | 'estimator', string>> = {};
  for (const slot of ['banner', 'guarantee', 'estimator'] as const) {
    const file = standing.handyman?.scenes[slot];
    if (file)
      scenes[slot] =
        variantUrl(apiBase, standing.token, file.id, file.variants, SCENE_IMAGE_VARIANT) ??
        `${apiBase}${QUOTE_PAGE_ROUTES.handymanScene.replace(':token', standing.token).replace(':slot', slot)}`;
  }
  return Object.keys(scenes).length ? { scenes } : null;
}

/** The page's address for one of a photo's web-sized copies, or null when it has none of that name. */
function variantUrl(
  apiBase: string,
  token: string,
  documentId: string,
  variants: ImageVariants,
  name: ImageVariantName,
): string | null {
  const variant = variants.find((candidate) => candidate.name === name);
  return variant
    ? `${apiBase}${QUOTE_PAGE_ROUTES.pageImage
        .replace(':token', token)
        .replace(':documentId', documentId)
        .replace(':sha256', variant.sha256)}`
    : null;
}

/**
 * The hero's `src` (its largest copy) and `srcset` (each copy at its own width, smallest first, a
 * width only once), or null while it has none: the page then shows the original.
 */
function heroSrcSet(
  apiBase: string,
  token: string,
  hero: { id: string; variants: ImageVariants },
): { src: string; srcSet: string } | null {
  const sizes = new Map<number, string>();
  for (const name of HERO_IMAGE_VARIANTS) {
    const variant = hero.variants.find((candidate) => candidate.name === name);
    const url = variantUrl(apiBase, token, hero.id, hero.variants, name);
    if (variant && url && !sizes.has(variant.width)) sizes.set(variant.width, url);
  }
  if (!sizes.size) return null;
  const widths = [...sizes.keys()].sort((a, b) => a - b);
  return {
    src: sizes.get(widths[widths.length - 1]!)!,
    srcSet: widths.map((width) => `${sizes.get(width)} ${width}w`).join(', '),
  };
}

/**
 * The stored key of one web-sized copy the page may show, found by its own hash: the hero's, a
 * gallery photo's, a gallery video's poster, the handyman's face's, one of his scenes' or a team
 * member's face's. Null when the photo is not on this page or the hash is not one of its copies (a
 * stale address after the business changed the photo).
 */
async function pageImageKey(
  scope: BusinessScope,
  standing: Standing,
  documentId: string,
  sha256: string,
): Promise<string | null> {
  const candidates: Array<{ id: string; storageKey: string; variants: ImageVariants }> = [];
  const hero = heroSceneOf(standing) ?? (await heroImageFile(scope));
  if (hero) candidates.push(hero);
  candidates.push(...Object.values(standing.handyman?.scenes ?? {}));
  // A gallery video's one copy is its poster, served here as a photo's copies are.
  for (const file of await workGalleryFiles(scope))
    candidates.push({ id: file.documentId, storageKey: file.storageKey, variants: file.variants });
  if (standing.handyman?.photo) candidates.push(standing.handyman.photo);
  for (const member of await teamFiles(scope))
    candidates.push({ id: member.documentId, storageKey: member.storageKey, variants: member.variants });
  return copyKeyOf(candidates, documentId, sha256);
}

async function trustOnPage(scope: BusinessScope, now: Date): Promise<QuotePageView['trust']> {
  const identity = await readMoneySetting(scope, 'invoice.dbs');
  const insured = await readMoneySetting(scope, 'invoice.insured');
  const rating = await readMoneySetting(scope, 'invoice.review_summary');
  const policy = await readMoneySetting(scope, 'insurance.policy');
  const today = ukDay(now);
  const insurance = policy && policy.validFrom <= today && today <= policy.validUntil ? policy : undefined;
  const trust = {
    ...(identity ? { identity } : {}),
    ...(insured ? { insured } : {}),
    ...(rating ? { rating } : {}),
    ...(insurance ? { insurance } : {}),
  };
  return identity || insured || rating || insurance ? trust : undefined;
}

/** Booked, on the way, arrived, or done, from the job's stage and the handyman's last tap. */
function customerVisit(stage: JobStage, step: ProgressStep | null): CustomerVisit {
  if (stage === 'done' || stage === 'closed' || step === 'complete') return 'done';
  if (step === 'arrived') return 'arrived';
  if (step === 'on_my_way' || stage === 'in_progress' || stage === 'verifying') return 'on_the_way';
  return 'booked';
}

/** What the booked page needs and the open quote does not: the visit, the photos, the balance link. */
async function visitOnPage(
  scope: BusinessScope,
  jobId: string,
  stage: JobStage,
): Promise<{
  visit: CustomerVisit;
  photos: NonNullable<QuotePageView['photos']>;
  balancePayUrl: string | null;
  completion?: QuotePageView['completion'];
}> {
  const [job] = await scope.tx
    .select({ step: jobs.progressStep })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)));
  const pictures = await scope.tx
    .select({ id: documents.id })
    .from(documents)
    .where(
      and(
        eq(documents.businessId, scope.businessId),
        eq(documents.jobId, jobId),
        eq(documents.kind, 'after'),
      ),
    )
    .orderBy(asc(documents.createdAt), asc(documents.id));
  const billed = await scope.tx
    .select({ status: invoices.status, payUrl: invoices.balancePayUrl })
    .from(invoices)
    .where(and(eq(invoices.businessId, scope.businessId), eq(invoices.jobId, jobId)));
  const [completion] = await scope.tx
    .select({
      status: schema.jobCompletions.validationStatus,
      customerSignedAt: schema.jobCompletions.customerSignedAt,
      verdict: schema.jobCompletions.verdict,
    })
    .from(schema.jobCompletions)
    .where(
      and(eq(schema.jobCompletions.businessId, scope.businessId), eq(schema.jobCompletions.jobId, jobId)),
    );
  const invoice = billed.find((row) => row.status !== 'void');
  return {
    visit: customerVisit(stage, job?.step ?? null),
    photos: pictures.map((_, index) => ({
      label: pictures.length === 1 ? 'Finished work' : `Finished work ${index + 1}`,
    })),
    balancePayUrl: invoice?.payUrl ?? null,
    ...(completion
      ? {
          completion: {
            status: completion.status,
            customerSigned: !!completion.customerSignedAt,
            // Before the customer answers, the column holds the handyman's own verdict.
            verdict: completion.customerSignedAt ? completion.verdict : null,
          },
        }
      : {}),
  };
}

/** What the page needs to say how it is set out: the link's token, and the provider's wallet if it has one. */
interface ExpressOnPage {
  token: string;
  wallet: WalletPayments | undefined;
  /** Whether the address form can offer suggestions. */
  addressSearch: boolean;
}

/**
 * The page as it stands, with how the Express page is set out for this link: the variant of each
 * A/B test it is shown and the device wallet on offer. Neither touches the quote: `pageBody` works
 * out every price before the variation is read.
 */
async function pageOf(
  scope: BusinessScope,
  standing: Standing,
  now: Date,
  opening: boolean,
  apiBase: string,
  payable: boolean,
  choices: QuoteChoices,
  express: ExpressOnPage,
): Promise<QuotePageView> {
  const body = await pageBody(scope, standing, now, opening, apiBase, payable, choices, express.wallet);
  // A landlord's page is in no experiment: it carries no variation to count.
  if (body.landlord) return body;
  const { config, variation } = await quotePageVariationFor(scope, express.token);
  return {
    ...body,
    ...(body.serviceAddress && express.addressSearch
      ? { serviceAddress: { ...body.serviceAddress, search: true as const } }
      : {}),
    express: {
      variation,
      ways: config.checkout.ways,
      ...(config.checkout.readyToPay
        ? {
            sheet: {
              extrasOffered: config.checkout.extrasOffered,
              dayPreset: config.checkout.dayPreset,
              priorityRow: config.checkout.priorityRow,
            },
          }
        : {}),
      ...(express.wallet && payable
        ? {
            wallet: {
              provider: 'stripe' as const,
              publishableKey: express.wallet.publishableKey,
              visitDays: config.walletVisitDays,
            },
          }
        : {}),
    },
  };
}

/** The page as it stands. `opening` is the customer's own open, which starts the price lock. */
async function pageBody(
  scope: BusinessScope,
  standing: Standing,
  now: Date,
  opening: boolean,
  apiBase: string,
  payable: boolean,
  choices: QuoteChoices,
  wallet: WalletPayments | undefined,
): Promise<QuotePageView> {
  const trust = await trustOnPage(scope, now);
  const proof = await proofOnPage(scope);
  const base = {
    business: standing.business,
    repeatHandymanUnavailable: standing.repeatHandymanUnavailable,
    customerFirstName: standing.payer
      ? standing.payer.kind === 'org'
        ? null
        : greetingFirstName(standing.payer.name)
      : greetingFirstName(standing.customerName),
    ...(standing.payer ? { payerNamed: true as const } : {}),
    handymanName: standing.handyman ? firstNameOf(standing.handyman.name) : null,
    skin: standing.handyman
      ? {
          name: firstNameOf(standing.handyman.name),
          photoUrl: standing.handyman.photo
            ? (variantUrl(
                apiBase,
                standing.token,
                standing.handyman.photo.id,
                standing.handyman.photo.variants,
                THUMB_IMAGE_VARIANT,
              ) ?? `${apiBase}${QUOTE_PAGE_ROUTES.handymanPhoto.replace(':token', standing.token)}`)
            : null,
          intro: standing.handyman.intro,
          trades: standing.handyman.trades,
          ...(sceneLinks(standing, apiBase) ?? {}),
        }
      : null,
    jobTitle: standing.jobTitle,
    ...(await repairHomeOnPage(scope, standing)),
    priceLockedUntil: null,
    canRefresh: false,
    dates: [],
    checkout: null,
    booking: null,
    extraWork: null,
    ...(trust ? { trust } : {}),
    ...(proof ? { proof } : {}),
    ...(await contextOnPage(scope, standing)),
    ...(await showcaseOnPage(scope, standing, apiBase)),
    ...(await customerMediaOnPage(scope, standing, apiBase)),
  } satisfies Partial<QuotePageView>;

  const paid = await loadPaidCheckout(scope, standing.jobId);
  // A job we cancelled offers nothing to pay, pick, book or move: the page says it is off.
  if (standing.stage === 'cancelled')
    return { ...base, state: 'unavailable', quote: null, cancelled: { paid: paid !== null } };
  const booking = await loadJobBooking(scope, standing.jobId);
  if (paid) {
    // Accepted: what they paid for, or, once extra work has been accepted, the job's approved version
    // as it now stands; what they paid, and the date if it was kept. What is paid and left to pay is
    // `paidJobMoney`'s, which the desk states too. The invoice is not changed here.
    const money = await paidJobMoney(scope, {
      jobId: standing.jobId,
      invoiceId: paid.invoiceId!,
      standing: standing.version,
    });
    const { extended, balancePence } = money;
    const windowOnInvoice = (await invoicedWindowPence(scope, standing.jobId)) > 0;
    const sold = extended ?? (await loadQuoteVersion(scope, paid.quoteVersionId));
    // The window she gave up for an evening stays in the sale's history, not in the work listed as hers.
    const agreed =
      sold && paid.arrival?.kind !== 'window' && !windowOnInvoice
        ? {
            ...sold,
            lines: sold.lines.filter(
              (line) => line.status === 'declined' || serviceOptionOfLine(line) !== 'arrival_window',
            ),
          }
        : sold;
    const kept = booking?.status === 'confirmed' ? booking : null;
    const invoiceToken = await invoicePdfTokenOfJob(scope, standing.jobId);
    const visit = await visitOnPage(scope, standing.jobId, standing.stage);
    const extraVisits = kept ? await extraVisitsOfJob(scope, standing.jobId) : [];
    const picker =
      kept && standing.stage === 'scheduled'
        ? await dateChangePicker(scope, standing.jobId, now).catch((error: unknown) => {
            if (error instanceof BookingNotConfirmedError) return null;
            throw error;
          })
        : null;
    const choosing = kept ? null : await paidDayPicker(scope, standing.jobId, now);
    const extras = await bookedExtras(scope, standing, paid.lines as PricedLine[], booking, now);
    const address = (ENDED_JOB_STAGES as readonly string[]).includes(standing.stage)
      ? null
      : await serviceAddressNeed(scope, standing.jobId);
    if (choosing && !(await isTenantsRepair(scope, standing.jobId)))
      await noteBookableDates(scope, {
        jobId: standing.jobId,
        versionId: paid.quoteVersionId,
        hasDates: choosing.dates.length > 0,
        by: QUOTE_PAGE,
        at: now,
      });
    return {
      ...base,
      state: 'accepted',
      ...(address?.needed ? { serviceAddress: address } : {}),
      ...(extras
        ? {
            extrasToAdd: priceServiceOptions(
              extras.offered,
              extras.offered.map((o) => o.option),
              extras.workPence,
            ).map(({ option, label, summary, pricePence }) => ({ option, label, summary, pricePence })),
          }
        : {}),
      ...((ENDED_JOB_STAGES as readonly string[]).includes(standing.stage)
        ? {}
        : {
            addJobPath: standing.business.whatsapp
              ? `https://wa.me/${standing.business.whatsapp.replace(/\D/g, '')}?text=${encodeURIComponent(ANOTHER_JOB_MESSAGE)}`
              : `/enquire/${scope.businessId}`,
          }),
      dates: picker?.dates ?? choosing?.dates ?? [],
      ...(choosing ? { pickDay: true as const } : {}),
      ...(choosing && (choosing.eveningChargePence || choosing.eveningRefundPence || choosing.windowPence)
        ? {
            pickDayEvening: {
              chargePence: choosing.eveningChargePence,
              refundPence: choosing.eveningRefundPence,
              ...(choosing.windowPence ? { windowPence: choosing.windowPence } : {}),
            },
          }
        : {}),
      ...(picker ? { dateChangeFeePence: picker.feePence } : {}),
      ...(picker?.asked ? { dateChangeAsked: true as const } : {}),
      // What they were charged is the price: the lines they kept, at their tier. Extra work is the whole job as it now stands.
      // The total she is shown is what the invoice comes to, as the balance below is worked from: the quote
      // describes the work, and the invoice has the last word on every amount already agreed.
      quote: agreed
        ? {
            ...(await quoteOnPage(scope, agreed, choices, {
              paid: true,
              ...(extended
                ? {}
                : {
                    charged: [
                      // A window a move into an evening ended is off the invoice: it is no longer part of what she bought.
                      ...(paid.lines as PricedLine[]).filter(
                        (line) => line.option !== 'arrival_window' || windowOnInvoice,
                      ),
                      ...addedAfterBooking(agreed),
                    ],
                  }),
              gift: paid.welcomeGift,
            })),
            totalPence: money.totalPence,
          }
        : null,
      booking: {
        days: kept?.days ?? [],
        slot: kept?.slot ?? null,
        ...(extraVisits.length ? { extraVisits: extraVisits.map(({ days, slot }) => ({ days, slot })) } : {}),
        paidPence: money.paidPence,
        balancePence,
        invoiceUrl: invoiceToken ? `${apiBase}${invoicePdfPath(invoiceToken)}` : null,
        balancePayUrl: balancePence === money.outstandingPence ? visit.balancePayUrl : null,
      },
      extraWork: await extraWorkOnPage(scope, standing, apiBase, choices, now),
      ...(await extraWorkRecordOnPage(scope, standing, apiBase)),
      visit: visit.visit,
      photos: visit.photos,
      completion: visit.completion,
      // Only a job that is done or closed can be booked again with its property and its handyman.
      ...(standing.stage === 'done' || standing.stage === 'closed'
        ? {
            bookAgainPath: standing.business.whatsapp
              ? `https://wa.me/${standing.business.whatsapp.replace(/\D/g, '')}?text=${encodeURIComponent(bookAgainMessage(standing.jobId, standing.handyman ? firstNameOf(standing.handyman.name) : null))}`
              : `/enquire/${scope.businessId}?again=${standing.jobId}`,
          }
        : {}),
    };
  }

  const { version } = standing;
  if (!version) return { ...base, state: 'unavailable', quote: null };
  const lock = opening
    ? await recordQuoteOpened(scope, version, now)
    : await loadPriceLock(scope, version.id, now);
  const priceLockedUntil = lock.lockedUntil?.toISOString() ?? null;
  if (lock.state === 'lapsed')
    return {
      ...base,
      state: 'expired',
      quote: await quoteOnPage(scope, version, choices),
      priceLockedUntil,
      canRefresh: version.reissueKind === null,
    };

  // A payment in progress is the page until it ends: no other date or way to pay is offered.
  const open = await loadOpenCheckout(scope, standing.jobId);
  if (open?.payUrl && open.expiresAt > now && booking?.id === open.bookingId) {
    const price = await checkoutPriceOf(scope, choices, version, {
      lines: open.lines as PricedLine[],
      day: booking.firstDay,
      slot: booking.slot,
      ...('tier' in open.terms ? { tier: open.terms.tier ?? null } : {}),
      ...(open.terms.price ? { saved: open.terms.price } : {}),
    });
    return {
      ...base,
      state: 'open',
      quote: await quoteOnPage(scope, version, choices, {
        charged: open.lines as PricedLine[],
        gift: open.welcomeGift,
        commitment: open,
      }),
      priceLockedUntil,
      checkout: {
        day: booking.firstDay,
        slot: booking.slot,
        paymentOption: open.paymentOption,
        amountPence: open.amountPence,
        payUrl: open.payUrl,
        holdExpiresAt: open.expiresAt.toISOString(),
        ...(open.providerReference && wallet?.owns(open.providerReference) ? { wallet: true } : {}),
        ...(price ? { price } : {}),
      },
    };
  }

  // The customer's own hold is theirs to pick again: it is read past, so their date stays on offer.
  const held = booking?.status === 'held' && booking.holdExpiresAt > now ? booking : null;
  const firstDay = addDays(ukDay(now), 1);
  const { accepted } = await answersOf(scope, choices, version);
  const keptLines = version.lines.filter((line) => accepted.includes(line.lineKey));
  const minutes = await diaryMinutes(scope, onSiteMinutes(keptLines), keptLines);
  // A quote offers evenings exactly when it carries the out-of-hours promise.
  const evenings = await versionOffersEvenings(scope, version);
  // Nobody holds the job yet (customer picks): its days are every eligible handyman's.
  const diary = !payable
    ? NO_DIARY
    : standing.handyman
      ? await keptToTenantDays(
          scope,
          standing.jobId,
          await quoteDiary(scope, standing.handyman.partyId, minutes, now, held?.id, evenings),
        )
      : await picksDiary(scope, standing.jobId, minutes, now, false, evenings);
  // Nobody holds the job: Pick a Day may also offer a team day for the lines she keeps, already kept to her window.
  const teamDates =
    payable && !standing.handyman
      ? await teamDiaryDates(
          scope,
          standing.jobId,
          { sold: { versionId: version.id, lineKeys: accepted }, minutes },
          now,
        )
      : [];
  // The dates stay inside the customer's window; the page says which, and offers a wider one.
  const windowed = await windowOf(scope, standing.jobId, now);
  const { dates: diaryDates, nextWorkingDay } = insideWindow(diary, windowed);
  const today = payable && !standing.handyman && (await picksToday(scope, standing.jobId, minutes, now));
  const quote = await quoteOnPage(
    scope,
    version,
    choices,
    payable
      ? {
          dates: {
            dates: diaryDates,
            firstDay,
            nextWorkingDay,
            today: Boolean(today),
            unnamed: !standing.handyman,
            teamDates,
          },
        }
      : {},
  );
  // The dates the page offers carry an Evening only where it can be booked, as the tiers do.
  const dates = await bookableDates(
    scope,
    choices,
    version,
    accepted,
    datesForTier(null, diaryDates, teamDates),
    quote.dateTiers,
    await quotePaymentTerms(scope, version.pricing),
  );
  // With no handyman yet only a seasonal offer's gift is offered (`welcomeGiftPool`).
  const gift = payable ? await giftOnPage(scope, standing, version, now) : {};
  // The service options are the same for everyone: the business's, at its price, before booking.
  // Handy's price booked with no handyman on the job offers them too: they are charged at booking.
  const optionsBookable =
    payable && (standing.handyman || (await instantPriceOf(scope, standing.jobId)).instant);
  const offered = optionsBookable ? await serviceOptionsOffered(scope, version) : [];
  const options = offered.length ? { serviceOptions: offered } : {};
  // Paying needs a full postcode, whoever is booked: only a job without one gives its address first.
  // The street address is otherwise asked for once she has paid.
  const heldPostcode = payable ? await jobPostcodeOf(scope, standing.jobId) : null;
  const serviceAddress = payable ? { needed: !heldPostcode, postcode: heldPostcode } : null;
  const firstOpen = opening && lock.openedAt?.getTime() === now.getTime();
  const refreshing =
    payable && standing.handyman
      ? await renewStaleFlexDays(
          scope,
          version.id,
          quote,
          firstOpen,
          now,
          bandedPickADay(version),
          !!windowed,
        )
      : false;
  // A day the customer can book is one the page offers: a tier's, or the diary's where there are none.
  const offersDay = quote.dateTiers.length
    ? quote.dateTiers.some((tier) => tier.days.length > 0)
    : dates.length > 0;
  // Later dates outside the window are the customer's to widen to, and the page says so: not Ben's.
  const laterDates = !!windowed && diary.dates.some((date) => date.day > windowed.through);
  const tenantsRepair = await isTenantsRepair(scope, standing.jobId);
  // On a tenant's repair none of their days may be bookable by anyone, which only Ben can sort out.
  if (payable && tenantsRepair)
    await keepBen(scope, standing.jobId, version.id, offersDay || laterDates, now);
  else if (payable)
    await noteBookableDates(scope, {
      jobId: standing.jobId,
      versionId: version.id,
      hasDates: offersDay || laterDates,
      by: QUOTE_PAGE,
      at: now,
    });
  const wayAdvice = payable
    ? await wayAdviceOn(
        scope,
        choices,
        standing.jobId,
        version,
        keptLines,
        diary,
        firstDay,
        quote.dateTiers.some((tier) => tier.tier === 'priority'),
      )
    : null;
  return {
    ...base,
    state: 'open',
    ...(wayAdvice ? { wayAdvice } : {}),
    quote: tenantsRepair && quote ? { ...quote, included: [...TENANT_REPAIR_INCLUDED] } : quote,
    priceLockedUntil,
    dates,
    ...(windowed && payable ? { window: windowOnPage(windowed, diary) } : {}),
    ...(refreshing ? { datesRefreshing: true } : {}),
    ...gift,
    ...options,
    ...(serviceAddress ? { serviceAddress } : {}),
  };
}

const QUOTE_PAGE: Actor = systemActor('quote-page');

/**
 * The customer's window, when it narrows the dates (the founder's decision of 18 Nov 2026): the one
 * the desk inferred at scoping, or the one the customer widened it to. Null for any time, or none known.
 */
async function windowOf(
  scope: BusinessScope,
  jobId: string,
  now: Date,
): Promise<(CustomerWindow & { byDate: string | null }) | null> {
  const [job] = await scope.tx
    .select({ customerTimeframe: schema.jobs.customerTimeframe, tenantPartyId: schema.jobs.tenantPartyId })
    .from(schema.jobs)
    .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
  const timeframe = job?.tenantPartyId ? null : (job?.customerTimeframe ?? null);
  const window = customerWindow(timeframe, ukDay(now));
  return window.whole ? null : { ...window, byDate: timeframe?.byDate ?? null };
}

/**
 * The way to book advised, and whether this job is sold Priority at all. The soonest day is
 * read past her window, since an urgent window may hold no day she can be sold: the ones kept for
 * Priority on a job withheld from it, or none at all while nobody is free.
 */
async function wayAdviceOn(
  scope: BusinessScope,
  choices: QuoteChoices,
  jobId: string,
  version: QuoteVersionView,
  keptLines: QuoteVersionView['lines'],
  diary: Diary,
  firstDay: string,
  priorityOnPage: boolean,
) {
  const [job] = await scope.tx
    .select({ customerTimeframe: schema.jobs.customerTimeframe, tenantPartyId: schema.jobs.tenantPartyId })
    .from(schema.jobs)
    .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
  const timeframe = job?.tenantPartyId ? null : (job?.customerTimeframe ?? null);
  const rules = await choices.tiersOf(scope, version);
  const reach = priorityReachEnds(rules, firstDay, diary.nextWorkingDay);
  const reading = {
    timeframe: timeframe?.urgency ?? null,
    urgent: (await followUpUrgencyOf(scope, jobId)) === 'urgent',
    deadlineInReach:
      timeframe?.urgency === 'by_date' && !!timeframe.byDate && !!reach && timeframe.byDate <= reach,
    priceFocused: await priceFocusedOf(scope, jobId),
  };
  const withheld = await priorityWithheldOn(scope, keptLines);
  const days = rules.length
    ? rules
        .filter((rule) => !rule.premium)
        .flatMap((rule) => tierDays(rule, diary.dates, firstDay, reach).map((d) => d.day))
    : diary.dates.map((date) => date.day);
  // A quote with no Priority tier has no tiers to read Priority from: only withholding says it.
  const noPriority = withheld || (rules.some((rule) => rule.premium) && !priorityOnPage);
  const soonestDay = noPriority && needsSoonest(reading) ? days.sort()[0] : undefined;
  return {
    recommend: recommendedWay(reading),
    ...(withheld ? { priorityWithheld: true as const } : {}),
    ...(soonestDay ? { soonestDay } : {}),
  };
}

/** The diary kept to the window: its dates, and Priority's next working day only when inside it. */
function insideWindow(diary: Diary, window: CustomerWindow | null): Diary {
  if (!window) return diary;
  return {
    dates: diary.dates.filter((date) => date.day <= window.through),
    nextWorkingDay:
      diary.nextWorkingDay && diary.nextWorkingDay <= window.through ? diary.nextWorkingDay : null,
  };
}

const windowOnPage = (window: CustomerWindow & { byDate: string | null }, diary: Diary) => ({
  urgency: window.urgency,
  through: window.through,
  byDate: window.byDate,
  wider: widenTarget(
    window,
    diary.dates.map((date) => date.day),
  ),
  laterDates: diary.dates.some((date) => date.day > window.through),
});

/**
 * Ben's card for a tenant's repair with none of the tenant's days to book: raised the first time the
 * page has none, and cleared once it has one again. Reading the page again does not raise a card Ben
 * closed.
 */
async function keepBen(scope: BusinessScope, jobId: string, versionId: string, hasDates: boolean, now: Date) {
  if (!hasDates) await raiseNoBookableDates(scope, { jobId, versionId, by: QUOTE_PAGE, at: now });
  else await clearNoBookableDates(scope, { versionId, by: QUOTE_PAGE, at: now });
}

/** Whether the version's Pick a Day is priced by route bands: it then offers only the days stored with one. */
const bandedPickADay = (version: QuoteVersionView): boolean =>
  !!flexOptionsOf(version.flexOptions)?.tiers.some((t) => t.tier === 'pick_a_day' && routeBanded(t));

/**
 * Flex and Relax offer the days suggested when the quote was drafted, kept to those his diary still
 * takes, and so does Pick a Day where its days are priced by route bands. On the customer's first
 * open, or once one of them has no day left, fresh ones are suggested
 */
async function renewStaleFlexDays(
  scope: BusinessScope,
  versionId: string,
  quote: QuotePageView['quote'],
  firstOpen: boolean,
  now: Date,
  banded = false,
  /** The dates are kept to the customer's window: a tier with no day in it is not stale, so ask only on the first open. */
  windowed = false,
): Promise<boolean> {
  const routed = (quote?.dateTiers ?? []).filter(
    (tier) => (tier.chooser !== 'exact_date' && !tier.premiumPence) || (banded && tier.tier === 'pick_a_day'),
  );
  if (!routed.length) return false;
  await scope.tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`quote.flex_renew:${versionId}`}, 0))`,
  );
  const [pending] = await scope.tx
    .select({ id: queueSchema.queueJobs.id })
    .from(queueSchema.queueJobs)
    .where(
      and(
        eq(queueSchema.queueJobs.businessId, scope.businessId),
        eq(queueSchema.queueJobs.type, 'quote.flex_renew'),
        sql`${queueSchema.queueJobs.payload}->>'versionId' = ${versionId}`,
        eq(queueSchema.queueJobs.status, 'pending'),
      ),
    );
  if (pending) return true;
  if (firstOpen || (!windowed && routed.some((tier) => tier.days.length === 0))) {
    await enqueueJob(
      scope,
      {
        type: 'quote.flex_renew',
        payload: { versionId },
        dedupeKey: `quote.flex_renew:${versionId}:${randomUUID()}`,
      },
      now,
    );
    return true;
  }
  return false;
}

interface Diary {
  dates: DiaryDate[];
  /** The first day from tomorrow he works at all, full or not: the reach of Priority's "next working day". */
  nextWorkingDay: string | null;
}
const NO_DIARY: Diary = { dates: [], nextWorkingDay: null };

// ---------------------------------------------------------------- book and pay

const CheckoutRefused = ChoiceRefused;

/** The payment provider's call failed, apart from any failure of ours: its `cause` is what it threw. */
class ProviderCallError {
  constructor(readonly cause: unknown) {}
}
const askProvider = <T>(asked: Promise<T>): Promise<T> =>
  asked.catch((cause: unknown) => {
    throw new ProviderCallError(cause);
  });

/**
 * The refusal an answer carries. Null for an answer that is none: a success, or a request the page
 * never makes (an unknown link, method or content type).
 */
async function refusalIn(response: Response): Promise<QuoteRefusalReason | null> {
  if (response.ok) return null;
  const body = (await response
    .clone()
    .json()
    .catch(() => null)) as { error?: unknown } | null;
  const reason = QuoteRefusalReason.safeParse(body?.error);
  return reason.success ? reason.data : null;
}

const NOT_YET_ACCEPTED: readonly JobStage[] = ['enquiry', 'scoping', 'chat_scoping', 'quoted'];

/**
 * Hold the date and open the checkout, in one transaction: either the customer has both or neither.
 * The choice says which lines, at which tier, and the places to try; the first place the diary can
 * take is held, and the customer's answers to the lines are recorded with it. Null for a token that
 * opens nothing.
 */
async function startCheckout(
  scope: BusinessScope,
  token: string,
  request: QuoteCheckoutRequest & Pick<QuoteBookInstantRequest, 'notDays'>,
  sessionMinutes: number,
  now: Date,
  choices: QuoteChoices,
  enforceMinimum = false,
  /**
   * Customer picks: Handy's price booked as the first available handyman. Nobody has the job, so the
   * dates are every eligible handyman's (`picksDiary`), and the place is taken as a claim that waits
   * for the payment, its day held in one eligible diary (`startInstantBooking`). The checkout names no
   * booking: the hold is the claim's. The lines she keeps, the date tier she chose and her answers are
   * honoured and recorded exactly as on any checkout.
   */
  instant = false,
) {
  const standing = await standingOf(scope, token);
  if (!standing) return null;
  const customer = await assertCheckoutCustomer(scope, standing.jobId);
  if (!NOT_YET_ACCEPTED.includes(customer.stage)) throw new CheckoutRefused('already_accepted');
  // A saved card's charge for this job whose answer is not known may have paid for it already: a
  // hosted payment now could take the money a second time. The job is locked above, as the saved-card
  // booking locks it.
  if (await heldChargeCheckout(scope, standing.jobId)) throw new CheckoutRefused('payment_in_progress');
  const { version, handyman } = standing;
  if (!version || (!handyman && !instant)) throw new CheckoutRefused('quote_changed');
  // Pressing pay is an open, if nothing else was: the price is held from here.
  const lock = await recordQuoteOpened(scope, version, now);
  if (lock.state !== 'live' || !lock.lockedUntil) throw new CheckoutRefused('quote_expired');
  const by = partyActor(standing.customerPartyId);

  const booking = await loadJobBooking(scope, standing.jobId);
  const own = booking?.status === 'held' && booking.holdExpiresAt > now ? booking.id : undefined;
  const answers = await choices.lineAnswersOf(scope, version);
  const picked = await pickedFor(scope, version, request.declined ?? [], answers);
  const { accepted } = picked;
  // The welcome gift is done on the same visit: its minutes are booked with the work, as the
  // service options' are.
  const inProgress = await loadOpenCheckout(scope, standing.jobId);
  const gift = await giftFor(
    scope,
    standing,
    picked.version,
    request.gift,
    accepted,
    inProgress?.payUrl && inProgress.expiresAt > now ? inProgress : null,
    now,
  );
  const keptLines = picked.version.lines.filter((line) => accepted.includes(line.lineKey));
  const minutes = await diaryMinutes(
    scope,
    onSiteMinutes(keptLines) +
      (gift?.minutes ?? 0) +
      (await optionMinutes(scope, picked.version, optionsToAdd(picked.version, request.options ?? []))),
    keptLines,
  );
  // The same dates the page offered: kept to the customer's window.
  const window = await windowOf(scope, standing.jobId, now);
  const evenings = await versionOffersEvenings(scope, version);
  const { dates, nextWorkingDay } = insideWindow(
    handyman && !instant
      ? await keptToTenantDays(
          scope,
          standing.jobId,
          await quoteDiary(scope, handyman.partyId, minutes, now, own, evenings),
        )
      : await picksDiary(scope, standing.jobId, minutes, now, false, evenings),
    window,
  );
  // The work she buys, which a team day on Pick a Day shares and nothing else: the lines she keeps.
  const sold = { versionId: version.id, lineKeys: accepted };
  const teamDates =
    handyman && !instant ? [] : await teamDiaryDates(scope, standing.jobId, { sold, minutes }, now);
  const choice = await resolveChoice(
    scope,
    choices,
    version,
    request,
    dates,
    addDays(ukDay(now), 1),
    nextWorkingDay,
    instant
      ? {
          windowEnds: window?.through ?? null,
          notDays: request.notDays,
          today: {
            day: ukDay(now),
            slots: (await picksToday(scope, standing.jobId, minutes, now))?.slots ?? [],
          },
        }
      : null,
    {
      gift,
      commitment: inProgress?.payUrl && inProgress.expiresAt > now ? inProgress : null,
      teamDates,
    },
  );
  // Checkout asks for no tick: the yes to an early start comes after paying (`recordEarlyStartRequest`).
  // A page opened before that sent one for Priority, and it is kept as the version it was given under.
  const olderPageRequest = choice.tier === 'priority' && request.startWithinCancellationPeriod === true;
  const arrival = arrivalTold(choice, request.options ?? [], request.arrivalWindow);

  // A payment in progress keeps its window: the same choice is that payment, any other is refused.
  if (inProgress?.payUrl && inProgress.expiresAt > now) {
    const samePlace = instant
      ? inProgress.bookingId === null &&
        (await instantCheckoutTakes(scope, {
          checkoutId: inProgress.id,
          places: choice.places,
          ...(choice.flexible ? { flexible: choice.flexible } : {}),
          minutes,
        }))
      : booking?.id === inProgress.bookingId &&
        choice.places.some((place) => place.day === booking.firstDay && place.slot === booking.slot);
    const same =
      samePlace &&
      inProgress.quoteVersionId === version.id &&
      inProgress.paymentOption === request.paymentOption &&
      JSON.stringify(inProgress.arrival ?? null) === JSON.stringify(arrival) &&
      (inProgress.welcomeGift?.skuId ?? null) === (gift?.skuId ?? null) &&
      sameCharge(inProgress.lines as PricedLine[], choice.charged.lines);
    if (!same) throw new CheckoutRefused('payment_in_progress');
  }
  if (choice.charged.lonePence && choice.places[0]) {
    const refusal = await refuseUnderFloorLoneDate(
      scope,
      choice.version,
      choice.accepted,
      choice.places[0].day,
    );
    if (refusal) throw refusal;
  }
  const checkedEconomics = await customerContribution(
    scope,
    choice.version,
    choice.accepted,
    choice.charged.lines,
    {
      paymentOption: request.paymentOption,
      commitment: inProgress?.payUrl && inProgress.expiresAt > now ? inProgress : null,
      // The evening fee goes on to the handyman as a route band does, so the floor counts it as pay.
      routeBandPence: choice.charged.routeBandPence + (choice.charged.eveningPence ?? 0),
      gift,
      extraLines: optionEconomicsLines(
        choice.options,
        serviceOptionVatRateBps(
          choice.version.lines.filter((line) => choice.accepted.includes(line.lineKey)),
        ),
      ),
    },
  );
  if (inProgress?.payUrl && inProgress.expiresAt > now) {
    // A retry from an older page still carries its tick: kept as that page's version 1 unless a yes is already on file.
    if (olderPageRequest) {
      await recordEarlyStartRequest(scope, { jobId: standing.jobId, how: 'older_page', by }, now);
    }
    await recordCheckoutEconomics(scope, {
      versionId: version.id,
      jobId: standing.jobId,
      checkoutId: inProgress.id,
      basis: checkedEconomics.basis,
      by,
    });
    return { standing, checkout: inProgress, holdExpiresAt: inProgress.expiresAt, by };
  }

  // The payment window: the date is held while the customer pays, for no less than the provider's
  // shortest session, and never beyond the price lock.
  const windowEnds = Math.min(
    now.getTime() + Math.max(SLOT_HOLD_MINUTES, sessionMinutes) * 60_000,
    lock.lockedUntil.getTime(),
  );
  if (enforceMinimum && windowEnds - now.getTime() < sessionMinutes * 60_000)
    throw new CheckoutRefused('quote_expired');
  try {
    let held: Awaited<ReturnType<typeof holdSlot>> | null = null;
    let claimId: string | null = null;
    // Handy's price: the first of her places an eligible handyman can start is taken as the claim;
    // a flexible booking names none, and a place is found for it.
    // Priority names no day: its places in reach go in the packer's order. A day she chose is never reordered.
    const packer = instant ? await packerSettings(scope) : null;
    const inOrder =
      instant && !choice.flexible && choice.tier === 'priority' && choice.priorityThrough
        ? await orderPlacesByStrategy(scope, standing.jobId, choice.places, now, packer)
        : choice.places;
    if (instant)
      for (const place of choice.flexible ? [null] : inOrder) {
        try {
          claimId = (
            await startInstantBooking(
              scope,
              {
                jobId: standing.jobId,
                ...(place ? { day: place.day, slot: place.slot } : { flexible: choice.flexible! }),
                by,
                minutes,
                holdMinutes: (windowEnds - now.getTime()) / 60_000,
                ...(olderPageRequest ? { earlyStartRequest: earlyStartFor('older_page') } : {}),
                priorityThrough: choice.priorityThrough,
                evenings,
                quoteVersionId: version.id,
                tier: choice.tier,
                packer,
                sold,
              },
              now,
            )
          ).claimId;
          break;
        } catch (error) {
          if (!(error instanceof PicksBookRefusal) || error.refusal !== 'slot_unavailable') throw error;
        }
      }
    // A named handyman's hold is written only where the placer's exact fit accepts the place.
    const holdPacker = instant ? null : await packerSettings(scope);
    for (const place of instant ? [] : choice.places) {
      if (
        holdPacker &&
        !(await placeAccepts(
          scope,
          standing.jobId,
          handyman!.partyId,
          {
            onDay: place.day,
            minutes,
            slot: place.slot === 'am' || place.slot === 'pm' ? place.slot : undefined,
            accept: place.slot,
          },
          now,
          holdPacker,
        ))
      )
        continue;
      try {
        held = await holdSlot(
          scope,
          {
            jobId: standing.jobId,
            contractorPartyId: handyman!.partyId,
            day: place.day,
            slot: place.slot,
            minutes,
            holdMinutes: (windowEnds - now.getTime()) / 60_000,
            by,
            ...(olderPageRequest ? { earlyStartRequest: earlyStartFor('older_page') } : {}),
          },
          now,
        );
        break;
      } catch (error) {
        // Flex and Relax try the next place the route allows; Pick a Day has one.
        if (!(error instanceof SlotUnavailableError)) throw error;
      }
    }
    if (instant ? !claimId : !held) throw new CheckoutRefused('slot_unavailable');
    const holdExpiresAt = held?.holdExpiresAt ?? new Date(windowEnds);
    const opened = await openCheckout(
      scope,
      {
        jobId: standing.jobId,
        quoteVersionId: version.id,
        lines: choice.charged.lines,
        bookingId: held?.bookingId ?? null,
        paymentOption: request.paymentOption,
        expiresAt: holdExpiresAt,
        by,
        terms: {
          ...checkedEconomics.terms,
          tier: choice.tier,
          price: {
            tier: choice.tier,
            discountPence: choice.charged.discountPence,
            ...(choice.charged.premiumPence ? { premiumPence: choice.charged.premiumPence } : {}),
            ...(choice.charged.routeBandPence ? { routeBandPence: choice.charged.routeBandPence } : {}),
            ...(choice.charged.eveningPence ? { eveningPence: choice.charged.eveningPence } : {}),
            ...(choice.charged.stepPence ? { stepPence: choice.charged.stepPence } : {}),
          },
        },
        welcomeGift: gift,
        arrival,
      },
      now,
    );
    if (claimId) await attachClaimCheckout(scope, { claimId, checkoutId: opened.checkout.id, by }, now);
    // The way it was opened with, for the founder's who-books screen. The checkout's own terms keep its
    // tier and breakdown for a reopened payment; both paths (a handyman's price and Handy's instant price) open it here.
    await recordQuotePageInteraction(
      scope,
      {
        versionId: version.id,
        name: 'way_chosen',
        detail: { way: wayOfChoice(choice), checkoutId: opened.checkout.id },
        variation: (await quotePageVariationFor(scope, token)).variation,
        by,
      },
      now,
    );
    await recordCheckoutEconomics(scope, {
      versionId: version.id,
      jobId: standing.jobId,
      checkoutId: opened.checkout.id,
      basis: checkedEconomics.basis,
      by,
    });
    // The lines kept are the job: their answers go on the record with the hold (PRD requirement 20),
    // and the service options chosen become lines of it, as charged.
    await recordAnswers(scope, choices, { version, declined: choice.declined, by });
    await recordOptions(scope, version, choice.options, by);
    // Pick a Day's route band, as the version stored it for the day held and the checkout charged it,
    // and an evening's fee likewise: each is recorded for his pay, and a choice or charge with neither
    // clears one recorded before.
    await recordDateRouteChoice(scope, {
      versionId: version.id,
      day: choice.tier === 'pick_a_day' ? (choice.places[0]?.day ?? null) : null,
      chargedPence: choice.charged.routeBandPence,
      eveningPence: choice.charged.eveningPence ?? 0,
      checkoutKey: opened.checkout.id,
      by,
    });
    return { standing, checkout: opened.checkout, holdExpiresAt, by };
  } catch (error) {
    if (error instanceof JobAlreadyBookedError || error instanceof InvoiceExistsError)
      throw new CheckoutRefused('already_accepted');
    if (error instanceof PaymentInProgressError) throw new CheckoutRefused('payment_in_progress');
    throw error;
  }
}

/**
 * A landlord who paid with the day picker among their extras: their tenant is sent the link to move
 * the day booked, as when they left it to the tenant on their plan's card. Nothing when the job has
 * no tenant noted or the extra was not bought. Safe to repeat.
 */
async function openPickerIfBought(
  scope: BusinessScope,
  jobId: string,
  versionId: string,
  checkoutId: string,
  now: Date,
  dated: boolean,
): Promise<void> {
  const version = await loadQuoteVersion(scope, versionId);
  const bought = !!version && recordedServiceOptions(version).includes('tenant_liaison');
  // A saved card's late answer carries the choice made on its own checkout, which no extra records.
  if (!bought && !(await tenantPicksChosenOn(scope, checkoutId))) return;
  // With no day held yet (tree work waits for Ben's placing), the choice is kept until one is.
  await recordTenantPicksChosen(scope, { jobId, checkoutId, by: PROVIDER_ACTOR }, now);
  if (dated) await openTenantPicks(scope, { jobId, by: PROVIDER_ACTOR }, now);
}

/** Move a job forward to a stage on a payment. A job already there, or past it, is left where it is. */
async function advanceJob(
  scope: BusinessScope,
  jobId: string,
  to: JobStage,
  by: Actor,
  at: Date,
  evidence: string,
): Promise<void> {
  const [job] = await scope.tx
    .select({ stage: jobs.stage })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)))
    .for('update');
  if (!job || JOB_STAGES.indexOf(job.stage) >= JOB_STAGES.indexOf(to)) return;
  // She paid for the quote as her handyman approved it: a revision still waiting for him is withdrawn.
  await withdrawRevision(scope, { jobId, by, at });
  await transitionJobStage(scope, { jobId, to, by, evidence, at });
}

// ---------------------------------------------------------------- the routes

const json = (status: number, body: unknown, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers },
  });
const NOT_FOUND = { error: 'not_found' };
/** A page image's address names one set of bytes for ever: a browser keeps it a year, unasked. */
export const PAGE_IMAGE_CACHE_CONTROL = 'private, max-age=31536000, immutable';

const pattern = (path: string) => new RegExp(`^${path.replace(':token', '([A-Za-z0-9_-]+)')}$`);
const BUSINESS_ID = '([0-9a-fA-F-]{36})';
const ROUTES = {
  showcaseView: new RegExp(`^${PUBLIC_SHOWCASE_ROUTES.view.replace(':businessId', BUSINESS_ID)}$`),
  showcaseImage: new RegExp(
    `^${PUBLIC_SHOWCASE_ROUTES.image
      .replace(':businessId', BUSINESS_ID)
      .replace(':documentId', '([0-9a-fA-F-]{36})')
      .replace(':sha256', '([a-f0-9]{64})')
      .replace('.webp', '\\.webp')}$`,
  ),
  showcaseMedia: new RegExp(
    `^${PUBLIC_SHOWCASE_ROUTES.media.replace(':businessId', BUSINESS_ID).replace(':documentId', '([0-9a-fA-F-]{36})')}$`,
  ),
  completion: pattern(QUOTE_PAGE_ROUTES.completion),
  view: pattern(QUOTE_PAGE_ROUTES.view),
  handymanPhoto: pattern(QUOTE_PAGE_ROUTES.handymanPhoto),
  heroImage: pattern(QUOTE_PAGE_ROUTES.heroImage),
  handymanScene: new RegExp(
    `^${QUOTE_PAGE_ROUTES.handymanScene.replace(':token', '([A-Za-z0-9_-]+)').replace(':slot', '([a-z-]{3,12})')}$`,
  ),
  workExample: new RegExp(
    `^${QUOTE_PAGE_ROUTES.workExample.replace(':token', '([A-Za-z0-9_-]+)').replace(':documentId', '([0-9a-fA-F-]{36})')}$`,
  ),
  workPreview: new RegExp(
    `^${QUOTE_PAGE_ROUTES.workPreview.replace(':token', '([A-Za-z0-9_-]+)').replace(':documentId', '([0-9a-fA-F-]{36})')}$`,
  ),
  customerMedia: new RegExp(
    `^${QUOTE_PAGE_ROUTES.customerMedia.replace(':token', '([A-Za-z0-9_-]+)').replace(':documentId', '([0-9a-fA-F-]{36})')}$`,
  ),
  pageImage: new RegExp(
    `^${QUOTE_PAGE_ROUTES.pageImage
      .replace(':token', '([A-Za-z0-9_-]+)')
      .replace(':documentId', '([0-9a-fA-F-]{36})')
      .replace(':sha256', '([a-f0-9]{64})')
      .replace('.webp', '\\.webp')}$`,
  ),
  teamPhoto: new RegExp(
    `^${QUOTE_PAGE_ROUTES.teamPhoto.replace(':token', '([A-Za-z0-9_-]+)').replace(':documentId', '([0-9a-fA-F-]{36})')}$`,
  ),
  open: pattern(QUOTE_PAGE_ROUTES.open),
  checkout: pattern(QUOTE_PAGE_ROUTES.checkout),
  refresh: pattern(QUOTE_PAGE_ROUTES.refresh),
  cancel: pattern(QUOTE_PAGE_ROUTES.cancel),
  acceptExtraWork: pattern(QUOTE_PAGE_ROUTES.acceptExtraWork),
  declineExtraWork: pattern(QUOTE_PAGE_ROUTES.declineExtraWork),
  concern: pattern(QUOTE_PAGE_ROUTES.concern),
  widenWindow: pattern(QUOTE_PAGE_ROUTES.widenWindow),
  pickDay: pattern(QUOTE_PAGE_ROUTES.pickDay),
  holdDateChange: pattern(QUOTE_PAGE_ROUTES.holdDateChange),
  confirmDateChange: pattern(QUOTE_PAGE_ROUTES.confirmDateChange),
  price: pattern(QUOTE_PAGE_ROUTES.price),
  messageUs: pattern(QUOTE_PAGE_ROUTES.messageUs),
  interaction: pattern(QUOTE_PAGE_ROUTES.interaction),
  serviceAddress: pattern(QUOTE_PAGE_ROUTES.serviceAddress),
  extras: pattern(QUOTE_PAGE_ROUTES.extras),
  addressSearch: pattern(QUOTE_PAGE_ROUTES.addressSearch),
  addressPick: pattern(QUOTE_PAGE_ROUTES.addressPick),
  picks: pattern(QUOTE_PAGE_ROUTES.picks),
  bookInstant: pattern(QUOTE_PAGE_ROUTES.bookInstant),
  approveSavedCard: pattern(QUOTE_PAGE_ROUTES.approveSavedCard),
  earlier: pattern(QUOTE_PAGE_ROUTES.earlier),
  link: pattern('/q/:token'),
  preview: pattern('/q/:token/preview.png'),
  invoicePdf: /^\/public\/v1\/invoices\/([A-Za-z0-9_-]+)\.pdf$/,
  webhook: /^\/webhooks\/payments\/([0-9a-f-]{36})$/,
};

/**
 * A job's quote page as its customer sees it now, for the desk to look at. Null for a job with no
 * link. It is not the customer's open: whatever building the page writes is rolled back, so no price
 * lock starts, no open is counted and no day is held.
 */
export async function previewQuotePage(
  scope: BusinessScope,
  jobId: string,
  deps: QuotePageDeps,
  now: Date,
): Promise<QuotePageView | null> {
  const [link] = await scope.tx
    .select({ token: quoteLinks.token })
    .from(quoteLinks)
    .innerJoin(quotes, and(eq(quotes.businessId, quoteLinks.businessId), eq(quotes.id, quoteLinks.quoteId)))
    .where(and(eq(quoteLinks.businessId, scope.businessId), eq(quotes.jobId, jobId)));
  if (!link) return null;
  let view: QuotePageView | null = null;
  try {
    await scope.tx.transaction(async (tx) => {
      const inner = { businessId: scope.businessId, tx };
      const standing = await standingOf(inner, link.token);
      if (standing)
        view = await pageOf(
          inner,
          standing,
          now,
          false,
          deps.publicBaseUrl.replace(/\/+$/, ''),
          deps.payments !== null,
          deps.choices ?? recordedQuoteChoices,
          { token: link.token, wallet: undefined, addressSearch: false },
        );
      tx.rollback();
    });
  } catch (error) {
    if (!(error instanceof TransactionRollbackError)) throw error;
  }
  return view;
}

/**
 * The quote page's routes as one function: a `Request` in, a `Response` out. An address it does not
 * serve is a 404, so it sits beside whatever else the API serves.
 */
export function createQuotePageRoutes(deps: QuotePageDeps): (request: Request) => Promise<Response> {
  const apiBase = deps.publicBaseUrl.replace(/\/+$/, '');
  const webBase = deps.webBaseUrl.replace(/\/+$/, '');
  const clock = () => deps.now?.() ?? new Date();
  const { payments } = deps;
  const payable = payments !== null;
  const choices = deps.choices ?? recordedQuoteChoices;
  const PAYMENTS_NOT_CONFIGURED = { error: 'payments_not_configured' };
  // The web app may be on another origin: it, and nothing else, may read these answers from a browser.
  const cors = {
    'access-control-allow-origin': new URL(webBase).origin,
    'access-control-allow-methods': 'GET, POST, OPTIONS',
    'access-control-allow-headers': 'content-type',
    vary: 'origin',
  };
  const pageImages = pageImageCache();

  const lookup = deps.addressLookup ?? null;
  const express = (token: string): ExpressOnPage => ({
    token,
    wallet: payments?.wallet,
    addressSearch: lookup !== null,
  });
  const addressAsks = new Map<string, { since: number; count: number }>();
  const mayAsk = (kind: keyof typeof ADDRESS_ASKS_AN_HOUR, token: string): boolean => {
    const at = clock().getTime();
    for (const [key, spent] of addressAsks) if (at - spent.since >= HOUR) addressAsks.delete(key);
    const key = `${kind}:${token}`;
    const spent = addressAsks.get(key) ?? { since: at, count: 0 };
    if (spent.count >= ADDRESS_ASKS_AN_HOUR[kind]) return false;
    addressAsks.set(key, { ...spent, count: spent.count + 1 });
    return true;
  };

  /** Run a read or a command in the token's own business. Null when the token is not one. */
  const inBusinessOf = async <T>(token: string, work: (scope: BusinessScope) => Promise<T | null>) => {
    const businessId = businessOfQuoteLinkToken(token);
    return businessId ? withQuoteEconomics(deps.db, { businessId }, work) : null;
  };

  async function view(token: string, opening: boolean): Promise<Response> {
    const now = clock();
    const page = await inBusinessOf(token, async (scope) => {
      const standing = await standingOf(scope, token);
      return standing
        ? pageOf(scope, standing, now, opening, apiBase, payable, choices, express(token))
        : null;
    });
    return page ? json(200, QuotePageView.parse(page), cors) : json(404, NOT_FOUND, cors);
  }

  /** What the customer's payment bought besides the days: the lines they declined and their gift. */
  async function workPaidFor(scope: BusinessScope, jobId: string, versionId?: string) {
    const checkout = await loadPaidCheckout(scope, jobId);
    const version = checkout ? await loadQuoteVersion(scope, versionId ?? checkout.quoteVersionId) : null;
    const answers = version ? await choices.lineAnswersOf(scope, version) : new Map();
    const gift = checkout?.welcomeGift ?? null;
    return {
      checkout,
      // A line the customer declined is no work for the handyman: it gets no task (PRD requirement 20).
      declinedLineKeys: [...answers].filter(([, answer]) => answer === 'declined').map(([key]) => key),
      // The welcome gift booked with the visit is work for the handyman too.
      ...(gift ? { extraTasks: [giftTask(gift)] } : {}),
    };
  }

  /** A paid customer whose job has no day books one (`pickPaidDay`). */
  async function pickDay(token: string, request: Request): Promise<Response> {
    if (!/^application\/json\b/i.test(request.headers.get('content-type') ?? ''))
      return json(415, { error: 'unsupported_media_type' }, cors);
    const body = await rawBody(request, MAX_CHECKOUT_BYTES);
    if (body === null) return json(413, { error: 'too_large' }, cors);
    let value: unknown;
    try {
      value = JSON.parse(body);
    } catch {
      return json(400, { error: 'invalid' }, cors);
    }
    const choice = PaidDayChoice.safeParse(value);
    if (!choice.success) return json(422, { error: 'invalid' }, cors);
    const now = clock();
    try {
      const page = await inBusinessOf(token, async (scope) => {
        const standing = await standingOf(scope, token);
        if (!standing) return null;
        const { checkout, ...bought } = await workPaidFor(scope, standing.jobId);
        if (!checkout) throw new PaidDayUnavailableError(standing.jobId);
        await pickPaidDay(
          scope,
          { ...choice.data, ...bought, jobId: standing.jobId, by: partyActor(standing.customerPartyId) },
          now,
        );
        const after = (await standingOf(scope, token))!;
        return pageOf(scope, after, now, false, apiBase, payable, choices, express(token));
      });
      if (!page) return json(404, NOT_FOUND, cors);
      return json(200, QuotePageView.parse(page), cors);
    } catch (error) {
      if (error instanceof SlotUnavailableError) return json(409, { error: 'slot_unavailable' }, cors);
      if (error instanceof PaidDayUnavailableError) return json(409, { error: 'no_day_needed' }, cors);
      if (error instanceof DateChangeFeeChangedError)
        return json(409, { error: 'date_change_fee_changed' }, cors);
      throw error;
    }
  }

  async function changeDate(token: string, request: Request, confirm: boolean): Promise<Response> {
    if (!/^application\/json\b/i.test(request.headers.get('content-type') ?? ''))
      return json(415, { error: 'unsupported_media_type' }, cors);
    const body = await rawBody(request, MAX_CHECKOUT_BYTES);
    if (body === null) return json(413, { error: 'too_large' }, cors);
    let value: unknown;
    try {
      value = JSON.parse(body);
    } catch {
      return json(400, { error: 'invalid' }, cors);
    }
    const now = clock();
    try {
      const result = await inBusinessOf(token, async (scope) => {
        const standing = await standingOf(scope, token);
        if (!standing) return null;
        // As the page: only a booking paid through its checkout is moved here. Ben moves any other.
        if (!(await loadPaidCheckout(scope, standing.jobId))) return { unpaid: true as const };
        const by = partyActor(standing.customerPartyId);
        if (!confirm) {
          const choice = DateChangeChoice.safeParse(value);
          if (!choice.success) return { invalid: true as const };
          return { hold: await holdDateChange(scope, { ...choice.data, jobId: standing.jobId, by }, now) };
        }
        const answer = DateChangeConfirmation.safeParse(value);
        if (!answer.success) return { invalid: true as const };
        await confirmDateChange(scope, { ...answer.data, jobId: standing.jobId, by }, now);
        return {
          page: await pageOf(scope, standing, now, false, apiBase, payable, choices, express(token)),
        };
      });
      if (!result) return json(404, NOT_FOUND, cors);
      if ('invalid' in result) return json(422, { error: 'invalid' }, cors);
      if ('unpaid' in result) return json(409, { error: 'not_paid_online' }, cors);
      if ('hold' in result) return json(200, result.hold, cors);
      return json(200, QuotePageView.parse(result.page), cors);
    } catch (error) {
      if (error instanceof SlotUnavailableError) return json(409, { error: 'slot_unavailable' }, cors);
      if (error instanceof BookingNotConfirmedError || error instanceof BookingNotFoundError)
        return json(409, { error: 'not_booked' }, cors);
      if (error instanceof DateChangeFeeChangedError)
        return json(409, { error: 'date_change_fee_changed' }, cors);
      throw error;
    }
  }

  /**
   * The customer widens the window the dates are looked for in, to a wider one, on an open
   * quote. Answers the page, with the dates of the wider window.
   */
  async function widenWindow(token: string, request: Request): Promise<Response> {
    if (!/^application\/json\b/i.test(request.headers.get('content-type') ?? ''))
      return json(415, { error: 'unsupported_media_type' }, cors);
    const body = await rawBody(request, MAX_CHECKOUT_BYTES);
    if (body === null) return json(413, { error: 'too_large' }, cors);
    let value: unknown;
    try {
      value = JSON.parse(body);
    } catch {
      return json(400, { error: 'invalid' }, cors);
    }
    const asked = QuoteWidenWindowRequest.safeParse(value);
    if (!asked.success || !['this_week', 'next_two_weeks', 'flexible'].includes(asked.data.to))
      return json(422, { error: 'invalid' }, cors);
    const to = asked.data.to as 'this_week' | 'next_two_weeks' | 'flexible';
    const now = clock();
    const page = await inBusinessOf(token, async (scope) => {
      const standing = await standingOf(scope, token);
      if (!standing) return null;
      await widenJobCustomerTimeframe(scope, {
        jobId: standing.jobId,
        to,
        by: partyActor(standing.customerPartyId),
        at: now,
      });
      return pageOf(scope, standing, now, false, apiBase, payable, choices, express(token));
    });
    return page ? json(200, QuotePageView.parse(page), cors) : json(404, NOT_FOUND, cors);
  }

  async function checkout(token: string, request: Request): Promise<Response> {
    if (!payments) return json(503, PAYMENTS_NOT_CONFIGURED, cors);
    if (!/^application\/json\b/i.test(request.headers.get('content-type') ?? ''))
      return json(415, { error: 'unsupported_media_type' }, cors);
    const body = await rawBody(request, MAX_CHECKOUT_BYTES);
    if (body === null) return json(413, { error: 'too_large' }, cors);
    let parsed;
    try {
      parsed = QuoteCheckoutRequest.safeParse(JSON.parse(body));
    } catch {
      return json(400, { error: 'invalid' }, cors);
    }
    if (!parsed.success) return json(422, { error: 'invalid' }, cors);
    // A wallet payment is asked of a provider that has one, before any date is held.
    const inWallet = parsed.data.wallet === true;
    if (inWallet && !payments.wallet)
      return json(409, { error: 'wallet_unavailable' satisfies QuoteCheckoutRefusal }, cors);

    const now = clock();
    return pay(token, inWallet, async (scope) =>
      withTenantAtHome(
        scope,
        parsed.data,
        await startCheckout(
          scope,
          token,
          parsed.data,
          payments.minSessionMinutes,
          now,
          choices,
          payments.name === 'stripe',
        ),
        now,
      ),
    );
  }

  /**
   * The day picker needs a tenant to send the link to: the one on record, else the one the landlord
   * named, recorded as living at the home in the checkout's transaction. With neither, or a number
   * that cannot be used, the checkout is refused as `tenant_invalid` before anything is held. A
   * checkout without the extra records nobody.
   */
  async function withTenantAtHome<T extends { standing: { jobId: string }; by: Actor }>(
    scope: BusinessScope,
    request: Pick<QuoteCheckoutRequest, 'options' | 'tenant'>,
    started: T | null,
    now: Date,
  ): Promise<T | null> {
    if (!started || !request.options?.includes('tenant_liaison')) return started;
    try {
      await recordTenantAtJobHome(scope, {
        jobId: started.standing.jobId,
        ...(request.tenant ? { name: request.tenant.firstName, phone: request.tenant.mobile } : {}),
        by: started.by,
        createdFrom: 'web_form',
        at: now,
        ...(deps.allowedPhones ? { allowedPhones: deps.allowedPhones } : {}),
      });
    } catch (error) {
      if (error instanceof LandlordRefusedError) throw new CheckoutRefused('tenant_invalid');
      throw error;
    }
    return started;
  }

  type Started = NonNullable<Awaited<ReturnType<typeof startCheckout>>>;

  /**
   * Hold what the customer chose and open its checkout in one transaction (`start`), then ask the
   * provider for the payment, between transactions. The checkout route, and customer picks' two.
   */
  async function pay(
    token: string,
    inWallet: boolean,
    start: (
      scope: BusinessScope,
    ) => Promise<Pick<Started, 'standing' | 'checkout' | 'holdExpiresAt' | 'by'> | null>,
  ): Promise<Response> {
    if (!payments) return json(503, PAYMENTS_NOT_CONFIGURED, cors);
    let started;
    try {
      started = await inBusinessOf(token, start);
    } catch (error) {
      if (error instanceof RepairHomeGoneError) {
        // In a transaction of its own: the refused one has rolled back, and the page's words promise
        // that somebody will be in touch.
        await inBusinessOf(token, async (scope) => {
          const standing = await standingOf(scope, token);
          if (standing?.version) await raiseRepairHomeGone(scope, standing.version, clock());
        });
        return json(409, { error: 'needs_confirmation' }, cors);
      }
      if (error instanceof CheckoutCustomerUnavailableError)
        return json(409, { error: 'quote_changed' }, cors);
      if (error instanceof CheckoutRefused) return json(409, { error: error.refusal }, cors);
      if (error instanceof PicksBookRefusal) return json(409, { error: error.refusal }, cors);
      if (error instanceof ServiceAddressRequiredError)
        return json(409, { error: 'service_address_required' }, cors);
      if (error instanceof PaymentInProgressError) return json(409, { error: 'payment_in_progress' }, cors);
      throw error;
    }
    if (!started) return json(404, NOT_FOUND, cors);
    const { standing, holdExpiresAt, by } = started;
    let { checkout: row } = started;
    const businessId = businessOfQuoteLinkToken(token)!;

    // A payment already under way is one or the other: on the provider's page, or in the wallet. The
    // same choice asked for the other way is another payment, refused until this one ends.
    const startedInWallet = Boolean(row.providerReference && payments.wallet?.owns(row.providerReference));
    if (row.payUrl && startedInWallet !== inWallet)
      return json(409, { error: 'payment_in_progress' satisfies QuoteCheckoutRefusal }, cors);
    let clientSecret: string | null = null;
    // A choice this one replaced was closed with it, and the queue withdraws its payment.
    if (!row.payUrl) {
      // Between the two transactions, never inside one. The checkout's id makes a retry the same payment,
      // and keys it before it is put up, so its receipt finds it even if this answer is lost.
      const asked = await payableOnce(
        deps.db,
        { businessId },
        {
          key: row.id,
          subjectRef: `checkout:${row.id}`,
          amountPence: row.amountPence,
          provider: payments.name,
          at: clock(),
          by,
        },
        () =>
          askProvider(
            payments.requestPayment({
              idempotencyKey: row.id,
              businessId,
              checkoutId: row.id,
              amountPence: row.amountPence,
              currency: 'GBP',
              jobId: standing.jobId,
              returnUrl: `${webBase}${quotePagePath(token)}?paid=1`,
              expiresAt: row.expiresAt,
              // A wallet has no card page to leave.
              ...(inWallet ? { wallet: true } : { cancelUrl: `${webBase}${quotePagePath(token)}?paid=0` }),
            }),
          ),
      );
      clientSecret = asked.clientSecret ?? null;
      row = await withBusiness(deps.db, { businessId }, (scope) =>
        recordPaymentRequested(
          scope,
          {
            checkoutId: row.id,
            provider: payments.name,
            providerReference: asked.reference,
            payUrl: asked.payUrl,
            by,
          },
          clock(),
        ),
      );
    }
    // The quote changed while the provider was being asked: that payment is being withdrawn.
    if (row.status !== 'open')
      return json(409, { error: 'quote_changed' satisfies QuoteCheckoutRefusal }, cors);
    if (inWallet) {
      // The same wallet payment asked for again is answered with its secret only while nobody is
      // confirming it: one the bank is checking, from this window or another, is refused.
      clientSecret ??= row.providerReference
        ? await askProvider(payments.wallet!.secretFor(row.providerReference))
        : null;
      if (!clientSecret)
        return json(409, { error: 'payment_in_progress' satisfies QuoteCheckoutRefusal }, cors);
      const answer: QuoteWalletCheckoutStarted = {
        clientSecret,
        amountPence: row.amountPence,
        holdExpiresAt: holdExpiresAt.toISOString(),
      };
      return json(200, answer, { ...cors, 'cache-control': 'no-store' });
    }
    const answer: QuoteCheckoutStarted = {
      payUrl: row.payUrl!,
      amountPence: row.amountPence,
      holdExpiresAt: holdExpiresAt.toISOString(),
    };
    return json(200, answer, cors);
  }

  // ---------------------------------------------------------------- customer picks

  /** The lines a booking leaves out: those named, or with none named the ones she has already declined. */
  async function leftOut(scope: BusinessScope, version: QuoteVersionView, declined: readonly string[]) {
    return declined.length
      ? [...declined]
      : [...(await choices.lineAnswersOf(scope, version))]
          .filter(([, answer]) => answer === 'declined')
          .map(([key]) => key);
  }

  /** A date tier's charge on the lines she keeps, or null where the quote does not sell it so. */
  async function tierOnPage(
    scope: BusinessScope,
    version: QuoteVersionView,
    declined: readonly string[],
    tier: 'priority' | 'relax',
  ) {
    try {
      return await chargeChoice(scope, choices, version, {
        declined: await leftOut(scope, version, declined),
        tier,
      });
    } catch (error) {
      if (error instanceof ChoiceRefused) return null;
      throw error;
    }
  }

  /**
   * The flexible booking ("Let us pick") as `startCheckout` would take it now on these lines: its
   * price, its last day and the days she may cross out. Null where the quote offers none, no eligible
   * handyman has a place to hold, or the minimum-profit check refuses its saving.
   */
  async function flexibleOnPage(
    scope: BusinessScope,
    jobId: string,
    version: QuoteVersionView,
    declined: readonly string[],
    now: Date,
    /** The gift and options the customer has chosen; absent, the bare lines are judged as they always were. */
    selection: { standing: Standing; giftId?: string; options: readonly ServiceOption[] },
  ) {
    const chosen = await tierOnPage(scope, version, declined, 'relax');
    if (!chosen) return null;
    if (!selection.giftId && !selection.options.length) {
      const { version: picked, accepted, charged } = chosen;
      const offered = await instantPageFlexible(scope, jobId, picked, accepted, now);
      if (!offered) return null;
      const { totalPence, depositPence } = await chargedDue(scope, picked, charged.lines);
      return { totalPence, depositPence, ...offered };
    }
    // The work as it would be sold: one charge, with the gift and options chosen, that the gate, the price shown and
    // checkout all read. A selection the quote refuses (a gift or option no longer on offer) withdraws this offer
    // only: the job's Priority and Today are separate offers and stay.
    try {
      // With the charge off the gift costs Handy nothing to offer: main never read it here.
      const gift = (await readLoneVisitSettings(scope)).charge
        ? await giftFor(
            scope,
            selection.standing,
            chosen.version,
            selection.giftId,
            chosen.accepted,
            null,
            now,
          )
        : null;
      const sold = await chargeChoice(
        scope,
        choices,
        version,
        { declined: await leftOut(scope, version, declined), tier: 'relax', options: [...selection.options] },
        { gift },
      );
      const offered = await instantPageFlexible(scope, jobId, sold.version, sold.accepted, now, {
        gift,
        options: sold.added.priced,
      });
      if (!offered) return null;
      const { totalPence, depositPence } = await chargedDue(scope, sold.version, sold.charged.lines);
      return { totalPence, depositPence, ...offered };
    } catch (error) {
      if (error instanceof ChoiceRefused) return null;
      throw error;
    }
  }

  /**
   * Priority as `startCheckout` would book it now on these lines: the same diary, window, reach and
   * charge. Null where no eligible handyman has an open day in the reach, or the quote offers none.
   */
  async function priorityOnPage(
    scope: BusinessScope,
    jobId: string,
    version: QuoteVersionView,
    declined: readonly string[],
    now: Date,
  ) {
    // The version and kept lines come from the charge itself: where she keeps the other either-or
    // option, the diary must be sized on that option's time, as the checkout sizes it.
    const chosen = await tierOnPage(scope, version, declined, 'priority');
    if (!chosen) return null;
    const { version: picked, accepted, charged } = chosen;
    const window = await windowOf(scope, jobId, now);
    const keptLines = picked.lines.filter((line) => accepted.includes(line.lineKey));
    const { dates, nextWorkingDay } = insideWindow(
      await picksDiary(scope, jobId, await diaryMinutes(scope, onSiteMinutes(keptLines), keptLines), now),
      window,
    );
    const reach = priorityPlaces(
      await choices.tiersOf(scope, picked),
      dates,
      addDays(ukDay(now), 1),
      nextWorkingDay,
      window?.through ?? null,
    );
    if (!reach) return null;
    return {
      ...(await chargedDue(scope, picked, charged.lines)),
      premiumPence: charged.premiumPence,
      through: reach.through,
    };
  }

  /**
   * Today as `startCheckout` would book it now on these lines: Priority's charge, and the parts of
   * today an eligible handyman can still reach and finish the work in (`picksToday`). Null where the
   * quote offers no Priority, or nobody can do it today.
   */
  async function todayOnPage(
    scope: BusinessScope,
    jobId: string,
    version: QuoteVersionView,
    declined: readonly string[],
    now: Date,
  ) {
    const chosen = await tierOnPage(scope, version, declined, 'priority');
    if (!chosen) return null;
    const { version: picked, accepted, charged } = chosen;
    const keptLines = picked.lines.filter((line) => accepted.includes(line.lineKey));
    const today = await picksToday(
      scope,
      jobId,
      await diaryMinutes(scope, onSiteMinutes(keptLines), keptLines),
      now,
    );
    if (!today) return null;
    return {
      ...today,
      ...(await chargedDue(scope, picked, charged.lines)),
      premiumPence: charged.premiumPence,
    };
  }

  /**
   * The picks part of the price page: Handy's price or guide range, and what is booked.
   * `?declined=key1,key2` (the line keys she crossed off) prices Handy's instant price on the jobs she
   * keeps, exactly as booking that choice charges it (`chargeChoice`, `chargedDue`): a
   * key the quote does not have, or against her recorded answers, is refused as the booking would be
   * (409 `lines_fixed`).
   */
  async function picksView(token: string, url: URL): Promise<Response> {
    const now = clock();
    const declined = [
      ...new Set(
        (url.searchParams.get('declined') ?? '')
          .split(',')
          .map((key) => key.trim())
          .filter(Boolean),
      ),
    ];
    const giftId = url.searchParams.get('gift') ?? undefined;
    if (giftId && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(giftId))
      return json(422, { error: 'invalid' }, cors);
    const named = (url.searchParams.get('options') ?? '').split(',').filter(Boolean);
    const optionSet = ServiceOptionSet.safeParse(named);
    if (!optionSet.success) return json(422, { error: 'invalid' }, cors);
    const options = optionSet.data;
    try {
      const page = await inBusinessOf(token, async (scope) => {
        const standing = await standingOf(scope, token);
        if (!standing) return null;
        const view = await quotePicksView(scope, standing.jobId, now);
        if (!view?.instant || view.held || !standing.version) return view;
        const instant = {
          ...view.instant,
          priority: await priorityOnPage(scope, standing.jobId, standing.version, declined, now),
          today: await todayOnPage(scope, standing.jobId, standing.version, declined, now),
          flexible: await flexibleOnPage(scope, standing.jobId, standing.version, declined, now, {
            standing,
            ...(giftId ? { giftId } : {}),
            options,
          }),
        };
        if (!declined.length) return { ...view, instant };
        // Priced as the booking prices it: her kept lines on that version, no tier named.
        const { version, charged } = await chargeChoice(scope, choices, standing.version, { declined });
        return {
          ...view,
          instant: {
            ...instant,
            ...(await chargedDue(scope, version, charged.lines)),
            fastTrack: charged.fastTrackPence ? { premiumPence: charged.fastTrackPence } : null,
          },
        };
      });
      return page ? json(200, QuotePicksView.parse(page), cors) : json(404, NOT_FOUND, cors);
    } catch (error) {
      if (error instanceof ChoiceRefused) return json(409, { error: error.refusal }, cors);
      throw error;
    }
  }

  /** Yes or no to the earlier time asked of them; the picks view as it then stands. */
  async function answerEarlier(token: string, request: Request): Promise<Response> {
    const read = await bodyOf(request, QuoteEarlierAnswer);
    if (!read.ok) return json(read.status, { error: 'invalid' }, cors);
    const now = clock();
    const result = await inBusinessOf(token, async (scope) => {
      const standing = await standingOf(scope, token);
      if (!standing) return null;
      const answer = await answerGap(scope, { jobId: standing.jobId, ...read.data }, now);
      return { answer, view: await quotePicksView(scope, standing.jobId, now) };
    });
    if (!result?.view) return json(404, NOT_FOUND, cors);
    // Refused only once the transaction that closed the ask has committed.
    if (result.answer === 'gone') return json(409, { error: 'earlier_gone' }, cors);
    return json(200, QuotePicksView.parse(result.view), cors);
  }

  async function bodyOf<T>(
    request: Request,
    schema: { safeParse(v: unknown): { success: true; data: T } | { success: false } },
  ): Promise<{ ok: true; data: T } | { ok: false; status: 400 | 413 | 415 | 422 }> {
    if (!/^application\/json\b/i.test(request.headers.get('content-type') ?? ''))
      return { ok: false, status: 415 };
    const body = await rawBody(request, MAX_CHECKOUT_BYTES);
    if (body === null) return { ok: false, status: 413 };
    try {
      const parsed = schema.safeParse(JSON.parse(body));
      return parsed.success ? { ok: true, data: parsed.data } : { ok: false, status: 422 };
    } catch {
      return { ok: false, status: 400 };
    }
  }

  /**
   * Book Handy's price as the first available handyman: the claim waits for the payment with its day
   * held. Paying books it to the handyman whose diary holds the day; a flexible booking goes up for a
   * handyman to pick its day.
   */
  async function bookInstant(token: string, request: Request): Promise<Response> {
    if (!payments) return json(503, PAYMENTS_NOT_CONFIGURED, cors);
    const read = await bodyOf(request, QuoteBookInstantRequest);
    if (!read.ok) return json(read.status, { error: 'invalid' }, cors);
    const inWallet = read.data.wallet === true;
    if (inWallet && !payments.wallet) return json(409, { error: 'wallet_unavailable' }, cors);
    const now = clock();
    const sessionMinutes = payments.minSessionMinutes;
    // The checkout every booking takes: her kept lines, her tier, her answers recorded, the
    // contribution checked; the place is a claim that waits for her payment.
    return pay(token, inWallet, async (scope) =>
      withTenantAtHome(
        scope,
        read.data,
        await startCheckout(
          scope,
          token,
          read.data,
          sessionMinutes,
          now,
          choices,
          payments.name === 'stripe',
          true,
        ),
        now,
      ),
    );
  }

  /**
   * A landlord approves the tenant's repair, or their own job on the day they picked or, at a let
   * home, left to their tenant, at this price, charged to the card on their plan. Nothing is charged on a lapsed price or a day that has gone;
   * pressing it again after it booked answers the booked page.
   */
  async function approveSavedCardRoute(token: string, request: Request): Promise<Response> {
    const businessId = businessOfQuoteLinkToken(token);
    if (!payments || !businessId) return json(503, PAYMENTS_NOT_CONFIGURED, cors);
    const read = await bodyOf(request, QuoteApproveRequest);
    if (!read.ok) return json(read.status, { error: 'invalid' }, cors);
    const now = clock();
    const found = await inBusinessOf(token, async (scope) => {
      const standing = await standingOf(scope, token);
      if (!standing?.version) return null;
      const landlord = await repairHomeOnPage(scope, standing);
      const lock = await loadPriceLock(scope, standing.version.id, now);
      return {
        jobId: standing.jobId,
        versionId: standing.version.id,
        isLandlord: landlord.landlord !== undefined,
        ownJob: landlord.landlord?.ownJob === true,
        tenantAtHome: landlord.landlord?.tenantAtHome === true,
        hasCard: landlord.landlord?.savedCard != null,
        lapsed: lock.state === 'lapsed',
        paid: Boolean(await loadPaidCheckout(scope, standing.jobId)),
        // Only a payment the provider has been asked for is under way: a checkout a cut-short press left open is retaken.
        paying: Boolean((await loadOpenCheckout(scope, standing.jobId))?.providerReference),
      };
    });
    if (!found) return json(404, NOT_FOUND, cors);
    if (!found.isLandlord) return json(409, { error: 'not_bookable' }, cors);
    // A day is the landlord's to pick only on their own job, and only a tenant there can be left to
    // pick one, in place of a day of theirs.
    const { day, slot, tenantPicks } = read.data;
    const dayGiven = day !== undefined || slot !== undefined;
    if (found.ownJob ? tenantPicks && (!found.tenantAtHome || dayGiven) : dayGiven)
      return json(422, { error: 'invalid' }, cors);
    // The charge is for the price the landlord saw: a re-price since means they look again first.
    if (found.versionId !== read.data.versionId) return json(409, { error: 'quote_changed' }, cors);
    if (found.paid) return view(token, false);
    // A payment the provider is already taking, from the pay sheet or an earlier press: the page
    // cannot show it at the instant price, so Approve says so rather than doing nothing.
    if (found.paying) return json(409, { error: 'payment_in_progress' }, cors);
    if (found.lapsed) return json(409, { error: 'price_expired' }, cors);
    if (!found.hasCard) return json(409, { error: 'no_saved_card' }, cors);
    if (found.ownJob && !tenantPicks && !(day && slot)) return json(409, { error: 'pick_a_day' }, cors);
    const outcome = await approveWithSavedCard(
      { db: deps.db, context: { businessId }, provider: payments },
      {
        jobId: found.jobId,
        versionId: found.versionId,
        ...(tenantPicks ? { tenantPicks: true } : {}),
        ...(found.ownJob && day && slot ? { place: { day, slot } } : {}),
      },
      now,
    );
    if (outcome === 'declined') return json(402, { error: 'card_declined' }, cors);
    if (outcome === 'slot_unavailable') return json(409, { error: 'slot_unavailable' }, cors);
    // Waiting: the card has been asked and the provider's notice will settle it.
    if (outcome === 'waiting') return json(409, { error: 'payment_in_progress' }, cors);
    // Not due: something else holds the job's booking (a checkout of the customer's, a booking that
    // already went through, a home or price that no longer qualifies); it is not this press's charge.
    if (outcome === 'not_due') return json(409, { error: 'not_bookable' }, cors);
    return view(token, false);
  }

  async function paymentWebhook(businessId: string, request: Request): Promise<Response> {
    const body = await rawBody(request, MAX_WEBHOOK_BYTES);
    if (body === null) return json(413, { error: 'too_large' });
    if (!payments) return json(503, PAYMENTS_NOT_CONFIGURED);
    const secret = await deps.paymentWebhookSecretFor(businessId);
    // An unset secret is a refusal, never a pass.
    if (!secret) return json(503, { error: 'webhook_not_configured' });
    const now = clock();
    const event = payments.readWebhook({
      rawBody: body,
      signature: request.headers.get(
        payments.name === 'stripe' ? 'stripe-signature' : PAYMENT_SIGNATURE_HEADER,
      ),
      secret,
      now,
    });
    if (event === null) return json(403, { error: 'invalid_signature' });
    if (event === 'ignored') return json(200, { ok: true, outcome: 'ignored' });

    if (event.businessId && event.businessId !== businessId) return json(403, { error: 'wrong_business' });
    // A declined attempt moves no money and closes nothing: the customer may try another card. It
    // returns before any of the money's paths, which read every other event as an outcome.
    if (event.type === 'payment.declined') {
      await keepDecline(businessId, payments.name, event);
      return json(200, { ok: true, outcome: 'declined' });
    }

    // The landlord plan's card page: no checkout of a customer's, and settled from the provider's own
    // answer about the page.
    if (event.type === 'card.page_completed') {
      await completeCardPage(
        { db: deps.db, context: { businessId }, provider: payments },
        event.reference,
        now,
      );
      // The first payment makes a plan's homes due their first visit.
      await withBusiness(deps.db, { businessId }, (scope) =>
        planHomeVisits(scope, systemActor('home_visit_planner'), now),
      );
      return json(200, { ok: true, outcome: 'card_page' });
    }

    // The provider has the fee on a payment already told of, which may be days after it succeeded, or
    // before the success was heard. It moves no booking: only the ledger's fee row, once, by its key.
    if (event.type === 'payment.fee_ready') {
      try {
        const found = payments.chargeFee
          ? await payments.chargeFee(event.reference)
          : await payments.getPayment(event.reference);
        if (!found) return json(200, { ok: true, outcome: 'nothing_to_do' });
        // A payment of ours whose fee is not there yet, or whose reference is not stored yet, is asked for again:
        // a 503 has the provider deliver the notice later. A fee already booked answers 200 whatever the repeat.
        // Absent is not zero: a fee of nothing is a fee that is ready, and needs no later delivery.
        const feePence = found.feePence;
        if (feePence === undefined) return json(503, { error: 'fee_not_ready', outcome: 'fee_not_ready' });
        const posted = await withBusiness(deps.db, { businessId }, (scope) =>
          recordProviderFee(scope, {
            provider: payments.name,
            providerReference: found.reference,
            feePence,
            at: found.feeAt ?? event.occurredAt,
            by: PROVIDER_ACTOR,
          }),
        );
        if (posted.why === 'unknown_payment')
          return json(503, { error: 'fee_payment_not_stored', outcome: 'fee_not_ready' });
        return json(200, { ok: true, outcome: posted.recorded ? 'fee_recorded' : 'nothing_to_do' });
      } catch (error) {
        deps.onError?.(error, 'payments/webhook');
        // Asks the provider to deliver again; the fee row is keyed, so a repeat posts nothing twice.
        return json(503, { error: 'fee_not_recorded' });
      }
    }

    const payment = { provider: payments.name, providerReference: event.reference, by: PROVIDER_ACTOR };
    // Set only when confirmBooking kept the date, including a retry of a payment already booked.
    // An unallocated payment returns before that, so it never texts.
    let confirmationFor: string | null = null;
    // Set when this delivery is the one that recorded the money for a checkout that stood.
    let paidFor: { jobId: string; versionId: string; mode: 'deposit' | 'full' } | null = null;
    const refund = event.type === 'payment.refunded' ? event.refundRequest : undefined;
    // The provider's word on a refund asked earlier: read under its effect key, never asked for again.
    const confirmed =
      refund?.ledgerKey && refund.businessId === businessId
        ? (await confirmHeldRefund(deps.db, { businessId }, payments, refund, event.occurredAt)).refund
        : null;
    const balanceId =
      event.type === 'payment.refunded'
        ? null
        : await withBusiness(deps.db, { businessId }, async (scope) => {
            const [balance] = await scope.tx
              .select({ id: invoices.id })
              .from(invoices)
              .where(
                and(
                  eq(invoices.businessId, businessId),
                  eq(invoices.balanceProvider, payments.name),
                  eq(invoices.balanceProviderReference, event.reference),
                ),
              );
            return balance?.id ?? null;
          });
    // Only a balance payment needs the provider read to settle; a confirmed deposit books on the signed
    // event alone, as before, and its fee is read after it is booked.
    const balancePayment =
      balanceId && event.type === 'payment.succeeded' ? await payments.getPayment(event.reference) : null;
    const outcome = await withBusiness(deps.db, { businessId }, async (scope) => {
      if (event.type === 'payment.refunded') {
        if (!refund?.ledgerKey || !confirmed) return 'ignored';
        if (confirmed.status !== 'succeeded') return 'refund_pending';
        const result = await refundCustomer(scope, {
          jobId: refund.jobId,
          amountPence: confirmed.amountPence,
          by: PROVIDER_ACTOR,
          at: confirmed.succeededAt ?? event.occurredAt,
          idempotencyKey: refund.ledgerKey,
        });
        const [exception] = await scope.tx
          .select()
          .from(schema.exceptions)
          .where(
            and(eq(schema.exceptions.businessId, businessId), eq(schema.exceptions.id, refund.ledgerKey)),
          );
        // That card alone: one opened since under its key is about another refund.
        if (exception)
          await resolveException(scope, {
            key: exception.publicKey,
            id: exception.id,
            resolution: 'refunded',
            by: PROVIDER_ACTOR,
            at: event.occurredAt,
          });
        if (exception?.kind === 'refund' && (exception.context as { guarantee?: true }).guarantee)
          await closeUnallocatedRefunded(
            scope,
            { jobId: refund.jobId, by: PROVIDER_ACTOR },
            event.occurredAt,
          );
        return result.recorded ? 'refunded' : 'already_refunded';
      }
      // The charges this word answers settle by it, a lost saved-card answer's checkout found by the
      // key the provider kept. A balance link outlives a session that ended, so only a payment settles it.
      if (event.type === 'payment.succeeded' || !balanceId)
        await keepReceipt(scope, {
          provider: payments.name,
          providerReference: event.reference,
          key: event.checkoutId,
          amountPence: event.amountPence,
          paid: event.type === 'payment.succeeded',
          receipt: `payment:${event.id}`,
          providerAt: event.occurredAt,
          at: now,
          by: PROVIDER_ACTOR,
        });
      if (balanceId) {
        // A failed balance payment is Ben's to chase (WP9; PRD 26): the card names the job and stage.
        const balance = await applyBalanceOutcome(scope, {
          invoiceId: balanceId,
          by: PROVIDER_ACTOR,
          at: event.occurredAt,
          event:
            event.type === 'payment.failed'
              ? { kind: 'failed' }
              : event.type === 'payment.expired'
                ? { kind: 'expired' }
                : { kind: 'succeeded', provider: payments.name, payment: balancePayment },
        });
        return balance.outcome === 'settled' ? balance.settlement.outcome : balance.outcome;
      }
      if (event.type === 'payment.expired') {
        const [checkout] = await scope.tx
          .select()
          .from(schema.checkouts)
          .where(
            and(
              eq(schema.checkouts.businessId, businessId),
              eq(schema.checkouts.provider, payments.name),
              eq(schema.checkouts.providerReference, event.reference),
            ),
          );
        if (checkout && (await expireCheckout(scope, checkout.id, now)) && checkout.bookingId)
          await releaseHold(
            scope,
            { bookingId: checkout.bookingId, reason: 'payment_failed', by: PROVIDER_ACTOR },
            now,
          );
        if (checkout) await closeInstantCheckout(scope, { checkoutId: checkout.id, by: PROVIDER_ACTOR }, now);
        return checkout ? 'expired' : 'nothing_to_do';
      }
      if (event.type === 'payment.failed') {
        const failed = await failCheckout(scope, payment, now);
        if (failed) {
          if (failed.bookingId)
            await releaseHold(
              scope,
              { bookingId: failed.bookingId, reason: 'payment_failed', by: PROVIDER_ACTOR },
              now,
            );
          await closeInstantCheckout(scope, { checkoutId: failed.checkoutId, by: PROVIDER_ACTOR }, now);
          // The customer paid at the checkout and the payment then failed: Ben's (WP9; PRD 26).
          await raisePaymentFailed(scope, {
            jobId: failed.jobId,
            stage: 'deposit',
            amountPence: event.amountPence,
            paymentKey: event.reference,
            by: PROVIDER_ACTOR,
            at: event.occurredAt,
          });
        }
        return failed ? 'failed' : 'nothing_to_do';
      }
      // A night visit's charge the clock let go while it was answered is held and given back here.
      const settled = await settleCheckoutPayment(
        scope,
        { ...payment, amountPence: event.amountPence, receivedAt: event.occurredAt },
        now,
      );
      if (!settled) return null;
      // Money for a checkout that no longer stood books nothing: it waits for the desk's refund decision.
      if (settled.outcome === 'unallocated') return settled.recorded ? 'unallocated' : 'already_settled';
      // Nor does a payment on a cancelled job, told again: the cancel's refund gives that back.
      if (await cancelledJob(scope, settled.jobId))
        return settled.recorded ? 'job_cancelled' : 'already_settled';
      // An instant booking at Handy's price (customer picks): paid with no handyman on the job. The day
      // is booked to the handyman whose diary holds it. With the day gone, it is Ben's as paid with no
      // date.
      if (settled.bookingId === null) {
        // Accepted before the booking takes the job on to scheduled, so a revision still waiting for a
        // handyman is withdrawn.
        await advanceJob(
          scope,
          settled.jobId,
          'accepted',
          PROVIDER_ACTOR,
          event.occurredAt,
          `payment.received:${settled.paymentId}`,
        );
        const place = settled.recorded
          ? await instantBookingPaid(scope, { jobId: settled.jobId, checkoutId: settled.checkoutId }, now)
          : null;
        await clearPaymentFailed(scope, {
          jobId: settled.jobId,
          stage: 'deposit',
          by: PROVIDER_ACTOR,
          at: event.occurredAt,
        });
        if (!settled.recorded) return 'already_settled';
        // A landlord's saved card that answered late: they are told as they would have been at once.
        // With the day gone nothing is booked to tell them of, and Ben has it.
        if (place?.dated) {
          await noteBookedWithinLimit(scope, settled.checkoutId, now);
          await noteAccessTenant(scope, { jobId: settled.jobId, by: PROVIDER_ACTOR, at: now });
        }
        if (place)
          await openPickerIfBought(
            scope,
            settled.jobId,
            settled.quoteVersionId,
            settled.checkoutId,
            now,
            place.dated,
          );
        await noteNightVisitPaid(scope, settled.checkoutId, now);
        return place && !place.dated ? 'paid_without_date' : 'booked';
      }
      const settledBookingId = settled.bookingId;
      // Booked against the clock as it is now: a payment that lands after its hold ran out keeps
      // the date only if nobody else has it.
      const { checkout: paidCheckout, ...bought } = await workPaidFor(
        scope,
        settled.jobId,
        settled.quoteVersionId,
      );
      if (settled.recorded)
        paidFor = {
          jobId: settled.jobId,
          versionId: settled.quoteVersionId,
          mode: paidCheckout?.paymentOption === 'pay_in_full' ? 'full' : 'deposit',
        };
      const { booked, bookingId, contractorPartyId, closedDays } = await confirmBooking(
        scope,
        {
          bookingId: settledBookingId,
          by: PROVIDER_ACTOR,
          ...bought,
          // Her confirmation goes after the commit below; the queued one is its retry.
          ...(deps.notices
            ? { confirmationDueAt: new Date(now.getTime() + BOOKING_CONFIRMATION_RETRY_DELAY_MS) }
            : {}),
        },
        now,
      );
      // Checkout settled the lines she kept or declined, the options she bought, her route band and the
      // gift: the handyman who holds the job agrees to what was finally paid for, on the version the customer
      // paid, which Ben may have replaced since. Said again, it adds nothing.
      if (settled.recorded)
        await reviseAgreedPay(scope, {
          jobId: settled.jobId,
          checkoutId: settled.checkoutId,
          by: PROVIDER_ACTOR,
          at: now,
        });
      await clearPaymentFailed(scope, {
        jobId: settled.jobId,
        stage: 'deposit',
        by: PROVIDER_ACTOR,
        at: event.occurredAt,
      });
      if (booked) {
        await resolveException(scope, {
          key: exceptionKey.paidWithoutDate(settled.jobId),
          resolution: 'cleared',
          by: PROVIDER_ACTOR,
          at: event.occurredAt,
        });
        // He hears it from us, not only from his app: a customer has booked and paid (gap 4).
        await enqueueJob(
          scope,
          {
            type: 'handyman.notify',
            payload: { jobId: settled.jobId, contractorPartyId, kind: 'booked', subjectId: bookingId },
            dedupeKey: `handyman.booked:${bookingId}`,
          },
          now,
        );
        // A day he took off while she paid still books (captain, 25 Oct 2026), and she is sent the
        // date picker to choose another by itself (ruling 252, the founder's decision of 18 Nov 2026).
        if (closedDays.length)
          await enqueueJob(
            scope,
            {
              type: 'booking.day_move',
              payload: { jobId: settled.jobId, reason: 'date_clash', subjectId: bookingId },
              dedupeKey: `booking.day_move:date_clash:${bookingId}:paid`,
            },
            now,
          );
      } else {
        await raisePaidWithoutDate(scope, {
          jobId: settled.jobId,
          by: PROVIDER_ACTOR,
          at: event.occurredAt,
        });
      }
      await advanceJob(
        scope,
        settled.jobId,
        booked ? 'scheduled' : 'accepted',
        PROVIDER_ACTOR,
        event.occurredAt,
        `payment.received:${settled.paymentId}`,
      );
      if (booked) confirmationFor = bookingId;
      if (!settled.recorded) return 'already_settled';
      return booked ? 'booked' : 'paid_without_date';
    });
    // A payment that is no checkout of this business's: said so, so it shows in the provider's log and is retried.
    if (outcome === null) return json(404, { error: 'unknown_payment' });
    // The quote page's own record of the payment, beside the variation its link was shown, for the
    // A/B tests. After the money is recorded and apart from it: failing here loses a reading, never
    // a payment.
    const paid = paidFor as { jobId: string; versionId: string; mode: 'deposit' | 'full' } | null;
    if (paid) {
      try {
        await withBusiness(deps.db, { businessId }, (scope) =>
          keepFromProvider(
            scope,
            paid,
            'paid',
            { amountPence: event.amountPence, mode: paid.mode },
            event.occurredAt,
          ),
        );
      } catch (error) {
        deps.onError?.(error, 'payments/webhook');
      }
    }
    if (confirmationFor && deps.notices) {
      try {
        await sendBookingConfirmation(deps.db, { businessId }, confirmationFor, deps.notices);
      } catch (error) {
        deps.onError?.(error, 'payments/webhook');
      }
    }
    // The provider's fee is read and booked after the payment is, apart from it: a slow or failed read never
    // holds up or undoes a booking. A 503 asks the provider to deliver again, and everything above is safe to repeat.
    let feeFailed = false;
    if (event.type === 'payment.succeeded') {
      try {
        const succeeded = balancePayment ?? (await payments.getPayment(event.reference));
        if (succeeded?.feePence)
          await withBusiness(deps.db, { businessId }, (scope) =>
            recordProviderFee(scope, {
              provider: payments.name,
              providerReference: event.reference,
              feePence: succeeded.feePence!,
              at: succeeded.feeAt ?? event.occurredAt,
              by: PROVIDER_ACTOR,
            }),
          );
      } catch (error) {
        feeFailed = true;
        deps.onError?.(error, 'payments/webhook');
      }
    }
    if (feeFailed) return json(503, { error: 'fee_not_recorded', outcome });
    return json(200, { ok: true, outcome });
  }

  /** Keep what the payment provider said happened, on the version the checkout was opened for. */
  async function keepFromProvider(
    scope: BusinessScope,
    about: { jobId: string; versionId: string },
    name: QuotePageInteractionName,
    detail: QuotePageInteractionDetail,
    at: Date,
  ): Promise<void> {
    const link = await findQuoteLinkForJob(scope, about.jobId);
    if (!link) return;
    if (await onLandlordsPage(scope, about.jobId)) return;
    const { variation } = await quotePageVariationFor(scope, link.token);
    await recordQuotePageInteraction(
      scope,
      { versionId: about.versionId, name, detail, variation, by: PROVIDER_ACTOR },
      at,
    );
  }

  /** Keep why a card attempt on one of this provider's checkouts was declined. Moves nothing. */
  async function keepDecline(businessId: string, provider: string, event: PaymentEvent): Promise<void> {
    try {
      await withBusiness(deps.db, { businessId }, async (scope) => {
        const row = await loadCheckout(scope, event.checkoutId ?? '');
        // A balance invoice's attempt names no checkout, and is no step of the quote page.
        if (!row || row.provider !== provider) return;
        await keepFromProvider(
          scope,
          { jobId: row.jobId, versionId: row.quoteVersionId },
          'card_declined',
          { reason: event.declineReason ?? 'other' },
          event.occurredAt,
        );
      });
    } catch (error) {
      deps.onError?.(error, 'payments/webhook');
    }
  }

  /**
   * Run one step on the way to paying, and keep what it refused or how it failed, so a customer who
   * tapped Book and did not pay leaves the reason behind. The step's answer is unchanged.
   */
  async function onTheWayToPaying(
    token: string,
    at: QuoteBookingStep,
    step: () => Promise<Response>,
  ): Promise<Response> {
    let response: Response;
    try {
      response = await step();
    } catch (error) {
      const failed = error instanceof ProviderCallError;
      await keepRefusal(
        token,
        at,
        failed
          ? 'payment_provider_error'
          : error instanceof QuoteEconomicsError
            ? 'needs_confirmation'
            : 'server_error',
      );
      throw failed ? error.cause : error;
    }
    const reason = await refusalIn(response);
    if (reason) await keepRefusal(token, at, reason);
    return response;
  }

  /**
   * In a transaction of its own, after the step's: failing here loses a reading, never the answer. It
   * names the version that stands, or the quote's current one while none does.
   */
  async function keepRefusal(token: string, at: QuoteBookingStep, reason: QuoteRefusalReason): Promise<void> {
    const businessId = businessOfQuoteLinkToken(token);
    if (!businessId) return;
    try {
      await withBusiness(deps.db, { businessId }, async (scope) => {
        const standing = await standingOf(scope, token);
        if (!standing) return;
        const version = standing.version ?? (await loadQuoteForJob(scope, standing.jobId))?.current;
        if (!version) return;
        if (await onLandlordsPage(scope, standing.jobId)) return;
        const { variation } = await quotePageVariationFor(scope, token);
        await recordQuotePageInteraction(
          scope,
          {
            versionId: version.id,
            name: 'refused',
            detail: { at, reason },
            variation,
            by: partyActor(standing.customerPartyId),
          },
          clock(),
        );
      });
    } catch (error) {
      deps.onError?.(error, 'quotes/refusal');
    }
  }

  /**
   * Keep one thing the customer did on the page, beside the variation their link is shown: the
   * first-party record the A/B tests are read from (docs/handover/quote-express, section 6). The
   * vocabulary is closed and each kind is kept once for a quote version, so a page that reports
   * again, or a stranger with the link, cannot grow the record. A gift named must be one on offer.
   */
  async function interaction(token: string, request: Request): Promise<Response> {
    if (!/^application\/json\b/i.test(request.headers.get('content-type') ?? ''))
      return json(415, { error: 'unsupported_media_type' }, cors);
    const body = await rawBody(request, MAX_INTERACTION_BYTES);
    if (body === null) return json(413, { error: 'too_large' }, cors);
    let parsed;
    try {
      parsed = QuotePageInteraction.safeParse(JSON.parse(body));
    } catch {
      return json(400, { error: 'invalid' }, cors);
    }
    if (!parsed.success) return json(422, { error: 'invalid' }, cors);
    const reported = parsed.data;
    const now = clock();
    const kept = await inBusinessOf(token, async (scope) => {
      const standing = await standingOf(scope, token);
      if (!standing) return null;
      const link = await findQuoteLink(scope, token);
      const version = reported.versionId
        ? await loadQuoteVersion(scope, reported.versionId)
        : standing.version;
      if (reported.versionId && (!version || version.quoteId !== link?.quoteId)) return 'invalid' as const;
      // Nothing to hang it on while the quote is being priced or revised.
      if (!version) return { recorded: false };
      if (reported.name === 'gift_changed') {
        const offer = (await giftOnPage(scope, standing, version)).welcomeGift;
        if (!offer?.options.some((option) => option.id === reported.id)) return 'invalid' as const;
      }
      if (await onLandlordsPage(scope, standing.jobId)) return { recorded: false };
      const { variation } = await quotePageVariationFor(scope, token);
      return recordQuotePageInteraction(
        scope,
        {
          versionId: version.id,
          name: reported.name,
          detail: quotePageInteractionDetail(reported),
          variation,
          by: partyActor(standing.customerPartyId),
        },
        now,
      );
    });
    if (!kept) return json(404, NOT_FOUND, cors);
    if (kept === 'invalid') return json(422, { error: 'invalid' }, cors);
    return json(200, { ok: true }, cors);
  }

  /**
   * Cancel the payment in progress. The provider withdraws it first; a payment it has already taken
   * is left to settle. Answers the page as it then stands.
   */
  async function cancel(token: string): Promise<Response> {
    const businessId = businessOfQuoteLinkToken(token);
    const open = await inBusinessOf(token, async (scope) => {
      const standing = await standingOf(scope, token);
      return standing ? { checkout: await loadOpenCheckout(scope, standing.jobId), standing } : null;
    });
    if (!open || !businessId) return json(404, NOT_FOUND, cors);
    const { checkout: row, standing } = open;
    if (payments && row?.providerReference && row.provider === payments.name) {
      const withdrawn = await askProvider(payments.cancelPayment(row.providerReference));
      if (withdrawn?.status === 'cancelled' || withdrawn?.status === 'failed') {
        const now = clock();
        const by = partyActor(standing.customerPartyId);
        // The date goes with the payment: choosing again, even the same date, holds it afresh.
        await withBusiness(deps.db, { businessId }, async (scope) => {
          if ((await cancelCheckout(scope, { checkoutId: row.id, by }, now)) && row.bookingId)
            await releaseHold(scope, { bookingId: row.bookingId, reason: 'replaced', by }, now);
          await closeInstantCheckout(scope, { checkoutId: row.id, by }, now);
        });
      }
    }
    return view(token, false);
  }

  /**
   * What the lines kept come to at a tier, as the charge would take it. Reads only: nothing is held
   * or recorded. Refused as the checkout would refuse the same choice.
   */
  async function price(token: string, request: Request): Promise<Response> {
    if (!/^application\/json\b/i.test(request.headers.get('content-type') ?? ''))
      return json(415, { error: 'unsupported_media_type' }, cors);
    const body = await rawBody(request, MAX_CHECKOUT_BYTES * 4);
    if (body === null) return json(413, { error: 'too_large' }, cors);
    let parsed;
    try {
      parsed = QuoteChoicePriceRequest.safeParse(JSON.parse(body));
    } catch {
      return json(400, { error: 'invalid' }, cors);
    }
    if (!parsed.success) return json(422, { error: 'invalid' }, cors);
    const { tier, declined, gift: giftId, options, day, slot } = parsed.data;
    try {
      const priced = await inBusinessOf(token, async (scope) => {
        const standing = await standingOf(scope, token);
        if (!standing) return null;
        if (!standing.version) throw new CheckoutRefused('quote_changed');
        const answers = await choices.lineAnswersOf(scope, standing.version);
        const { version, accepted } = await pickedFor(scope, standing.version, declined, answers);
        // Priority's Evening needs a named handyman: Handy's price sells none, so none is priced.
        if (tier === 'priority' && slot === 'evening' && !standing.handyman)
          throw new CheckoutRefused('tier_unavailable');
        const now = clock();
        const open = await loadOpenCheckout(scope, standing.jobId);
        const commitment = open?.payUrl && open.expiresAt > now ? open : null;
        // The gift is known before the charge: a lone Pick a Day date refuses it.
        const gift = await giftFor(scope, standing, version, giftId, accepted, commitment, now);
        const charged = await chargeFor(
          scope,
          choices,
          version,
          accepted,
          tier ?? null,
          tier === 'pick_a_day' ? (day ?? null) : null,
          slot === 'evening' ? 'evening' : null,
          gift,
        );
        const adding = optionsToAdd(version, options);
        const added = await chargeOptions(scope, version, accepted, charged.lines, adding);
        // Every option on offer, priced on this work, for the page to show what each would add.
        const offered = await chargeOptions(
          scope,
          version,
          accepted,
          charged.lines,
          (await serviceOptionsOffered(scope, version)).map((o) => o.option),
        );
        if (charged.lonePence && day) {
          const refusal = await refuseUnderFloorLoneDate(scope, version, accepted, day);
          if (refusal) throw refusal;
        }
        const whole = await stepWhole(scope, version, accepted, charged, added, { gift, commitment });
        const totals = await totalsOf(scope, whole.lines, await quotePaymentTerms(scope, version.pricing), {
          version,
          accepted,
          options: added.priced,
          routeBandPence: charged.routeBandPence + (charged.eveningPence ?? 0),
          gift,
          commitment,
        });
        const booking = await loadJobBooking(scope, standing.jobId);
        const own = booking?.status === 'held' && booking.holdExpiresAt > now ? booking.id : undefined;
        const keptLines = version.lines.filter((line) => accepted.includes(line.lineKey));
        const minutes = await diaryMinutes(
          scope,
          onSiteMinutes(keptLines) + (gift?.minutes ?? 0) + (await optionMinutes(scope, version, adding)),
          keptLines,
        );
        const { dates: diaryDates, nextWorkingDay } = insideWindow(
          standing.handyman
            ? await keptToTenantDays(
                scope,
                standing.jobId,
                await quoteDiary(
                  scope,
                  standing.handyman.partyId,
                  minutes,
                  now,
                  own,
                  await versionOffersEvenings(scope, version),
                ),
              )
            : await picksDiary(
                scope,
                standing.jobId,
                minutes,
                now,
                false,
                await versionOffersEvenings(scope, version),
              ),
          await windowOf(scope, standing.jobId, now),
        );
        const teamDates = standing.handyman
          ? []
          : await teamDiaryDates(
              scope,
              standing.jobId,
              { sold: { versionId: version.id, lineKeys: accepted }, minutes },
              now,
            );
        const today = !standing.handyman && (await picksToday(scope, standing.jobId, minutes, now));
        // A job Handy sells by guide range only shows the range round this choice's price.
        const guide =
          !standing.handyman && !(await instantPriceOf(scope, standing.jobId)).instant
            ? // The band is on labour only, so the materials in the price stay put.
              priceBand(
                totals.totalPence,
                await loadPriceBandPercent(scope),
                Math.min(
                  totals.totalPence,
                  version.lines
                    .filter((line) => accepted.includes(line.lineKey))
                    .reduce((sum, line) => sum + line.materialsPence, 0),
                ),
              )
            : null;
        const dateTiers = await tiersOnPage(
          scope,
          choices,
          version,
          accepted,
          diaryDates,
          addDays(ukDay(now), 1),
          await loadPaymentTerms(scope),
          nextWorkingDay,
          adding,
          Boolean(today),
          { gift, commitment, unnamed: !standing.handyman, teamDates },
        );
        const dates = await bookableDates(
          scope,
          choices,
          version,
          accepted,
          datesForTier(null, diaryDates, teamDates),
          dateTiers,
          await quotePaymentTerms(scope, version.pricing),
          adding,
          { gift, commitment },
        );
        return {
          ...totals,
          adjustments: adjustmentsOnPage(version, accepted),
          discountPence: charged.discountPence,
          ...(charged.premiumPence ? { premiumPence: charged.premiumPence } : {}),
          ...(charged.routeBandPence ? { routeBandPence: charged.routeBandPence } : {}),
          ...(charged.eveningPence ? { eveningPence: charged.eveningPence } : {}),
          ...(charged.fastTrackPence ? { fastTrackPence: charged.fastTrackPence } : {}),
          ...(whole.stepPence ? { stepPence: whole.stepPence } : {}),
          // The jobs kept at their own price for this choice, as the price writer prices them.
          lines: keptLinesPriced(version, accepted).map((line) => ({
            key: line.lineKey,
            pricePence: line.linePence,
          })),
          dates,
          dateTiers,
          ...(guide ? { guide: { lowPence: guide.lowPence, highPence: guide.highPence } } : {}),
          ...(offered.priced.length
            ? {
                serviceOptions: offered.priced.map(({ option, pricePence }) => ({ option, pricePence })),
              }
            : {}),
        } satisfies QuoteChoicePrice;
      });
      return priced ? json(200, priced, cors) : json(404, NOT_FOUND, cors);
    } catch (error) {
      if (error instanceof CheckoutRefused) return json(409, { error: error.refusal }, cors);
      throw error;
    }
  }

  /**
   * The customer asks to message the business from their job's page. The business's WhatsApp goes
   * to them through the one gate, from its own number, never a handyman's or a masked one: an
   * approved template, so it reaches them whether or not their window is open, and their reply
   * lands in the business's thread for the job (PRD requirement 22). Once a day per job, however
   * often they tap. Only a job they have paid for: before that, the quote page has its own ways to ask.
   */
  /**
   * The customer gives the job's full service address: once they have paid, until the job ends, or
   * before paying on an open quote whose price is still held. It is recorded on the job's property
   * and nowhere else; the answer is the page, which never carries the street address back. One
   * outside the area quoted is refused and put in front of Ben.
   */
  async function serviceAddress(token: string, request: Request): Promise<Response> {
    if (!/^application\/json\b/i.test(request.headers.get('content-type') ?? ''))
      return json(415, { error: 'unsupported_media_type' }, cors);
    const body = await rawBody(request, MAX_CHECKOUT_BYTES);
    if (body === null) return json(413, { error: 'too_large' }, cors);
    let parsed;
    try {
      parsed = QuoteServiceAddressRequest.safeParse(JSON.parse(body));
    } catch {
      return json(400, { error: 'invalid' satisfies QuoteServiceAddressRefusal }, cors);
    }
    if (!parsed.success) return json(422, { error: 'invalid' satisfies QuoteServiceAddressRefusal }, cors);
    const { line2, ...rest } = parsed.data;
    const address = { ...rest, ...(line2 ? { line2 } : {}) };
    const now = clock();
    const result = await inBusinessOf(
      token,
      async (scope): Promise<{ refused: QuoteServiceAddressRefusal } | { page: QuotePageView } | null> => {
        const standing = await standingOf(scope, token);
        if (!standing) return null;
        const paid = Boolean(await loadPaidCheckout(scope, standing.jobId));
        if (!paid) {
          if (!standing.version) return { refused: 'quote_changed' };
          if ((await loadPriceLock(scope, standing.version.id, now)).state === 'lapsed')
            return { refused: 'quote_expired' };
        }
        const by = partyActor(standing.customerPartyId);
        const recorded = await recordServiceAddress(scope, { jobId: standing.jobId, address, by, paid });
        if ('refused' in recorded) {
          if (recorded.refused === 'address_outside_quote')
            await raiseAddressOutsideQuote(scope, { jobId: standing.jobId, by, at: now });
          return {
            refused:
              recorded.refused === 'not_open'
                ? paid
                  ? 'already_accepted'
                  : 'quote_changed'
                : recorded.refused === 'postcode_invalid'
                  ? 'invalid'
                  : recorded.refused,
          };
        }
        await clearAddressCards(scope, { jobId: standing.jobId, by, at: now });
        return { page: await pageOf(scope, standing, now, false, apiBase, payable, choices, express(token)) };
      },
    );
    if (!result) return json(404, NOT_FOUND, cors);
    if ('refused' in result)
      return json(result.refused === 'invalid' ? 422 : 409, { error: result.refused }, cors);
    return json(200, QuotePageView.parse(result.page), cors);
  }

  /**
   * The customer adds extras to the job they have booked. They are lines of the version they booked,
   * at the price they were offered, and join the invoice: what is paid after the job grows by their
   * price and nothing is charged now. Their time lengthens the visit where the diary has room; where
   * it has none the extras are not added. Until the day before the visit.
   */
  async function addExtras(token: string, request: Request): Promise<Response> {
    if (!/^application\/json\b/i.test(request.headers.get('content-type') ?? ''))
      return json(415, { error: 'unsupported_media_type' }, cors);
    const body = await rawBody(request, MAX_CHECKOUT_BYTES);
    if (body === null) return json(413, { error: 'too_large' }, cors);
    let parsed;
    try {
      parsed = QuoteExtrasRequest.safeParse(JSON.parse(body));
    } catch {
      return json(400, { error: 'invalid' satisfies QuoteExtrasRefusal }, cors);
    }
    if (!parsed.success) return json(422, { error: 'invalid' satisfies QuoteExtrasRefusal }, cors);
    const now = clock();
    try {
      const page = await inBusinessOf(token, async (scope) => {
        const standing = await standingOf(scope, token);
        if (!standing) return null;
        const paid = await loadPaidCheckout(scope, standing.jobId);
        const booking = await loadJobBooking(scope, standing.jobId);
        const open = paid
          ? await bookedExtras(scope, standing, paid.lines as PricedLine[], booking, now)
          : null;
        if (!open || !booking) throw new ExtrasRefused('not_booked');
        // Its two hours are picked while booking, inside the part of the day she chose.
        if (parsed.data.options.includes('arrival_window')) throw new ExtrasRefused('option_unavailable');
        const by = partyActor(standing.customerPartyId);
        let priced;
        try {
          priced = await addServiceOptionLinesAfterBooking(scope, {
            versionId: open.version.id,
            options: parsed.data.options,
            workPence: open.workPence,
            by,
            at: now,
          });
        } catch (error) {
          if (error instanceof ServiceOptionUnavailableError || error instanceof QuoteLinesFixedError)
            throw new ExtrasRefused('option_unavailable');
          throw error;
        }
        // This purchase's id: his pay change is recorded under it, and his notice reads it back.
        const addition = optionPurchaseCause(
          open.version.id,
          priced.map((option) => option.option),
        );
        const minutes = priced.reduce((sum, option) => sum + option.minutes, 0);
        if (minutes > 0) {
          await lockDiary(scope, booking.contractorPartyId);
          const place = await placeExtraWork(scope, { jobId: standing.jobId, minutes }, now);
          // Extras belong to the visit: one that cannot grow takes none, and the customer messages us.
          if (place?.kind !== 'current') throw new ExtrasRefused('no_room');
          await growVisit(scope, { jobId: standing.jobId, place, by, cause: randomUUID() }, now);
        }
        await addInvoiceLines(scope, {
          jobId: standing.jobId,
          lines: serviceOptionQuotedLines(
            priced,
            serviceOptionVatRateBps(
              open.version.lines.filter((line) => !isServiceOptionLine(line) && line.status === 'accepted'),
            ),
          ),
          by,
          additionKey: `${open.version.id}:${priced.map((o) => o.option).join(',')}`,
        });
        await nudgeHandyman(
          scope,
          {
            jobId: standing.jobId,
            contractorPartyId: booking.contractorPartyId,
            kind: 'work_changed',
            subjectId: addition,
            key: `work_changed:${addition}`,
          },
          now,
        );
        const again = await standingOf(scope, token);
        return pageOf(scope, again!, now, false, apiBase, payable, choices, express(token));
      });
      return page ? json(200, QuotePageView.parse(page), cors) : json(404, NOT_FOUND, cors);
    } catch (error) {
      if (error instanceof ExtrasRefused)
        return json(error.refusal === 'invalid' ? 422 : 409, { error: error.refusal }, cors);
      throw error;
    }
  }

  /**
   * The address form's search: `search` lists addresses matching what is being typed, `pick` answers
   * one of them in the form's parts. Only for a job the page is asking an address of. The typed words,
   * the suggestions and the pick are passed through and kept nowhere: an address is recorded only by
   * `serviceAddress`, when the customer sends it.
   */
  async function addressSearch(token: string, request: Request, kind: 'search' | 'pick'): Promise<Response> {
    const refuse = (status: number, error: QuoteAddressSearchRefusal) => json(status, { error }, cors);
    if (!/^application\/json\b/i.test(request.headers.get('content-type') ?? ''))
      return json(415, { error: 'unsupported_media_type' }, cors);
    const body = await rawBody(request, MAX_CHECKOUT_BYTES);
    if (body === null) return json(413, { error: 'too_large' }, cors);
    let value: unknown;
    try {
      value = JSON.parse(body);
    } catch {
      return refuse(400, 'invalid');
    }
    const search = kind === 'search' ? QuoteAddressSearchRequest.safeParse(value) : null;
    const pick = kind === 'pick' ? QuoteAddressPickRequest.safeParse(value) : null;
    if (!(search ?? pick)!.success) return refuse(422, 'invalid');
    const now = clock();
    const area = await inBusinessOf(token, async (scope) => {
      const standing = await standingOf(scope, token);
      if (!standing) return null;
      const paid = Boolean(await loadPaidCheckout(scope, standing.jobId));
      const quoted =
        paid ||
        (standing.version !== null &&
          (await loadPriceLock(scope, standing.version.id, now)).state !== 'lapsed');
      const asked =
        quoted && takesServiceAddress(standing.stage, paid)
          ? await addressSearchAreaOf(scope, standing.jobId)
          : null;
      return { asked };
    });
    if (!area) return json(404, NOT_FOUND, cors);
    if (!area.asked) return refuse(409, 'not_needed');
    if (!lookup) return refuse(503, 'search_unavailable');
    if (!mayAsk(kind, token)) return refuse(429, 'search_limit');
    // The provider is asked outside the transaction: no row waits on another business's server.
    try {
      if (search?.success) {
        const answer: QuoteAddressSuggestions = {
          suggestions: await lookup.suggest({ ...search.data, near: area.asked.near }),
        };
        return json(200, answer, cors);
      }
      const found: QuoteAddressPicked | null = await lookup.address(pick!.data!);
      return found ? json(200, found, cors) : refuse(503, 'search_unavailable');
    } catch (error) {
      deps.onError?.(error, `quotes/address/${kind}`);
      return refuse(503, 'search_unavailable');
    }
  }

  async function messageUs(token: string): Promise<Response> {
    const businessId = businessOfQuoteLinkToken(token);
    const found = await inBusinessOf(token, async (scope) => {
      const standing = await standingOf(scope, token);
      if (!standing) return null;
      return {
        standing,
        paid: Boolean(await loadPaidCheckout(scope, standing.jobId)),
        preparedThrough: await customerInputSequence(scope, standing.customerPartyId),
      };
    });
    if (!found || !businessId) return json(404, NOT_FOUND, cors);
    const { standing, paid, preparedThrough } = found;
    if (!paid) return json(409, { error: 'not_ready' }, cors);
    const now = clock();
    let sent = false;
    if (deps.notices && standing.business.whatsapp) {
      const template = APPROVED_TEMPLATES.quote_accepted_ack_v1!;
      const name = greetingFirstName(standing.customerName) ?? 'there';
      try {
        const result = await sendMessage(
          deps.db,
          { businessId },
          {
            sender: 'system.notification',
            preparedThrough,
            approver: systemActor('notification'),
            toPartyId: standing.customerPartyId,
            channel: 'whatsapp',
            body: template.body.replace('{{1}}', name).replace('{{2}}', standing.jobTitle),
            template: { id: 'quote_accepted_ack_v1', variables: { '1': name, '2': standing.jobTitle } },
            idempotencyKey: `quote.message_us:${standing.jobId}:${ukDay(now)}`,
            jobId: standing.jobId,
          },
          deps.notices,
        );
        sent = result.outcome === 'sent';
      } catch (error) {
        deps.onError?.(error, 'quotes/message-us');
      }
    }
    const answer: QuoteMessageUsSent = { sent, whatsapp: standing.business.whatsapp };
    return json(200, answer, cors);
  }

  async function refresh(token: string): Promise<Response> {
    const now = clock();
    const businessId = businessOfQuoteLinkToken(token);
    const lapsed = await inBusinessOf(token, async (scope) => {
      const standing = await standingOf(scope, token);
      if (!standing) return null;
      const page = await pageOf(scope, standing, now, false, apiBase, payable, choices, express(token));
      return {
        versionId: page.canRefresh ? standing.version?.id : undefined,
        customer: standing.customerPartyId,
      };
    });
    if (!lapsed || !businessId) return json(404, NOT_FOUND, cors);
    if (!lapsed.versionId) return json(409, { error: 'quote_changed' }, cors);
    try {
      await reissueQuote(
        deps.db,
        { businessId },
        { versionId: lapsed.versionId, by: partyActor(lapsed.customer) },
        now,
      );
    } catch (error) {
      if (
        error instanceof QuoteNotLapsedError ||
        error instanceof ReissueSpentError ||
        error instanceof QuoteAlreadyAcceptedError ||
        error instanceof StaleQuoteVersionError ||
        error instanceof StaleQuoteScopeError
      )
        return json(409, { error: 'quote_changed' }, cors);
      throw error;
    }
    // The customer is looking at the refreshed price: its lock starts now.
    return view(token, true);
  }

  /**
   * The customer answers the extra work found on site. The link is the credential: they answer as
   * the job's customer, through the same accept and decline the desk uses. Answers the page.
   */
  async function answerExtraWork(
    token: string,
    decision: 'accept' | 'decline',
    request: Request,
  ): Promise<Response> {
    if (!/^application\/json\b/i.test(request.headers.get('content-type') ?? ''))
      return json(415, { error: 'unsupported_media_type' }, cors);
    const body = await rawBody(request, MAX_CHECKOUT_BYTES);
    if (body === null) return json(413, { error: 'too_large' }, cors);
    let parsed;
    try {
      parsed = QuoteExtraWorkAnswer.safeParse(JSON.parse(body));
    } catch {
      return json(400, { error: 'invalid' }, cors);
    }
    if (!parsed.success) return json(422, { error: 'invalid' }, cors);

    const businessId = businessOfQuoteLinkToken(token);
    const standing = await inBusinessOf(token, (scope) => standingOf(scope, token));
    if (!standing || !businessId) return json(404, NOT_FOUND, cors);
    const answer = decision === 'accept' ? acceptOrRaiseBelowPaid : declineExtraWork;
    try {
      await answer(
        deps.db,
        { businessId },
        {
          jobId: standing.jobId,
          byPartyId: standing.customerPartyId,
          extraWorkId: parsed.data.extraWorkId,
          ...(decision === 'accept' ? { shownLater: parsed.data.later ?? null } : {}),
        },
        deps.notices,
      );
    } catch (error) {
      const refused = commandFailure(error);
      if (refused) return json(refused.status, await refused.json(), cors);
      throw error;
    }
    return view(token, false);
  }

  /** Record independent customer sign-off through the quote token before invoice presentation. */
  async function customerCompletion(token: string, request: Request): Promise<Response> {
    if (!/^application\/json\b/i.test(request.headers.get('content-type') ?? ''))
      return json(415, { error: 'unsupported_media_type' }, cors);
    const body = await rawBody(request, MAX_COMPLETION_BYTES);
    if (body === null) return json(413, { error: 'too_large' }, cors);
    let raw: unknown;
    try {
      raw = JSON.parse(body);
    } catch {
      return json(400, { error: 'invalid' }, cors);
    }
    const parsed = CustomerCompletionRequest.safeParse(raw);
    if (!parsed.success) return json(422, { error: 'invalid' }, cors);
    const businessId = businessOfQuoteLinkToken(token);
    const standing = await inBusinessOf(token, (scope) => standingOf(scope, token));
    if (!standing || !businessId) return json(404, NOT_FOUND, cors);
    if (!deps.payments || !deps.notices) return json(503, { error: 'notices_not_configured' }, cors);
    try {
      const confirmed = await confirmCustomerCompletion(
        deps.db,
        { businessId },
        {
          ...parsed.data,
          jobId: standing.jobId,
          byPartyId: standing.customerPartyId,
        },
        deps.photos ?? objectStoreFromEnv(),
      );
      if (confirmed.status === 'passed') {
        await presentBalance(
          deps.db,
          { businessId },
          { jobId: standing.jobId, by: systemActor('completion_balance') },
          {
            provider: deps.payments,
            pdf: { documents: deps.documents, publicBaseUrl: apiBase },
            at: clock(),
            deliver: (notices) => sendBalanceNotices(deps.db, { businessId }, notices, deps.notices!),
            // Back to her quote page once she has paid, as the deposit's checkout comes back.
            returnUrl: `${webBase}${quotePagePath(token)}?paid=1`,
          },
        );
      }
    } catch (error) {
      const refused = commandFailure(error);
      if (refused) return json(refused.status, await refused.json(), cors);
      throw error;
    }
    return view(token, false);
  }

  /** A paid-job complaint reuses the job's open complaint row. */
  async function concern(token: string, request: Request): Promise<Response> {
    if (!/^application\/json\b/i.test(request.headers.get('content-type') ?? ''))
      return json(415, { error: 'unsupported_media_type' }, cors);
    const body = await rawBody(request, MAX_CHECKOUT_BYTES);
    if (body === null) return json(413, { error: 'too_large' }, cors);
    let parsed;
    try {
      parsed = QuoteConcernRequest.safeParse(JSON.parse(body));
    } catch {
      return json(400, { error: 'invalid' }, cors);
    }
    if (!parsed.success) return json(422, { error: 'invalid' }, cors);

    const standing = await inBusinessOf(token, (scope) => standingOf(scope, token));
    if (!standing) return json(404, NOT_FOUND, cors);
    if (NOT_YET_ACCEPTED.includes(standing.stage)) return json(409, { error: 'not_ready' }, cors);
    await inBusinessOf(token, (scope) =>
      raiseComplaint(scope, {
        jobId: standing.jobId,
        subjectId: standing.jobId,
        reason: parsed.data.reason,
        by: partyActor(standing.customerPartyId),
      }),
    );
    return view(token, false);
  }

  /**
   * What the link's preview says, or null for a link with no approved quote behind it. A messaging
   * app fetches the link and its picture as soon as a message carrying it is sent, often while other
   * steps are still working on the same job and customer, so it reads without taking their locks.
   */
  const previewOf = (token: string): Promise<{ preview: QuotePreview; versionNo: number } | null> =>
    inBusinessOf(token, async (scope) => {
      const standing = await standingOf(scope, token, readQuoteForJob);
      const paid = standing ? await loadPaidCheckout(scope, standing.jobId) : null;
      const version = paid ? await loadQuoteVersion(scope, paid.quoteVersionId) : standing?.version;
      if (!standing || !version) return null;
      return {
        versionNo: version.versionNo,
        preview: {
          businessName: standing.business.name,
          totalPence: (await shownPrice(scope, version)).totalPence,
          jobs: version.lines.map((line) => line.description),
          handymanName: standing.handyman ? firstNameOf(standing.handyman.name) : null,
        },
      };
    });

  async function link(token: string): Promise<Response> {
    const found = await previewOf(token);
    const pageUrl = `${webBase}${quotePagePath(token)}`;
    // A link with nothing to preview still leads to the page, which says what there is to say.
    if (!found) {
      const known = await inBusinessOf(token, (scope) => standingOf(scope, token, readQuoteForJob));
      return known
        ? new Response(null, { status: 302, headers: { location: pageUrl, 'cache-control': 'no-store' } })
        : new Response('Not found', {
            status: 404,
            headers: { 'content-type': 'text/plain; charset=utf-8' },
          });
    }
    const linkUrl = `${apiBase}${quoteLinkPath(token)}`;
    return new Response(
      quoteLinkDocument({
        preview: found.preview,
        pageUrl,
        linkUrl,
        // The version is in the address so a reissued price is a new picture to whoever cached the old one.
        imageUrl: `${linkUrl}/preview.png?v=${found.versionNo}`,
      }),
      { status: 200, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } },
    );
  }

  async function invoicePdf(token: string): Promise<Response> {
    const businessId = businessOfInvoicePdfToken(token);
    const pdf = businessId
      ? await withBusiness(deps.db, { businessId }, (scope) => loadInvoicePdf(scope, deps.documents, token))
      : null;
    if (!pdf)
      return new Response('Not found', {
        status: 404,
        headers: { 'content-type': 'text/plain; charset=utf-8' },
      });
    return new Response(Buffer.from(pdf), {
      status: 200,
      headers: {
        'content-type': 'application/pdf',
        'content-disposition': 'inline; filename="invoice.pdf"',
        'cache-control': 'private, no-store',
      },
    });
  }

  /** The page's handyman photo: a redirect to a short-lived signed read, so the page's address never expires. */
  async function handymanPhoto(token: string): Promise<Response> {
    const store = deps.photos;
    const photo = store
      ? await inBusinessOf(token, async (scope) => (await standingOf(scope, token))?.handyman?.photo ?? null)
      : null;
    const signed = store && photo ? await signDocumentRead(store, photo) : null;
    if (!signed)
      return new Response('Not found', {
        status: 404,
        headers: { 'content-type': 'text/plain; charset=utf-8', ...cors },
      });
    return new Response(null, {
      status: 302,
      headers: {
        location: new URL(signed, `${apiBase}/`).href,
        'cache-control': 'private, max-age=60',
        ...cors,
      },
    });
  }

  /** The page's hero: his scene for the work when he has one, else the business's hero image. */
  async function heroRead(scope: BusinessScope, token: string, store: ObjectStore): Promise<string | null> {
    const standing = await standingOf(scope, token);
    const scene = standing ? heroSceneOf(standing) : null;
    return scene ? signDocumentRead(store, scene) : heroImageRead(scope, store);
  }

  /** One of his scenes: a redirect to a short-lived signed read, 404 when he has none in that slot. */
  async function handymanScene(token: string, slot: string): Promise<Response> {
    const store = deps.photos;
    const signed =
      store && (HANDYMAN_SCENE_SLOTS as readonly string[]).includes(slot)
        ? await inBusinessOf(token, async (scope) => {
            const partyId = (await standingOf(scope, token))?.handyman?.partyId;
            const file = partyId ? await sceneFile(scope, partyId, slot as HandymanSceneSlot) : null;
            return file ? signDocumentRead(store, file) : null;
          })
        : null;
    if (!signed)
      return new Response('Not found', {
        status: 404,
        headers: { 'content-type': 'text/plain; charset=utf-8', ...cors },
      });
    return new Response(null, {
      status: 302,
      headers: {
        location: new URL(signed, `${apiBase}/`).href,
        'cache-control': 'private, max-age=60',
        ...cors,
      },
    });
  }

  /**
   * A gallery example (or, asked for, its preview clip), or the hero image when no example is named:
   * a redirect to a short-lived signed read.
   */
  async function workExample(
    token: string,
    documentId: string | null,
    read: typeof workExampleRead = workExampleRead,
  ): Promise<Response> {
    const store = deps.photos;
    const signed = store
      ? await inBusinessOf(token, async (scope) =>
          (await standingOf(scope, token))
            ? documentId
              ? read(scope, documentId, store)
              : heroRead(scope, token, store)
            : null,
        )
      : null;
    if (!signed)
      return new Response('Not found', {
        status: 404,
        headers: { 'content-type': 'text/plain; charset=utf-8', ...cors },
      });
    return new Response(null, {
      status: 302,
      headers: {
        location: new URL(signed, `${apiBase}/`).href,
        'cache-control': 'private, max-age=60',
        ...cors,
      },
    });
  }

  /**
   * One of her own photos or videos of this link's job, or a video of extra work on it: a redirect to
   * a short-lived signed read. Any other id is 404, whatever business it is in.
   */
  async function customerMedia(token: string, documentId: string): Promise<Response> {
    const store = deps.photos;
    const signed =
      store && isUuid(documentId)
        ? await inBusinessOf(token, async (scope) => {
            const standing = await standingOf(scope, token);
            if (!standing) return null;
            const [file] = await customerMediaOfJob(scope, standing, documentId);
            const [video] = file ? [] : await extraWorkVideosOfJob(scope, standing.jobId, documentId);
            const [photo] =
              file || video ? [] : await extraWorkPhotosOfJob(scope, standing.jobId, documentId);
            const found = file ?? video ?? photo;
            return found ? signDocumentRead(store, found) : null;
          })
        : null;
    if (!signed)
      return new Response('Not found', {
        status: 404,
        headers: { 'content-type': 'text/plain; charset=utf-8', ...cors },
      });
    return new Response(null, {
      status: 302,
      headers: {
        location: new URL(signed, `${apiBase}/`).href,
        'cache-control': 'private, max-age=60',
        ...cors,
      },
    });
  }

  /**
   * One web-sized copy of a photo on the page, as bytes. Its address carries its own hash, so it
   * never changes under the same address: a browser keeps it for a year without asking again, and
   * one that asks anyway (a reload) is answered 304 from the hash alone, before the store is read.
   * `private`, because the address carries the link's token: a shared cache never keeps it.
   */
  async function pageImage(
    token: string,
    documentId: string,
    sha256: string,
    request: Request,
  ): Promise<Response> {
    const store = deps.photos;
    const storageKey = store
      ? await inBusinessOf(token, async (scope) => {
          const standing = await standingOf(scope, token);
          return standing ? pageImageKey(scope, standing, documentId, sha256) : null;
        })
      : null;
    const notFound = () =>
      new Response('Not found', {
        status: 404,
        headers: { 'content-type': 'text/plain; charset=utf-8', ...cors },
      });
    if (!store || !storageKey) return notFound();
    const etag = `"${sha256}"`;
    const cacheHeaders = {
      etag,
      'cache-control': PAGE_IMAGE_CACHE_CONTROL,
      'x-content-type-options': 'nosniff',
      ...cors,
    };
    const asked = request.headers.get('if-none-match');
    if (asked && asked.split(',').some((tag) => tag.trim().replace(/^W\//, '') === etag))
      return new Response(null, { status: 304, headers: cacheHeaders });
    const bytes = await pageImages.read(sha256, async () => (await store.get(storageKey))?.bytes ?? null);
    if (!bytes) return notFound();
    return new Response(request.method === 'HEAD' ? null : Buffer.from(bytes), {
      status: 200,
      headers: {
        'content-type': IMAGE_VARIANT_CONTENT_TYPE,
        'content-length': String(bytes.byteLength),
        ...cacheHeaders,
      },
    });
  }

  /** A team member's photo: a redirect to a short-lived signed read, as a gallery example is served. */
  async function teamPhoto(token: string, documentId: string): Promise<Response> {
    const store = deps.photos;
    const signed = store
      ? await inBusinessOf(token, async (scope) =>
          (await standingOf(scope, token)) ? teamPhotoRead(scope, documentId, store) : null,
        )
      : null;
    if (!signed)
      return new Response('Not found', {
        status: 404,
        headers: { 'content-type': 'text/plain; charset=utf-8', ...cors },
      });
    return new Response(null, {
      status: 302,
      headers: {
        location: new URL(signed, `${apiBase}/`).href,
        'cache-control': 'private, max-age=60',
        ...cors,
      },
    });
  }

  const SHOWCASE_CACHE_CONTROL = 'public, max-age=300';
  const publicCors = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET, OPTIONS' };
  const notFound = () =>
    new Response('Not found', {
      status: 404,
      headers: { 'content-type': 'text/plain; charset=utf-8', ...publicCors },
    });

  async function showcaseView(businessId: string): Promise<Response> {
    const view = await withQuoteEconomics(deps.db, { businessId }, (scope) => publicShowcase(scope, apiBase));
    return json(200, PublicShowcaseView.parse(view), {
      ...publicCors,
      'cache-control': SHOWCASE_CACHE_CONTROL,
    });
  }

  async function showcaseImage(
    businessId: string,
    documentId: string,
    sha256: string,
    request: Request,
  ): Promise<Response> {
    const store = deps.photos;
    const storageKey = store
      ? await withQuoteEconomics(deps.db, { businessId }, (scope) =>
          showcaseImageKey(scope, documentId, sha256),
        )
      : null;
    if (!store || !storageKey) return notFound();
    const etag = `"${sha256}"`;
    const headers = {
      etag,
      'cache-control': 'public, max-age=31536000, immutable',
      'x-content-type-options': 'nosniff',
      ...publicCors,
    };
    const asked = request.headers.get('if-none-match');
    if (asked && asked.split(',').some((tag) => tag.trim().replace(/^W\//, '') === etag))
      return new Response(null, { status: 304, headers });
    const bytes = await pageImages.read(sha256, async () => (await store.get(storageKey))?.bytes ?? null);
    if (!bytes) return notFound();
    return new Response(request.method === 'HEAD' ? null : Buffer.from(bytes), {
      status: 200,
      headers: {
        'content-type': IMAGE_VARIANT_CONTENT_TYPE,
        'content-length': String(bytes.byteLength),
        ...headers,
      },
    });
  }

  /** A gallery file or a team photo of the business, as a redirect to a short-lived signed read. */
  async function showcaseMedia(businessId: string, documentId: string): Promise<Response> {
    const store = deps.photos;
    const signed = store
      ? await withQuoteEconomics(
          deps.db,
          { businessId },
          async (scope) =>
            (await workExampleRead(scope, documentId, store)) ??
            (await teamPhotoRead(scope, documentId, store)),
        )
      : null;
    if (!signed) return notFound();
    return new Response(null, {
      status: 302,
      headers: {
        location: new URL(signed, `${apiBase}/`).href,
        'cache-control': 'public, max-age=60',
        ...publicCors,
      },
    });
  }

  async function previewImage(token: string): Promise<Response> {
    const found = await previewOf(token);
    if (!found)
      return new Response('Not found', {
        status: 404,
        headers: { 'content-type': 'text/plain; charset=utf-8' },
      });
    // The business's hero photo, behind the quote; without one, or with a file that cannot be read, the drawn picture.
    const store = deps.photos;
    const photo = store
      ? await inBusinessOf(token, (scope) =>
          heroPreviewPhoto(scope, store, { width: PREVIEW_WIDTH, height: PREVIEW_HEIGHT }),
        )
      : null;
    const png = await renderQuotePreview({ ...found.preview, photo });
    return new Response(Buffer.from(png), {
      status: 200,
      headers: { 'content-type': 'image/png', 'cache-control': 'private, max-age=300' },
    });
  }

  return async (request) => {
    const { pathname } = new URL(request.url);
    const method = request.method;
    const tokenOf = (route: RegExp) => route.exec(pathname)?.[1];
    let name = 'quotes';
    try {
      let token: string | undefined;
      if (
        (token = tokenOf(ROUTES.completion)) ||
        (token = tokenOf(ROUTES.view)) ||
        (token = tokenOf(ROUTES.open)) ||
        (token = tokenOf(ROUTES.checkout)) ||
        (token = tokenOf(ROUTES.refresh)) ||
        (token = tokenOf(ROUTES.cancel)) ||
        (token = tokenOf(ROUTES.acceptExtraWork)) ||
        (token = tokenOf(ROUTES.declineExtraWork)) ||
        (token = tokenOf(ROUTES.concern)) ||
        (token = tokenOf(ROUTES.widenWindow)) ||
        (token = tokenOf(ROUTES.pickDay)) ||
        (token = tokenOf(ROUTES.holdDateChange)) ||
        (token = tokenOf(ROUTES.confirmDateChange)) ||
        (token = tokenOf(ROUTES.price)) ||
        (token = tokenOf(ROUTES.messageUs)) ||
        (token = tokenOf(ROUTES.interaction)) ||
        (token = tokenOf(ROUTES.serviceAddress)) ||
        (token = tokenOf(ROUTES.extras)) ||
        (token = tokenOf(ROUTES.addressSearch)) ||
        (token = tokenOf(ROUTES.addressPick)) ||
        (token = tokenOf(ROUTES.picks)) ||
        (token = tokenOf(ROUTES.bookInstant)) ||
        (token = tokenOf(ROUTES.approveSavedCard)) ||
        (token = tokenOf(ROUTES.earlier))
      ) {
        if (method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
        if (ROUTES.view.test(pathname)) {
          name = 'quotes/view';
          return method === 'GET'
            ? await view(token, false)
            : json(405, { error: 'method_not_allowed' }, cors);
        }
        if (ROUTES.picks.test(pathname)) {
          name = 'quotes/picks';
          return method === 'GET'
            ? await picksView(token, new URL(request.url))
            : json(405, { error: 'method_not_allowed' }, cors);
        }
        if (method !== 'POST') return json(405, { error: 'method_not_allowed' }, cors);
        if (ROUTES.bookInstant.test(pathname)) {
          name = 'quotes/picks/instant';
          return await onTheWayToPaying(token, 'instant', () => bookInstant(token!, request));
        }
        if (ROUTES.approveSavedCard.test(pathname)) {
          name = 'quotes/approve';
          return await approveSavedCardRoute(token, request);
        }
        if (ROUTES.earlier.test(pathname)) {
          name = 'quotes/picks/earlier';
          return await answerEarlier(token, request);
        }
        if (ROUTES.widenWindow.test(pathname)) {
          name = 'quotes/window';
          return await widenWindow(token, request);
        }
        if (ROUTES.pickDay.test(pathname)) {
          name = 'quotes/day';
          return await pickDay(token, request);
        }
        if (ROUTES.holdDateChange.test(pathname) || ROUTES.confirmDateChange.test(pathname)) {
          name = 'quotes/date-change';
          return await changeDate(token, request, ROUTES.confirmDateChange.test(pathname));
        }
        if (ROUTES.price.test(pathname)) {
          name = 'quotes/price';
          return await onTheWayToPaying(token, 'price', () => price(token!, request));
        }
        if (ROUTES.messageUs.test(pathname)) {
          name = 'quotes/message-us';
          return await messageUs(token);
        }
        if (ROUTES.interaction.test(pathname)) {
          name = 'quotes/interaction';
          return await interaction(token, request);
        }
        if (ROUTES.serviceAddress.test(pathname)) {
          name = 'quotes/address';
          return await onTheWayToPaying(token, 'address', () => serviceAddress(token!, request));
        }
        if (ROUTES.extras.test(pathname)) {
          name = 'quotes/extras';
          return await addExtras(token, request);
        }
        if (ROUTES.addressSearch.test(pathname) || ROUTES.addressPick.test(pathname)) {
          const kind = ROUTES.addressPick.test(pathname) ? 'pick' : 'search';
          name = `quotes/address/${kind}`;
          return await addressSearch(token, request, kind);
        }
        if (ROUTES.refresh.test(pathname)) {
          name = 'quotes/refresh';
          return await refresh(token);
        }
        if (ROUTES.cancel.test(pathname)) {
          name = 'quotes/cancel';
          return await onTheWayToPaying(token, 'cancel', () => cancel(token!));
        }
        if (ROUTES.acceptExtraWork.test(pathname) || ROUTES.declineExtraWork.test(pathname)) {
          const decision = ROUTES.acceptExtraWork.test(pathname) ? 'accept' : 'decline';
          name = `quotes/extra-work/${decision}`;
          return await answerExtraWork(token, decision, request);
        }
        if (ROUTES.completion.test(pathname)) return await customerCompletion(token, request);
        if (ROUTES.concern.test(pathname)) {
          name = 'quotes/concern';
          return await concern(token, request);
        }
        name = ROUTES.open.test(pathname) ? 'quotes/open' : 'quotes/checkout';
        return ROUTES.open.test(pathname)
          ? await view(token, true)
          : await onTheWayToPaying(token, 'checkout', () => checkout(token!, request));
      }
      if ((token = tokenOf(ROUTES.handymanPhoto))) {
        if (method !== 'GET' && method !== 'HEAD') return json(405, { error: 'method_not_allowed' });
        name = 'quotes/handyman-photo';
        return await handymanPhoto(token);
      }
      if ((token = tokenOf(ROUTES.heroImage))) {
        if (method !== 'GET' && method !== 'HEAD') return json(405, { error: 'method_not_allowed' });
        name = 'quotes/hero-image';
        return await workExample(token, null);
      }
      const showcase =
        ROUTES.showcaseView.exec(pathname) ??
        ROUTES.showcaseImage.exec(pathname) ??
        ROUTES.showcaseMedia.exec(pathname);
      if (showcase) {
        if (method === 'OPTIONS') return new Response(null, { status: 204, headers: publicCors });
        if (method !== 'GET' && method !== 'HEAD') return json(405, { error: 'method_not_allowed' });
        const businessId = showcase[1]!.toLowerCase();
        if (ROUTES.showcaseView.test(pathname)) {
          name = 'showcase/view';
          return await showcaseView(businessId);
        }
        if (ROUTES.showcaseImage.test(pathname)) {
          name = 'showcase/image';
          return await showcaseImage(businessId, showcase[2]!.toLowerCase(), showcase[3]!, request);
        }
        name = 'showcase/media';
        return await showcaseMedia(businessId, showcase[2]!.toLowerCase());
      }
      const scene = ROUTES.handymanScene.exec(pathname);
      if (scene) {
        if (method !== 'GET' && method !== 'HEAD') return json(405, { error: 'method_not_allowed' });
        name = 'quotes/handyman-scene';
        return await handymanScene(scene[1]!, scene[2]!.toLowerCase());
      }
      const image = ROUTES.pageImage.exec(pathname);
      if (image) {
        if (method !== 'GET' && method !== 'HEAD') return json(405, { error: 'method_not_allowed' });
        name = 'quotes/page-image';
        return await pageImage(image[1]!, image[2]!.toLowerCase(), image[3]!, request);
      }
      const work = ROUTES.workExample.exec(pathname);
      if (work) {
        if (method !== 'GET' && method !== 'HEAD') return json(405, { error: 'method_not_allowed' });
        name = 'quotes/work-example';
        return await workExample(work[1]!, work[2]!.toLowerCase());
      }
      const preview = ROUTES.workPreview.exec(pathname);
      if (preview) {
        if (method !== 'GET' && method !== 'HEAD') return json(405, { error: 'method_not_allowed' });
        name = 'quotes/work-preview';
        return await workExample(preview[1]!, preview[2]!.toLowerCase(), workPreviewRead);
      }
      const mine = ROUTES.customerMedia.exec(pathname);
      if (mine) {
        if (method !== 'GET' && method !== 'HEAD') return json(405, { error: 'method_not_allowed' });
        name = 'quotes/customer-media';
        return await customerMedia(mine[1]!, mine[2]!.toLowerCase());
      }
      const member = ROUTES.teamPhoto.exec(pathname);
      if (member) {
        if (method !== 'GET' && method !== 'HEAD') return json(405, { error: 'method_not_allowed' });
        name = 'quotes/team-photo';
        return await teamPhoto(member[1]!, member[2]!.toLowerCase());
      }
      if ((token = tokenOf(ROUTES.invoicePdf))) {
        if (method !== 'GET' && method !== 'HEAD') return json(405, { error: 'method_not_allowed' });
        name = 'invoices/pdf';
        return await invoicePdf(token);
      }
      if ((token = tokenOf(ROUTES.webhook))) {
        name = 'payments/webhook';
        return method === 'POST'
          ? await paymentWebhook(token, request)
          : json(405, { error: 'method_not_allowed' });
      }
      if ((token = tokenOf(ROUTES.preview)) || (token = tokenOf(ROUTES.link))) {
        if (method !== 'GET' && method !== 'HEAD') return json(405, { error: 'method_not_allowed' });
        name = ROUTES.preview.test(pathname) ? 'quotes/preview' : 'quotes/link';
        return ROUTES.preview.test(pathname) ? await previewImage(token) : await link(token);
      }
      return json(404, NOT_FOUND);
    } catch (error) {
      if (error instanceof QuoteEconomicsError)
        return name === 'quotes/price' || name === 'quotes/checkout'
          ? json(200, { needsConfirmation: true }, cors)
          : json(409, { error: 'quote_changed' }, cors);
      // Each command is one transaction: nothing was half-written. A 500 lets a provider try again.
      deps.onError?.(error, name);
      return json(500, { error: 'internal' }, name.startsWith('quotes/') ? cors : {});
    }
  };
}
